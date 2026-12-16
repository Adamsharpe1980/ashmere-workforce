-- Stage 3: HR programme. Attendance (clocking), absence management, holiday management, training and competency.
-- Planned rota hours stay in `shift`; actual attendance is kept separately here and never overwrites the rota.

-- Attendance --------------------------------------------------------------------------------
CREATE TABLE attendance_record (
  id                    serial PRIMARY KEY,
  employee_id           int NOT NULL REFERENCES employee(id),
  shift_id              int REFERENCES shift(id),            -- NULL = clocked in with no published shift (needs review)
  location_id           int NOT NULL REFERENCES location(id),
  work_date             date NOT NULL,
  clock_in_at           timestamptz NOT NULL,
  clock_out_at          timestamptz,
  clock_in_by           int REFERENCES user_account(id),
  clock_out_by          int REFERENCES user_account(id),
  source                text NOT NULL DEFAULT 'staff_app' CHECK (source IN ('staff_app','manager','correction')),
  planned_start_at      timestamptz,
  planned_end_at        timestamptz,
  planned_paid_minutes  int,
  unpaid_break_minutes  int NOT NULL DEFAULT 0,
  exceptions            text[] NOT NULL DEFAULT '{}',        -- late, early_leave, missing_clock_out, no_shift, extra_time
  minutes_late          int NOT NULL DEFAULT 0,
  minutes_early_leave   int NOT NULL DEFAULT 0,
  worked_minutes        int,                                  -- clock-out minus clock-in minus unpaid break
  extra_minutes         int NOT NULL DEFAULT 0,               -- worked beyond planned paid minutes
  extra_label           text CHECK (extra_label IN ('additional','overtime')),
  status                text NOT NULL DEFAULT 'open' CHECK (status IN ('open','complete','needs_review','approved','queried')),
  extra_decision        text CHECK (extra_decision IN ('accepted','not_accepted')),
  approved_paid_minutes int,
  reviewed_by           int REFERENCES user_account(id),
  reviewed_at           timestamptz,
  review_note           text,
  missing_alert_sent_at timestamptz,
  note                  text NOT NULL DEFAULT '',
  created_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (clock_out_at IS NULL OR clock_out_at > clock_in_at)
);
CREATE UNIQUE INDEX attendance_one_open ON attendance_record(employee_id) WHERE clock_out_at IS NULL;
CREATE UNIQUE INDEX attendance_one_per_shift ON attendance_record(shift_id) WHERE shift_id IS NOT NULL;
CREATE INDEX attendance_home_date ON attendance_record(location_id, work_date);

CREATE TABLE attendance_correction (
  id               serial PRIMARY KEY,
  employee_id      int NOT NULL REFERENCES employee(id),
  attendance_id    int REFERENCES attendance_record(id),
  shift_id         int REFERENCES shift(id),
  requested_in_at  timestamptz,
  requested_out_at timestamptz,
  reason           text NOT NULL,
  status           text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','declined','withdrawn')),
  requested_by     int REFERENCES user_account(id),
  requested_at     timestamptz NOT NULL DEFAULT now(),
  decided_by       int REFERENCES user_account(id),
  decided_at       timestamptz,
  decision_note    text,
  CHECK (attendance_id IS NOT NULL OR shift_id IS NOT NULL),
  CHECK (requested_out_at IS NULL OR requested_in_at IS NULL OR requested_out_at > requested_in_at)
);

-- Absence management ------------------------------------------------------------------------
CREATE TABLE absence_type (
  code                 text PRIMARY KEY,
  name                 text NOT NULL,
  is_sickness          boolean NOT NULL DEFAULT false,
  needs_return_to_work boolean NOT NULL DEFAULT false,
  is_example           boolean NOT NULL DEFAULT true,
  sort_order           int NOT NULL DEFAULT 0,
  active               boolean NOT NULL DEFAULT true
);
INSERT INTO absence_type (code, name, is_sickness, needs_return_to_work, is_example, sort_order) VALUES
  ('sickness', 'Sickness', true, true, true, 1);

ALTER TABLE absence DROP CONSTRAINT IF EXISTS absence_kind_check;
ALTER TABLE absence ADD CONSTRAINT absence_kind_fk FOREIGN KEY (kind) REFERENCES absence_type(code);
ALTER TABLE absence
  ADD COLUMN status              text NOT NULL DEFAULT 'closed' CHECK (status IN ('open','closed','cancelled')),
  ADD COLUMN expected_return_date date,
  ADD COLUMN actual_return_date  date,
  ADD COLUMN source              text NOT NULL DEFAULT 'manager' CHECK (source IN ('manager','staff_app')),
  ADD COLUMN sickness_report_id  int REFERENCES sickness_report(id),
  ADD COLUMN closed_by           int REFERENCES user_account(id),
  ADD COLUMN closed_at           timestamptz,
  ADD COLUMN updated_at          timestamptz NOT NULL DEFAULT now();
UPDATE absence SET status = CASE WHEN end_date >= CURRENT_DATE THEN 'open' ELSE 'closed' END,
  actual_return_date = CASE WHEN end_date < CURRENT_DATE THEN end_date + 1 END;

