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

## D3

20. **Exam status lives on the exam** (`open → computed → published`), not per class. The missing-score report is per class and subject, and publishing with gaps is allowed but flagged; a smaller school publishes everything at once. Per-class approval can be added later as a filter on `exam_score`, not a schema change.
21. **Grades come from a `grading_scheme` row**, picked once per exam. Changing a scheme never rewrites published results, because computed grades are stored on the score rows.
22. **A correction after publishing is reopen → recompute → republish**, bumping `exam.version`. Guardians keep seeing the old results until the new version is published; every publish is audited with who and when.
23. **Score entry rights = `exam.score` + a teaching assignment.** A subject teacher may enter their subject, a class teacher any subject of their class, an administrator anything in the school.
24. **One outbox relay loop in-process**, iterating active tenants, because the outbox is behind row-level security and the deployment is one VPS. A failed event is logged and marked handled so it cannot wedge the queue.
25. **Document bodies are files on disk** under `FILE_STORAGE_DIR`, metadata in PostgreSQL. The `FileStorage` class is the only place that changes for object storage in D7. Document downloads are audited reads.
26. **Report cards are rendered live from the data**, not pre-generated PDFs. PDF generation joins the publishing job in D7 if schools need printouts at scale.

## D4

27. **Money is kobo (bigint) everywhere in the database**; the API takes naira in and gives kobo out, and the client formats. No floating point in SQL arithmetic.
28. **One fee invoice per student per term**, enforced by a unique key. Extra charges mid-term are new fee items plus a regeneration for students without an invoice — or a later invoice type if schools need several.
29. **The gateway is a seam** (`PaymentGateway`): Paystack when `PAYSTACK_SECRET_KEY` is set, a simulated gateway otherwise, and production refuses to start without a key. References are `pay-<tenant>-<payment>`, so a webhook can find its tenant without a lookup table.
30. **Settlement is idempotent and provider-driven**: a payment settles once, however many webhooks or simulate calls arrive; an unknown reference is acknowledged and ignored so the provider stops retrying.
31. **Receipts and the ledger are written in the settle transaction**, and the ledger role grants are insert-only. Corrections are new entries, never edits.
32. **SMS goes through one `SmsSender` seam** (Termii first); delivery is best-effort, the in-app notification is the record. WhatsApp joins as a second sender.
33. **Subscription pricing is data** (`cp.plan`, `cp.module.addon_price_kobo`) with zero placeholders, surfaced as `pricingIsPlaceholder: true` until the pricing decision lands.

## D5

34. **Payroll arithmetic is a pure function** (`modules/payroll/calc.ts`) in integer kobo: scale components for unpaid leave, pre-tax deductions, annualise, rent relief, marginal bands, divide by 12. Tests pin hand-worked examples against it exactly.
35. **Rules are rows, not code**: a jsonb document per version with a template fingerprint. A run stores the version it used and recomputes only with it; approving rules is the accountant's recorded responsibility.
36. **Pension respects the 15-staff threshold** from the template (`pension.minStaff`); a school below it that wants pension anyway lowers the threshold in its own rules, which is itself a recorded decision.
37. **One-off adjustments are post-tax** by design: a loan repayment does not reduce PAYE, and last month's correction was taxed when earned. Anything taxable belongs in the pay structure.
38. **An adjustment reopens the run** (back to draft) so slips can never disagree with their inputs; approval freezes everything.
39. **Schedules are plain CSV** named per month; the Lagos eTax template becomes an alternative formatter when the format is confirmed.

## D6

40. **A merge is one transaction run by the table owner** (`cp.merge_tenant`, SECURITY DEFINER): `BYPASSRLS` needs superuser to grant on a managed VPS, so the function instead lifts `FORCE ROW LEVEL SECURITY` for its own transaction. The exclusive locks that takes are the design's "freeze window", and a rollback restores everything, both tenants included.
41. **Rows move by UPDATE of tenant_id, never copy-and-delete**: ids survive, and plain unique constraints (a receipt's payment, a device tap) cannot collide with a still-present source row. Every foreign key between app tables is therefore `DEFERRABLE` (migration 0006 alters them in a loop); the function defers them, moves every table, then `SET CONSTRAINTS ALL IMMEDIATE` before restoring forced RLS. **New tables must keep their FKs deferrable and be added to the function's table list.**
42. **Both sides consent to a merge**: the group's district admin initiates it and must enter the standalone school admin's own email and password, verified against the source tenant before anything moves. Wrong credentials are a 403, a non-group target a 409 — and the retired slug 404s afterwards, so a merge cannot be replayed.
43. **Duplicate people are folded, not duplicated**: an account in the source whose email or phone already exists in the target is renamed aside in SQL, then the application repoints every reference (children, roles, slips, marks) to the surviving account under the target tenant's normal RLS and deletes the spare. One guardian with children at two schools ends up with one sign-in that sees both. Audit history is the exception: `audit_log.actor_id` keeps pointing at the old account id on purpose — history is history.
44. **Add-ons are the same entitlement switch the core uses** (`requireModule`), so "bought the library module" and "library endpoints answer" are one fact. `/me` now carries each school's active module keys and the navigation shows only what the school has; the API stays the authority.
45. **A library fine is finance, not a side list**: returning a book with a fine posts an invoice line onto the student's current-term invoice and a ledger entry with it, so the bursar reconciles one system, not two.

## Defaults taken for open questions

| Open question | Default in the code | Where to change it |
| --- | --- | --- |
| Which modules are in the base bundle | Every core module | `apps/api/src/modules/tenancy/entitlements.ts`; becomes plan data in D4 |
| SMS and WhatsApp provider | Codes are logged in development | `apps/api/src/modules/auth/notifier.ts` |
| RFID reader model | Any reader that can POST `{cardUid, at}` with a device key | `POST /devices/taps`; `infra/rfid-simulator.mjs` |
| Late cut-off | 08:00 school time | `app.school.late_after` |
| Product name | "School Manager" | `apps/web/index.html`, `apps/web/src/Shell.tsx` |
