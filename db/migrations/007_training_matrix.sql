-- Training matrix and tracker, from the owner's "Course, Role, Cost" spreadsheet (17 Dec 2026).

-- Course length (for planning and the cost estimate) and where a course's settings came from
ALTER TABLE training_course ADD COLUMN duration_minutes int CHECK (duration_minutes IS NULL OR duration_minutes BETWEEN 1 AND 6000);
ALTER TABLE training_course ADD COLUMN source text NOT NULL DEFAULT '';
ALTER TABLE training_course ADD COLUMN source_note text NOT NULL DEFAULT '';

-- Hourly rates used to estimate the cost of paid training time. Seen only with training.cost.
CREATE TABLE training_rate (
  code        text PRIMARY KEY,
  name        text NOT NULL,
  hourly_rate numeric(8,2) CHECK (hourly_rate IS NULL OR hourly_rate >= 0),   -- NULL = not given
  sort_order  int NOT NULL DEFAULT 0,
  source      text NOT NULL DEFAULT '',
  updated_by  int REFERENCES user_account(id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- The training sheet's role group for each job role (display), and the rate used for its cost estimate
ALTER TABLE job_role ADD COLUMN training_group text;
ALTER TABLE job_role ADD COLUMN training_rate_code text REFERENCES training_rate(code);
