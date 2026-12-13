import { Body, ConflictException, Controller, Get, Inject, Injectable, Module, Param, Post } from '@nestjs/common';
import { sql } from 'kysely';
import { STAFF_ROLES, addStaffSchema, type AddStaffInput, type StaffRow } from '@sms/shared';
import { assertCanInSchool, currentTenant } from '../../common/context.js';
import { parseBody, parseId } from '../../common/http.js';
import { hashPassword } from '../../common/security.js';
import { isDuplicate, requireModule, requireSchool } from '../../common/scope.js';
import { Db, one, rows } from '../../db/database.js';
import { recordAudit } from '../audit/audit.js';

/** Staff records. Leave, payroll and performance reviews build on this table in D5. */
@Injectable()
export class StaffService {
  constructor(@Inject(Db) private readonly db: Db) {}

  list(schoolId: string): Promise<StaffRow[]> {
    assertCanInSchool('staff.read', schoolId);
    return this.db.tx(async (trx) => {
      await requireSchool(trx, schoolId);
      await requireModule(trx, schoolId, 'staff');
      return rows(
        trx,
        sql<StaffRow>`
          select u.id as "userId", u.full_name as "fullName", u.email, u.phone, r.role,
                 p.staff_no as "staffNo", p.job_title as "jobTitle", p.employment_type as "employmentType", p.started_on::text as "startedOn"
          from app.role_assignment r
          join app.user_account u on u.tenant_id = r.tenant_id and u.id = r.user_id
          left join app.staff_profile p on p.tenant_id = r.tenant_id and p.user_id = r.user_id and p.school_id = ${schoolId}
          where r.school_id = ${schoolId} and r.role = any(${[...STAFF_ROLES]}::text[]) and u.status = 'active'
          order by u.full_name, r.role`,
      );
    });
  }

  /** Creates the sign-in account, the role at this school and the staff record together. */
  async add(schoolId: string, input: AddStaffInput): Promise<{ userId: string }> {
    const tenant = currentTenant();
    assertCanInSchool('staff.manage', schoolId);
    const passwordHash = await hashPassword(input.password);
    try {
      return await this.db.tx(async (trx) => {
        await requireSchool(trx, schoolId);
        await requireModule(trx, schoolId, 'staff');
        const account = await one(
          trx,
          sql<{ id: string }>`
            insert into app.user_account (tenant_id, full_name, email, phone, password_hash)
            values (${tenant.id}, ${input.fullName}, ${input.email}, ${input.phone ?? null}, ${passwordHash}) returning id`,
        );
        const userId = account!.id;
        await sql`insert into app.role_assignment (tenant_id, user_id, role, school_id) values (${tenant.id}, ${userId}, ${input.role}, ${schoolId})`.execute(trx);
        await sql`
          insert into app.staff_profile (tenant_id, user_id, school_id, staff_no, job_title, employment_type, started_on)
          values (${tenant.id}, ${userId}, ${schoolId}, ${input.staffNo ?? null}, ${input.jobTitle ?? null}, ${input.employmentType}, ${input.startedOn ?? null})`.execute(trx);
        await recordAudit(trx, tenant.id, { action: 'staff.add', entity: 'user', entityId: userId, schoolId, detail: { role: input.role } });
        return { userId };
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException('Someone at this school already uses that email, phone number or staff number');
      throw err;
    }
  }
}

@Controller('schools/:schoolId/staff')
export class StaffController {
  constructor(@Inject(StaffService) private readonly staff: StaffService) {}

  @Get()
  list(@Param('schoolId') schoolId: string) {
    return this.staff.list(parseId(schoolId));
  }

  @Post()
  add(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.staff.add(parseId(schoolId), parseBody(addStaffSchema, body));
  }
}

@Module({ controllers: [StaffController], providers: [StaffService] })
export class StaffModule {}
