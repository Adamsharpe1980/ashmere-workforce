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
| A25 | One shared test password for fictional accounts, shown on the sign-in page in the test environment only. Real deployment needs individual credentials and SSO or MFA. | Test only |
| A26 | Notifications are in-app only (Staff App inbox and the website bell). | Production step |
| A27 | Actual times are entered by managers for testing; there is no clocking-in. | Production step |
