-- D2 core records: organisation set-up, students, guardians, enrolment, staff, teaching assignments, attendance, devices.
-- Human-readable numbers (admission numbers, staff numbers) are unique per school, so a school can later join a group.

alter table app.school
  add column late_after time not null default '08:00',
  add column timezone   text not null default 'Africa/Lagos';

/* ---------- Organisation ---------- */

create table app.academic_session (
  tenant_id   uuid not null references cp.tenant (id),
  id          uuid not null default gen_random_uuid(),
  school_id   uuid not null,
  name        text not null,
  starts_on   date not null,
  ends_on     date not null check (ends_on > starts_on),
  is_current  boolean not null default false,
  created_at  timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, school_id) references app.school (tenant_id, id),
  unique (tenant_id, school_id, name)
);
create unique index academic_session_one_current on app.academic_session (tenant_id, school_id) where is_current;

create table app.term (
  tenant_id   uuid not null references cp.tenant (id),
  id          uuid not null default gen_random_uuid(),
  session_id  uuid not null,
  name        text not null,
  starts_on   date not null,
  ends_on     date not null check (ends_on > starts_on),
  is_current  boolean not null default false,
  primary key (tenant_id, id),
  foreign key (tenant_id, session_id) references app.academic_session (tenant_id, id) on delete cascade,
  unique (tenant_id, session_id, name)
);

create table app.class (
  tenant_id   uuid not null references cp.tenant (id),
  id          uuid not null default gen_random_uuid(),
  school_id   uuid not null,
  name        text not null,
  level       int,
  status      text not null default 'active' check (status in ('active', 'archived')),
  primary key (tenant_id, id),
  foreign key (tenant_id, school_id) references app.school (tenant_id, id),
  unique (tenant_id, school_id, name)
);

create table app.house (
  tenant_id   uuid not null references cp.tenant (id),
  id          uuid not null default gen_random_uuid(),
  school_id   uuid not null,
  name        text not null,
  primary key (tenant_id, id),
  foreign key (tenant_id, school_id) references app.school (tenant_id, id),
  unique (tenant_id, school_id, name)
);

create table app.subject (
  tenant_id   uuid not null references cp.tenant (id),
  id          uuid not null default gen_random_uuid(),
  school_id   uuid not null,
  name        text not null,
  code        text,
  primary key (tenant_id, id),
  foreign key (tenant_id, school_id) references app.school (tenant_id, id),
  unique (tenant_id, school_id, name)
);

/* ---------- Students and guardians ---------- */

create table app.student (
  tenant_id         uuid not null references cp.tenant (id),
  id                uuid not null default gen_random_uuid(),
  school_id         uuid not null,
  admission_no      text not null,
  first_name        text not null,
  last_name         text not null,
  other_names       text,
  date_of_birth     date not null,
  gender            text not null check (gender in ('female', 'male')),
  house_id          uuid,
  status            text not null default 'enrolled' check (status in ('applicant', 'enrolled', 'withdrawn', 'graduated')),
  card_uid          text,
  consent_given_at  timestamptz,
  consent_by        text,
  created_at        timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, school_id) references app.school (tenant_id, id),
  foreign key (tenant_id, house_id) references app.house (tenant_id, id),
  unique (tenant_id, school_id, admission_no)
);
create unique index student_card_key on app.student (tenant_id, school_id, card_uid) where card_uid is not null;
create index student_name_idx on app.student (tenant_id, school_id, lower(last_name), lower(first_name));

-- Guardians are people with their own sign-in (app.user_account), linked to each child.
create table app.student_guardian (
  tenant_id      uuid not null references cp.tenant (id),
  student_id     uuid not null,
  user_id        uuid not null,
  relationship   text not null default 'Guardian',
  is_fee_payer   boolean not null default false,
  can_pick_up    boolean not null default true,
  portal_access  boolean not null default true,
  created_at     timestamptz not null default now(),
  primary key (tenant_id, student_id, user_id),
  foreign key (tenant_id, student_id) references app.student (tenant_id, id) on delete cascade,
  foreign key (tenant_id, user_id) references app.user_account (tenant_id, id) on delete cascade
);
create index student_guardian_user_idx on app.student_guardian (tenant_id, user_id);

-- A student's class is read from here. Rows are dated and never overwritten, so history survives promotion.
create table app.enrolment (
  tenant_id   uuid not null references cp.tenant (id),
  id          uuid not null default gen_random_uuid(),
  student_id  uuid not null,
  session_id  uuid not null,
  class_id    uuid not null,
  starts_on   date not null,
  ends_on     date,
  outcome     text check (outcome in ('promoted', 'repeated', 'moved', 'transferred', 'withdrawn', 'graduated')),
  primary key (tenant_id, id),
  foreign key (tenant_id, student_id) references app.student (tenant_id, id) on delete cascade,
  foreign key (tenant_id, session_id) references app.academic_session (tenant_id, id),
  foreign key (tenant_id, class_id) references app.class (tenant_id, id)
);
create unique index enrolment_one_open on app.enrolment (tenant_id, student_id) where ends_on is null;
create index enrolment_class_idx on app.enrolment (tenant_id, class_id) where ends_on is null;

