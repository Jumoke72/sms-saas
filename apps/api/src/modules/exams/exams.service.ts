import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { sql } from 'kysely';
import type { ExamDetailView, ExamRow, GradeBand, ScoreRow, ScoresInput, StudentResult } from '@sms/shared';
import { assertCanInSchool, currentTenant, currentUser } from '../../common/context.js';
import { assertClassInScope, classScope, isDuplicate, requireModule, requireSchool } from '../../common/scope.js';
import { Db, one, rows, type Trx } from '../../db/database.js';
import { recordAudit } from '../audit/audit.js';

/** WAEC-style default. Schools can add their own schemes later; every exam stores the scheme it uses. */
const DEFAULT_BANDS: GradeBand[] = [
  { min: 75, grade: 'A1', remark: 'Excellent' },
  { min: 70, grade: 'B2', remark: 'Very good' },
  { min: 65, grade: 'B3', remark: 'Good' },
  { min: 60, grade: 'C4', remark: 'Credit' },
  { min: 55, grade: 'C5', remark: 'Credit' },
  { min: 50, grade: 'C6', remark: 'Credit' },
  { min: 45, grade: 'D7', remark: 'Pass' },
  { min: 40, grade: 'E8', remark: 'Pass' },
  { min: 0, grade: 'F9', remark: 'Fail' },
];

const EXAM_FIELDS = sql`
  e.id, e.name, t.name as "termName", s.name as "sessionName", e.status,
  e.ca_weight as "caWeight", e.exam_weight as "examWeight", e.published_at::text as "publishedAt", e.version`;

@Injectable()
export class ExamsService {
  constructor(@Inject(Db) private readonly db: Db) {}

  /* ---------- Set-up and reading ---------- */

