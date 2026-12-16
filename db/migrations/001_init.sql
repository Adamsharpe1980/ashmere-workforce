-- Ashmere Workforce: rota prototype schema (PostgreSQL)
-- Fictional data only. Every change is written to audit_event in the same transaction.

CREATE TABLE location (
  id            serial PRIMARY KEY,
  code          text NOT NULL UNIQUE,
  name          text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('home','head_office')),
  -- Head Office sits inside Sutton Court for fire nominal purposes only
  fire_group_location_id int REFERENCES location(id),
  sort_order    int NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Rota sections are the units that are planned and published (Care, Kitchen, Housekeeping & Domestic)
CREATE TABLE rota_section (
  code       text PRIMARY KEY,
  name       text NOT NULL,
  sort_order int NOT NULL DEFAULT 0
);

CREATE TABLE department (
  id          serial PRIMARY KEY,
  code        text NOT NULL UNIQUE,
  name        text NOT NULL,
  rota_section text REFERENCES rota_section(code),  -- NULL = not on the shift rota (Maintenance, Head Office)
  sort_order  int NOT NULL DEFAULT 0
);

-- Role groups are what a shift position needs (Senior, Care, Chef, Kitchen Assistant, Housekeeping/Domestic)
CREATE TABLE role_group (
  code        text PRIMARY KEY,
  name        text NOT NULL,
  rota_section text REFERENCES rota_section(code),
  sort_order  int NOT NULL DEFAULT 0
);

CREATE TABLE job_role (
  id            serial PRIMARY KEY,
  code          text NOT NULL UNIQUE,
  name          text NOT NULL,
  department_id int NOT NULL REFERENCES department(id),
  role_group    text REFERENCES role_group(code),   -- the shift position this role fills by default
  is_management boolean NOT NULL DEFAULT false,
  sort_order    int NOT NULL DEFAULT 0
);

