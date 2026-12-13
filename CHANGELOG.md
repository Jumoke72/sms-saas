# Changelog

## v0.2.0 — D2 core records

### Added
- School set-up: academic sessions and terms, classes, houses, subjects, class and subject teachers.
- Students: admission with automatic per-school admission numbers, profiles, guardians as people with their own sign-in (one account per phone number, shared across siblings), recorded guardian consent, class moves and withdrawals that keep enrolment history.
- Spreadsheet import: whole-sheet validation with a row-by-row report, dry run, optional creation of missing classes and houses, all-or-nothing commit.
- Staff records created together with the sign-in account and role.
- Attendance: morning register per class, summary per school, dashboard numbers, and a guardian view of their own children.
- Offline attendance: the web app opens without a connection, saves registers on the device and sends them on reconnect. The server ignores retries and stale copies.
- Card readers: device registration with a one-time key, a device-neutral tap endpoint, late-after rule, replay protection, earliest tap wins, a teacher's mark always wins over a tap. `infra/rfid-simulator.mjs` stands in for hardware.
- Class-scoped access: a teacher's student and attendance permissions cover only the classes they are assigned to.
- 24 new automated tests (61 in total).

### Not in this version
- Timetable, document uploads and QR scanning in the browser, which were listed under D2, move to D3.
- Absence alerts are written to the outbox but not yet sent; delivery arrives with the communication module.

### Exit gate
A school list can be imported and a day's attendance taken offline, then synced: covered by the import and attendance tests and checked end to end in a browser with the network switched off.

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
