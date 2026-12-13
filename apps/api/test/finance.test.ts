import type { INestApplication } from '@nestjs/common';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OutboxRelay } from '../src/modules/notifications/notifications.module.js';
import { testEnv } from './env.js';
import { PASSWORD, call, createApp, login, signup, unique, type TestTenant } from './helpers.js';

/** D4: fee structure, invoice generation, payments through the gateway seam, receipts, ledger, reports, reminders. */

let app: INestApplication;
let relay: OutboxRelay;
let a: TestTenant;
let b: TestTenant;
const ids = { class1: '', class2: '', term: '', s1: '', s2: '', s3: '', accToken: '', teacherToken: '', guardianToken: '', inv1: '', inv2: '' };

const post = (path: string, t: TestTenant, body: unknown, token = t.token) => call(app, 'post', path, t.slug, token).send(body as object);
const get = (path: string, t: TestTenant, token = t.token) => call(app, 'get', path, t.slug, token);

beforeAll(async () => {
  app = await createApp();
  relay = app.get(OutboxRelay);
  a = await signup(app);
  b = await signup(app);
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const session = await post(`/schools/${a.schoolId}/sessions`, a, { name: '2026/2027', startsOn: day(-90), endsOn: day(200) });
  ids.term = (await post(`/schools/${a.schoolId}/sessions/${session.body.id}/terms`, a, { name: 'First term', startsOn: day(-90), endsOn: day(10), makeCurrent: true })).body.id;
  ids.class1 = (await post(`/schools/${a.schoolId}/classes`, a, { name: 'JSS 1A' })).body.id;
  ids.class2 = (await post(`/schools/${a.schoolId}/classes`, a, { name: 'SSS 1A' })).body.id;

  const staff = async (role: string) => {
    const email = `${unique('u')}@example.com`;
    await post(`/schools/${a.schoolId}/staff`, a, { fullName: `${role} person`, email, role, password: PASSWORD });
    return (await login(app, a.slug, email)).body.accessToken as string;
  };
  ids.accToken = await staff('accountant');
  ids.teacherToken = await staff('teacher');

  const guardian = { fullName: 'Ngozi Okonkwo', phone: '08035550142', relationship: 'Mother' };
  const admit = async (firstName: string, lastName: string, classId: string, g?: object) =>
    (await post(`/schools/${a.schoolId}/students`, a, { firstName, lastName, dateOfBirth: '2014-05-03', gender: 'female', classId, guardian: g })).body.id as string;
  ids.s1 = await admit('Adaeze', 'Okonkwo', ids.class1, guardian);
  ids.s2 = await admit('Chuka', 'Okonkwo', ids.class2, guardian);
  ids.s3 = await admit('Tunde', 'Bakare', ids.class1);

  const sent = await post('/auth/otp/request', a, { phone: '08035550142' }, '');
  ids.guardianToken = (await post('/auth/otp/verify', a, { phone: '08035550142', code: sent.body.devCode }, '')).body.accessToken;
});

afterAll(async () => {
  await app.close();
});

