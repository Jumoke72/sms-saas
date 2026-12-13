import { Body, ConflictException, Controller, Delete, Get, HttpCode, Inject, Injectable, Module, NotFoundException, Param, Post } from '@nestjs/common';
import { sql } from 'kysely';
import {
  classSchema,
  houseSchema,
  sessionSchema,
  subjectSchema,
  teachingAssignmentSchema,
  termSchema,
  type ClassInfo,
  type SchoolSetup,
  type SessionInfo,
} from '@sms/shared';
import { assertCanInSchool, currentTenant } from '../../common/context.js';
import { parseBody, parseId } from '../../common/http.js';
import { currentSession, isDuplicate, requireSchool } from '../../common/scope.js';
import { Db, one, rows, type Trx } from '../../db/database.js';
import { recordAudit } from '../audit/audit.js';

/** Organisation set-up: sessions, terms, classes, houses, subjects and who teaches what. Everything else is scoped to these. */
@Injectable()
export class AcademicsService {
  constructor(@Inject(Db) private readonly db: Db) {}

  setup(schoolId: string): Promise<SchoolSetup> {
    assertCanInSchool('school.read', schoolId);
    return this.db.tx(async (trx) => {
      await requireSchool(trx, schoolId);
      const sessions = await rows(
        trx,
        sql<Omit<SessionInfo, 'terms'>>`
          select id, name, starts_on::text as "startsOn", ends_on::text as "endsOn", is_current as "isCurrent"
          from app.academic_session where school_id = ${schoolId} order by starts_on desc`,
      );
      const terms = await rows(
        trx,
        sql<SessionInfo['terms'][number] & { sessionId: string }>`
          select t.id, t.session_id as "sessionId", t.name, t.starts_on::text as "startsOn", t.ends_on::text as "endsOn", t.is_current as "isCurrent"
          from app.term t join app.academic_session s on s.tenant_id = t.tenant_id and s.id = t.session_id
          where s.school_id = ${schoolId} order by t.starts_on`,
      );
      const classes = await rows(
        trx,
        sql<Omit<ClassInfo, 'teachers'>>`
          select c.id, c.name, c.level,
                 (select count(*)::int from app.enrolment e where e.class_id = c.id and e.ends_on is null) as enrolled
          from app.class c where c.school_id = ${schoolId} and c.status = 'active'
          order by c.level nulls last, c.name`,
      );
      const teachers = await rows(
        trx,
        sql<ClassInfo['teachers'][number] & { classId: string }>`
          select ta.id as "assignmentId", ta.class_id as "classId", ta.teacher_id as "teacherId", u.full_name as "teacherName",
                 ta.subject_id as "subjectId", sub.name as "subjectName"
          from app.teaching_assignment ta
          join app.academic_session s on s.tenant_id = ta.tenant_id and s.id = ta.session_id and s.is_current and s.school_id = ${schoolId}
          join app.user_account u on u.tenant_id = ta.tenant_id and u.id = ta.teacher_id
          left join app.subject sub on sub.tenant_id = ta.tenant_id and sub.id = ta.subject_id
          order by sub.name nulls first, u.full_name`,
      );
      const houses = await rows(trx, sql<{ id: string; name: string }>`select id, name from app.house where school_id = ${schoolId} order by name`);
      const subjects = await rows(
        trx,
        sql<{ id: string; name: string; code: string | null }>`select id, name, code from app.subject where school_id = ${schoolId} order by name`,
      );
      return {
        sessions: sessions.map((s) => ({ ...s, terms: terms.filter((t) => t.sessionId === s.id).map(({ sessionId: _s, ...t }) => t) })),
        classes: classes.map((c) => ({ ...c, teachers: teachers.filter((t) => t.classId === c.id).map(({ classId: _c, ...t }) => t) })),
        houses,
        subjects,
      };
    });
  }

  createSession(schoolId: string, input: { name: string; startsOn: string; endsOn: string; makeCurrent: boolean }) {
    return this.change(schoolId, 'session.create', 'A session with that name already exists', async (trx, tenantId) => {
      if (input.makeCurrent) await sql`update app.academic_session set is_current = false where school_id = ${schoolId} and is_current`.execute(trx);
      return one(
        trx,
        sql<{ id: string }>`
          insert into app.academic_session (tenant_id, school_id, name, starts_on, ends_on, is_current)
          values (${tenantId}, ${schoolId}, ${input.name}, ${input.startsOn}, ${input.endsOn}, ${input.makeCurrent}) returning id`,
      );
    });
  }

  createTerm(schoolId: string, sessionId: string, input: { name: string; startsOn: string; endsOn: string; makeCurrent: boolean }) {
    return this.change(schoolId, 'term.create', 'That session already has a term with that name', async (trx, tenantId) => {
      const session = await one(trx, sql<{ id: string }>`select id from app.academic_session where id = ${sessionId} and school_id = ${schoolId}`);
      if (!session) throw new NotFoundException('Not found');
      if (input.makeCurrent) await sql`update app.term set is_current = false where session_id = ${sessionId}`.execute(trx);
      return one(
        trx,
        sql<{ id: string }>`
          insert into app.term (tenant_id, session_id, name, starts_on, ends_on, is_current)
          values (${tenantId}, ${sessionId}, ${input.name}, ${input.startsOn}, ${input.endsOn}, ${input.makeCurrent}) returning id`,
      );
    });
  }

