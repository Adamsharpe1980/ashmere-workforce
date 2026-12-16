# Employee Records and Staff App (stage 2)

Stage 2 adds one central employee record per person, the Management Website screens to run it, and the first Staff App functions built around it. The rota (stage 1) is unchanged apart from the extra checks listed under "Links to the rota".

All people, contact details and documents are fictional. The server refuses anything that looks real (see "Fictional-data guard").

## What is built

### Management Website

| Screen | What it does | Who can use it (defaults) |
|---|---|---|
| Employees (directory) | Search; filter by home and by status (current, active, temporarily not working, left, all); shows job, base home, contract, homes they can work at, extra roles, restrictions and sign-in state | HR (all homes); Home Manager and Deputy (their home, including visiting staff) |
| Add employee | Name, work email, mobile, start date, base home, job role, contract and hours. Gives the next employee number (AW-####) and authorises the base home | HR |
| Profile → Overview | Employment summary, homes, extra roles, working restrictions, upcoming shifts. Change job or contract; change status | Viewing as above; changes by HR |
| Profile → Personal & contacts | Address, personal email, mobile, up to 3 emergency contacts | HR, Home Manager and Deputy see; HR and Home Manager edit |
| Profile → Availability & pattern | Weekly availability (available, unavailable, limited hours); fixed working pattern (for staff not on the rota) | Managers and HR |
| Profile → Holiday | Balance for the leave year, requests, approve or decline, request on someone's behalf, set entitlement | Approve: Home Manager, Deputy, HR. Entitlement: HR |
| Profile → Documents | Upload PDF, PNG or JPEG; who can see it (employee, managers, HR only); expiry date; remove with a reason. Every opening is recorded | View: Home Manager and HR (not HR-only files for managers). Upload and remove: HR |
| Profile → Sign-in & access | Create or reset the person's own Staff App sign-in (one-time setup code); give and remove website roles | HR |
| Profile → History | Employment history (start, job, home, hours, contract, status, leaving) and change history (who changed what, without the personal values) | HR, Home Manager, Deputy |
| Holiday requests | Requests waiting for a decision at the selected home | Home Manager, Deputy, HR |
| Record sickness | New card: "Reported in the Staff App", to record as an absence (which frees the shifts) or close | Anyone who records sickness |

### Staff App

| Area | State |
|---|---|
| Secure individual sign-in | Built. HR gives a one-time setup code in person; the person chooses their own password at `/activate`. No shared logins |
| My rota | Built (stage 1). Now also shows shifts at every home they work at |
| Me → My details | Built. View and edit contact details, address and emergency contacts. Name and work email are changed by HR |
| Me → My job | Built. Employee number, job, base home, homes, contract, start date, working pattern, restrictions (operational wording only) |
| Me → Availability | Built. Changing it tells their managers |
| Me → Holiday | Built: request, cancel, see balance. Balance shows "Not set" until HR enters an entitlement |
| Me → Report sickness | Built: first day off, expected return, a short message. Managers record it; no health detail is required |
| Me → Documents | Built: only documents marked "employee" for themselves |
| Me → Change password | Built. Signs them out on other devices |
| Extra shifts, Swaps, Inbox | Built (stage 1) |
| Payslips | **Not started.** Shown as "Coming later". Waits for the payroll decision |
| Training records | **Not started.** Shown as "Coming later" |

## Permissions added

Permissions are data and can be changed in Settings → Permissions. These are the starting grants:

| Permission | What it allows | HR | Home Manager | Deputy | Finance | Staff |
|---|---|---|---|---|---|---|
| `employee.view` (existing) | See records at their homes | all homes | own home | own home | – | – |
| `employee.personal` | Address, personal email, emergency contacts, change history | ✓ | ✓ | ✓ | – | – |
| `employee.edit` | Edit contact details, availability | ✓ | ✓ (base home) | – | – | – |
| `employee.manage` | Add employees, change job, hours, status, extra roles | ✓ | – | – | – | – |
| `documents.view` | Open employee and manager documents | ✓ | ✓ | – | – | – |
| `documents.manage` | Upload, remove, and open HR-only documents | ✓ | – | – | – | – |
| `leave.approve` | Approve or decline holiday | ✓ | ✓ | ✓ | – | – |
| `leave.entitlement` | Set holiday entitlements | ✓ | – | – | – | – |
| `access.manage` | Create sign-ins, give and remove roles | ✓ | – | – | – | – |

Staff use their own record only, through `/api/me/...`. The server takes the employee from the signed-in session, so a staff member cannot name another person. Asking for someone else's record, document, holiday request or sickness report returns "not found".

Other safeguards: nobody can change their own roles; the System Administrator role cannot be given from the website; at least one HR account must remain; confidential restriction reasons and sickness details remain HR-only (stage 1 rules).

## Links to the rota

The allocation checks now use the employee record:

| Check | Level | When |
|---|---|---|
| `NOT_STARTED` | Block | Shift is before their start date |
| `LEFT` | Block | Shift is after their last working day |
| `NOT_WORKING` | Block | Status is "temporarily not working" |
| `ON_LEAVE` | Block | Approved holiday covers the date |
| `UNAVAILABLE` | Warning | They said they are unavailable that day, or the shift is outside their limited hours |

Status changes and approved holiday take the person off shifts that have not started and leave them vacant, so they show in Vacancies & cover. Rota managers at each affected home are notified.

## Notifications

Every notification is stored once and has a delivery row per channel (`notification_delivery`). In-app delivery is immediate. Other channels (`push`, `email`, `sms`) have a small adapter interface in `server/src/notify/channels.ts`. A background job sends pending deliveries every minute, retries failures up to 5 times, and marks a channel "skipped" when no adapter is set up.

The setting **Notification channels** is `in_app` now. Switching it to `in_app_and_push` queues push deliveries; they are marked "skipped" until a push service adapter is added. No push service is connected.

## Database changes

Migration `db/migrations/002_employee_records.sql`, applied automatically on start:

- `employee`: preferred name, employment status (active, not working, left), end date, personal email, address lines, town, postcode.
- `user_account`: must set password, setup code (stored hashed), code expiry, password changed time.
- New tables: `emergency_contact`, `employment_history`, `availability`, `leave_entitlement`, `leave_request`, `sickness_report`, `document_category`, `employee_document`, `notification_delivery`.

On an existing database the app also adds the new permissions, document categories and settings. It does not change a permission an owner has already edited.

## Fictional-data guard

In this test environment the server only accepts:
- emails at `example.test`, `example.com`, `example.org` or `example.net`
- Ofcom drama phone numbers (07700 900xxx, 0115 4960xxx, 01632 960xxx)
- postcodes starting `ZZ99`

This must be removed for a production version (see PRODUCTION-READINESS.md).

## Owner decisions this stage needs

None of these are assumed. Each is a setting, a permission or an empty value until the owner decides.

| # | Decision | Prototype now |
|---|---|---|
| D-E1 | Holiday entitlements and how they are worked out (hours or days, pro rata, bank holidays, carry-over) | No entitlement assumed. HR types a figure per person; seeded figures are marked "fictional example" |
| D-E2 | Leave year start | Example setting: 1 January |
| D-E3 | Retention periods for documents, history, sickness reports and leavers' records | Nothing is deleted. Removing a document clears the file and keeps a record of the removal |
| D-E4 | Who may see and edit personal details (Deputies? Finance?) | Deputies see but cannot edit; Finance sees none. Change in Settings → Permissions |
| D-E5 | Should Home Managers add employees or change status, or HR only? | HR only |
| D-E6 | Should availability ever block allocation? | Warning only |
| D-E7 | Document categories and who sees each by default | Six example categories; identity and DBS are HR-only |
| D-E8 | Push notification service, and whether staff opt in | Not connected. Architecture ready |
| D-E9 | Payslips and training records in the Staff App | Not started, shown as "Coming later" |
| D-E10 | Production sign-in (Microsoft 365 / Entra ID single sign-on and MFA for managers) | Setup codes and passwords for the prototype |
