-- D6: the tenant merge (a standalone school joins a group) and the four add-on modules.

/* ---------- Add-on module tables ---------- */

create table app.book (
  tenant_id  uuid not null references cp.tenant (id),
  id         uuid not null default gen_random_uuid(),
  school_id  uuid not null,
  title      text not null,
  author     text,
  isbn       text,
  category   text,
  copies     int not null default 1 check (copies >= 1),
  created_at timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, school_id) references app.school (tenant_id, id)
);
create unique index book_isbn_key on app.book (tenant_id, school_id, isbn) where isbn is not null;

create table app.book_loan (
  tenant_id    uuid not null references cp.tenant (id),
  id           uuid not null default gen_random_uuid(),
  school_id    uuid not null,
  book_id      uuid not null,
  student_id   uuid not null,
  issued_on    date not null,
  due_on       date not null,
  returned_on  date,
  fine_kobo    bigint not null default 0 check (fine_kobo >= 0),
  issued_by    uuid,
  primary key (tenant_id, id),
  foreign key (tenant_id, book_id) references app.book (tenant_id, id) on delete cascade,
  foreign key (tenant_id, student_id) references app.student (tenant_id, id) on delete cascade
);
create index book_loan_open_idx on app.book_loan (tenant_id, school_id) where returned_on is null;

create table app.transport_route (
  tenant_id   uuid not null references cp.tenant (id),
  id          uuid not null default gen_random_uuid(),
  school_id   uuid not null,
  name        text not null,
  description text,
  primary key (tenant_id, id),
  foreign key (tenant_id, school_id) references app.school (tenant_id, id),
  unique (tenant_id, school_id, name)
);

create table app.vehicle (
  tenant_id     uuid not null references cp.tenant (id),
  id            uuid not null default gen_random_uuid(),
  school_id     uuid not null,
  name          text not null,
  plate         text,
  route_id      uuid,
  driver_name   text,
  driver_phone  text,
  primary key (tenant_id, id),
  foreign key (tenant_id, school_id) references app.school (tenant_id, id),
  foreign key (tenant_id, route_id) references app.transport_route (tenant_id, id) on delete set null
);

create table app.fuel_log (
  tenant_id  uuid not null references cp.tenant (id),
  id         uuid not null default gen_random_uuid(),
  school_id  uuid not null,
  vehicle_id uuid not null,
  on_date    date not null,
  litres     numeric(8, 2) not null check (litres > 0),
  cost_kobo  bigint not null check (cost_kobo >= 0),
  primary key (tenant_id, id),
  foreign key (tenant_id, vehicle_id) references app.vehicle (tenant_id, id) on delete cascade
);

create table app.pickup_assignment (
  tenant_id   uuid not null references cp.tenant (id),
  student_id  uuid not null,
  route_id    uuid not null,
  stop        text not null,
  primary key (tenant_id, student_id),
  foreign key (tenant_id, student_id) references app.student (tenant_id, id) on delete cascade,
  foreign key (tenant_id, route_id) references app.transport_route (tenant_id, id) on delete cascade
);

create table app.hostel_room (
  tenant_id  uuid not null references cp.tenant (id),
  id         uuid not null default gen_random_uuid(),
  school_id  uuid not null,
  name       text not null,
  capacity   int not null check (capacity >= 1),
  primary key (tenant_id, id),
  foreign key (tenant_id, school_id) references app.school (tenant_id, id),
  unique (tenant_id, school_id, name)
);

create table app.hostel_allocation (
  tenant_id   uuid not null references cp.tenant (id),
  id          uuid not null default gen_random_uuid(),
  school_id   uuid not null,
  room_id     uuid not null,
  student_id  uuid not null,
  from_date   date not null,
  to_date     date,
  primary key (tenant_id, id),
  foreign key (tenant_id, room_id) references app.hostel_room (tenant_id, id) on delete cascade,
  foreign key (tenant_id, student_id) references app.student (tenant_id, id) on delete cascade
);
create unique index hostel_one_open on app.hostel_allocation (tenant_id, student_id) where to_date is null;

