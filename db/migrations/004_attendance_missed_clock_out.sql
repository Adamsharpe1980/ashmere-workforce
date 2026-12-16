-- A forgotten clock-out must not stop someone clocking in for their next shift.
-- When they clock in again, the old record is set aside (left_open_at) and stays flagged "missing clock-out"
-- until the person asks for a correction or a manager records the finish time. No finish time is guessed.
ALTER TABLE attendance_record ADD COLUMN left_open_at timestamptz;
DROP INDEX attendance_one_open;
CREATE UNIQUE INDEX attendance_one_open ON attendance_record(employee_id) WHERE clock_out_at IS NULL AND left_open_at IS NULL;
