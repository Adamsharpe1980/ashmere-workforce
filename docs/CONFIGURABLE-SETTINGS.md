# Configurable settings

Everything below can be changed in the Management Website under **Settings & permissions** by a user with the `settings.manage` permission. In the fictional data, that is the HR account. Every change asks for a reason and is recorded in the audit history.

**Example** means a placeholder for testing. It is not an Ashmere policy or a legal limit until the owner confirms it.

## General settings (Settings → General)

| Setting | Current value | Status | What it does |
|---|---|---|---|
| Rota week | Monday to Sunday | Confirmed by owner | The day a rota week starts |
| Minimum publication horizon | 28 days | Confirmed by owner | How far ahead rotas must be published |
| Horizon calculation | A | **Example** (D14) | A: every day up to today + 28 is published. B: the four full weeks after this week are published |
| Unauthorised home | Blocked unless a permitted user gives a reason | **Example** | Can be switched to "always blocked" |
| Minimum rest between shifts | 11 hours | **Example** | Warning only. Allocating needs a reason |
| Maximum paid hours in a week | 48 hours | **Example** | Warning only. Allocating needs a reason |
| Overtime label threshold | 40 paid hours a week | **Example** | Extra shifts above this are labelled overtime; below it, additional hours |
| Payroll cut-off day | 19th | Confirmed by owner | End of each pay period (20th to 19th) |
| Pay date | 5 working days after the cut-off | Confirmed by owner | Skips weekends and bank holidays |
| Bank holiday calendar | England and Wales | **Example** | Used when working out the pay date |
| Leave year starts | 01-01 (1 January) | **Example** (D-E2) | The leave year used for holiday balances. Entitlements themselves are entered per person by HR; none is assumed |
| Notification channels | In-app only | **Example** (D-E8) | `in_app_and_push` queues push deliveries; they are skipped until a push service is connected |
| Largest document upload | 5 MB | **Example** | Limit for employee documents (1 to 20 MB) |

## Shift patterns and breaks (Settings → Shift patterns)

Start and finish times were supplied by the owner. Break and handover values marked "not confirmed" are placeholders.

| Home | Shift | Times | Handover | Paid break | Unpaid break | Status |
|---|---|---|---|---|---|---|
| Sutton Court and Sutton Manor | Early | 07:00 to 14:30 | 15 min | 0 | 30 min | Times confirmed; breaks are an assumption (A13) |
| Sutton Court and Sutton Manor | Late | 14:30 to 22:00 | 15 min | 0 | 30 min | As above |
| Sutton Court and Sutton Manor | Night | 22:00 to 07:00 | 15 min | 30 min | 30 min | As above |
| Sutton Lodge | Day | 08:00 to 20:00 | 15 min | 0 | 30 min | As above |
| Sutton Lodge | Night | 20:00 to 08:00 | 15 min | 30 min | 30 min | As above |
| All homes | Chef | 06:30 to 14:30 | 0 | 0 | 0 | **Breaks not confirmed** |
| All homes | Kitchen early | 06:30 to 14:00 | 0 | 0 | 0 | **Breaks not confirmed** |
| All homes | Kitchen late | 11:00 to 18:00 | 0 | 0 | 0 | **Breaks not confirmed** |
| All homes | Housekeeping day | 08:00 to 14:30 | 0 | 0 | 0 | **Breaks not confirmed** |
| All homes | Housekeeping afternoon | 15:00 to 19:00 | 0 | 0 | 0 | **Breaks not confirmed** |

Paid time is the scheduled time minus the unpaid break. Handover is shown separately and is not added to paid time; its pay treatment is still to be confirmed (A12, P5).

## Staffing levels (Settings → Staffing guides)

These are the **usual pattern**. They are a guide, not a legal or safe-staffing minimum. When a shift falls below the guide, the rota shows a warning; it never blocks.

| Shift | Usual staffing |
|---|---|
| Each care shift (Early, Late, Night, Day) | 1 Senior (sometimes a second) + 3 Care |
| Chef | 1 Chef |
| Kitchen early, Kitchen late | 1 Kitchen Assistant each |
| Housekeeping day | 3 Housekeeping/Domestic combined |
| Housekeeping afternoon | 1 Housekeeping/Domestic |

