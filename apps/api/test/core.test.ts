import type { INestApplication } from '@nestjs/common';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, call, createApp, login, signup, unique, type TestTenant } from './helpers.js';
import { testEnv } from './env.js';

/** D2: organisation set-up, students, guardians, import, staff, attendance and card readers. */

let app: INestApplication;
let a: TestTenant;
let b: TestTenant;
let today = '';
const ids = { class1: '', class2: '', house: '', teacher1: '', teacher2: '', t1Token: '', t2Token: '' };
const students: { id: string; admissionNo: string }[] = [];
let seq = 0;
const clientId = () => `client-${Date.now()}-${seq++}`;

const post = (path: string, t: TestTenant, body: unknown, token = t.token) => call(app, 'post', path, t.slug, token).send(body as object);
const get = (path: string, t: TestTenant, token = t.token) => call(app, 'get', path, t.slug, token);
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

async function addTeacher(t: TestTenant, name: string): Promise<{ id: string; token: string }> {
  const email = `${unique('teacher')}@example.com`;
  const res = await post(`/schools/${t.schoolId}/staff`, t, { fullName: name, email, role: 'teacher', password: PASSWORD, jobTitle: 'Class teacher' });
  expect(res.status).toBe(201);
  const session = await login(app, t.slug, email);
  return { id: res.body.userId, token: session.body.accessToken };
}

const child = (firstName: string, lastName: string, classId: string, extra: object = {}) => ({
  firstName, lastName, dateOfBirth: '2014-05-03', gender: 'female', classId, ...extra,
});

beforeAll(async () => {
  app = await createApp();
  a = await signup(app);
  b = await signup(app);
  today = (await get(`/schools/${a.schoolId}/overview`, a)).body.today.date;
});

afterAll(async () => {
  await app.close();
});

describe('organisation set-up', () => {
  it('will not admit a student before a session exists', async () => {
    const res = await post(`/schools/${a.schoolId}/students`, a, child('Too', 'Early', '00000000-0000-4000-8000-000000000000'));
    expect(res.status).toBe(409);
  });

  it('creates the session, terms, classes, houses and subjects', async () => {
    const session = await post(`/schools/${a.schoolId}/sessions`, a, { name: '2026/2027', startsOn: shift(today, -90), endsOn: shift(today, 200) });
    expect(session.status).toBe(201);
    expect((await post(`/schools/${a.schoolId}/sessions/${session.body.id}/terms`, a, { name: 'First term', startsOn: shift(today, -90), endsOn: shift(today, 10), makeCurrent: true })).status).toBe(201);
    ids.class1 = (await post(`/schools/${a.schoolId}/classes`, a, { name: 'JSS 1A', level: 7 })).body.id;
    ids.class2 = (await post(`/schools/${a.schoolId}/classes`, a, { name: 'JSS 2A', level: 8 })).body.id;
    ids.house = (await post(`/schools/${a.schoolId}/houses`, a, { name: 'Blue' })).body.id;
    expect((await post(`/schools/${a.schoolId}/subjects`, a, { name: 'Mathematics', code: 'MTH' })).status).toBe(201);
    expect((await post(`/schools/${a.schoolId}/classes`, a, { name: 'JSS 1A' })).status).toBe(409);
    expect((await post(`/schools/${a.schoolId}/sessions`, a, { name: 'Backwards', startsOn: '2027-01-10', endsOn: '2027-01-01' })).status).toBe(400);

    const setup = await get(`/schools/${a.schoolId}/setup`, a);
    expect(setup.body.sessions[0]).toMatchObject({ name: '2026/2027', isCurrent: true });
    expect(setup.body.sessions[0].terms[0]).toMatchObject({ name: 'First term', isCurrent: true });
    expect(setup.body.classes.map((c: { name: string }) => c.name)).toEqual(['JSS 1A', 'JSS 2A']);
  });

  it('adds staff with a record and assigns class teachers', async () => {
    const t1 = await addTeacher(a, 'Chinedu Eze');
    const t2 = await addTeacher(a, 'Halima Bello');
    Object.assign(ids, { teacher1: t1.id, t1Token: t1.token, teacher2: t2.id, t2Token: t2.token });
    expect((await post(`/schools/${a.schoolId}/classes/${ids.class1}/teachers`, a, { teacherId: t1.id })).status).toBe(201);
    expect((await post(`/schools/${a.schoolId}/classes/${ids.class2}/teachers`, a, { teacherId: t2.id })).status).toBe(201);
    expect((await post(`/schools/${a.schoolId}/classes/${ids.class1}/teachers`, a, { teacherId: t1.id })).status).toBe(409);

    const staff = await get(`/schools/${a.schoolId}/staff`, a);
    expect(staff.body.find((s: { userId: string }) => s.userId === t1.id)).toMatchObject({ role: 'teacher', jobTitle: 'Class teacher', employmentType: 'full_time' });
    const setup = await get(`/schools/${a.schoolId}/setup`, a);
    expect(setup.body.classes[0].teachers[0]).toMatchObject({ teacherName: 'Chinedu Eze', subjectId: null });
  });

  it('keeps teachers out of set-up and staff management', async () => {
    expect((await post(`/schools/${a.schoolId}/classes`, a, { name: 'Rogue' }, ids.t1Token)).status).toBe(403);
    expect((await get(`/schools/${a.schoolId}/staff`, a, ids.t1Token)).status).toBe(403);
    expect((await post(`/schools/${a.schoolId}/staff`, a, { fullName: 'X Y', email: 'x@y.example', role: 'teacher', password: PASSWORD }, ids.t1Token)).status).toBe(403);
  });
});