  async create(schoolId: string, input: { name: string; termId: string; caWeight: number; examWeight: number }): Promise<{ id: string }> {
    const tenant = currentTenant();
    assertCanInSchool('exam.manage', schoolId);
    try {
      return await this.db.tx(async (trx) => {
        await requireSchool(trx, schoolId);
        await requireModule(trx, schoolId, 'examinations');
        const term = await one(
          trx,
          sql<{ id: string; sessionId: string }>`
            select t.id, t.session_id as "sessionId" from app.term t
            join app.academic_session s on s.tenant_id = t.tenant_id and s.id = t.session_id
            where t.id = ${input.termId} and s.school_id = ${schoolId}`,
        );
        if (!term) throw new NotFoundException('Not found');
        const scheme =
          (await one(trx, sql<{ id: string }>`select id from app.grading_scheme where school_id = ${schoolId} order by name limit 1`)) ??
          (await one(
            trx,
            sql<{ id: string }>`
              insert into app.grading_scheme (tenant_id, school_id, name, bands)
              values (${tenant.id}, ${schoolId}, 'WAEC A1 to F9', ${JSON.stringify(DEFAULT_BANDS)}::jsonb) returning id`,
          ));
        const exam = await one(
          trx,
          sql<{ id: string }>`
            insert into app.exam (tenant_id, school_id, session_id, term_id, name, ca_weight, exam_weight, scheme_id)
            values (${tenant.id}, ${schoolId}, ${term.sessionId}, ${term.id}, ${input.name}, ${input.caWeight}, ${input.examWeight}, ${scheme!.id})
            returning id`,
        );
        await recordAudit(trx, tenant.id, { action: 'exam.create', entity: 'exam', entityId: exam!.id, schoolId, detail: { name: input.name } });
        return exam!;
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException('An exam with that name already exists for that term');
      throw err;
    }
  }

  list(schoolId: string): Promise<ExamRow[]> {
    return this.db.tx(async (trx) => {
      await requireSchool(trx, schoolId);
      await requireModule(trx, schoolId, 'examinations');
      await classScope(trx, 'school.read', schoolId);
      return rows(
        trx,
        sql<ExamRow>`
          select ${EXAM_FIELDS} from app.exam e
          join app.term t on t.tenant_id = e.tenant_id and t.id = e.term_id
          join app.academic_session s on s.tenant_id = e.tenant_id and s.id = e.session_id
          where e.school_id = ${schoolId} order by e.created_at desc`,
      );
    });
  }

  /** The workflow screen: where each class and subject stands, and what blocks publishing. */
  detail(examId: string): Promise<ExamDetailView> {
    return this.db.tx(async (trx) => {
      const exam = await this.load(trx, examId);
      const scope = await classScope(trx, 'school.read', exam.schoolId);
      const bands = (await one(trx, sql<{ bands: GradeBand[] }>`select bands from app.grading_scheme where id = ${exam.schemeId}`))!.bands;
      const subjects = await rows(
        trx,
        sql<ExamDetailView['subjects'][number]>`
          select sc.class_id as "classId", c.name as "className", sc.subject_id as "subjectId", sub.name as "subjectName",
                 (select count(*)::int from app.enrolment en where en.class_id = sc.class_id and en.ends_on is null) as expected,
                 count(*)::int as entered,
                 count(*) filter (where sc.ca is not null and sc.exam is not null)::int as complete
          from app.exam_score sc
          join app.class c on c.tenant_id = sc.tenant_id and c.id = sc.class_id
          join app.subject sub on sub.tenant_id = sc.tenant_id and sub.id = sc.subject_id
          where sc.exam_id = ${examId} ${scope === 'all' ? sql`` : sql`and sc.class_id = any(${scope}::uuid[])`}
          group by sc.class_id, c.name, sc.subject_id, sub.name
          order by c.name, sub.name`,
      );
      const problems = subjects
        .filter((s) => s.complete < s.expected)
        .map((s) => ({ className: s.className, subjectName: s.subjectName, missing: s.expected - s.complete }));
      return { ...this.strip(exam), bands, subjects, problems };
    });
  }

  /** The entry grid for one class and subject, every enrolled student listed whether or not a score exists yet. */
  scores(examId: string, classId: string, subjectId: string): Promise<ScoreRow[]> {
    return this.db.tx(async (trx) => {
      const exam = await this.load(trx, examId);
      assertClassInScope(await classScope(trx, 'school.read', exam.schoolId), classId);
      return rows(
        trx,
        sql<ScoreRow>`
          select st.id as "studentId", st.last_name || ' ' || st.first_name as name, st.admission_no as "admissionNo",
                 sc.ca::float as ca, sc.exam::float as exam, sc.total::float as total, sc.grade
          from app.enrolment en
          join app.student st on st.tenant_id = en.tenant_id and st.id = en.student_id
          left join app.exam_score sc on sc.tenant_id = en.tenant_id and sc.exam_id = ${examId} and sc.student_id = st.id and sc.subject_id = ${subjectId}
          where en.class_id = ${classId} and en.ends_on is null
          order by lower(st.last_name), lower(st.first_name)`,
      );
    });
  }

  /* ---------- Score entry ---------- */

  /**
   * Saves one class-and-subject sheet. A subject teacher may enter only their own subject; a class teacher any
   * subject of their class; an administrator any. Editing after computation reopens the exam, never after publishing.
   */
  async saveScores(examId: string, input: ScoresInput): Promise<{ saved: number }> {
    const tenant = currentTenant();
    const user = currentUser();
    return this.db.tx(async (trx) => {
      const exam = await this.load(trx, examId);
      if (exam.status === 'published') throw new ConflictException('These results are published. Corrections create a new version: reopen the exam first.');
      const scope = await classScope(trx, 'exam.score', exam.schoolId);
      assertClassInScope(scope, input.classId);
      if (scope !== 'all') {
        const allowed = await one(
          trx,
          sql<{ ok: boolean }>`
            select exists (
              select 1 from app.teaching_assignment ta
              where ta.teacher_id = ${user.id} and ta.class_id = ${input.classId} and ta.session_id = ${exam.sessionId}
                and (ta.subject_id = ${input.subjectId} or ta.subject_id is null)) as ok`,
        );
        if (!allowed?.ok) throw new ForbiddenException('You are not assigned to this subject for this class');
      }
      const subject = await one(trx, sql<{ id: string }>`select id from app.subject where id = ${input.subjectId} and school_id = ${exam.schoolId}`);
      if (!subject) throw new NotFoundException('Not found');

      const roster = await rows(trx, sql<{ id: string }>`select student_id as id from app.enrolment where class_id = ${input.classId} and ends_on is null`);
      const inClass = new Set(roster.map((r) => r.id));
      if (input.scores.some((s) => !inClass.has(s.studentId))) throw new BadRequestException('Some of those students are not in this class');
      const outOfRange = input.scores.find((s) => (s.ca ?? 0) > exam.caWeight || (s.exam ?? 0) > exam.examWeight);
      if (outOfRange) throw new BadRequestException(`Scores are out of range: continuous assessment is out of ${exam.caWeight}, the exam out of ${exam.examWeight}`);

      for (const s of input.scores) {
        await sql`
          insert into app.exam_score (tenant_id, exam_id, student_id, subject_id, class_id, ca, exam, entered_by, entered_at)
          values (${tenant.id}, ${examId}, ${s.studentId}, ${input.subjectId}, ${input.classId}, ${s.ca}, ${s.exam}, ${user.id}, now())
          on conflict (tenant_id, exam_id, student_id, subject_id)
          do update set ca = excluded.ca, exam = excluded.exam, class_id = excluded.class_id,
                        total = null, grade = null, remark = null, entered_by = excluded.entered_by, entered_at = now()`.execute(trx);
      }
      if (exam.status === 'computed') await sql`update app.exam set status = 'open', computed_at = null where id = ${examId}`.execute(trx);
      await recordAudit(trx, tenant.id, {
        action: 'exam.scores_save',
        entity: 'exam',
        entityId: examId,
        schoolId: exam.schoolId,
        detail: { classId: input.classId, subjectId: input.subjectId, scores: input.scores.length },
      });
      return { saved: input.scores.length };
    });
  }

  /* ---------- Computation and publishing ---------- */

  /** Totals, grades and class positions. Refuses nothing: incomplete subjects come back as the problem list. */
  async compute(examId: string): Promise<ExamDetailView> {
    const tenant = currentTenant();
    await this.db.tx(async (trx) => {
      const exam = await this.load(trx, examId);
      assertCanInSchool('exam.manage', exam.schoolId);
      if (exam.status === 'published') throw new ConflictException('These results are published. Reopen the exam to recompute.');
      const entered = await one(trx, sql<{ n: number }>`select count(*)::int as n from app.exam_score where exam_id = ${examId}`);
      if (!entered?.n) throw new ConflictException('No scores have been entered yet');

      await sql`
        update app.exam_score set total = ca + exam
        where exam_id = ${examId} and ca is not null and exam is not null`.execute(trx);
      await sql`
        update app.exam_score sc set (grade, remark) = (
          select band->>'grade', band->>'remark'
          from app.exam e
          join app.grading_scheme g on g.tenant_id = e.tenant_id and g.id = e.scheme_id,
          jsonb_array_elements(g.bands) band
          where e.tenant_id = sc.tenant_id and e.id = sc.exam_id and (band->>'min')::numeric <= sc.total
          order by (band->>'min')::numeric desc limit 1)
        where sc.exam_id = ${examId} and sc.total is not null`.execute(trx);

      await sql`delete from app.exam_summary where exam_id = ${examId}`.execute(trx);
      await sql`
        insert into app.exam_summary (tenant_id, exam_id, student_id, class_id, average, position, class_size, subjects)
        select tenant_id, exam_id, student_id, class_id, average,
               rank() over (partition by class_id order by average desc nulls last)::int,
               count(*) over (partition by class_id)::int,
               subjects
        from (
          select tenant_id, exam_id, student_id, class_id,
                 round(avg(total), 1) as average,
                 count(total)::int as subjects
          from app.exam_score where exam_id = ${examId}
          group by tenant_id, exam_id, student_id, class_id
        ) per_student`.execute(trx);

      await sql`update app.exam set status = 'computed', computed_at = now() where id = ${examId}`.execute(trx);
      await recordAudit(trx, tenant.id, { action: 'exam.compute', entity: 'exam', entityId: examId, schoolId: exam.schoolId });
    });
    return this.detail(examId);
  }

  /** The principal's step. Publishing versions the results and queues the guardian announcement. */
  async publish(examId: string): Promise<ExamRow> {
    const tenant = currentTenant();
    return this.db.tx(async (trx) => {
      const exam = await this.load(trx, examId);
      assertCanInSchool('exam.approve', exam.schoolId);
      if (exam.status !== 'computed') throw new ConflictException('Compute the results before publishing');
      const updated = await one(
        trx,
        sql<{ version: number }>`
          update app.exam set status = 'published', version = version + 1, published_at = now(), published_by = ${currentUser().id}
          where id = ${examId} returning version`,
      );
      await sql`
        insert into app.outbox (tenant_id, topic, payload)
        values (${tenant.id}, 'exam.published', ${JSON.stringify({ examId, schoolId: exam.schoolId, name: exam.name, version: updated!.version })}::jsonb)`.execute(trx);
      await recordAudit(trx, tenant.id, { action: 'exam.publish', entity: 'exam', entityId: examId, schoolId: exam.schoolId, detail: { version: updated!.version } });
      return (await this.row(trx, examId))!;
    });
  }

  /** Returning to score entry: after computation (checks failed) or after publishing (a correction, making a new version). */
  async reopen(examId: string): Promise<ExamRow> {
    const tenant = currentTenant();
    return this.db.tx(async (trx) => {
      const exam = await this.load(trx, examId);
      assertCanInSchool('exam.approve', exam.schoolId);
      if (exam.status === 'open') return (await this.row(trx, examId))!;
      await sql`update app.exam set status = 'open', computed_at = null where id = ${examId}`.execute(trx);
      await recordAudit(trx, tenant.id, { action: 'exam.reopen', entity: 'exam', entityId: examId, schoolId: exam.schoolId, detail: { fromVersion: exam.version } });
      return (await this.row(trx, examId))!;
    });
  }

  /* ---------- Results for one student ---------- */

  /** Staff view, under the usual student reach rules. */
  async studentResults(studentId: string): Promise<StudentResult[]> {
    return this.db.tx(async (trx) => {
      const student = await one(
        trx,
        sql<{ id: string; schoolId: string; classId: string | null }>`
          select s.id, s.school_id as "schoolId", e.class_id as "classId" from app.student s
          left join app.enrolment e on e.tenant_id = s.tenant_id and e.student_id = s.id and e.ends_on is null
          where s.id = ${studentId}`,
      );
      if (!student) throw new NotFoundException('Not found');
      assertClassInScope(await classScope(trx, 'student.read', student.schoolId), student.classId);
      return this.resultsFor(trx, studentId);
    });
  }

  /** Guardian view: reach comes from the guardian link, not a role permission. */
  async childResults(studentId: string): Promise<StudentResult[]> {
    const user = currentUser();
    return this.db.tx(async (trx) => {
      const link = await one(
        trx,
        sql<{ ok: boolean }>`select exists (select 1 from app.student_guardian g where g.student_id = ${studentId} and g.user_id = ${user.id} and g.portal_access) as ok`,
      );
      if (!link?.ok) throw new NotFoundException('Not found');
      return this.resultsFor(trx, studentId);
    });
  }

  private async resultsFor(trx: Trx, studentId: string): Promise<StudentResult[]> {
    const heads = await rows(
      trx,
      sql<Omit<StudentResult, 'lines'>>`
        select e.id as "examId", e.name as "examName", t.name as "termName", s.name as "sessionName", e.version,
               e.published_at::text as "publishedAt", su.average::float as average, su.position, su.class_size as "classSize", c.name as "className"
        from app.exam e
        join app.exam_summary su on su.tenant_id = e.tenant_id and su.exam_id = e.id and su.student_id = ${studentId}
        join app.term t on t.tenant_id = e.tenant_id and t.id = e.term_id
        join app.academic_session s on s.tenant_id = e.tenant_id and s.id = e.session_id
        left join app.class c on c.tenant_id = su.tenant_id and c.id = su.class_id
        where e.status = 'published'
        order by e.published_at desc`,
    );
    const results: StudentResult[] = [];
    for (const head of heads) {
      const lines = await rows(
        trx,
        sql<StudentResult['lines'][number]>`
          select sub.name as "subjectName", sc.ca::float as ca, sc.exam::float as exam, sc.total::float as total, sc.grade, sc.remark
          from app.exam_score sc join app.subject sub on sub.tenant_id = sc.tenant_id and sub.id = sc.subject_id
          where sc.exam_id = ${head.examId} and sc.student_id = ${studentId}
          order by sub.name`,
      );
      results.push({ ...head, lines });
    }
    return results;
  }

  /* ---------- Internals ---------- */

  private async load(trx: Trx, examId: string) {
    const exam = await one(
      trx,
      sql<{
        id: string; schoolId: string; sessionId: string; schemeId: string; name: string; termName: string; sessionName: string;
        status: 'open' | 'computed' | 'published'; caWeight: number; examWeight: number; publishedAt: string | null; version: number;
      }>`
        select ${EXAM_FIELDS}, e.school_id as "schoolId", e.session_id as "sessionId", e.scheme_id as "schemeId"
        from app.exam e
        join app.term t on t.tenant_id = e.tenant_id and t.id = e.term_id
        join app.academic_session s on s.tenant_id = e.tenant_id and s.id = e.session_id
        where e.id = ${examId}`,
    );
    if (!exam) throw new NotFoundException('Not found');
    await requireSchool(trx, exam.schoolId);
    await requireModule(trx, exam.schoolId, 'examinations');
    return exam;
  }

  private strip(exam: Awaited<ReturnType<ExamsService['load']>>): ExamRow {
    const { schoolId: _s, sessionId: _se, schemeId: _sc, ...row } = exam;
    return row;
  }

  private row(trx: Trx, examId: string) {
    return one(
      trx,
      sql<ExamRow>`
        select ${EXAM_FIELDS} from app.exam e
        join app.term t on t.tenant_id = e.tenant_id and t.id = e.term_id
        join app.academic_session s on s.tenant_id = e.tenant_id and s.id = e.session_id
        where e.id = ${examId}`,
    );
  }
}