CREATE TABLE employee (
  id                 serial PRIMARY KEY,
  employee_no        text NOT NULL UNIQUE,
  first_name         text NOT NULL,
  last_name          text NOT NULL,
  email              text,
  phone              text,
  base_location_id   int NOT NULL REFERENCES location(id),
  job_role_id        int NOT NULL REFERENCES job_role(id),      -- substantive job title
  contract_type      text NOT NULL CHECK (contract_type IN ('contracted','bank')),
  contracted_minutes_week int NOT NULL DEFAULT 0,
  start_date         date NOT NULL,
  is_active          boolean NOT NULL DEFAULT true,
  is_fictional       boolean NOT NULL DEFAULT true CHECK (is_fictional),  -- prototype holds fictional people only
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

-- Additional authorised roles (e.g. Senior cover for Managers and Deputies)
CREATE TABLE employee_authorised_role (
  id           serial PRIMARY KEY,
  employee_id  int NOT NULL REFERENCES employee(id),
  role_group   text NOT NULL REFERENCES role_group(code),
  label        text NOT NULL,
  granted_by   int,   -- user_account id
  granted_at   timestamptz NOT NULL DEFAULT now(),
  withdrawn_by int,
  withdrawn_at timestamptz,
  note         text
);

-- Which homes each employee may work at, with history
CREATE TABLE employee_location_authorisation (
  id           serial PRIMARY KEY,
  employee_id  int NOT NULL REFERENCES employee(id),
  location_id  int NOT NULL REFERENCES location(id),
  granted_by   int,
  granted_by_name text NOT NULL,
  granted_at   timestamptz NOT NULL DEFAULT now(),
  withdrawn_by int,
  withdrawn_by_name text,
  withdrawn_at timestamptz,
  reason       text
);
CREATE UNIQUE INDEX one_live_location_auth ON employee_location_authorisation(employee_id, location_id) WHERE withdrawn_at IS NULL;

-- Individual working restrictions. Operational wording is visible to rota users;
-- the confidential reason is in restriction_confidential (HR only).
CREATE TABLE restriction (
  id            serial PRIMARY KEY,
  employee_id   int NOT NULL REFERENCES employee(id),
  kind          text NOT NULL CHECK (kind IN ('no_nights','no_days','max_hours','time_window','no_role','no_duty')),
  params        jsonb NOT NULL DEFAULT '{}'::jsonb,
  operational_text text NOT NULL,
  valid_from    date,
  valid_to      date,          -- set for temporary restrictions
  created_by    int,
  created_at    timestamptz NOT NULL DEFAULT now(),
  ended_by      int,
  ended_at      timestamptz
);
CREATE TABLE restriction_confidential (
  restriction_id int PRIMARY KEY REFERENCES restriction(id),
  reason         text NOT NULL
);

-- Access ---------------------------------------------------------------------------
CREATE TABLE user_account (
  id              serial PRIMARY KEY,
  email           text NOT NULL UNIQUE,
  display_name    text NOT NULL,
  password_hash   text NOT NULL,
  employee_id     int UNIQUE REFERENCES employee(id),
  home_location_id int REFERENCES location(id),
  is_active       boolean NOT NULL DEFAULT true,
  failed_attempts int NOT NULL DEFAULT 0,
  locked_until    timestamptz,
  last_login_at   timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE employee_authorised_role ADD FOREIGN KEY (granted_by) REFERENCES user_account(id);
ALTER TABLE employee_location_authorisation ADD FOREIGN KEY (granted_by) REFERENCES user_account(id);

CREATE TABLE permission (
  code        text PRIMARY KEY,
  name        text NOT NULL,
  description text NOT NULL,
  area        text NOT NULL,
  sort_order  int NOT NULL DEFAULT 0
);
CREATE TABLE app_role (
  code        text PRIMARY KEY,
  name        text NOT NULL,
  description text NOT NULL,
  default_scope text NOT NULL CHECK (default_scope IN ('home','organisation','self')),
  sort_order  int NOT NULL DEFAULT 0
);
CREATE TABLE role_permission (
  role_code       text NOT NULL REFERENCES app_role(code),
  permission_code text NOT NULL REFERENCES permission(code),
  PRIMARY KEY (role_code, permission_code)
);
-- location_id NULL = organisation-wide
CREATE TABLE user_role (
  id          serial PRIMARY KEY,
  user_id     int NOT NULL REFERENCES user_account(id),
  role_code   text NOT NULL REFERENCES app_role(code),
  location_id int REFERENCES location(id),
  granted_by  int REFERENCES user_account(id),
  granted_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE user_session (
  token_hash  text PRIMARY KEY,
  user_id     int NOT NULL REFERENCES user_account(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

-- Settings: confirmed values and clearly labelled examples ----------------------------
CREATE TABLE setting (
  key          text PRIMARY KEY,
  value        jsonb NOT NULL,
  label        text NOT NULL,
  description  text NOT NULL,
  is_example   boolean NOT NULL,   -- true = example value, not an Ashmere rule
  status_note  text NOT NULL DEFAULT '',
  updated_by   int REFERENCES user_account(id),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE bank_holiday (
  holiday_date date NOT NULL,
  region       text NOT NULL,
  name         text NOT NULL,
  PRIMARY KEY (holiday_date, region)
);

-- Rota set-up ------------------------------------------------------------------------
CREATE TABLE shift_type (
  id                   serial PRIMARY KEY,
  location_id          int NOT NULL REFERENCES location(id),
  rota_section         text NOT NULL REFERENCES rota_section(code),
  code                 text NOT NULL,
  name                 text NOT NULL,
  start_time           text NOT NULL CHECK (start_time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  end_time             text NOT NULL CHECK (end_time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  handover_minutes     int NOT NULL DEFAULT 0,
  paid_break_minutes   int NOT NULL DEFAULT 0,
  unpaid_break_minutes int NOT NULL DEFAULT 0,
  breaks_confirmed     boolean NOT NULL DEFAULT true,
  is_night             boolean NOT NULL DEFAULT false,
  default_role_groups  text[] NOT NULL DEFAULT '{}',
  colour               text NOT NULL DEFAULT '#0B4F57',
  sort_order           int NOT NULL DEFAULT 0,
  is_active            boolean NOT NULL DEFAULT true,
  UNIQUE (location_id, code)
);

-- Usual staffing pattern: a guide, never a mandatory minimum
CREATE TABLE staffing_guide (
  id            serial PRIMARY KEY,
  location_id   int NOT NULL REFERENCES location(id),
  shift_type_id int NOT NULL REFERENCES shift_type(id),
  role_group    text NOT NULL REFERENCES role_group(code),
  usual_count   int NOT NULL CHECK (usual_count >= 0),
  optional_count int NOT NULL DEFAULT 0 CHECK (optional_count >= 0),
  note          text NOT NULL DEFAULT '',
  UNIQUE (shift_type_id, role_group)
);

-- Rota ---------------------------------------------------------------------------------
CREATE TABLE publication (
  id           serial PRIMARY KEY,
  location_id  int NOT NULL REFERENCES location(id),
  rota_section text NOT NULL REFERENCES rota_section(code),
  date_from    date NOT NULL,
  date_to      date NOT NULL,
  published_by int NOT NULL REFERENCES user_account(id),
  published_at timestamptz NOT NULL DEFAULT now(),
  shift_count  int NOT NULL,
  snapshot     jsonb NOT NULL     -- frozen copy of the published shifts in the range
);

-- One row = one position on the rota (assigned or vacant)
CREATE TABLE shift (
  id                   serial PRIMARY KEY,
  location_id          int NOT NULL REFERENCES location(id),
  rota_section         text NOT NULL REFERENCES rota_section(code),
  shift_type_id        int REFERENCES shift_type(id),
  shift_date           date NOT NULL,      -- the date the shift starts (X7)
  start_time           text NOT NULL,
  end_time             text NOT NULL,
  start_at             timestamptz NOT NULL,
  end_at               timestamptz NOT NULL,
  handover_minutes     int NOT NULL DEFAULT 0,
  paid_break_minutes   int NOT NULL DEFAULT 0,
  unpaid_break_minutes int NOT NULL DEFAULT 0,
  role_group           text NOT NULL REFERENCES role_group(code),
  duty_tags            text[] NOT NULL DEFAULT '{}',
  employee_id          int REFERENCES employee(id),
  covering_label       text,               -- e.g. 'Covering Senior' when job title differs
  status               text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published')),
  publication_id       int REFERENCES publication(id),
  changed_after_publish boolean NOT NULL DEFAULT false,
  vacancy_reason       text,               -- e.g. 'sickness', 'help request', 'removed'
  vacated_employee_id  int REFERENCES employee(id),
  notes                text NOT NULL DEFAULT '',
  created_by           int REFERENCES user_account(id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  deleted_at           timestamptz,
  deleted_by           int REFERENCES user_account(id),
  CHECK (end_at > start_at)
);
CREATE INDEX shift_loc_date ON shift(location_id, shift_date) WHERE deleted_at IS NULL;
CREATE INDEX shift_emp ON shift(employee_id, start_at) WHERE deleted_at IS NULL;

-- Warning overrides and acknowledgements, with the reason given
CREATE TABLE shift_override (
  id          serial PRIMARY KEY,
  shift_id    int NOT NULL REFERENCES shift(id),
  employee_id int NOT NULL REFERENCES employee(id),
  check_code  text NOT NULL,
  message     text NOT NULL,
  reason      text NOT NULL,
  created_by  int NOT NULL REFERENCES user_account(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE staffing_variation (
  id            serial PRIMARY KEY,
  location_id   int NOT NULL REFERENCES location(id),
  shift_date    date NOT NULL,
  shift_type_id int NOT NULL REFERENCES shift_type(id),
  reason        text NOT NULL,
  recorded_by   int NOT NULL REFERENCES user_account(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (location_id, shift_date, shift_type_id)
);

-- Absence and cover ------------------------------------------------------------------
CREATE TABLE absence (
  id           serial PRIMARY KEY,
  employee_id  int NOT NULL REFERENCES employee(id),
  kind         text NOT NULL CHECK (kind IN ('sickness')),
  start_date   date NOT NULL,
  end_date     date NOT NULL,
  notes        text NOT NULL DEFAULT '',
  recorded_by  int NOT NULL REFERENCES user_account(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);
CREATE TABLE absence_confidential (
  absence_id int PRIMARY KEY REFERENCES absence(id),
  detail     text NOT NULL
);

CREATE TABLE cover_request (
  id          serial PRIMARY KEY,
  shift_id    int NOT NULL REFERENCES shift(id),
  audience    text NOT NULL CHECK (audience IN ('selected','suitable_group')),
  message     text NOT NULL DEFAULT '',
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open','filled','cancelled')),
  sent_by     int NOT NULL REFERENCES user_account(id),
  sent_at     timestamptz NOT NULL DEFAULT now(),
  help_request_id int,
  filled_employee_id int REFERENCES employee(id),
  decided_by  int REFERENCES user_account(id),
  decided_at  timestamptz
);
CREATE TABLE cover_target (
  cover_request_id int NOT NULL REFERENCES cover_request(id),
  employee_id      int NOT NULL REFERENCES employee(id),
  pay_label        text NOT NULL CHECK (pay_label IN ('additional','overtime')),
  PRIMARY KEY (cover_request_id, employee_id)
);
CREATE TABLE cover_response (
  id               serial PRIMARY KEY,
  cover_request_id int NOT NULL REFERENCES cover_request(id),
  employee_id      int NOT NULL REFERENCES employee(id),
  response         text NOT NULL CHECK (response IN ('volunteered','declined','withdrawn')),
  responded_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE swap_request (
  id                  serial PRIMARY KEY,
  requester_id        int NOT NULL REFERENCES employee(id),
  requester_shift_id  int NOT NULL REFERENCES shift(id),
  colleague_id        int NOT NULL REFERENCES employee(id),
  colleague_shift_id  int NOT NULL REFERENCES shift(id),
  note                text NOT NULL DEFAULT '',
  status              text NOT NULL CHECK (status IN ('awaiting_colleague','colleague_declined','awaiting_manager','approved','rejected','cancelled')),
  colleague_responded_at timestamptz,
  manager_id          int REFERENCES user_account(id),
  decided_at          timestamptz,
  decision_reason     text,
  checks              jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at          timestamptz NOT NULL DEFAULT now()
);

-- A request for help leaves the shift allocation in place
CREATE TABLE help_request (
  id          serial PRIMARY KEY,
  employee_id int NOT NULL REFERENCES employee(id),
  shift_id    int NOT NULL REFERENCES shift(id),
  message     text NOT NULL DEFAULT '',
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','withdrawn','declined')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  resolved_by int REFERENCES user_account(id),
  resolved_at timestamptz,
  resolution  text
);
ALTER TABLE cover_request ADD FOREIGN KEY (help_request_id) REFERENCES help_request(id);

-- Maintenance ------------------------------------------------------------------------
CREATE TABLE fixed_working_pattern (
  id          serial PRIMARY KEY,
  employee_id int NOT NULL REFERENCES employee(id),
  weekday     int NOT NULL CHECK (weekday BETWEEN 1 AND 7),  -- 1 = Monday
  start_time  text NOT NULL,
  end_time    text NOT NULL,
  unpaid_break_minutes int NOT NULL DEFAULT 0,
  UNIQUE (employee_id, weekday)
);
CREATE TABLE call_out (
  id              serial PRIMARY KEY,
  employee_id     int NOT NULL REFERENCES employee(id),
  location_id     int NOT NULL REFERENCES location(id),
  call_date       date NOT NULL,
  start_time      text NOT NULL,
  end_time        text NOT NULL,
  start_at        timestamptz NOT NULL,
  end_at          timestamptz NOT NULL,
  duration_minutes int NOT NULL,
  reason          text NOT NULL,
  authorised_by_name text NOT NULL,
  authorised_by_user int REFERENCES user_account(id),
  recorded_by     int NOT NULL REFERENCES user_account(id),
  payroll_status  text NOT NULL DEFAULT 'awaiting_review' CHECK (payroll_status IN ('awaiting_review','reviewed','queried')),
  reviewed_by     int REFERENCES user_account(id),
  reviewed_at     timestamptz,
  review_note     text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (end_at > start_at)
);

-- Hours: test actuals (planned and actual are always kept separate) ------------------
CREATE TABLE actual_time (
  shift_id        int PRIMARY KEY REFERENCES shift(id),
  employee_id     int NOT NULL REFERENCES employee(id),
  actual_start_at timestamptz NOT NULL,
  actual_end_at   timestamptz NOT NULL,
  unpaid_break_minutes int NOT NULL DEFAULT 0,
  entered_by      int NOT NULL REFERENCES user_account(id),
  entered_at      timestamptz NOT NULL DEFAULT now(),
  status          text NOT NULL DEFAULT 'awaiting_approval' CHECK (status IN ('matches','awaiting_approval','approved','queried')),
  decided_by      int REFERENCES user_account(id),
  decided_at      timestamptz,
  decision_note   text,
  CHECK (actual_end_at > actual_start_at)
);

-- Notifications (stored and shown in the app; no real email or SMS) -------------------
CREATE TABLE notification (
  id           serial PRIMARY KEY,
  user_id      int NOT NULL REFERENCES user_account(id),
  kind         text NOT NULL,
  title        text NOT NULL,
  body         text NOT NULL,
  payload      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  read_at      timestamptz
);
CREATE INDEX notification_user ON notification(user_id, created_at DESC);

-- Audit: append-only --------------------------------------------------------------------
CREATE TABLE audit_event (
  id          bigserial PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  user_id     int REFERENCES user_account(id),
  actor_name  text NOT NULL,
  action      text NOT NULL,
  entity_type text NOT NULL,
  entity_id   text,
  location_id int REFERENCES location(id),
  summary     text NOT NULL,
  before      jsonb,
  after       jsonb,
  reason      text
);
CREATE INDEX audit_when ON audit_event(occurred_at DESC);
CREATE INDEX audit_entity ON audit_event(entity_type, entity_id);

CREATE FUNCTION audit_event_is_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_event is append-only: % is not allowed', TG_OP;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER audit_no_update BEFORE UPDATE OR DELETE ON audit_event
  FOR EACH ROW EXECUTE FUNCTION audit_event_is_append_only();
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON audit_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit_event_is_append_only();
