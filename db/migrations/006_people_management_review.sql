-- Stage 4 review (owner feedback 16 Dec 2026):
-- 1. A third level of meeting note: HR confidential notes, behind their own permission (review.confidential).
-- 2. The recruitment administrator is granted per home instead of organisation-wide, and no longer sees staff check status.
-- Example flags on settings, check types, policies, courses and competencies are now cleared only by an explicit approval.
ALTER TABLE people_review ADD COLUMN hr_confidential_notes text NOT NULL DEFAULT '';
ALTER TABLE setting ADD COLUMN approved_by int REFERENCES user_account(id);
ALTER TABLE setting ADD COLUMN approved_at timestamptz;
UPDATE app_role SET default_scope='home' WHERE code='RECRUITER';
DELETE FROM role_permission WHERE role_code='RECRUITER' AND permission_code='compliance.view';