describe('students and guardians', () => {
  it('admits students, numbers them per school and links a guardian who can sign in', async () => {
    const guardian = { fullName: 'Ngozi Okonkwo', phone: '0803 555 0142', relationship: 'Mother', isFeePayer: true };
    const first = await post(`/schools/${a.schoolId}/students`, a, child('Adaeze', 'Okonkwo', ids.class1, { houseId: ids.house, cardUid: 'CARD-0001', guardian, consentGiven: true }));
    expect(first.status).toBe(201);
    expect(first.body.admissionNo).toMatch(/^\d{4}\/0001$/);
    const second = await post(`/schools/${a.schoolId}/students`, a, child('Chuka', 'Okonkwo', ids.class2, { gender: 'male', guardian, cardUid: 'CARD-0002' }));
    expect(second.body.admissionNo).toMatch(/^\d{4}\/0002$/);
    const third = await post(`/schools/${a.schoolId}/students`, a, child('Tunde', 'Bakare', ids.class1, { gender: 'male', admissionNo: 'GFA/2024/0131', cardUid: 'CARD-0003' }));
    students.push(first.body, second.body, third.body);

    const profile = await get(`/students/${first.body.id}`, a);
    expect(profile.body).toMatchObject({ firstName: 'Adaeze', className: 'JSS 1A', houseName: 'Blue', consentBy: 'Ngozi Okonkwo' });
    expect(profile.body.consentGivenAt).toBeTruthy();
    expect(profile.body.guardians).toEqual([expect.objectContaining({ fullName: 'Ngozi Okonkwo', phone: '+2348035550142', relationship: 'Mother', isFeePayer: true })]);
    expect(profile.body.enrolments).toHaveLength(1);

    // One guardian account for both children.
    const users = await get('/users', a);
    expect(users.body.filter((u: { phone: string }) => u.phone === '+2348035550142')).toHaveLength(1);
    const sent = await post('/auth/otp/request', a, { phone: '08035550142' }, '');
    const session = await post('/auth/otp/verify', a, { phone: '08035550142', code: sent.body.devCode }, '');
    const mine = await get('/my/children', a, session.body.accessToken);
    expect(mine.body.map((c: { name: string }) => c.name).sort()).toEqual(['Adaeze Okonkwo', 'Chuka Okonkwo']);
    // A guardian reaches their children only through that list, never the staff endpoints.
    expect((await get(`/schools/${a.schoolId}/students`, a, session.body.accessToken)).status).toBe(403);
    expect((await get(`/students/${third.body.id}`, a, session.body.accessToken)).status).toBe(403);
  });

  it('refuses a duplicate admission number or card within the school', async () => {
    expect((await post(`/schools/${a.schoolId}/students`, a, child('Dup', 'Number', ids.class1, { admissionNo: 'GFA/2024/0131' }))).status).toBe(409);
    expect((await post(`/schools/${a.schoolId}/students`, a, child('Dup', 'Card', ids.class1, { cardUid: 'CARD-0001' }))).status).toBe(409);
  });

  it('searches, filters and pages the list', async () => {
    const all = await get(`/schools/${a.schoolId}/students`, a);
    expect(all.body.total).toBe(3);
    expect(all.body.items[0]).toMatchObject({ lastName: 'Bakare', className: 'JSS 1A' });
    expect((await get(`/schools/${a.schoolId}/students?q=okonkwo`, a)).body.total).toBe(2);
    expect((await get(`/schools/${a.schoolId}/students?q=gfa/2024`, a)).body.total).toBe(1);
    expect((await get(`/schools/${a.schoolId}/students?classId=${ids.class2}`, a)).body.items.map((s: { firstName: string }) => s.firstName)).toEqual(['Chuka']);
    expect((await get(`/schools/${a.schoolId}/students?page=2`, a)).body.items).toEqual([]);
  });

  it('shows a teacher only the students in their own classes', async () => {
    const list = await get(`/schools/${a.schoolId}/students`, a, ids.t1Token);
    expect(list.body.items.map((s: { firstName: string }) => s.firstName).sort()).toEqual(['Adaeze', 'Tunde']);
    expect((await get(`/schools/${a.schoolId}/students?classId=${ids.class2}`, a, ids.t1Token)).status).toBe(404);
    expect((await get(`/students/${students[0]!.id}`, a, ids.t1Token)).status).toBe(200);
    expect((await get(`/students/${students[1]!.id}`, a, ids.t1Token)).status).toBe(404);
    expect((await post(`/schools/${a.schoolId}/students`, a, child('No', 'Rights', ids.class1), ids.t1Token)).status).toBe(403);
    expect((await call(app, 'patch', `/students/${students[0]!.id}`, a.slug, ids.t1Token).send({ firstName: 'Changed' })).status).toBe(403);
  });

  it("hides one school's students, classes and registers from another school", async () => {
    expect((await get(`/students/${students[0]!.id}`, b)).status).toBe(404);
    expect((await get(`/schools/${a.schoolId}/students`, b)).status).toBe(404);
    expect((await get(`/schools/${a.schoolId}/setup`, b)).status).toBe(404);
    expect((await get(`/classes/${ids.class1}/register`, b)).status).toBe(404);
    expect((await post(`/students/${students[0]!.id}/guardians`, b, { fullName: 'Intruder', phone: '08030000001' })).status).toBe(404);
    expect((await post(`/schools/${b.schoolId}/students`, b, child('Wrong', 'Class', ids.class1))).status).not.toBe(201);
  });

  it('keeps history when a student changes class, and removes a withdrawn student from the roll', async () => {
    const extra = await post(`/schools/${a.schoolId}/students`, a, child('Zainab', 'Musa', ids.class1));
    expect((await post(`/students/${extra.body.id}/move`, a, { classId: ids.class2 })).status).toBe(200);
    let profile = await get(`/students/${extra.body.id}`, a);
    expect(profile.body.className).toBe('JSS 2A');
    expect(profile.body.enrolments.map((e: { className: string; outcome: string | null }) => [e.className, e.outcome])).toEqual([['JSS 2A', null], ['JSS 1A', 'moved']]);

    expect((await post(`/students/${extra.body.id}/withdraw`, a, { outcome: 'transferred' })).status).toBe(200);
    profile = await get(`/students/${extra.body.id}`, a);
    expect(profile.body).toMatchObject({ status: 'withdrawn', className: null });
    expect((await get(`/schools/${a.schoolId}/students`, a)).body.total).toBe(3);
    expect((await get(`/schools/${a.schoolId}/students?status=withdrawn`, a)).body.total).toBe(1);
    expect((await post(`/students/${extra.body.id}/withdraw`, a, {})).status).toBe(409);
  });
});