create table app.visitor_log (
  tenant_id     uuid not null references cp.tenant (id),
  id            uuid not null default gen_random_uuid(),
  school_id     uuid not null,
  student_id    uuid not null,
  visitor_name  text not null,
  relationship  text,
  at            timestamptz not null default now(),
  note          text,
  primary key (tenant_id, id),
  foreign key (tenant_id, student_id) references app.student (tenant_id, id) on delete cascade
);

create table app.maintenance_request (
  tenant_id    uuid not null references cp.tenant (id),
  id           uuid not null default gen_random_uuid(),
  school_id    uuid not null,
  room_id      uuid not null,
  note         text not null,
  status       text not null default 'open' check (status in ('open', 'done')),
  created_at   timestamptz not null default now(),
  resolved_at  timestamptz,
  primary key (tenant_id, id),
  foreign key (tenant_id, room_id) references app.hostel_room (tenant_id, id) on delete cascade
);

create table app.assignment (
  tenant_id    uuid not null references cp.tenant (id),
  id           uuid not null default gen_random_uuid(),
  school_id    uuid not null,
  class_id     uuid not null,
  subject_id   uuid not null,
  title        text not null,
  instructions text,
  due_on       date not null,
  max_score    int not null default 10 check (max_score between 1 and 100),
  created_by   uuid,
  created_at   timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, class_id) references app.class (tenant_id, id) on delete cascade,
  foreign key (tenant_id, subject_id) references app.subject (tenant_id, id)
);

create table app.assignment_score (
  tenant_id      uuid not null references cp.tenant (id),
  assignment_id  uuid not null,
  student_id     uuid not null,
  submitted      boolean not null default false,
  score          numeric(5, 1),
  graded_by      uuid,
  graded_at      timestamptz,
  primary key (tenant_id, assignment_id, student_id),
  foreign key (tenant_id, assignment_id) references app.assignment (tenant_id, id) on delete cascade,
  foreign key (tenant_id, student_id) references app.student (tenant_id, id) on delete cascade
);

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
  app.book, app.book_loan, app.transport_route, app.vehicle, app.fuel_log, app.pickup_assignment,
  app.hostel_room, app.hostel_allocation, app.visitor_log, app.maintenance_request,
  app.assignment, app.assignment_score
  to sms_app;

/* ---------- The tenant merge ----------

A standalone school joins a group: every row of the school's tenant moves to the group's tenant with its ids
unchanged, in one transaction. Row-level security would forbid touching two tenants at once, so the move runs
as the table owner in a SECURITY DEFINER function that lifts FORCE ROW LEVEL SECURITY for its own transaction
only; the exclusive locks that takes are the merge's freeze window, and a rollback restores everything.
The function:
  1. guards that the source is an active standalone school and the target an active group;
  2. drops the source's sign-in sessions and one-time codes (people sign in again at the group's address);
  3. renames source accounts whose email or phone already exists in the target (the application merges those
     accounts afterwards, inside the target tenant, under normal row-level security);
  4. defers the composite foreign keys and moves every tenant table with one UPDATE of tenant_id — rows keep
     their ids, and nothing is ever duplicated, so plain unique constraints (a receipt's payment, a tap's
     device) cannot collide;
  5. retires the source tenant, so its address stops resolving.
The duplicate pairs are reported in a temp table (merge_user_dups) read by the caller in the same session. */

-- The move updates tenant_id on parents and children in arbitrary order, so every foreign key between
-- app tables must be checkable at commit rather than per statement. (New tables added later must either
-- declare their foreign keys deferrable or re-run this loop.)
do $fk$
declare r record;
begin
  for r in
    select conrelid::regclass as tbl, conname
    from pg_constraint
    where contype = 'f' and condeferrable = false
      and connamespace = 'app'::regnamespace
  loop
    execute format('alter table %s alter constraint %I deferrable initially immediate', r.tbl, r.conname);
  end loop;
