import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { sql } from 'kysely';
import {
  dateSchema,
  emailSchema,
  phoneSchema,
  type AdmitStudentInput,
  type GuardianInput,
  type ImportReport,
  type Page,
  type StudentProfile,
  type StudentRow,
  type StudentStatus,
} from '@sms/shared';
import { assertCanInSchool, currentTenant } from '../../common/context.js';
import { assertClassInScope, classScope, currentSession, isDuplicate, requireModule, requireSchool } from '../../common/scope.js';
import { Db, one, rows, type Trx } from '../../db/database.js';
import { recordAudit } from '../audit/audit.js';
import { parseCsv, toRecords } from './csv.js';

const PAGE_SIZE = 25;
const MAX_IMPORT_ROWS = 2000;

interface NewStudent {
  admissionNo?: string;
  firstName: string;
  lastName: string;
  otherNames?: string;
  dateOfBirth: string;
  gender: 'female' | 'male';
  houseId?: string | null;
  cardUid?: string;
  classId: string;
  guardian?: GuardianInput;
  consentGiven: boolean;
  consentBy?: string;
}

@Injectable()
export class StudentsService {
  constructor(@Inject(Db) private readonly db: Db) {}

  /* ---------- Reading ---------- */

  list(schoolId: string, filter: { q?: string; classId?: string; status?: StudentStatus; page: number }): Promise<Page<StudentRow>> {
    return this.db.tx(async (trx) => {
      await requireSchool(trx, schoolId);
      await requireModule(trx, schoolId, 'students');
      const scope = await classScope(trx, 'student.read', schoolId);
      if (filter.classId) assertClassInScope(scope, filter.classId);
      const like = filter.q ? `%${filter.q.toLowerCase().replace(/[%_\\]/g, '\\$&')}%` : null;
      const status = filter.status ?? 'enrolled';
      const where = sql`
        s.school_id = ${schoolId} and s.status = ${status}
        ${scope === 'all' ? sql`` : sql`and e.class_id = any(${scope}::uuid[])`}
        ${filter.classId ? sql`and e.class_id = ${filter.classId}` : sql``}
        ${like ? sql`and (lower(s.first_name || ' ' || s.last_name) like ${like} or lower(s.last_name || ' ' || s.first_name) like ${like} or lower(s.admission_no) like ${like})` : sql``}`;
      const from = sql`
        from app.student s
        left join app.enrolment e on e.tenant_id = s.tenant_id and e.student_id = s.id and e.ends_on is null
        left join app.class c on c.tenant_id = e.tenant_id and c.id = e.class_id
        left join app.house h on h.tenant_id = s.tenant_id and h.id = s.house_id`;
      const total = (await one(trx, sql<{ n: number }>`select count(*)::int as n ${from} where ${where}`))!.n;
      const items = await rows(
        trx,
        sql<StudentRow>`
          select s.id, s.admission_no as "admissionNo", s.first_name as "firstName", s.last_name as "lastName",
                 e.class_id as "classId", c.name as "className", h.name as "houseName", s.status,
                 (select u.full_name from app.student_guardian g join app.user_account u on u.tenant_id = g.tenant_id and u.id = g.user_id
                  where g.student_id = s.id order by g.is_fee_payer desc, g.created_at limit 1) as "guardianName"
          ${from} where ${where}
          order by lower(s.last_name), lower(s.first_name), s.id
          limit ${PAGE_SIZE} offset ${(filter.page - 1) * PAGE_SIZE}`,
      );
      return { items, total, page: filter.page, pageSize: PAGE_SIZE };
    });
  }

