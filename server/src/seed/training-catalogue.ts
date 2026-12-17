/**
 * Ashmere's training catalogue, taken from the owner's spreadsheet "Course, Role, Cost" (received 17 Dec 2026).
 *
 * - Courses, course length (minutes) and renewal ("Annual" = 12 months, "2 years" = 24, "three years" = 36; blank = once)
 *   come from the "Hourly rate per course" and "Minutes" sheets.
 * - Which role group needs which course comes from the "Role and courses" sheet ("yes" = required, "no" = not needed).
 * - Hourly rates come from the "Hourly rate per course" sheet and are used only to estimate the cost of training time.
 *
 * Where the sheet was unclear the interpretation is written in `note` and listed in docs/TRAINING-MATRIX.md.
 * Nothing here is a legal requirement held by the app: every value can be changed on the Training set-up screens.
 */
export const CATALOGUE_SOURCE = 'Ashmere "Course, Role, Cost" spreadsheet (17 Dec 2026)';

/** Role groups on the "Role and courses" sheet, and the job roles each one covers in the app. */
export const TRAINING_GROUPS: { code: string; name: string; jobRoles: string[]; note?: string }[] = [
  { code: 'CARE', name: 'Care assistant', jobRoles: ['CARE_ASSISTANT', 'SENIOR_CARE_ASSISTANT', 'SECOND_SENIOR'], note: 'The sheet has no row for seniors; Senior and Second Senior follow the care assistant row. Owner to confirm.' },
  { code: 'MANAGERS', name: 'Deputy & managers', jobRoles: ['MANAGER', 'DEPUTY_MANAGER'] },
  { code: 'ACTIVITIES', name: 'Activities / hairdresser', jobRoles: ['ACTIVITIES_COORDINATOR', 'HAIRDRESSER'] },
  { code: 'KITCHEN', name: 'Kitchen', jobRoles: ['CHEF', 'KITCHEN_ASSISTANT'] },
  { code: 'DOMESTIC', name: 'Domestic', jobRoles: ['DOMESTIC', 'HOUSEKEEPER'], note: 'The sheet has no housekeeper row; Housekeeper follows the domestic row. Owner to confirm.' },
  { code: 'MAINTENANCE', name: 'Maintenance', jobRoles: ['MAINTENANCE'] },
  { code: 'OFFICE', name: 'Office staff', jobRoles: ['ADMINISTRATOR'] },
  { code: 'VOLUNTEER', name: 'Volunteer', jobRoles: ['VOLUNTEER'] },
];

export interface CatalogueCourse { code: string; name: string; category: string; minutes: number | null; renewalMonths: number | null; groups: string[]; note?: string; duty?: string }

