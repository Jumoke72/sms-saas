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

## Defaults taken for open questions

| Open question | Default in the code | Where to change it |
| --- | --- | --- |
| Which modules are in the base bundle | Every core module | `apps/api/src/modules/tenancy/entitlements.ts`; becomes plan data in D4 |
| SMS and WhatsApp provider | Codes are logged in development | `apps/api/src/modules/auth/notifier.ts` |
| Product name | "School Manager" | `apps/web/index.html`, `apps/web/src/Shell.tsx` |
