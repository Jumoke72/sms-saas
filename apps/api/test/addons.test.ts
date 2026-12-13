import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, call, createApp, login, signup, unique, type TestTenant } from './helpers.js';

/** D6 add-ons: library, transport, hostel, assignments — each behind its per-school switch. */

let app: INestApplication;
let t: TestTenant;
let other: TestTenant;
let classId = '';
let subjectId = '';
let teacherToken = '';
let otherClassId = '';
const students: string[] = [];

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const post = (path: string, body: unknown, token = t.token, slug = t.slug) => call(app, 'post', path, slug, token).send(body as object);
const put = (path: string, body: unknown, token = t.token) => call(app, 'put', path, t.slug, token).send(body as object);
const get = (path: string, token = t.token, slug = t.slug) => call(app, 'get', path, slug, token);

beforeAll(async () => {
  app = await createApp();
  t = await signup(app);
  other = await signup(app);
  const session = await post(`/schools/${t.schoolId}/sessions`, { name: '2026/2027', startsOn: day(-60), endsOn: day(240) });
  await post(`/schools/${t.schoolId}/sessions/${session.body.id}/terms`, { name: 'First term', startsOn: day(-60), endsOn: day(30), makeCurrent: true });
  const cls = await post(`/schools/${t.schoolId}/classes`, { name: 'JSS 2A' });
  classId = cls.body.id;
  const subj = await post(`/schools/${t.schoolId}/subjects`, { name: 'Mathematics' });
  subjectId = subj.body.id;
  const teacherEmail = `${unique('t')}@example.com`;
  const teacher = await post(`/schools/${t.schoolId}/staff`, { fullName: 'Bola Ahmed', email: teacherEmail, role: 'teacher', password: PASSWORD });
  await post(`/schools/${t.schoolId}/classes/${classId}/teachers`, { teacherId: teacher.body.userId });
  for (const [first, last] of [['Amina', 'Yusuf'], ['Emeka', 'Obi']]) {
    const st = await post(`/schools/${t.schoolId}/students`, { firstName: first, lastName: last, dateOfBirth: '2013-04-05', gender: 'female', classId });
    students.push(st.body.id);
  }
  teacherToken = (await login(app, t.slug, teacherEmail)).body.accessToken as string;
  // a class the teacher does NOT teach
  otherClassId = (await post(`/schools/${t.schoolId}/classes`, { name: 'JSS 3B' })).body.id;
  // fees: so a library fine has an invoice to land on
  await post(`/schools/${t.schoolId}/fees/items`, { name: 'Tuition', amountNaira: 50000, termId: null });
  const setup = await get(`/schools/${t.schoolId}/setup`);
  await post(`/schools/${t.schoolId}/fees/generate`, { termId: setup.body.sessions[0].terms[0].id, dueOn: day(10) });
}, 30000);

afterAll(async () => {
  await app.close();
});

describe('the switch', () => {
  it('each add-on is off until bought, and 403s say so', async () => {
    expect((await get(`/schools/${t.schoolId}/library/books`)).status).toBe(403);
    expect((await get(`/schools/${t.schoolId}/transport/routes`)).status).toBe(403);
    expect((await get(`/schools/${t.schoolId}/hostel/rooms`)).status).toBe(403);
    expect((await get(`/schools/${t.schoolId}/assignments`)).status).toBe(403);
  });

  it('turning a module on opens it; the others stay shut', async () => {
    const on = await put(`/schools/${t.schoolId}/modules/library`, { active: true });
    expect(on.status).toBe(200);
    expect((await get(`/schools/${t.schoolId}/library/books`)).status).toBe(200);
    expect((await get(`/schools/${t.schoolId}/transport/routes`)).status).toBe(403);
    for (const key of ['transport', 'hostel', 'assignments']) {
      expect((await put(`/schools/${t.schoolId}/modules/${key}`, { active: true })).status).toBe(200);
    }
  });
});

