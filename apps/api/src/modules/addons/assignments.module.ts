import { BadRequestException, Body, Controller, Get, Inject, Injectable, Module, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { sql } from 'kysely';
import { assignmentSchema, assignmentScoresSchema, type AssignmentRow, type AssignmentScoreRow } from '@sms/shared';
import { assertCanInSchool, currentTenant, currentUser } from '../../common/context.js';
import { parseBody, parseId } from '../../common/http.js';
import { assertClassInScope, classScope, requireModule, requireSchool } from '../../common/scope.js';
import { Db, one, rows, type Trx } from '../../db/database.js';
import { recordAudit } from '../audit/audit.js';

/**
 * Assignments and quizzes, kept to the decided scope: set work, record submissions and scores.
 * A teacher reaches only their own classes; scores can be copied into continuous assessment at exam time.
 */
@Injectable()
export class AssignmentsService {
  constructor(@Inject(Db) private readonly db: Db) {}

  private async enter(trx: Trx, schoolId: string) {
    assertCanInSchool('assignment.manage', schoolId);
    await requireSchool(trx, schoolId);
    await requireModule(trx, schoolId, 'assignments');
    return classScope(trx, 'assignment.manage', schoolId);
  }

  list(schoolId: string): Promise<AssignmentRow[]> {
    return this.db.tx(async (trx) => {
      const scope = await this.enter(trx, schoolId);
      return rows(
        trx,
        sql<AssignmentRow>`
          select a.id, a.title, c.name as "className", s.name as "subjectName", a.due_on::text as "dueOn", a.max_score as "maxScore",
                 (select count(*)::int from app.assignment_score x where x.assignment_id = a.id and x.submitted) as submitted,
                 (select count(*)::int from app.assignment_score x where x.assignment_id = a.id and x.score is not null) as graded,
                 (select count(*)::int from app.enrolment e where e.class_id = a.class_id and e.ends_on is null) as enrolled
          from app.assignment a
          join app.class c on c.tenant_id = a.tenant_id and c.id = a.class_id
          join app.subject s on s.tenant_id = a.tenant_id and s.id = a.subject_id
          where a.school_id = ${schoolId} ${scope === 'all' ? sql`` : sql`and a.class_id = any(${scope}::uuid[])`}
          order by a.due_on desc, a.created_at desc limit 100`,
      );
    });
  }

  async create(schoolId: string, input: { classId: string; subjectId: string; title: string; instructions?: string; dueOn: string; maxScore: number }): Promise<{ id: string }> {
    const tenant = currentTenant();
    return this.db.tx(async (trx) => {
      const scope = await this.enter(trx, schoolId);
      assertClassInScope(scope, input.classId);
      const ok = await one(
        trx,
        sql<{ ok: boolean }>`
          select exists (select 1 from app.class where id = ${input.classId} and school_id = ${schoolId} and status = 'active')
             and exists (select 1 from app.subject where id = ${input.subjectId} and school_id = ${schoolId}) as ok`,
      );
      if (!ok?.ok) throw new NotFoundException('Not found');
      const assignment = await one(
        trx,
        sql<{ id: string }>`
          insert into app.assignment (tenant_id, school_id, class_id, subject_id, title, instructions, due_on, max_score, created_by)
          values (${tenant.id}, ${schoolId}, ${input.classId}, ${input.subjectId}, ${input.title}, ${input.instructions ?? null}, ${input.dueOn}, ${input.maxScore}, ${currentUser().id})
          returning id`,
      );
      await recordAudit(trx, tenant.id, { action: 'assignment.create', entity: 'assignment', entityId: assignment!.id, schoolId, detail: { classId: input.classId } });
      return assignment!;
    });
  }

  scores(assignmentId: string): Promise<AssignmentScoreRow[]> {
    return this.db.tx(async (trx) => {
      const assignment = await this.load(trx, assignmentId);
      return rows(
        trx,
        sql<AssignmentScoreRow>`
          select st.id as "studentId", st.last_name || ' ' || st.first_name as name, st.admission_no as "admissionNo",
                 coalesce(x.submitted, false) as submitted, x.score::float as score
          from app.enrolment e
          join app.student st on st.tenant_id = e.tenant_id and st.id = e.student_id
          left join app.assignment_score x on x.tenant_id = e.tenant_id and x.assignment_id = ${assignmentId} and x.student_id = st.id
          where e.class_id = ${assignment.classId} and e.ends_on is null
          order by lower(st.last_name), lower(st.first_name)`,
      );
    });
  }

  async saveScores(assignmentId: string, scores: { studentId: string; submitted: boolean; score: number | null }[]): Promise<{ saved: number }> {
    const tenant = currentTenant();
    return this.db.tx(async (trx) => {
      const assignment = await this.load(trx, assignmentId);
      const roster = await rows(trx, sql<{ id: string }>`select student_id as id from app.enrolment where class_id = ${assignment.classId} and ends_on is null`);
      const inClass = new Set(roster.map((r) => r.id));
      if (scores.some((s) => !inClass.has(s.studentId))) throw new BadRequestException('Some of those students are not in this class');
      if (scores.some((s) => s.score !== null && s.score > assignment.maxScore)) throw new BadRequestException(`Scores are out of ${assignment.maxScore}`);
      for (const s of scores) {
        await sql`
          insert into app.assignment_score (tenant_id, assignment_id, student_id, submitted, score, graded_by, graded_at)
          values (${tenant.id}, ${assignmentId}, ${s.studentId}, ${s.submitted}, ${s.score}, ${currentUser().id}, now())
          on conflict (tenant_id, assignment_id, student_id)
          do update set submitted = excluded.submitted, score = excluded.score, graded_by = excluded.graded_by, graded_at = now()`.execute(trx);
      }
      await recordAudit(trx, tenant.id, { action: 'assignment.scores_save', entity: 'assignment', entityId: assignmentId, schoolId: assignment.schoolId, detail: { scores: scores.length } });
      return { saved: scores.length };
    });
  }

  private async load(trx: Trx, assignmentId: string) {
    const assignment = await one(
      trx,
      sql<{ id: string; schoolId: string; classId: string; maxScore: number }>`
        select id, school_id as "schoolId", class_id as "classId", max_score as "maxScore" from app.assignment where id = ${assignmentId}`,
    );
    if (!assignment) throw new NotFoundException('Not found');
    const scope = await this.enter(trx, assignment.schoolId);
    assertClassInScope(scope, assignment.classId);
    return assignment;
  }
}

@Controller()
export class AssignmentsController {
  constructor(@Inject(AssignmentsService) private readonly assignments: AssignmentsService) {}

  @Get('schools/:schoolId/assignments')
  list(@Param('schoolId') schoolId: string) {
    return this.assignments.list(parseId(schoolId));
  }

  @Post('schools/:schoolId/assignments')
  create(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.assignments.create(parseId(schoolId), parseBody(assignmentSchema, body));
  }

  @Get('assignments/:id/scores')
  scores(@Param('id') id: string, @Query() _q: unknown) {
    return this.assignments.scores(parseId(id));
  }

  @Put('assignments/:id/scores')
  saveScores(@Param('id') id: string, @Body() body: unknown) {
    return this.assignments.saveScores(parseId(id), parseBody(assignmentScoresSchema, body).scores);
  }
}

@Module({ controllers: [AssignmentsController], providers: [AssignmentsService] })
export class AssignmentsModule {}