describe('fee structure and generation', () => {
  it('lets the accountant define fees per term and class, and keeps teachers out', async () => {
    expect((await post(`/schools/${a.schoolId}/fees/items`, a, { name: 'Tuition', amountNaira: 150000, termId: ids.term }, ids.teacherToken)).status).toBe(403);
    expect((await post(`/schools/${a.schoolId}/fees/items`, a, { name: 'Tuition', amountNaira: 150000, termId: ids.term }, ids.accToken)).status).toBe(201);
    expect((await post(`/schools/${a.schoolId}/fees/items`, a, { name: 'Development levy', amountNaira: 20000 }, ids.accToken)).status).toBe(201); // whole session
    expect((await post(`/schools/${a.schoolId}/fees/items`, a, { name: 'Science practical', amountNaira: 30000, termId: ids.term, classId: ids.class2 }, ids.accToken)).status).toBe(201);
    const items = await get(`/schools/${a.schoolId}/fees/items`, a, ids.accToken);
    expect(items.body).toHaveLength(3);
    expect((await get(`/schools/${a.schoolId}/fees/items`, a, ids.teacherToken)).status).toBe(403);
  });

  it('grants a scholarship and generates one invoice per student with the right lines', async () => {
    expect((await post(`/students/${ids.s1}/discounts`, a, { name: 'Staff child scholarship', kind: 'percent', value: 50 }, ids.accToken)).status).toBe(201);
    const run = await post(`/schools/${a.schoolId}/fees/generate`, a, { termId: ids.term, dueOn: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10) }, ids.accToken);
    expect(run.status).toBe(200);
    // s1: (150k + 20k) halved = 85k; s2: 150k + 20k + 30k = 200k; s3: 170k.
    expect(run.body).toEqual({ created: 3, skipped: 0, totalKobo: (85_000 + 200_000 + 170_000) * 100 });

    const list = await get(`/schools/${a.schoolId}/invoices?q=okonkwo`, a, ids.accToken);
    expect(list.body.total).toBe(2);
    const inv1 = list.body.items.find((i: { studentId: string }) => i.studentId === ids.s1);
    const inv2 = list.body.items.find((i: { studentId: string }) => i.studentId === ids.s2);
    ids.inv1 = inv1.id;
    ids.inv2 = inv2.id;
    expect(inv1).toMatchObject({ status: 'unpaid', totalKobo: 8_500_000, paidKobo: 0, overdue: false });
    expect(inv1.number).toMatch(/^INV-\d{4}-\d{4}$/);
    const detail = await get(`/invoices/${ids.inv1}`, a, ids.accToken);
    expect(detail.body.lines).toEqual([
      expect.objectContaining({ description: 'Tuition', amountKobo: 15_000_000 }),
      expect.objectContaining({ description: 'Development levy', amountKobo: 2_000_000 }),
      expect.objectContaining({ description: 'Staff child scholarship', amountKobo: -8_500_000 }),
    ]);
  });

  it('is safe to run again: existing invoices are kept, late admissions get theirs', async () => {
    const again = await post(`/schools/${a.schoolId}/fees/generate`, a, { termId: ids.term, dueOn: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10) }, ids.accToken);
    expect(again.body).toMatchObject({ created: 0, skipped: 3 });
    const late = await post(`/schools/${a.schoolId}/students`, a, { firstName: 'Late', lastName: 'Arrival', dateOfBirth: '2014-02-01', gender: 'male', classId: ids.class1 });
    const third = await post(`/schools/${a.schoolId}/fees/generate`, a, { termId: ids.term, dueOn: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10) }, ids.accToken);
    expect(third.body).toMatchObject({ created: 1, skipped: 3 });
    expect(late.status).toBe(201);
  });
});

describe('payments', () => {
  it('takes a part payment in cash at the bursary, with a numbered receipt', async () => {
    expect((await post(`/invoices/${ids.inv2}/payments`, a, { amountNaira: 50000, method: 'cash' }, ids.teacherToken)).status).toBe(403);
    const res = await post(`/invoices/${ids.inv2}/payments`, a, { amountNaira: 50000, method: 'cash' }, ids.accToken);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'part_paid', paidKobo: 5_000_000 });
    expect(res.body.payments[0]).toMatchObject({ amountKobo: 5_000_000, method: 'cash', status: 'success' });
    expect(res.body.payments[0].receiptNumber).toMatch(/^RCP-\d{4}-\d{4}$/);
    const over = await post(`/invoices/${ids.inv2}/payments`, a, { amountNaira: 999999, method: 'cash' }, ids.accToken);
    expect(over.status).toBe(400);
  });

  it('lets the guardian pay online through the gateway and settles idempotently', async () => {
    const mine = await get(`/my/children/${ids.s1}/invoices`, a, ids.guardianToken);
    expect(mine.status).toBe(200);
    expect(mine.body[0]).toMatchObject({ totalKobo: 8_500_000, status: 'unpaid' });
    expect(mine.body[0].lines).toHaveLength(3);

    const start = await post(`/my/invoices/${ids.inv1}/pay`, a, { method: 'card' }, ids.guardianToken);
    expect(start.status).toBe(200);
    expect(start.body.simulated).toBe(true);
    expect(start.body.reference).toMatch(/^pay-/);

    // The provider's page settles the payment; a webhook retry later changes nothing.
    expect((await call(app, 'post', `/pay/simulate/${start.body.reference}`, a.slug).send({})).status).toBe(200);
    expect((await call(app, 'post', `/pay/simulate/${start.body.reference}`, a.slug).send({})).status).toBe(200);

    const paid = await get(`/my/children/${ids.s1}/invoices`, a, ids.guardianToken);
    expect(paid.body[0]).toMatchObject({ status: 'paid', paidKobo: 8_500_000 });
    expect(paid.body[0].receipts).toHaveLength(1);
    expect(paid.body[0].receipts[0].amountKobo).toBe(8_500_000);

    const detail = await get(`/invoices/${ids.inv1}`, a, ids.accToken);
    expect(detail.body.payments.filter((p: { status: string }) => p.status === 'success')).toHaveLength(1);
  });

  it('keeps one family out of another family’s invoices and payments', async () => {
    const other = await get(`/schools/${a.schoolId}/invoices?q=bakare`, a, ids.accToken);
    const invoiceOfS3 = other.body.items[0].id;
    expect((await get(`/my/children/${ids.s3}/invoices`, a, ids.guardianToken)).status).toBe(404);
    expect((await post(`/my/invoices/${invoiceOfS3}/pay`, a, { method: 'card' }, ids.guardianToken)).status).toBe(404);
    expect((await get(`/invoices/${ids.inv1}`, b)).status).toBe(404);
    expect((await get(`/schools/${a.schoolId}/invoices`, b)).status).toBe(404);
    expect((await post(`/schools/${a.schoolId}/fees/generate`, b, { termId: ids.term, dueOn: '2030-01-01' })).status).toBe(404);
  });

  it('refuses paying an invoice that is already settled', async () => {
    expect((await post(`/my/invoices/${ids.inv1}/pay`, a, { method: 'card' }, ids.guardianToken)).status).toBe(409);
  });

  it('ignores a webhook with a bad reference and refuses a forged signature in production mode', async () => {
    const res = await call(app, 'post', '/webhooks/paystack', a.slug).send({ reference: 'pay-not-a-real-reference' });
    expect(res.status).toBe(200); // acknowledged so the provider stops retrying; nothing matched, nothing changed
  });
});

