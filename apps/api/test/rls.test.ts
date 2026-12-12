import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Database-level isolation, tested without the API in the way: these are the guarantees that still hold
 * when application code has a bug.
 */
describe('row-level security', () => {
  const owner = new pg.Client({ connectionString: process.env.DATABASE_OWNER_URL });
  const app = new pg.Client({ connectionString: process.env.DATABASE_URL });
  let tenantA = '';
  let tenantB = '';

  beforeAll(async () => {
    await owner.connect();
    await app.connect();
    const suffix = Date.now().toString(36);
    const a = await owner.query("insert into cp.tenant (slug, name, kind) values ($1, 'RLS A', 'school') returning id", [`rls-a-${suffix}`]);
    const b = await owner.query("insert into cp.tenant (slug, name, kind) values ($1, 'RLS B', 'school') returning id", [`rls-b-${suffix}`]);
    tenantA = a.rows[0].id;
    tenantB = b.rows[0].id;
    // RLS is forced, so even the table owner must set the tenant before writing.
    for (const [id, name] of [[tenantA, 'School A'], [tenantB, 'School B']] as const) {
      await owner.query('begin');
      await owner.query("select set_config('app.tenant_id', $1, true)", [id]);
      await owner.query('insert into app.school (tenant_id, name) values ($1, $2)', [id, name]);
      await owner.query('commit');
    }
  });

  afterAll(async () => {
    await owner.end();
    await app.end();
  });

  const asTenant = async <T>(tenantId: string | null, fn: () => Promise<T>): Promise<T> => {
    await app.query('begin');
    try {
      if (tenantId) await app.query("select set_config('app.tenant_id', $1, true)", [tenantId]);
      return await fn();
    } finally {
      await app.query('rollback');
    }
  };

  it('every table in the app schema has tenant_id, forced RLS and a policy', async () => {
    const { rows } = await owner.query(`
      select c.relname as name,
             c.relrowsecurity as enabled,
             c.relforcerowsecurity as forced,
             exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped) as has_tenant,
             (select count(*) from pg_policy p where p.polrelid = c.oid) as policies
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'app' and c.relkind = 'r'`);
    expect(rows.length).toBeGreaterThan(0);
    const unprotected = rows.filter((r) => !r.enabled || !r.forced || !r.has_tenant || Number(r.policies) === 0).map((r) => r.name);
    expect(unprotected).toEqual([]);
  });

  it('the API role is not a superuser and cannot bypass RLS', async () => {
    const { rows } = await app.query('select rolsuper, rolbypassrls from pg_roles where rolname = current_user');
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it('shows no rows when no tenant is set', async () => {
    const count = await asTenant(null, async () => (await app.query('select count(*)::int as n from app.school')).rows[0].n);
    expect(count).toBe(0);
  });

  it('shows only the current tenant', async () => {
    const names = await asTenant(tenantA, async () => (await app.query('select tenant_id, name from app.school')).rows);
    expect(names).toEqual([{ tenant_id: tenantA, name: 'School A' }]);
  });

  it("cannot read another tenant's row even when asked for by id", async () => {
    const rows = await asTenant(tenantA, async () => (await app.query('select 1 from app.school where tenant_id = $1', [tenantB])).rows);
    expect(rows).toEqual([]);
  });

  it('cannot write a row for another tenant', async () => {
    await expect(asTenant(tenantA, () => app.query("insert into app.school (tenant_id, name) values ($1, 'Smuggled')", [tenantB]))).rejects.toThrow(
      /row-level security/,
    );
  });

  it("cannot update or delete another tenant's rows", async () => {
    const result = await asTenant(tenantA, async () => {
      const upd = await app.query("update app.school set name = 'Hijacked' where tenant_id = $1", [tenantB]);
      const del = await app.query('delete from app.school where tenant_id = $1', [tenantB]);
      return [upd.rowCount, del.rowCount];
    });
    expect(result).toEqual([0, 0]);
  });

  it('cannot create tenants except through the registration function', async () => {
    await expect(app.query("insert into cp.tenant (slug, name, kind) values ('sneaky-one', 'x', 'school')")).rejects.toThrow(/permission denied/);
  });

  it('cannot change or remove audit entries', async () => {
    await expect(asTenant(tenantA, () => app.query("update app.audit_log set action = 'edited'"))).rejects.toThrow(/permission denied/);
    await expect(asTenant(tenantA, () => app.query('delete from app.audit_log'))).rejects.toThrow(/permission denied/);
  });
});
