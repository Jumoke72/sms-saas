import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';
import { config } from '../config.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/', import.meta.url));

/**
 * Applies SQL migrations in file-name order as the owner role, one transaction per file.
 * Also makes sure the API's runtime role exists and can never bypass row-level security.
 */
export async function migrate(opts: { ownerUrl?: string; reset?: boolean; log?: (m: string) => void } = {}): Promise<void> {
  const log = opts.log ?? (() => {});
  const client = new pg.Client({ connectionString: opts.ownerUrl ?? config.ownerDbUrl });
  await client.connect();
  try {
    if (opts.reset) {
      await client.query('drop schema if exists app cascade; drop schema if exists cp cascade; drop table if exists public.schema_migrations');
    }
    const role = await client.query("select 1 from pg_roles where rolname = 'sms_app'");
    if (role.rowCount === 0) {
      await client.query(`create role sms_app login password ${client.escapeLiteral(config.appDbPassword)}`);
      log('created role sms_app');
    }
    const flags = await client.query("select rolsuper, rolbypassrls from pg_roles where rolname = 'sms_app'");
    if (flags.rows[0].rolsuper || flags.rows[0].rolbypassrls) {
      throw new Error('Role sms_app must not be a superuser or have BYPASSRLS: tenant isolation depends on it');
    }

    await client.query('create table if not exists public.schema_migrations (name text primary key, applied_at timestamptz not null default now())');
    const done = new Set((await client.query('select name from public.schema_migrations')).rows.map((r: { name: string }) => r.name));
    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const body = await readFile(MIGRATIONS_DIR + file, 'utf8');
      await client.query('begin');
      try {
        await client.query(body);
        await client.query('insert into public.schema_migrations (name) values ($1)', [file]);
        await client.query('commit');
        log(`applied ${file}`);
      } catch (err) {
        await client.query('rollback');
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
      }
    }
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  migrate({ log: (m) => console.log(m) })
    .then(() => console.log('migrations up to date'))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
