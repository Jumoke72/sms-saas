import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OutboxRelay } from '../src/modules/notifications/notifications.module.js';
import { PASSWORD, call, createApp, login, signup, unique, type TestTenant } from './helpers.js';

/** D3: timetable, documents, in-browser scanning, examinations end to end, notifications from the outbox. */

let app: INestApplication;
let relay: OutboxRelay;
let a: TestTenant;
let b: TestTenant;
const ids = {
  class1: '', class2: '', math: '', english: '', term: '', period1: '', period2: '',
  teacher1: '', t1Token: '', teacher2: '', t2Token: '', principalToken: '', guardianToken: '',
  s1: '', s2: '', s3: '', s1No: '', exam: '',
};

const post = (path: string, t: TestTenant, body: unknown, token = t.token) => call(app, 'post', path, t.slug, token).send(body as object);
const put = (path: string, t: TestTenant, body: unknown, token = t.token) => call(app, 'put', path, t.slug, token).send(body as object);
const get = (path: string, t: TestTenant, token = t.token) => call(app, 'get', path, t.slug, token);

beforeAll(async () => {
  app = await createApp();
  relay = app.get(OutboxRelay);
  a = await signup(app);
  b = await signup(app);

  // Session, current term, classes, subjects.
  const today = Date.now();
  const day = (offset: number) => new Date(today + offset * 86_400_000).toISOString().slice(0, 10);
  const session = await post(`/schools/${a.schoolId}/sessions`, a, { name: '2026/2027', startsOn: day(-90), endsOn: day(200) });
  const term = await post(`/schools/${a.schoolId}/sessions/${session.body.id}/terms`, a, { name: 'First term', startsOn: day(-90), endsOn: day(10), makeCurrent: true });
  ids.term = term.body.id;
  ids.class1 = (await post(`/schools/${a.schoolId}/classes`, a, { name: 'JSS 1A', level: 7 })).body.id;
  ids.class2 = (await post(`/schools/${a.schoolId}/classes`, a, { name: 'JSS 2A', level: 8 })).body.id;
  ids.math = (await post(`/schools/${a.schoolId}/subjects`, a, { name: 'Mathematics', code: 'MTH' })).body.id;
  ids.english = (await post(`/schools/${a.schoolId}/subjects`, a, { name: 'English', code: 'ENG' })).body.id;

  // Staff: two teachers and the principal.
  const staff = async (fullName: string, role: string) => {
    const email = `${unique('u')}@example.com`;
    const res = await post(`/schools/${a.schoolId}/staff`, a, { fullName, email, role, password: PASSWORD });
    const session = await login(app, a.slug, email);
    return { id: res.body.userId as string, token: session.body.accessToken as string };
  };
  const t1 = await staff('Chinedu Eze', 'teacher');
  const t2 = await staff('Halima Bello', 'teacher');
  const principal = await staff('Kunle Afolabi', 'principal');
  Object.assign(ids, { teacher1: t1.id, t1Token: t1.token, teacher2: t2.id, t2Token: t2.token, principalToken: principal.token });
  await post(`/schools/${a.schoolId}/classes/${ids.class1}/teachers`, a, { teacherId: t1.id }); // class teacher
  await post(`/schools/${a.schoolId}/classes/${ids.class1}/teachers`, a, { teacherId: t2.id, subjectId: ids.math }); // subject teacher

  // Students: three in class 1 (one guardian for the first two), two in class 2.
  const admit = async (firstName: string, lastName: string, classId: string, guardian?: object) => {
    const res = await post(`/schools/${a.schoolId}/students`, a, { firstName, lastName, dateOfBirth: '2014-05-03', gender: 'female', classId, guardian, consentGiven: !!guardian });
    return res.body as { id: string; admissionNo: string };
  };
  const guardian = { fullName: 'Ngozi Okonkwo', phone: '08035550142', relationship: 'Mother' };
  const s1 = await admit('Adaeze', 'Okonkwo', ids.class1, guardian);
  const s2 = await admit('Chuka', 'Okonkwo', ids.class1, guardian);
  const s3 = await admit('Tunde', 'Bakare', ids.class1);
  Object.assign(ids, { s1: s1.id, s2: s2.id, s3: s3.id, s1No: s1.admissionNo });
  await admit('Zainab', 'Musa', ids.class2);
  await admit('Kemi', 'Adebayo', ids.class2);

  const sent = await post('/auth/otp/request', a, { phone: '08035550142' }, '');
  const otp = await post('/auth/otp/verify', a, { phone: '08035550142', code: sent.body.devCode }, '');
  ids.guardianToken = otp.body.accessToken;
});

afterAll(async () => {
  await app.close();
});