describe('library', () => {
  let bookId = '';
  let loanId = '';

  it('catalogues books and refuses a duplicate ISBN', async () => {
    const added = await post(`/schools/${t.schoolId}/library/books`, { title: 'Things Fall Apart', author: 'Chinua Achebe', isbn: '9780385474542', copies: 2 });
    expect(added.status).toBe(201);
    bookId = added.body.id;
    expect((await post(`/schools/${t.schoolId}/library/books`, { title: 'Copy', isbn: '9780385474542', copies: 1 })).status).toBe(409);
    const list = await get(`/schools/${t.schoolId}/library/books?q=achebe`);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({ title: 'Things Fall Apart', copies: 2, onLoan: 0 });
  });

  it('issues within the copies it has', async () => {
    const first = await post(`/schools/${t.schoolId}/library/loans`, { bookId, studentId: students[0], dueOn: day(14) });
    expect(first.status).toBe(201);
    loanId = first.body.id;
    expect((await post(`/schools/${t.schoolId}/library/loans`, { bookId, studentId: students[1], dueOn: day(14) })).status).toBe(201);
    const third = await post(`/schools/${t.schoolId}/library/loans`, { bookId, studentId: students[0], dueOn: day(14) });
    expect(third.status).toBe(409); // both copies are out
    const open = await get(`/schools/${t.schoolId}/library/loans?open=1`);
    expect(open.body).toHaveLength(2);
  });

  it('returns with a fine that lands on the term invoice and in the ledger', async () => {
    const invoiceBefore = (await get(`/schools/${t.schoolId}/invoices`)).body.items.find((i: { studentId: string }) => i.studentId === students[0]);
    const done = await post(`/schools/${t.schoolId}/library/loans/${loanId}/return`, { fineNaira: 500 });
    expect(done.status).toBe(200);
    expect(done.body).toEqual({ returned: true, finePosted: true });
    expect((await post(`/schools/${t.schoolId}/library/loans/${loanId}/return`, { fineNaira: 0 })).status).toBe(409); // already back
    const invoice = await get(`/invoices/${invoiceBefore.id}`);
    expect(invoice.body.totalKobo).toBe(invoiceBefore.totalKobo + 50_000);
    expect(invoice.body.lines.some((l: { description: string }) => l.description === 'Library fine: Things Fall Apart')).toBe(true);
    const summary = await get(`/schools/${t.schoolId}/finance/summary`);
    expect(summary.body.invoicedKobo).toBe(10_000_000 + 50_000); // two tuition invoices plus the fine
  });
});

describe('transport', () => {
  it('routes, vehicles, pickups and fuel hang together', async () => {
    const route = await post(`/schools/${t.schoolId}/transport/routes`, { name: 'Ikeja line', description: 'Allen Avenue and environs' });
    expect(route.status).toBe(201);
    expect((await post(`/schools/${t.schoolId}/transport/routes`, { name: 'Ikeja line' })).status).toBe(409);
    const vehicle = await post(`/schools/${t.schoolId}/transport/vehicles`, { name: 'Bus 1', plate: 'LAG-234-XY', routeId: route.body.id, driverName: 'Mr Sani' });
    expect(vehicle.status).toBe(201);
    expect((await put(`/schools/${t.schoolId}/transport/pickups`, { studentId: students[0], routeId: route.body.id, stop: 'Allen junction' })).status).toBe(200);
    expect((await post(`/schools/${t.schoolId}/transport/fuel`, { vehicleId: vehicle.body.id, onDate: day(0), litres: 45.5, costNaira: 38000 })).status).toBe(201);
    const routes = await get(`/schools/${t.schoolId}/transport/routes`);
    expect(routes.body[0]).toMatchObject({ name: 'Ikeja line', students: 1 });
    expect(routes.body[0].vehicles[0]).toMatchObject({ name: 'Bus 1', plate: 'LAG-234-XY' });
    const fuel = await get(`/schools/${t.schoolId}/transport/fuel`);
    expect(fuel.body[0]).toMatchObject({ vehicleName: 'Bus 1', costKobo: 3_800_000 });
  });
});

