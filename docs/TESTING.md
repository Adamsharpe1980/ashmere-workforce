# Testing

| Suite | Command | What it covers | Result (16 Dec 2026, stage 4 after review) |
|---|---|---|---|
| Type checks | `npm run typecheck` | Server and web TypeScript | Pass |
| Unit | `npm run test:unit` | Time and clock changes, overnight shifts, breaks, payroll calendar and bank holidays, every allocation check and restriction, overtime labels; employee-record checks, leave year, password rules, fictional-data guard; attendance flags, training and competency states, the rota training check; meeting due dates, probation end, staff check states, the rota compliance check, recruitment stages, the new starter checklist and first-shift readiness | 58 passed |
| Integration | `npm run test:integration` | The API and database together, as each role, for all 22 scenarios plus security; Employee Records and Staff App; attendance, absence, holiday and training (stage 3); probation and reviews, staff checks, policies and recruitment, with permissions and staff isolation (stage 4); HR confidential notes, recruiter scope, leavers' records, readiness and example approvals (stage 4 review) | 186 passed |
| Persistence | `npm run test:persistence` | A setting change and a new employee record (with contacts and history) survive a normal restart and an abrupt stop; a reset restores the fictional data | 16 checks passed (now including an absence with its HR-only reason, a carry-over, a training record, a DBS check, a probation and a policy version) |
| End-to-end | `npm run test:e2e` | The real Management Website and Staff App in Chrome, scenario by scenario; then a new starter from HR to Staff App to holiday approval; then clocking, sickness, holiday cancellation and certificate checks; then a supervision acknowledged in the Staff App, a policy signed, a DBS check recorded and a candidate set up as a new starter | 28 passed (14 for the 22 scenarios, 4 for stage 2, 6 for stage 3, 4 for stage 4) |
| Everything | `npm run test:all` | All of the above, with a fresh build | |

Unit and integration tests run with `npm test` (244 tests). With end-to-end, 272 automated tests in all, plus 16 persistence checks. Integration tests start their own embedded database in `.data/test-postgres` and reload the fictional organisation for each test file. End-to-end tests start the app on port 4310 with its own database in `.data/e2e-postgres`. Neither touches the data you use when running the app.

The first end-to-end run needs a browser: `npx playwright install chromium`, or point `PW_CHROME` at an installed Chrome (`set PW_CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe`).

The integration tests pin the clock to 10:00 London time on the day they run, so results do not depend on the time of day.

## The 22 scenarios

| # | Scenario | Integration test | End-to-end test |
|---|---|---|---|
| 1 | Four-week rota | `rota.test.ts` Scenario 1 | Scenarios 1 and 4 |
| 2 | Staged publication | `rota.test.ts` Scenario 2 | Scenario 2 |
| 3 | Edit a published shift | `rota.test.ts` Scenario 3 | Scenario 3 |
| 4 | Change staffing levels | `rota.test.ts` Scenario 4 | Scenarios 1 and 4 |
| 5 | Record sickness | `cover.test.ts` Scenarios 5 and 6 | Scenarios 5 and 6 |
| 6 | Automatic vacancies | `cover.test.ts` Scenarios 5 and 6 | Scenarios 5 and 6 |
| 7 | Advertise an extra shift | `cover.test.ts` Scenario 7 | Scenario 7 |
| 8 | A staff member volunteers | `cover.test.ts` Scenario 8 | Scenarios 8 and 22 |
| 9 | Manager approves | `cover.test.ts` Scenario 9 | Scenario 9 |
| 10 | Request and approve a swap | `swaps.test.ts` Scenario 10 | Scenarios 10 and 11 |
| 11 | Reject an invalid swap | `swaps.test.ts` Scenario 11 | Scenarios 10 and 11 |
| 12 | Prevent unauthorised cross-home allocation | `rules.test.ts` Scenario 12 | Scenarios 12 and 14 |
| 13 | Detect restrictions | `rules.test.ts` Scenario 13, `checks.test.ts` | Scenario 13 |
| 14 | Manager or Deputy covers a Senior shift | `swaps.test.ts` Scenario 14 | Scenarios 12 and 14 |
| 15 | Maintenance call-outs | `hours.test.ts` Scenario 15 | Scenario 15 |
| 16 | Planned versus actual hours | `hours.test.ts` Scenario 16 | Scenarios 16–19 |
| 17 | Paid and unpaid breaks | `time.test.ts`, `rota.test.ts` | Scenarios 16–19 |
| 18 | Overnight shifts crossing midnight | `time.test.ts` (including clock changes), `rota.test.ts` | Scenarios 16–19 |
| 19 | Payroll cut-off calculation | `payroll.test.ts`, `hours.test.ts` Scenario 19 | Scenarios 16–19 |
| 20 | Permissions for all roles | `security.test.ts` Scenario 20 | Scenario 20 |
| 21 | Audit history | `security.test.ts` Scenario 21 | Scenario 21 |
| 22 | Notifications reach the correct users | `cover.test.ts`, `security.test.ts` Scenario 22 | Scenarios 3, 8, 9, 10 |

