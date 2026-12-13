# School management system

A multi-tenant school management system for Nigerian schools: one codebase, every school isolated by row-level security in PostgreSQL.

- Design document: https://claude.ai/artifact/SmQxL2yRFxbzivTz7LKQpM
- UI prototype: https://claude.ai/artifact/BzhotKzpDz3riTyH9MU6wd
- Build status: phases D0 to D4 complete (foundation, core records, examinations and parents, finance). See `CHANGELOG.md` and the "Development phases" tab of the design document.

## Layout

```
apps/api         NestJS API: domain modules, SQL migrations, tests
apps/web         React web app
packages/shared  Types, roles and validation schemas used by both
packages/ui      Design tokens and components from the prototype
infra            Development database set-up (production files arrive in D7)
docs             Engineering decisions
```

## Run it locally

You need Node 22 or newer and Docker.

```bash
cp .env.example .env
docker compose up -d            # PostgreSQL on port 5432
npm install
npm run db:migrate              # creates the sms_app role and all tables
npm run dev:api                 # http://localhost:3000
npm run dev:web                 # http://localhost:5173, in a second terminal
```

Open http://localhost:5173/sign-up and create a school. In development, one-time sign-in codes are shown on screen and in the API log instead of being sent by SMS.

## Tests

```bash
npm test          # API tests against the sms_test database, rebuilt from migrations each run
npm run typecheck
npm run build
```

`apps/api/test/rls.test.ts` checks isolation at the database itself. `apps/api/test/api.test.ts` checks it through every endpoint. Both must stay green; a new tenant table without a policy fails the first test in `rls.test.ts`.

## Rules for new code

1. Every tenant table has `tenant_id`, is created in the `app` schema and is covered by the policy loop at the end of its migration.
2. All queries go through `Db.tx`, which sets the tenant for the transaction. `Db.control` is for control-plane lookups only.
3. Every route is protected by `RequestGuard` unless it is marked with `@AccessLevel('open' | 'tenant')`.
4. Check permissions with `assertCanInSchool`, `assertCanTenantWide` or `assertCanSomewhere` in the service, and write an audit entry in the same transaction as the change.
5. Request bodies are validated with a schema from `packages/shared`.
6. Every constructor parameter carries an explicit `@Inject()` (see `docs/decisions.md`).
