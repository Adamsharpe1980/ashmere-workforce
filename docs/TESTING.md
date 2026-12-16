# Testing

| Suite | Command | What it covers | Result (16 Dec 2026) |
|---|---|---|---|
| Type checks | `npm run typecheck` | Server and web TypeScript | Pass |
| Unit | `npm run test:unit` | Time and clock changes, overnight shifts, breaks, payroll calendar and bank holidays, every allocation check and restriction, overtime labels | 32 passed |
| Integration | `npm run test:integration` | The API and database together, as each role, for all 22 scenarios plus security | 92 passed |
| Persistence | `npm run test:persistence` | Data survives a normal restart and an abrupt stop; a reset restores the fictional data | 6 checks passed |
| End-to-end | `npm run test:e2e` | The real Management Website and Staff App in Chrome, scenario by scenario | 14 passed (covering all 22 scenarios) |
| Everything | `npm run test:all` | All of the above, with a fresh build | |

Unit and integration tests run with `npm test` (124 tests). Integration tests start their own embedded database in `.data/test-postgres` and reload the fictional organisation for each test file. End-to-end tests start the app on port 4310 with its own database in `.data/e2e-postgres`. Neither touches the data you use when running the app.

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

## Defects found by testing and fixed

1. *High*: "Positions from usual pattern" created only the first position on each day. Fixed and covered by a test.
2. *High*: a refused (invalid) swap request lost its audit record because the record was rolled back with the error. Fixed: refusals are committed to the audit history.
3. *Critical*: a wrong password caused a server error, so account lockout never triggered. Fixed: the lockout update is correctly typed; covered by a test.
4. *Medium*: audit search did not look at reasons, and the "Sickness" audit filter matched nothing. Fixed.
5. *Medium*: call-outs could be recorded for a maintenance employee at a home they were not authorised for. Fixed.
6. *Low*: after rebuilding the website, the running server could serve an old file list. Fixed.
7. *Low*: the shift panel shared one reason box between "remove person" and "delete shift". Fixed.
8. *High*: if the app window was closed abruptly, its private database could be left running and the next start failed. Found by the persistence check. Fixed: the app now stops a left-over database before starting, and shuts down cleanly when the window is closed. Covered by `npm run test:persistence`.
9. *Medium*: a Home Manager could see staff from other homes (who are authorised to work at their home) in the staff list, but opening their record was refused. Found while taking review screenshots. Fixed, and covered by a test.