Managers can record a reason when a day is deliberately different from the usual pattern (for example, an extra person for an activity).

## Working-time rules

There are no hard-coded legal limits. The only working-time checks are the **example** minimum rest and maximum weekly hours above. Both raise warnings that need a reason, and both can be changed or effectively switched off by raising the value. Employee-specific **working restrictions** (for example, no nights, maximum hours, earliest start, latest finish, certain days only) are set per person by HR. They block allocation while they are in force.

## Permissions (Settings → Permissions)

Which role can do what is stored as data, not code. HR can see the matrix. The defaults are listed in docs/ARCHITECTURE.md and the assumptions A6 to A8. The stage 2 permissions (personal details, editing, managing records, documents, holiday, sign-ins) are listed in [EMPLOYEE-RECORDS.md](EMPLOYEE-RECORDS.md#permissions-added).

## Bank holidays (Settings → Bank holidays)

England and Wales bank holidays for 2025 to 2028, from GOV.UK (checked 16 Dec 2026).

## HR programme settings (Settings → General), all examples until Ashmere confirms them

| Setting | Example value | What it does |
|---|---|---|
| attendance.clock_in_window_minutes | 30 | How early before a published shift the person can clock in for it |
| attendance.late_after_minutes | 5 | Clock-in more than this after the shift start is flagged late |
| attendance.early_leave_after_minutes | 5 | Clock-out more than this before the shift end is flagged early |
| attendance.extra_time_after_minutes | 15 | Worked time beyond planned paid time by more than this is flagged as extra time |
| attendance.missing_clock_out_after_minutes | 60 | Alert if still clocked in this long after the shift ended |
| absence.long_term_after_days | 28 | Absences this long are listed as long absences in reports (no other effect) |
| leave.overlap_scope | department | Overlap warnings compare with the same home and department, or the whole home |
| training.expiry_warning_days | 60 | Training expiring within this many days shows as due soon |
| training.rota_check | warning | A missing or expired course or competency linked to a rota duty: off, warning (needs a reason) or block |
| compliance.rota_check | warning | A staff check the person's role needs (for example DBS or right to work) is missing, expired, pending or needs HR review: off, warning (needs a reason) or block |
| reviews.due_soon_days | 14 | Probation ends, next supervision and appraisal dates, and staff check recheck or expiry dates within this many days show as due soon |

Training courses, requirements by role, renewal intervals and competencies are set in HR → Training → Courses & competencies. No renewal interval is set in the example data. Absence types are reference data (sickness, unauthorised, other authorised: examples). Holiday entitlement and carry-over are entered per person by HR (HR → Holiday → Entitlements & carry-over).

Stage 4 reference data, all marked Example: staff check types (DBS, right to work, references, driving licence) and the job roles that need them (People management → Staff checks → Check types); the new starter checklist items; the three placeholder policies. No probation length, supervision or appraisal frequency, check recheck interval or sign-off deadline is set anywhere: each is entered on the record.

## Training matrix (17 Dec 2026)

The training catalogue, role requirements, course lengths, renewal intervals and hourly rates come from the owner's "Course, Role, Cost" spreadsheet. The interpretations and owner decisions T1 to T10 are in [TRAINING-MATRIX.md](TRAINING-MATRIX.md).

## Payroll (17 Dec 2026)

Settings → General, all examples:

| Setting | Default | What it does |
|---|---|---|
| Payroll export: separate hours by home | On | One export line per person, home and pay category. Off gives one line per person and pay category. |
| Payroll export: include holiday hours | On | Sends approved holiday hours as hours. Off lists them in the exception report instead. |
| Payroll: flag shifts with no clock-in | On | Raises an exception for each worked rota shift that has no attendance record. |

On the Payroll screen, All homes and export:
- the Sage 50 pay element for each pay category (blank until confirmed);
- payroll references for employees.

There are seven new payroll permissions in Settings → Permissions. See [PAYROLL.md](PAYROLL.md#permissions-defaults-all-changeable-in-settings--permissions).
