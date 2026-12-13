# Changelog

## v0.6.0 — D6 groups and add-on modules

### Added
- Tenant merge: a standalone school joins a group in one transaction (`cp.merge_tenant`), keeping every id, record and password. Duplicate guardian/staff accounts (same email or phone on both sides) are folded into one. The old school address retires; everyone signs in at the group's address.
- Schools page for groups: list the group's schools, start a new one, and bring in a standalone school — with the joining school's administrator entering their own credentials as consent.
- Library add-on: catalogue, issue and return against copies held, overdue flags, and fines that post straight onto the student's current-term invoice and the ledger.
- Transport add-on: routes, buses and drivers, pickup stops per student, and the fuel book.
- Hostel add-on: rooms and beds with capacity enforced, moves that close the old bed, the visitor book, and maintenance requests.
- Assignments add-on: teachers set work for their own classes (class-scoped), mark hand-ins and grade the roster in one grid, within the assignment's maximum.
- `/me` now carries each school's active module keys; navigation shows only the modules the school has.
- New roles put to work: librarian, transport officer and hostel warden manage their own module.

### Changed
- All foreign keys between `app` tables are now `DEFERRABLE` (needed by the merge; no behaviour change day to day).

### Exit gate
- "A rehearsed merge loses and duplicates nothing": 120 tests pass, including the merge rehearsal (counts, invoices, receipts and attendance intact; old tokens dead; shared guardian deduplicated into one sign-in seeing children at both schools; retired slug 404s; wrong credentials refused) and add-on gating (403 until the module is switched on, per school, per tenant).

Version: v0.6.0 (tag recorded here; see decision 23.)

## v0.5.0 — D5 payroll

### Added
- Pay structures per staff member (basic, housing, transport, allowances), bank details and declared rent.
- Tenant-owned statutory rules: every school starts from the Nigerian template (Nigeria Tax Act 2025 PAYE bands, 8%/10% pension with the 15-staff threshold, rent relief, switchable housing-fund and health schemes) as a draft; the school's accountant adapts and approves; every change is a new version and each run pins the version it used.
- Leave: annual, sick and unpaid; unpaid days in the run's month reduce pay pro rata.
- Monthly runs through draft → computed → approved → paid → remitted: computation in pure integer-kobo arithmetic, adjustments (loans, advances, corrections) that reopen the run until recomputed, principal-only approval, and a paid run that is never edited.
- Payslips as full snapshots, visible to the staff member once approved, with an in-app "payslip ready" notification through the relay.
- Bank, PAYE and pension schedules as CSV downloads.
- Salary visibility limited to payroll roles and the staff member concerned.
- 12 new automated tests (102 in total), pinning hand-worked NTA-2025 examples to the kobo.

### Exit gate
The run matches an independent hand calculation: three staff (with rent relief, unpaid leave scaling and a multi-band PAYE case) computed to exactly the hand-worked kobo values, plus an adjustment recomputed and approved. Real-world sign-off by a Nigerian payroll accountant remains on the launch checklist.

## v0.4.0 — D4 finance

### Added
- Fee structure: items per session or term, school-wide or per class, managed by the accountant or school administrator.
- Scholarships and discounts per student (percent or fixed), applied as negative invoice lines.
- Invoice generation: one invoice per student per term with the matching items and discounts, numbered INV-year-serial per school; safe to run again after late admissions.
- Payments: cash, POS and seen-transfers recorded at the bursary; card, bank transfer and USSD online through Paystack behind a gateway seam, with a simulated gateway in development. A subaccount per school keeps fees settling to the school. Webhooks are signature-checked against the raw body and settled idempotently by reference.
- Receipts numbered RCP-year-serial per school, issued automatically when a payment settles.
- An append-only ledger (insert-only grants) recording every invoice issued and payment received.
- Reports: term summary (invoiced, collected, outstanding, overdue), collection by class, recent payments.
- Fee reminders queued per unpaid invoice and delivered by the relay as in-app messages and SMS.
- SMS delivery seam: Termii when a key is configured, logged otherwise.
- Parent portal: fees per child with Pay now (card, transfer, USSD), part-payment awareness and receipt history.
- Platform subscription view: base plan plus active add-ons, with placeholder prices until pricing is decided.
- 12 new automated tests (90 in total).

### Exit gate
The ledger reconciles for one fee cycle: invoices issued, a cash part payment and an online payment settle to matching invoice, receipt and ledger rows, verified in tests against the term summary.

## v0.3.0 — D3 examinations, parents and the carried-over D2 items

### Added
- Timetable: periods per school and a weekly grid per class, with class, teacher and room clashes refused by the database.
- Student documents: upload, audited download and delete, stored on disk behind a storage interface that moves to S3-compatible object storage in D7. Reads of documents are written to the audit log.
- In-browser scanning: a staff phone scans a QR code or takes a typed card or admission number at the gate; same late rule as the gate readers, and a teacher's register still wins.
- Examinations end to end: exam per term with CA and exam weights, WAEC-style grading scheme stored as data, score entry scoped to the teacher's own class and subject, validation of ranges and missing scores, computation of totals, grades and class positions, principal-only publishing, versioned corrections through reopen, recompute and republish.
- Results: a Results tab on the student profile for staff, and published results in the parent portal with average, class position and per-subject grades.
- Notifications: an outbox relay turns absence and published-results events into in-app notifications for guardians; a School messages card in the parent portal shows and marks them read. SMS and WhatsApp delivery is simulated in the log until the providers arrive in D4.
- JSON request bodies up to 10 MB, which spreadsheet import over 100 KB needed too.
- 17 new automated tests (78 in total).

### Exit gate
One complete results cycle: scores entered by a subject and a class teacher, computed with a missing-score report, published by the principal, visible to the guardian, then corrected and republished as version 2. Covered by `apps/api/test/exams.test.ts`.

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