  profile(studentId: string): Promise<StudentProfile> {
    return this.db.tx(async (trx) => {
      const base = await this.load(trx, studentId, 'student.read');
      const guardians = await rows(
        trx,
        sql<StudentProfile['guardians'][number]>`
          select g.user_id as "userId", u.full_name as "fullName", u.phone, u.email, g.relationship,
                 g.is_fee_payer as "isFeePayer", g.can_pick_up as "canPickUp"
          from app.student_guardian g join app.user_account u on u.tenant_id = g.tenant_id and u.id = g.user_id
          where g.student_id = ${studentId} order by g.is_fee_payer desc, u.full_name`,
      );
      const enrolments = await rows(
        trx,
        sql<StudentProfile['enrolments'][number]>`
          select e.id, s.name as "sessionName", c.name as "className", e.starts_on::text as "startsOn", e.ends_on::text as "endsOn", e.outcome
          from app.enrolment e
          join app.academic_session s on s.tenant_id = e.tenant_id and s.id = e.session_id
          join app.class c on c.tenant_id = e.tenant_id and c.id = e.class_id
          where e.student_id = ${studentId} order by e.starts_on desc, e.ends_on desc nulls first`,
      );
      const counts = await one(
        trx,
        sql<{ present: number; late: number; absent: number }>`
          select count(*) filter (where m.status = 'present')::int as present,
                 count(*) filter (where m.status = 'late')::int as late,
                 count(*) filter (where m.status = 'absent')::int as absent
          from app.attendance_mark m
          join app.academic_session s on s.tenant_id = m.tenant_id and s.school_id = m.school_id and s.is_current
          where m.student_id = ${studentId} and m.on_date between s.starts_on and s.ends_on`,
      );
      const recent = await rows(
        trx,
        sql<StudentProfile['attendance']['recent'][number]>`
          select on_date::text as date, status, method from app.attendance_mark where student_id = ${studentId} order by on_date desc limit 14`,
      );
      return { ...base, guardians, enrolments, attendance: { ...(counts ?? { present: 0, late: 0, absent: 0 }), recent } };
    });
  }

  /* ---------- Writing ---------- */