describe('timetable', () => {
  it('creates periods and places lessons', async () => {
    ids.period1 = (await post(`/schools/${a.schoolId}/periods`, a, { name: 'Period 1', startsAt: '08:00', endsAt: '08:40' })).body.id;
    ids.period2 = (await post(`/schools/${a.schoolId}/periods`, a, { name: 'Period 2', startsAt: '08:40', endsAt: '09:20' })).body.id;
    const set = await post(`/classes/${ids.class1}/timetable`, a, { day: 1, periodId: ids.period1, subjectId: ids.math, teacherId: ids.teacher2, room: 'Room 4' });
    expect(set.status).toBe(201);
    const view = await get(`/classes/${ids.class1}/timetable`, a, ids.t1Token);
    expect(view.status).toBe(200);
    expect(view.body.periods).toHaveLength(2);
    expect(view.body.entries[0]).toMatchObject({ day: 1, subjectName: 'Mathematics', teacherName: 'Halima Bello', room: 'Room 4' });
  });

  it('refuses a teacher or room that is already taken, and replaces a slot cleanly', async () => {
    const teacherClash = await post(`/classes/${ids.class2}/timetable`, a, { day: 1, periodId: ids.period1, subjectId: ids.english, teacherId: ids.teacher2 });
    expect(teacherClash.status).toBe(409);
    expect(teacherClash.body.message).toContain('teacher');
    await post(`/classes/${ids.class1}/timetable`, a, { day: 1, periodId: ids.period2, subjectId: ids.english, teacherId: ids.teacher1, room: 'Lab' });
    const roomClash = await post(`/classes/${ids.class2}/timetable`, a, { day: 1, periodId: ids.period2, subjectId: ids.english, teacherId: null, room: 'lab' });
    expect(roomClash.status).toBe(409);
    expect(roomClash.body.message).toContain('room');
    const replace = await post(`/classes/${ids.class1}/timetable`, a, { day: 1, periodId: ids.period1, subjectId: ids.english, teacherId: null });
    expect(replace.status).toBe(201);
    const view = await get(`/classes/${ids.class1}/timetable`, a);
    expect(view.body.entries).toHaveLength(2);
  });

  it('is closed to teachers for writing and to other tenants entirely', async () => {
    expect((await post(`/classes/${ids.class1}/timetable`, a, { day: 2, periodId: ids.period1, subjectId: ids.math, teacherId: null }, ids.t1Token)).status).toBe(403);
    expect((await get(`/classes/${ids.class1}/timetable`, b)).status).toBe(404);
    expect((await post(`/schools/${a.schoolId}/periods`, b, { name: 'X', startsAt: '08:00', endsAt: '09:00' })).status).toBe(404);
  });
});

describe('student documents', () => {
  const body = Buffer.from('A small birth certificate scan').toString('base64');
  let docId = '';

  it('uploads, lists and downloads with an audited read', async () => {
    const up = await post(`/students/${ids.s1}/documents`, a, { kind: 'birth_certificate', fileName: 'birth cert.pdf', contentType: 'application/pdf', data: body });
    expect(up.status).toBe(201);
    docId = up.body.id;
    const list = await get(`/students/${ids.s1}/documents`, a);
    expect(list.body).toEqual([expect.objectContaining({ kind: 'birth_certificate', fileName: 'birth cert.pdf', size: 30 })]);
    const file = await get(`/students/${ids.s1}/documents/${docId}`, a).buffer(true);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toContain('application/pdf');
    expect(Buffer.from(file.body).toString()).toBe('A small birth certificate scan');
    const audit = await get('/audit?limit=10', a);
    expect(audit.body.map((e: { action: string }) => e.action)).toContain('document.read');
  });

  it('lets the class teacher see documents but not change them', async () => {
    expect((await get(`/students/${ids.s1}/documents`, a, ids.t1Token)).status).toBe(200);
    expect((await post(`/students/${ids.s1}/documents`, a, { fileName: 'x.pdf', contentType: 'application/pdf', data: body }, ids.t1Token)).status).toBe(403);
    expect((await call(app, 'delete', `/students/${ids.s1}/documents/${docId}`, a.slug, ids.t1Token)).status).toBe(403);
  });

  it('is invisible to guardians, other tenants and for unknown students', async () => {
    expect((await get(`/students/${ids.s1}/documents`, a, ids.guardianToken)).status).toBe(403);
    expect((await get(`/students/${ids.s1}/documents`, b)).status).toBe(404);
    expect((await get(`/students/${ids.s1}/documents/${docId}`, b)).status).toBe(404);
  });

  it('refuses an empty or oversized file', async () => {
    expect((await post(`/students/${ids.s1}/documents`, a, { fileName: 'x.pdf', contentType: 'application/pdf', data: '????' })).status).toBe(400);
  });

  it('deletes a document', async () => {
    expect((await call(app, 'delete', `/students/${ids.s1}/documents/${docId}`, a.slug, a.token)).status).toBe(204);
    expect((await get(`/students/${ids.s1}/documents/${docId}`, a)).status).toBe(404);
  });
});

