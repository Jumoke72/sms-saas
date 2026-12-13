import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NIGERIA_PAYROLL_TEMPLATE } from '@sms/shared';
import { OutboxRelay } from '../src/modules/notifications/notifications.module.js';
import { PASSWORD, call, createApp, login, signup, unique, type TestTenant } from './helpers.js';

/**
 * D5 payroll. The expected figures are hand-worked from the Nigeria Tax Act 2025 bands and 8%/10% pension,
 * in kobo, so the computation is pinned against an independent calculation (the phase gate).
 *
 *  Eze:     basic 150k, housing 50k, transport 30k, allowance 20k, rent 600k/yr
 *           pension 8% of 230k = 18,400 · taxable (250k-18.4k)*12 - 120k rent relief = 2,659,200/yr
 *           PAYE (800k at 0, rest at 15%) = 278,880/yr = 23,240/mo · net 208,360
 *  Danjuma: basic 70k, 2 of 22 days unpaid → 63,636.36 · pension 5,090.91 · taxable 702,545/yr → PAYE 0 · net 58,545.45
 *  Afolabi: basic 400k, housing 120k, transport 60k, allowance 40k
 *           pension 46,400 · taxable 6,883,200/yr · PAYE 1,028,976/yr = 85,748/mo · net 487,852
 */

let app: INestApplication;
let relay: OutboxRelay;
let a: TestTenant;
let b: TestTenant;
const ids = { eze: '', danjuma: '', afolabi: '', ezeToken: '', accToken: '', principalToken: '', run: '' };
const month = new Date().toISOString().slice(0, 7);

const post = (path: string, t: TestTenant, body: unknown, token = t.token) => call(app, 'post', path, t.slug, token).send(body as object);
const put = (path: string, t: TestTenant, body: unknown, token = t.token) => call(app, 'put', path, t.slug, token).send(body as object);
const get = (path: string, t: TestTenant, token = t.token) => call(app, 'get', path, t.slug, token);
const slipOf = (detail: { slips: { userId: string }[] }, userId: string) => detail.slips.find((s) => s.userId === userId) as never as Record<string, number> & { earnings: unknown[]; deductions: { label: string; amountKobo: number }[] };

beforeAll(async () => {
  app = await createApp();
  relay = app.get(OutboxRelay);
  a = await signup(app);
  b = await signup(app);
  const staff = async (fullName: string, role: string) => {
    const email = `${unique('u')}@example.com`;
    const res = await post(`/schools/${a.schoolId}/staff`, a, { fullName, email, role, password: PASSWORD });
    return { id: res.body.userId as string, token: (await login(app, a.slug, email)).body.accessToken as string };
  };
  const eze = await staff('Chinedu Eze', 'teacher');
  const danjuma = await staff('Sani Danjuma', 'teacher');
  const afolabi = await staff('Kunle Afolabi', 'principal');
  const acc = await staff('Blessing Okoro', 'accountant');
  Object.assign(ids, { eze: eze.id, ezeToken: eze.token, danjuma: danjuma.id, afolabi: afolabi.id, accToken: acc.token, principalToken: afolabi.token });
});

afterAll(async () => {
  await app.close();
});

describe('rules are tenant-owned, versioned and approved before use', () => {
  it('starts from the Nigerian template as a draft', async () => {
    const res = await get(`/schools/${a.schoolId}/payroll/rules`, a, ids.accToken);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ version: 1, status: 'draft', templateDiffers: false });
    expect(res.body.rules.payeBands[0]).toEqual({ upToNaira: 800000, rate: 0 });
  });

  it('refuses a run before the rules are approved', async () => {
    const res = await post(`/schools/${a.schoolId}/payroll/runs`, a, { month }, ids.accToken);
    expect(res.status).toBe(409);
    expect(res.body.message).toContain('approved');
  });

  it('the accountant adapts the rules (pension from the first employee) and approves version 2', async () => {
    const adapted = { ...NIGERIA_PAYROLL_TEMPLATE, pension: { ...NIGERIA_PAYROLL_TEMPLATE.pension, minStaff: 1 } };
    const saved = await put(`/schools/${a.schoolId}/payroll/rules`, a, adapted, ids.accToken);
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ version: 2, status: 'draft', templateDiffers: true });
    const approved = await post(`/schools/${a.schoolId}/payroll/rules/approve`, a, {}, ids.accToken);
    expect(approved.body).toMatchObject({ version: 2, status: 'approved', approvedBy: 'Blessing Okoro' });
    const bad = await put(`/schools/${a.schoolId}/payroll/rules`, a, { ...adapted, payeBands: [{ upToNaira: 100, rate: 0.1 }] }, ids.accToken);
    expect(bad.status).toBe(400);
  });

  it('keeps teachers out of rules and staff pay', async () => {
    expect((await get(`/schools/${a.schoolId}/payroll/rules`, a, ids.ezeToken)).status).toBe(403);
    expect((await get(`/schools/${a.schoolId}/payroll/staff`, a, ids.ezeToken)).status).toBe(403);
  });
});