  async admit(schoolId: string, input: AdmitStudentInput): Promise<{ id: string; admissionNo: string }> {
    const tenant = currentTenant();
    assertCanInSchool('student.manage', schoolId);
    try {
      return await this.db.tx(async (trx) => {
        const school = await requireSchool(trx, schoolId);
        await requireModule(trx, schoolId, 'students');
        const session = await currentSession(trx, schoolId);
        await this.checkClassAndHouse(trx, schoolId, input.classId, input.houseId ?? null);
        const created = await this.insertStudent(trx, tenant.id, schoolId, session, school.today, input);
        await recordAudit(trx, tenant.id, { action: 'student.admit', entity: 'student', entityId: created.id, schoolId, detail: { classId: input.classId } });
        return created;
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException('Another student at this school already has that admission number or card');
      throw err;
    }
  }

  async update(studentId: string, patch: Partial<Pick<NewStudent, 'firstName' | 'lastName' | 'otherNames' | 'dateOfBirth' | 'gender' | 'houseId' | 'cardUid'>>) {
    const tenant = currentTenant();
    try {
      return await this.db.tx(async (trx) => {
        const student = await this.load(trx, studentId, 'student.manage');
        if (patch.houseId) await this.checkClassAndHouse(trx, student.schoolId, null, patch.houseId);
        await sql`
          update app.student set
            first_name = ${patch.firstName ?? student.firstName},
            last_name = ${patch.lastName ?? student.lastName},
            other_names = ${patch.otherNames ?? student.otherNames},
            date_of_birth = ${patch.dateOfBirth ?? student.dateOfBirth},
            gender = ${patch.gender ?? student.gender},
            house_id = ${patch.houseId === undefined ? student.houseId : patch.houseId},
            card_uid = ${patch.cardUid ?? student.cardUid}
          where id = ${studentId}`.execute(trx);
        await recordAudit(trx, tenant.id, { action: 'student.update', entity: 'student', entityId: studentId, schoolId: student.schoolId, detail: { fields: Object.keys(patch) } });
        return { id: studentId };
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException('Another student at this school already uses that card');
      throw err;
    }
  }

  async addGuardian(studentId: string, input: GuardianInput) {
    const tenant = currentTenant();
    return this.db.tx(async (trx) => {
      const student = await this.load(trx, studentId, 'student.manage');
      const userId = await this.linkGuardian(trx, tenant.id, student.schoolId, studentId, input);
      await recordAudit(trx, tenant.id, { action: 'student.guardian_add', entity: 'student', entityId: studentId, schoolId: student.schoolId, detail: { guardianId: userId } });
      return { userId };
    });
  }

  /** Moving class closes the open enrolment and opens a new one, so the history shows both. */
  async move(studentId: string, classId: string) {
    const tenant = currentTenant();
    return this.db.tx(async (trx) => {
      const student = await this.load(trx, studentId, 'student.manage');
      if (student.status !== 'enrolled') throw new ConflictException('Only an enrolled student can change class');
      if (student.classId === classId) return { id: studentId };
      const school = await requireSchool(trx, student.schoolId);
      const session = await currentSession(trx, student.schoolId);
      await this.checkClassAndHouse(trx, student.schoolId, classId, null);
      await sql`update app.enrolment set ends_on = ${school.today}, outcome = 'moved' where student_id = ${studentId} and ends_on is null`.execute(trx);
      await sql`
        insert into app.enrolment (tenant_id, student_id, session_id, class_id, starts_on)
        values (${tenant.id}, ${studentId}, ${session.id}, ${classId}, ${school.today})`.execute(trx);
      await recordAudit(trx, tenant.id, { action: 'student.move', entity: 'student', entityId: studentId, schoolId: student.schoolId, detail: { from: student.classId, to: classId } });
      return { id: studentId };
    });
  }

  async withdraw(studentId: string, outcome: 'withdrawn' | 'transferred' | 'graduated', on?: string) {
    const tenant = currentTenant();
    return this.db.tx(async (trx) => {
      const student = await this.load(trx, studentId, 'student.manage');
      if (student.status !== 'enrolled') throw new ConflictException('This student is not currently enrolled');
      const school = await requireSchool(trx, student.schoolId);
      const date = on ?? school.today;
      await sql`update app.enrolment set ends_on = ${date}, outcome = ${outcome} where student_id = ${studentId} and ends_on is null`.execute(trx);
      await sql`update app.student set status = ${outcome === 'graduated' ? 'graduated' : 'withdrawn'} where id = ${studentId}`.execute(trx);
      await recordAudit(trx, tenant.id, { action: 'student.withdraw', entity: 'student', entityId: studentId, schoolId: student.schoolId, detail: { outcome, on: date } });
      return { id: studentId };
    });
  }

  /* ---------- Spreadsheet import ---------- */

  /**
   * Validates the whole sheet and reports every problem by row. Nothing is written on a dry run, and nothing is
   * written at all unless every row is valid: an import either brings in the whole school list or none of it.
   */
  async importCsv(schoolId: string, input: { csv: string; dryRun: boolean; createMissing: boolean }): Promise<ImportReport> {
    const tenant = currentTenant();
    assertCanInSchool('student.manage', schoolId);
    const { records, missingColumns } = toRecords(parseCsv(input.csv));
    if (missingColumns.length) throw new BadRequestException(`The sheet is missing these columns: ${missingColumns.join(', ')}`);
    if (records.length === 0) throw new BadRequestException('The sheet has no rows under the header');
    if (records.length > MAX_IMPORT_ROWS) throw new BadRequestException(`Import at most ${MAX_IMPORT_ROWS} rows at a time`);

    return this.db.tx(async (trx) => {
      const school = await requireSchool(trx, schoolId);
      await requireModule(trx, schoolId, 'students');
      const session = await currentSession(trx, schoolId);
      const byName = async (table: 'class' | 'house') =>
        new Map((await rows(trx, sql<{ id: string; name: string }>`select id, name from ${sql.table(`app.${table}`)} where school_id = ${schoolId}`)).map((r) => [r.name.toLowerCase(), r.id]));
      const classes = await byName('class');
      const houses = await byName('house');
      const existing = await rows(trx, sql<{ admissionNo: string; cardUid: string | null }>`select admission_no as "admissionNo", card_uid as "cardUid" from app.student where school_id = ${schoolId}`);
      const takenNo = new Set(existing.map((e) => e.admissionNo.toLowerCase()));
      const takenCard = new Set(existing.flatMap((e) => (e.cardUid ? [e.cardUid.toLowerCase()] : [])));

      const errors: ImportReport['errors'] = [];
      const missing = { classes: new Set<string>(), houses: new Set<string>() };
      const parsed: (Omit<NewStudent, 'classId' | 'houseId'> & { className: string; houseName: string })[] = [];

      records.forEach((r, i) => {
        const row = i + 2; // row 1 is the header
        const fail = (field: string, message: string) => errors.push({ row, field, message });
        if (!r.first_name) fail('first_name', 'First name is missing');
        if (!r.last_name) fail('last_name', 'Last name is missing');
        const dob = dateSchema.safeParse(r.date_of_birth);
        if (!dob.success) fail('date_of_birth', 'Use a date like 2014-05-03 or 03/05/2014');
        const g = r.gender.toLowerCase();
        const gender = ['f', 'female', 'girl'].includes(g) ? 'female' : ['m', 'male', 'boy'].includes(g) ? 'male' : null;
        if (!gender) fail('gender', 'Use female or male');
        if (!r.class) fail('class', 'Class is missing');
        else if (!classes.has(r.class.toLowerCase())) {
          missing.classes.add(r.class);
          if (!input.createMissing) fail('class', `Class "${r.class}" does not exist yet`);
        }
        if (r.house && !houses.has(r.house.toLowerCase())) {
          missing.houses.add(r.house);
          if (!input.createMissing) fail('house', `House "${r.house}" does not exist yet`);
        }
        if (r.admission_no) {
          const key = r.admission_no.toLowerCase();
          if (takenNo.has(key)) fail('admission_no', `Admission number ${r.admission_no} is already used`);
          takenNo.add(key);
        }
        if (r.card_uid) {
          const key = r.card_uid.toLowerCase();
          if (takenCard.has(key)) fail('card_uid', `Card ${r.card_uid} is already used`);
          takenCard.add(key);
        }
        let guardian: GuardianInput | undefined;
        if (r.guardian_name || r.guardian_phone) {
          const phone = phoneSchema.safeParse(r.guardian_phone);
          const email = r.guardian_email ? emailSchema.safeParse(r.guardian_email) : null;
          if (!r.guardian_name) fail('guardian_name', 'Guardian name is missing');
          if (!phone.success) fail('guardian_phone', 'Enter a valid phone number for the guardian');
          if (email && !email.success) fail('guardian_email', 'Enter a valid email address for the guardian');
          if (r.guardian_name && phone.success && (!email || email.success)) {
            guardian = { fullName: r.guardian_name, phone: phone.data, email: email?.data, relationship: r.guardian_relationship || 'Guardian', isFeePayer: true, canPickUp: true };
          }
        }
        if (dob.success && gender && r.first_name && r.last_name && r.class) {
          parsed.push({
            admissionNo: r.admission_no || undefined, firstName: r.first_name, lastName: r.last_name, otherNames: r.other_names || undefined,
            dateOfBirth: dob.data, gender, cardUid: r.card_uid || undefined, guardian, consentGiven: false,
            className: r.class, houseName: r.house,
          });
        }
      });

      const report: ImportReport = {
        rows: records.length,
        valid: records.length - new Set(errors.map((e) => e.row)).size,
        imported: 0,
        committed: false,
        errors: errors.slice(0, 500),
        missing: { classes: [...missing.classes], houses: [...missing.houses] },
      };
      if (input.dryRun || errors.length > 0) return report;

      for (const name of missing.classes) {
        const c = await one(trx, sql<{ id: string }>`insert into app.class (tenant_id, school_id, name) values (${tenant.id}, ${schoolId}, ${name}) returning id`);
        classes.set(name.toLowerCase(), c!.id);
      }
      for (const name of missing.houses) {
        const h = await one(trx, sql<{ id: string }>`insert into app.house (tenant_id, school_id, name) values (${tenant.id}, ${schoolId}, ${name}) returning id`);
        houses.set(name.toLowerCase(), h!.id);
      }
      for (const p of parsed) {
        const { className, houseName, ...student } = p;
        await this.insertStudent(trx, tenant.id, schoolId, session, school.today, {
          ...student,
          classId: classes.get(className.toLowerCase())!,
          houseId: houseName ? houses.get(houseName.toLowerCase())! : null,
        });
      }
      await recordAudit(trx, tenant.id, { action: 'student.import', entity: 'student', schoolId, detail: { rows: parsed.length } });
      return { ...report, imported: parsed.length, committed: true };
    }).catch((err: unknown) => {
      if (isDuplicate(err)) throw new ConflictException('A guardian email or phone number in the sheet clashes with an existing account. Nothing was imported.');
      throw err;
    });
  }

  /* ---------- Internals ---------- */

  /** Loads a student the caller may act on: the role must permit it and, for a teacher, the student must be in one of their classes. */
  private async load(trx: Trx, studentId: string, permission: 'student.read' | 'student.manage') {
    const student = await one(
      trx,
      sql<Omit<StudentProfile, 'guardians' | 'enrolments' | 'attendance'>>`
        select s.id, s.school_id as "schoolId", s.admission_no as "admissionNo", s.first_name as "firstName", s.last_name as "lastName",
               s.other_names as "otherNames", s.date_of_birth::text as "dateOfBirth", s.gender, s.status, s.house_id as "houseId", h.name as "houseName",
               s.card_uid as "cardUid", e.class_id as "classId", c.name as "className", s.consent_given_at as "consentGivenAt", s.consent_by as "consentBy"
        from app.student s
        left join app.house h on h.tenant_id = s.tenant_id and h.id = s.house_id
        left join app.enrolment e on e.tenant_id = s.tenant_id and e.student_id = s.id and e.ends_on is null
        left join app.class c on c.tenant_id = e.tenant_id and c.id = e.class_id
        where s.id = ${studentId}`,
    );
    if (!student) throw new NotFoundException('Not found');
    await requireModule(trx, student.schoolId, 'students');
    const scope = await classScope(trx, permission, student.schoolId);
    assertClassInScope(scope, student.classId);
    return student;
  }

  private async checkClassAndHouse(trx: Trx, schoolId: string, classId: string | null, houseId: string | null): Promise<void> {
    if (classId) {
      const cls = await one(trx, sql<{ id: string }>`select id from app.class where id = ${classId} and school_id = ${schoolId} and status = 'active'`);
      if (!cls) throw new NotFoundException('Not found');
    }
    if (houseId) {
      const house = await one(trx, sql<{ id: string }>`select id from app.house where id = ${houseId} and school_id = ${schoolId}`);
      if (!house) throw new NotFoundException('Not found');
    }
  }

  private async insertStudent(trx: Trx, tenantId: string, schoolId: string, session: { id: string; startsOn: string }, today: string, input: NewStudent) {
    const admissionNo = input.admissionNo ?? (await this.nextAdmissionNo(trx, schoolId, session.startsOn.slice(0, 4)));
    const student = await one(
      trx,
      sql<{ id: string }>`
        insert into app.student (tenant_id, school_id, admission_no, first_name, last_name, other_names, date_of_birth, gender, house_id, card_uid, consent_given_at, consent_by)
        values (${tenantId}, ${schoolId}, ${admissionNo}, ${input.firstName}, ${input.lastName}, ${input.otherNames ?? null}, ${input.dateOfBirth}, ${input.gender},
                ${input.houseId ?? null}, ${input.cardUid ?? null}, ${input.consentGiven ? sql`now()` : null}, ${input.consentGiven ? (input.consentBy ?? input.guardian?.fullName ?? null) : null})
        returning id`,
    );
    await sql`
      insert into app.enrolment (tenant_id, student_id, session_id, class_id, starts_on)
      values (${tenantId}, ${student!.id}, ${session.id}, ${input.classId}, ${today})`.execute(trx);
    if (input.guardian) await this.linkGuardian(trx, tenantId, schoolId, student!.id, input.guardian);
    return { id: student!.id, admissionNo };
  }

  /** Numbers look like 2026/0001 and count up within the school. The unique index is the final guard against a clash. */
  private async nextAdmissionNo(trx: Trx, schoolId: string, year: string): Promise<string> {
    const row = await one(
      trx,
      sql<{ n: number }>`
        select coalesce(max(substring(admission_no from '^\\d{4}/(\\d+)$')::int), 0) as n
        from app.student where school_id = ${schoolId} and admission_no like ${`${year}/%`}`,
    );
    return `${year}/${String((row?.n ?? 0) + 1).padStart(4, '0')}`;
  }

  /** A guardian is one account per phone number in the tenant, so a parent with three children signs in once. */
  private async linkGuardian(trx: Trx, tenantId: string, schoolId: string, studentId: string, g: GuardianInput): Promise<string> {
    let account = await one(trx, sql<{ id: string }>`select id from app.user_account where phone = ${g.phone}`);
    if (!account) {
      account = await one(
        trx,
        sql<{ id: string }>`insert into app.user_account (tenant_id, full_name, phone, email) values (${tenantId}, ${g.fullName}, ${g.phone}, ${g.email ?? null}) returning id`,
      );
    }
    await sql`
      insert into app.role_assignment (tenant_id, user_id, role, school_id) values (${tenantId}, ${account!.id}, 'guardian', ${schoolId})
      on conflict do nothing`.execute(trx);
    await sql`
      insert into app.student_guardian (tenant_id, student_id, user_id, relationship, is_fee_payer, can_pick_up)
      values (${tenantId}, ${studentId}, ${account!.id}, ${g.relationship}, ${g.isFeePayer}, ${g.canPickUp})
      on conflict (tenant_id, student_id, user_id) do update set relationship = excluded.relationship, is_fee_payer = excluded.is_fee_payer, can_pick_up = excluded.can_pick_up`.execute(trx);
    return account!.id;
  }
}
