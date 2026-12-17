# Payroll: rota approval and Sage 50 export preparation

Built 17 December 2026 from the owner's payroll specification. This stage prepares hours for payroll. It does not calculate pay, it does not produce payslips, and it does not connect to Sage. All data is fictional.

## How it works

1. **Payroll period.** Each period runs from the 20th to the 19th. The cut-off is the 19th, and the pay date is five working days later, skipping weekends and bank holidays. The Payroll screen picks the period being processed automatically. Between a cut-off and its pay date, that is the period just closed, until it is locked. At any other time it is the current period. The period is shown at the top of the screen, and an earlier or later one can be chosen.
2. **Home Manager review.** **Payroll** in the side menu shows the manager's own home:
   - every person on the home's rota or based at the home, with job role, contracted hours (pro rata for the period), shift count, unpaid breaks, rota hours, other pay categories and the total;
   - each person's shifts, with date, times, role, unpaid break, paid time, whether the shift changed after publishing, and their clocking;
   - sickness, holiday and other absence days;
   - flags for hours above contract and for hours worked at other homes.
3. **Exceptions.** These are worked out from the records each time the screen opens. Every exception marked "to deal with" must be dealt with before approval.

   | Exception | How it is dealt with |
   |---|---|
   | Draft (unpublished) rota change | Publish it or remove it on the rota. It cannot be settled with a note. |
   | Missing clock-out | Correct it in Attendance, or record "rota hours stand" with a note. No time is ever made up. |
   | Worked rota shift with no clock-in | "Rota hours stand" with a note, or an adjustment if the shift was not worked. |
   | Attendance not reviewed or queried (late, left early) | "Rota hours stand" with a note, or an adjustment. Rota hours are never reduced automatically. |
   | Extra time recorded | An adjustment, or "not paid". Extra time is never added automatically, even when it was accepted in Attendance. |
   | Clocked in with no rota shift | An adjustment, or "not paid". |
   | Actual times difference (Hours screen) | "Rota hours stand", or an adjustment. |
   | Call-out not reviewed | Reviewed by HR or Finance in Call-outs, after which it is included. Otherwise "not paid this period". |
   | Attendance correction waiting | Decide it in Attendance. |
   | Sickness or other absence in the period | Checked. No reason is shown. Sick pay is for Sage. |
   | Holiday request not decided | Decide it in Holidays, or mark it checked so it is left for the next period. |
   | Rota hours above contract (additional shifts) | Checked. Whether any of it is overtime is for Ashmere to confirm. |
   | Shift changed after publishing | For information only. |

   Several exceptions of the same kind can be settled together with one note. Each decision records the outcome, the note, who made it and when.
4. **Adjustments.** An agreed change to hours is an adjustment with a person, a pay category, a number of hours (plus or minus), and the reason and who agreed it. Adjustments are kept apart from the rota and audited. A mistake is voided, never deleted.
5. **Approve Payroll Hours.** This is possible only when nothing is left to deal with. The approval records who approved, the home, the period, the date and time, the rota version used, the comments, every exception and how it was dealt with, and the approved hours by person and category. The rota version is made up of the published versions used, the shift count, and fingerprints of the shifts and of the hours. If the rota or the hours change afterwards, the approval shows as **out of date**. It must then be withdrawn and approved again. Withdrawing keeps the original record.
6. **All homes and export (HR and Finance).** This view shows each home's approval status, approver, time and rota version. Each employee appears once, with hours against each home they worked at and by pay category. HR or Finance can set missing payroll references. When every required home has a current approval and nobody is missing a reference, HR or Finance confirm that the period is ready.
7. **Generate Sage 50 Payroll Export.** The export includes only approved hours and authorised adjustments. It is separated by pay category, and by home if that setting is on. It has one line per person, home and category, so there are no duplicate shifts or people. Every export stores:
   - an exact copy of the file, with its SHA-256 fingerprint;
   - a summary of people and hours by category and home;
   - an exception report listing anything left out, such as an unapproved home, a missing reference or an override;
   - who generated it and when.

   If approvals or exceptions are outstanding, the export is refused. An authorised user can override, which needs a reason. The reason and the checks that were overridden are recorded in the audit history and in the exception report.
8. **Lock.** Confirming that an export was imported locks the period. After that, changes to rota shifts, clocking, actual times and call-outs in the period are refused, and so are home adjustments and approval changes. A correction needs the "Correct a locked payroll period" permission and a reason. It is recorded separately, and a revised export can then be generated. The revised export shows which lines changed. The original export, its file and the original approvals are kept unchanged.

