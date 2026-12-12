import { BadRequestException, Body, ConflictException, Controller, Get, Inject, Injectable, Module, NotFoundException, Post } from '@nestjs/common';
import { PASSWORD_ROLES, inviteUserSchema, type InviteUserInput, type Role, type UserSummary } from '@sms/shared';
import { assertCanInSchool, assertCanSomewhere, assertCanTenantWide, currentTenant } from '../../common/context.js';
import { parseBody } from '../../common/http.js';
import { hashPassword } from '../../common/security.js';
import { Db } from '../../db/database.js';
import { recordAudit } from '../audit/audit.js';

const NO_MATCH = ['00000000-0000-0000-0000-000000000000'];

@Injectable()
export class UsersService {
  constructor(@Inject(Db) private readonly db: Db) {}

  /** People with a role in a school the caller can see. Password hashes and secrets never leave the database layer. */
  list(): Promise<UserSummary[]> {
    const scope = assertCanSomewhere('user.read');
    return this.db.tx(async (trx) => {
      let roleQuery = trx.selectFrom('app.role_assignment').select(['user_id', 'role', 'school_id']);
      if (scope !== 'all') roleQuery = roleQuery.where('school_id', 'in', scope.length ? scope : NO_MATCH);
      const roles = await roleQuery.execute();
      const ids = [...new Set(roles.map((r) => r.user_id))];
      if (ids.length === 0) return [];
      const accounts = await trx
        .selectFrom('app.user_account')
        .select(['id', 'full_name', 'email', 'phone', 'status'])
        .where('id', 'in', ids)
        .orderBy('full_name')
        .execute();
      return accounts.map((a) => ({
        id: a.id,
        fullName: a.full_name,
        email: a.email,
        phone: a.phone,
        status: a.status,
        roles: roles.filter((r) => r.user_id === a.id).map((r) => ({ role: r.role as Role, schoolId: r.school_id })),
      }));
    });
  }

  /**
   * Adds a person with one role. Staff get an initial password set by the administrator; guardians and students
   * sign in with a one-time code and never have a password.
   */
  async invite(input: InviteUserInput): Promise<UserSummary> {
    const tenant = currentTenant();
    const schoolId = input.schoolId ?? null;
    if (schoolId === null) assertCanTenantWide('user.invite');
    else assertCanInSchool('user.invite', schoolId);
    if (input.role === 'district_admin' && schoolId !== null) throw new BadRequestException('A district admin covers every school');
    if (input.role !== 'district_admin' && schoolId === null) throw new BadRequestException('Choose the school this role applies to');

    const needsPassword = PASSWORD_ROLES.includes(input.role);
    if (needsPassword && !input.password) throw new BadRequestException('Set an initial password for staff');
    if (!needsPassword && !input.phone) throw new BadRequestException('Guardians and students need a phone number to sign in');
    const passwordHash = needsPassword && input.password ? await hashPassword(input.password) : null;

    try {
      return await this.db.tx(async (trx) => {
        if (schoolId) {
          const school = await trx.selectFrom('app.school').select('id').where('id', '=', schoolId).executeTakeFirst();
          if (!school) throw new NotFoundException('Not found');
        }
        const account = await trx
          .insertInto('app.user_account')
          .values({ tenant_id: tenant.id, full_name: input.fullName, email: input.email ?? null, phone: input.phone ?? null, password_hash: passwordHash })
          .returning(['id', 'full_name', 'email', 'phone', 'status'])
          .executeTakeFirstOrThrow();
        await trx.insertInto('app.role_assignment').values({ tenant_id: tenant.id, user_id: account.id, role: input.role, school_id: schoolId }).execute();
        await recordAudit(trx, tenant.id, { action: 'user.invite', entity: 'user', entityId: account.id, schoolId, detail: { role: input.role } });
        return {
          id: account.id,
          fullName: account.full_name,
          email: account.email,
          phone: account.phone,
          status: account.status,
          roles: [{ role: input.role, schoolId }],
        };
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new ConflictException('Someone at this school already uses that email or phone number');
      throw err;
    }
  }
}

@Controller('users')
export class UsersController {
  constructor(@Inject(UsersService) private readonly users: UsersService) {}

  @Get()
  list() {
    return this.users.list();
  }

  @Post()
  invite(@Body() body: unknown) {
    return this.users.invite(parseBody(inviteUserSchema, body));
  }
}

@Module({ controllers: [UsersController], providers: [UsersService] })
export class UsersModule {}
