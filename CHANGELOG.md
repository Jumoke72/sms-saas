# Changelog

## v0.1.0 — D0 skeleton and D1 foundation

### Added
- Monorepo: `apps/api` (NestJS), `apps/web` (React, Vite), `packages/shared` (types and validation), `packages/ui` (design tokens and components from the prototype).
- Control plane: tenant registry and module catalogue.
- Tenant isolation: every tenant table carries `tenant_id` with forced row-level security; the API connects as a role that cannot bypass it; each request runs in a transaction that sets the tenant.
- Tenant resolution from the host name or an `x-tenant-slug` header, with access tokens bound to one tenant.
- Self-serve sign-up for a standalone school or a group.
- Sign-in: password for staff with optional authenticator-app second step, one-time code for guardians and students, rotating refresh tokens, sign-out, lock-out after repeated failures.
- Roles with school scope, and people management (add staff, guardians and students).
- Module entitlements per school: core modules from the base bundle, add-ons switched per school.
- Append-only audit log written in the same transaction as each change.
- Transactional outbox table (the relay arrives with the first background job in D2).
- Web app: sign-up, sign-in, app shell, dashboard, people, modules and account security screens.
- 37 automated tests, including the database-level and API-level cross-tenant suites.
- CI workflow and a Docker Compose file for the development database.

### Exit gate
Tenant B cannot read or change tenant A through any endpoint or through a direct database session as the API role: covered by `apps/api/test/rls.test.ts` and the "tenant isolation through the API" tests.
