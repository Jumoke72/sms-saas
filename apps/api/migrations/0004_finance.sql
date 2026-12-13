-- D4 finance: fee structures, invoices, payments through a provider, receipts, an append-only ledger,
-- scholarships and discounts, and platform subscription pricing in the control plane.
-- All money is stored in kobo (bigint). Display formatting is the client's job.

/* ---------- Control plane: platform pricing (placeholder values until pricing is decided) ---------- */

create table cp.plan (
  id               text primary key,
  name             text not null,
  base_price_kobo  bigint not null check (base_price_kobo >= 0)
);
insert into cp.plan (id, name, base_price_kobo) values ('standard', 'Standard (all core modules)', 0);

alter table cp.module add column addon_price_kobo bigint not null default 0;

/* ---------- School settings for payments ---------- */

alter table app.school
  add column paystack_subaccount text,   -- settlement subaccount for this school; fees never pool with the platform
  add column fee_reply_phone text;       -- shown on receipts and reminders

/* ---------- Fee structure ---------- */

-- One row per chargeable item. term_id null = applies to every term of the session; class_id null = every class.
create table app.fee_item (
  tenant_id    uuid not null references cp.tenant (id),
  id           uuid not null default gen_random_uuid(),
  school_id    uuid not null,
  session_id   uuid not null,
  term_id      uuid,
  class_id     uuid,
  name         text not null,
  amount_kobo  bigint not null check (amount_kobo > 0),
  created_at   timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, school_id) references app.school (tenant_id, id),
  foreign key (tenant_id, session_id) references app.academic_session (tenant_id, id),
  foreign key (tenant_id, term_id) references app.term (tenant_id, id) on delete cascade,
  foreign key (tenant_id, class_id) references app.class (tenant_id, id)
);
create index fee_item_school_idx on app.fee_item (tenant_id, school_id, session_id);

-- A standing reduction for one student: a scholarship (percent) or a fixed discount, applied at invoice generation.
create table app.student_discount (
  tenant_id   uuid not null references cp.tenant (id),
  id          uuid not null default gen_random_uuid(),
  student_id  uuid not null,
  name        text not null,
  kind        text not null check (kind in ('percent', 'amount')),
  value       bigint not null check (value > 0),  -- percent (1..100) or kobo
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, student_id) references app.student (tenant_id, id) on delete cascade,
  check (kind <> 'percent' or value <= 100)
);
create index student_discount_student_idx on app.student_discount (tenant_id, student_id) where active;

/* ---------- Invoices ---------- */

create table app.invoice (
  tenant_id   uuid not null references cp.tenant (id),
  id          uuid not null default gen_random_uuid(),
  school_id   uuid not null,
  student_id  uuid not null,
  term_id     uuid not null,
  number      text not null,
  status      text not null default 'unpaid' check (status in ('unpaid', 'part_paid', 'paid')),
  total_kobo  bigint not null check (total_kobo >= 0),
  paid_kobo   bigint not null default 0 check (paid_kobo >= 0),
  due_on      date not null,
  issued_at   timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, school_id) references app.school (tenant_id, id),
  foreign key (tenant_id, student_id) references app.student (tenant_id, id),
  foreign key (tenant_id, term_id) references app.term (tenant_id, id),
  unique (tenant_id, school_id, number),
  unique (tenant_id, student_id, term_id)   -- one fee invoice per student per term
);
create index invoice_school_status_idx on app.invoice (tenant_id, school_id, status);

create table app.invoice_line (
  tenant_id    uuid not null references cp.tenant (id),
  id           uuid not null default gen_random_uuid(),
  invoice_id   uuid not null,
  description  text not null,
  amount_kobo  bigint not null,   -- negative for a scholarship or discount line
  primary key (tenant_id, id),
  foreign key (tenant_id, invoice_id) references app.invoice (tenant_id, id) on delete cascade
);

/* ---------- Payments and receipts ---------- */

create table app.payment (
  tenant_id     uuid not null references cp.tenant (id),
  id            uuid not null default gen_random_uuid(),
  school_id     uuid not null,
  invoice_id    uuid not null,
  amount_kobo   bigint not null check (amount_kobo > 0),
  method        text not null check (method in ('card', 'transfer', 'ussd', 'cash', 'pos')),
  provider      text not null check (provider in ('paystack', 'manual')),
  reference     text not null,
  status        text not null default 'pending' check (status in ('pending', 'success', 'failed')),
  paid_at       timestamptz,
  recorded_by   uuid,
  created_at    timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, invoice_id) references app.invoice (tenant_id, id),
  unique (tenant_id, reference)
);
create index payment_invoice_idx on app.payment (tenant_id, invoice_id);

create table app.receipt (
  tenant_id   uuid not null references cp.tenant (id),
  id          uuid not null default gen_random_uuid(),
  school_id   uuid not null,
  payment_id  uuid not null unique,
  number      text not null,
  issued_at   timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, payment_id) references app.payment (tenant_id, id),
  unique (tenant_id, school_id, number)
);

-- The money journal: one row per financial event, never updated, never deleted.
create table app.ledger_entry (
  tenant_id    uuid not null references cp.tenant (id),
  id           bigint generated always as identity,
  school_id    uuid not null,
  at           timestamptz not null default now(),
  kind         text not null check (kind in ('invoice_issued', 'payment_received')),
  amount_kobo  bigint not null,
  invoice_id   uuid,
  payment_id   uuid,
  description  text not null,
  primary key (tenant_id, id)
);
create index ledger_school_idx on app.ledger_entry (tenant_id, school_id, at desc);

/* ---------- Row-level security for every new tenant table ---------- */

do $$
declare t text;
begin
  for t in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'app' and c.relkind = 'r'
      and not exists (select 1 from pg_policy p where p.polrelid = c.oid)
  loop
    execute format('alter table app.%I enable row level security', t);
    execute format('alter table app.%I force row level security', t);
    execute format(
      'create policy tenant_isolation on app.%I using (tenant_id = app.current_tenant()) with check (tenant_id = app.current_tenant())', t);
  end loop;
end $$;

grant select on cp.plan to sms_app;
grant select, insert, update, delete on app.fee_item, app.student_discount to sms_app;
grant select, insert, update on app.invoice, app.payment to sms_app;
grant select, insert on app.invoice_line, app.receipt, app.ledger_entry to sms_app;
