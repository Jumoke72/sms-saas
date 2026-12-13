import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, call, createApp, login, signup, unique, type TestTenant } from './helpers.js';

/** D6 gate: a standalone school joins a group with nothing lost and nothing duplicated. */

let app: INestApplication;
let g: TestTenant; // the group
let s: TestTenant; // the standalone school that joins it
let outsider: TestTenant;
const before = { students: 0, invoiceNumber: '', receiptNumber: '', teacherEmail: '', teacherToken: '', guardianPhone: '08035550142' };

const post = (path: string, t: TestTenant, body: unknown, token = t.token) => call(app, 'post', path, t.slug, token).send(body as object);
const get = (path: string, t: TestTenant, token = t.token) => call(app, 'get', path, t.slug, token);
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** Builds a working school: session, class, teacher, students with a guardian, attendance, an invoice and a payment. */
async function populate(t: TestTenant, classId: { value?: string } = {}) {
  const session = await post(`/schools/${t.schoolId}/sessions`, t, { name: '2026/2027', startsOn: day(-90), endsOn: day(200) });
  await post(`/schools/${t.schoolId}/sessions/${session.body.id}/terms`, t, { name: 'First term', startsOn: day(-90), endsOn: day(10), makeCurrent: true });
  const cls = await post(`/schools/${t.schoolId}/classes`, t, { name: 'JSS 1A' });
  classId.value = cls.body.id;
  const teacherEmail = `${unique('t')}@example.com`;
  const teacher = await post(`/schools/${t.schoolId}/staff`, t, { fullName: 'Chinedu Eze', email: teacherEmail, role: 'teacher', password: PASSWORD });
  await post(`/schools/${t.schoolId}/classes/${cls.body.id}/teachers`, t, { teacherId: teacher.body.userId });
  const s1 = await post(`/schools/${t.schoolId}/students`, t, {
    firstName: 'Adaeze', lastName: 'Okonkwo', dateOfBirth: '2014-05-03', gender: 'female', classId: cls.body.id,
    guardian: { fullName: 'Ngozi Okonkwo', phone: before.guardianPhone, relationship: 'Mother' },
  });
  await post(`/schools/${t.schoolId}/students`, t, { firstName: 'Tunde', lastName: 'Bakare', dateOfBirth: '2014-02-01', gender: 'male', classId: cls.body.id });
  // attendance for today
  const teacherToken = (await login(app, t.slug, teacherEmail)).body.accessToken as string;
  await call(app, 'put', `/classes/${cls.body.id}/register`, t.slug, teacherToken).send({
    date: new Date().toISOString().slice(0, 10), takenAt: new Date().toISOString(), clientId: unique('reg'),
    marks: [{ studentId: s1.body.id, status: 'present' }],
  });
  // fees: one item, invoices, a part payment with a receipt
  await post(`/schools/${t.schoolId}/fees/items`, t, { name: 'Tuition', amountNaira: 100000, termId: null });
  await post(`/schools/${t.schoolId}/fees/generate`, t, { termId: (await get(`/schools/${t.schoolId}/setup`, t)).body.sessions[0].terms[0].id, dueOn: day(5) });
  const invoices = await get(`/schools/${t.schoolId}/invoices`, t);
  const paid = await post(`/invoices/${invoices.body.items[0].id}/payments`, t, { amountNaira: 40000, method: 'cash' });
  return { teacherEmail, teacherToken, invoiceNumber: invoices.body.items[0].number as string, receiptNumber: paid.body.payments[0].receiptNumber as string };
}

beforeAll(async () => {
  app = await createApp();
  g = await signup(app, 'group');
  s = await signup(app);
  outsider = await signup(app);
  // The group's own first school has a guardian with the SAME phone number: the accounts must merge into one.
  await populate(g);
  const built = await populate(s);
  Object.assign(before, built);
  before.students = 2;
}, 30000);

afterAll(async () => {
  await app.close();
});