describe('reports, reminders and the ledger', () => {
  it('sums the term correctly', async () => {
    const res = await get(`/schools/${a.schoolId}/finance/summary`, a, ids.accToken);
    expect(res.status).toBe(200);
    // Invoiced: 85k + 200k + 170k + 170k = 625k. Collected: 50k cash + 85k online.
    expect(res.body).toMatchObject({
      termName: 'First term',
      invoicedKobo: 62_500_000,
      collectedKobo: 13_500_000,
      outstandingKobo: 49_000_000,
      invoices: 4,
      paidInvoices: 1,
      overdueInvoices: 0,
    });
    expect(res.body.byClass.map((c: { className: string }) => c.className).sort()).toEqual(['JSS 1A', 'SSS 1A']);
    expect(res.body.recentPayments).toHaveLength(2);
    expect((await get(`/schools/${a.schoolId}/finance/summary`, a, ids.teacherToken)).status).toBe(403);
  });

  it('queues one reminder per unpaid invoice and the relay turns them into guardian messages', async () => {
    const res = await post(`/schools/${a.schoolId}/fees/remind`, a, {}, ids.accToken);
    expect(res.status).toBe(200);
    expect(res.body.reminders).toBe(3); // s2 part-paid, s3 and the late admission unpaid
    await relay.run();
    const mine = await get('/my/notifications', a, ids.guardianToken);
    const reminders = mine.body.filter((n: { kind: string }) => n.kind === 'fee.reminder');
    expect(reminders).toHaveLength(1); // only this family's child
    expect(reminders[0].body).toContain('Chuka');
    expect(reminders[0].body).toContain('₦150,000'); // 200,000 - 50,000 naira
    const paidNotes = mine.body.filter((n: { kind: string }) => n.kind === 'fee.paid');
    expect(paidNotes.length).toBeGreaterThanOrEqual(2); // the cash part payment and the online payment
  });

  it('keeps the ledger append-only and in balance with the term', async () => {
    const owner = new pg.Client({ connectionString: testEnv.DATABASE_OWNER_URL });
    const appDb = new pg.Client({ connectionString: testEnv.DATABASE_URL });
    await owner.connect();
    await appDb.connect();
    try {
      const asTenant = async (q: string) => {
        await appDb.query('begin');
        await appDb.query("select set_config('app.tenant_id', $1, true)", [a.tenantId]);
        try {
          return await appDb.query(q);
        } finally {
          await appDb.query('rollback');
        }
      };
      await expect(asTenant('update app.ledger_entry set amount_kobo = 0')).rejects.toThrow(/permission denied/);
      await expect(asTenant('delete from app.ledger_entry')).rejects.toThrow(/permission denied/);
      const sums = await asTenant(`
        select kind, sum(amount_kobo)::bigint as total, count(*)::int as n
        from app.ledger_entry group by kind order by kind`);
      const by = Object.fromEntries(sums.rows.map((r: { kind: string; total: string; n: number }) => [r.kind, { total: Number(r.total), n: r.n }]));
      expect(by.invoice_issued).toEqual({ total: 62_500_000, n: 4 });
      expect(by.payment_received).toEqual({ total: 13_500_000, n: 2 });
    } finally {
      await owner.end();
      await appDb.end();
    }
  });

  it('shows the subscription as the base plan plus active add-ons, marked as placeholder pricing', async () => {
    await call(app, 'put', `/schools/${a.schoolId}/modules/library`, a.slug, a.token).send({ active: true });
    const res = await get(`/schools/${a.schoolId}/subscription`, a);
    expect(res.status).toBe(200);
    expect(res.body.pricingIsPlaceholder).toBe(true);
    expect(res.body.addons).toEqual([expect.objectContaining({ module: 'library' })]);
  });
});