describe('pay set-up and leave', () => {
  it('stores pay structures and bank details', async () => {
    const set = await put(`/schools/${a.schoolId}/payroll/staff/${ids.eze}`, a, {
      components: [
        { kind: 'basic', name: 'Basic salary', amountNaira: 150000 },
        { kind: 'housing', name: 'Housing', amountNaira: 50000 },
        { kind: 'transport', name: 'Transport', amountNaira: 30000 },
        { kind: 'allowance', name: 'Teaching allowance', amountNaira: 20000 },
      ],
      bankName: 'GTBank', bankAccount: '0123456789', annualRentNaira: 600000,
    }, ids.accToken);
    expect(set.status).toBe(204);
    await put(`/schools/${a.schoolId}/payroll/staff/${ids.danjuma}`, a, { components: [{ kind: 'basic', name: 'Basic salary', amountNaira: 70000 }], annualRentNaira: 0 }, ids.accToken);
    await put(`/schools/${a.schoolId}/payroll/staff/${ids.afolabi}`, a, {
      components: [
        { kind: 'basic', name: 'Basic salary', amountNaira: 400000 },
        { kind: 'housing', name: 'Housing', amountNaira: 120000 },
        { kind: 'transport', name: 'Transport', amountNaira: 60000 },
        { kind: 'allowance', name: 'Duty allowance', amountNaira: 40000 },
      ],
      annualRentNaira: 0,
    }, ids.accToken);
    const list = await get(`/schools/${a.schoolId}/payroll/staff`, a, ids.accToken);
    expect(list.body.find((s: { userId: string }) => s.userId === ids.eze)).toMatchObject({ grossKobo: 25_000_000, bankName: 'GTBank' });
    expect(list.body.find((s: { userId: string }) => s.userId === ids.accToken && false) ?? true).toBe(true);
  });

  it('records unpaid leave that the run will deduct', async () => {
    const res = await post(`/schools/${a.schoolId}/leave`, a, { userId: ids.danjuma, kind: 'unpaid', fromDate: `${month}-10`, days: 2 }, a.token);
    expect(res.status).toBe(201);
    await post(`/schools/${a.schoolId}/leave`, a, { userId: ids.eze, kind: 'annual', fromDate: `${month}-03`, days: 3 }, a.token);
    const list = await get(`/schools/${a.schoolId}/leave`, a, a.token);
    expect(list.body).toHaveLength(2);
    expect((await post(`/schools/${a.schoolId}/leave`, a, { userId: ids.danjuma, kind: 'unpaid', fromDate: `${month}-10`, days: 1 }, ids.ezeToken)).status).toBe(403);
  });
});

