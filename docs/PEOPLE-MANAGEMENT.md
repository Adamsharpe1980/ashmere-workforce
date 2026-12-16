# Stage 4: People management (probation and reviews, staff checks, policies, recruitment)

Built after the owner's go-ahead on 16 December 2026 ("crack on with the rest of the development"). Training stays as built in stage 3 until the Training Matrix specification arrives. Nothing here touches payroll.

Every rule that needs an Ashmere decision is entered per record (a probation end date, a next-meeting date, a recheck date, a sign-off deadline) or held as an example setting or example reference data marked **Example**. No probation length, supervision or appraisal frequency, check renewal period, DBS level, sign-off deadline or retention period is assumed.

## Changes after the owner's review (16 December 2026)

| Point raised | What changed |
|---|---|
| Distinguish shared, private and confidential notes | A meeting record now has three parts. **Summary**: shared with the employee. **Private manager notes**: managers and HR (review.view), never the employee. **HR confidential notes**: a new permission, **review.confidential** (HR only by default). Without it the field is not returned at all, cannot be written, and its existence is not shown. Every view of records holding confidential notes is logged (`review.confidential_viewed`). Staff never receive either private part. |
| Recruitment administrator scope | The role is now **granted per home** (like Home Manager), not organisation-wide, and no longer includes staff check status. The fictional recruiter has Sutton Court and Sutton Lodge only. People who can only view recruitment (Deputies) see candidates' names and stages but **not their contact details**. The recruitment administrator cannot see employee records, checks, reviews or the rota, and cannot create the employee record (HR does). |
| Keep leavers' records | Confirmed and tested: when someone leaves, nothing is deleted. Meetings, actions, probation, checks, policy confirmations, documents and history stay, and HR can still open every tab. New meetings cannot be recorded for a leaver and their sign-in stops working. No retention period is applied: deletion waits for Ashmere's retention rules. |
| New starter readiness | The new starter checklist and the New starters list show one status: **Ready for first shift**, **Awaiting checks** (a check the role needs is missing, pending or not cleared) or **Onboarding outstanding** (another "before the first shift" item is open). It names what is missing and how many other items are still open. |
| Examples stay examples | Editing an example setting, check type, policy, course or competency **no longer removes the Example mark**. It is removed only when someone ticks "Ashmere has approved this", which is recorded in the audit history (`example.approved`). Placeholder policies also show the Example mark in the Staff App. |

Database change: migration `006_people_management_review.sql` adds `people_review.hr_confidential_notes` and `setting.approved_by` / `approved_at`, makes the recruitment administrator role home-scoped and removes its staff-check permission. An existing organisation-wide recruitment administrator grant is left as it is (an administrator should replace it with per-home grants); resetting the test data applies the new grants.

## What is built

### Probation, supervision and appraisals
| Where | What |
|---|---|
| People management → Probation & reviews | Everyone in the homes you can see, with last and next supervision, last and next appraisal, probation end and open or overdue agreed actions. Filters: needs attention, on probation, everyone. Counts of overdue, due soon (example 14 days) and "no date set". |
| Employee profile → Probation & reviews | Record a probation with an entered end date; extend it (with a reason); record the outcome (completed, not passed, cancelled). Record a supervision, appraisal or probation review: date, summary, **private notes**, next due date, agreed actions, and whether to share now. Edit a record (a shared summary needs a reason; an acknowledged summary is fixed). Agreed actions: add, mark done, cancel (with a reason). |
| Staff App, Me → Probation and reviews | Probation status and end date. Shared meeting notes, with **I have read this** and an optional comment. Their own actions, which they can mark as done. Private notes are never sent to the Staff App. |
| Staff App, Home | "Meeting notes to read" when something is waiting. |

Nobody records their own meetings or manages their own probation. Supervision and appraisal records are kept against the home where the manager holds the permission, so a manager at a second home can record a supervision for someone who works there.