describe('tenant merge', () => {
  it('refuses the wrong people and the wrong credentials', async () => {
    const body = { slug: s.slug, adminEmail: s.adminEmail, adminPassword: PASSWORD };
    expect((await post('/schools/merge-in', s, body)).status).toBe(403); // a standalone school's admin cannot take in schools
    expect((await post('/schools/merge-in', g, { ...body, adminPassword: 'wrong-password-12' })).status).toBe(403);
    expect((await post('/schools/merge-in', g, { ...body, slug: outsider.slug, adminEmail: s.adminEmail })).status).toBe(403);
    expect((await post('/schools/merge-in', g, { ...body, slug: 'no-such-school-x' })).status).toBe(404);
  });

  it('moves the school with nothing lost and nothing duplicated', async () => {
    const res = await post('/schools/merge-in', g, { slug: s.slug, adminEmail: s.adminEmail, adminPassword: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.movedRows).toBeGreaterThan(20);
    expect(res.body.mergedAccounts).toBe(1); // the shared guardian
    const movedSchoolId = res.body.schoolId as string;

    // The group now holds two schools.
    const schools = await get('/schools', g);
    expect(schools.body).toHaveLength(2);
    expect(schools.body.map((x: { id: string }) => x.id)).toContain(movedSchoolId);

    // Students, class, attendance, invoice, payment and receipt all arrived intact.
    const students = await get(`/schools/${movedSchoolId}/students`, g);
    expect(students.body.total).toBe(before.students);
    const setup = await get(`/schools/${movedSchoolId}/setup`, g);
    expect(setup.body.classes[0]).toMatchObject({ name: 'JSS 1A', enrolled: 2 });
    expect(setup.body.classes[0].teachers[0].teacherName).toBe('Chinedu Eze');
    const attendance = await get(`/schools/${movedSchoolId}/attendance`, g);
    expect(attendance.body.classes[0].present).toBe(1);
    const invoices = await get(`/schools/${movedSchoolId}/invoices`, g);
    expect(invoices.body.total).toBe(2);
    const moved = invoices.body.items.find((i: { number: string }) => i.number === before.invoiceNumber);
    expect(moved).toMatchObject({ paidKobo: 4_000_000, status: 'part_paid' });
    const detail = await get(`/invoices/${moved.id}`, g);
    expect(detail.body.payments[0].receiptNumber).toBe(before.receiptNumber);
  });

  it('retires the old address and ends its sessions', async () => {
    expect((await call(app, 'get', '/tenant', s.slug)).status).toBe(404);
    expect((await get('/me', s, before.teacherToken)).status).toBe(404); // old host gone
    expect((await call(app, 'get', '/me', g.slug).set('authorization', `Bearer ${before.teacherToken}`)).status).toBe(401); // old token useless at the group
  });

  it('moved people sign in at the group with their old passwords and scopes', async () => {
    const admin = await login(app, g.slug, s.adminEmail);
    expect(admin.status).toBe(200);
    const me = await call(app, 'get', '/me', g.slug, admin.body.accessToken);
    expect(me.body.roles).toEqual([{ role: 'school_admin', schoolId: expect.any(String) }]);
    expect(me.body.schools).toHaveLength(1); // still scoped to their own school, now inside the group
    const teacher = await login(app, g.slug, before.teacherEmail);
    expect(teacher.status).toBe(200);
  });

  it('folds the shared guardian into one account that sees children at both schools', async () => {
    const sent = await post('/auth/otp/request', g, { phone: before.guardianPhone }, '');
    const session = await post('/auth/otp/verify', g, { phone: before.guardianPhone, code: sent.body.devCode }, '');
    expect(session.status).toBe(200);
    const children = await call(app, 'get', '/my/children', g.slug, session.body.accessToken);
    expect(children.body).toHaveLength(2); // one child per school, one sign-in
    const users = await get('/users', g);
    expect(users.body.filter((u: { phone: string | null }) => u.phone === '+2348035550142')).toHaveLength(1);
  });

  it('is repeat-safe: the retired school cannot be merged again', async () => {
    const again = await post('/schools/merge-in', g, { slug: s.slug, adminEmail: s.adminEmail, adminPassword: PASSWORD });
    expect(again.status).toBe(404);
  });
});
