# Decisions

Short records of choices made during the build, newest last. Product decisions are in the design document; this file covers engineering choices and defaults taken where a question was still open.

## D0–D1

1. **Accounts are per tenant.** The same email address at two schools is two unrelated accounts. This keeps identity data inside row-level security and makes the tenant merge (D6) a re-key, not an account split.
2. **Sign-in is built into the API**, not a separate identity server, to avoid operating one on the VPS. It sits behind `AuthService`; an external provider can replace it without touching other modules.
3. **Explicit `@Inject()` on every constructor parameter.** NestJS 12 is ESM and the toolchain (tsx, Vitest, TypeScript 7) does not reliably emit decorator metadata, so injection never depends on it.
4. **Plain SQL migrations** run by `apps/api/src/db/migrate.ts` as the owner role. Row-level security policies are easier to review in SQL than through a migration DSL.
5. **Two database roles.** `sms_owner` owns the tables and runs migrations. `sms_app` is what the API uses: no ownership, no `BYPASSRLS`, insert-and-read only on the audit log. The migration runner refuses to continue if `sms_app` could bypass RLS.
6. **Tenants are created only through `cp.register_tenant`**, a security-definer function, so the API role needs no write access to the control-plane tables.
7. **A school outside the caller's scope answers 404, not 403**, so ids cannot be probed.
8. **Refresh tokens rotate on every use.** Presenting an old one ends the session, on the assumption that it was stolen.
9. **Failed sign-in counters are in memory** for now. They move to shared storage when the API runs on two servers (D7).
10. **The web app keeps the refresh token in local storage** so an installed app stays signed in for offline attendance (D2). The access token stays in memory.

## D2

11. **Guardians are accounts, linked to children.** One account per phone number per tenant; a link row per child carries relationship, fee-payer and pickup flags. A guardian reaches children only through that link, never through a role permission.
12. **A teacher's reach comes from `teaching_assignment`.** The role permits the action; the assignment for the current session decides which classes. A class outside it answers 404.
13. **One attendance mark per student, day and period**, whichever way it was captured. A teacher's mark replaces a card tap; a tap never replaces a teacher's mark; among taps the earliest wins.
14. **Register saves are idempotent.** Each save carries a `clientId` and the device's `takenAt`; the server ignores a repeat and any copy older than the one it holds. This is what makes offline sync safe.
15. **Offline storage is `localStorage`** (pending registers, last-seen class lists, the signed-in user). It is enough for registers; it moves to IndexedDB if score entry offline (D3) needs more room.
16. **Imports run in the request**, in one transaction, capped at 2,000 rows. They move to a background job with pg-boss when files get larger.
17. **Join- and aggregate-heavy queries use Kysely's `sql` template** with bound parameters, via `rows()` and `one()` in `db/database.ts`.
18. **Attendance tables are not partitioned yet.** Monthly partitioning is scheduled for D7, before pilot data volumes.
19. **Dates are strings (`YYYY-MM-DD`) end to end**; "today" is computed in the school's time zone in SQL.

## Defaults taken for open questions

| Open question | Default in the code | Where to change it |
| --- | --- | --- |
| Which modules are in the base bundle | Every core module | `apps/api/src/modules/tenancy/entitlements.ts`; becomes plan data in D4 |
| SMS and WhatsApp provider | Codes are logged in development | `apps/api/src/modules/auth/notifier.ts` |
| RFID reader model | Any reader that can POST `{cardUid, at}` with a device key | `POST /devices/taps`; `infra/rfid-simulator.mjs` |
| Late cut-off | 08:00 school time | `app.school.late_after` |
| Product name | "School Manager" | `apps/web/index.html`, `apps/web/src/Shell.tsx` |
