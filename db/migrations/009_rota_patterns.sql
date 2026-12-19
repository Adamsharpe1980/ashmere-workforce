-- Saved rota patterns: a week (or a repeating run of weeks) of shifts saved by name and applied to later weeks.
CREATE TABLE rota_pattern (
  id           serial PRIMARY KEY,
  location_id  int NOT NULL REFERENCES location(id),
  name         text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  description  text NOT NULL DEFAULT '',
  weeks        int NOT NULL CHECK (weeks BETWEEN 1 AND 8),
  sections     text[] NOT NULL,
  with_people  boolean NOT NULL,
  source_from  date NOT NULL,              -- the first Monday it was saved from
  created_by   int NOT NULL REFERENCES user_account(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  archived_by  int REFERENCES user_account(id),
  archived_at  timestamptz
);
CREATE UNIQUE INDEX rota_pattern_name ON rota_pattern(location_id, lower(name)) WHERE archived_at IS NULL;

CREATE TABLE rota_pattern_shift (
  id                   serial PRIMARY KEY,
  pattern_id           int NOT NULL REFERENCES rota_pattern(id),
  week_index           int NOT NULL CHECK (week_index >= 0 AND week_index < 8),
  weekday              int NOT NULL CHECK (weekday BETWEEN 1 AND 7),   -- 1 = Monday
  rota_section         text NOT NULL REFERENCES rota_section(code),
  shift_type_id        int REFERENCES shift_type(id),
  start_time           text NOT NULL,
  end_time             text NOT NULL,
  handover_minutes     int NOT NULL DEFAULT 0,
  paid_break_minutes   int NOT NULL DEFAULT 0,
  unpaid_break_minutes int NOT NULL DEFAULT 0,
  role_group           text NOT NULL REFERENCES role_group(code),
  duty_tags            text[] NOT NULL DEFAULT '{}',
  employee_id          int REFERENCES employee(id),
  notes                text NOT NULL DEFAULT ''
);
CREATE INDEX rota_pattern_shift_pattern ON rota_pattern_shift(pattern_id, week_index, weekday);
