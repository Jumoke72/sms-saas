import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { sql } from 'kysely';
import {
  NIGERIA_PAYROLL_TEMPLATE,
  NIGERIA_TEMPLATE_VERSION,
  toKobo,
  type LeaveRow,
  type MyPayslip,
  type PayComponentsInput,
  type PayrollRules,
  type PayrollStaffRow,
  type PayslipView,
  type Role,
  type RulesetView,
  type RunDetail,
  type RunRow,
} from '@sms/shared';
import { assertCanInSchool, currentTenant, currentUser } from '../../common/context.js';
import { requireModule, requireSchool } from '../../common/scope.js';
import { Db, one, rows, type Trx } from '../../db/database.js';
import { recordAudit } from '../audit/audit.js';
import { computeSlip } from './calc.js';

/** jsonb round-trips reorder object keys, so template comparison uses a key-sorted form. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([x], [y]) => (x < y ? -1 : 1))
      .map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

const RUN_FIELDS = sql`
  r.id, to_char(r.month, 'YYYY-MM') as month, r.status, r.ruleset_version as "rulesetVersion",
  (select count(*)::int from app.payslip p where p.run_id = r.id) as staff,
  r.gross_kobo::float as "grossKobo", r.paye_kobo::float as "payeKobo",
  r.pension_employee_kobo::float as "pensionEmployeeKobo", r.pension_employer_kobo::float as "pensionEmployerKobo",
  r.other_deductions_kobo::float as "otherDeductionsKobo", r.net_kobo::float as "netKobo"`;

@Injectable()
export class PayrollService {
  constructor(@Inject(Db) private readonly db: Db) {}

  /* ---------- Rules: versioned, tenant-owned, approved before use ---------- */

  rules(schoolId: string): Promise<RulesetView> {
    assertCanInSchool('payroll.read', schoolId);
    const tenant = currentTenant();
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      let latest = await this.latestRuleset(trx, schoolId);
      if (!latest) {
        await sql`
          insert into app.payroll_ruleset (tenant_id, school_id, version, template_version, rules)
          values (${tenant.id}, ${schoolId}, 1, ${NIGERIA_TEMPLATE_VERSION}, ${JSON.stringify(NIGERIA_PAYROLL_TEMPLATE)}::jsonb)`.execute(trx);
        latest = await this.latestRuleset(trx, schoolId);
      }
      return this.rulesetView(trx, latest!);
    });
  }

  /** A change is a new draft version; nothing a run already used ever changes. */
  async saveRules(schoolId: string, rules: PayrollRules): Promise<RulesetView> {
    const tenant = currentTenant();
    assertCanInSchool('payroll.manage', schoolId);
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      const latest = await this.latestRuleset(trx, schoolId);
      const version = (latest?.version ?? 0) + 1;
      await sql`
        insert into app.payroll_ruleset (tenant_id, school_id, version, template_version, rules)
        values (${tenant.id}, ${schoolId}, ${version}, ${NIGERIA_TEMPLATE_VERSION}, ${JSON.stringify(rules)}::jsonb)`.execute(trx);
      await recordAudit(trx, tenant.id, { action: 'payroll.rules_save', entity: 'school', entityId: schoolId, schoolId, detail: { version } });
      return this.rulesetView(trx, (await this.latestRuleset(trx, schoolId))!);
    });
  }

  /** The school's accountant takes responsibility for the rates by approving the version. */
  async approveRules(schoolId: string): Promise<RulesetView> {
    const tenant = currentTenant();
    assertCanInSchool('payroll.manage', schoolId);
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      const latest = await this.latestRuleset(trx, schoolId);
      if (!latest) throw new ConflictException('There are no rules to approve yet');
      if (latest.status !== 'approved') {
        await sql`update app.payroll_ruleset set status = 'approved', approved_by = ${currentUser().id}, approved_at = now() where id = ${latest.id}`.execute(trx);
        await recordAudit(trx, tenant.id, { action: 'payroll.rules_approve', entity: 'school', entityId: schoolId, schoolId, detail: { version: latest.version } });
      }
      return this.rulesetView(trx, (await this.latestRuleset(trx, schoolId))!);
    });
  }

  /* ---------- Staff pay set-up ---------- */

  staffPay(schoolId: string): Promise<PayrollStaffRow[]> {
    assertCanInSchool('payroll.read', schoolId);
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      const staff = await rows(
        trx,
        sql<Omit<PayrollStaffRow, 'components' | 'grossKobo'>>`
          select u.id as "userId", u.full_name as "fullName", r.role, p.staff_no as "staffNo",
                 p.bank_name as "bankName", p.bank_account as "bankAccount", p.annual_rent_kobo::float as "annualRentKobo"
          from app.staff_profile p
          join app.user_account u on u.tenant_id = p.tenant_id and u.id = p.user_id and u.status = 'active'
          join app.role_assignment r on r.tenant_id = p.tenant_id and r.user_id = p.user_id and r.school_id = p.school_id
          where p.school_id = ${schoolId} and p.status = 'active'
          order by u.full_name`,
      );
      const components = await rows(
        trx,
        sql<{ userId: string; kind: PayrollStaffRow['components'][number]['kind']; name: string; amountKobo: number }>`
          select user_id as "userId", kind, name, amount_kobo::float as "amountKobo"
          from app.pay_component where school_id = ${schoolId} order by kind`,
      );
      return staff.map((s) => {
        const mine = components.filter((c) => c.userId === s.userId).map(({ userId: _u, ...c }) => c);
        return { ...s, role: s.role as Role, components: mine, grossKobo: mine.reduce((sum, c) => sum + c.amountKobo, 0) };
      });
    });
  }

  /** Replaces the staff member's pay structure. Basic, housing and transport count towards pension by default. */
  async setStaffPay(schoolId: string, userId: string, input: PayComponentsInput): Promise<void> {
    const tenant = currentTenant();
    assertCanInSchool('payroll.manage', schoolId);
    await this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      const profile = await one(trx, sql<{ userId: string }>`select user_id as "userId" from app.staff_profile where school_id = ${schoolId} and user_id = ${userId} and status = 'active'`);
      if (!profile) throw new NotFoundException('Not found');
      await sql`delete from app.pay_component where school_id = ${schoolId} and user_id = ${userId}`.execute(trx);
      for (const c of input.components) {
        if (c.amountNaira === 0) continue;
        const pensionable = c.kind === 'basic' || c.kind === 'housing' || c.kind === 'transport';
        await sql`
          insert into app.pay_component (tenant_id, school_id, user_id, kind, name, amount_kobo, pensionable, taxable)
          values (${tenant.id}, ${schoolId}, ${userId}, ${c.kind}, ${c.name}, ${toKobo(c.amountNaira)}, ${pensionable}, true)`.execute(trx);
      }
      await sql`
        update app.staff_profile set bank_name = ${input.bankName ?? null}, bank_account = ${input.bankAccount ?? null},
                                     annual_rent_kobo = ${toKobo(input.annualRentNaira)}
        where school_id = ${schoolId} and user_id = ${userId}`.execute(trx);
      await recordAudit(trx, tenant.id, { action: 'payroll.pay_set', entity: 'user', entityId: userId, schoolId, detail: { components: input.components.length } });
    });
  }

  /* ---------- Leave ---------- */

  async recordLeave(schoolId: string, input: { userId: string; kind: 'annual' | 'sick' | 'unpaid'; fromDate: string; days: number; note?: string }): Promise<{ id: string }> {
    const tenant = currentTenant();
    assertCanInSchool('staff.manage', schoolId);
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      const profile = await one(trx, sql<{ userId: string }>`select user_id as "userId" from app.staff_profile where school_id = ${schoolId} and user_id = ${input.userId}`);
      if (!profile) throw new NotFoundException('Not found');
      const leave = await one(
        trx,
        sql<{ id: string }>`
          insert into app.leave_request (tenant_id, school_id, user_id, kind, from_date, days, note, recorded_by)
          values (${tenant.id}, ${schoolId}, ${input.userId}, ${input.kind}, ${input.fromDate}, ${input.days}, ${input.note ?? null}, ${currentUser().id})
          returning id`,
      );
      await recordAudit(trx, tenant.id, { action: 'leave.record', entity: 'user', entityId: input.userId, schoolId, detail: { kind: input.kind, days: input.days } });
      return leave!;
    });
  }

  leave(schoolId: string): Promise<LeaveRow[]> {
    assertCanInSchool('staff.read', schoolId);
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      return rows(
        trx,
        sql<LeaveRow>`
          select l.id, l.user_id as "userId", u.full_name as "staffName", l.kind, l.from_date::text as "fromDate", l.days, l.note
          from app.leave_request l join app.user_account u on u.tenant_id = l.tenant_id and u.id = l.user_id
          where l.school_id = ${schoolId} order by l.from_date desc limit 100`,
      );
    });
  }

  /* ---------- Runs ---------- */

  async createRun(schoolId: string, month: string): Promise<RunRow> {
    const tenant = currentTenant();
    assertCanInSchool('payroll.manage', schoolId);
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      const ruleset = await this.latestApproved(trx, schoolId);
      if (!ruleset) throw new ConflictException('The payroll rules must be approved by your accountant before the first run');
      try {
        const run = await one(
          trx,
          sql<{ id: string }>`
            insert into app.payroll_run (tenant_id, school_id, month, ruleset_version)
            values (${tenant.id}, ${schoolId}, ${`${month}-01`}, ${ruleset.version}) returning id`,
        );
        await recordAudit(trx, tenant.id, { action: 'payroll.run_create', entity: 'payroll_run', entityId: run!.id, schoolId, detail: { month } });
        return (await this.runRow(trx, run!.id))!;
      } catch (err) {
        if ((err as { code?: string }).code === '23505') throw new ConflictException('A run for that month already exists');
        throw err;
      }
    });
  }

  runs(schoolId: string): Promise<RunRow[]> {
    assertCanInSchool('payroll.read', schoolId);
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      return rows(trx, sql<RunRow>`select ${RUN_FIELDS} from app.payroll_run r where r.school_id = ${schoolId} order by r.month desc`);
    });
  }

  /** Computes every slip with the run's pinned rules version. Can be repeated while the run is open. */
  async compute(runId: string): Promise<RunDetail> {
    const tenant = currentTenant();
    await this.db.tx(async (trx) => {
      const run = await this.lockRun(trx, runId);
      assertCanInSchool('payroll.manage', run.schoolId);
      if (run.status !== 'draft' && run.status !== 'computed') throw new ConflictException('This run is approved. Corrections go into next month as adjustments.');
      const ruleset = await one(
        trx,
        sql<{ rules: PayrollRules }>`select rules from app.payroll_ruleset where school_id = ${run.schoolId} and version = ${run.rulesetVersion}`,
      );
      const rules = ruleset!.rules;

      const staff = await rows(
        trx,
        sql<{ userId: string; annualRentKobo: number }>`
          select p.user_id as "userId", p.annual_rent_kobo::float as "annualRentKobo"
          from app.staff_profile p join app.user_account u on u.tenant_id = p.tenant_id and u.id = p.user_id and u.status = 'active'
          where p.school_id = ${run.schoolId} and p.status = 'active'`,
      );
      const components = await rows(
        trx,
        sql<{ userId: string; kind: 'basic' | 'housing' | 'transport' | 'allowance'; name: string; amountKobo: number; pensionable: boolean; taxable: boolean }>`
          select user_id as "userId", kind, name, amount_kobo::float as "amountKobo", pensionable, taxable
          from app.pay_component where school_id = ${run.schoolId}`,
      );
      const unpaid = await rows(
        trx,
        sql<{ userId: string; days: number }>`
          select user_id as "userId", sum(days)::int as days from app.leave_request
          where school_id = ${run.schoolId} and kind = 'unpaid'
            and from_date >= ${run.month} and from_date < (${run.month}::date + interval '1 month')
          group by user_id`,
      );
      const adjustments = await rows(
        trx,
        sql<{ userId: string; name: string; amountKobo: number }>`
          select user_id as "userId", name, amount_kobo::float as "amountKobo" from app.payroll_adjustment where run_id = ${runId}`,
      );

      const paidStaff = staff.filter((s) => components.some((c) => c.userId === s.userId));
      const pensionApplies = rules.pension.enabled && paidStaff.length >= rules.pension.minStaff;
      await sql`delete from app.payslip where run_id = ${runId}`.execute(trx);
      const totals = { gross: 0, paye: 0, pensionEmp: 0, pensionEr: 0, other: 0, net: 0 };
      for (const member of paidStaff) {
        const slip = computeSlip(rules, {
          components: components.filter((c) => c.userId === member.userId),
          annualRentKobo: member.annualRentKobo,
          unpaidLeaveDays: unpaid.find((u) => u.userId === member.userId)?.days ?? 0,
          adjustments: adjustments.filter((a) => a.userId === member.userId),
          pensionApplies,
        });
        totals.gross += slip.grossKobo;
        totals.paye += slip.payeKobo;
        totals.pensionEmp += slip.pensionEmployeeKobo;
        totals.pensionEr += slip.pensionEmployerKobo;
        totals.other += slip.otherDeductionsKobo;
        totals.net += slip.netKobo;
        await sql`
          insert into app.payslip (tenant_id, run_id, school_id, user_id, detail, gross_kobo, paye_kobo, pension_employee_kobo, pension_employer_kobo, other_deductions_kobo, net_kobo)
          values (${tenant.id}, ${runId}, ${run.schoolId}, ${member.userId},
                  ${JSON.stringify({ earnings: slip.earnings, deductions: slip.deductions, annualTaxableKobo: slip.annualTaxableKobo, pensionApplies })}::jsonb,
                  ${slip.grossKobo}, ${slip.payeKobo}, ${slip.pensionEmployeeKobo}, ${slip.pensionEmployerKobo}, ${slip.otherDeductionsKobo}, ${slip.netKobo})`.execute(trx);
      }
      await sql`
        update app.payroll_run set status = 'computed', computed_at = now(),
          gross_kobo = ${totals.gross}, paye_kobo = ${totals.paye}, pension_employee_kobo = ${totals.pensionEmp},
          pension_employer_kobo = ${totals.pensionEr}, other_deductions_kobo = ${totals.other}, net_kobo = ${totals.net}
        where id = ${runId}`.execute(trx);
      await recordAudit(trx, tenant.id, { action: 'payroll.compute', entity: 'payroll_run', entityId: runId, schoolId: run.schoolId, detail: { staff: paidStaff.length } });
    });
    return this.run(runId);
  }

  async addAdjustment(runId: string, input: { userId: string; name: string; amountNaira: number }): Promise<RunDetail> {
    const tenant = currentTenant();
    await this.db.tx(async (trx) => {
      const run = await this.lockRun(trx, runId);
      assertCanInSchool('payroll.manage', run.schoolId);
      if (run.status !== 'draft' && run.status !== 'computed') throw new ConflictException('This run is approved. Put the correction into next month instead.');
      const profile = await one(trx, sql<{ u: string }>`select user_id as u from app.staff_profile where school_id = ${run.schoolId} and user_id = ${input.userId}`);
      if (!profile) throw new NotFoundException('Not found');
      await sql`
        insert into app.payroll_adjustment (tenant_id, run_id, user_id, name, amount_kobo, created_by)
        values (${tenant.id}, ${runId}, ${input.userId}, ${input.name}, ${toKobo(input.amountNaira)}, ${currentUser().id})`.execute(trx);
      // The slips no longer match: back to draft until someone recomputes.
      await sql`update app.payroll_run set status = 'draft' where id = ${runId}`.execute(trx);
      await recordAudit(trx, tenant.id, { action: 'payroll.adjustment', entity: 'payroll_run', entityId: runId, schoolId: run.schoolId, detail: input });
    });
    return this.run(runId);
  }

  /** The principal's sign-off. From here the run is read-only and payslips reach the staff. */
  async advance(runId: string, action: 'approve' | 'mark-paid' | 'remit'): Promise<RunDetail> {
    const tenant = currentTenant();
    await this.db.tx(async (trx) => {
      const run = await this.lockRun(trx, runId);
      const transitions = {
        approve: { from: 'computed', to: 'approved', permission: 'payroll.approve' as const, set: sql`approved_by = ${currentUser().id}, approved_at = now()` },
        'mark-paid': { from: 'approved', to: 'paid', permission: 'payroll.manage' as const, set: sql`paid_at = now()` },
        remit: { from: 'paid', to: 'remitted', permission: 'payroll.manage' as const, set: sql`remitted_at = now()` },
      }[action];
      assertCanInSchool(transitions.permission, run.schoolId);
      if (run.status !== transitions.from) throw new ConflictException(`Only a ${transitions.from} run can move to ${transitions.to}`);
      await sql`update app.payroll_run set status = ${transitions.to}, ${transitions.set} where id = ${runId}`.execute(trx);
      if (action === 'approve') {
        await sql`
          insert into app.outbox (tenant_id, topic, payload)
          values (${tenant.id}, 'payroll.approved', ${JSON.stringify({ runId, schoolId: run.schoolId, month: run.month })}::jsonb)`.execute(trx);
      }
      await recordAudit(trx, tenant.id, { action: `payroll.${transitions.to}`, entity: 'payroll_run', entityId: runId, schoolId: run.schoolId });
    });
    return this.run(runId);
  }

  run(runId: string): Promise<RunDetail> {
    return this.db.tx(async (trx) => {
      const head = await one(trx, sql<RunRow & { schoolId: string }>`select ${RUN_FIELDS}, r.school_id as "schoolId" from app.payroll_run r where r.id = ${runId}`);
      if (!head) throw new NotFoundException('Not found');
      assertCanInSchool('payroll.read', head.schoolId);
      const slips = await this.slips(trx, runId);
      const adjustments = await rows(
        trx,
        sql<RunDetail['adjustments'][number]>`
          select a.id, a.user_id as "userId", u.full_name as "staffName", a.name, a.amount_kobo::float as "amountKobo"
          from app.payroll_adjustment a join app.user_account u on u.tenant_id = a.tenant_id and u.id = a.user_id
          where a.run_id = ${runId}`,
      );
      const { schoolId: _s, ...row } = head;
      return { ...row, slips, adjustments };
    });
  }

  /** Bank, PAYE or pension schedule as CSV, for upload to the bank or the tax portal. */
  async schedule(runId: string, kind: 'bank' | 'paye' | 'pension'): Promise<{ fileName: string; csv: string }> {
    const detail = await this.run(runId); // permission check inside
    const esc = (v: string | number | null) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const n = (kobo: number) => (kobo / 100).toFixed(2);
    let header: string[];
    let lines: (string | number | null)[][];
    if (kind === 'bank') {
      header = ['Staff', 'Bank', 'Account number', 'Net pay (naira)'];
      lines = detail.slips.map((s) => [s.staffName, s.bankName, s.bankAccount, n(s.netKobo)]);
    } else if (kind === 'paye') {
      header = ['Staff', 'Annual taxable income (naira)', 'PAYE this month (naira)'];
      lines = detail.slips.map((s) => [s.staffName, n(s.annualTaxableKobo), n(s.payeKobo)]);
    } else {
      header = ['Staff', 'Employee 8% (naira)', 'Employer 10% (naira)', 'Total (naira)'];
      lines = detail.slips.map((s) => [s.staffName, n(s.pensionEmployeeKobo), n(s.pensionEmployerKobo), n(s.pensionEmployeeKobo + s.pensionEmployerKobo)]);
    }
    const csv = [header, ...lines].map((row) => row.map(esc).join(',')).join('\r\n');
    return { fileName: `${kind}-schedule-${detail.month}.csv`, csv };
  }

  /** A staff member's own payslips, visible once the principal has approved the run. */
  myPayslips(): Promise<MyPayslip[]> {
    const user = currentUser();
    return this.db.tx((trx) =>
      rows(
        trx,
        sql<MyPayslip>`
          select to_char(r.month, 'YYYY-MM') as month, r.status, sc.name as "schoolName",
                 jsonb_build_object(
                   'grossKobo', p.gross_kobo, 'payeKobo', p.paye_kobo,
                   'pensionEmployeeKobo', p.pension_employee_kobo, 'pensionEmployerKobo', p.pension_employer_kobo,
                   'otherDeductionsKobo', p.other_deductions_kobo, 'netKobo', p.net_kobo,
                   'bankName', sp.bank_name, 'bankAccount', sp.bank_account,
                   'earnings', p.detail->'earnings', 'deductions', p.detail->'deductions', 'annualTaxableKobo', p.detail->'annualTaxableKobo'
                 ) as slip
          from app.payslip p
          join app.payroll_run r on r.tenant_id = p.tenant_id and r.id = p.run_id and r.status in ('approved', 'paid', 'remitted')
          join app.school sc on sc.tenant_id = p.tenant_id and sc.id = p.school_id
          left join app.staff_profile sp on sp.tenant_id = p.tenant_id and sp.user_id = p.user_id and sp.school_id = p.school_id
          where p.user_id = ${user.id}
          order by r.month desc`,
      ),
    );
  }

  /* ---------- Internals ---------- */

  private async enter(trx: Trx, schoolId: string): Promise<void> {
    await requireSchool(trx, schoolId);
    await requireModule(trx, schoolId, 'payroll');
  }

  private latestRuleset(trx: Trx, schoolId: string) {
    return one(
      trx,
      sql<{ id: string; version: number; status: 'draft' | 'approved'; templateVersion: string; rules: PayrollRules; approvedBy: string | null }>`
        select rs.id, rs.version, rs.status, rs.template_version as "templateVersion", rs.rules, u.full_name as "approvedBy"
        from app.payroll_ruleset rs left join app.user_account u on u.tenant_id = rs.tenant_id and u.id = rs.approved_by
        where rs.school_id = ${schoolId} order by rs.version desc limit 1`,
    );
  }

  private latestApproved(trx: Trx, schoolId: string) {
    return one(
      trx,
      sql<{ version: number }>`select version from app.payroll_ruleset where school_id = ${schoolId} and status = 'approved' order by version desc limit 1`,
    );
  }

  private rulesetView(_trx: Trx, latest: NonNullable<Awaited<ReturnType<PayrollService['latestRuleset']>>>): RulesetView {
    return {
      version: latest.version,
      status: latest.status,
      templateVersion: latest.templateVersion,
      templateDiffers: latest.templateVersion !== NIGERIA_TEMPLATE_VERSION || stable(latest.rules) !== stable(NIGERIA_PAYROLL_TEMPLATE),
      approvedBy: latest.approvedBy,
      rules: latest.rules,
    };
  }

  private async lockRun(trx: Trx, runId: string) {
    const run = await one(
      trx,
      sql<{ id: string; schoolId: string; month: string; status: string; rulesetVersion: number }>`
        select id, school_id as "schoolId", month::text as month, status, ruleset_version as "rulesetVersion"
        from app.payroll_run where id = ${runId} for update`,
    );
    if (!run) throw new NotFoundException('Not found');
    await this.enter(trx, run.schoolId);
    return run;
  }

  private async slips(trx: Trx, runId: string): Promise<PayslipView[]> {
    const slips = await rows(
      trx,
      sql<PayslipView & { detail: { earnings: PayslipView['earnings']; deductions: PayslipView['deductions']; annualTaxableKobo: number } }>`
        select p.user_id as "userId", u.full_name as "staffName", r.role, sp.bank_name as "bankName", sp.bank_account as "bankAccount",
               p.gross_kobo::float as "grossKobo", p.paye_kobo::float as "payeKobo",
               p.pension_employee_kobo::float as "pensionEmployeeKobo", p.pension_employer_kobo::float as "pensionEmployerKobo",
               p.other_deductions_kobo::float as "otherDeductionsKobo", p.net_kobo::float as "netKobo", p.detail
        from app.payslip p
        join app.user_account u on u.tenant_id = p.tenant_id and u.id = p.user_id
        left join app.staff_profile sp on sp.tenant_id = p.tenant_id and sp.user_id = p.user_id and sp.school_id = p.school_id
        left join lateral (
          select role from app.role_assignment ra where ra.tenant_id = p.tenant_id and ra.user_id = p.user_id and ra.school_id = p.school_id limit 1
        ) r on true
        where p.run_id = ${runId} order by u.full_name`,
    );
    return slips.map(({ detail, ...s }) => ({ ...s, earnings: detail.earnings, deductions: detail.deductions, annualTaxableKobo: detail.annualTaxableKobo }));
  }

  private runRow(trx: Trx, runId: string) {
    return one(trx, sql<RunRow>`select ${RUN_FIELDS} from app.payroll_run r where r.id = ${runId}`);
  }
}
