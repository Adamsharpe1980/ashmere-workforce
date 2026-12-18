# Before real staff information goes in

Written 18 December 2026, when the owner asked to clear the data and go live. The empty start (`empty-start.bat`, `npm run db:empty`) gives a clean organisation with no people. The build is still the test build, though, and it refuses real contact details on purpose. Ashmere Workforce will hold sickness and absence records, pay hours and contact details, so these steps come first. They are listed in order.

## 1. Hosting (waiting on the Geostream quote)

- A UK-hosted server or managed service with HTTPS and a valid certificate (no plain HTTP).
- A managed PostgreSQL database in place of the embedded one, with encryption at rest.
- Automatic daily backups with point-in-time recovery, and **one test restore done and recorded**.
- Monitoring and alerts for downtime and errors. Server and database patching agreed with the host.
- Separate test and live environments. Live data is never copied into test.

## 2. Sign-in and secrets

- Sign-in through Microsoft 365 (Entra ID) with multi-factor authentication for managers, HR, Finance and administrators. Staff sign-in agreed: Microsoft 365, or the current individual setup codes with strong passwords.
- Remove the shared test password, the test-account list on the sign-in page and the "test environment" banner, and switch the fictional-data guard off. All three happen in the production build only.
- Secure cookies (HTTPS only), rate limiting at the edge, and secrets kept in the host's secret store, not in files.

## 3. Data protection

- A **data protection impact assessment (DPIA)**. Sickness and medical information is special category data under UK GDPR.
- A privacy notice for staff explaining what the system holds and why, and an update to Ashmere's record of processing.
- A data processing agreement with the host.
- **Retention periods** for absence, medical documents, attendance, payroll exports, audit history, recruitment and leavers. These are open decisions in the decisions register. Nothing is deleted at present.
- Confirmation of who may see confidential HR information (decisions register items 17, 23, 30, 49 and 53).

## 4. Settings that must be confirmed, not left as examples

Every setting marked **Example** is listed in the acceptance test plan's decisions register: breaks, rest and hours warnings, clock-in thresholds, holiday year and entitlement basis, staff checks per role, policies, and payroll (PY1 to PY13). Example values are not Ashmere rules. Confirm or change each one in Settings, and tick it approved.

## 5. Checks before people rely on it

- A short independent security review (penetration test) of the live set-up.
- The acceptance test plan run on the live set-up by the people who will use it.
- **A pilot at one home first.** Run the rota and staff records for a few weeks alongside the current method before the other homes join.
- Payroll stays on the current method until the Sage 50 layout is confirmed and the workflow has been tested independently, as the payroll specification requires.

## 6. Loading real records

- Load employees from the HR records rather than retyping them, and check a sample against the source.
- Give each person their own sign-in with a setup code. No shared logins.
- Load policies from Ashmere's own documents. The placeholder policies in the test data are not used.

## What can be done today

- Run the empty start, sign in as the administrator, and try out the structure: homes, shift patterns, staffing guides, job roles, permissions and training courses. Use fictional names only.
- Settle the example settings and the decisions register.
- Send the Sage 50 details for the payroll export.
- Choose the host. Once the hosting is chosen, the technical parts of steps 1 and 2 can be prepared quickly.
