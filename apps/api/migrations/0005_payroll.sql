-- D5 payroll: pay structures, tenant-owned versioned statutory rules, leave, monthly runs, payslips, adjustments.
-- Money is kobo. A paid run is never edited; corrections are adjustments in the next run.

alter table app.staff_profile
  add column bank_name text,
  add column bank_account text,
  add column annual_rent_kobo bigint not null default 0 check (annual_rent_kobo >= 0);

-- Monthly pay, one row per component. Flags say what each component counts towards.
create table app.pay_component (
  tenant_id    uuid not null references cp.tenant (id),
  id           uuid not null default gen_random_uuid(),
  school_id    uuid not null,
  user_id      uuid not null,
  kind         text not null check (kind in ('basic', 'housing', 'transport', 'allowance')),
  name         text not null,
  amount_kobo  bigint not null check (amount_kobo >= 0),
  pensionable  boolean not null,
  taxable      boolean not null default true,
  primary key (tenant_id, id),
  foreign key (tenant_id, school_id) references app.school (tenant_id, id),
  foreign key (tenant_id, user_id) references app.user_account (tenant_id, id) on delete cascade
);
create index pay_component_staff_idx on app.pay_component (tenant_id, school_id, user_id);

-- The school's statutory rules as versioned data. Only an approved version can compute a run.
create table app.payroll_ruleset (
  tenant_id         uuid not null references cp.tenant (id),
  id                uuid not null default gen_random_uuid(),
  school_id         uuid not null,
  version           int not null,
  template_version  text not null,
  rules             jsonb not null,
  status            text not null default 'draft' check (status in ('draft', 'approved')),
  approved_by       uuid,
  approved_at       timestamptz,
  created_at        timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, school_id) references app.school (tenant_id, id),
  unique (tenant_id, school_id, version)
);

create table app.leave_request (
  tenant_id   uuid not null references cp.tenant (id),
  id          uuid not null default gen_random_uuid(),
  school_id   uuid not null,
  user_id     uuid not null,
  kind        text not null check (kind in ('annual', 'sick', 'unpaid')),
  from_date   date not null,
  days        int not null check (days between 1 and 31),
  note        text,
  recorded_by uuid,
  created_at  timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, school_id) references app.school (tenant_id, id),
  foreign key (tenant_id, user_id) references app.user_account (tenant_id, id) on delete cascade
);
create index leave_request_month_idx on app.leave_request (tenant_id, school_id, from_date);

create table app.payroll_run (
  tenant_id        uuid not null references cp.tenant (id),
  id               uuid not null default gen_random_uuid(),
  school_id        uuid not null,
  month            date not null,  -- always the first of the month
  status           text not null default 'draft' check (status in ('draft', 'computed', 'approved', 'paid', 'remitted')),
  ruleset_version  int not null,
  gross_kobo       bigint not null default 0,
  paye_kobo        bigint not null default 0,
  pension_employee_kobo bigint not null default 0,
  pension_employer_kobo bigint not null default 0,
  other_deductions_kobo bigint not null default 0,
  net_kobo         bigint not null default 0,
  computed_at      timestamptz,
  approved_by      uuid,
  approved_at      timestamptz,
  paid_at          timestamptz,
  remitted_at      timestamptz,
  created_at       timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, school_id) references app.school (tenant_id, id),
  unique (tenant_id, school_id, month)
);

-- One-off lines for a run while it is still open: loan repayments, salary advances, corrections from last month.
create table app.payroll_adjustment (
  tenant_id    uuid not null references cp.tenant (id),
  id           uuid not null default gen_random_uuid(),
  run_id       uuid not null,
  user_id      uuid not null,
  name         text not null,
  amount_kobo  bigint not null,  -- negative = deduction, positive = addition
  created_by   uuid,
  primary key (tenant_id, id),
  foreign key (tenant_id, run_id) references app.payroll_run (tenant_id, id) on delete cascade,
  foreign key (tenant_id, user_id) references app.user_account (tenant_id, id) on delete cascade
);

-- The computed slip: a full snapshot, so a later rules change never rewrites history.
create table app.payslip (
  tenant_id    uuid not null references cp.tenant (id),
  id           uuid not null default gen_random_uuid(),
  run_id       uuid not null,
  school_id    uuid not null,
  user_id      uuid not null,
  detail       jsonb not null,
  gross_kobo   bigint not null,
  paye_kobo    bigint not null,
  pension_employee_kobo bigint not null,
  pension_employer_kobo bigint not null,
  other_deductions_kobo bigint not null,
  net_kobo     bigint not null,
  primary key (tenant_id, id),
  foreign key (tenant_id, run_id) references app.payroll_run (tenant_id, id) on delete cascade,
  foreign key (tenant_id, user_id) references app.user_account (tenant_id, id) on delete cascade,
  unique (tenant_id, run_id, user_id)
);
create index payslip_user_idx on app.payslip (tenant_id, user_id);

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

grant select, insert, update, delete on
  app.pay_component, app.payroll_ruleset, app.leave_request, app.payroll_run, app.payroll_adjustment, app.payslip
  to sms_app;