describe('hostel', () => {
  let roomId = '';

  it('fills rooms only to capacity', async () => {
    const room = await post(`/schools/${t.schoolId}/hostel/rooms`, { name: 'Unity House 1', capacity: 1 });
    expect(room.status).toBe(201);
    roomId = room.body.id;
    expect((await post(`/schools/${t.schoolId}/hostel/allocations`, { studentId: students[0], roomId, fromDate: day(0) })).status).toBe(201);
    expect((await post(`/schools/${t.schoolId}/hostel/allocations`, { studentId: students[1], roomId, fromDate: day(0) })).status).toBe(409);
    const rooms = await get(`/schools/${t.schoolId}/hostel/rooms`);
    expect(rooms.body[0].occupants).toHaveLength(1);
    expect(rooms.body[0].occupants[0].name).toBe('Amina Yusuf');
  });

  it('a move closes the old bed', async () => {
    const second = await post(`/schools/${t.schoolId}/hostel/rooms`, { name: 'Unity House 2', capacity: 2 });
    expect((await post(`/schools/${t.schoolId}/hostel/allocations`, { studentId: students[0], roomId: second.body.id, fromDate: day(1) })).status).toBe(201);
    const rooms = await get(`/schools/${t.schoolId}/hostel/rooms`);
    const [one, two] = rooms.body;
    expect(one.occupants).toHaveLength(0);
    expect(two.occupants).toHaveLength(1);
  });

  it('keeps the visitor book and maintenance list', async () => {
    expect((await post(`/schools/${t.schoolId}/hostel/visitors`, { studentId: students[0], visitorName: 'Hajiya Yusuf', relationship: 'Mother' })).status).toBe(201);
    expect((await get(`/schools/${t.schoolId}/hostel/visitors`)).body[0]).toMatchObject({ visitorName: 'Hajiya Yusuf', studentName: 'Amina Yusuf' });
    const issue = await post(`/schools/${t.schoolId}/hostel/maintenance`, { roomId, note: 'Window latch broken' });
    expect(issue.status).toBe(201);
    expect((await post(`/schools/${t.schoolId}/hostel/maintenance/${issue.body.id}/resolve`, {})).status).toBe(204);
    expect((await get(`/schools/${t.schoolId}/hostel/maintenance`)).body[0].status).toBe('done');
  });
});

describe('assignments', () => {
  let assignmentId = '';

  it('a teacher sets work for their own class only', async () => {
    const own = await post(`/schools/${t.schoolId}/assignments`, { classId, subjectId, title: 'Fractions worksheet', dueOn: day(7), maxScore: 20 }, teacherToken);
    expect(own.status).toBe(201);
    assignmentId = own.body.id;
    const otherClass = await post(`/schools/${t.schoolId}/assignments`, { classId: otherClassId, subjectId, title: 'Not my class', dueOn: day(7), maxScore: 10 }, teacherToken);
    expect(otherClass.status).toBe(404); // out of the teacher's scope, invisible
  });

  it('grades the roster within the maximum', async () => {
    const grid = await get(`/assignments/${assignmentId}/scores`, teacherToken);
    expect(grid.body).toHaveLength(2);
    const over = await put(`/assignments/${assignmentId}/scores`, { scores: [{ studentId: students[0], submitted: true, score: 25 }] }, teacherToken);
    expect(over.status).toBe(400); // out of 20
    const saved = await put(`/assignments/${assignmentId}/scores`, {
      scores: [
        { studentId: students[0], submitted: true, score: 18 },
        { studentId: students[1], submitted: false, score: null },
      ],
    }, teacherToken);
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ saved: 2 });
    const list = await get(`/schools/${t.schoolId}/assignments`, teacherToken);
    expect(list.body[0]).toMatchObject({ title: 'Fractions worksheet', submitted: 1, graded: 1, enrolled: 2 });
  });
});

describe('seals', () => {
  it('another tenant sees none of it', async () => {
    for (const key of ['library', 'transport', 'hostel', 'assignments']) {
      await call(app, 'put', `/schools/${other.schoolId}/modules/${key}`, other.slug, other.token).send({ active: true });
    }
    expect((await get(`/schools/${t.schoolId}/library/books`, other.token, other.slug)).status).toBe(404);
    expect((await get(`/schools/${t.schoolId}/assignments`, other.token, other.slug)).status).toBe(404);
    expect((await get(`/assignments/00000000-0000-0000-0000-000000000000/scores`, other.token, other.slug)).status).toBe(404);
  });
});
