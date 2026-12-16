# Stage 3: HR programme (attendance, absence, holiday, training)

Three HR workstreams built into the existing app, sharing one employee record across all three homes, the rota, the Staff App, permissions and the audit history. All data is fictional. Nothing is deployed and nothing connects to payroll.

**Training note:** the separate Training Matrix and Competency Management specification had not arrived when this was built. Training follows the master brief's training section. When the specification arrives, the training module will be checked against it and changed where it differs.

## What is built

### Attendance (clocking)
| Where | What |
|---|---|
| Staff App, Home | Clock-in card. You can clock in from 30 minutes before a published shift (an example setting). Without a shift you must give a reason, and the record is flagged. |
| Staff App, Clock in & out | The last four weeks of clock times, flags, the manager's decision, and corrections. Shows "shifts with no clock-in" so you can ask for a correction. |
| Management Website, HR → Attendance | Clock times against the published rota for one home and a date range. Totals: planned, worked, needing review, clocked in now, shifts with no clock-in. Correction requests. Review, and manager-entered times with a reason. |

- **Flags:** late, left early, extra time, no shift and missing clock-out. The thresholds are example settings.
- **Extra time:** labelled "overtime" or "additional" using the example overtime threshold. This is a label only. The manager accepts or does not accept the extra time. Pay treatment is not decided.
- **Missing clock-out:** a background check runs every minute. It alerts the person and the home's managers. If the person clocks in for their next shift, the old record is set aside and stays flagged. No finish time is ever guessed.
- **Planned and actual stay separate.** Attendance never changes the rota shift.
- **Who can review:** nobody reviews or corrects their own attendance. Every change is audited, with the original times kept.

### Absence
| Where | What |
|---|---|
| Staff App, Me → Sickness and absence | A report is recorded straight away as an absence. Shifts in those days that have not started are taken off the rota as sickness vacancies, and the managers of each affected home are told. The person can withdraw it until a manager changes it. Shows their absence history, with no confidential detail, and lets them send a fit note to HR. |
| HR → Absence | Every absence (sickness and example "other" types), with filters. Record an absence. Each record shows dates, expected and actual return, return-to-work and documents. |
| HR → Absence → Reports | Episodes, days and people by home, type and person. Also: off now, return-to-work due, past expected return, and long absences (example 28 days). Counts only: no trigger points or scores. |
| Employee profile → Absence | That person's history. |

- **Extending an absence** takes further shifts off the rota.
- **Recording the return** closes the absence.
- **Return-to-work:** meeting date and outcome. Adjustments are needed if the person is fit with adjustments. Nobody records their own return-to-work.
- **Confidential parts** are shown only to holders of `absence.confidential` (HR by default). These are the sickness reason, confidential return-to-work detail, and fit notes or medical documents (an HR-only "Fit notes and medical" category). Opening them is audited as `restricted.viewed`. Managers see only that a document exists.

### Holiday
| Where | What |
|---|---|
| Staff App, Me → Holiday | Entitlement, carry-over and balance. Request holiday. Booked and waiting requests. History. A request still waiting can be cancelled directly. **Approved holiday can only be cancelled by asking the manager**, and it stays booked until they agree. |
| HR → Holiday → Requests | New requests and cancellation requests. **Checks** shows overlapping holiday (same home and department, or the whole home, by setting) and every shift the person is on, with staffing against the usual guide. Approve or decline with reasons. Allow or refuse a cancellation with a reason. |
| HR → Holiday → Calendar | 28 days across homes, with home, department and employee filters. Shows approved, waiting and cancellation-asked holiday. Absence is shown, without reasons, to people who can see absence. |
| HR → Holiday → Entitlements & carry-over | Per person for the leave year: entitlement, carry-over, approved, waiting and remaining. HR enters the figures and every change is audited. |
| Weekly rota | A "Holiday" or "Holiday asked" marker in the person's row. |

- **Approved holiday on the rota:** approving takes the person off shifts in those dates, as in stage 2. It also blocks giving them ordinary shifts on those days (the `ON_LEAVE` check).
- **Not calculated:** entitlement, leave-year dates and carry-over limits are not calculated or enforced. They are owner decisions.

