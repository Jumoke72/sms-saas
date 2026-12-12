-- D1 foundation: control plane, tenant-scoped base tables, row-level security.
-- Runs as the owner role. The API connects as sms_app, which owns nothing and cannot bypass RLS.

create schema cp;   -- control plane: one row per tenant, shared catalogues
create schema app;  -- tenant data: every table carries tenant_id and an RLS policy

/* ---------- Control plane ---------- */

create table cp.tenant (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  name        text not null,
  kind        text not null check (kind in ('school', 'group')),
  status      text not null default 'active' check (status in ('active', 'suspended', 'retired')),
  region      text not null default 'eu-1',
  created_at  timestamptz not null default now()
);

create table cp.module (
  key   text primary key,
  name  text not null,
  tier  text not null check (tier in ('core', 'addon')),
  sort  int  not null
);

insert into cp.module (key, name, tier, sort) values
  ('students',      'Student management',        'core',  10),
  ('staff',         'Staff management',          'core',  20),
  ('academics',     'Academic management',       'core',  30),
  ('attendance',    'Attendance',                'core',  40),
  ('examinations',  'Examinations',              'core',  50),
  ('finance',       'Finance and billing',       'core',  60),
  ('payroll',       'Payroll',                   'core',  70),
  ('communication', 'Communication',             'core',  80),
  ('parent_portal', 'Parent portal',             'core',  90),
  ('reports',       'Reporting and analytics',   'core', 100),
  ('assignments',   'Assignments and quizzes',   'addon', 110),
  ('library',       'Library',                   'addon', 120),
  ('transport',     'Transport',                 'addon', 130),
  ('hostel',        'Hostel',                    'addon', 140);

-- The only way the API can create a tenant. Everything else about a tenant is written under RLS.
create function cp.register_tenant(p_slug text, p_name text, p_kind text) returns uuid
  language sql security definer set search_path = cp, pg_temp
  as $$ insert into cp.tenant (slug, name, kind) values (p_slug, p_name, p_kind) returning id $$;

/* ---------- Tenant context ---------- */

-- Set per transaction with set_config('app.tenant_id', <uuid>, true). Unset means no rows.
create function app.current_tenant() returns uuid
  language sql stable
  as $$ select nullif(current_setting('app.tenant_id', true), '')::uuid $$;

/* ---------- Tenant tables ---------- */

create table app.school (
  tenant_id   uuid not null references cp.tenant (id),
  id          uuid not null default gen_random_uuid(),
  name        text not null,
  code        text,
  status      text not null default 'active' check (status in ('active', 'archived')),
  created_at  timestamptz not null default now(),
  primary key (tenant_id, id)
);

create table app.user_account (
  tenant_id      uuid not null references cp.tenant (id),
  id             uuid not null default gen_random_uuid(),
  full_name      text not null,
  email          text,
  phone          text,
  password_hash  text,
  totp_secret    text,
  totp_enabled   boolean not null default false,
  status         text not null default 'active' check (status in ('active', 'disabled')),
  last_login_at  timestamptz,
  created_at     timestamptz not null default now(),
  primary key (tenant_id, id),
  check (email is not null or phone is not null)
);
create unique index user_account_email_key on app.user_account (tenant_id, lower(email)) where email is not null;
create unique index user_account_phone_key on app.user_account (tenant_id, phone) where phone is not null;

create table app.role_assignment (
  tenant_id   uuid not null references cp.tenant (id),
  id          uuid not null default gen_random_uuid(),
  user_id     uuid not null,
  role        text not null check (role in ('district_admin', 'school_admin', 'principal', 'teacher', 'accountant',
                                            'librarian', 'transport_officer', 'hostel_warden', 'guardian', 'student')),
  school_id   uuid,  -- null means every school in the tenant
  created_at  timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, user_id) references app.user_account (tenant_id, id) on delete cascade,
  foreign key (tenant_id, school_id) references app.school (tenant_id, id),
  unique nulls not distinct (tenant_id, user_id, role, school_id)
);

create table app.session (
  tenant_id     uuid not null references cp.tenant (id),
  id            uuid not null default gen_random_uuid(),
  user_id       uuid not null,
  refresh_hash  text not null,
  user_agent    text,
  expires_at    timestamptz not null,
  revoked_at    timestamptz,
  created_at    timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, user_id) references app.user_account (tenant_id, id) on delete cascade
);

create table app.otp_challenge (
  tenant_id    uuid not null references cp.tenant (id),
  id           uuid not null default gen_random_uuid(),
  phone        text not null,
  code_hash    text not null,
  attempts     int  not null default 0,
  expires_at   timestamptz not null,
  consumed_at  timestamptz,
  created_at   timestamptz not null default now(),
  primary key (tenant_id, id)
);
create index otp_challenge_phone_idx on app.otp_challenge (tenant_id, phone, created_at desc);

-- One row per school and module. The row is both the subscription line and the feature switch.
create table app.entitlement (
  tenant_id   uuid not null references cp.tenant (id),
  school_id   uuid not null,
  module_key  text not null references cp.module (key),
  source      text not null check (source in ('base', 'addon')),
  active      boolean not null default true,
  changed_at  timestamptz not null default now(),
  primary key (tenant_id, school_id, module_key),
  foreign key (tenant_id, school_id) references app.school (tenant_id, id)
);

-- Append-only: the API role may insert and read, never update or delete.
create table app.audit_log (
  tenant_id  uuid not null references cp.tenant (id),
  id         bigint generated always as identity,
  at         timestamptz not null default now(),
  actor_id   uuid,
  action     text not null,
  entity     text not null,
  entity_id  text,
  school_id  uuid,
  detail     jsonb not null default '{}',
  primary key (tenant_id, id)
);
create index audit_log_at_idx on app.audit_log (tenant_id, at desc);

-- Transactional outbox: written in the same transaction as the change it announces.
create table app.outbox (
  tenant_id     uuid not null references cp.tenant (id),
  id            bigint generated always as identity,
  topic         text not null,
  payload       jsonb not null,
  created_at    timestamptz not null default now(),
  published_at  timestamptz,
  primary key (tenant_id, id)
);
create index outbox_unpublished_idx on app.outbox (created_at) where published_at is null;

/* ---------- Row-level security on every tenant table ---------- */

do $$
declare t text;
begin
  for t in
    select c.table_name from information_schema.columns c
    where c.table_schema = 'app' and c.column_name = 'tenant_id'
  loop
    execute format('alter table app.%I enable row level security', t);
    execute format('alter table app.%I force row level security', t);
    execute format(
      'create policy tenant_isolation on app.%I using (tenant_id = app.current_tenant()) with check (tenant_id = app.current_tenant())', t);
  end loop;
end $$;

/* ---------- Grants for the API role ---------- */

grant usage on schema cp, app to sms_app;
grant select on cp.tenant, cp.module to sms_app;
revoke all on function cp.register_tenant(text, text, text) from public;
grant execute on function cp.register_tenant(text, text, text) to sms_app;
grant execute on function app.current_tenant() to sms_app;

grant select, insert, update, delete on
  app.school, app.user_account, app.role_assignment, app.session, app.otp_challenge, app.entitlement, app.outbox
  to sms_app;
grant select, insert on app.audit_log to sms_app;
