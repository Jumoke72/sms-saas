import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Kysely, PostgresDialect, sql, type RawBuilder, type Transaction } from 'kysely';
import pg from 'pg';
import { config } from '../config.js';
import { ctx } from '../common/context.js';
import type { Schema } from './schema.js';

export type Trx = Transaction<Schema>;

// Calendar dates stay as 'YYYY-MM-DD' strings; turning them into Date objects would shift them across time zones.
pg.types.setTypeParser(1082, (value) => value);

/**
 * The only way application code reaches PostgreSQL.
 *
 * Every piece of tenant data is read and written inside `tx`, which opens a transaction and sets
 * `app.tenant_id` for that transaction only. Row-level security policies read that setting, so a query
 * that forgets a tenant filter still cannot see another tenant's rows.
 */
@Injectable()
export class Db implements OnModuleDestroy {
  private readonly pool = new pg.Pool({ connectionString: config.appDbUrl, max: 10 });

  /** No tenant context. Use only for control-plane lookups such as resolving a tenant by slug. */
  readonly control = new Kysely<Schema>({ dialect: new PostgresDialect({ pool: this.pool }) });

  /** Runs `fn` in a transaction scoped to the current request's tenant. */
  tx<T>(fn: (trx: Trx) => Promise<T>): Promise<T> {
    const tenant = ctx().tenant;
    if (!tenant) throw new Error('Tenant context is required for this query');
    return this.txFor(tenant.id, fn);
  }

  /** Runs `fn` in a transaction scoped to an explicit tenant (jobs, sign-up, tests). */
  txFor<T>(tenantId: string, fn: (trx: Trx) => Promise<T>): Promise<T> {
    return this.control.transaction().execute(async (trx) => {
      await setTenant(trx, tenantId);
      return fn(trx);
    });
  }

  /** A transaction that starts with no tenant; the callback sets one with `setTenant` once it is known. */
  txUnscoped<T>(fn: (trx: Trx) => Promise<T>): Promise<T> {
    return this.control.transaction().execute(fn);
  }

  async onModuleDestroy(): Promise<void> {
    await this.control.destroy();
  }
}

export async function setTenant(trx: Trx, tenantId: string): Promise<void> {
  await sql`select set_config('app.tenant_id', ${tenantId}, true)`.execute(trx);
}

/**
 * Runs a parameterised SQL template inside a tenant transaction and returns its rows.
 * Used for join- and aggregate-heavy queries from D2 on; values interpolated into the template are always bound parameters.
 */
export async function rows<T>(trx: Trx, query: RawBuilder<T>): Promise<T[]> {
  return (await query.execute(trx)).rows;
}

export async function one<T>(trx: Trx, query: RawBuilder<T>): Promise<T | undefined> {
  return (await query.execute(trx)).rows[0];
}
