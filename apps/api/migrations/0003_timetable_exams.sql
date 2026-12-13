-- D3: timetable, student documents, examinations with versioned results, in-app notifications.

/* ---------- Timetable ---------- */

create table app.period (
  tenant_id  uuid not null references cp.tenant (id),
  id         uuid not null default gen_random_uuid(),
  school_id  uuid not null,
  name       text not null,
  starts_at  time not null,
  ends_at    time not null check (ends_at > starts_at),
  primary key (tenant_id, id),
  foreign key (tenant_id, school_id) references app.school (tenant_id, id),
  unique (tenant_id, school_id, name)
);

create table app.schedule_entry (
  tenant_id   uuid not null references cp.tenant (id),
  id          uuid not null default gen_random_uuid(),
  school_id   uuid not null,
  class_id    uuid not null,
  day         int  not null check (day between 1 and 5),
  period_id   uuid not null,
  subject_id  uuid not null,
  teacher_id  uuid,
  room        text,
  primary key (tenant_id, id),
  foreign key (tenant_id, school_id) references app.school (tenant_id, id),
  foreign key (tenant_id, class_id) references app.class (tenant_id, id),
  foreign key (tenant_id, period_id) references app.period (tenant_id, id) on delete cascade,
  foreign key (tenant_id, subject_id) references app.subject (tenant_id, id),
  foreign key (tenant_id, teacher_id) references app.user_account (tenant_id, id) on delete set null,
  -- The three clash rules: a class, a teacher and a room can each be in one place per day and period.
  unique (tenant_id, class_id, day, period_id)
);
create unique index schedule_teacher_clash on app.schedule_entry (tenant_id, teacher_id, day, period_id) where teacher_id is not null;
create unique index schedule_room_clash on app.schedule_entry (tenant_id, school_id, lower(room), day, period_id) where room is not null;

/* ---------- Student documents (file bodies live in storage, keyed per tenant) ---------- */

create table app.student_document (
  tenant_id     uuid not null references cp.tenant (id),
  id            uuid not null default gen_random_uuid(),
  school_id     uuid not null,
  student_id    uuid not null,
  kind          text not null check (kind in ('birth_certificate', 'previous_report', 'medical', 'photo', 'other')),
  file_name     text not null,
  content_type  text not null,
  size          int  not null check (size > 0),
  storage_key   text not null,
  uploaded_by   uuid,
  created_at    timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, student_id) references app.student (tenant_id, id) on delete cascade,
  foreign key (tenant_id, school_id) references app.school (tenant_id, id)
);
create index student_document_student_idx on app.student_document (tenant_id, student_id);

/* ---------- Examinations ---------- */

-- Bands are ordered by min descending; the first band whose min is not above the total gives the grade.
create table app.grading_scheme (
  tenant_id  uuid not null references cp.tenant (id),
  id         uuid not null default gen_random_uuid(),
  school_id  uuid not null,
  name       text not null,
  bands      jsonb not null,
  primary key (tenant_id, id),
  foreign key (tenant_id, school_id) references app.school (tenant_id, id),
  unique (tenant_id, school_id, name)
);

create table app.exam (
  tenant_id     uuid not null references cp.tenant (id),
  id            uuid not null default gen_random_uuid(),
  school_id     uuid not null,
  session_id    uuid not null,
  term_id       uuid not null,
  name          text not null,
  ca_weight     int not null check (ca_weight between 0 and 100),
  exam_weight   int not null check (exam_weight between 0 and 100),
  check (ca_weight + exam_weight = 100),
  scheme_id     uuid not null,
  status        text not null default 'open' check (status in ('open', 'computed', 'published')),
  version       int not null default 0,          -- how many times results have been published
  computed_at   timestamptz,
  published_at  timestamptz,
  published_by  uuid,
  created_at    timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, school_id) references app.school (tenant_id, id),
  foreign key (tenant_id, session_id) references app.academic_session (tenant_id, id),
  foreign key (tenant_id, term_id) references app.term (tenant_id, id),
  foreign key (tenant_id, scheme_id) references app.grading_scheme (tenant_id, id),
  unique (tenant_id, school_id, term_id, name)
);

create table app.exam_score (
  tenant_id   uuid not null references cp.tenant (id),
  exam_id     uuid not null,
  student_id  uuid not null,
  subject_id  uuid not null,
  class_id    uuid not null,
  ca          numeric(5, 1),
  exam        numeric(5, 1),
  total       numeric(5, 1),   -- filled by computation
  grade       text,
  remark      text,
  entered_by  uuid,
  entered_at  timestamptz not null default now(),
  primary key (tenant_id, exam_id, student_id, subject_id),
  foreign key (tenant_id, exam_id) references app.exam (tenant_id, id) on delete cascade,
  foreign key (tenant_id, student_id) references app.student (tenant_id, id) on delete cascade,
  foreign key (tenant_id, subject_id) references app.subject (tenant_id, id),
  foreign key (tenant_id, class_id) references app.class (tenant_id, id)
);
create index exam_score_class_idx on app.exam_score (tenant_id, exam_id, class_id, subject_id);

-- One row per student per exam after computation: the report-card header numbers.
create table app.exam_summary (
  tenant_id   uuid not null references cp.tenant (id),
  exam_id     uuid not null,
  student_id  uuid not null,
  class_id    uuid not null,
  average     numeric(5, 1),
  position    int,
  class_size  int,
  subjects    int not null default 0,
  primary key (tenant_id, exam_id, student_id),
  foreign key (tenant_id, exam_id) references app.exam (tenant_id, id) on delete cascade,
  foreign key (tenant_id, student_id) references app.student (tenant_id, id) on delete cascade
);

/* ---------- In-app notifications, fed from the outbox ---------- */

create table app.notification (
  tenant_id   uuid not null references cp.tenant (id),
  id          uuid not null default gen_random_uuid(),
  user_id     uuid not null,
  kind        text not null,
  title       text not null,
  body        text not null,
  created_at  timestamptz not null default now(),
  read_at     timestamptz,
  primary key (tenant_id, id),
  foreign key (tenant_id, user_id) references app.user_account (tenant_id, id) on delete cascade
);
create index notification_user_idx on app.notification (tenant_id, user_id, created_at desc);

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
  app.period, app.schedule_entry, app.student_document, app.grading_scheme, app.exam, app.exam_score, app.exam_summary, app.notification
  to sms_app;

-- The outbox relay marks rows as published.
grant update (published_at) on app.outbox to sms_app;