### Staff checks (compliance)
| Where | What |
|---|---|
| People management → Staff checks → Who has what | Each person against each check type: in place, recheck due soon, recheck overdue, expired, pending, needs HR review, missing, not required. Counts and "only people with something to do". |
| People management → Staff checks → Check types | DBS, right to work, references and driving licence are loaded as **examples**. HR can add types (for example a professional registration), choose which job roles need each one, and whether a reference number is kept. Changes are audited. |
| Employee profile → Checks & starter | The person's checks. **HR** sees and records the reference (certificate number, share code), HR notes, an optional scan (stored as an HR-only document), the expiry shown on the document and a recheck date. A new record replaces the previous one; a record can be withdrawn with a reason. **Managers and the training lead** see only whether each check is in place. |
| Staff App, Me → My checks | The checks their role needs and whether each is in place. No references or notes. |
| Weekly rota | New check **COMPLIANCE_GAP**: putting someone on a shift when a check their role needs is missing, expired, pending or needs HR review. Example setting: warning (needs a reason); can be off or block. |

### Policies and sign-off
| Where | What |
|---|---|
| People management → Policies | Every policy: who it applies to, current version, how many have signed, sign-by date, and overdue sign-offs. |
| Policy page | Current version text and/or PDF. Sign-off by home and the list of people still to sign (filtered to the homes you can see). Version history with confirmation counts. Add a version: version number, in-force date, what changed, text and/or PDF, whether sign-off is needed, optional sign-by date, publish now or save as a draft. Edit the title, category and who it applies to (job roles, or everyone), or withdraw it. |
| Staff App, Me → Policies | Policies that apply to their role. Read the text or open the PDF, tick "I have read and understood", confirm. A new version needs confirming again; earlier confirmations stay with the earlier version. |
| Staff App, Home | "Policies to read and sign" when something is waiting. |

The three policies in the test data are **fictional placeholders** and say so in their text. No Ashmere policy wording has been invented.

### Recruitment and new starters
| Where | What |
|---|---|
| People management → Recruitment → Vacancies | Vacancies by home with status (draft, open, on hold, closed, filled), posts, closing date and candidates at each stage. Add or edit a vacancy. |
| Vacancy page | Candidates in columns: applied, shortlisted, interview, offered, accepted, and a closed list (not progressed, withdrawn, new starter created). Open a candidate to move them to an allowed next stage (interview needs a date and time; not progressed or withdrawn needs a note), add notes, and see the history. |
| Candidate → Set up as a new starter | For an accepted candidate: enter a start date and the employee record is created through the normal route (employee number, history, fictional-data guard), the candidate is marked "new starter record created", the vacancy is marked filled when every post is taken, and the home's managers are told. |
| Recruitment → New starters | Everyone with new starter checklist items still open, with the number marked "before the first shift". |
| Employee profile → Checks & starter | The **new starter checklist** (example items). Right to work, DBS and references tick themselves from the person's checks; Staff App sign-in ticks itself when the person has set their password; "policies read and signed" ticks itself when nothing is left to sign. Other items are ticked by hand or marked not needed (with a reason). |

Only fictional candidates can be entered: an @example.test (or example.com/.org/.net) email and a 07700 900xxx phone number.

## Permissions (defaults, editable in Settings → Permissions)

| Permission | Granted to | Meaning |
|---|---|---|
| review.view | Home Manager, Deputy, HR | See probation, meeting records (including private manager notes) and actions |
| review.confidential | HR | Read and write HR confidential meeting notes (every view logged) |
| review.manage | Home Manager, Deputy, HR | Record meetings, probation and actions |
| compliance.view | Home Manager, Deputy, HR, Training lead | See whether checks are in place |
| compliance.manage | HR | Record checks and see references, HR notes and scans; set up check types |
| policy.view | Home Manager, Deputy, HR, Training lead | See policies and sign-off progress |
| policy.manage | HR, Training lead | Add policies, publish versions |
| recruitment.view | Home Manager, Deputy, HR | See vacancies and candidates |
| recruitment.manage | Home Manager, HR | Add vacancies and candidates, move stages |

