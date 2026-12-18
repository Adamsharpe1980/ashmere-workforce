# Install, launch, reset and test on Windows

## What you need

- A Windows 10 or 11 PC (64-bit). About 2 GB of free disk space.
- **Node.js LTS**, version 20.11 or newer, from <https://nodejs.org>. Choose the "LTS" Windows installer and accept the defaults. Nothing else is needed: the app brings its own private PostgreSQL database.
- Optional: **Git for Windows** (<https://git-scm.com>), if you would rather download updates with `git pull` than download a ZIP each time.

## 1. Get the code

Either:

- open <https://github.com/Adamsharpe1980/ashmere-workforce>, click **Code → Download ZIP**, and unzip it, for example to `Documents\ashmere-workforce`; or
- with Git: `git clone https://github.com/Adamsharpe1980/ashmere-workforce.git`

Keep it in a normal folder on the PC's own disk, not inside a OneDrive-synced folder. The database files change constantly and syncing them can damage them.

## 2. Launch it

Double-click **`start-ashmere-workforce.bat`**.

- The first time, it installs its parts (a few minutes, needs internet), builds the website and loads the fictional organisation.
- Your browser opens at <http://localhost:4300>. The Staff App is at <http://localhost:4300/staff>. To see it as it looks on a phone, open it in a narrow window or use the browser's device view (F12, then the phone icon).
- Sign in with any account shown on the sign-in page. The test password for all fictional accounts is **`Fictional-Test-2026`**.
- If Windows Firewall asks, you can click **Cancel**: the app only listens on this PC (127.0.0.1) and needs no network access.

To stop it, close the black window or press **Ctrl+C** in it.

## 3. Your data is kept

All changes are saved in the `.data` folder inside the project, and they are still there next time you start the app. If the window is closed abruptly or the PC loses power, the next start recovers the database automatically. Both cases are checked by an automated test (`npm run test:persistence`).

## 4. Reset the fictional test data

1. Close the app.
2. Double-click **`reset-test-data.bat`** and press a key to confirm.

This deletes every test change and reloads the fictional organisation (three homes, fictional staff, four weeks of rota). From a terminal, the same thing is `npm run db:reset`.

### Or start empty

1. Close the app.
2. Double-click **`empty-start.bat`**, then type `EMPTY` and press Enter.

This deletes everything and sets up the three homes and Head Office with no people. It loads:

- the settings, which are still marked as examples where they are examples;
- shift patterns and staffing guides;
- permissions;
- bank holidays;
- the training catalogue from Ashmere's spreadsheet.

It creates one administrator account (`admin@example.test`, with the HR and Technical administrator roles) and shows a one-time setup code. Start the app, open `/activate`, enter that email and the code, and choose a password. From a terminal, run `npm run db:empty -- --email admin@example.test --name "Administrator"`.

This is still the test build. It accepts only fictional details (`@example.test` emails, 07700 900xxx phone numbers and ZZ99 postcodes), so you can try setting up your structure, but **no real staff information can or should go in**. See [GO-LIVE.md](GO-LIVE.md). To get the fictional organisation back, run `reset-test-data.bat`.

## 5. Updating to a newer version

- ZIP: download the new ZIP and unzip it over the old folder (keep the `.data` folder if you want to keep your test changes). Then delete the `dist` folder so that the website is rebuilt, and start as normal.
- Git: `git pull`, then `npm install` and `npm run build`.

Database changes are applied automatically when the app starts.

## 6. Run the automated tests

Open **Command Prompt** in the project folder (in File Explorer, type `cmd` in the address bar and press Enter), then:

| Command | What it runs | Expected |
|---|---|---|
| `npm test` | Unit and integration tests (rules, rota, cover, swaps, hours, permissions, employee records, Staff App) | 180 pass |
| `npm run test:persistence` | Data (including a new employee record) survives restarts, an abrupt stop, and a reset | 10 checks pass |
| `npx playwright install chromium` then `npm run test:e2e` | The 22 scenarios, and a new starter's sign-in and holiday request, clicked through the real website and Staff App in a browser | 18 pass |
| `npm run test:all` | Type checks, unit and integration tests, build, end-to-end | All pass |

The tests use their own separate databases, so they never touch your test data.

### Try stage 2 by hand

1. Sign in as **Riley Pemberton (HR)**. Employees → **+ Add employee**. Use an `@example.test` email and a 07700 900xxx number (the test environment refuses real-looking details).
2. On the new profile, open **Sign-in & access** → **Create sign-in** and note the setup code.
3. In a private browser window, go to <http://localhost:4300/activate>, enter the email and code, and choose a password. Sign in: you are in the Staff App as that person.
4. In the Staff App: **Me** → My details, Availability, Holiday (request a day), Report sickness, Documents.
5. Back on the website as the Home Manager for that home: **Holiday requests** → Approve, and **Record sickness** → "Reported in the Staff App".

## If something goes wrong

| Problem | Fix |
|---|---|
| "Node.js is not installed" | Install Node.js LTS, then close and reopen the window |
| An error mentioning `EADDRINUSE` or port 4300 | Ashmere Workforce is already running in another window. Use that one, or close it first |
| The page looks out of date after an update | Delete the `dist` folder and start again |
| Anything else | Copy the text in the black window and send it to the developer |