## Stage 2 tests (Employee Records and Staff App)

| Area asked for | Where |
|---|---|
| Employee creation and editing | `employees.test.ts` "Employee creation and editing"; E2E "HR adds a new starter" |
| Employee status changes | `employees.test.ts` "Employee status changes" (leaver in the past and future, not working, start date) |
| Role assignments | `employees.test.ts` "Role assignments and permissions" |
| Home authorisations | `employees.test.ts` "Home authorisations and cross-home records" |
| Restricted information access | `employees.test.ts` "Restricted information" (Finance, Deputy, Home Manager, HR-only documents, audit of openings) |
| Staff login | `staffapp.test.ts` "Staff sign-in" (setup code, wrong code, weak password, lock after 5 tries, password change); E2E "cannot sign in until they set their own password" |
| Staff viewing their own rota | `staffapp.test.ts` "My Rota shows only my published shifts" |
| Staff viewing their own profile | `staffapp.test.ts` "My Details shows my own record"; E2E "sees their own details" |
| Staff trying to reach another employee's information | `staffapp.test.ts` "staff cannot reach the management side or another employee's record", documents, holiday and sickness tests; E2E |
| Management permissions | `employees.test.ts` "Management permissions and notifications"; `security.test.ts` |
| Cross-home employee records | `employees.test.ts` "one record per person"; `staffapp.test.ts` "Cross-home staff" |
| Persistence across restarts | `npm run test:persistence` |
| Links to the rota | `records.test.ts` (unit) and `employees.test.ts` (holiday, status, availability) |
| Notifications ready for push | `employees.test.ts` "in-app notifications are delivered; push stays queued" |

## Stage 3 tests (HR programme)

| Area | Tests (`tests/integration/hr.test.ts`, `tests/unit/hr.test.ts`, `tests/e2e/hr-programme.spec.ts`) |
|---|---|
| Attendance | On-time clock in and out with the rota shift unchanged; late flagged and the home's managers told (not other homes); no-shift clock-in needs a reason; extra time must be accepted or not; nobody reviews their own; missing clock-out alert and setting aside; corrections accepted and declined; who can see attendance |
| Absence | Staff App sickness creates the absence, vacates shifts and tells managers; confidential reason and fit notes HR-only, viewing audited; staff see their own without detail and nobody else's; extending, returning and return-to-work rules; reports scoped by home |
| Holiday | Approved holiday blocks allocation (ON_LEAVE); cancellation only with manager agreement, still counted until then; overlap and staffing checks; calendar visibility; carry-over by HR only, in the balance, audited |
| Training | Matrix scope by role; certificate upload, no self-verification, verification recorded; rejection needs a reason and tells the person; no renewal interval until set (with a reason); rota training check warning / block / off; competency assessed by someone else; one record across homes |
| Browser | Clock in and out then manager review; sickness to HR with the confidential part hidden from the manager; holiday cancellation agreed; certificate upload and verification; calendar and reports; staff blocked from management screens |

## Defects found by testing and fixed

- Stage 3: a forgotten clock-out blocked the person from clocking in for their next shift. Fixed: the old record is set aside and stays flagged (migration 004).
- Stage 3: the training tab on a profile failed with a database parameter error. Fixed.
- Stage 3: the Staff App holiday page broke when a hook was declared after an early return. Fixed.

