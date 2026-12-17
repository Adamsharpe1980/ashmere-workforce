-- Payroll: rota approval and Sage 50 export preparation (owner's payroll specification, 17 Dec 2026).
-- Ashmere Workforce prepares and checks hours from the approved rota. It does not calculate pay and does not
-- connect to Sage. Planned rota hours stay the source; attendance only raises differences for review.

-- Payroll reference used by Sage 50. Format not yet confirmed by Ashmere; fictional values only.
ALTER TABLE employee ADD COLUMN payroll_reference text;
CREATE UNIQUE INDEX employee_payroll_reference_uq ON employee (payroll_reference) WHERE payroll_reference IS NOT NULL;

-- Pay categories that hours are separated into. The Sage pay element for each is blank until Ashmere confirms it.
CREATE TABLE payroll_pay_category (
  code           text PRIMARY KEY,
  name           text NOT NULL,
  description    text NOT NULL DEFAULT '',
  sage_reference text,                 -- Sage 50 pay element / column, NULL = not confirmed
  is_example     boolean NOT NULL DEFAULT true,
  sort_order     int NOT NULL DEFAULT 0,
  updated_by     int REFERENCES user_account(id),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- One row per payroll period (20th to 19th). Created when first opened.
CREATE TABLE payroll_period (
  id            serial PRIMARY KEY,
  start_date    date NOT NULL,
  cut_off       date NOT NULL UNIQUE,
  pay_date      date NOT NULL,
  label         text NOT NULL,
  ready_by      int REFERENCES user_account(id),
  ready_at      timestamptz,
  ready_note    text,
  locked_by     int REFERENCES user_account(id),
  locked_at     timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (cut_off > start_date)
);

-- A Home Manager's approval of one home's hours for one period. Never edited: withdrawing keeps the row.
CREATE TABLE payroll_home_approval (
  id              serial PRIMARY KEY,
  period_id       int NOT NULL REFERENCES payroll_period(id),
  location_id     int NOT NULL REFERENCES location(id),
  approved_by     int NOT NULL REFERENCES user_account(id),
  approved_by_name text NOT NULL,
  approved_at     timestamptz NOT NULL DEFAULT now(),
  rota_version    jsonb NOT NULL,      -- publications used, shift count and a fingerprint of the shifts
  comments        text NOT NULL DEFAULT '',
  exceptions      jsonb NOT NULL,      -- exceptions and how each was dealt with, as at approval
  lines           jsonb NOT NULL,      -- approved hours by employee and pay category, as at approval
  totals          jsonb NOT NULL,
  status          text NOT NULL DEFAULT 'approved' CHECK (status IN ('approved','withdrawn')),
  withdrawn_by    int REFERENCES user_account(id),
  withdrawn_at    timestamptz,
  withdrawn_reason text
);
CREATE UNIQUE INDEX payroll_home_approval_current ON payroll_home_approval (period_id, location_id) WHERE status = 'approved';

-- How a manager dealt with a payroll exception. Exceptions themselves are worked out from the records each time.
CREATE TABLE payroll_exception_note (
  id           serial PRIMARY KEY,
  period_id    int NOT NULL REFERENCES payroll_period(id),
  location_id  int NOT NULL REFERENCES location(id),
  exception_key text NOT NULL,
  outcome      text NOT NULL CHECK (outcome IN ('rota_hours_stand','adjustment_added','not_paid','acknowledged')),
  note         text NOT NULL,
  noted_by     int NOT NULL REFERENCES user_account(id),
  noted_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (period_id, location_id, exception_key)
);

-- Authorised adjustments, kept apart from the rota. Before the period is locked they form part of a home's approval;
-- after it is locked they are corrections and go into a revised export. Never deleted: a mistake is voided.
CREATE TABLE payroll_adjustment (
  id            serial PRIMARY KEY,
  period_id     int NOT NULL REFERENCES payroll_period(id),
  location_id   int NOT NULL REFERENCES location(id),
  employee_id   int NOT NULL REFERENCES employee(id),
  category      text NOT NULL REFERENCES payroll_pay_category(code),
  minutes       int NOT NULL CHECK (minutes <> 0 AND minutes BETWEEN -6000 AND 6000),
  reason        text NOT NULL,
  source_key    text,                  -- the exception it settles, if any
  after_lock    boolean NOT NULL DEFAULT false,
  created_by    int NOT NULL REFERENCES user_account(id),
  created_by_name text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  voided_by     int REFERENCES user_account(id),
  voided_at     timestamptz,
  void_reason   text
);

-- Every export generated, with an exact copy of the file. Revisions are kept; nothing is overwritten.
CREATE TABLE payroll_export (
  id             serial PRIMARY KEY,
  period_id      int NOT NULL REFERENCES payroll_period(id),
  revision       int NOT NULL,
  format         text NOT NULL,        -- 'provisional' until the Sage 50 import layout is confirmed
  file_name      text NOT NULL,
  file_content   text NOT NULL,
  file_sha256    text NOT NULL,
  exception_report text NOT NULL,
  employee_count int NOT NULL,
  total_minutes  int NOT NULL,
  summary        jsonb NOT NULL,
  override_reason text,
  overridden_checks jsonb,
  generated_by   int NOT NULL REFERENCES user_account(id),
  generated_by_name text NOT NULL,
  generated_at   timestamptz NOT NULL DEFAULT now(),
  status         text NOT NULL DEFAULT 'generated' CHECK (status IN ('generated','confirmed','superseded')),
  confirmed_by   int REFERENCES user_account(id),
  confirmed_at   timestamptz,
  confirm_note   text,
  UNIQUE (period_id, revision)
);
