import { BadRequestException, HttpException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import { normalisePhone, type LoginInput, type MeResponse, type Role, type TokenResponse } from '@sms/shared';
import { currentTenant, currentUser } from '../../common/context.js';
import {
  hashOtp,
  hashPassword,
  newTotpSecret,
  randomOtp,
  randomToken,
  safeEqual,
  sha256,
  totpUri,
  verifyPassword,
  verifyTotp,
} from '../../common/security.js';
import { config } from '../../config.js';
import { Db, type Trx } from '../../db/database.js';
import { recordAudit } from '../audit/audit.js';
import { Notifier } from './notifier.js';

const BAD_LOGIN = 'Those sign-in details are not right';
const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 5;

/** A fixed hash to verify against when no account matches, so response time does not reveal which emails exist. */
const DUMMY_HASH = hashPassword('no-such-account-placeholder');

@Injectable()
export class AuthService {
  /** In-memory failure counter per tenant and identifier. Moves to shared storage when the API runs on two servers (D7). */
  private readonly failures = new Map<string, { count: number; first: number }>();

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(Notifier) private readonly notifier: Notifier,
  ) {}

  /* ---------- Staff: password, plus authenticator code when enabled ---------- */

  async login(input: LoginInput, userAgent: string | null): Promise<TokenResponse> {
    const tenant = currentTenant();
    const phone = normalisePhone(input.identifier);
    const email = input.identifier.trim().toLowerCase();
    const key = `${tenant.id}:${phone ?? email}`;
    this.checkThrottle(key);

    const result = await this.db.tx(async (trx) => {
      let q = trx.selectFrom('app.user_account').select(['id', 'password_hash', 'totp_enabled', 'totp_secret']).where('status', '=', 'active');
      q = phone ? q.where('phone', '=', phone) : q.where((eb) => eb(eb.fn('lower', ['email']), '=', email));
      const account = await q.executeTakeFirst();

      const ok = await verifyPassword(account?.password_hash ?? (await DUMMY_HASH), input.password);
      if (!account || !account.password_hash || !ok) return { error: 'bad' as const };

      if (account.totp_enabled) {
        if (!input.totp) return { error: 'totp_required' as const };
        if (!account.totp_secret || !verifyTotp(account.totp_secret, input.totp)) return { error: 'bad' as const };
      }
      const tokens = await this.startSession(trx, tenant.id, account.id, userAgent);
      await recordAudit(trx, tenant.id, { action: 'auth.login', entity: 'user', entityId: account.id, actorId: account.id, detail: { method: 'password' } });
      return { tokens };
    });

    if (result.error === 'totp_required') {
      throw new UnauthorizedException({ message: 'Enter the code from your authenticator app', code: 'totp_required' });
    }
    if (result.error) {
      this.noteFailure(key);
      throw new UnauthorizedException(BAD_LOGIN);
    }
    this.failures.delete(key);
    return result.tokens;
  }

  /* ---------- Guardians and students: one-time code to a phone the school has on record ---------- */

  async requestOtp(phone: string): Promise<{ sent: true; devCode?: string }> {
    const tenant = currentTenant();
    this.checkThrottle(`${tenant.id}:otp:${phone}`);
    this.noteFailure(`${tenant.id}:otp:${phone}`); // counts requests too, so codes cannot be spammed

    const code = await this.db.tx(async (trx) => {
      const account = await trx.selectFrom('app.user_account').select('id').where('phone', '=', phone).where('status', '=', 'active').executeTakeFirst();
      if (!account) return null;
      const challenge = await trx
        .insertInto('app.otp_challenge')
        .values({ tenant_id: tenant.id, phone, code_hash: 'pending', expires_at: new Date(Date.now() + config.otpTtlMinutes * 60_000) })
        .returning('id')
        .executeTakeFirstOrThrow();
      const otp = randomOtp();
      await trx.updateTable('app.otp_challenge').set({ code_hash: hashOtp(challenge.id, otp) }).where('id', '=', challenge.id).execute();
      return otp;
    });

    // The answer is the same whether or not the number is known.
    if (code) await this.notifier.sendOtp(phone, code, tenant.name);
    return code && !config.isProd ? { sent: true, devCode: code } : { sent: true };
  }

  async verifyOtp(phone: string, code: string, userAgent: string | null): Promise<TokenResponse> {
    const tenant = currentTenant();
    const tokens = await this.db.tx(async (trx) => {
      const challenge = await trx
        .selectFrom('app.otp_challenge')
        .select(['id', 'code_hash', 'attempts'])
        .where('phone', '=', phone)
        .where('consumed_at', 'is', null)
        .where('expires_at', '>', new Date())
        .orderBy('created_at', 'desc')
        .limit(1)
        .forUpdate()
        .executeTakeFirst();
      if (!challenge || challenge.attempts >= config.otpMaxAttempts) return null;

      if (!safeEqual(challenge.code_hash, hashOtp(challenge.id, code))) {
        await trx.updateTable('app.otp_challenge').set((eb) => ({ attempts: eb('attempts', '+', 1) })).where('id', '=', challenge.id).execute();
        return 'wrong' as const;
      }
      await trx.updateTable('app.otp_challenge').set({ consumed_at: new Date() }).where('id', '=', challenge.id).execute();
      const account = await trx.selectFrom('app.user_account').select('id').where('phone', '=', phone).where('status', '=', 'active').executeTakeFirst();
      if (!account) return null;
      const issued = await this.startSession(trx, tenant.id, account.id, userAgent);
      await recordAudit(trx, tenant.id, { action: 'auth.login', entity: 'user', entityId: account.id, actorId: account.id, detail: { method: 'otp' } });
      return issued;
    });
    if (!tokens || tokens === 'wrong') throw new UnauthorizedException('That code is not right or has expired');
    return tokens;
  }

  /* ---------- Sessions ---------- */

  async refresh(refreshToken: string): Promise<TokenResponse> {
    const tenant = currentTenant();
    const [sessionId, secret] = refreshToken.split('.');
    if (!sessionId || !secret || !/^[0-9a-f-]{36}$/.test(sessionId)) throw new UnauthorizedException('Sign in to continue');

    const tokens = await this.db.tx(async (trx) => {
      const session = await trx
        .selectFrom('app.session')
        .select(['id', 'user_id', 'refresh_hash'])
        .where('id', '=', sessionId)
        .where('revoked_at', 'is', null)
        .where('expires_at', '>', new Date())
        .forUpdate()
        .executeTakeFirst();
      if (!session) return null;
      if (!safeEqual(session.refresh_hash, sha256(secret))) {
        // A wrong secret for a live session id suggests a stolen, already-rotated token: end the session.
        await trx.updateTable('app.session').set({ revoked_at: new Date() }).where('id', '=', session.id).execute();
        return null;
      }
      const next = randomToken();
      await trx.updateTable('app.session').set({ refresh_hash: sha256(next) }).where('id', '=', session.id).execute();
      return this.tokensFor(tenant.id, session.user_id, session.id, next);
    });
    if (!tokens) throw new UnauthorizedException('Sign in to continue');
    return tokens;
  }

  async logout(): Promise<void> {
    const user = currentUser();
    await this.db.tx((trx) => trx.updateTable('app.session').set({ revoked_at: new Date() }).where('id', '=', user.sessionId).execute());
  }

  async me(): Promise<MeResponse> {
    const tenant = currentTenant();
    const user = currentUser();
    return this.db.tx(async (trx) => {
      const account = await trx
        .selectFrom('app.user_account')
        .select(['id', 'full_name', 'email', 'phone', 'totp_enabled'])
        .where('id', '=', user.id)
        .executeTakeFirstOrThrow();
      let schools = trx.selectFrom('app.school').select(['id', 'name', 'code']).where('status', '=', 'active').orderBy('name');
      if (!user.roles.some((r) => r.schoolId === null)) {
        const ids = user.roles.map((r) => r.schoolId).filter((v): v is string => v !== null);
        schools = schools.where('id', 'in', ids.length ? ids : ['00000000-0000-0000-0000-000000000000']);
      }
      const schoolRows = await schools.execute();
      const active = schoolRows.length
        ? await trx
            .selectFrom('app.entitlement')
            .select(['school_id', 'module_key'])
            .where('active', '=', true)
            .where('school_id', 'in', schoolRows.map((s) => s.id))
            .execute()
        : [];
      return {
        user: { id: account.id, fullName: account.full_name, email: account.email, phone: account.phone, totpEnabled: account.totp_enabled },
        tenant,
        roles: user.roles,
        schools: schoolRows.map((s) => ({ ...s, modules: active.filter((e) => e.school_id === s.id).map((e) => e.module_key) })),
      };
    });
  }

  /* ---------- Second step for staff ---------- */

  async totpSetup(): Promise<{ secret: string; uri: string }> {
    const tenant = currentTenant();
    const user = currentUser();
    const secret = newTotpSecret();
    await this.db.tx(async (trx) => {
      const account = await trx.selectFrom('app.user_account').select('totp_enabled').where('id', '=', user.id).executeTakeFirstOrThrow();
      if (account.totp_enabled) throw new BadRequestException('The second step is already switched on');
      await trx.updateTable('app.user_account').set({ totp_secret: secret }).where('id', '=', user.id).execute();
    });
    return { secret, uri: totpUri(secret, user.fullName, tenant.name) };
  }

  async totpEnable(code: string): Promise<{ enabled: true }> {
    const tenant = currentTenant();
    const user = currentUser();
    await this.db.tx(async (trx) => {
      const account = await trx.selectFrom('app.user_account').select(['totp_secret']).where('id', '=', user.id).executeTakeFirstOrThrow();
      if (!account.totp_secret || !verifyTotp(account.totp_secret, code)) throw new BadRequestException('That code is not right');
      await trx.updateTable('app.user_account').set({ totp_enabled: true }).where('id', '=', user.id).execute();
      await recordAudit(trx, tenant.id, { action: 'auth.totp_enabled', entity: 'user', entityId: user.id });
    });
    return { enabled: true };
  }

  /* ---------- Internals ---------- */

  /** Used by sign-up as well, so a new school's first administrator lands signed in. */
  async startSession(trx: Trx, tenantId: string, userId: string, userAgent: string | null): Promise<TokenResponse> {
    const secret = randomToken();
    const session = await trx
      .insertInto('app.session')
      .values({
        tenant_id: tenantId,
        user_id: userId,
        refresh_hash: sha256(secret),
        user_agent: userAgent?.slice(0, 300) ?? null,
        expires_at: new Date(Date.now() + config.refreshTtlDays * 86_400_000),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx.updateTable('app.user_account').set({ last_login_at: new Date() }).where('id', '=', userId).execute();
    return this.tokensFor(tenantId, userId, session.id, secret);
  }

  private tokensFor(tenantId: string, userId: string, sessionId: string, secret: string): TokenResponse {
    const accessToken = jwt.sign({ sub: userId, tid: tenantId, sid: sessionId }, config.jwtSecret, {
      algorithm: 'HS256',
      expiresIn: config.accessTtlSeconds,
    });
    return { accessToken, refreshToken: `${sessionId}.${secret}`, expiresIn: config.accessTtlSeconds };
  }

  private checkThrottle(key: string): void {
    const f = this.failures.get(key);
    if (!f) return;
    if (Date.now() - f.first > WINDOW_MS) {
      this.failures.delete(key);
      return;
    }
    if (f.count >= MAX_FAILURES) throw new HttpException('Too many attempts. Try again in a few minutes.', 429);
  }

  private noteFailure(key: string): void {
    const f = this.failures.get(key);
    if (!f || Date.now() - f.first > WINDOW_MS) this.failures.set(key, { count: 1, first: Date.now() });
    else f.count += 1;
  }
}

export type { Role };