### Training and competency (from the master brief)
| Where | What |
|---|---|
| HR → Training → Training matrix | People against courses and competencies, filtered by home and job role. Each cell shows valid, due soon, expired, missing, awaiting check, rejected or not required. Also shows the compliance percentage and counts. |
| HR → Training → Certificates to check | Records sent in from the Staff App, with the certificate. Verify (recording who and when) or reject with a reason the person sees. Nobody verifies their own training. |
| HR → Training → HR and quality report | By course and by home. Lists of expired or missing, due soon and competency gaps. |
| HR → Training → Courses & competencies | Course catalogue: renewal interval (blank = not set), whether evidence is required, and any linked rota duty. Requirements by job role (required or recommended). Competencies and the roles that need them. |
| Employee profile → Training | Courses for their role, all records, competency and assessments. Add a record. Verify. Record an assessment. |
| Staff App, Me → My training | What their role needs and its state. Upload a certificate for checking. See rejections. |

- **Only verified records count.**
- **Expiry dates:** with no renewal interval set, the expiry is whatever is on the certificate, if anything. Setting a renewal interval needs a reason and then works the expiry out.
- **Rota link:** a course or competency can be linked to a rota duty, for example Medication administration. Putting someone without a valid record on a shift with that duty gives a `TRAINING_GAP` check. The level is a setting: warning (needs a reason) by default, or block, or off.
- **Example data only:** the courses, requirements and competencies loaded are fictional examples, all marked "Example". No renewal intervals are set.

## Permissions (defaults, editable in Settings → Permissions)

| Permission | Granted to | Meaning |
|---|---|---|
| attendance.view | Home Manager, Deputy, HR, Finance | See attendance |
| attendance.review | Home Manager, Deputy, HR | Review, correct and decide corrections |
| absence.view | Home Manager, Deputy, HR | Absence records and reports |
| absence.confidential | HR | Sickness reasons, confidential notes, medical documents |
| leave.view | Home Manager, Deputy, HR | Holiday calendar and checks |
| training.view | Home Manager, Deputy, HR, Training lead | Matrix and reports |
| training.manage | HR, Training lead | Courses, requirements, competencies, records |
| training.verify | HR, Training lead | Verify certificates |
| competency.assess | Home Manager, HR, Training lead | Record assessments |

- **Scope:** Home Managers and Deputies see their own home. HR and the training lead see every home.
- **Training lead:** a new role, "Training and quality lead". The fictional account is Morgan Ashby.
- **Staff:** see only their own records.
- **Out of scope:** someone outside a record's scope gets "not found", so they cannot tell whether it exists.

## Database changes

- **Migration `003_hr_programme.sql` adds these tables:**
  - `attendance_record`, `attendance_correction`
  - `absence_type`, `return_to_work`, `return_to_work_confidential`
  - `leave_carry_over`
  - `training_course`, `training_requirement`, `training_record`
  - `competency`, `competency_requirement`, `competency_assessment`
- **It also changes:**
  - `absence`: type, status, expected and actual return, source.
  - `leave_request`: a `cancellation_requested` status and cancellation fields.
  - `employee_document`: `absence_id`.
- **Migration `004_attendance_missed_clock_out.sql`** adds `attendance_record.left_open_at`, so a forgotten clock-out can be set aside.
- **Migrations run automatically on start.**

## Owner decisions this stage needs
Each of these is a setting or example data today. Nothing below is an Ashmere rule until confirmed.

1. **Attendance thresholds:** clock-in window (example 30 min), late after 5 min, early after 5 min, extra time after 15 min, missing clock-out alert after 60 min.
2. **Clock-in location:** whether clock-in must happen on site. There is no location check today.
3. **Extra time:** how it is paid, and whether "overtime" and "additional" are the right labels.
4. **Absence types:** sickness, unauthorised and other authorised are examples. Which absences need a return-to-work.
5. **Absence policy:** long-absence threshold (example 28 days), and any trigger points. None are applied.
6. **Return-to-work:** what the meeting must record. Who may hold it.
7. **Retention:** how long sickness, medical and attendance records are kept.
8. **Holiday:** entitlement basis, leave-year start (example 1 January), carry-over limits, bank holidays in entitlement, and the overlap rule (example: same home and department).
9. **Training:** the required courses for each role, renewal intervals, evidence rules, and which duties need which training. This will come from the Training Matrix specification.
10. **Rota training check:** level (example: warning).
11. **Online training provider:** whether one is used, and whether records come from it.

## Not done in this stage
- **Payroll and timesheets:** no connection to payroll. Attendance does not produce timesheets for payroll.
- **Push notifications:** none. Notifications are in-app, on the same channel design as before.
- **Training matrix:** not checked against the separate specification yet.
- **Bulk import:** no bulk import of training records.
