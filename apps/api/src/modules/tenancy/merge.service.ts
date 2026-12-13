import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { sql } from 'kysely';
import type { MergeReport } from '@sms/shared';
import { assertCanTenantWide, currentTenant } from '../../common/context.js';
import { verifyPassword } from '../../common/security.js';
import { Db, setTenant, type Trx } from '../../db/database.js';
import { recordAudit } from '../audit/audit.js';

/**
 * A standalone school joins a group. The group's district admin initiates it, and must present the
 * standalone school's own administrator credentials: both sides consent, nobody merges a school they
 * do not control. The move itself is one transaction (cp.merge_tenant), so the "freeze window" is the
 * transaction: readers of the old tenant see it whole until the commit, and never half-moved.
 */
@Injectable()
export class MergeService {
  constructor(@Inject(Db) private readonly db: Db) {}

  async mergeIn(input: { slug: string; adminEmail: string; adminPassword: string }): Promise<MergeReport> {
    const target = currentTenant();
    assertCanTenantWide('school.create');
    if (target.kind !== 'group') throw new ConflictException('Only a group can take in a school. Upgrade this account to a group first.');

    const source = await this.db.control
      .selectFrom('cp.tenant')
      .select(['id', 'name', 'kind', 'status'])
      .where('slug', '=', input.slug)
      .executeTakeFirst();
    if (!source || source.status !== 'active') throw new NotFoundException('No active school uses that address');
    if (source.kind !== 'school') throw new ConflictException('That address belongs to a group, not a standalone school');
    if (source.id === target.id) throw new ConflictException('A group cannot merge into itself');

    // Proof of control: the standalone school's own administrator signs the move with their credentials.
    const consent = await this.db.txFor(source.id, async (trx) => {
      const admin = await trx
        .selectFrom('app.user_account')
        .select(['id', 'password_hash'])
        .where((eb) => eb(eb.fn('lower', ['email']), '=', input.adminEmail.toLowerCase()))
        .where('status', '=', 'active')
        .executeTakeFirst();
      if (!admin || !(await verifyPassword(admin.password_hash, input.adminPassword))) return false;
      const role = await trx
        .selectFrom('app.role_assignment')
        .select('id')
        .where('user_id', '=', admin.id)
        .where('role', 'in', ['school_admin', 'district_admin'])
        .executeTakeFirst();
      return !!role;
    });
    if (!consent) throw new ForbiddenException("Those are not the school administrator's sign-in details");

    // One transaction: move every row, read the duplicate-account pairs, merge them inside the target tenant.
    return this.db.txUnscoped(async (trx) => {
      const moved = await sql<{ moved: number }>`select cp.merge_tenant(${source.id}, ${target.id}) as moved`.execute(trx);
      const dups = await sql<{ oldId: string; keepId: string }>`select old_id as "oldId", keep_id as "keepId" from merge_user_dups`.execute(trx);
      await setTenant(trx, target.id);
      for (const pair of dups.rows) await this.mergeAccount(trx, pair.oldId, pair.keepId);
      const school = await sql<{ id: string; name: string }>`
        select id, name from app.school where tenant_id = ${target.id} and name = ${source.name}
        order by created_at desc limit 1`.execute(trx);
      await recordAudit(trx, target.id, {
        action: 'tenant.merge_in',
        entity: 'school',
        entityId: school.rows[0]?.id ?? null,
        schoolId: school.rows[0]?.id ?? null,
        detail: { fromSlug: input.slug, movedRows: moved.rows[0]!.moved, mergedAccounts: dups.rows.length },
      });
      return {
        movedRows: moved.rows[0]!.moved,
        mergedAccounts: dups.rows.length,
        schoolId: school.rows[0]?.id ?? '',
        schoolName: source.name,
      };
    });
  }

  /**
   * Folds a moved duplicate account into the one the group already had, inside the target tenant under
   * normal row-level security. Link tables keep one row where both accounts were linked; plain
   * "who did it" columns are repointed; then the duplicate account goes.
   */
  private async mergeAccount(trx: Trx, oldId: string, keepId: string): Promise<void> {
    await sql`
      delete from app.student_guardian g where g.user_id = ${oldId}
        and exists (select 1 from app.student_guardian k where k.tenant_id = g.tenant_id and k.student_id = g.student_id and k.user_id = ${keepId})`.execute(trx);
    await sql`update app.student_guardian set user_id = ${keepId} where user_id = ${oldId}`.execute(trx);

    await sql`
      delete from app.role_assignment r where r.user_id = ${oldId}
        and exists (select 1 from app.role_assignment k where k.tenant_id = r.tenant_id and k.user_id = ${keepId} and k.role = r.role and k.school_id is not distinct from r.school_id)`.execute(trx);
    await sql`update app.role_assignment set user_id = ${keepId} where user_id = ${oldId}`.execute(trx);

    await sql`
      delete from app.staff_profile p where p.user_id = ${oldId}
        and exists (select 1 from app.staff_profile k where k.tenant_id = p.tenant_id and k.user_id = ${keepId} and k.school_id = p.school_id)`.execute(trx);
    await sql`update app.staff_profile set user_id = ${keepId} where user_id = ${oldId}`.execute(trx);

    await sql`
      delete from app.teaching_assignment ta where ta.teacher_id = ${oldId}
        and exists (select 1 from app.teaching_assignment k where k.tenant_id = ta.tenant_id and k.teacher_id = ${keepId}
                    and k.session_id = ta.session_id and k.class_id = ta.class_id and k.subject_id is not distinct from ta.subject_id)`.execute(trx);
    await sql`update app.teaching_assignment set teacher_id = ${keepId} where teacher_id = ${oldId}`.execute(trx);

    for (const move of [
      sql`update app.pay_component set user_id = ${keepId} where user_id = ${oldId}`,
      sql`update app.leave_request set user_id = ${keepId} where user_id = ${oldId}`,
      sql`update app.leave_request set recorded_by = ${keepId} where recorded_by = ${oldId}`,
      sql`update app.payslip set user_id = ${keepId} where user_id = ${oldId}`,
      sql`update app.payroll_adjustment set user_id = ${keepId} where user_id = ${oldId}`,
      sql`update app.payroll_adjustment set created_by = ${keepId} where created_by = ${oldId}`,
      sql`update app.payroll_run set approved_by = ${keepId} where approved_by = ${oldId}`,
      sql`update app.payroll_ruleset set approved_by = ${keepId} where approved_by = ${oldId}`,
      sql`update app.notification set user_id = ${keepId} where user_id = ${oldId}`,
      sql`update app.attendance_mark set marked_by = ${keepId} where marked_by = ${oldId}`,
      sql`update app.attendance_register set taken_by = ${keepId} where taken_by = ${oldId}`,
      sql`update app.exam_score set entered_by = ${keepId} where entered_by = ${oldId}`,
      sql`update app.exam set published_by = ${keepId} where published_by = ${oldId}`,
      sql`update app.student_document set uploaded_by = ${keepId} where uploaded_by = ${oldId}`,
      sql`update app.payment set recorded_by = ${keepId} where recorded_by = ${oldId}`,
      sql`update app.assignment set created_by = ${keepId} where created_by = ${oldId}`,
      sql`update app.assignment_score set graded_by = ${keepId} where graded_by = ${oldId}`,
      sql`update app.book_loan set issued_by = ${keepId} where issued_by = ${oldId}`,
      sql`update app.session set revoked_at = now() where user_id = ${oldId} and revoked_at is null`,
    ]) {
      await move.execute(trx);
    }
    await sql`delete from app.user_account where id = ${oldId}`.execute(trx);
  }
}
