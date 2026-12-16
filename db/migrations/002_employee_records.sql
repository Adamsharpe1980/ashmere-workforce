-- Ashmere Workforce: Employee Records and Staff App (stage 2). Fictional data only.
-- One employee record per person across the organisation; homes are linked by authorisation, never by copying the record.

-- Employment status and personal details ---------------------------------------------
ALTER TABLE employee
  ADD COLUMN preferred_name     text,
  ADD COLUMN employment_status  text NOT NULL DEFAULT 'active' CHECK (employment_status IN ('active','not_working','left')),
  ADD COLUMN end_date           date,                -- leaving date, when known
  ADD COLUMN personal_email     text,
  ADD COLUMN address_line1      text,
  ADD COLUMN address_line2      text,
  ADD COLUMN town               text,
  ADD COLUMN postcode           text,
  ADD CONSTRAINT employee_end_after_start CHECK (end_date IS NULL OR end_date >= start_date);
-- is_active stays as the rota's quick "can be rostered" flag and is kept in step with employment_status by the application.
COMMENT ON COLUMN employee.email IS 'Work email (also the Staff App sign-in)';
COMMENT ON COLUMN employee.phone IS 'Mobile phone';

CREATE TABLE emergency_contact (
  id            serial PRIMARY KEY,
  employee_id   int NOT NULL REFERENCES employee(id),
  name          text NOT NULL,
  relationship  text NOT NULL DEFAULT '',
  phone         text NOT NULL,
  alt_phone     text,
  priority      int NOT NULL DEFAULT 1,
  updated_by    int REFERENCES user_account(id),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  removed_at    timestamptz
);
CREATE INDEX emergency_contact_emp ON emergency_contact(employee_id) WHERE removed_at IS NULL;

-- Employment history: one row per change to job, home, hours, contract or status, with the date it takes effect
CREATE TABLE employment_history (
  id               serial PRIMARY KEY,
  employee_id      int NOT NULL REFERENCES employee(id),
  effective_date   date NOT NULL,
  change_type      text NOT NULL CHECK (change_type IN ('started','job','base_home','hours','contract','status','left','returned')),
  summary          text NOT NULL,
  before           jsonb,
  after            jsonb,
  reason           text,
  recorded_by      int REFERENCES user_account(id),
  recorded_by_name text NOT NULL,
  recorded_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX employment_history_emp ON employment_history(employee_id, effective_date DESC);

-- Availability: the days and times a person says they can work (used as a rota warning, never a block) ----------
CREATE TABLE availability (
  employee_id  int NOT NULL REFERENCES employee(id),
  weekday      int NOT NULL CHECK (weekday BETWEEN 1 AND 7),       -- 1 = Monday
  state        text NOT NULL CHECK (state IN ('available','unavailable','limited')),
  earliest     text,                                               -- for 'limited'
  latest       text,
  note         text NOT NULL DEFAULT '',
  updated_by   int REFERENCES user_account(id),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (employee_id, weekday),
  CHECK (state <> 'limited' OR (earliest IS NOT NULL AND latest IS NOT NULL AND earliest < latest))
);

-- Holiday: structure only. Entitlements are entered by HR; none are assumed. --------------
CREATE TABLE leave_entitlement (
  id                  serial PRIMARY KEY,
  employee_id         int NOT NULL REFERENCES employee(id),
  year_start          date NOT NULL,
  entitlement_minutes int,                 -- NULL = not set
  note                text NOT NULL DEFAULT '',
  set_by              int REFERENCES user_account(id),
  set_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (employee_id, year_start)
);
CREATE TABLE leave_request (
  id             serial PRIMARY KEY,
  employee_id    int NOT NULL REFERENCES employee(id),
  start_date     date NOT NULL,
  end_date       date NOT NULL,
  minutes        int NOT NULL CHECK (minutes >= 0),   -- hours of holiday requested, as entered
  note           text NOT NULL DEFAULT '',
  status         text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','declined','cancelled')),
  requested_by   int REFERENCES user_account(id),
  requested_at   timestamptz NOT NULL DEFAULT now(),
  decided_by     int REFERENCES user_account(id),
  decided_at     timestamptz,
  decision_note  text,
  CHECK (end_date >= start_date)
);
CREATE INDEX leave_request_emp ON leave_request(employee_id, start_date);

-- Sickness reported by staff in the Staff App; a manager then records the absence -------------
CREATE TABLE sickness_report (
  id               serial PRIMARY KEY,
  employee_id      int NOT NULL REFERENCES employee(id),
  first_day        date NOT NULL,
  expected_return  date,
  message          text NOT NULL DEFAULT '',
  status           text NOT NULL DEFAULT 'reported' CHECK (status IN ('reported','recorded','closed','withdrawn')),
  absence_id       int REFERENCES absence(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  handled_by       int REFERENCES user_account(id),
  handled_at       timestamptz,
  handled_note     text,
  CHECK (expected_return IS NULL OR expected_return >= first_day)
);

-- Documents -------------------------------------------------------------------------
CREATE TABLE document_category (
  code                  text PRIMARY KEY,
  name                  text NOT NULL,
  default_access        text NOT NULL CHECK (default_access IN ('employee','managers','hr')),
  sort_order            int NOT NULL DEFAULT 0
);
CREATE TABLE employee_document (
  id                   serial PRIMARY KEY,
  employee_id          int NOT NULL REFERENCES employee(id),
  category             text NOT NULL REFERENCES document_category(code),
  title                text NOT NULL,
  file_name            text NOT NULL,
  mime_type            text NOT NULL CHECK (mime_type IN ('application/pdf','image/png','image/jpeg')),
  size_bytes           int NOT NULL CHECK (size_bytes > 0),
  sha256               text NOT NULL,
  content              bytea NOT NULL,
  -- employee: the person, their managers and HR. managers: managers and HR. hr: HR only.
  access               text NOT NULL CHECK (access IN ('employee','managers','hr')),
  expires_on           date,
  uploaded_by          int REFERENCES user_account(id),
  uploaded_by_name     text NOT NULL,
  uploaded_at          timestamptz NOT NULL DEFAULT now(),
  removed_by           int REFERENCES user_account(id),
  removed_at           timestamptz,
  removed_reason       text
);
CREATE INDEX employee_document_emp ON employee_document(employee_id) WHERE removed_at IS NULL;

-- Sign-in setup: individual accounts are activated by the person with a one-time code ---------
ALTER TABLE user_account
  ADD COLUMN must_set_password     boolean NOT NULL DEFAULT false,
  ADD COLUMN setup_code_hash       text,
  ADD COLUMN setup_code_expires_at timestamptz,
  ADD COLUMN password_changed_at   timestamptz;

-- Notifications: one delivery record per channel, so push or email can be added later -------------
CREATE TABLE notification_delivery (
  id               serial PRIMARY KEY,
  notification_id  int NOT NULL REFERENCES notification(id),
  channel          text NOT NULL CHECK (channel IN ('in_app','push','email','sms')),
  status           text NOT NULL CHECK (status IN ('delivered','pending','sent','failed','skipped')),
  attempts         int NOT NULL DEFAULT 0,
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (notification_id, channel)
);
CREATE INDEX notification_delivery_pending ON notification_delivery(channel, created_at) WHERE status = 'pending';
-- Existing notifications were all delivered in the app
INSERT INTO notification_delivery (notification_id, channel, status) SELECT id, 'in_app', 'delivered' FROM notification;
