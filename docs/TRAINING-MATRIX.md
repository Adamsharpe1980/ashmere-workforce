# Training matrix and trackers

Built from Ashmere's spreadsheet **"Course, Role, Cost"** (received 17 December 2026). Staff in the app are still fictional.

## What was built

**Management Website → Training**

| Tab | What it shows |
|---|---|
| Training matrix | Everyone (in the homes you can see) against every course their role needs. Filters: home, job role, **role group** (the rows of the sheet), **course group**, search, and "only people with something to do". Hover a cell for dates; the column header shows course length and renewal. |
| **Training tracker** (new) | Overdue now (missing or expired), due in the next 30 days, due in the next 3/6/12/24 months, and certificates waiting to be checked. Month-by-month forecast, totals by home, the courses with the most to do, and the full list with a CSV download. Every figure shows training time in hours. **People with the "See training costs" permission also see the estimated cost.** |
| Certificates to check | Unchanged: verify or reject evidence sent from the Staff App. |
| HR and quality report | Unchanged, now using the sheet's courses. |
| Courses & competencies | Every course with its renewal, length and the job roles that need it (click a cell to change it; audited). A note shows where the sheet was unclear. **Hourly rates** for cost estimates and which rate each job role uses (cost permission only). |

**Staff App → Me → My training** (and a "My training" card on the Home screen)

- Percentage in date with a progress bar, and counts: to do now, due soon, being checked, up to date.
- "To do now", "Due soon" and "Being checked" lists, each course with its length and how often it renews.
- "Coming up in the next year" list of renewal dates.
- "Up to date" folded away underneath. Certificate upload works as before.
- Staff see only their own training and never see rates or costs.

## How the spreadsheet was read

- **Renewal:** "Annual" = 12 months, "2 years" = 24, "three years" = 36, blank = done once (no renewal). A record's expiry = completion date + renewal.
- **Course length:** the "Course time (MINS)" row, checked against the "Minutes" sheet.
- **Who needs what:** "yes" on the "Role and courses" sheet = required; "no" = not needed. The orange cells are the "no" cells; no cells were coloured blue ("change"), so nothing was changed on that basis.
- **Cost estimate:** hourly rate × course length. It is paid training time only, not course fees. Totals on the sheet (for example 7,140.15) were not imported; the app works its own totals from the people in it.

### Role groups mapped to job roles

| Sheet row | Job roles in the app |
|---|---|
| care assistant | Care Assistant, **Senior Care Assistant, Second Senior** (sheet has no senior row) |
| deputy & managers | Manager, Deputy Manager |
| activities/hairdresser | Activities Coordinator, Hairdresser *(new job roles)* |
| kitchen | Chef, Kitchen Assistant |
| domestic | Domestic, **Housekeeper** (sheet has no housekeeper row) |
| maintenance | Maintenance |
| office staff | Administrator *(new job role)* |
| volunteer | Volunteer *(new job role)* |

The four new job roles are not on the rota. Five fictional people were added in them so they show in the matrix.

### Where the sheet was unclear (each shows as a note on the course)

1. **Dignity and respect** and **Epilepsy** are costed but not on the "Role and courses" sheet. They were given to care assistants and deputy & managers, the only groups costed for them.
2. **Food Safety Level 2 (high-speed training)** is only on the "Role and courses" sheet (kitchen only). It has no length or renewal yet. Kitchen roles are not marked for Level 1.
3. **Working at Height** and **Wound care** each appear twice on the "Role and courses" sheet. The columns were combined, so "yes" in either column counts.
4. **Fire Awareness** shows 60 minutes but 0.5 hours on the cost sheet. 60 minutes is used, as on the Minutes sheet.
5. **Bullous pemphigoid** has no length on the Minutes sheet. 30 minutes is taken from the cost sheet.
6. The list under the colour key (Adults with incapacity, Autism awareness, Mental health, Disability awareness, Duty of candour, Cleaning, Legionella awareness, Allergen awareness in care) has no roles marked. These are loaded as **inactive suggested courses**. "Dignity and respect" and "Diabetes awareness" in that list were taken to be the courses already on the sheet.
7. **Medication Awareness** is the course the rota checks for the medication duty. It replaces the old example "Medication administration" course, and the observed-practice competency still applies.

## Decisions for the owner

| # | Decision | What the app does now |
|---|---|---|
| T1 | Confirm the seven interpretations above. | As described. Every one can be changed on Courses & competencies. |
| T2 | Should seniors and housekeepers follow the care assistant and domestic rows? | Yes, they follow those rows. |
| T3 | Who may see training costs and rates? | HR and the training and quality lead only. Home managers, finance and staff do not see them. |
| T4 | Should night workers' training be costed at the night rates? | The night and "head" rates are stored but not used. A job role can be pointed at any rate. |
| T5 | **Manager** has no rate on the sheet. | Managers' training has no cost estimate. |
| T6 | **Second Senior** (£12.40) is below **Care** (£12.80) on the sheet. | Used as given. Please check this is right. |
| T7 | Length and renewal for **Food Safety Level 2**. | Not set, so it is done once with no time or cost. |
| T8 | Which roles need the eight suggested courses? | They are inactive and shown on no one's matrix. |
| T9 | Should volunteers be held as employees? | Volunteer is a job role so their training can be tracked. |
| T10 | How far ahead "Due soon" warns. | 60 days. This is the existing example setting `training.expiry_warning_days`. |

## Database changes

Migration `db/migrations/007_training_matrix.sql`:

- `training_course.duration_minutes`, `source` and `source_note` columns.
- New `training_rate` table (hourly rates).
- `job_role.training_group` and `training_rate_code` columns.

There is a new permission, `training.cost` ("See training costs"), granted to HR and the training and quality lead.

The catalogue itself is held in `server/src/seed/training-catalogue.ts` and loaded by `server/src/hr/training-catalogue.ts`. On a fresh reset it loads with the fictional data. On an existing database it is loaded **once**, automatically, the next time the app starts:

- Old example requirements are ended.
- Records are kept.
- Records with no expiry are given one from the renewal interval.
- The load is audited as `training.catalogue_loaded`.

Your existing fictional data only holds records for the seven old example courses, so after the upgrade most of the new courses show as missing. Run **reset-test-data.bat** to get the full fictional picture.

## Tests

- `tests/integration/training-matrix.test.ts` (12 tests) covers:
  - the catalogue matches the sheet: courses, lengths, renewals, every role group, Food Safety L2, suggested courses
  - expiries follow the renewal
  - the load runs once and is safe to repeat, and the upgrade path works
  - tracker totals and ordering
  - home managers see their home only and no costs
  - staff, finance and the IT admin are refused
  - rate changes need permission and a reason and are audited
  - course length editing
  - the Staff App shows own courses only, with no costs
- `tests/unit/hr.test.ts` (3 more tests): the cost formula, month keys across a year end, and catalogue integrity.
- `tests/e2e/training-tracker.spec.ts` (3 browser tests):
  - the training lead's matrix filters, tracker, CSV and rates
  - the home manager's tracker without costs
  - the staff Home card and My training tracker
- Existing tests were updated for the new course names and renewal intervals. Their purpose is unchanged.