## Permissions (defaults, all changeable in Settings → Permissions)

| Permission | Default holders |
|---|---|
| View hours and pay periods (existing) | Home Manager, Deputy, Finance, HR (own home or all) |
| Approve payroll hours for own home | Home Manager |
| Approve payroll hours for other homes | Nobody (must be specifically granted) |
| Add payroll adjustments | Home Manager (own home), HR, Finance |
| Consolidated payroll (and Head Office approval, payroll references) | HR, Finance |
| Generate payroll export | HR, Finance |
| Override payroll export checks | HR, Finance |
| Correct a locked payroll period | HR, Finance |

Deputies can view their home's payroll but not approve it. A manager cannot open another home's payroll. The server returns "not found" for that. Staff and the technical administrator have no access. Sickness reasons and medical information never appear in payroll.

## Pay categories (examples)

Rota hours, Additional hours (agreed), Overtime (agreed), Maintenance call-outs and Holiday. Holiday hours are the hours entered on approved requests, shared across the days that fall in the period, and counted at the person's base home. The Sage pay element for each category is blank until Ashmere confirms it. The export shows "NOT SET" in that column.

## Settings (Settings → General, all examples)

| Setting | Default | Decision |
|---|---|---|
| Payroll export: separate hours by home | On | PY5 |
| Payroll export: include holiday hours | On | PY4 |
| Payroll: flag shifts with no clock-in | On | PY8 |

## The export file is provisional

The specification says not to invent or assume the Sage import format. Until the details below are confirmed, the file:

- is named `ashmere-payroll-<cut-off>-r<revision>-PROVISIONAL.csv`;
- starts with a line saying it is not a Sage import file;
- uses plain headings: payroll reference, employee number, surname, first name, home, pay category, Sage pay element, hours (decimal, two places).

It is for checking figures only. When Ashmere supplies the Sage details, the file layout is the only part that needs changing. The approvals, checks, storage and lock stay as they are.

## Outstanding owner decisions

| # | Decision | What the prototype does now |
|---|---|---|
| PY1 | Exact Sage 50 product and version | Unknown. The export is provisional. |
| PY2 | Payroll reference format | Fictional `TEST-0001` style references |
| PY3 | Sage import file format and column headings | Provisional CSV, described above |
| PY4 | Pay categories and enhancements (nights, weekends, bank holidays, sleep-ins); whether holiday is sent as hours | Five example categories; holiday included as hours; no enhancements |
| PY5 | Whether hours must be split by home, department or pay type | Split by home and pay category |
| PY6 | Who may approve Head Office hours, and whether HR or Finance may approve for a home | HR and Finance approve Head Office. Approving another home needs a separate permission, held by nobody. |
| PY7 | Who may override export checks and correct a locked period | HR and Finance |
| PY8 | Whether a worked shift with no clock-in must be flagged | Flagged; the rota hours stand only with a note |
| PY9 | Whether handover time is paid (existing decision P5) | Shown, not added |
| PY10 | Whether any additional hours above contract count as overtime, and the threshold | Flagged for checking only. The existing 40-hour example label is not used for pay. |
| PY11 | Whether a Home Manager may approve a period that includes their own hours | Allowed. Not checked. |
| PY12 | Whether approval is allowed before the cut-off | Allowed, with a warning that later shifts are scheduled, not yet worked |
| PY13 | Retention of exports and approvals | Kept indefinitely (retention not decided) |

## Tests

- `tests/integration/payroll.test.ts` has 19 tests. They cover:
  - the period and pay date, and access for staff, the administrator, other homes' managers and Deputies;
  - rota hours from published shifts only;
  - early clock-out and extra time flagged without changing rota hours;
  - adjustments needing a reason and the same person;
  - no clock-in and no times invented;
  - sickness without reasons;
  - draft changes blocking approval;
  - the approval record, and the approval going out of date after a rota change, then being withdrawn and re-approved;
  - the consolidated view with each employee once;
  - export blocks and audited override;
  - the full export: headings, no duplicates, totals equal to the approvals, the exact stored copy, and download permission;
  - missing payroll references;
  - the lock blocking rota and payroll changes;
  - a correction after lock and the revised export, with the original kept;
  - holiday spread across periods.
- `tests/e2e/payroll.spec.ts` covers a Home Manager dealing with exceptions and approving in the browser, another manager being refused, and HR's consolidated view, blocked export, override and file download.
- `tests/persistence/check-persistence.mjs` checks that a payroll approval and the Sage set-up survive a restart and a forced kill.

Passing tests are not approval for live payroll use. The specification asks for the payroll workflow to be tested independently before any live use.
