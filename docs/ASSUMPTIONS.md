# Prototype assumptions

These are reversible choices made to build and test the prototype. None is an Ashmere policy or a legal requirement. Values marked **Example** in Settings are placeholders until the owner confirms them. The same list is in the decision register of the Ashmere Workforce foundation document.

## Confirmed by the owner (used as given)

- Rota weeks run Monday to Sunday. Rotas are planned at least four weeks ahead and can be published in stages.
- Payroll cut-off is the 19th; the pay date is five working days later, skipping weekends and bank holidays.
- Swaps only between people with the same job role; Managers and Deputies may cover and swap Senior shifts; a colleague must accept and a manager must approve; every decision is audited.
- Finance and HR can edit and publish rotas for all homes.
- The departments, homes and shift patterns used to build the fictional data.

## Assumptions to review

| Ref | Assumption | Where to change it |
|---|---|---|
| A1 | Runs on one PC with its own embedded database; no hosting. | `DATABASE_URL` for an external database |
| A2 | Code is in the private GitHub repository Adamsharpe1980/ashmere-workforce (owner approved). | |
| A3 | Each shift row is one position (assigned or vacant). | Design |
| A4 | Four-week horizon "Option A": every day from today to today + 28 must be fully published. Option B (the four full weeks after this week) is available. | Settings → Horizon calculation |
| A5 | Unauthorised home: blocked unless a permitted user gives a reason. Can be switched to "always blocked". | Settings → Unauthorised home |
| A6 | Home Managers can override an unauthorised home; Deputies cannot. Only HR can authorise cross-home working. | Settings → Permissions |
| A7 | Finance cannot see employee records, restrictions or sickness; Finance and HR review payroll; Home Managers cannot. | Settings → Permissions |
| A8 | Only HR manage restrictions and see confidential reasons; viewing reasons is audited. Technical administrators can never be given confidential reasons. | Settings → Permissions |
| A9 | Example minimum rest **11 hours** and maximum **48 paid hours** a week: warnings only, need a reason. | Settings |
| A10 | Example overtime label threshold **40 paid hours** a week. Below it, extra shifts are "additional hours". | Settings |
| A11 | Kitchen and housekeeping breaks are recorded as 0 minutes and marked "not confirmed". | Settings → Shift patterns |
| A12 | Handover (15 minutes on care shifts) is shown separately and not added to paid time. | Pay treatment to confirm |
| A13 | Night shifts: 30 minutes paid break plus 30 minutes unpaid; day care shifts 30 minutes unpaid. | Settings → Shift patterns |
| A14 | Pay period runs from the 20th to the 19th; the cut-off does not move when the 19th is a weekend; England and Wales bank holidays (from GOV.UK) apply. | Settings |
| A15 | A shift belongs to the date it starts (a Monday night belongs to Monday). | Design |
| A16 | Published shifts can be changed until they start; after that only actual times can be recorded. | Design |
| A17 | A shift added inside an already-published range goes live immediately and the person is notified. | Design |
| A18 | Sickness vacates only shifts that have not started, at any home, and notifies managers through the vacancy list (not automatic cover). | Design |
| A19 | Cover suggestions rank: suitable first; then people with most contracted hours left this week; then staff based at the home; then fewest hours. Nobody is allocated automatically. | `server/src/rota/cover.ts` |
| A20 | Cover requests go only to people who pass every block and home check. Warnings are shown to the manager at approval. | Design |
| A21 | Staff asking for help stay on the shift until a manager approves a replacement or declines. | Design |
| A22 | Duty tags on shifts (e.g. "Medication administration" on Senior shifts) are examples for testing duty restrictions. | `defaultDuties` in `server/src/rota/service.ts` |
| A23 | Copying a week copies people only if they pass every check with no warnings; otherwise the position is copied as vacant and listed. | Design |
| A24 | Maintenance staff work fixed patterns (not the rota) and are authorised at all homes; call-outs record who authorised them and go to payroll review. | Data |
| A25 | The seeded fictional accounts share one test password, shown on the sign-in page in the test environment only. New people added in stage 2 set their own password. Real deployment needs SSO or MFA. | Test only |
| A26 | Notifications are in-app only (Staff App inbox and the website bell). See B10. | Production step |
| A27 | Actual times are entered by managers for testing; there is no clocking-in. | Production step |

## Stage 2 assumptions (Employee Records and Staff App)

