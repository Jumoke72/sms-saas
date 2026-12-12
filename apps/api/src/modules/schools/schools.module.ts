import { Body, ConflictException, Controller, Get, Inject, Injectable, Module, NotFoundException, Param, Post, Put } from '@nestjs/common';
import { createSchoolSchema, setModuleSchema, type ModuleState, type SchoolSummary } from '@sms/shared';
import { assertCanInSchool, assertCanSomewhere, assertCanTenantWide, currentTenant } from '../../common/context.js';
import { parseBody, parseId } from '../../common/http.js';
import { Db, type Trx } from '../../db/database.js';
import { recordAudit } from '../audit/audit.js';
import { grantBaseBundle } from '../tenancy/entitlements.js';

const NO_MATCH = ['00000000-0000-0000-0000-000000000000'];

@Injectable()
export class SchoolsService {
  constructor(@Inject(Db) private readonly db: Db) {}

  list(): Promise<SchoolSummary[]> {
    const scope = assertCanSomewhere('school.read');
    return this.db.tx((trx) => {
      let q = trx.selectFrom('app.school').select(['id', 'name', 'code']).where('status', '=', 'active').orderBy('name');
      if (scope !== 'all') q = q.where('id', 'in', scope.length ? scope : NO_MATCH);
      return q.execute();
    });
  }

  /** Only a group can hold more than one school; a standalone school joins a group through the tenant merge (D6). */
  async create(input: { name: string; code?: string }): Promise<SchoolSummary> {
    const tenant = currentTenant();
    assertCanTenantWide('school.create');
    if (tenant.kind !== 'group') throw new ConflictException('A standalone school account holds one school. Upgrade to a group to add more.');
    return this.db.tx(async (trx) => {
      const school = await trx
        .insertInto('app.school')
        .values({ tenant_id: tenant.id, name: input.name, code: input.code ?? null })
        .returning(['id', 'name', 'code'])
        .executeTakeFirstOrThrow();
      await grantBaseBundle(trx, tenant.id, school.id);
      await recordAudit(trx, tenant.id, { action: 'school.create', entity: 'school', entityId: school.id, schoolId: school.id });
      return school;
    });
  }

  modules(schoolId: string): Promise<ModuleState[]> {
    assertCanInSchool('module.read', schoolId);
    return this.db.tx(async (trx) => {
      await requireSchool(trx, schoolId);
      const rows = await trx
        .selectFrom('cp.module as m')
        .leftJoin('app.entitlement as e', (j) => j.onRef('e.module_key', '=', 'm.key').on('e.school_id', '=', schoolId))
        .select(['m.key', 'm.name', 'm.tier', 'e.active'])
        .orderBy('m.sort')
        .execute();
      return rows.map((r) => ({ key: r.key, name: r.name, tier: r.tier, active: r.active ?? false }));
    });
  }

  /** Add-on modules are switched per school. Core modules come with the base bundle and are not switched here. */
  async setModule(schoolId: string, key: string, active: boolean): Promise<ModuleState> {
    const tenant = currentTenant();
    assertCanInSchool('module.manage', schoolId);
    return this.db.tx(async (trx) => {
      await requireSchool(trx, schoolId);
      const mod = await trx.selectFrom('cp.module').select(['key', 'name', 'tier']).where('key', '=', key).executeTakeFirst();
      if (!mod) throw new NotFoundException('Not found');
      if (mod.tier !== 'addon') throw new ConflictException('Core modules are part of the base bundle');
      await trx
        .insertInto('app.entitlement')
        .values({ tenant_id: tenant.id, school_id: schoolId, module_key: key, source: 'addon', active })
        .onConflict((oc) => oc.columns(['tenant_id', 'school_id', 'module_key']).doUpdateSet({ active, changed_at: new Date() }))
        .execute();
      await recordAudit(trx, tenant.id, { action: active ? 'module.enable' : 'module.disable', entity: 'module', entityId: key, schoolId });
      return { key: mod.key, name: mod.name, tier: mod.tier, active };
    });
  }
}

/** Row-level security already hides other tenants' schools, so an id from another tenant is simply not found. */
async function requireSchool(trx: Trx, schoolId: string): Promise<void> {
  const school = await trx.selectFrom('app.school').select('id').where('id', '=', schoolId).executeTakeFirst();
  if (!school) throw new NotFoundException('Not found');
}

@Controller('schools')
export class SchoolsController {
  constructor(@Inject(SchoolsService) private readonly schools: SchoolsService) {}

  @Get()
  list() {
    return this.schools.list();
  }

  @Post()
  create(@Body() body: unknown) {
    return this.schools.create(parseBody(createSchoolSchema, body));
  }

  @Get(':id/modules')
  modules(@Param('id') id: string) {
    return this.schools.modules(parseId(id));
  }

  @Put(':id/modules/:key')
  setModule(@Param('id') id: string, @Param('key') key: string, @Body() body: unknown) {
    return this.schools.setModule(parseId(id), key, parseBody(setModuleSchema, body).active);
  }
}

@Module({ controllers: [SchoolsController], providers: [SchoolsService] })
export class SchoolsModule {}