export const CATALOGUE_COURSES: CatalogueCourse[] = [
  {"code": "BED_RAILS", "name": "Bed Rails", "category": "Health and safety", "minutes": 30, "renewalMonths": 36, "groups": ["CARE", "MANAGERS"]},
  {"code": "CARE_CERTIFICATE", "name": "Care Certificate", "category": "Induction", "minutes": 180, "renewalMonths": null, "groups": ["CARE", "MANAGERS"]},
  {"code": "COSHH", "name": "Control of Substances Hazardous to Health (COSHH)", "category": "Health and safety", "minutes": 20, "renewalMonths": 12, "groups": ["CARE", "MANAGERS", "ACTIVITIES", "KITCHEN", "DOMESTIC", "MAINTENANCE"]},
  {"code": "BLS_FIRST_AID", "name": "Basic Life Support/First aid", "category": "Health and safety", "minutes": 60, "renewalMonths": 12, "groups": ["CARE", "MANAGERS"]},
  {"code": "CONFLICT_RESOLUTION", "name": "Conflict Resolution", "category": "Rights, safeguarding and communication", "minutes": 60, "renewalMonths": 36, "groups": ["CARE", "MANAGERS"]},
  {"code": "COMMUNICATION", "name": "Communication", "category": "Rights, safeguarding and communication", "minutes": 30, "renewalMonths": 36, "groups": ["CARE", "MANAGERS"]},
  {"code": "DIABETES", "name": "Diabetes", "category": "Care practice", "minutes": 60, "renewalMonths": 36, "groups": ["CARE", "MANAGERS", "KITCHEN"]},
  {"code": "DATA_PROTECTION", "name": "Data Protection including GDPR", "category": "Rights, safeguarding and communication", "minutes": 45, "renewalMonths": 36, "groups": ["CARE", "MANAGERS", "ACTIVITIES", "KITCHEN", "DOMESTIC", "MAINTENANCE", "OFFICE", "VOLUNTEER"]},
  {"code": "DIGNITY_AND_RESPECT", "name": "Dignity and respect", "category": "Rights, safeguarding and communication", "minutes": 30, "renewalMonths": 36, "groups": ["CARE", "MANAGERS"], "note": "Not on the \"Role and courses\" sheet: roles taken from the cost sheet (costed for care staff). Owner to confirm."},
  {"code": "DYSPHAGIA", "name": "Dysphagia", "category": "Care practice", "minutes": 30, "renewalMonths": 36, "groups": ["CARE", "MANAGERS", "ACTIVITIES", "KITCHEN"]},
  {"code": "DEMENTIA_AWARENESS", "name": "Dementia Awareness", "category": "Care practice", "minutes": 60, "renewalMonths": 12, "groups": ["CARE", "MANAGERS", "ACTIVITIES", "KITCHEN", "DOMESTIC", "MAINTENANCE"]},
  {"code": "EQUALITY_DIVERSITY", "name": "Equality & Diversity", "category": "Rights, safeguarding and communication", "minutes": 30, "renewalMonths": 36, "groups": ["CARE", "MANAGERS", "ACTIVITIES", "KITCHEN", "DOMESTIC", "MAINTENANCE", "OFFICE"]},
  {"code": "EPILEPSY", "name": "Epilepsy", "category": "Care practice", "minutes": 30, "renewalMonths": 36, "groups": ["CARE", "MANAGERS"], "note": "Not on the \"Role and courses\" sheet: roles taken from the cost sheet (costed for care staff). Owner to confirm."},
  {"code": "END_OF_LIFE_CARE", "name": "End of Life Care", "category": "Care practice", "minutes": 30, "renewalMonths": 24, "groups": ["CARE", "MANAGERS"]},
  {"code": "FIRE", "name": "Fire Awareness", "category": "Health and safety", "minutes": 60, "renewalMonths": 12, "groups": ["CARE", "MANAGERS", "ACTIVITIES", "KITCHEN", "DOMESTIC", "MAINTENANCE", "OFFICE", "VOLUNTEER"], "note": "The cost sheet shows 60 minutes but 0.5 hours; 60 minutes used (as on the Minutes sheet)."},
  {"code": "FLUIDS_NUTRITION", "name": "Fluids & Nutrition", "category": "Care practice", "minutes": 30, "renewalMonths": 36, "groups": ["CARE", "MANAGERS", "ACTIVITIES", "KITCHEN"]},
  {"code": "FOOD", "name": "Food Safety Level 1", "category": "Health and safety", "minutes": 30, "renewalMonths": 36, "groups": ["CARE", "MANAGERS", "ACTIVITIES", "DOMESTIC", "VOLUNTEER"]},
  {"code": "FALLS", "name": "Falls (Preventing & Managing)", "category": "Care practice", "minutes": 30, "renewalMonths": 36, "groups": ["CARE", "MANAGERS"]},
  {"code": "HEALTH_SAFETY", "name": "Health & Safety", "category": "Health and safety", "minutes": 60, "renewalMonths": 36, "groups": ["CARE", "MANAGERS", "ACTIVITIES", "KITCHEN", "DOMESTIC", "MAINTENANCE", "OFFICE", "VOLUNTEER"]},
  {"code": "IPC", "name": "Infection Prevention Control", "category": "Health and safety", "minutes": 60, "renewalMonths": 12, "groups": ["CARE", "MANAGERS", "ACTIVITIES", "KITCHEN", "DOMESTIC", "VOLUNTEER"]},
  {"code": "MH", "name": "Moving & Handling", "category": "Health and safety", "minutes": 60, "renewalMonths": 12, "groups": ["CARE", "MANAGERS", "ACTIVITIES", "KITCHEN", "DOMESTIC", "MAINTENANCE", "OFFICE", "VOLUNTEER"]},
  {"code": "MED", "name": "Medication Awareness", "category": "Care practice", "minutes": 60, "renewalMonths": 12, "groups": ["CARE", "MANAGERS"], "duty": "Medication administration"},
  {"code": "MCA_DOLS", "name": "MCA & DoLS", "category": "Rights, safeguarding and communication", "minutes": 60, "renewalMonths": 12, "groups": ["CARE", "MANAGERS"]},
  {"code": "ORAL_HEALTH", "name": "Oral Health", "category": "Care practice", "minutes": 15, "renewalMonths": 36, "groups": ["CARE", "MANAGERS"]},
  {"code": "OLIVER_MCGOWAN", "name": "Oliver McGowan", "category": "Rights, safeguarding and communication", "minutes": 90, "renewalMonths": 36, "groups": ["CARE", "MANAGERS", "ACTIVITIES", "KITCHEN", "DOMESTIC", "MAINTENANCE", "OFFICE"]},
  {"code": "PRESSURE_ULCER_RA", "name": "Pressure Ulcer Risk Assessment", "category": "Care practice", "minutes": 65, "renewalMonths": 36, "groups": ["CARE", "MANAGERS"]},
  {"code": "PPE", "name": "Personal Protective Equipment (PPE)", "category": "Health and safety", "minutes": 15, "renewalMonths": 36, "groups": ["CARE", "MANAGERS", "ACTIVITIES", "KITCHEN", "DOMESTIC", "MAINTENANCE", "VOLUNTEER"]},
  {"code": "PERSON_CENTERED_CARE", "name": "Person-centered Care", "category": "Rights, safeguarding and communication", "minutes": 30, "renewalMonths": 12, "groups": ["CARE", "MANAGERS", "ACTIVITIES"]},
  {"code": "POSITIVE_BEHAVIOUR", "name": "Positive Behaviour", "category": "Rights, safeguarding and communication", "minutes": 30, "renewalMonths": 12, "groups": ["CARE", "MANAGERS"]},
  {"code": "SG", "name": "Safeguarding & Protection of Adults", "category": "Rights, safeguarding and communication", "minutes": 60, "renewalMonths": 12, "groups": ["CARE", "MANAGERS", "ACTIVITIES", "KITCHEN", "DOMESTIC", "MAINTENANCE", "OFFICE", "VOLUNTEER"]},
  {"code": "SEPSIS", "name": "Sepsis", "category": "Care practice", "minutes": 30, "renewalMonths": 36, "groups": ["CARE", "MANAGERS", "ACTIVITIES", "KITCHEN", "DOMESTIC"]},
  {"code": "UI_INTRO", "name": "Urinary Incontinence - Introduction", "category": "Care practice", "minutes": 30, "renewalMonths": 36, "groups": ["CARE", "MANAGERS"]},
  {"code": "UI_TYPES", "name": "Urinary Incontinence - types and causes", "category": "Care practice", "minutes": 30, "renewalMonths": 36, "groups": ["CARE", "MANAGERS"]},
  {"code": "WOUND_CARE_MANAGEMENT", "name": "Wound Care Management", "category": "Care practice", "minutes": 60, "renewalMonths": 36, "groups": ["CARE", "MANAGERS"], "note": "Appears twice on the \"Role and courses\" sheet (\"wound care\" and \"Wound Care Management\"); combined."},
  {"code": "WORKING_AT_HEIGHT", "name": "Working At Height", "category": "Health and safety", "minutes": 30, "renewalMonths": 36, "groups": ["CARE", "MANAGERS", "ACTIVITIES", "KITCHEN", "DOMESTIC", "MAINTENANCE", "OFFICE"], "note": "Appears twice on the \"Role and courses\" sheet; the two columns were combined."},
  {"code": "PARKINSONS", "name": "Parkinson's", "category": "Care practice", "minutes": 30, "renewalMonths": 36, "groups": ["CARE", "MANAGERS"]},
  {"code": "BULLOUS_PEMPHIGOID", "name": "Bullous Pemphigoid", "category": "Care practice", "minutes": 30, "renewalMonths": 36, "groups": ["CARE", "MANAGERS"], "note": "Length is blank on the Minutes sheet; 30 minutes taken from the cost sheet."},
  {"code": "SCHIZOPHRENIA", "name": "Schizophrenia", "category": "Care practice", "minutes": 90, "renewalMonths": 36, "groups": ["CARE", "MANAGERS"]},
  {"code": "FOOD_L2", "name": "Food Safety Level 2 (high-speed training)", "category": "Health and safety", "minutes": null, "renewalMonths": null, "groups": ["KITCHEN"], "note": "On the \"Role and courses\" sheet only: no course length or renewal given."},
];