/* ---------- Staff ---------- */

create table app.staff_profile (
  tenant_id        uuid not null references cp.tenant (id),
  user_id          uuid not null,
  school_id        uuid not null,
  staff_no         text,
  job_title        text,
  employment_type  text not null default 'full_time' check (employment_type in ('full_time', 'part_time', 'contract')),
  started_on       date,
  status           text not null default 'active' check (status in ('active', 'left')),
  primary key (tenant_id, user_id, school_id),
  foreign key (tenant_id, user_id) references app.user_account (tenant_id, id) on delete cascade,
  foreign key (tenant_id, school_id) references app.school (tenant_id, id)
);
create unique index staff_profile_no_key on app.staff_profile (tenant_id, school_id, staff_no) where staff_no is not null;

-- subject_id null means class teacher. This table is what limits a teacher to their own classes.
create table app.teaching_assignment (
  tenant_id   uuid not null references cp.tenant (id),
  id          uuid not null default gen_random_uuid(),
  session_id  uuid not null,
  class_id    uuid not null,
  subject_id  uuid,
  teacher_id  uuid not null,
  primary key (tenant_id, id),
  foreign key (tenant_id, session_id) references app.academic_session (tenant_id, id) on delete cascade,
  foreign key (tenant_id, class_id) references app.class (tenant_id, id),
  foreign key (tenant_id, subject_id) references app.subject (tenant_id, id),
  foreign key (tenant_id, teacher_id) references app.user_account (tenant_id, id) on delete cascade,
  unique nulls not distinct (tenant_id, session_id, class_id, subject_id, teacher_id)
);
create index teaching_assignment_teacher_idx on app.teaching_assignment (tenant_id, teacher_id);

/* ---------- Attendance ---------- */

create table app.device (
  tenant_id     uuid not null references cp.tenant (id),
  id            uuid not null default gen_random_uuid(),
  school_id     uuid not null,
  name          text not null,
  kind          text not null check (kind in ('rfid', 'qr')),
  key_hash      text not null,
  status        text not null default 'active' check (status in ('active', 'disabled')),
  last_seen_at  timestamptz,
  created_at    timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, school_id) references app.school (tenant_id, id)
);

-- Raw card taps, kept as received. The unique key makes a reader's replay after an outage harmless.
create table app.device_tap (
  tenant_id    uuid not null references cp.tenant (id),
  id           bigint generated always as identity,
  device_id    uuid not null,
  card_uid     text not null,
  tapped_at    timestamptz not null,
  student_id   uuid,
  received_at  timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, device_id) references app.device (tenant_id, id),
  unique (tenant_id, device_id, card_uid, tapped_at)
);

-- One row per class, day and period once a teacher has saved the register.
create table app.attendance_register (
  tenant_id    uuid not null references cp.tenant (id),
  id           uuid not null default gen_random_uuid(),
  school_id    uuid not null,
  class_id     uuid not null,
  on_date      date not null,
  period       text not null default 'am',
  taken_by     uuid,
  taken_at     timestamptz not null,
  client_id    text not null,
  received_at  timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, class_id) references app.class (tenant_id, id),
  unique (tenant_id, class_id, on_date, period)
);

-- One mark per student, day and period, whichever way it was captured. A teacher's mark replaces a card tap.
create table app.attendance_mark (
  tenant_id   uuid not null references cp.tenant (id),
  student_id  uuid not null,
  on_date     date not null,
  period      text not null default 'am',
  school_id   uuid not null,
  class_id    uuid not null,
  status      text not null check (status in ('present', 'late', 'absent')),
  method      text not null check (method in ('manual', 'qr', 'rfid')),
  marked_by   uuid,
  device_id   uuid,
  marked_at   timestamptz not null,
  note        text,
  primary key (tenant_id, student_id, on_date, period),
  foreign key (tenant_id, student_id) references app.student (tenant_id, id) on delete cascade,
  foreign key (tenant_id, class_id) references app.class (tenant_id, id)
);
create index attendance_mark_class_idx on app.attendance_mark (tenant_id, class_id, on_date);
create index attendance_mark_school_idx on app.attendance_mark (tenant_id, school_id, on_date);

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

grant select, insert, update, delete on
  app.academic_session, app.term, app.class, app.house, app.subject, app.student, app.student_guardian, app.enrolment,
  app.staff_profile, app.teaching_assignment, app.device, app.attendance_register, app.attendance_mark
  to sms_app;
grant select, insert on app.device_tap to sms_app;