describe('in-browser scanning', () => {
  it('marks a student by admission number once, and reports a repeat as already marked', async () => {
    const first = await post(`/schools/${a.schoolId}/scan`, a, { code: ids.s1No }, ids.t1Token);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ student: 'Adaeze Okonkwo', className: 'JSS 1A', already: false });
    expect(['present', 'late']).toContain(first.body.status);
    const again = await post(`/schools/${a.schoolId}/scan`, a, { code: ids.s1No });
    expect(again.body.already).toBe(true);
  });

  it('refuses unknown codes and students outside the teacher’s classes', async () => {
    expect((await post(`/schools/${a.schoolId}/scan`, a, { code: 'NO-SUCH' })).status).toBe(404);
    const zainab = await get(`/schools/${a.schoolId}/students?classId=${ids.class2}`, a);
    expect((await post(`/schools/${a.schoolId}/scan`, a, { code: zainab.body.items[0].admissionNo }, ids.t1Token)).status).toBe(404);
  });
});

describe('examinations', () => {
  it('creates an exam against a term of this school', async () => {
    const bad = await post(`/schools/${a.schoolId}/exams`, a, { name: 'X', termId: a.schoolId, caWeight: 40, examWeight: 60 });
    expect(bad.status).toBe(404);
    const weights = await post(`/schools/${a.schoolId}/exams`, a, { name: 'X', termId: ids.term, caWeight: 50, examWeight: 60 });
    expect(weights.status).toBe(400);
    const res = await post(`/schools/${a.schoolId}/exams`, a, { name: 'First term examination', termId: ids.term, caWeight: 40, examWeight: 60 });
    expect(res.status).toBe(201);
    ids.exam = res.body.id;
    const list = await get(`/schools/${a.schoolId}/exams`, a);
    expect(list.body[0]).toMatchObject({ name: 'First term examination', status: 'open', termName: 'First term', version: 0 });
  });

  it('lets the subject teacher enter only their subject, within the weights', async () => {
    const wrongSubject = await put(`/exams/${ids.exam}/scores`, a, { classId: ids.class1, subjectId: ids.english, scores: [{ studentId: ids.s1, ca: 10, exam: 10 }] }, ids.t2Token);
    expect(wrongSubject.status).toBe(403);
    const outOfRange = await put(`/exams/${ids.exam}/scores`, a, { classId: ids.class1, subjectId: ids.math, scores: [{ studentId: ids.s1, ca: 45, exam: 10 }] }, ids.t2Token);
    expect(outOfRange.status).toBe(400);
    const math = await put(`/exams/${ids.exam}/scores`, a, {
      classId: ids.class1,
      subjectId: ids.math,
      scores: [
        { studentId: ids.s1, ca: 33, exam: 47 },
        { studentId: ids.s2, ca: 24, exam: 31 },
        { studentId: ids.s3, ca: 30, exam: null },
      ],
    }, ids.t2Token);
    expect(math.status).toBe(200);
    // The class teacher may enter any subject of their class.
    const english = await put(`/exams/${ids.exam}/scores`, a, {
      classId: ids.class1,
      subjectId: ids.english,
      scores: [
        { studentId: ids.s1, ca: 35, exam: 40 },
        { studentId: ids.s2, ca: 20, exam: 30 },
        { studentId: ids.s3, ca: 30, exam: 45 },
      ],
    }, ids.t1Token);
    expect(english.status).toBe(200);
    const grid = await get(`/exams/${ids.exam}/scores?classId=${ids.class1}&subjectId=${ids.math}`, a, ids.t2Token);
    expect(grid.body).toHaveLength(3);
    expect(grid.body.find((r: { studentId: string }) => r.studentId === ids.s1)).toMatchObject({ ca: 33, exam: 47, total: null });
  });

  it('computes totals, grades and positions and reports what is missing', async () => {
    const res = await post(`/exams/${ids.exam}/compute`, a, {});
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('computed');
    expect(res.body.problems).toEqual([{ className: 'JSS 1A', subjectName: 'Mathematics', missing: 1 }]);
    const grid = await get(`/exams/${ids.exam}/scores?classId=${ids.class1}&subjectId=${ids.math}`, a);
    expect(grid.body.find((r: { studentId: string }) => r.studentId === ids.s1)).toMatchObject({ total: 80, grade: 'A1' });
    expect(grid.body.find((r: { studentId: string }) => r.studentId === ids.s2)).toMatchObject({ total: 55, grade: 'C5' });
  });

  it('only the principal publishes, and guardians see results only after publishing', async () => {
    expect((await get(`/my/children/${ids.s1}/results`, a, ids.guardianToken)).body).toEqual([]);
    const notPrincipal = await post(`/exams/${ids.exam}/publish`, a, {});
    expect(notPrincipal.status).toBe(403);
    const published = await post(`/exams/${ids.exam}/publish`, a, {}, ids.principalToken);
    expect(published.status).toBe(200);
    expect(published.body).toMatchObject({ status: 'published', version: 1 });

    const results = await get(`/my/children/${ids.s1}/results`, a, ids.guardianToken);
    expect(results.body).toHaveLength(1);
    expect(results.body[0]).toMatchObject({ examName: 'First term examination', average: 77.5, position: 1, classSize: 3, className: 'JSS 1A', version: 1 });
    expect(results.body[0].lines).toEqual([
      expect.objectContaining({ subjectName: 'English', total: 75, grade: 'A1' }),
      expect.objectContaining({ subjectName: 'Mathematics', total: 80, grade: 'A1' }),
    ]);
    // The guardian cannot read another family's child; staff read through the usual rules.
    expect((await get(`/my/children/${ids.s3}/results`, a, ids.guardianToken)).status).toBe(404);
    const staffView = await get(`/students/${ids.s3}/results`, a, ids.t1Token);
    expect(staffView.body[0]).toMatchObject({ average: 75, position: 2 });
    expect((await put(`/exams/${ids.exam}/scores`, a, { classId: ids.class1, subjectId: ids.math, scores: [{ studentId: ids.s3, ca: 30, exam: 50 }] }, ids.t2Token)).status).toBe(409);
  });

  it('a correction reopens, recomputes and publishes a new version', async () => {
    expect((await post(`/exams/${ids.exam}/reopen`, a, {})).status).toBe(403);
    expect((await post(`/exams/${ids.exam}/reopen`, a, {}, ids.principalToken)).status).toBe(200);
    const fix = await put(`/exams/${ids.exam}/scores`, a, { classId: ids.class1, subjectId: ids.math, scores: [{ studentId: ids.s3, ca: 30, exam: 50 }] }, ids.t2Token);
    expect(fix.status).toBe(200);
    const computed = await post(`/exams/${ids.exam}/compute`, a, {});
    expect(computed.body.problems).toEqual([]);
    const published = await post(`/exams/${ids.exam}/publish`, a, {}, ids.principalToken);
    expect(published.body.version).toBe(2);
    const results = await get(`/students/${ids.s3}/results`, a);
    expect(results.body[0]).toMatchObject({ version: 2, average: 77.5, position: 1 });
  });

  it('is sealed against other tenants', async () => {
    expect((await get(`/exams/${ids.exam}`, b)).status).toBe(404);
    expect((await put(`/exams/${ids.exam}/scores`, b, { classId: ids.class1, subjectId: ids.math, scores: [{ studentId: ids.s1, ca: 1, exam: 1 }] })).status).toBe(404);
    expect((await post(`/exams/${ids.exam}/publish`, b, {})).status).toBe(404);
    expect((await get(`/schools/${b.schoolId}/exams`, b)).body).toEqual([]);
  });
});