describe('spreadsheet import', () => {
  const header = 'Admission No,First Name,Last Name,Date of Birth,Gender,Class,House,Guardian Name,Guardian Phone,Card UID';
  const good = [
    'IMP/001,Kemi,Adebayo,12/03/2013,F,JSS 3A,Green,"Adebayo, Mrs Folake",0805 555 0177,CARD-1001',
    'IMP/002,Musa,Garba,2013-07-21,male,JSS 3A,Green,Alhaji Garba,08055550178,',
    ',Ngozi,Uche,2014-01-09,girl,JSS 1A,,,,',
  ];

  it('reports every problem by row on a dry run and writes nothing', async () => {
    const bad = [header, 'IMP/001,Kemi,Adebayo,31/02/2013,F,JSS 3A,,,,', 'GFA/2024/0131,,Garba,2013-07-21,x,JSS 1A,,Parent,12345,', good[2]].join('\n');
    const res = await post(`/schools/${a.schoolId}/students/import`, a, { csv: bad });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ rows: 3, valid: 1, imported: 0, committed: false });
    const at = (row: number) => res.body.errors.filter((e: { row: number }) => e.row === row).map((e: { field: string }) => e.field).sort();
    expect(at(2)).toEqual(['class', 'date_of_birth']);
    expect(at(3)).toEqual(['admission_no', 'first_name', 'gender', 'guardian_phone']);
    expect(res.body.missing.classes).toEqual(['JSS 3A']);
    expect((await get(`/schools/${a.schoolId}/students`, a)).body.total).toBe(3);
  });

  it('refuses a sheet without the required columns', async () => {
    const res = await post(`/schools/${a.schoolId}/students/import`, a, { csv: 'First Name,Last Name\nA,B' });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('date_of_birth');
  });

  it('imports nothing when asked to commit a sheet that still has errors', async () => {
    const res = await post(`/schools/${a.schoolId}/students/import`, a, { csv: [header, ...good].join('\n'), dryRun: false });
    expect(res.body).toMatchObject({ committed: false, imported: 0 });
    expect((await get(`/schools/${a.schoolId}/students`, a)).body.total).toBe(3);
  });

  it('imports the whole sheet, creating missing classes and houses and linking guardians', async () => {
    const res = await post(`/schools/${a.schoolId}/students/import`, a, { csv: [header, ...good].join('\r\n'), dryRun: false, createMissing: true });
    expect(res.body).toMatchObject({ rows: 3, valid: 3, imported: 3, committed: true, errors: [] });
    const list = await get(`/schools/${a.schoolId}/students?q=adebayo`, a);
    expect(list.body.items[0]).toMatchObject({ admissionNo: 'IMP/001', className: 'JSS 3A', houseName: 'Green', guardianName: 'Adebayo, Mrs Folake' });
    const profile = await get(`/students/${list.body.items[0].id}`, a);
    expect(profile.body).toMatchObject({ dateOfBirth: '2013-03-12', gender: 'female', cardUid: 'CARD-1001' });
    expect((await get(`/schools/${a.schoolId}/students`, a)).body.total).toBe(6);
    const again = await post(`/schools/${a.schoolId}/students/import`, a, { csv: [header, ...good].join('\n'), dryRun: false, createMissing: true });
    expect(again.body.committed).toBe(false);
    expect(again.body.errors.map((e: { field: string }) => e.field)).toContain('admission_no');
  });

  it('is closed to teachers', async () => {
    expect((await post(`/schools/${a.schoolId}/students/import`, a, { csv: [header, ...good].join('\n') }, ids.t1Token)).status).toBe(403);
  });
});

