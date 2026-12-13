import { BadRequestException, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { sql } from 'kysely';
import {
  dateSchema,
  type AttendanceStatus,
  type ChildSummary,
  type ClassAttendance,
  type DeviceInfo,
  type RegisterInput,
  type RegisterView,
  type SchoolOverview,
} from '@sms/shared';
import { assertCanInSchool, currentTenant, currentUser } from '../../common/context.js';
import { assertClassInScope, classScope, currentSession, requireModule, requireSchool } from '../../common/scope.js';
import { randomToken, safeEqual, sha256 } from '../../common/security.js';
import { Db, one, rows, type Trx } from '../../db/database.js';
import { recordAudit } from '../audit/audit.js';

const PERIOD = 'am';

@Injectable()
export class AttendanceService {
  constructor(@Inject(Db) private readonly db: Db) {}

  /* ---------- Reading ---------- */

  /** Dashboard numbers for a school, limited to the classes the caller can see. */
  overview(schoolId: string): Promise<SchoolOverview> {
    return this.db.tx(async (trx) => {
      const school = await requireSchool(trx, schoolId);
      const scope = await classScope(trx, 'student.read', schoolId);
      const inScope = scope === 'all' ? sql`true` : sql`c.id = any(${scope}::uuid[])`;
      const counts = await one(
        trx,
        sql<{ enrolled: number; classes: number; marked: number; present: number; late: number; absent: number; pending: number }>`
          with cls as (
            select c.id,
                   (select count(*)::int from app.enrolment e where e.class_id = c.id and e.ends_on is null) as enrolled,
                   exists (select 1 from app.attendance_register r where r.class_id = c.id and r.on_date = ${school.today} and r.period = ${PERIOD}) as taken
            from app.class c where c.school_id = ${schoolId} and c.status = 'active' and ${inScope}
          ), marks as (
            select m.status from app.attendance_mark m join cls on cls.id = m.class_id
            where m.on_date = ${school.today} and m.period = ${PERIOD}
          )
          select coalesce(sum(enrolled), 0)::int as enrolled, count(*)::int as classes,
                 (select count(*)::int from marks) as marked,
                 (select count(*)::int from marks where status = 'present') as present,
                 (select count(*)::int from marks where status = 'late') as late,
                 (select count(*)::int from marks where status = 'absent') as absent,
                 count(*) filter (where not taken and enrolled > 0)::int as pending
          from cls`,
      );
      const staff = await one(
        trx,
        sql<{ n: number }>`select count(distinct user_id)::int as n from app.role_assignment where school_id = ${schoolId} and role not in ('guardian', 'student')`,
      );
      const session = await one(trx, sql<{ id: string }>`select id from app.academic_session where school_id = ${schoolId} and is_current`);
      const c = counts!;
      return {
        enrolled: c.enrolled,
        classes: c.classes,
        staff: staff?.n ?? 0,
        hasCurrentSession: !!session,
        today: { date: school.today, marked: c.marked, present: c.present, late: c.late, absent: c.absent, classesPending: c.pending },
      };
    });
  }

  summary(schoolId: string, dateInput?: string): Promise<{ date: string; classes: ClassAttendance[] }> {
    return this.db.tx(async (trx) => {
      const school = await requireSchool(trx, schoolId);
      await requireModule(trx, schoolId, 'attendance');
      const scope = await classScope(trx, 'attendance.read', schoolId);
      const date = this.parseDate(dateInput, school.today);
      const classes = await rows(
        trx,
        sql<ClassAttendance>`
          select c.id as "classId", c.name as "className",
                 coalesce((select array_agg(u.full_name order by u.full_name)
                           from app.teaching_assignment ta
                           join app.academic_session s on s.tenant_id = ta.tenant_id and s.id = ta.session_id and s.is_current
                           join app.user_account u on u.tenant_id = ta.tenant_id and u.id = ta.teacher_id
                           where ta.class_id = c.id and ta.subject_id is null), '{}') as "teacherNames",
                 (select count(*)::int from app.enrolment e where e.class_id = c.id and e.ends_on is null) as enrolled,
                 count(m.*) filter (where m.status = 'present')::int as present,
                 count(m.*) filter (where m.status = 'late')::int as late,
                 count(m.*) filter (where m.status = 'absent')::int as absent,
                 count(m.*) filter (where m.method <> 'manual')::int as "viaDevice",
                 (select r.taken_at from app.attendance_register r where r.class_id = c.id and r.on_date = ${date} and r.period = ${PERIOD}) as "takenAt"
          from app.class c
          left join app.attendance_mark m on m.tenant_id = c.tenant_id and m.class_id = c.id and m.on_date = ${date} and m.period = ${PERIOD}
          where c.school_id = ${schoolId} and c.status = 'active' ${scope === 'all' ? sql`` : sql`and c.id = any(${scope}::uuid[])`}
          group by c.id, c.name, c.level order by c.level nulls last, c.name`,
      );
      return { date, classes };
    });
  }

  register(classId: string, dateInput?: string): Promise<RegisterView> {
    return this.db.tx(async (trx) => {
      const cls = await this.loadClass(trx, classId, 'attendance.read');
      return this.view(trx, cls, this.parseDate(dateInput, cls.today));
    });
  }

  /** A guardian's own children, with today's mark. The link table is the permission; there is no role check to pass. */
  myChildren(): Promise<ChildSummary[]> {
    const user = currentUser();
    return this.db.tx((trx) =>
      rows(
        trx,
        sql<ChildSummary>`
          select s.id as "studentId", s.first_name || ' ' || s.last_name as name, c.name as "className", sc.name as "schoolName",
                 (select jsonb_build_object('status', m.status, 'method', m.method, 'markedAt', m.marked_at)
                  from app.attendance_mark m
                  where m.student_id = s.id and m.on_date = (now() at time zone sc.timezone)::date and m.period = ${PERIOD}) as today,
                 (select jsonb_build_object(
                    'present', count(*) filter (where m.status = 'present'),
                    'late', count(*) filter (where m.status = 'late'),
                    'absent', count(*) filter (where m.status = 'absent'))
                  from app.attendance_mark m
                  join app.academic_session ses on ses.tenant_id = m.tenant_id and ses.school_id = m.school_id and ses.is_current
                  where m.student_id = s.id and m.on_date between ses.starts_on and ses.ends_on) as term
          from app.student_guardian g
          join app.student s on s.tenant_id = g.tenant_id and s.id = g.student_id
          join app.school sc on sc.tenant_id = s.tenant_id and sc.id = s.school_id
          left join app.enrolment e on e.tenant_id = s.tenant_id and e.student_id = s.id and e.ends_on is null
          left join app.class c on c.tenant_id = e.tenant_id and c.id = e.class_id
          where g.user_id = ${user.id} and g.portal_access and s.status = 'enrolled'
          order by s.date_of_birth`,
      ),
    );
  }

  /* ---------- A teacher saves the register ---------- */

  /**
   * Safe to call more than once and out of order, because phones save offline and sync later:
   * - the same save retried (same clientId) changes nothing;
   * - a save older than the one already stored is ignored;
   * - a teacher's mark always replaces a card tap for the same student and day.
   */
  async saveRegister(classId: string, input: RegisterInput): Promise<RegisterView> {
    const tenant = currentTenant();
    const user = currentUser();
    return this.db.tx(async (trx) => {
      const cls = await this.loadClass(trx, classId, 'attendance.take');
      const session = await currentSession(trx, cls.schoolId);
      if (input.date > cls.today) throw new BadRequestException('Attendance cannot be taken for a future date');
      if (input.date < session.startsOn) throw new BadRequestException('That date is before the current session started');

      const existing = await one(
        trx,
        sql<{ takenAt: Date; clientId: string }>`
          select taken_at as "takenAt", client_id as "clientId" from app.attendance_register
          where class_id = ${classId} and on_date = ${input.date} and period = ${PERIOD} for update`,
      );
      const takenAt = new Date(input.takenAt);
      if (existing && (existing.clientId === input.clientId || existing.takenAt.getTime() > takenAt.getTime())) {
        return this.view(trx, cls, input.date);
      }

      const roster = await rows(trx, sql<{ id: string }>`select student_id as id from app.enrolment where class_id = ${classId} and ends_on is null`);
      const inClass = new Set(roster.map((r) => r.id));
      const strangers = input.marks.filter((m) => !inClass.has(m.studentId));
      if (strangers.length) throw new BadRequestException('Some of those students are not in this class');

      const before = await rows(
        trx,
        sql<{ studentId: string; status: AttendanceStatus }>`
          select student_id as "studentId", status from app.attendance_mark where class_id = ${classId} and on_date = ${input.date} and period = ${PERIOD}`,
      );
      const previous = new Map(before.map((b) => [b.studentId, b.status]));

      await sql`
        insert into app.attendance_register (tenant_id, school_id, class_id, on_date, period, taken_by, taken_at, client_id)
        values (${tenant.id}, ${cls.schoolId}, ${classId}, ${input.date}, ${PERIOD}, ${user.id}, ${takenAt}, ${input.clientId})
        on conflict (tenant_id, class_id, on_date, period)
        do update set taken_by = excluded.taken_by, taken_at = excluded.taken_at, client_id = excluded.client_id, received_at = now()`.execute(trx);

      for (const m of input.marks) {
        await sql`
          insert into app.attendance_mark (tenant_id, student_id, on_date, period, school_id, class_id, status, method, marked_by, marked_at, note)
          values (${tenant.id}, ${m.studentId}, ${input.date}, ${PERIOD}, ${cls.schoolId}, ${classId}, ${m.status}, 'manual', ${user.id}, ${takenAt}, ${m.note ?? null})
          on conflict (tenant_id, student_id, on_date, period)
          do update set status = excluded.status, method = 'manual', marked_by = excluded.marked_by, marked_at = excluded.marked_at,
                        note = excluded.note, class_id = excluded.class_id, device_id = null`.execute(trx);
        // Announce a new absence once; the communication module turns these into guardian alerts.
        if (m.status === 'absent' && previous.get(m.studentId) !== 'absent') {
          await sql`
            insert into app.outbox (tenant_id, topic, payload)
            values (${tenant.id}, 'attendance.absent', ${JSON.stringify({ studentId: m.studentId, date: input.date, classId })}::jsonb)`.execute(trx);
        }
      }
      const tally = (s: AttendanceStatus) => input.marks.filter((m) => m.status === s).length;
      await recordAudit(trx, tenant.id, {
        action: 'attendance.save',
        entity: 'class',
        entityId: classId,
        schoolId: cls.schoolId,
        detail: { date: input.date, present: tally('present'), late: tally('late'), absent: tally('absent') },
      });
      return this.view(trx, cls, input.date);
    });
  }

  /* ---------- Card readers ---------- */

  listDevices(schoolId: string): Promise<DeviceInfo[]> {
    assertCanInSchool('device.manage', schoolId);
    return this.db.tx(async (trx) => {
      await requireSchool(trx, schoolId);
      return rows(trx, sql<DeviceInfo>`select id, name, kind, status, last_seen_at as "lastSeenAt" from app.device where school_id = ${schoolId} order by name`);
    });
  }

  /** The key is shown once, here, and only its hash is stored. */
  async createDevice(schoolId: string, input: { name: string; kind: 'rfid' | 'qr' }): Promise<{ id: string; key: string }> {
    const tenant = currentTenant();
    assertCanInSchool('device.manage', schoolId);
    const secret = randomToken(24);
    return this.db.tx(async (trx) => {
      await requireSchool(trx, schoolId);
      await requireModule(trx, schoolId, 'attendance');
      const device = await one(
        trx,
        sql<{ id: string }>`
          insert into app.device (tenant_id, school_id, name, kind, key_hash)
          values (${tenant.id}, ${schoolId}, ${input.name}, ${input.kind}, ${sha256(secret)}) returning id`,
      );
      await recordAudit(trx, tenant.id, { action: 'device.create', entity: 'device', entityId: device!.id, schoolId });
      return { id: device!.id, key: `${device!.id}.${secret}` };
    });
  }

  /**
   * A reader posts the card numbers it saw, each with the time of the tap. Readers buffer while offline and replay
   * later, so the same tap may arrive twice and taps may arrive late: duplicates are dropped by the unique key and
   * the earliest tap of the day decides present or late. A tap never overrides a teacher's mark.
   */
  async recordTaps(deviceKey: string | undefined, taps: { cardUid: string; at: string }[]) {
    const tenant = currentTenant();
    const [deviceId, secret] = (deviceKey ?? '').split('.');
    if (!deviceId || !secret || !/^[0-9a-f-]{36}$/.test(deviceId)) throw new UnauthorizedException('Unknown device');
    return this.db.tx(async (trx) => {
      const device = await one(
        trx,
        sql<{ id: string; schoolId: string; keyHash: string; method: 'rfid' | 'qr' }>`
          select id, school_id as "schoolId", key_hash as "keyHash", kind as method from app.device where id = ${deviceId} and status = 'active'`,
      );
      if (!device || !safeEqual(device.keyHash, sha256(secret))) throw new UnauthorizedException('Unknown device');
      await sql`update app.device set last_seen_at = now() where id = ${device.id}`.execute(trx);

      let fresh = 0;
      let matched = 0;
      const unknown = new Set<string>();
      for (const tap of taps) {
        const at = new Date(tap.at);
        const student = await one(
          trx,
          sql<{ id: string; classId: string }>`
            select s.id, e.class_id as "classId" from app.student s
            join app.enrolment e on e.tenant_id = s.tenant_id and e.student_id = s.id and e.ends_on is null
            where s.school_id = ${device.schoolId} and s.card_uid = ${tap.cardUid} and s.status = 'enrolled'`,
        );
        const inserted = await one(
          trx,
          sql<{ id: string }>`
            insert into app.device_tap (tenant_id, device_id, card_uid, tapped_at, student_id)
            values (${tenant.id}, ${device.id}, ${tap.cardUid}, ${at}, ${student?.id ?? null})
            on conflict (tenant_id, device_id, card_uid, tapped_at) do nothing returning id`,
        );
        if (!inserted) continue;
        fresh++;
        if (!student) {
          unknown.add(tap.cardUid);
          continue;
        }
        matched++;
        await sql`
          insert into app.attendance_mark (tenant_id, student_id, on_date, period, school_id, class_id, status, method, device_id, marked_at)
          select ${tenant.id}, ${student.id}, (${at}::timestamptz at time zone sc.timezone)::date, ${PERIOD}, sc.id, ${student.classId},
                 case when (${at}::timestamptz at time zone sc.timezone)::time > sc.late_after then 'late' else 'present' end,
                 ${device.method}, ${device.id}, ${at}
          from app.school sc where sc.id = ${device.schoolId}
          on conflict (tenant_id, student_id, on_date, period) do update
            set status = excluded.status, marked_at = excluded.marked_at, device_id = excluded.device_id
            where app.attendance_mark.method <> 'manual' and excluded.marked_at < app.attendance_mark.marked_at`.execute(trx);
      }
      return { received: taps.length, new: fresh, matched, unknownCards: [...unknown] };
    });
  }

  /**
   * In-browser scanning by staff: the camera (or a keyboard-wedge reader) gives a card number or an
   * admission number, and the student is marked for today with the same late rule as a gate reader.
   * A teacher can scan only students in their own classes; a teacher's saved register still wins.
   */
  async scan(schoolId: string, code: string): Promise<{ student: string; className: string | null; status: AttendanceStatus; already: boolean }> {
    const tenant = currentTenant();
    const user = currentUser();
    return this.db.tx(async (trx) => {
      const school = await requireSchool(trx, schoolId);
      await requireModule(trx, schoolId, 'attendance');
      const scope = await classScope(trx, 'attendance.take', schoolId);
      const student = await one(
        trx,
        sql<{ id: string; name: string; classId: string | null; className: string | null }>`
          select s.id, s.first_name || ' ' || s.last_name as name, e.class_id as "classId", c.name as "className"
          from app.student s
          left join app.enrolment e on e.tenant_id = s.tenant_id and e.student_id = s.id and e.ends_on is null
          left join app.class c on c.tenant_id = e.tenant_id and c.id = e.class_id
          where s.school_id = ${schoolId} and s.status = 'enrolled' and (s.card_uid = ${code} or s.admission_no = ${code})`,
      );
      if (!student) throw new NotFoundException('No enrolled student matches that code');
      assertClassInScope(scope, student.classId);
      if (!student.classId) throw new BadRequestException('This student is not enrolled in a class');
      const now = new Date();
      const existing = await one(
        trx,
        sql<{ status: AttendanceStatus }>`select status from app.attendance_mark where student_id = ${student.id} and on_date = ${school.today} and period = ${PERIOD}`,
      );
      if (existing) return { student: student.name, className: student.className, status: existing.status, already: true };
      const status: AttendanceStatus = (await this.isLate(trx, schoolId, now)) ? 'late' : 'present';
      await sql`
        insert into app.attendance_mark (tenant_id, student_id, on_date, period, school_id, class_id, status, method, marked_by, marked_at)
        values (${tenant.id}, ${student.id}, ${school.today}, ${PERIOD}, ${schoolId}, ${student.classId}, ${status}, 'qr', ${user.id}, ${now})
        on conflict (tenant_id, student_id, on_date, period) do nothing`.execute(trx);
      return { student: student.name, className: student.className, status, already: false };
    });
  }

  private async isLate(trx: Trx, schoolId: string, at: Date): Promise<boolean> {
    const row = await one(trx, sql<{ late: boolean }>`select (${at}::timestamptz at time zone timezone)::time > late_after as late from app.school where id = ${schoolId}`);
    return row?.late ?? false;
  }

  /* ---------- Internals ---------- */

  private parseDate(input: string | undefined, fallback: string): string {
    if (!input) return fallback;
    const parsed = dateSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Use a date like 2026-12-14');
    return parsed.data;
  }

  private async loadClass(trx: Trx, classId: string, permission: 'attendance.read' | 'attendance.take') {
    const cls = await one(trx, sql<{ id: string; name: string; schoolId: string }>`select id, name, school_id as "schoolId" from app.class where id = ${classId} and status = 'active'`);
    if (!cls) throw new NotFoundException('Not found');
    const school = await requireSchool(trx, cls.schoolId);
    await requireModule(trx, cls.schoolId, 'attendance');
    assertClassInScope(await classScope(trx, permission, cls.schoolId), classId);
    return { ...cls, today: school.today };
  }

  private async view(trx: Trx, cls: { id: string; name: string }, date: string): Promise<RegisterView> {
    const students = await rows(
      trx,
      sql<RegisterView['students'][number]>`
        select s.id, s.last_name || ' ' || s.first_name as name, s.admission_no as "admissionNo", m.status, m.method, m.marked_at as "markedAt"
        from app.enrolment e
        join app.student s on s.tenant_id = e.tenant_id and s.id = e.student_id
        left join app.attendance_mark m on m.tenant_id = s.tenant_id and m.student_id = s.id and m.on_date = ${date} and m.period = ${PERIOD}
        where e.class_id = ${cls.id} and e.ends_on is null
        order by lower(s.last_name), lower(s.first_name)`,
    );
    const reg = await one(
      trx,
      sql<{ takenAt: Date }>`select taken_at as "takenAt" from app.attendance_register where class_id = ${cls.id} and on_date = ${date} and period = ${PERIOD}`,
    );
    return { classId: cls.id, className: cls.name, date, takenAt: reg ? reg.takenAt.toISOString() : null, students };
  }
}
