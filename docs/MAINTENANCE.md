# Maintaining the prototype

## Day to day

- **Start:** `start-ashmere-workforce.bat` (Windows) or `npm start`.
- **Fresh data:** `reset-test-data.bat` or `npm run db:reset`. This deletes all changes and reloads the fictional organisation relative to today's date.
- **Data location:** `.data/postgres` inside the project folder. Deleting that folder also resets everything.
- **Port:** set `PORT` to use something other than 4300.

## Changing rules without code

Sign in as HR (Riley Pemberton) and open **Settings & permissions**:

- **General:** horizon method, unauthorised-home mode, example rest, weekly hours and overtime thresholds, payroll cut-off day and working days. Each change needs a reason and is audited.
- **Shift patterns:** times, handover and breaks for each home's shifts (applies to new shifts).
- **Staffing guides:** the usual number of each role per shift (Home Managers can also change their own home).
- **Permissions:** tick or untick what each role can do.

## Changing things in code

| To change | Edit |
|---|---|
| Homes, departments, job roles, shift patterns, staffing guides, default permissions, settings, bank holidays | `server/src/seed/reference.ts`, then reset the data |
| The fictional organisation | `server/src/seed/seed.ts` |
| Allocation checks | `server/src/rota/checks.ts` (pure functions with unit tests in `tests/unit/checks.test.ts`) |
| Cover ranking | `candidates()` in `server/src/rota/cover.ts` |
| Swap rules | `evaluateSwap()` in `server/src/rota/swaps.ts` |
| Database structure | add a new numbered file in `db/migrations/` (never edit an applied one) |
| Screens | `web/src/pages`, `web/src/staff`, styles in `web/src/styles.css` |

After a change: `npm run typecheck`, `npm test`, `npm run build`, `npm run test:e2e`.

## Bank holidays

England and Wales dates for 2025 to 2028 are in `reference.ts` (taken from GOV.UK). Add later years before the end of 2028.

## Upgrading dependencies

`npm outdated`, update, then run the full test suite. The embedded database is PostgreSQL 18 (`embedded-postgres`). A major PostgreSQL upgrade needs a data reset in the prototype.

## Troubleshooting

- **"Port 4300 is in use":** another copy is running; close it, or set `PORT`.
- **Database will not start:** make sure no other copy is running; if needed delete `.data/postgres/postmaster.pid`. As a last resort, reset the data.
- **Windows:** run as a normal user, not "Run as administrator" (PostgreSQL refuses to run with administrator rights).
