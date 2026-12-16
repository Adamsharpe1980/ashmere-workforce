-- Stage 4: people management. Probation, supervision and appraisals (with agreed actions), staff compliance records
-- (DBS, right to work, registrations), policies and sign-off, recruitment and new starters.
-- No Ashmere policy is assumed: probation length, supervision and appraisal frequency, check renewal periods,
-- sign-off deadlines and recruitment stages that need owner decisions are entered per record or held as example settings.

-- Probation, supervision and appraisals --------------------------------------------------------
CREATE TABLE probation (
  id               serial PRIMARY KEY,
  employee_id      int NOT NULL REFERENCES employee(id),
  start_date       date NOT NULL,
  planned_end_date date NOT NULL,          -- entered by HR or the manager; no length is assumed
  extended_to      date,
  status           text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','passed','not_passed','cancelled')),
  outcome_date     date,
  outcome_by       int REFERENCES user_account(id),
  outcome_by_name  text,
  outcome_note     text,
  created_by       int REFERENCES user_account(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (planned_end_date > start_date),
  CHECK (extended_to IS NULL OR extended_to > planned_end_date)
);
CREATE UNIQUE INDEX probation_one_live ON probation(employee_id) WHERE status = 'in_progress';

CREATE TABLE people_review (
  id                serial PRIMARY KEY,
  employee_id       int NOT NULL REFERENCES employee(id),
  kind              text NOT NULL CHECK (kind IN ('supervision','appraisal','probation_review')),
  probation_id      int REFERENCES probation(id),
  location_id       int NOT NULL REFERENCES location(id),
  meeting_date      date NOT NULL,
  conducted_by      int NOT NULL REFERENCES user_account(id),
  conducted_by_name text NOT NULL,
  summary           text NOT NULL DEFAULT '',   -- shared with the employee
  private_notes     text NOT NULL DEFAULT '',   -- managers and HR only
  next_due          date,                        -- entered; no frequency is assumed
  shared_at         timestamptz,
  acknowledged_at   timestamptz,
  employee_comment  text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX people_review_emp ON people_review(employee_id, kind, meeting_date DESC);

CREATE TABLE agreed_action (
  id          serial PRIMARY KEY,
  employee_id int NOT NULL REFERENCES employee(id),
  review_id   int REFERENCES people_review(id),
  description text NOT NULL,
  owner_kind  text NOT NULL DEFAULT 'employee' CHECK (owner_kind IN ('employee','manager')),
  due_date    date,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','cancelled')),
  done_at     timestamptz,
  done_by     int REFERENCES user_account(id),
  created_by  int REFERENCES user_account(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agreed_action_emp ON agreed_action(employee_id, status);

-- Staff compliance records --------------------------------------------------------------------
CREATE TABLE compliance_type (
  code             text PRIMARY KEY,
  name             text NOT NULL,
  description      text NOT NULL DEFAULT '',
  has_reference    boolean NOT NULL DEFAULT true,   -- e.g. a certificate or share-code number (HR only)
  is_example       boolean NOT NULL DEFAULT true,
  active           boolean NOT NULL DEFAULT true,
  sort_order       int NOT NULL DEFAULT 0
);
CREATE TABLE compliance_requirement (
  id          serial PRIMARY KEY,
  type_code   text NOT NULL REFERENCES compliance_type(code),
  job_role_id int NOT NULL REFERENCES job_role(id),
  is_example  boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  ended_at    timestamptz
);
CREATE UNIQUE INDEX compliance_requirement_live ON compliance_requirement(type_code, job_role_id) WHERE ended_at IS NULL;
CREATE TABLE compliance_record (
  id              serial PRIMARY KEY,
  employee_id     int NOT NULL REFERENCES employee(id),
  type_code       text NOT NULL REFERENCES compliance_type(code),
  checked_on      date NOT NULL,
  expires_on      date,      -- as on the document, if any (for example a visa end date)
  review_due      date,      -- entered by HR; no recheck interval is assumed
  reference       text NOT NULL DEFAULT '',   -- HR only
  hr_notes        text NOT NULL DEFAULT '',   -- HR only
  outcome         text NOT NULL DEFAULT 'satisfactory' CHECK (outcome IN ('satisfactory','pending','needs_hr_review')),
  document_id     int REFERENCES employee_document(id),
  status          text NOT NULL DEFAULT 'current' CHECK (status IN ('current','superseded','withdrawn')),
  checked_by      int REFERENCES user_account(id),
  checked_by_name text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX compliance_record_emp ON compliance_record(employee_id, type_code, status);

-- Policies and sign-off -----------------------------------------------------------------------
CREATE TABLE policy (
  id          serial PRIMARY KEY,
  code        text NOT NULL UNIQUE,
  title       text NOT NULL,
  category    text NOT NULL DEFAULT '',
  is_example  boolean NOT NULL DEFAULT true,
  active      boolean NOT NULL DEFAULT true,
  created_by  int REFERENCES user_account(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE policy_audience (
  policy_id   int NOT NULL REFERENCES policy(id),
  job_role_id int NOT NULL REFERENCES job_role(id),
  PRIMARY KEY (policy_id, job_role_id)
);   -- no rows = everyone
CREATE TABLE policy_version (
  id              serial PRIMARY KEY,
  policy_id       int NOT NULL REFERENCES policy(id),
  version_label   text NOT NULL,
  effective_date  date NOT NULL,
  body            text NOT NULL DEFAULT '',
  document_name   text,
  document_mime   text,
  document        bytea,
  change_summary  text NOT NULL DEFAULT '',
  requires_signoff boolean NOT NULL DEFAULT true,
  signoff_due     date,         -- entered when publishing; no deadline is assumed
  published_at    timestamptz,
  published_by    int REFERENCES user_account(id),
  published_by_name text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (policy_id, version_label)
);
CREATE TABLE policy_acknowledgement (
  id              serial PRIMARY KEY,
  version_id      int NOT NULL REFERENCES policy_version(id),
  employee_id     int NOT NULL REFERENCES employee(id),
  acknowledged_at timestamptz NOT NULL DEFAULT now(),
  user_id         int REFERENCES user_account(id),
  UNIQUE (version_id, employee_id)
);

-- Recruitment and new starters ----------------------------------------------------------------
CREATE TABLE vacancy (
  id              serial PRIMARY KEY,
  title           text NOT NULL,
  job_role_id     int NOT NULL REFERENCES job_role(id),
  location_id     int NOT NULL REFERENCES location(id),
  contract_type   text NOT NULL DEFAULT 'contracted' CHECK (contract_type IN ('contracted','bank')),
  minutes_week    int,
  positions       int NOT NULL DEFAULT 1 CHECK (positions BETWEEN 1 AND 50),
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('draft','open','on_hold','closed','filled')),
  closes_on       date,
  notes           text NOT NULL DEFAULT '',
  created_by      int REFERENCES user_account(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE candidate (
  id           serial PRIMARY KEY,
  vacancy_id   int NOT NULL REFERENCES vacancy(id),
  first_name   text NOT NULL,
  last_name    text NOT NULL,
  email        text NOT NULL,
  phone        text NOT NULL DEFAULT '',
  source       text NOT NULL DEFAULT '',
  stage        text NOT NULL DEFAULT 'applied' CHECK (stage IN ('applied','shortlisted','interview','offered','accepted','started','rejected','withdrawn')),
  interview_at timestamptz,
  employee_id  int REFERENCES employee(id),   -- set when the new starter record is created
  created_by   int REFERENCES user_account(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE candidate_event (
  id           serial PRIMARY KEY,
  candidate_id int NOT NULL REFERENCES candidate(id),
  kind         text NOT NULL CHECK (kind IN ('stage','note','interview')),
  from_stage   text,
  to_stage     text,
  detail       text NOT NULL DEFAULT '',
  by_user      int REFERENCES user_account(id),
  by_name      text NOT NULL,
  at           timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE onboarding_template_item (
  id          serial PRIMARY KEY,
  label       text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('compliance','sign_in','policies','training','other')),
  ref         text,                      -- compliance type code for kind=compliance
  before_first_shift boolean NOT NULL DEFAULT false,
  is_example  boolean NOT NULL DEFAULT true,
  active      boolean NOT NULL DEFAULT true,
  sort_order  int NOT NULL DEFAULT 0
);
CREATE TABLE onboarding_task (
  id           serial PRIMARY KEY,
  employee_id  int NOT NULL REFERENCES employee(id),
  template_id  int REFERENCES onboarding_template_item(id),
  label        text NOT NULL,
  kind         text NOT NULL,
  ref          text,
  before_first_shift boolean NOT NULL DEFAULT false,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','not_needed')),
  done_by      int REFERENCES user_account(id),
  done_by_name text,
  done_at      timestamptz,
  note         text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX onboarding_task_emp ON onboarding_task(employee_id);