describe('notifications from the outbox', () => {
  it('tells guardians about new absences and published results, once each', async () => {
    // An absence saved by the class teacher queues an event; publishing queued two already.
    const save = await put(`/classes/${ids.class1}/register`, a, {
      date: new Date().toISOString().slice(0, 10),
      takenAt: new Date().toISOString(),
      clientId: unique('reg'),
      marks: [{ studentId: ids.s2, status: 'absent' }],
    }, ids.t1Token);
    expect(save.status).toBe(200);

    await relay.run();
    expect(await relay.run()).toBe(0); // nothing left to handle

    const mine = await get('/my/notifications', a, ids.guardianToken);
    expect(mine.status).toBe(200);
    const kinds = mine.body.map((n: { kind: string }) => n.kind).sort();
    // Results published twice (version 1 and 2) for both children, plus one absence.
    expect(kinds.filter((k: string) => k === 'attendance.absent')).toHaveLength(1);
    expect(kinds.filter((k: string) => k === 'exam.published')).toHaveLength(4);
    const absence = mine.body.find((n: { kind: string }) => n.kind === 'attendance.absent');
    expect(absence.body).toContain('Chuka Okonkwo');
    expect(absence.readAt).toBeNull();

    const read = await post('/my/notifications/read', a, {}, ids.guardianToken);
    expect(read.body.read).toBeGreaterThan(0);
    const after = await get('/my/notifications', a, ids.guardianToken);
    expect(after.body.every((n: { readAt: string | null }) => n.readAt !== null)).toBe(true);
    // Staff get nothing from these events, and another tenant sees nothing at all.
    expect((await get('/my/notifications', a, ids.t1Token)).body).toEqual([]);
    expect((await get('/my/notifications', b)).body).toEqual([]);
  });
});
