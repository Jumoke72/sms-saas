import { Body, ConflictException, Controller, Delete, Get, HttpCode, Inject, Injectable, Module, NotFoundException, Param, Post } from '@nestjs/common';
import { sql } from 'kysely';
import { periodSchema, scheduleEntrySchema, type PeriodInfo, type TimetableView } from '@sms/shared';
import { assertCanInSchool, currentTenant } from '../../common/context.js';
import { parseBody, parseId } from '../../common/http.js';
import { assertClassInScope, classScope, isDuplicate, requireSchool } from '../../common/scope.js';
import { Db, one, rows } from '../../db/database.js';
import { recordAudit } from '../audit/audit.js';

/** The weekly timetable: periods per school, one entry per class, day and period, clash rules in the database. */
@Injectable()
export class TimetableService {
  constructor(@Inject(Db) private readonly db: Db) {}

  async createPeriod(schoolId: string, input: { name: string; startsAt: string; endsAt: string }): Promise<{ id: string }> {
    const tenant = currentTenant();
    assertCanInSchool('timetable.manage', schoolId);
    try {
      return await this.db.tx(async (trx) => {
        await requireSchool(trx, schoolId);
        const period = await one(
          trx,
          sql<{ id: string }>`
            insert into app.period (tenant_id, school_id, name, starts_at, ends_at)
            values (${tenant.id}, ${schoolId}, ${input.name}, ${input.startsAt}, ${input.endsAt}) returning id`,
        );
        await recordAudit(trx, tenant.id, { action: 'period.create', entity: 'period', entityId: period!.id, schoolId });
        return period!;
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException('A period with that name already exists');
      throw err;
    }
  }

  /** The week for one class. Teachers see it read-only for their own classes. */
  timetable(classId: string): Promise<TimetableView> {
    return this.db.tx(async (trx) => {
      const cls = await one(trx, sql<{ id: string; name: string; schoolId: string }>`select id, name, school_id as "schoolId" from app.class where id = ${classId}`);
      if (!cls) throw new NotFoundException('Not found');
      await requireSchool(trx, cls.schoolId);
      assertClassInScope(await classScope(trx, 'school.read', cls.schoolId), classId);
      const periods = await rows(
        trx,
        sql<PeriodInfo>`select id, name, starts_at::text as "startsAt", ends_at::text as "endsAt" from app.period where school_id = ${cls.schoolId} order by starts_at`,
      );
      const entries = await rows(
        trx,
        sql<TimetableView['entries'][number]>`
          select e.id, e.day, e.period_id as "periodId", s.name as "subjectName", e.teacher_id as "teacherId", u.full_name as "teacherName", e.room
          from app.schedule_entry e
          join app.subject s on s.tenant_id = e.tenant_id and s.id = e.subject_id
          left join app.user_account u on u.tenant_id = e.tenant_id and u.id = e.teacher_id
          where e.class_id = ${classId}`,
      );
      return { classId, className: cls.name, periods, entries };
    });
  }

  /** Writes one cell. The unique indexes turn a class, teacher or room clash into a refusal naming the clash. */
  async setEntry(classId: string, input: { day: number; periodId: string; subjectId: string; teacherId: string | null; room?: string }): Promise<{ id: string }> {
    const tenant = currentTenant();
    return this.db
      .tx(async (trx) => {
        const cls = await one(trx, sql<{ id: string; schoolId: string }>`select id, school_id as "schoolId" from app.class where id = ${classId} and status = 'active'`);
        if (!cls) throw new NotFoundException('Not found');
        assertCanInSchool('timetable.manage', cls.schoolId);
        const ok = await one(
          trx,
          sql<{ ok: boolean }>`
            select exists (select 1 from app.period where id = ${input.periodId} and school_id = ${cls.schoolId})
               and exists (select 1 from app.subject where id = ${input.subjectId} and school_id = ${cls.schoolId}) as ok`,
        );
        if (!ok?.ok) throw new NotFoundException('Not found');
        if (input.teacherId) {
          const teacher = await one(
            trx,
            sql<{ id: string }>`
              select user_id as id from app.role_assignment
              where user_id = ${input.teacherId} and role = 'teacher' and (school_id = ${cls.schoolId} or school_id is null)`,
          );
          if (!teacher) throw new NotFoundException('Not found');
        }
        // Replacing what is on this class, day and period is an update, not a clash.
        await sql`delete from app.schedule_entry where class_id = ${classId} and day = ${input.day} and period_id = ${input.periodId}`.execute(trx);
        const entry = await one(
          trx,
          sql<{ id: string }>`
            insert into app.schedule_entry (tenant_id, school_id, class_id, day, period_id, subject_id, teacher_id, room)
            values (${tenant.id}, ${cls.schoolId}, ${classId}, ${input.day}, ${input.periodId}, ${input.subjectId}, ${input.teacherId}, ${input.room ?? null})
            returning id`,
        );
        await recordAudit(trx, tenant.id, { action: 'timetable.set', entity: 'class', entityId: classId, schoolId: cls.schoolId, detail: { day: input.day, periodId: input.periodId } });
        return entry!;
      })
      .catch((err: unknown) => {
        if (!isDuplicate(err)) throw err;
        const detail = String((err as { constraint?: string }).constraint ?? '');
        if (detail.includes('teacher')) throw new ConflictException('That teacher is already teaching another class at that time');
        if (detail.includes('room')) throw new ConflictException('That room is already in use at that time');
        throw new ConflictException('That slot is already filled');
      });
  }

  async removeEntry(entryId: string): Promise<void> {
    const tenant = currentTenant();
    await this.db.tx(async (trx) => {
      const entry = await one(trx, sql<{ id: string; schoolId: string; classId: string }>`select id, school_id as "schoolId", class_id as "classId" from app.schedule_entry where id = ${entryId}`);
      if (!entry) throw new NotFoundException('Not found');
      assertCanInSchool('timetable.manage', entry.schoolId);
      await sql`delete from app.schedule_entry where id = ${entryId}`.execute(trx);
      await recordAudit(trx, tenant.id, { action: 'timetable.remove', entity: 'class', entityId: entry.classId, schoolId: entry.schoolId });
    });
  }
}

@Controller()
export class TimetableController {
  constructor(@Inject(TimetableService) private readonly timetable: TimetableService) {}

  @Post('schools/:schoolId/periods')
  createPeriod(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.timetable.createPeriod(parseId(schoolId), parseBody(periodSchema, body));
  }

  @Get('classes/:classId/timetable')
  view(@Param('classId') classId: string) {
    return this.timetable.timetable(parseId(classId));
  }

  @Post('classes/:classId/timetable')
  setEntry(@Param('classId') classId: string, @Body() body: unknown) {
    return this.timetable.setEntry(parseId(classId), parseBody(scheduleEntrySchema, body));
  }

  @Delete('timetable/:entryId')
  @HttpCode(204)
  removeEntry(@Param('entryId') entryId: string) {
    return this.timetable.removeEntry(parseId(entryId));
  }
}

@Module({ controllers: [TimetableController], providers: [TimetableService] })
export class TimetableModule {}
