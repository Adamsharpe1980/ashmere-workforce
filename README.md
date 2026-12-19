# Ashmere Workforce: prototype

A working prototype of Ashmere Workforce for Sutton Lodge, Sutton Court and Sutton Manor:

- **Stage 1, Rota** (completed baseline): the Management Website rota module and the Staff App rota functions.
- **Stage 2, Employee Records and Staff App**: one central record per person, employee directory and profiles, status and employment history, documents, holiday and sickness-report structures, individual Staff App sign-in, and My details, Availability, Holiday, Sickness and Documents in the Staff App. See [docs/EMPLOYEE-RECORDS.md](docs/EMPLOYEE-RECORDS.md).

> **Test environment. Fictional people and data only.** Do not enter real employee information. Do not deploy to production. Do not connect to payroll. The server refuses to start if `AW_ENV=production`.

This project is independent of the Ashmere Facilities and Compliance project. Only branding assets (logo, colours, typography, photographs) were reused; no code, components, database, authentication, permissions, APIs, logic, infrastructure, dependencies or configuration.

## Run it on a Windows PC

1. Install **Node.js LTS** (version 20.11 or newer) from <https://nodejs.org>. Accept the defaults.
2. Download this repository (GitHub → **Code** → **Download ZIP**) and unzip it, for example to `Documents\ashmere-workforce`.
3. Double-click **`start-ashmere-workforce.bat`**.
   The first run installs the parts it needs (a few minutes), builds the website and loads the fictional organisation. Your browser opens at <http://localhost:4300>.
4. Sign in with any test account listed on the sign-in page. Every test account uses the password **`Fictional-Test-2026`**.

To stop it, close the black window (or press Ctrl+C in it). Your test data is kept in the `.data` folder and is there next time.

To start again from fresh fictional data, double-click **`reset-test-data.bat`**.

No database installation is needed: the app runs its own private PostgreSQL inside the project folder. It listens only on this computer (`127.0.0.1`).

### Run it from a terminal (any operating system)

```
npm install
npm run build
npm start          # http://localhost:4300   Staff App: http://localhost:4300/staff
```

`npm run db:reset` reloads the fictional data. `npm run db:empty` (or `empty-start.bat`) starts with the homes and settings but no people; see [docs/GO-LIVE.md](docs/GO-LIVE.md). `npm run dev` runs the API with a hot-reloading website on <http://localhost:5173>.

## What to try

| Who | Sign in as (see the list on the sign-in page) | Try |
|---|---|---|
| Home Manager, Sutton Court | Lydia Fairbrother | Dashboard → **Someone has called in sick** → find cover → send to suitable staff |
| A care assistant | any "Staff member" | Staff App on a phone-sized window: My rota, Extra shifts, Swaps, Inbox, and **Me** (details, availability, holiday, report sickness, documents) |
| HR | Riley Pemberton | Employees → **+ Add employee** → profile tabs; Sign-in & access → **Create sign-in** (gives a setup code); Settings → permissions |
| A new starter | the code from HR | Open `/activate`, enter the work email and setup code, choose a password, then sign in to the Staff App |
| HR (stage 3) | Riley Pemberton | HR → Holiday (requests with **Checks**, calendar, entitlements and carry-over), Absence (open a record: the confidential part is HR-only), Attendance |
| Training lead | Morgan Ashby | Training matrix, Certificates to check, report, Courses & competencies |
| A care assistant (stage 3) | any "Staff member" | Home → **Clock in**; Me → Clock in & out, My training (upload a certificate), Holiday (ask to cancel approved holiday), Sickness and absence |
| HR (stage 4) | Riley Pemberton | People management → Probation & reviews, Staff checks, Policies (open one to see sign-off by home), Recruitment (open **Care assistant (nights)** → Dylan Kimberley → set up as a new starter) |
| Home Manager (stage 4) | Abigail Ashworth (Sutton Lodge) | Employee profile → **Probation & reviews** → Record a supervision (with private notes and actions); **Checks & starter** shows status only |
| Recent starter (stage 4) | Harriet Bulwell | Staff App: Home shows a meeting note to read and a policy to sign; Me → Probation and reviews, Policies, My checks |
| Recruitment administrator | Sam Kettering | Recruitment for Sutton Court and Sutton Lodge only |
| Finance | Jo Whitlock | Hours & pay periods → approve planned v actual differences; call-out payroll review |
| Home Manager (payroll) | Lydia Fairbrother (Sutton Court) | **Payroll** → deal with the exceptions (one at a time or **Deal with all**), add an adjustment, then **Approve payroll hours** |
| HR or Finance (payroll) | Riley Pemberton or Jo Whitlock | **Payroll** → All homes and export: approvals, each employee once, **Confirm ready**, **Generate Sage 50 Payroll Export** (provisional file), **Confirm imported** (locks the period), **Add correction** and a revised export |
| Technical administrator | Casey Holt | User accounts only |

