import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totpCode } from '../src/common/security.js';
import { PASSWORD, call, createApp, login, signup, unique, type TestTenant } from './helpers.js';

let app: INestApplication;
let a: TestTenant; // standalone school
let b: TestTenant; // another standalone school
let g: TestTenant; // group

beforeAll(async () => {
  app = await createApp();
  a = await signup(app);
  b = await signup(app);
  g = await signup(app, 'group');
});

afterAll(async () => {
  await app.close();
});

describe('sign-up and tenant resolution', () => {
  it('answers the health check without a tenant', async () => {
    const res = await request(app.getHttpServer()).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('signs the first administrator in and reports their school and role', async () => {
    const res = await call(app, 'get', '/me', a.slug, a.token);
    expect(res.status).toBe(200);
    expect(res.body.tenant).toMatchObject({ id: a.tenantId, slug: a.slug, kind: 'school' });
    expect(res.body.roles).toEqual([{ role: 'school_admin', schoolId: a.schoolId }]);
    expect(res.body.schools.map((s: { id: string }) => s.id)).toEqual([a.schoolId]);
    expect(res.body.user).not.toHaveProperty('password_hash');
  });

  it('makes a group administrator a district admin over every school', async () => {
    const res = await call(app, 'get', '/me', g.slug, g.token);
    expect(res.body.roles).toEqual([{ role: 'district_admin', schoolId: null }]);
  });

  it('rejects a taken address, a reserved address and a weak password', async () => {
    const base = { schoolName: 'Dup School', adminName: 'Ada Admin', adminEmail: 'x@example.com', password: PASSWORD };
    const taken = await request(app.getHttpServer()).post('/signup').send({ ...base, slug: a.slug });
    expect(taken.status).toBe(409);
    const reserved = await request(app.getHttpServer()).post('/signup').send({ ...base, slug: 'admin' });
    expect(reserved.status).toBe(400);
    const weak = await request(app.getHttpServer()).post('/signup').send({ ...base, slug: unique('weak'), password: 'short' });
    expect(weak.status).toBe(400);
    expect(weak.body.fields[0].field).toBe('password');
  });

  it('resolves the school from the host name as well as the header', async () => {
    const res = await request(app.getHttpServer()).get('/tenant').set('host', `${a.slug}.schools.test`);
    expect(res.status).toBe(200);
    expect(res.body.slug).toBe(a.slug);
  });

  it('answers not found when no school or an unknown school is addressed', async () => {
    expect((await request(app.getHttpServer()).get('/tenant')).status).toBe(404);
    expect((await call(app, 'get', '/tenant', 'no-such-school')).status).toBe(404);
  });

  it('requires sign-in for protected routes', async () => {
    expect((await call(app, 'get', '/me', a.slug)).status).toBe(401);
    expect((await call(app, 'get', '/schools', a.slug, 'not-a-token')).status).toBe(401);
  });
});

describe('tenant isolation through the API', () => {
  it("rejects school A's token on school B's address", async () => {
    for (const path of ['/me', '/schools', '/users', '/audit', `/schools/${b.schoolId}/modules`]) {
      const res = await call(app, 'get', path, b.slug, a.token);
      expect(res.status, path).toBe(401);
    }
  });

  it("answers not found for another tenant's ids", async () => {
    const read = await call(app, 'get', `/schools/${b.schoolId}/modules`, a.slug, a.token);
    expect(read.status).toBe(404);
    const write = await call(app, 'put', `/schools/${b.schoolId}/modules/library`, a.slug, a.token).send({ active: true });
    expect(write.status).toBe(404);
    const invite = await call(app, 'post', '/users', a.slug, a.token).send({
      fullName: 'Cross Tenant',
      email: 'cross@example.com',
      role: 'teacher',
      schoolId: b.schoolId,
      password: PASSWORD,
    });
    expect(invite.status).toBe(404);
  });

  it('did not change the other tenant when those calls were refused', async () => {
    const modules = await call(app, 'get', `/schools/${b.schoolId}/modules`, b.slug, b.token);
    expect(modules.body.find((m: { key: string }) => m.key === 'library').active).toBe(false);
    const users = await call(app, 'get', '/users', b.slug, b.token);
    expect(users.body.map((u: { email: string }) => u.email)).toEqual([b.adminEmail]);
  });

  it('lists only the caller’s own schools, people and audit entries', async () => {
    const schools = await call(app, 'get', '/schools', a.slug, a.token);
    expect(schools.body.map((s: { id: string }) => s.id)).toEqual([a.schoolId]);
    const users = await call(app, 'get', '/users', a.slug, a.token);
    expect(users.body.every((u: { email: string }) => u.email.endsWith(`${a.slug}.example`))).toBe(true);
    const audit = await call(app, 'get', '/audit', a.slug, a.token);
    expect(audit.status).toBe(200);
    const text = JSON.stringify(audit.body);
    expect(text).toContain(a.tenantId);
    expect(text).not.toContain(b.tenantId);
    expect(text).not.toContain(b.schoolId);
  });

  it('allows the same email address at two schools without linking the accounts', async () => {
    const email = 'shared.teacher@example.com';
    for (const t of [a, b]) {
      const res = await call(app, 'post', '/users', t.slug, t.token).send({ fullName: 'Shared Teacher', email, role: 'teacher', schoolId: t.schoolId, password: PASSWORD });
      expect(res.status).toBe(201);
    }
    const inA = await login(app, a.slug, email);
    expect(inA.status).toBe(200);
    expect((await call(app, 'get', '/me', b.slug, inA.body.accessToken)).status).toBe(401);
  });

  it('treats a malformed id like an unknown one', async () => {
    expect((await call(app, 'get', '/schools/not-a-uuid/modules', a.slug, a.token)).status).toBe(404);
  });
});

describe('signing in', () => {
  it('accepts the right password and rejects the wrong one with the same message as an unknown account', async () => {
    const good = await login(app, a.slug, a.adminEmail);
    expect(good.status).toBe(200);
    expect(good.body.accessToken).toBeTruthy();
    const wrong = await login(app, a.slug, a.adminEmail, 'wrong-password-123');
    const unknown = await login(app, a.slug, 'nobody@example.com', 'wrong-password-123');
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.message).toBe(unknown.body.message);
  });

  it("does not accept one school's credentials at another school", async () => {
    expect((await login(app, b.slug, a.adminEmail)).status).toBe(401);
  });

  it('locks an identifier out after repeated failures', async () => {
    const email = `lock-${unique('u')}@example.com`;
    let last = 0;
    for (let i = 0; i < 6; i++) last = (await login(app, a.slug, email, 'wrong-password-123')).status;
    expect(last).toBe(429);
  });

  it('rotates refresh tokens and ends the session if an old one is replayed', async () => {
    const first = await login(app, a.slug, a.adminEmail);
    const second = await call(app, 'post', '/auth/refresh', a.slug).send({ refreshToken: first.body.refreshToken });
    expect(second.status).toBe(200);
    expect(second.body.refreshToken).not.toBe(first.body.refreshToken);
    const replay = await call(app, 'post', '/auth/refresh', a.slug).send({ refreshToken: first.body.refreshToken });
    expect(replay.status).toBe(401);
    const afterReplay = await call(app, 'post', '/auth/refresh', a.slug).send({ refreshToken: second.body.refreshToken });
    expect(afterReplay.status).toBe(401);
  });

  it('stops accepting the access token after sign-out', async () => {
    const session = await login(app, a.slug, a.adminEmail);
    expect((await call(app, 'post', '/auth/logout', a.slug, session.body.accessToken)).status).toBe(204);
    expect((await call(app, 'get', '/me', a.slug, session.body.accessToken)).status).toBe(401);
  });

  it('signs a guardian in with a one-time code and never with a password', async () => {
    const phone = '08035550142';
    const invite = await call(app, 'post', '/users', a.slug, a.token).send({ fullName: 'Ngozi Okonkwo', phone, role: 'guardian', schoolId: a.schoolId });
    expect(invite.status).toBe(201);
    expect(invite.body.phone).toBe('+2348035550142');

    expect((await login(app, a.slug, phone, PASSWORD)).status).toBe(401);

    const sent = await call(app, 'post', '/auth/otp/request', a.slug).send({ phone });
    expect(sent.status).toBe(200);
    const code: string = sent.body.devCode;
    expect(code).toMatch(/^\d{6}$/);

    const wrongCode = code === '000000' ? '111111' : '000000';
    expect((await call(app, 'post', '/auth/otp/verify', a.slug).send({ phone, code: wrongCode })).status).toBe(401);

    const ok = await call(app, 'post', '/auth/otp/verify', a.slug).send({ phone, code });
    expect(ok.status).toBe(200);
    const me = await call(app, 'get', '/me', a.slug, ok.body.accessToken);
    expect(me.body.roles).toEqual([{ role: 'guardian', schoolId: a.schoolId }]);

    const reuse = await call(app, 'post', '/auth/otp/verify', a.slug).send({ phone, code });
    expect(reuse.status).toBe(401);
  });

  it('answers the same for an unknown phone number and sends nothing', async () => {
    const res = await call(app, 'post', '/auth/otp/request', a.slug).send({ phone: '08099990000' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ sent: true });
  });

  it('asks staff for an authenticator code once the second step is on', async () => {
    const email = `mfa-${unique('u')}@example.com`;
    await call(app, 'post', '/users', a.slug, a.token).send({ fullName: 'Mfa Staff', email, role: 'accountant', schoolId: a.schoolId, password: PASSWORD });
    const session = await login(app, a.slug, email);
    const setup = await call(app, 'post', '/auth/totp/setup', a.slug, session.body.accessToken);
    expect(setup.body.uri).toContain('otpauth://totp/');
    const bad = await call(app, 'post', '/auth/totp/enable', a.slug, session.body.accessToken).send({ code: '000000' });
    expect([400, 200]).toContain(bad.status);
    const enable = await call(app, 'post', '/auth/totp/enable', a.slug, session.body.accessToken).send({ code: totpCode(setup.body.secret) });
    expect(enable.status).toBe(200);

    const without = await login(app, a.slug, email);
    expect(without.status).toBe(401);
    expect(without.body.code).toBe('totp_required');
    const withCode = await login(app, a.slug, email, PASSWORD, totpCode(setup.body.secret));
    expect(withCode.status).toBe(200);
  });
});

describe('roles and school scope', () => {
  it('keeps a teacher out of people management, the audit log and module switches', async () => {
    const email = `teacher-${unique('u')}@example.com`;
    await call(app, 'post', '/users', a.slug, a.token).send({ fullName: 'Tunde Teacher', email, role: 'teacher', schoolId: a.schoolId, password: PASSWORD });
    const { body } = await login(app, a.slug, email);
    expect((await call(app, 'get', '/users', a.slug, body.accessToken)).status).toBe(403);
    expect((await call(app, 'get', '/audit', a.slug, body.accessToken)).status).toBe(403);
    const invite = await call(app, 'post', '/users', a.slug, body.accessToken).send({ fullName: 'X Y', email: 'xy@example.com', role: 'teacher', schoolId: a.schoolId, password: PASSWORD });
    expect(invite.status).toBe(403);
    expect((await call(app, 'put', `/schools/${a.schoolId}/modules/library`, a.slug, body.accessToken).send({ active: true })).status).toBe(403);
    expect((await call(app, 'get', `/schools/${a.schoolId}/modules`, a.slug, body.accessToken)).status).toBe(200);
  });

  it('lets a group add schools and keeps a school administrator inside their own school', async () => {
    const second = await call(app, 'post', '/schools', g.slug, g.token).send({ name: 'Second Campus', code: 'SC2' });
    expect(second.status).toBe(201);
    const email = `campus-${unique('u')}@example.com`;
    const invite = await call(app, 'post', '/users', g.slug, g.token).send({ fullName: 'Campus Admin', email, role: 'school_admin', schoolId: second.body.id, password: PASSWORD });
    expect(invite.status).toBe(201);
    const { body } = await login(app, g.slug, email);

    const schools = await call(app, 'get', '/schools', g.slug, body.accessToken);
    expect(schools.body.map((s: { id: string }) => s.id)).toEqual([second.body.id]);
    expect((await call(app, 'get', `/schools/${g.schoolId}/modules`, g.slug, body.accessToken)).status).toBe(404);
    expect((await call(app, 'post', '/schools', g.slug, body.accessToken).send({ name: 'Third Campus' })).status).toBe(403);
    const users = await call(app, 'get', '/users', g.slug, body.accessToken);
    expect(users.body.map((u: { email: string }) => u.email)).toEqual([email]);
    const tenantWide = await call(app, 'post', '/users', g.slug, body.accessToken).send({ fullName: 'Another Boss', email: 'boss@example.com', role: 'district_admin', password: PASSWORD });
    expect(tenantWide.status).toBe(403);
  });

  it('does not let a standalone school add a second school', async () => {
    const res = await call(app, 'post', '/schools', a.slug, a.token).send({ name: 'Annex' });
    expect([403, 409]).toContain(res.status);
  });

  it('refuses a duplicate email within one school', async () => {
    const res = await call(app, 'post', '/users', a.slug, a.token).send({ fullName: 'Dup Admin', email: a.adminEmail.toUpperCase(), role: 'principal', schoolId: a.schoolId, password: PASSWORD });
    expect(res.status).toBe(409);
  });
});

describe('module entitlements', () => {
  it('starts a school with every core module and no add-ons', async () => {
    const res = await call(app, 'get', `/schools/${a.schoolId}/modules`, a.slug, a.token);
    const core = res.body.filter((m: { tier: string }) => m.tier === 'core');
    const addons = res.body.filter((m: { tier: string }) => m.tier === 'addon');
    expect(core.length).toBe(10);
    expect(core.every((m: { active: boolean }) => m.active)).toBe(true);
    expect(addons.map((m: { key: string }) => m.key)).toEqual(['assignments', 'library', 'transport', 'hostel']);
    expect(addons.some((m: { active: boolean }) => m.active)).toBe(false);
  });

  it('switches an add-on on and off for one school and records it', async () => {
    const on = await call(app, 'put', `/schools/${a.schoolId}/modules/library`, a.slug, a.token).send({ active: true });
    expect(on.status).toBe(200);
    let list = await call(app, 'get', `/schools/${a.schoolId}/modules`, a.slug, a.token);
    expect(list.body.find((m: { key: string }) => m.key === 'library').active).toBe(true);
    await call(app, 'put', `/schools/${a.schoolId}/modules/library`, a.slug, a.token).send({ active: false });
    list = await call(app, 'get', `/schools/${a.schoolId}/modules`, a.slug, a.token);
    expect(list.body.find((m: { key: string }) => m.key === 'library').active).toBe(false);
    const audit = await call(app, 'get', '/audit', a.slug, a.token);
    const actions = audit.body.map((e: { action: string }) => e.action);
    expect(actions).toContain('module.enable');
    expect(actions).toContain('module.disable');
    expect(actions).toContain('tenant.signup');
  });

  it('will not switch a core module or an unknown module', async () => {
    expect((await call(app, 'put', `/schools/${a.schoolId}/modules/students`, a.slug, a.token).send({ active: false })).status).toBe(409);
    expect((await call(app, 'put', `/schools/${a.schoolId}/modules/nope`, a.slug, a.token).send({ active: true })).status).toBe(404);
  });
});