end $fk$;

create or replace function cp.merge_tenant(p_source uuid, p_target uuid) returns int
  language plpgsql security definer set search_path = app, cp, pg_temp
  as $$
declare
  source_kind text; source_status text; target_kind text; target_status text;
  tables text[] := array[
    'school', 'user_account', 'academic_session', 'term', 'class', 'house', 'subject',
    'role_assignment', 'staff_profile', 'student', 'student_guardian', 'enrolment', 'teaching_assignment',
    'period', 'schedule_entry', 'device', 'device_tap', 'attendance_register', 'attendance_mark',
    'student_document', 'grading_scheme', 'exam', 'exam_score', 'exam_summary', 'notification',
    'entitlement', 'fee_item', 'student_discount', 'invoice', 'invoice_line', 'payment', 'receipt',
    'ledger_entry', 'audit_log', 'outbox', 'pay_component', 'payroll_ruleset', 'leave_request',
    'payroll_run', 'payroll_adjustment', 'payslip',
    'book', 'book_loan', 'transport_route', 'vehicle', 'fuel_log', 'pickup_assignment',
    'hostel_room', 'hostel_allocation', 'visitor_log', 'maintenance_request', 'assignment', 'assignment_score'];
  t text; moved int := 0; n int;
begin
  select kind, status into source_kind, source_status from cp.tenant where id = p_source for update;
  select kind, status into target_kind, target_status from cp.tenant where id = p_target for update;
  if source_kind is distinct from 'school' or source_status is distinct from 'active' then
    raise exception 'merge_source_invalid';
  end if;
  if target_kind is distinct from 'group' or target_status is distinct from 'active' then
    raise exception 'merge_target_invalid';
  end if;

  -- Lift forced row-level security for this transaction only: the owner is otherwise subject to it too.
  -- The ACCESS EXCLUSIVE locks this takes freeze the two tenants for the moment of the move.
  foreach t in array tables loop
    execute format('alter table app.%I no force row level security', t);
  end loop;
  execute 'alter table app.session no force row level security';
  execute 'alter table app.otp_challenge no force row level security';

  delete from app.session where tenant_id = p_source;
  delete from app.otp_challenge where tenant_id = p_source;

  -- Accounts that already exist in the target (same email or phone): remember the pair, then clear the
  -- source copy's identifiers so the unique indexes cannot collide during the move.
  create temp table if not exists merge_user_dups (old_id uuid primary key, keep_id uuid not null) on commit drop;
  grant select on merge_user_dups to sms_app; -- the caller reads the pairs in the same transaction
  delete from merge_user_dups;
  insert into merge_user_dups (old_id, keep_id)
  select s.id, tgt.id
  from app.user_account s
  join app.user_account tgt on tgt.tenant_id = p_target
    and (
      (s.email is not null and tgt.email is not null and lower(s.email) = lower(tgt.email))
      or (s.phone is not null and s.phone = tgt.phone)
    )
  where s.tenant_id = p_source;
  update app.user_account s set email = 'merged+' || s.id || '@duplicate.invalid', phone = null
  from merge_user_dups d where s.tenant_id = p_source and s.id = d.old_id;

  -- The move itself: rows keep their ids and simply change tenant. Foreign keys are checked at commit.
  set constraints all deferred;
  foreach t in array tables loop
    execute format('update app.%I set tenant_id = $1 where tenant_id = $2', t) using p_target, p_source;
    get diagnostics n = row_count;
    moved := moved + n;
  end loop;
  set constraints all immediate; -- fire the deferred checks now, before any further DDL

  foreach t in array tables loop
    execute format('alter table app.%I force row level security', t);
  end loop;
  execute 'alter table app.session force row level security';
  execute 'alter table app.otp_challenge force row level security';

  update cp.tenant set status = 'retired' where id = p_source;
  return moved;
end $$;

revoke all on function cp.merge_tenant(uuid, uuid) from public;
grant execute on function cp.merge_tenant(uuid, uuid) to sms_app;