describe('attendance', () => {
  const marks = (status: Record<string, string>) => Object.entries(status).map(([studentId, s]) => ({ studentId, status: s }));
  const save = (classId: string, body: object, token: string) => call(app, 'put', `/classes/${classId}/register`, a.slug, token).send(body);
  const statusOf = (view: { students: { id: string; status: string | null; method: string | null }[] }, id: string) => {
    const s = view.students.find((x) => x.id === id)!;
    return [s.status, s.method];
  };

  it('lets the class teacher save the register and shows it in the summary and to the guardian', async () => {
    const [adaeze, , tunde] = students;
    const roster = await get(`/classes/${ids.class1}/register`, a, ids.t1Token);
    expect(roster.body.students.map((s: { name: string }) => s.name)).toEqual(['Bakare Tunde', 'Okonkwo Adaeze', 'Uche Ngozi']);
    const ngozi = roster.body.students[2].id;

    const res = await save(ids.class1, { date: today, takenAt: new Date(Date.now() - 60_000).toISOString(), clientId: clientId(), marks: marks({ [adaeze!.id]: 'present', [tunde!.id]: 'absent', [ngozi]: 'late' }) }, ids.t1Token);
    expect(res.status).toBe(200);
    expect(res.body.takenAt).toBeTruthy();
    expect(statusOf(res.body, tunde!.id)).toEqual(['absent', 'manual']);

    const summary = await get(`/schools/${a.schoolId}/attendance`, a);
    expect(summary.body.classes.find((c: { classId: string }) => c.classId === ids.class1)).toMatchObject({ enrolled: 3, present: 1, late: 1, absent: 1, teacherNames: ['Chinedu Eze'] });
    const overview = await get(`/schools/${a.schoolId}/overview`, a);
    expect(overview.body).toMatchObject({ enrolled: 6, hasCurrentSession: true });
    expect(overview.body.today).toMatchObject({ marked: 3, present: 1, late: 1, absent: 1, classesPending: 2 });

    const sent = await post('/auth/otp/request', a, { phone: '08035550142' }, '');
    const session = await post('/auth/otp/verify', a, { phone: '08035550142', code: sent.body.devCode }, '');
    const mine = await get('/my/children', a, session.body.accessToken);
    expect(mine.body.find((c: { name: string }) => c.name === 'Adaeze Okonkwo').today).toMatchObject({ status: 'present', method: 'manual' });
  });

  it('ignores a retried save and an older offline copy, and accepts a newer one', async () => {
    const [adaeze, , tunde] = students;
    const cid = clientId();
    const body = (status: string, takenAt: Date, client = cid) => ({ date: today, takenAt: takenAt.toISOString(), clientId: client, marks: marks({ [adaeze!.id]: status }) });

    const newer = await save(ids.class1, body('late', new Date()), ids.t1Token);
    expect(statusOf(newer.body, adaeze!.id)).toEqual(['late', 'manual']);
    const retry = await save(ids.class1, { ...body('absent', new Date()), clientId: cid }, ids.t1Token);
    expect(statusOf(retry.body, adaeze!.id)).toEqual(['late', 'manual']);
    const stale = await save(ids.class1, body('absent', new Date(Date.now() - 3_600_000), clientId()), ids.t1Token);
    expect(statusOf(stale.body, adaeze!.id)).toEqual(['late', 'manual']);
    expect(statusOf(stale.body, tunde!.id)).toEqual(['absent', 'manual']);
  });

  it('refuses a future date, a student from another class, and a teacher who does not teach the class', async () => {
    const [adaeze, chuka] = students;
    const base = { takenAt: new Date().toISOString(), clientId: clientId() };
    expect((await save(ids.class1, { ...base, date: shift(today, 2), marks: marks({ [adaeze!.id]: 'present' }) }, ids.t1Token)).status).toBe(400);
    expect((await save(ids.class1, { ...base, date: today, clientId: clientId(), marks: marks({ [chuka!.id]: 'present' }) }, ids.t1Token)).status).toBe(400);
    expect((await save(ids.class2, { ...base, date: today, clientId: clientId(), marks: marks({ [chuka!.id]: 'present' }) }, ids.t1Token)).status).toBe(404);
    expect((await get(`/classes/${ids.class2}/register`, a, ids.t1Token)).status).toBe(404);
    const summary = await get(`/schools/${a.schoolId}/attendance`, a, ids.t1Token);
    expect(summary.body.classes.map((c: { className: string }) => c.className)).toEqual(['JSS 1A']);
  });

  it('writes one alert event for each new absence', async () => {
    const owner = new pg.Client({ connectionString: testEnv.DATABASE_OWNER_URL });
    await owner.connect();
    try {
      await owner.query('begin');
      await owner.query("select set_config('app.tenant_id', $1, true)", [a.tenantId]);
      const { rows } = await owner.query("select payload->>'studentId' as sid from app.outbox where topic = 'attendance.absent'");
      await owner.query('rollback');
      expect(rows.map((r) => r.sid)).toEqual([students[2]!.id]);
    } finally {
      await owner.end();
    }
  });
});