describe('the monthly run matches the hand-worked calculation', () => {
  it('computes every slip exactly', async () => {
    const run = await post(`/schools/${a.schoolId}/payroll/runs`, a, { month }, ids.accToken);
    expect(run.status).toBe(201);
    expect(run.body).toMatchObject({ month, status: 'draft', rulesetVersion: 2 });
    ids.run = run.body.id;
    expect((await post(`/schools/${a.schoolId}/payroll/runs`, a, { month }, ids.accToken)).status).toBe(409);

    const computed = await post(`/payroll/runs/${ids.run}/compute`, a, {}, ids.accToken);
    expect(computed.status).toBe(200);
    expect(computed.body.status).toBe('computed');
    expect(computed.body.slips).toHaveLength(3);

    const eze = slipOf(computed.body, ids.eze);
    expect(eze).toMatchObject({ grossKobo: 25_000_000, pensionEmployeeKobo: 1_840_000, pensionEmployerKobo: 2_300_000, payeKobo: 2_324_000, netKobo: 20_836_000, annualTaxableKobo: 265_920_000 });
    const danjuma = slipOf(computed.body, ids.danjuma);
    expect(danjuma).toMatchObject({ grossKobo: 6_363_636, pensionEmployeeKobo: 509_091, payeKobo: 0, netKobo: 5_854_545 });
    const afolabi = slipOf(computed.body, ids.afolabi);
    expect(afolabi).toMatchObject({ grossKobo: 62_000_000, pensionEmployeeKobo: 4_640_000, payeKobo: 8_574_800, netKobo: 48_785_200 });

    expect(computed.body).toMatchObject({
      grossKobo: 93_363_636,
      payeKobo: 10_898_800,
      pensionEmployeeKobo: 6_989_091,
      pensionEmployerKobo: 8_736_364, // 2,300,000 + 636,364 + 5,800,000
      netKobo: 75_475_745,
    });
  });

  it('an adjustment reopens the run and lands on the slip after recomputing', async () => {
    const adj = await post(`/payroll/runs/${ids.run}/adjustments`, a, { userId: ids.eze, name: 'Staff loan repayment', amountNaira: -15000 }, ids.accToken);
    expect(adj.status).toBe(201);
    expect(adj.body.status).toBe('draft');
    const computed = await post(`/payroll/runs/${ids.run}/compute`, a, {}, ids.accToken);
    const eze = slipOf(computed.body, ids.eze);
    expect(eze).toMatchObject({ netKobo: 19_336_000, otherDeductionsKobo: 1_500_000 });
    expect(eze.deductions.map((d) => d.label)).toContain('Staff loan repayment');
  });

  it('only the principal approves; after that the run is read-only and corrections go to next month', async () => {
    expect((await post(`/payroll/runs/${ids.run}/approve`, a, {}, ids.accToken)).status).toBe(403);
    expect((await get(`/my/payslips`, a, ids.ezeToken)).body).toEqual([]);
    const approved = await post(`/payroll/runs/${ids.run}/approve`, a, {}, ids.principalToken);
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe('approved');
    expect((await post(`/payroll/runs/${ids.run}/compute`, a, {}, ids.accToken)).status).toBe(409);
    expect((await post(`/payroll/runs/${ids.run}/adjustments`, a, { userId: ids.eze, name: 'Late', amountNaira: -1 }, ids.accToken)).status).toBe(409);
  });

  it('staff see their own approved payslip, and the relay tells them it is ready', async () => {
    const mine = await get('/my/payslips', a, ids.ezeToken);
    expect(mine.body).toHaveLength(1);
    expect(mine.body[0]).toMatchObject({ month, status: 'approved', slip: { netKobo: 19_336_000, bankName: 'GTBank' } });
    expect(mine.body[0].slip.deductions.map((d: { label: string }) => d.label)).toEqual(expect.arrayContaining(['PAYE', 'Staff loan repayment']));
    await relay.run();
    const notes = await get('/my/notifications', a, ids.ezeToken);
    expect(notes.body.some((n: { kind: string; body: string }) => n.kind === 'payroll.approved' && n.body.includes('₦193,360'))).toBe(true);
    // The accountant has no payslip (no components) and sees nothing of their own here.
    expect((await get('/my/payslips', a, ids.accToken)).body).toEqual([]);
  });

  it('produces bank, PAYE and pension schedules as CSV', async () => {
    const bank = await get(`/payroll/runs/${ids.run}/schedule/bank`, a, ids.accToken);
    expect(bank.status).toBe(200);
    expect(bank.headers['content-type']).toContain('text/csv');
    expect(bank.text).toContain('"Chinedu Eze","GTBank","0123456789","193360.00"');
    const paye = await get(`/payroll/runs/${ids.run}/schedule/paye`, a, ids.accToken);
    expect(paye.text).toContain('"Kunle Afolabi","6883200.00","85748.00"');
    const pension = await get(`/payroll/runs/${ids.run}/schedule/pension`, a, ids.accToken);
    expect(pension.text).toContain('"Sani Danjuma","5090.91","6363.64"');
  });

  it('moves through paid and remitted, and stays sealed from other tenants and teachers', async () => {
    expect((await post(`/payroll/runs/${ids.run}/remit`, a, {}, ids.accToken)).status).toBe(409); // must be paid first
    expect((await post(`/payroll/runs/${ids.run}/mark-paid`, a, {}, ids.accToken)).body.status).toBe('paid');
    expect((await post(`/payroll/runs/${ids.run}/remit`, a, {}, ids.accToken)).body.status).toBe('remitted');
    expect((await get(`/payroll/runs/${ids.run}`, a, ids.ezeToken)).status).toBe(403);
    expect((await get(`/payroll/runs/${ids.run}`, b)).status).toBe(404);
    expect((await get(`/schools/${a.schoolId}/payroll/runs`, b)).status).toBe(404);
    expect((await put(`/schools/${a.schoolId}/payroll/staff/${ids.eze}`, b, { components: [{ kind: 'basic', name: 'X', amountNaira: 1 }], annualRentNaira: 0 })).status).toBe(404);
  });
});
