import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { sql } from 'kysely';
import {
  naira,
  toKobo,
  type ChildInvoice,
  type DiscountRow,
  type FeeItemRow,
  type FinanceSummary,
  type GenerateReport,
  type InvoiceDetail,
  type InvoiceRow,
  type PayStart,
  type SubscriptionView,
} from '@sms/shared';
import { assertCanInSchool, currentTenant, currentUser } from '../../common/context.js';
import { parseId } from '../../common/http.js';
import { isDuplicate, requireModule, requireSchool } from '../../common/scope.js';
import { randomToken } from '../../common/security.js';
import { Db, one, rows, type Trx } from '../../db/database.js';
import { recordAudit } from '../audit/audit.js';
import { GATEWAY, type PaymentGateway } from './gateway.js';

const INVOICE_FIELDS = sql`
  i.id, i.number, i.student_id as "studentId", st.first_name || ' ' || st.last_name as "studentName",
  c.name as "className", t.name as "termName", i.status, i.total_kobo::float as "totalKobo", i.paid_kobo::float as "paidKobo",
  i.due_on::text as "dueOn", i.issued_at::text as "issuedAt",
  (i.status <> 'paid' and i.due_on < (now() at time zone sc.timezone)::date) as overdue`;

const INVOICE_JOINS = sql`
  join app.student st on st.tenant_id = i.tenant_id and st.id = i.student_id
  join app.term t on t.tenant_id = i.tenant_id and t.id = i.term_id
  join app.school sc on sc.tenant_id = i.tenant_id and sc.id = i.school_id
  left join app.enrolment en on en.tenant_id = i.tenant_id and en.student_id = i.student_id and en.ends_on is null
  left join app.class c on c.tenant_id = i.tenant_id and c.id = en.class_id`;