The Staff App is at `/staff`. Managers who are also employees can open it from the header.

## Documentation

- [docs/GO-LIVE.md](docs/GO-LIVE.md): what must happen before real staff information goes in, and the empty start
- [docs/WINDOWS.md](docs/WINDOWS.md): install, launch, reset, update and test on Windows, step by step
- [docs/CONFIGURABLE-SETTINGS.md](docs/CONFIGURABLE-SETTINGS.md): every configurable and example setting (breaks, staffing levels, working-time warnings)
- [docs/PAYROLL.md](docs/PAYROLL.md): payroll approval from the rota, exceptions, adjustments, consolidated view, provisional Sage 50 export, lock and corrections; Sage details still needed
- [docs/PEOPLE-MANAGEMENT.md](docs/PEOPLE-MANAGEMENT.md): stage 4: probation and reviews, staff checks, policies and sign-off, recruitment and new starters: what is built, permissions, database changes and owner decisions
- [docs/HR-PROGRAMME.md](docs/HR-PROGRAMME.md): stage 3: attendance, absence, holiday and training: what is built, permissions, database changes and owner decisions
- [docs/EMPLOYEE-RECORDS.md](docs/EMPLOYEE-RECORDS.md): stage 2: what is built, permissions, rota links, notifications, database changes and owner decisions
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how it is built, database and modules
- [docs/TRAINING-MATRIX.md](docs/TRAINING-MATRIX.md): training matrix, tracker and Staff App tracker from Ashmere's course spreadsheet; interpretations and owner decisions
- [docs/TESTING.md](docs/TESTING.md): automated, integration and end-to-end tests; the 22 scenarios
- [docs/ASSUMPTIONS.md](docs/ASSUMPTIONS.md): prototype assumptions and example values awaiting confirmation
- [docs/MAINTENANCE.md](docs/MAINTENANCE.md): changing settings, adding homes and shift patterns, upgrading
- [docs/PRODUCTION-READINESS.md](docs/PRODUCTION-READINESS.md): what is needed before any real use

## Android test app

A test Android app for the Staff App that connects to the PC over the office Wi-Fi: see [docs/ANDROID-TEST-APP.md](docs/ANDROID-TEST-APP.md). Start the PC with `start-for-phones.bat`.

## Saved shift patterns and drag-and-drop

- **Rotas have no end date.** Use › on the weekly rota to go as far ahead as you like; every week can be changed at any time (published shifts notify staff).
- **★ Save as pattern** saves 1 to 8 weeks of a home's rota under a name, with or without the people. A pattern of several weeks repeats in turn (for example a two-week rolling rota).
- **↻ Apply a saved pattern** adds the pattern's shifts as drafts to 1 to 52 weeks at a time (apply again for later weeks). Days that already have shifts, past days and published days are left alone. Each person is checked again; anyone on holiday, off sick, restricted or over hours or rest limits is left off and the shift is added vacant and listed. A full home for a whole year takes under a minute.
- Patterns belong to one home. Renaming and removing are recorded in the audit history; removing a pattern doesn't change shifts already on the rota.
- **Drag and drop:** drag a shift onto a person to move it, or drag a person's name (⠿) onto a vacant shift to fill it. Either way the usual checks run before anything is saved.