1. *High*: "Positions from usual pattern" created only the first position on each day. Fixed and covered by a test.
2. *High*: a refused (invalid) swap request lost its audit record because the record was rolled back with the error. Fixed: refusals are committed to the audit history.
3. *Critical*: a wrong password caused a server error, so account lockout never triggered. Fixed: the lockout update is correctly typed; covered by a test.
4. *Medium*: audit search did not look at reasons, and the "Sickness" audit filter matched nothing. Fixed.
5. *Medium*: call-outs could be recorded for a maintenance employee at a home they were not authorised for. Fixed.
6. *Low*: after rebuilding the website, the running server could serve an old file list. Fixed.
7. *Low*: the shift panel shared one reason box between "remove person" and "delete shift". Fixed.
8. *High*: if the app window was closed abruptly, its private database could be left running and the next start failed. Found by the persistence check. Fixed: the app now stops a left-over database before starting, and shuts down cleanly when the window is closed. Covered by `npm run test:persistence`.
9. *Medium*: a Home Manager could see staff from other homes (who are authorised to work at their home) in the staff list, but opening their record was refused. Found while taking review screenshots. Fixed, and covered by a test.
10. *Low*: adding **Me** to the Staff App bottom bar first pushed Swaps out of it. Put back: the bar now has six items.

## Stage 4 tests (people management)

| Area | Integration (`people.test.ts`) | End-to-end (`people-management.spec.ts`) |
|---|---|---|
| Meetings | Summary shared, private notes never reach the Staff App or the audit text; acknowledgement and comment; own actions only; unshared records hidden; an acknowledged summary is fixed | A Home Manager records a supervision; the employee acknowledges it and marks the action done; the manager sees the acknowledgement |
| Probation | Entered dates, extension rules, outcome, other homes get "not found", nobody manages their own | |
| Permissions | Managers see their own home; HR sees all; staff and finance get nothing from management routes | |
| Staff checks | HR-only reference, notes and scan; managers see status only; staff see their own status; replace and withdraw; rota warning, block and off by setting; check types HR-only and audited | HR records a DBS check; the Home Manager sees "In place" but not the reference |
| Policies | Audience by job role; only they are asked; confirm once; new versions need confirming again; drafts are not shown; PDF only and only to people it applies to | A member of staff reads and signs; HR's count goes up |
| Recruitment | Fictional-data guard; allowed stage moves; history; home scoping; deputy can view not change; the recruiter cannot create the employee record; new starter record and checklist; checklist ticks itself from checks; rota warns about the missing DBS | HR sets up an accepted candidate as a new starter and lands on the checklist |
| HR confidential notes | Managers cannot write or read them and do not see the field; HR can; viewing is audited; staff see neither private part; a manager's edit leaves them untouched | |
| Recruiter scope | Only granted homes; no checks, reviews or employee records; view-only users see no contact details | |
| Leavers | Nothing deleted on leaving; HR can still read every part; no new meetings; sign-in closed | |
| Readiness | Awaiting checks until DBS and right to work are in place, then ready | Readiness shows "Awaiting checks" and names DBS for a new starter |
| Examples | Editing keeps the mark; only an explicit approval removes it, audited; managers cannot approve | |

## Training matrix and trackers (17 Dec 2026)

There are 12 integration tests, 3 unit tests and 3 browser tests for the catalogue from the owner's spreadsheet, the tracker, cost permissions, and the Staff App tracker. See [TRAINING-MATRIX.md](TRAINING-MATRIX.md#tests).

The full run is now **259 server tests** (unit and integration) and **31 browser tests**, and all pass.

## Payroll approval and export (17 Dec 2026)

There are 19 integration tests (`tests/integration/payroll.test.ts`), 1 browser test (`tests/e2e/payroll.spec.ts`) and 3 more persistence checks. See [PAYROLL.md](PAYROLL.md#tests).

The browser test approves Sutton Court and generates an override export but does not lock the period, so the later rota scenarios in the same run are not affected. Locking is covered by the integration tests.

The full run is now **278 server tests** (unit and integration), **32 browser tests** and **19 persistence checks**, and all pass. A database created by the previous version was also upgraded on start and checked: the payroll tables, pay categories and fictional payroll references were added, and nothing else changed.

## Empty start (18 Dec 2026)

`tests/integration/empty-start.test.ts` (5 tests) checks the empty start: homes, settings, patterns, permissions and the training catalogue are loaded; no people or records; one administrator who must set their own password with the one-time code; the first employee can be added; real contact details are still refused. The full run is now **283 server tests**, 32 browser tests and 19 persistence checks.