describe('card readers', () => {
  let key = '';
  const taps = (body: object, t = a, deviceKey = key) => call(app, 'post', '/devices/taps', t.slug).set('x-device-key', deviceKey).send(body);
  const at = (hhmmUtc: string) => `${today}T${hhmmUtc}:00.000Z`; // Lagos is one hour ahead of UTC
  const chukaToday = async () => {
    const view = await get(`/classes/${ids.class2}/register`, a);
    const s = view.body.students.find((x: { id: string }) => x.id === students[1]!.id);
    return [s.status, s.method];
  };

  it('registers a reader and shows its key once', async () => {
    const res = await post(`/schools/${a.schoolId}/devices`, a, { name: 'Main gate', kind: 'rfid' });
    expect(res.status).toBe(201);
    key = res.body.key;
    const list = await get(`/schools/${a.schoolId}/devices`, a);
    expect(list.body).toEqual([expect.objectContaining({ name: 'Main gate', kind: 'rfid', status: 'active' })]);
    expect(JSON.stringify(list.body)).not.toContain(key.split('.')[1]);
    expect((await post(`/schools/${a.schoolId}/devices`, a, { name: 'Rogue' }, ids.t1Token)).status).toBe(403);
  });

  it('rejects a wrong key, and a real key presented at another school', async () => {
    const body = { taps: [{ cardUid: 'CARD-0002', at: at('06:30') }] };
    expect((await taps(body, a, 'nonsense')).status).toBe(401);
    expect((await taps(body, a, `${key.split('.')[0]}.wrong-secret`)).status).toBe(401);
    expect((await taps(body, b)).status).toBe(401);
    expect(await chukaToday()).toEqual([null, null]);
  });

  it('marks a late tap as late, then corrects it when an earlier buffered tap arrives', async () => {
    const late = await taps({ taps: [{ cardUid: 'CARD-0002', at: at('08:30') }, { cardUid: 'CARD-9999', at: at('08:31') }] });
    expect(late.body).toEqual({ received: 2, new: 2, matched: 1, unknownCards: ['CARD-9999'] });
    expect(await chukaToday()).toEqual(['late', 'rfid']);
    const earlier = await taps({ taps: [{ cardUid: 'CARD-0002', at: at('06:30') }] });
    expect(earlier.body).toMatchObject({ new: 1, matched: 1 });
    expect(await chukaToday()).toEqual(['present', 'rfid']);
  });

  it('drops replayed taps', async () => {
    const replay = await taps({ taps: [{ cardUid: 'CARD-0002', at: at('06:30') }, { cardUid: 'CARD-0002', at: at('08:30') }] });
    expect(replay.body).toMatchObject({ received: 2, new: 0, matched: 0 });
  });

  it("never overrides a teacher's mark, and a teacher's mark replaces a tap", async () => {
    // Tunde was marked absent by the teacher; a later tap must not change that.
    await taps({ taps: [{ cardUid: 'CARD-0003', at: at('06:45') }] });
    const class1 = await get(`/classes/${ids.class1}/register`, a);
    const tunde = class1.body.students.find((s: { id: string }) => s.id === students[2]!.id);
    expect([tunde.status, tunde.method]).toEqual(['absent', 'manual']);

    const res = await call(app, 'put', `/classes/${ids.class2}/register`, a.slug, ids.t2Token).send({
      date: today, takenAt: new Date().toISOString(), clientId: clientId(), marks: [{ studentId: students[1]!.id, status: 'absent' }],
    });
    expect(res.status).toBe(200);
    expect(await chukaToday()).toEqual(['absent', 'manual']);
    const summary = await get(`/schools/${a.schoolId}/attendance`, a);
    expect(summary.body.classes.find((c: { classId: string }) => c.classId === ids.class2)).toMatchObject({ absent: 1, viaDevice: 0 });
  });
});