Owner decisions for this stage are listed in [EMPLOYEE-RECORDS.md](EMPLOYEE-RECORDS.md#owner-decisions-this-stage-needs).

| Ref | Assumption | Where to change it |
|---|---|---|
| B1 | Employment status is Active, Temporarily not working, or Left. A future leaving date keeps the person active until then. | Design |
| B2 | Default permission grants as listed in EMPLOYEE-RECORDS.md (HR manages records, sign-ins and documents; Home Managers edit contact details and availability at their base home; Deputies view). | Settings → Permissions |
| B3 | Staff sign-ins are set up with a one-time code from HR (valid 7 days, cancelled after 5 wrong tries); people choose their own password (at least 10 characters). | `server/src/people/accounts.ts` |
| B4 | Documents are stored in the database, PDF, PNG or JPEG only, up to 5 MB (example setting). No retention period is applied. | Settings → Largest document upload |
| B5 | No holiday entitlement is assumed; leave year start 1 January is an example. | Settings → Leave year starts; profile → Holiday |
| B6 | Approved holiday, not-working status, dates before starting and after leaving block allocation; availability is a warning only. | `server/src/rota/checks.ts` |
| B7 | Change history records which fields changed, never the personal values themselves. | Design |
| B8 | Sickness reported in the Staff App needs no health detail; a manager records it as an absence. | Design |
| B9 | The test environment only accepts example emails, Ofcom drama numbers and ZZ99 postcodes. | `server/src/people/fictional.ts` (remove for production) |
| B10 | Notifications are in-app; push, email and SMS adapters can be added later without changing the rest. | Settings → Notification channels |

## Stage 3 assumptions (HR programme)

Owner decisions for this stage are listed in [HR-PROGRAMME.md](HR-PROGRAMME.md#owner-decisions-this-stage-needs).

| Ref | Assumption | Where to change it |
|---|---|---|
| C1 | A Staff App sickness report records the absence straight away and frees the shifts for cover, rather than waiting for a manager to confirm. Without an expected return, one day is recorded. | Design |
| C2 | Approved holiday is cancelled only with the manager's agreement; it stays booked until then. | Design |
| C3 | A forgotten clock-out is set aside when the person next clocks in; no finish time is assumed. | Design |
| C4 | Only verified training records count as valid. A record with no expiry date stays valid until a renewal interval is set. | HR → Training |
| C5 | Training was built from the master brief because the separate specification had not arrived. | To review when it arrives |
| C6 | Example courses, role requirements and competencies are loaded so the screens can be tried. They are marked Example and are not Ashmere requirements. | HR → Training → Courses & competencies |
| C7 | Finance can see attendance (for pay periods) but not absence or training. | Settings → Permissions |

## Stage 4 assumptions (people management)

Owner decisions for this stage are listed in [PEOPLE-MANAGEMENT.md](PEOPLE-MANAGEMENT.md#owner-decisions-this-stage-needs).

| Ref | Assumption | Where to change it |
|---|---|---|
| D1 | The next supervision or appraisal date, the probation end date, check recheck dates and policy sign-by dates are entered on each record; none is calculated. | Design (a frequency setting can be added once Ashmere sets one) |
| D2 | Private notes from meetings are for managers and HR only and never reach the Staff App. The shared summary is fixed once the employee acknowledges it. | Design |
| D3 | Check references, HR notes and scans are HR only (compliance.manage). Managers and the training lead see status only. | Settings → Permissions |
| D4 | Check types and the roles that need them (DBS and right to work for every home role) are examples. | People management → Staff checks → Check types |
| D5 | A required check that is missing, expired, pending or needs HR review gives a rota warning (example setting). A recheck that is overdue does not. | Settings: compliance.rota_check |
| D6 | Policies apply to everyone unless job roles are chosen. A new version needs confirming again. | Policy page |
| D7 | Recruitment stages and the new starter checklist are examples. Creating the employee record needs HR (employee.manage). | Design / Settings → Permissions |
| D8 | Home Managers can manage recruitment for their home; Deputies can view it. A separate Recruitment administrator role is offered. | Settings → Permissions |
| D9 | Policy text in the test data is placeholder text and says so; no Ashmere policy wording was written. | Replace with Ashmere's own policies |
| D10 | HR confidential meeting notes are for HR only (review.confidential); managers do not know they exist. | Settings → Permissions |
| D11 | Recruitment administrators are granted per home; view-only recruitment users do not see candidates' contact details. | Settings → Permissions / Users |
| D12 | Readiness for a first shift uses only the checks a role needs and checklist items marked "before the first shift". | People management → Staff checks; checklist template |
| D13 | An Example mark is removed only by an explicit, audited approval, never by editing. | Each edit form |
| D14 | Leavers' records are never deleted by the system until Ashmere sets retention rules. | Owner decision |

## Training matrix (17 Dec 2026)

The training catalogue, role requirements, course lengths, renewal intervals and hourly rates come from the owner's "Course, Role, Cost" spreadsheet. The interpretations and owner decisions T1 to T10 are in [TRAINING-MATRIX.md](TRAINING-MATRIX.md).

## Payroll (17 Dec 2026)

The payroll period (20th to 19th, cut-off on the 19th, pay date five working days later) is confirmed by the owner. Everything else about payroll that is not in the owner's specification is listed as decisions PY1 to PY13 in [PAYROLL.md](PAYROLL.md#outstanding-owner-decisions). The main ones are the Sage 50 product, the import layout, the pay elements and the payroll reference format, which are needed before the export can be anything other than provisional.