CREATE TABLE return_to_work (
  absence_id        int PRIMARY KEY REFERENCES absence(id),
  meeting_date      date NOT NULL,
  conducted_by      int NOT NULL REFERENCES user_account(id),
  conducted_by_name text NOT NULL,
  fit_to_return     text NOT NULL CHECK (fit_to_return IN ('yes','yes_with_adjustments','not_yet')),
  adjustments       text NOT NULL DEFAULT '',   -- operational wording, seen by managers
  notes             text NOT NULL DEFAULT '',   -- operational wording, seen by managers
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE return_to_work_confidential (
  absence_id int PRIMARY KEY REFERENCES return_to_work(absence_id),
  detail     text NOT NULL
);

ALTER TABLE employee_document ADD COLUMN absence_id int REFERENCES absence(id);

-- Holiday management ------------------------------------------------------------------------
ALTER TABLE leave_request DROP CONSTRAINT IF EXISTS leave_request_status_check;
ALTER TABLE leave_request ADD CONSTRAINT leave_request_status_check CHECK (status IN ('requested','approved','declined','cancelled','cancellation_requested'));
ALTER TABLE leave_request
  ADD COLUMN cancel_reason        text,
  ADD COLUMN cancel_requested_at  timestamptz,
  ADD COLUMN cancel_decided_by    int REFERENCES user_account(id),
  ADD COLUMN cancel_decided_at    timestamptz,
  ADD COLUMN cancel_decision_note text;

CREATE TABLE leave_carry_over (
  id          serial PRIMARY KEY,
  employee_id int NOT NULL REFERENCES employee(id),
  year_start  date NOT NULL,       -- the leave year the hours are carried INTO
  minutes     int NOT NULL,        -- may be negative (hours borrowed), as entered by HR
  note        text NOT NULL DEFAULT '',
  set_by      int REFERENCES user_account(id),
  set_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (employee_id, year_start)
);

-- Training and competency -------------------------------------------------------------------
CREATE TABLE training_course (
  id                serial PRIMARY KEY,
  code              text NOT NULL UNIQUE,
  name              text NOT NULL,
  description       text NOT NULL DEFAULT '',
  category          text NOT NULL DEFAULT '',
  delivery          text NOT NULL DEFAULT 'not_set' CHECK (delivery IN ('not_set','classroom','online','practical','mixed')),
  renewal_months    int CHECK (renewal_months IS NULL OR renewal_months BETWEEN 1 AND 120),  -- NULL = not set by Ashmere
  renewal_confirmed boolean NOT NULL DEFAULT false,
  evidence_required boolean NOT NULL DEFAULT true,
  duty_tag          text,          -- links the course to a rota duty (e.g. "Medication administration")
  is_example        boolean NOT NULL DEFAULT true,
  active            boolean NOT NULL DEFAULT true,
  sort_order        int NOT NULL DEFAULT 0,
  updated_by        int REFERENCES user_account(id),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE training_requirement (
  id          serial PRIMARY KEY,
  course_id   int NOT NULL REFERENCES training_course(id),
  job_role_id int NOT NULL REFERENCES job_role(id),
  level       text NOT NULL DEFAULT 'required' CHECK (level IN ('required','recommended')),
  is_example  boolean NOT NULL DEFAULT true,
  note        text NOT NULL DEFAULT '',
  created_by  int REFERENCES user_account(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  ended_at    timestamptz,
  ended_by    int REFERENCES user_account(id)
);
CREATE UNIQUE INDEX training_requirement_live ON training_requirement(course_id, job_role_id) WHERE ended_at IS NULL;

CREATE TABLE training_record (
  id                   serial PRIMARY KEY,
  employee_id          int NOT NULL REFERENCES employee(id),
  course_id            int NOT NULL REFERENCES training_course(id),
  completed_on         date NOT NULL,
  expires_on           date,                    -- from the course renewal interval if set, or as entered; NULL = no expiry recorded
  provider             text NOT NULL DEFAULT '',
  certificate_document_id int REFERENCES employee_document(id),
  status               text NOT NULL DEFAULT 'awaiting_verification' CHECK (status IN ('awaiting_verification','verified','rejected')),
  submitted_via        text NOT NULL CHECK (submitted_via IN ('staff_app','management')),
  submitted_by         int REFERENCES user_account(id),
  submitted_at         timestamptz NOT NULL DEFAULT now(),
  verified_by          int REFERENCES user_account(id),
  verified_by_name     text,
  verified_at          timestamptz,
  verification_note    text,
  CHECK (expires_on IS NULL OR expires_on > completed_on)
);
CREATE INDEX training_record_emp ON training_record(employee_id, course_id);

CREATE TABLE competency (
  id          serial PRIMARY KEY,
  code        text NOT NULL UNIQUE,
  name        text NOT NULL,
  description text NOT NULL DEFAULT '',
  duty_tag    text,
  is_example  boolean NOT NULL DEFAULT true,
  active      boolean NOT NULL DEFAULT true,
  sort_order  int NOT NULL DEFAULT 0
);
CREATE TABLE competency_requirement (
  id            serial PRIMARY KEY,
  competency_id int NOT NULL REFERENCES competency(id),
  job_role_id   int NOT NULL REFERENCES job_role(id),
  is_example    boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  ended_at      timestamptz
);
CREATE UNIQUE INDEX competency_requirement_live ON competency_requirement(competency_id, job_role_id) WHERE ended_at IS NULL;
CREATE TABLE competency_assessment (
  id            serial PRIMARY KEY,
  employee_id   int NOT NULL REFERENCES employee(id),
  competency_id int NOT NULL REFERENCES competency(id),
  assessed_on   date NOT NULL,
  assessor_id   int NOT NULL REFERENCES user_account(id),
  assessor_name text NOT NULL,
  outcome       text NOT NULL CHECK (outcome IN ('competent','not_yet_competent')),
  review_due    date,                -- entered by the assessor; no interval is assumed
  notes         text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX competency_assessment_emp ON competency_assessment(employee_id, competency_id);