New role: **Recruitment administrator**, granted per home (recruitment.view and recruitment.manage for those homes only). Fictional user: Sam Kettering (Sutton Court and Sutton Lodge). Creating the employee record from a candidate also needs employee.manage (HR), so the recruitment administrator hands over to HR at that point. Ticking manual checklist items needs employee.manage or recruitment.manage at the person's base home.

Home Managers and Deputies see their own home only. Someone who cannot see a person gets "not found". Staff use only `/api/me/...` routes, which return their own records.

## Audit history

Recorded: probation started, extended and closed; meetings recorded, changed, shared and acknowledged; actions added, done and cancelled; checks recorded and withdrawn; check types changed; policies added and changed, versions added and published, each confirmation; vacancies added and changed; candidates added and moved; new starter records created; checklist items ticked. The audit text never contains a check reference, HR notes or a meeting's private notes.

## Database changes

- **Migration `005_people_management.sql` adds 15 tables:**
  - `probation`, `people_review`, `agreed_action`
  - `compliance_type`, `compliance_requirement`, `compliance_record`
  - `policy`, `policy_audience`, `policy_version`, `policy_acknowledgement`
  - `vacancy`, `candidate`, `candidate_event`
  - `onboarding_template_item`, `onboarding_task`
- **Reference data** (added on start to an existing database, never overwriting changes): the eight permissions above with their default grants, the Recruitment administrator role, the example check types with example role requirements, the example new starter checklist, and two example settings.
- **Migrations run automatically on start.**

## Fictional test data added

- Sam Kettering (recruitment administrator).
- DBS and right-to-work records for everyone. Some have a fictional recheck date (to show "due soon"), one has a fictional time-limited right to work, and two people **with no shifts** have deliberate gaps (pending DBS; expired right to work), so the generated rota shows no new warnings.
- Harriet Bulwell, a fictional recent starter at Sutton Lodge on probation (ending soon), with a probation review waiting to be acknowledged and one policy to sign. Wesley Oakes (starting in two weeks) has a probation recorded, a pending DBS and a new starter checklist.
- About 110 supervision and appraisal records with a mix of overdue, due soon, booked and not set, some with private notes, comments and actions.
- Three placeholder policies with partial sign-off (one overdue).
- Five vacancies across the homes with eight candidates at different stages, including an accepted candidate ready to be set up as a new starter.

## Owner decisions this stage needs

1. **Probation:** length, whether it can be extended and by how much, who confirms the outcome, and what letters follow.
2. **Supervision and appraisal:** how often each is due (by role?), what a supervision must cover, whether staff can comment, and whether a form or template is needed.
3. **Staff checks:** which checks each role needs; DBS level and update-service use; how and when right to work is rechecked; how many references and of what kind; professional registrations (for example for nurses, if any); and what happens on the rota when a check is not in place (setting: warning today).
4. **Who sees check detail:** today only HR sees references, notes and scans. Confirm, or name others.
5. **Policies:** the policy list, who each applies to, sign-off deadlines, how often policies are reviewed, and who may publish (today HR and the training lead).
6. **Recruitment:** the stages Ashmere uses, who may see candidates at each home, whether a separate recruitment administrator role is wanted, and what is kept about unsuccessful candidates.
7. **New starter checklist:** the real steps, which must be done before a first shift, and who ticks them.
8. **Retention:** how long meeting records, check records and scans, candidate records (successful and unsuccessful) and policy confirmations are kept.
9. **"Due soon" window:** example 14 days for meetings, probation ends and check rechecks.
10. **HR confidential notes:** who besides HR (if anyone) may read them, and what they may be used for.
11. **Recruitment access:** whether recruitment administrators are wanted, for which homes, and whether Deputies should see candidates at all.
12. **Approving examples:** who in Ashmere approves each example (settings, check types, policies, courses), so the Example marks can be removed.
13. **Leavers:** how long each kind of leaver record is kept and who may still see it. Nothing is deleted until this is decided.

## Not built in this stage (by design)

- Payroll of any kind, and any live connection to a payroll or HR system.
- External DBS or right-to-work services, job boards, or email to candidates.
- Changes to training beyond stage 3 (waiting for the Training Matrix specification).