@Injectable()
export class FinanceService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(GATEWAY) private readonly gateway: PaymentGateway,
  ) {}

  /* ---------- Fee structure ---------- */

  feeItems(schoolId: string): Promise<FeeItemRow[]> {
    assertCanInSchool('fee.read', schoolId);
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      return rows(
        trx,
        sql<FeeItemRow>`
          select f.id, f.name, f.amount_kobo::float as "amountKobo", f.term_id as "termId", t.name as "termName",
                 f.class_id as "classId", c.name as "className", s.name as "sessionName"
          from app.fee_item f
          join app.academic_session s on s.tenant_id = f.tenant_id and s.id = f.session_id
          left join app.term t on t.tenant_id = f.tenant_id and t.id = f.term_id
          left join app.class c on c.tenant_id = f.tenant_id and c.id = f.class_id
          where f.school_id = ${schoolId} order by s.starts_on desc, c.name nulls first, f.name`,
      );
    });
  }

  async addFeeItem(schoolId: string, input: { name: string; amountNaira: number; termId: string | null; classId: string | null }): Promise<{ id: string }> {
    const tenant = currentTenant();
    assertCanInSchool('fee.manage', schoolId);
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      let sessionId: string;
      if (input.termId) {
        const term = await one(
          trx,
          sql<{ sessionId: string }>`
            select t.session_id as "sessionId" from app.term t
            join app.academic_session s on s.tenant_id = t.tenant_id and s.id = t.session_id
            where t.id = ${input.termId} and s.school_id = ${schoolId}`,
        );
        if (!term) throw new NotFoundException('Not found');
        sessionId = term.sessionId;
      } else {
        const session = await one(trx, sql<{ id: string }>`select id from app.academic_session where school_id = ${schoolId} and is_current`);
        if (!session) throw new ConflictException('Set up the current academic session first');
        sessionId = session.id;
      }
      if (input.classId) {
        const cls = await one(trx, sql<{ id: string }>`select id from app.class where id = ${input.classId} and school_id = ${schoolId}`);
        if (!cls) throw new NotFoundException('Not found');
      }
      const item = await one(
        trx,
        sql<{ id: string }>`
          insert into app.fee_item (tenant_id, school_id, session_id, term_id, class_id, name, amount_kobo)
          values (${tenant.id}, ${schoolId}, ${sessionId}, ${input.termId}, ${input.classId}, ${input.name}, ${toKobo(input.amountNaira)})
          returning id`,
      );
      await recordAudit(trx, tenant.id, { action: 'fee.item_add', entity: 'fee_item', entityId: item!.id, schoolId, detail: { name: input.name } });
      return item!;
    });
  }

  async removeFeeItem(schoolId: string, itemId: string): Promise<void> {
    const tenant = currentTenant();
    assertCanInSchool('fee.manage', schoolId);
    await this.db.tx(async (trx) => {
      const gone = await one(trx, sql<{ id: string }>`delete from app.fee_item where id = ${itemId} and school_id = ${schoolId} returning id`);
      if (!gone) throw new NotFoundException('Not found');
      await recordAudit(trx, tenant.id, { action: 'fee.item_remove', entity: 'fee_item', entityId: itemId, schoolId });
    });
  }

  /* ---------- Scholarships and discounts ---------- */

  discounts(studentId: string): Promise<DiscountRow[]> {
    return this.db.tx(async (trx) => {
      await this.studentSchool(trx, studentId, 'fee.read');
      return rows(trx, sql<DiscountRow>`select id, name, kind, value::float as value, active from app.student_discount where student_id = ${studentId} order by created_at desc`);
    });
  }

  async addDiscount(studentId: string, input: { name: string; kind: 'percent' | 'amount'; value: number }): Promise<{ id: string }> {
    const tenant = currentTenant();
    return this.db.tx(async (trx) => {
      const schoolId = await this.studentSchool(trx, studentId, 'fee.manage');
      const value = input.kind === 'percent' ? Math.round(input.value) : toKobo(input.value);
      const discount = await one(
        trx,
        sql<{ id: string }>`insert into app.student_discount (tenant_id, student_id, name, kind, value) values (${tenant.id}, ${studentId}, ${input.name}, ${input.kind}, ${value}) returning id`,
      );
      await recordAudit(trx, tenant.id, { action: 'fee.discount_add', entity: 'student', entityId: studentId, schoolId, detail: input });
      return discount!;
    });
  }

  async endDiscount(discountId: string): Promise<void> {
    const tenant = currentTenant();
    await this.db.tx(async (trx) => {
      const row = await one(trx, sql<{ studentId: string }>`select student_id as "studentId" from app.student_discount where id = ${discountId}`);
      if (!row) throw new NotFoundException('Not found');
      const schoolId = await this.studentSchool(trx, row.studentId, 'fee.manage');
      await sql`update app.student_discount set active = false where id = ${discountId}`.execute(trx);
      await recordAudit(trx, tenant.id, { action: 'fee.discount_end', entity: 'student', entityId: row.studentId, schoolId, detail: { discountId } });
    });
  }

  /* ---------- Invoice generation ---------- */

  /**
   * One invoice per student per term, built from the fee items that match the student's class, minus
   * scholarships and discounts. A student who already has an invoice for the term is skipped, so the
   * button is safe to press again after admitting late students.
   */
  async generate(schoolId: string, input: { termId: string; classId: string | null; dueOn: string }): Promise<GenerateReport> {
    const tenant = currentTenant();
    assertCanInSchool('fee.manage', schoolId);
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      const term = await one(
        trx,
        sql<{ id: string; sessionId: string }>`
          select t.id, t.session_id as "sessionId" from app.term t
          join app.academic_session s on s.tenant_id = t.tenant_id and s.id = t.session_id
          where t.id = ${input.termId} and s.school_id = ${schoolId}`,
      );
      if (!term) throw new NotFoundException('Not found');
      const items = await rows(
        trx,
        sql<{ id: string; name: string; amountKobo: number; classId: string | null }>`
          select id, name, amount_kobo::float as "amountKobo", class_id as "classId" from app.fee_item
          where school_id = ${schoolId} and session_id = ${term.sessionId} and (term_id is null or term_id = ${term.id})`,
      );
      if (items.length === 0) throw new ConflictException('Add fee items for this term first');
      const students = await rows(
        trx,
        sql<{ id: string; classId: string }>`
          select s.id, e.class_id as "classId" from app.student s
          join app.enrolment e on e.tenant_id = s.tenant_id and e.student_id = s.id and e.ends_on is null
          where s.school_id = ${schoolId} and s.status = 'enrolled' ${input.classId ? sql`and e.class_id = ${input.classId}` : sql``}`,
      );
      const discounts = await rows(
        trx,
        sql<{ studentId: string; name: string; kind: 'percent' | 'amount'; value: number }>`
          select student_id as "studentId", name, kind, value::float as value from app.student_discount
          where active and student_id in (select id from app.student where school_id = ${schoolId})`,
      );
      const existing = await rows(trx, sql<{ studentId: string }>`select student_id as "studentId" from app.invoice where term_id = ${term.id}`);
      const already = new Set(existing.map((e) => e.studentId));

      let created = 0;
      let totalKobo = 0;
      let serial = await this.lastNumber(trx, schoolId, 'invoice');
      for (const student of students) {
        if (already.has(student.id)) continue;
        const lines = items
          .filter((i) => i.classId === null || i.classId === student.classId)
          .map((i) => ({ description: i.name, amountKobo: i.amountKobo }));
        if (lines.length === 0) continue;
        const subtotal = lines.reduce((sum, l) => sum + l.amountKobo, 0);
        for (const d of discounts.filter((d) => d.studentId === student.id)) {
          const off = d.kind === 'percent' ? Math.round((subtotal * d.value) / 100) : Math.min(d.value, subtotal);
          lines.push({ description: d.name, amountKobo: -off });
        }
        const total = Math.max(0, lines.reduce((sum, l) => sum + l.amountKobo, 0));
        serial += 1;
        const number = `INV-${new Date().getFullYear()}-${String(serial).padStart(4, '0')}`;
        const invoice = await one(
          trx,
          sql<{ id: string }>`
            insert into app.invoice (tenant_id, school_id, student_id, term_id, number, total_kobo, due_on, status)
            values (${tenant.id}, ${schoolId}, ${student.id}, ${term.id}, ${number}, ${total}, ${input.dueOn}, ${total === 0 ? 'paid' : 'unpaid'})
            returning id`,
        );
        for (const line of lines) {
          await sql`insert into app.invoice_line (tenant_id, invoice_id, description, amount_kobo) values (${tenant.id}, ${invoice!.id}, ${line.description}, ${line.amountKobo})`.execute(trx);
        }
        await sql`
          insert into app.ledger_entry (tenant_id, school_id, kind, amount_kobo, invoice_id, description)
          values (${tenant.id}, ${schoolId}, 'invoice_issued', ${total}, ${invoice!.id}, ${`Invoice ${number}`})`.execute(trx);
        created += 1;
        totalKobo += total;
      }
      await recordAudit(trx, tenant.id, { action: 'fee.generate', entity: 'term', entityId: term.id, schoolId, detail: { created, totalKobo } });
      return { created, skipped: students.length - created, totalKobo };
    });
  }

  /* ---------- Reading invoices ---------- */

  invoices(schoolId: string, filter: { status?: string; classId?: string; q?: string; page: number }): Promise<{ items: InvoiceRow[]; total: number; page: number; pageSize: number }> {
    assertCanInSchool('fee.read', schoolId);
    const pageSize = 25;
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      const like = filter.q ? `%${filter.q.toLowerCase().replace(/[%_\\]/g, '\\$&')}%` : null;
      const where = sql`
        i.school_id = ${schoolId}
        ${filter.status === 'overdue' ? sql`and i.status <> 'paid' and i.due_on < (now() at time zone sc.timezone)::date` : filter.status ? sql`and i.status = ${filter.status}` : sql``}
        ${filter.classId ? sql`and en.class_id = ${filter.classId}` : sql``}
        ${like ? sql`and (lower(st.first_name || ' ' || st.last_name) like ${like} or lower(i.number) like ${like})` : sql``}`;
      const total = (await one(trx, sql<{ n: number }>`select count(*)::int as n from app.invoice i ${INVOICE_JOINS} where ${where}`))!.n;
      const items = await rows(
        trx,
        sql<InvoiceRow>`
          select ${INVOICE_FIELDS} from app.invoice i ${INVOICE_JOINS} where ${where}
          order by i.issued_at desc, i.number desc limit ${pageSize} offset ${(filter.page - 1) * pageSize}`,
      );
      return { items, total, page: filter.page, pageSize };
    });
  }

  invoiceDetail(invoiceId: string): Promise<InvoiceDetail> {
    return this.db.tx(async (trx) => {
      const head = await one(trx, sql<InvoiceRow & { schoolId: string }>`select ${INVOICE_FIELDS}, i.school_id as "schoolId" from app.invoice i ${INVOICE_JOINS} where i.id = ${invoiceId}`);
      if (!head) throw new NotFoundException('Not found');
      assertCanInSchool('fee.read', head.schoolId);
      const { schoolId: _s, ...row } = head;
      return { ...row, lines: await this.lines(trx, invoiceId), payments: await this.payments(trx, invoiceId) };
    });
  }

  /* ---------- Payments ---------- */

  /** Cash, POS or a transfer the accountant saw on the bank statement. Settles immediately. */
  async recordPayment(invoiceId: string, input: { amountNaira: number; method: 'cash' | 'transfer' | 'pos'; reference?: string }): Promise<InvoiceDetail> {
    const tenant = currentTenant();
    const amount = toKobo(input.amountNaira);
    await this.db.tx(async (trx) => {
      const invoice = await this.lockInvoice(trx, invoiceId);
      assertCanInSchool('fee.record', invoice.schoolId);
      if (amount > invoice.totalKobo - invoice.paidKobo) throw new BadRequestException(`That is more than the ${naira(invoice.totalKobo - invoice.paidKobo)} outstanding`);
      const payment = await one(
        trx,
        sql<{ id: string }>`
          insert into app.payment (tenant_id, id, school_id, invoice_id, amount_kobo, method, provider, reference, status, recorded_by)
          values (${tenant.id}, gen_random_uuid(), ${invoice.schoolId}, ${invoiceId}, ${amount}, ${input.method}, 'manual',
                  ${input.reference ?? `manual-${randomToken(8)}`}, 'pending', ${currentUser().id})
          returning id`,
      );
      await this.settle(trx, tenant.id, payment!.id);
    });
    return this.invoiceDetail(invoiceId);
  }

  /** A guardian starts an online payment for their child's invoice. */
  async startPayment(invoiceId: string, input: { method: 'card' | 'transfer' | 'ussd'; amountNaira?: number }): Promise<PayStart> {
    const tenant = currentTenant();
    const user = currentUser();
    return this.db.tx(async (trx) => {
      const invoice = await this.lockInvoice(trx, invoiceId);
      const link = await one(
        trx,
        sql<{ ok: boolean }>`select exists (select 1 from app.student_guardian g where g.student_id = ${invoice.studentId} and g.user_id = ${user.id}) as ok`,
      );
      if (!link?.ok) throw new NotFoundException('Not found');
      const balance = invoice.totalKobo - invoice.paidKobo;
      if (balance <= 0) throw new ConflictException('This invoice is already paid');
      const amount = input.amountNaira ? toKobo(input.amountNaira) : balance;
      if (amount > balance) throw new BadRequestException(`That is more than the ${naira(balance)} outstanding`);
      const school = await one(
        trx,
        sql<{ subaccount: string | null }>`select paystack_subaccount as subaccount from app.school where id = ${invoice.schoolId}`,
      );
      const account = await one(trx, sql<{ email: string | null; phone: string | null }>`select email, phone from app.user_account where id = ${user.id}`);
      const payment = await one(
        trx,
        sql<{ id: string }>`
          insert into app.payment (tenant_id, id, school_id, invoice_id, amount_kobo, method, provider, reference, status)
          values (${tenant.id}, gen_random_uuid(), ${invoice.schoolId}, ${invoiceId}, ${amount}, ${input.method}, 'paystack', 'pending', 'pending')
          returning id`,
      );
      const reference = `pay-${tenant.id}-${payment!.id}`;
      await sql`update app.payment set reference = ${reference} where id = ${payment!.id}`.execute(trx);
      const channel = input.method === 'card' ? 'card' : input.method === 'ussd' ? 'ussd' : 'bank_transfer';
      const init = await this.gateway.initialize({
        reference,
        amountKobo: amount,
        email: account?.email ?? `${(account?.phone ?? 'guardian').replace(/\D/g, '')}@guardians.invalid`,
        subaccount: school?.subaccount ?? null,
        channels: [channel],
      });
      return { reference, authorizationUrl: init.authorizationUrl, simulated: this.gateway.name === 'simulated' };
    });
  }

  /** The provider's webhook. Verified against the raw bytes, settled idempotently by reference. */
  async webhook(rawBody: Buffer | undefined, signature: string | undefined, body: unknown): Promise<{ ok: true }> {
    if (!this.gateway.verifySignature(rawBody ?? Buffer.alloc(0), signature)) throw new UnauthorizedException('Bad signature');
    const event = this.gateway.parseEvent(body);
    if (event) await this.settleByReference(event.reference, event.success);
    return { ok: true };
  }

  /** Development only: stands in for the provider's payment page. */
  async simulate(reference: string): Promise<{ ok: true }> {
    if (this.gateway.name !== 'simulated') throw new NotFoundException('Not found');
    await this.settleByReference(reference, true);
    return { ok: true };
  }

  private async settleByReference(reference: string, success: boolean): Promise<void> {
    const match = /^pay-([0-9a-f-]{36})-([0-9a-f-]{36})$/.exec(reference);
    if (!match) return; // not one of ours; ignore quietly so the provider does not retry forever
    const [, tenantId, paymentId] = match;
    await this.db.txFor(tenantId!, async (trx) => {
      if (success) await this.settle(trx, tenantId!, paymentId!);
      else await sql`update app.payment set status = 'failed' where id = ${paymentId} and status = 'pending'`.execute(trx);
    });
  }

  /** Marks a pending payment as received: receipt, ledger entry, invoice balance, guardian notification. Idempotent. */
  private async settle(trx: Trx, tenantId: string, paymentId: string): Promise<void> {
    const payment = await one(
      trx,
      sql<{ id: string; schoolId: string; invoiceId: string; amountKobo: number; status: string; method: string }>`
        select id, school_id as "schoolId", invoice_id as "invoiceId", amount_kobo::float as "amountKobo", status, method
        from app.payment where id = ${paymentId} for update`,
    );
    if (!payment || payment.status !== 'pending') return;
    const invoice = await this.lockInvoice(trx, payment.invoiceId);
    await sql`update app.payment set status = 'success', paid_at = now() where id = ${paymentId}`.execute(trx);
    const paid = Math.min(invoice.totalKobo, invoice.paidKobo + payment.amountKobo);
    await sql`update app.invoice set paid_kobo = ${paid}, status = ${paid >= invoice.totalKobo ? 'paid' : 'part_paid'} where id = ${invoice.id}`.execute(trx);
    const serial = (await this.lastNumber(trx, payment.schoolId, 'receipt')) + 1;
    const number = `RCP-${new Date().getFullYear()}-${String(serial).padStart(4, '0')}`;
    await sql`
      insert into app.receipt (tenant_id, school_id, payment_id, number)
      values (${tenantId}, ${payment.schoolId}, ${paymentId}, ${number})`.execute(trx);
    await sql`
      insert into app.ledger_entry (tenant_id, school_id, kind, amount_kobo, invoice_id, payment_id, description)
      values (${tenantId}, ${payment.schoolId}, 'payment_received', ${payment.amountKobo}, ${invoice.id}, ${paymentId}, ${`Receipt ${number} against ${invoice.number}`})`.execute(trx);
    await sql`
      insert into app.outbox (tenant_id, topic, payload)
      values (${tenantId}, 'fee.paid', ${JSON.stringify({
        studentId: invoice.studentId,
        receiptNumber: number,
        amountKobo: payment.amountKobo,
        balanceKobo: invoice.totalKobo - paid,
        invoiceNumber: invoice.number,
      })}::jsonb)`.execute(trx);
    await recordAudit(trx, tenantId, {
      action: 'fee.payment',
      entity: 'invoice',
      entityId: invoice.id,
      schoolId: payment.schoolId,
      detail: { paymentId, amountKobo: payment.amountKobo, method: payment.method, receipt: number },
    });
  }

  /* ---------- Reminders, reports, settings, subscription ---------- */

  /** Queues one reminder per household per unpaid invoice of the term. Delivery happens in the relay. */
  async remind(schoolId: string, termId?: string): Promise<{ reminders: number }> {
    const tenant = currentTenant();
    assertCanInSchool('fee.manage', schoolId);
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      const term = termId
        ? { id: parseId(termId) }
        : await one(trx, sql<{ id: string }>`
            select t.id from app.term t
            join app.academic_session s on s.tenant_id = t.tenant_id and s.id = t.session_id
            where s.school_id = ${schoolId} and s.is_current and t.is_current`);
      if (!term) throw new ConflictException('There is no current term');
      const unpaid = await rows(
        trx,
        sql<{ id: string; studentId: string; number: string; balance: number; dueOn: string }>`
          select id, student_id as "studentId", number, (total_kobo - paid_kobo)::float as balance, due_on::text as "dueOn"
          from app.invoice where school_id = ${schoolId} and term_id = ${term.id} and status <> 'paid'`,
      );
      for (const inv of unpaid) {
        await sql`
          insert into app.outbox (tenant_id, topic, payload)
          values (${tenant.id}, 'fee.reminder', ${JSON.stringify({ studentId: inv.studentId, invoiceNumber: inv.number, balanceKobo: inv.balance, dueOn: inv.dueOn })}::jsonb)`.execute(trx);
      }
      await recordAudit(trx, tenant.id, { action: 'fee.remind', entity: 'term', entityId: term.id, schoolId, detail: { reminders: unpaid.length } });
      return { reminders: unpaid.length };
    });
  }

  summary(schoolId: string, termId?: string): Promise<FinanceSummary> {
    assertCanInSchool('fee.read', schoolId);
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      const term = termId
        ? await one(trx, sql<{ id: string; name: string }>`
            select t.id, t.name from app.term t join app.academic_session s on s.tenant_id = t.tenant_id and s.id = t.session_id
            where t.id = ${parseId(termId)} and s.school_id = ${schoolId}`)
        : await one(trx, sql<{ id: string; name: string }>`
            select t.id, t.name from app.term t join app.academic_session s on s.tenant_id = t.tenant_id and s.id = t.session_id
            where s.school_id = ${schoolId} and s.is_current and t.is_current`);
      if (!term) throw new ConflictException('There is no current term');
      const totals = await one(
        trx,
        sql<{ invoiced: number; collected: number; invoices: number; paid: number; overdue: number }>`
          select coalesce(sum(total_kobo), 0)::float as invoiced, coalesce(sum(paid_kobo), 0)::float as collected,
                 count(*)::int as invoices, count(*) filter (where status = 'paid')::int as paid,
                 count(*) filter (where status <> 'paid' and due_on < (select (now() at time zone timezone)::date from app.school where id = ${schoolId}))::int as overdue
          from app.invoice where school_id = ${schoolId} and term_id = ${term.id}`,
      );
      const byClass = await rows(
        trx,
        sql<FinanceSummary['byClass'][number]>`
          select coalesce(c.name, 'No class') as "className", sum(i.total_kobo)::float as "invoicedKobo",
                 sum(i.paid_kobo)::float as "collectedKobo", count(*)::int as students
          from app.invoice i
          left join app.enrolment en on en.tenant_id = i.tenant_id and en.student_id = i.student_id and en.ends_on is null
          left join app.class c on c.tenant_id = i.tenant_id and c.id = en.class_id
          where i.school_id = ${schoolId} and i.term_id = ${term.id}
          group by c.name order by c.name nulls last`,
      );
      const recentPayments = await rows(
        trx,
        sql<FinanceSummary['recentPayments'][number]>`
          select p.paid_at::text as "paidAt", st.first_name || ' ' || st.last_name as "studentName",
                 p.amount_kobo::float as "amountKobo", p.method, r.number as "receiptNumber"
          from app.payment p
          join app.invoice i on i.tenant_id = p.tenant_id and i.id = p.invoice_id
          join app.student st on st.tenant_id = p.tenant_id and st.id = i.student_id
          left join app.receipt r on r.tenant_id = p.tenant_id and r.payment_id = p.id
          where p.school_id = ${schoolId} and p.status = 'success' and i.term_id = ${term.id}
          order by p.paid_at desc limit 10`,
      );
      const t = totals!;
      return {
        termId: term.id, termName: term.name,
        invoicedKobo: t.invoiced, collectedKobo: t.collected, outstandingKobo: t.invoiced - t.collected,
        invoices: t.invoices, paidInvoices: t.paid, overdueInvoices: t.overdue,
        byClass, recentPayments,
      };
    });
  }

  async setSettings(schoolId: string, input: { paystackSubaccount: string | null; feeReplyPhone?: string | null }): Promise<void> {
    const tenant = currentTenant();
    assertCanInSchool('fee.manage', schoolId);
    await this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      await sql`
        update app.school set paystack_subaccount = ${input.paystackSubaccount},
                              fee_reply_phone = ${input.feeReplyPhone === undefined ? sql`fee_reply_phone` : input.feeReplyPhone}
        where id = ${schoolId}`.execute(trx);
      await recordAudit(trx, tenant.id, { action: 'fee.settings', entity: 'school', entityId: schoolId, schoolId });
    });
  }

  /** What this school's subscription would cost. Prices are placeholders until pricing is decided. */
  subscription(schoolId: string): Promise<SubscriptionView> {
    assertCanInSchool('module.read', schoolId);
    return this.db.tx(async (trx) => {
      await requireSchool(trx, schoolId);
      const plan = await one(trx, sql<{ name: string; base: number }>`select name, base_price_kobo::float as base from cp.plan where id = 'standard'`);
      const addons = await rows(
        trx,
        sql<{ module: string; name: string; priceKobo: number }>`
          select m.key as module, m.name, m.addon_price_kobo::float as "priceKobo"
          from app.entitlement e join cp.module m on m.key = e.module_key
          where e.school_id = ${schoolId} and e.active and e.source = 'addon' order by m.sort`,
      );
      const total = (plan?.base ?? 0) + addons.reduce((sum, a) => sum + a.priceKobo, 0);
      return { plan: plan?.name ?? 'Standard', basePriceKobo: plan?.base ?? 0, addons, totalPerTermKobo: total, pricingIsPlaceholder: true };
    });
  }

  /* ---------- Guardian view ---------- */

  childInvoices(studentId: string): Promise<ChildInvoice[]> {
    const user = currentUser();
    return this.db.tx(async (trx) => {
      const link = await one(
        trx,
        sql<{ ok: boolean }>`select exists (select 1 from app.student_guardian g where g.student_id = ${studentId} and g.user_id = ${user.id} and g.portal_access) as ok`,
      );
      if (!link?.ok) throw new NotFoundException('Not found');
      const invoices = await rows(
        trx,
        sql<ChildInvoice>`
          select i.id, i.number, t.name as "termName", i.status, i.total_kobo::float as "totalKobo", i.paid_kobo::float as "paidKobo",
                 i.due_on::text as "dueOn", i.issued_at::text as "issuedAt", sc.name as "schoolName",
                 (i.status <> 'paid' and i.due_on < (now() at time zone sc.timezone)::date) as overdue
          from app.invoice i
          join app.term t on t.tenant_id = i.tenant_id and t.id = i.term_id
          join app.school sc on sc.tenant_id = i.tenant_id and sc.id = i.school_id
          where i.student_id = ${studentId} order by i.issued_at desc`,
      );
      for (const invoice of invoices) {
        invoice.lines = await this.lines(trx, invoice.id);
        invoice.receipts = (await this.payments(trx, invoice.id))
          .filter((p) => p.status === 'success' && p.receiptNumber)
          .map((p) => ({ number: p.receiptNumber!, amountKobo: p.amountKobo, paidAt: p.paidAt! }));
      }
      return invoices;
    });
  }

  /* ---------- Internals ---------- */

  private async enter(trx: Trx, schoolId: string): Promise<void> {
    await requireSchool(trx, schoolId);
    await requireModule(trx, schoolId, 'finance');
  }

  private async studentSchool(trx: Trx, studentId: string, permission: 'fee.read' | 'fee.manage'): Promise<string> {
    const student = await one(trx, sql<{ schoolId: string }>`select school_id as "schoolId" from app.student where id = ${studentId}`);
    if (!student) throw new NotFoundException('Not found');
    assertCanInSchool(permission, student.schoolId);
    await this.enter(trx, student.schoolId);
    return student.schoolId;
  }

  private async lockInvoice(trx: Trx, invoiceId: string) {
    const invoice = await one(
      trx,
      sql<{ id: string; schoolId: string; studentId: string; number: string; totalKobo: number; paidKobo: number }>`
        select id, school_id as "schoolId", student_id as "studentId", number, total_kobo::float as "totalKobo", paid_kobo::float as "paidKobo"
        from app.invoice where id = ${invoiceId} for update`,
    );
    if (!invoice) throw new NotFoundException('Not found');
    return invoice;
  }

  private lines(trx: Trx, invoiceId: string) {
    return rows(trx, sql<{ description: string; amountKobo: number }>`select description, amount_kobo::float as "amountKobo" from app.invoice_line where invoice_id = ${invoiceId} order by amount_kobo desc, description`);
  }

  private payments(trx: Trx, invoiceId: string) {
    return rows(
      trx,
      sql<InvoiceDetail['payments'][number]>`
        select p.id, p.amount_kobo::float as "amountKobo", p.method, p.status, p.paid_at::text as "paidAt", r.number as "receiptNumber", p.reference
        from app.payment p left join app.receipt r on r.tenant_id = p.tenant_id and r.payment_id = p.id
        where p.invoice_id = ${invoiceId} order by p.created_at desc`,
    );
  }

  /** Highest serial used this year for invoices or receipts at this school. */
  private async lastNumber(trx: Trx, schoolId: string, table: 'invoice' | 'receipt'): Promise<number> {
    const prefix = `${table === 'invoice' ? 'INV' : 'RCP'}-${new Date().getFullYear()}-%`;
    const row = await one(
      trx,
      sql<{ n: number }>`
        select coalesce(max(substring(number from '(\\d+)$')::int), 0) as n
        from ${sql.table(`app.${table}`)} where school_id = ${schoolId} and number like ${prefix}`,
    );
    return row?.n ?? 0;
  }
}