/** Courses listed under the colour key on the "Role and courses" sheet, with no roles marked. Loaded as inactive suggestions. */
export const SUGGESTED_COURSES: { code: string; name: string; minutes: number | null }[] = [
  { code: 'ADULTS_WITH_INCAPACITY', name: 'Adults with Incapacity', minutes: null },
  { code: 'AUTISM_AWARENESS', name: 'Autism Awareness', minutes: 45 },
  { code: 'MENTAL_HEALTH', name: 'Mental Health', minutes: null },
  { code: 'DISABILITY_AWARENESS', name: 'Disability Awareness', minutes: null },
  { code: 'DUTY_OF_CANDOUR', name: 'Duty of Candour', minutes: null },
  { code: 'CLEANING', name: 'Cleaning', minutes: null },
  { code: 'LEGIONELLA_AWARENESS', name: 'Legionella Awareness', minutes: null },
  { code: 'ALLERGEN_AWARENESS', name: 'Allergen Awareness in Care', minutes: null },
];

/**
 * Hourly rates from the cost sheet (pounds). Used only to estimate the cost of paid training time.
 * `jobRoles` says which job roles use the rate by default; rates with no job role are kept for reference.
 */
export const TRAINING_RATES: { code: string; name: string; rate: number | null; jobRoles: string[] }[] = [
  { code: 'CARE', name: 'Care', rate: 12.8, jobRoles: ['CARE_ASSISTANT'] },
  { code: 'CARE_NIGHTS', name: 'Care - Nights', rate: 13.15, jobRoles: [] },
  { code: 'ACTIVITY', name: 'Activity', rate: 12.9, jobRoles: ['ACTIVITIES_COORDINATOR'] },
  { code: 'HAIRDRESSER', name: 'Hairdresser', rate: 12.9, jobRoles: ['HAIRDRESSER'] },
  { code: 'DOMESTIC', name: 'Domestic Assistant', rate: 12.8, jobRoles: ['DOMESTIC'] },
  { code: 'KITCHEN_ASSISTANT', name: 'Kitchen Assistant', rate: 12.8, jobRoles: ['KITCHEN_ASSISTANT'] },
  { code: 'HOUSEKEEPER', name: 'Housekeeper', rate: 12.9, jobRoles: ['HOUSEKEEPER'] },
  { code: 'HEAD_ACTIVITIES', name: 'Head activities', rate: 13.8, jobRoles: [] },
  { code: 'CHEF', name: 'Chef', rate: 13.3, jobRoles: ['CHEF'] },
  { code: 'HEAD_CHEF', name: 'Head chef', rate: 15.8, jobRoles: [] },
  { code: 'MAINTENANCE', name: 'Maintenance', rate: 13.5, jobRoles: ['MAINTENANCE'] },
  { code: 'SENIOR', name: 'Senior', rate: 15.5, jobRoles: ['SENIOR_CARE_ASSISTANT'] },
  { code: 'SENIOR_NIGHTS', name: 'Senior - Nights', rate: 16, jobRoles: [] },
  { code: 'SECOND_SENIOR', name: 'Second Senior', rate: 12.4, jobRoles: ['SECOND_SENIOR'] },
  { code: 'SECOND_SENIOR_NIGHTS', name: 'Second Senior - Nights', rate: 12.75, jobRoles: [] },
  { code: 'HEAD_SENIOR', name: 'Head Senior', rate: 16.5, jobRoles: [] },
  { code: 'DEPUTY', name: 'Deputy', rate: 17.5, jobRoles: ['DEPUTY_MANAGER'] },
  { code: 'MANAGER', name: 'Manager', rate: null, jobRoles: ['MANAGER'] },
];
