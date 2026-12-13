import { Body, ConflictException, Controller, Get, Headers, HttpCode, Inject, Injectable, Module, Post } from '@nestjs/common';
import { sql } from 'kysely';
import { mergeInSchema, signupSchema, type SignupInput, type TokenResponse } from '@sms/shared';
import { AccessLevel, parseBody } from '../../common/http.js';
import { hashPassword } from '../../common/security.js';
import { Db, setTenant } from '../../db/database.js';
import { recordAudit } from '../audit/audit.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthService } from '../auth/auth.service.js';
import { grantBaseBundle } from './entitlements.js';
import { MergeService } from './merge.service.js';

export interface SignupResult {
  tenant: { id: string; slug: string; name: string };
  schoolId: string;
  tokens: TokenResponse;
}

@Injectable()
export class SignupService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  /**
   * Self-serve sign-up. One transaction creates the tenant, its first school, the first administrator and the
   * base-bundle entitlements, so a failure leaves nothing behind.
   *
   * A standalone school becomes a tenant with one school and a school administrator. A group becomes a tenant
   * whose first administrator covers every school (district admin) and can add more schools.
   */
  async signup(input: SignupInput, userAgent: string | null): Promise<SignupResult> {
    const passwordHash = await hashPassword(input.password);
    try {
      return await this.db.txUnscoped(async (trx) => {
        const created = await sql<{ id: string }>`select cp.register_tenant(${input.slug}, ${input.schoolName}, ${input.kind}) as id`.execute(trx);
        const tenantId = created.rows[0]!.id;
        await setTenant(trx, tenantId);

        const school = await trx
          .insertInto('app.school')
          .values({ tenant_id: tenantId, name: input.schoolName, code: null })
          .returning('id')
          .executeTakeFirstOrThrow();

        const admin = await trx
          .insertInto('app.user_account')
          .values({
            tenant_id: tenantId,
            full_name: input.adminName,
            email: input.adminEmail,
            phone: input.adminPhone ?? null,
            password_hash: passwordHash,
          })
          .returning('id')
          .executeTakeFirstOrThrow();

        await trx
          .insertInto('app.role_assignment')
          .values(
            input.kind === 'group'
              ? { tenant_id: tenantId, user_id: admin.id, role: 'district_admin', school_id: null }
              : { tenant_id: tenantId, user_id: admin.id, role: 'school_admin', school_id: school.id },
          )
          .execute();

        await grantBaseBundle(trx, tenantId, school.id);
        await recordAudit(trx, tenantId, {
          action: 'tenant.signup',
          entity: 'tenant',
          entityId: tenantId,
          schoolId: school.id,
          actorId: admin.id,
          detail: { kind: input.kind, slug: input.slug },
        });
        const tokens = await this.auth.startSession(trx, tenantId, admin.id, userAgent);
        return { tenant: { id: tenantId, slug: input.slug, name: input.schoolName }, schoolId: school.id, tokens };
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new ConflictException('That school address is already taken');
      throw err;
    }
  }
}

@Controller()
export class SignupController {
  constructor(
    @Inject(SignupService) private readonly signups: SignupService,
    @Inject(MergeService) private readonly merges: MergeService,
  ) {}

  /** A standalone school joins this group. Initiated by the group's district admin with the school's own admin credentials. */
  @Post('schools/merge-in')
  @HttpCode(200)
  mergeIn(@Body() body: unknown) {
    return this.merges.mergeIn(parseBody(mergeInSchema, body));
  }

  @Get('health')
  @AccessLevel('open')
  health() {
    return { ok: true };
  }

  @Post('signup')
  @AccessLevel('open')
  signup(@Body() body: unknown, @Headers('user-agent') ua?: string) {
    return this.signups.signup(parseBody(signupSchema, body), ua ?? null);
  }
}

@Module({ imports: [AuthModule], controllers: [SignupController], providers: [SignupService, MergeService] })
export class TenancyModule {}
