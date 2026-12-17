# Architecture

Ashmere Workforce is a single Node.js application: a JSON API and the two web front ends (Management Website and Staff App), backed by PostgreSQL. It is a new, self-contained codebase.

```
browser ── Management Website (/), Staff App (/staff)   React 19 single-page app, built by Vite into dist/web
   │  same-origin HTTPS in production; http://localhost:4300 in the prototype
   ▼
Fastify 5 API (/api/*)                                   server/src
   ├─ auth/        sessions, password hashing, permission checks
   ├─ routes/      auth, manage (rota, cover, hours, audit), staff (/api/me), admin (settings, permissions, users)
   ├─ rota/        business rules: checks, service (shifts, copy, publish, horizon, coverage), cover, swaps, hours, maintenance
   ├─ lib/         time (Europe/London), payroll calendar, settings, audit, notifications, clock
   └─ db/          connection pool, migrations, embedded PostgreSQL
   ▼
PostgreSQL 18 (embedded in .data/postgres, or any server via DATABASE_URL)
```

## Key design decisions

- **One shift row = one position.** A shift is a position on a day (for example "Sutton Court, Early, Care"). It is either assigned to a person or vacant. Coverage counts filled positions against the home's usual staffing guide.
- **Draft and published.** New shifts are drafts and invisible to staff. Publishing is per home, department (rota section) and date range, so rotas can be published in stages. Each publication keeps a snapshot so later changes can be compared. A shift added inside an already-published range goes live straight away and needs the "change published shifts" permission.
- **Time.** All rota times are wall-clock Europe/London. A shift belongs to the date it starts. Start and finish are stored as instants (`timestamptz`), so overnight shifts and clock changes are exact. Paid time = scheduled time − unpaid break; paid breaks stay inside paid time; handover is shown separately.
- **Checks run on the server every time someone is placed on a shift** (manager edit, copy week, cover approval, swap approval). Levels:
  - *block*: inactive, role not held, off sick, double-booked at any home
  - *override*: not authorised at the home; only users with the override permission, with a reason (or always blocked, by setting)
  - *warning*: individual restrictions and example rest and weekly-hours limits; a reason is required to proceed and is stored
  - *info*: over contracted hours
- **Permissions are data.** Roles hold permissions (`role_permission`); users hold roles scoped to a home or the whole organisation (`user_role`). HR can change the matrix in Settings; every change is audited. Every API call is checked on the server; the front end only hides what you cannot use.
- **Audit is append-only.** `audit_event` rows are written in the same database transaction as the change, and database triggers reject UPDATE, DELETE and TRUNCATE.
- **Notifications** are stored per user and shown in the Staff App inbox and the Management Website bell. (Push, SMS or email delivery is a production step.)
- **Confidential data is separated.** Restriction reasons and sickness detail live in separate tables (`restriction_confidential`, `absence_confidential`). Managers see only the operational wording. Viewing reasons is audited.
- **Nothing is allocated automatically.** Cover suggestions are ranked, but a manager always chooses and approves.

## Database

79 tables (migrations up to `008_payroll.sql`, which adds the payroll tables `payroll_pay_category`, `payroll_period`, `payroll_home_approval`, `payroll_exception_note`, `payroll_adjustment` and `payroll_export`, and `employee.payroll_reference`), created by `db/migrations/001_init.sql` (stage 1), `002_employee_records.sql` (stage 2), `003_hr_programme.sql` and `004_attendance_missed_clock_out.sql` (stage 3) and `005_people_management.sql` (stage 4), applied automatically on start. Stage 4 server code is in `server/src/hr/` (reviews, compliance, policies, recruitment) with routes in `server/src/routes/people-mgmt.ts`; screens in `web/src/pages/hr/People.tsx` and `web/src/staff/People.tsx`. Stage 3 server code is in `server/src/hr/` (attendance, absence, holiday, training) with routes in `server/src/routes/hr.ts`; screens in `web/src/pages/hr/` and `web/src/staff/Hr.tsx`; migrations are tracked in `schema_migration`.

| Area | Tables |
|---|---|
| Organisation | `location`, `rota_section`, `department`, `role_group`, `job_role` |
| People | `employee` (CHECK `is_fictional = true`), `employee_authorised_role`, `employee_location_authorisation`, `restriction`, `restriction_confidential`, `fixed_working_pattern` |
| Access | `user_account`, `user_session`, `app_role`, `permission`, `role_permission`, `user_role` |
| Configuration | `setting`, `bank_holiday`, `shift_type`, `staffing_guide` |
| Rota | `shift`, `shift_override`, `publication`, `staffing_variation` |
| Absence and cover | `absence`, `absence_confidential`, `cover_request`, `cover_target`, `cover_response`, `help_request`, `swap_request` |
| Hours | `call_out`, `actual_time` |
| Employee records (stage 2) | `emergency_contact`, `employment_history`, `availability`, `leave_entitlement`, `leave_request`, `sickness_report`, `document_category`, `employee_document` |
| Messaging and history | `notification`, `notification_delivery`, `audit_event` |

## Security in the prototype

- Individual accounts only; passwords hashed with scrypt; sessions are random tokens stored as SHA-256 hashes, in an `HttpOnly`, `SameSite=Strict` cookie, expiring after 10 hours.
- Five failed sign-ins lock an account for 15 minutes (audited). Technical administrators can unlock or deactivate accounts; deactivation ends sessions at once.
- Every change request must carry the `x-aw-request` header (cross-site request protection), plus strict security headers (Content-Security-Policy, no framing, no sniffing).
- The server binds to `127.0.0.1` only.
- `AW_ENV=production` stops the server from starting.

## Front end

`web/src`: `pages/` (one per screen), `staff/StaffApp.tsx` (the phone-sized Staff App), `components/` (rota grid chips, shift drawer, cover panel, assign dialog, modals), `styles.css` (Ashmere design tokens), `brand.ts` and `public/brand/` (logo and photographs).

### Screens

Management Website: Dashboard · Weekly rota (visual grid with drag-and-drop, coverage row, vacancies row, add/edit/remove, copy previous week, positions from usual pattern, publish) · Four-week plan · Published versions (snapshot comparison) · Record sickness · Vacancies & cover · Swap requests · Employees and employee record (homes, roles, restrictions) · Maintenance call-outs · Hours & pay periods (planned v actual) · Payroll (home review and approval; all homes, export, lock and corrections; see [PAYROLL.md](PAYROLL.md); server code in `server/src/payroll/` and `server/src/routes/payroll.ts`) · Audit history · Settings & permissions · User accounts · Notifications.

Staff App: Home (next shift, alerts) · My rota (published shifts only; request a swap; "I can't work this") · Extra shifts (volunteer or decline) · Swaps (accept, decline, withdraw) · Inbox · Me (My details, My job, Availability, Holiday, Report sickness, Documents, Change password). Set up your sign-in (`/activate`).

Stage 2 Management Website screens: Employees directory and profile tabs, Add employee, Holiday requests, sickness reported in the Staff App. Server code for stage 2 is in `server/src/people/` and `server/src/routes/people.ts`; see [EMPLOYEE-RECORDS.md](EMPLOYEE-RECORDS.md).