  createClass(schoolId: string, input: { name: string; level?: number }) {
    return this.change(schoolId, 'class.create', 'A class with that name already exists', (trx, tenantId) =>
      one(trx, sql<{ id: string }>`insert into app.class (tenant_id, school_id, name, level) values (${tenantId}, ${schoolId}, ${input.name}, ${input.level ?? null}) returning id`),
    );
  }

  createHouse(schoolId: string, input: { name: string }) {
    return this.change(schoolId, 'house.create', 'A house with that name already exists', (trx, tenantId) =>
      one(trx, sql<{ id: string }>`insert into app.house (tenant_id, school_id, name) values (${tenantId}, ${schoolId}, ${input.name}) returning id`),
    );
  }

  createSubject(schoolId: string, input: { name: string; code?: string }) {
    return this.change(schoolId, 'subject.create', 'A subject with that name already exists', (trx, tenantId) =>
      one(trx, sql<{ id: string }>`insert into app.subject (tenant_id, school_id, name, code) values (${tenantId}, ${schoolId}, ${input.name}, ${input.code ?? null}) returning id`),
    );
  }

  /** Assigns a class teacher (no subject) or a subject teacher for the current session. This is what gives a teacher access to the class. */
  assignTeacher(schoolId: string, classId: string, input: { teacherId: string; subjectId: string | null }) {
    return this.change(schoolId, 'teaching.assign', 'That teacher is already assigned', async (trx, tenantId) => {
      const session = await currentSession(trx, schoolId);
      const cls = await one(trx, sql<{ id: string }>`select id from app.class where id = ${classId} and school_id = ${schoolId}`);
      const teacher = await one(
        trx,
        sql<{ id: string }>`
          select u.id from app.user_account u
          where u.id = ${input.teacherId} and exists (
            select 1 from app.role_assignment r where r.user_id = u.id and r.role = 'teacher' and (r.school_id = ${schoolId} or r.school_id is null))`,
      );
      if (!cls || !teacher) throw new NotFoundException('Not found');
      if (input.subjectId) {
        const subject = await one(trx, sql<{ id: string }>`select id from app.subject where id = ${input.subjectId} and school_id = ${schoolId}`);
        if (!subject) throw new NotFoundException('Not found');
      }
      return one(
        trx,
        sql<{ id: string }>`
          insert into app.teaching_assignment (tenant_id, session_id, class_id, subject_id, teacher_id)
          values (${tenantId}, ${session.id}, ${classId}, ${input.subjectId}, ${input.teacherId}) returning id`,
      );
    });
  }

  async unassignTeacher(schoolId: string, assignmentId: string): Promise<void> {
    await this.change(schoolId, 'teaching.unassign', '', async (trx) => {
      const removed = await one(
        trx,
        sql<{ id: string }>`
          delete from app.teaching_assignment ta using app.class c
          where ta.id = ${assignmentId} and c.tenant_id = ta.tenant_id and c.id = ta.class_id and c.school_id = ${schoolId} returning ta.id`,
      );
      if (!removed) throw new NotFoundException('Not found');
      return removed;
    });
  }

  /** Shared wrapper: permission, school check, the write, an audit entry, and a friendly answer to duplicates. */
  private async change(
    schoolId: string,
    action: string,
    duplicateMessage: string,
    write: (trx: Trx, tenantId: string) => Promise<{ id: string } | undefined>,
  ): Promise<{ id: string }> {
    const tenant = currentTenant();
    assertCanInSchool('academics.manage', schoolId);
    try {
      return await this.db.tx(async (trx) => {
        await requireSchool(trx, schoolId);
        const row = await write(trx, tenant.id);
        if (!row) throw new NotFoundException('Not found');
        await recordAudit(trx, tenant.id, { action, entity: action.split('.')[0]!, entityId: row.id, schoolId });
        return row;
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException(duplicateMessage);
      throw err;
    }
  }
}

@Controller('schools/:schoolId')
export class AcademicsController {
  constructor(@Inject(AcademicsService) private readonly academics: AcademicsService) {}

  @Get('setup')
  setup(@Param('schoolId') schoolId: string) {
    return this.academics.setup(parseId(schoolId));
  }

  @Post('sessions')
  createSession(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.academics.createSession(parseId(schoolId), parseBody(sessionSchema, body));
  }

  @Post('sessions/:sessionId/terms')
  createTerm(@Param('schoolId') schoolId: string, @Param('sessionId') sessionId: string, @Body() body: unknown) {
    return this.academics.createTerm(parseId(schoolId), parseId(sessionId), parseBody(termSchema, body));
  }

  @Post('classes')
  createClass(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.academics.createClass(parseId(schoolId), parseBody(classSchema, body));
  }

  @Post('houses')
  createHouse(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.academics.createHouse(parseId(schoolId), parseBody(houseSchema, body));
  }

  @Post('subjects')
  createSubject(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.academics.createSubject(parseId(schoolId), parseBody(subjectSchema, body));
  }

  @Post('classes/:classId/teachers')
  assignTeacher(@Param('schoolId') schoolId: string, @Param('classId') classId: string, @Body() body: unknown) {
    return this.academics.assignTeacher(parseId(schoolId), parseId(classId), parseBody(teachingAssignmentSchema, body));
  }

  @Delete('teaching-assignments/:id')
  @HttpCode(204)
  async unassignTeacher(@Param('schoolId') schoolId: string, @Param('id') id: string) {
    await this.academics.unassignTeacher(parseId(schoolId), parseId(id));
  }
}

@Module({ controllers: [AcademicsController], providers: [AcademicsService] })
export class AcademicsModule {}
