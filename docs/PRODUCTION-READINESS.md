# Before any real use

The step-by-step go-live checklist is in [GO-LIVE.md](GO-LIVE.md).

This prototype must not hold real staff information. Before a production version:

## Decisions for the owner
- Approve or change each assumption in [ASSUMPTIONS.md](ASSUMPTIONS.md), especially the horizon method, permissions matrix, overtime and rest values, break and handover pay treatment, and pay period start.
- Confirm legal working-time, rest and staffing requirements with a qualified adviser. The prototype deliberately contains none.
- Data protection: a DPIA, retention periods for rota history, absence and audit records, employee documents, employment history and leavers' records, and who may see health-related information.
- The stage 2 decisions D-E1 to D-E10 in [EMPLOYEE-RECORDS.md](EMPLOYEE-RECORDS.md).
- The stage 4 decisions in [PEOPLE-MANAGEMENT.md](PEOPLE-MANAGEMENT.md), especially which staff checks each role needs, who may see check detail, and retention for meeting records, check scans and unsuccessful candidates.
- Real policies must be uploaded by Ashmere; the placeholder policies in the test data must not be carried into a live system.

## Security
- Hosting in a managed UK or EEA environment with HTTPS, backups, monitoring and point-in-time recovery.
- Sign-in through Microsoft 365 / Entra ID single sign-on with MFA for managers, HR and Finance. Remove the shared test password and the test account list.
- Secrets in a vault, not files. Separate test and production environments; production data never in test.
- Penetration test and accessibility audit (WCAG 2.2 AA).
- Rate limiting at the edge; secure cookie flag; session review.
- Field-level encryption or tighter separation for confidential reasons and sickness details.
- Remove the fictional-data guard (`server/src/people/fictional.ts`) only in the production build.
- Move employee documents from the database to encrypted file storage with virus scanning.

## Integrations
- Real staff records from the HR system (not typed in), with leavers deactivated automatically.
- Payroll: the approval workflow and a provisional export are built (see PAYROLL.md). Before any live use the Sage 50 import layout, pay elements and payroll reference format must be confirmed, and the workflow independently tested. No direct Sage connection.
- Push notifications or SMS for urgent cover, with opt-in and quiet hours: add an adapter in `server/src/notify/channels.ts`.
- The Staff App as an installable app (PWA or native), with offline viewing of the published rota.

## Operational
- Support model, training for Home Managers, and a rollout plan home by home.
- Load testing for all homes and staff.
- Clock-in: decide whether clocking must happen on site (location or device checks are not built), and how approved attendance feeds pay.
- Retention periods for attendance, absence, medical and training records, and a confidential-records access review for HR.
