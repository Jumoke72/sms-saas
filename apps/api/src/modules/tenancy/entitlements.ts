import type { Trx } from '../../db/database.js';

/**
 * Placeholder plan until the base bundle is decided (see docs/decisions.md): every core module is included.
 * Plans become data in D4; this function is the single place that changes.
 */
export async function grantBaseBundle(trx: Trx, tenantId: string, schoolId: string): Promise<void> {
  const core = await trx.selectFrom('cp.module').select('key').where('tier', '=', 'core').execute();
  await trx
    .insertInto('app.entitlement')
    .values(core.map((m) => ({ tenant_id: tenantId, school_id: schoolId, module_key: m.key, source: 'base' as const })))
    .execute();
}
