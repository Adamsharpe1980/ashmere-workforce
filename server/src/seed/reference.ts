/** Reference data: confirmed Ashmere structure plus prototype settings (examples clearly marked). */
export const LOCATIONS = [
  { code: 'LODGE', name: 'Sutton Lodge', kind: 'home', sort: 1 },
  { code: 'COURT', name: 'Sutton Court', kind: 'home', sort: 2 },
  { code: 'MANOR', name: 'Sutton Manor', kind: 'home', sort: 3 },
  { code: 'HO', name: 'Head Office', kind: 'head_office', sort: 4, fireGroup: 'COURT' },
] as const;

export const SECTIONS = [
  { code: 'CARE', name: 'Care', sort: 1 },
  { code: 'KITCHEN', name: 'Kitchen', sort: 2 },
  { code: 'HSK_DOM', name: 'Housekeeping & Domestic', sort: 3 },
];

export const DEPARTMENTS = [
  { code: 'CARE', name: 'Care', section: 'CARE', sort: 1 },
  { code: 'KITCHEN', name: 'Kitchen', section: 'KITCHEN', sort: 2 },
  { code: 'HOUSEKEEPING', name: 'Housekeeping', section: 'HSK_DOM', sort: 3 },
  { code: 'DOMESTIC', name: 'Domestic', section: 'HSK_DOM', sort: 4 },
  { code: 'MAINTENANCE', name: 'Maintenance', section: null, sort: 5 },
  { code: 'HEAD_OFFICE', name: 'Head Office', section: null, sort: 6 },
  // Added for the training matrix (owner's "Role and courses" sheet, 17 Dec 2026)
  { code: 'ACTIVITIES', name: 'Activities', section: null, sort: 7 },
  { code: 'OFFICE', name: 'Office', section: null, sort: 8 },
  { code: 'VOLUNTEERS', name: 'Volunteers', section: null, sort: 9 },
];

export const ROLE_GROUPS = [
  { code: 'SENIOR', name: 'Senior', section: 'CARE', sort: 1 },
  { code: 'CARE', name: 'Care', section: 'CARE', sort: 2 },
  { code: 'CHEF', name: 'Chef', section: 'KITCHEN', sort: 3 },
  { code: 'KITCHEN_ASSISTANT', name: 'Kitchen Assistant', section: 'KITCHEN', sort: 4 },
  { code: 'HSK_DOM', name: 'Housekeeping/Domestic', section: 'HSK_DOM', sort: 5 },
];

export const JOB_ROLES = [
  { code: 'MANAGER', name: 'Manager', dept: 'CARE', group: null, mgmt: true, sort: 1 },
  { code: 'DEPUTY_MANAGER', name: 'Deputy Manager', dept: 'CARE', group: null, mgmt: true, sort: 2 },
  { code: 'SENIOR_CARE_ASSISTANT', name: 'Senior Care Assistant', dept: 'CARE', group: 'SENIOR', mgmt: false, sort: 3 },
  { code: 'SECOND_SENIOR', name: 'Second Senior', dept: 'CARE', group: 'SENIOR', mgmt: false, sort: 4 },
  { code: 'CARE_ASSISTANT', name: 'Care Assistant', dept: 'CARE', group: 'CARE', mgmt: false, sort: 5 },
  { code: 'CHEF', name: 'Chef', dept: 'KITCHEN', group: 'CHEF', mgmt: false, sort: 6 },
  { code: 'KITCHEN_ASSISTANT', name: 'Kitchen Assistant', dept: 'KITCHEN', group: 'KITCHEN_ASSISTANT', mgmt: false, sort: 7 },
  { code: 'HOUSEKEEPER', name: 'Housekeeper', dept: 'HOUSEKEEPING', group: 'HSK_DOM', mgmt: false, sort: 8 },
  { code: 'DOMESTIC', name: 'Domestic', dept: 'DOMESTIC', group: 'HSK_DOM', mgmt: false, sort: 9 },
  { code: 'MAINTENANCE', name: 'Maintenance', dept: 'MAINTENANCE', group: null, mgmt: false, sort: 10 },
  // Added for the training matrix: role groups on the owner's training sheet with no job role yet. Not rostered.
  { code: 'ACTIVITIES_COORDINATOR', name: 'Activities Coordinator', dept: 'ACTIVITIES', group: null, mgmt: false, sort: 11 },
  { code: 'HAIRDRESSER', name: 'Hairdresser', dept: 'ACTIVITIES', group: null, mgmt: false, sort: 12 },
  { code: 'ADMINISTRATOR', name: 'Administrator', dept: 'OFFICE', group: null, mgmt: false, sort: 13 },
  { code: 'VOLUNTEER', name: 'Volunteer', dept: 'VOLUNTEERS', group: null, mgmt: false, sort: 14 },
];

/** Confirmed shift patterns (owner, 16 Dec 2026). Kitchen and Housekeeping/Domestic breaks are not confirmed (X5). */
export const SHIFT_TYPES: Record<string, any[]> = {
  COURT_MANOR: [
    { code: 'E', name: 'Early', section: 'CARE', start: '07:00', end: '14:30', handover: 15, paidBreak: 0, unpaidBreak: 30, night: false, colour: '#1AA593', sort: 1, guide: [['SENIOR', 1, 1], ['CARE', 3, 0]] },
    { code: 'L', name: 'Late', section: 'CARE', start: '14:30', end: '22:00', handover: 15, paidBreak: 0, unpaidBreak: 30, night: false, colour: '#1F6FB2', sort: 2, guide: [['SENIOR', 1, 1], ['CARE', 3, 0]] },
    { code: 'N', name: 'Night', section: 'CARE', start: '22:00', end: '07:00', handover: 15, paidBreak: 30, unpaidBreak: 30, night: true, colour: '#2D3748', sort: 3, guide: [['SENIOR', 1, 1], ['CARE', 3, 0]] },
  ],
  LODGE: [
    { code: 'D', name: 'Day', section: 'CARE', start: '08:00', end: '20:00', handover: 15, paidBreak: 0, unpaidBreak: 30, night: false, colour: '#1AA593', sort: 1, guide: [['SENIOR', 1, 1], ['CARE', 3, 0]] },
    { code: 'N', name: 'Night', section: 'CARE', start: '20:00', end: '08:00', handover: 15, paidBreak: 30, unpaidBreak: 30, night: true, colour: '#2D3748', sort: 3, guide: [['SENIOR', 1, 1], ['CARE', 3, 0]] },
  ],
  ALL: [
    { code: 'CH', name: 'Chef', section: 'KITCHEN', start: '06:30', end: '14:30', handover: 0, paidBreak: 0, unpaidBreak: 0, night: false, unconfirmed: true, colour: '#A15F00', sort: 10, guide: [['CHEF', 1, 0]] },
    { code: 'KE', name: 'Kitchen early', section: 'KITCHEN', start: '06:30', end: '14:00', handover: 0, paidBreak: 0, unpaidBreak: 0, night: false, unconfirmed: true, colour: '#C47A12', sort: 11, guide: [['KITCHEN_ASSISTANT', 1, 0]] },
    { code: 'KL', name: 'Kitchen late', section: 'KITCHEN', start: '11:00', end: '18:00', handover: 0, paidBreak: 0, unpaidBreak: 0, night: false, unconfirmed: true, colour: '#8A5A00', sort: 12, guide: [['KITCHEN_ASSISTANT', 1, 0]] },
    { code: 'HD', name: 'Housekeeping day', section: 'HSK_DOM', start: '08:00', end: '14:30', handover: 0, paidBreak: 0, unpaidBreak: 0, night: false, unconfirmed: true, colour: '#7A4FB5', sort: 20, guide: [['HSK_DOM', 3, 0]] },
    { code: 'HA', name: 'Housekeeping afternoon', section: 'HSK_DOM', start: '15:00', end: '19:00', handover: 0, paidBreak: 0, unpaidBreak: 0, night: false, unconfirmed: true, colour: '#5B3A8C', sort: 21, guide: [['HSK_DOM', 1, 0]] },
  ],
};

export const PERMISSIONS = [
  ['rota.view', 'View rota and coverage', 'See rotas, coverage and vacancies', 'Rota'],
  ['rota.edit', 'Draft and edit shifts', 'Add, change and remove draft shifts; copy weeks', 'Rota'],
  ['rota.publish', 'Publish rota', 'Publish a date range of the rota to staff', 'Rota'],
  ['rota.edit_published', 'Change published shifts', 'Change shifts staff can already see (staff are notified)', 'Rota'],
  ['rota.staffing', 'Change staffing levels', 'Add or remove positions and record staffing variation reasons', 'Rota'],
  ['rota.override_home', 'Override unauthorised-home block', 'Place someone at a home they are not authorised for, with a reason', 'Rota'],
  ['absence.record', 'Record sickness', 'Record sickness absence (affected shifts become vacant)', 'Absence and cover'],
  ['cover.send', 'Send cover requests', 'Offer vacant shifts to selected or suitable staff', 'Absence and cover'],
  ['cover.approve', 'Approve cover and swaps', 'Choose the replacement for a vacancy; approve or reject swaps and help requests', 'Absence and cover'],
  ['crosshome.authorise', 'Authorise cross-home working', 'Grant or withdraw an employee\'s authorisation to work at a home', 'People'],
  ['employee.view', 'View employees (rota view)', 'See roles, authorised homes and operational restrictions', 'People'],
  ['restriction.manage', 'Manage working restrictions', 'Add or end individual working restrictions', 'People'],
  ['restriction.reasons', 'See restriction and sickness reasons', 'Confidential reasons behind restrictions and absences (every view is logged)', 'People'],
  ['callout.manage', 'Record and authorise call-outs', 'Record maintenance call-outs', 'Maintenance'],
  ['actuals.enter', 'Enter test actual times', 'Enter actual start and finish times for comparison with the rota', 'Hours and payroll'],
  ['payroll.view', 'View hours and pay periods', 'See hours, call-outs and pay period dates', 'Hours and payroll'],
  ['payroll.review', 'Payroll review', 'Approve or query hours differences and call-outs for payroll', 'Hours and payroll'],
  ['audit.view', 'View audit history', 'See the audit history', 'Administration'],
  ['settings.manage', 'Edit settings and permissions', 'Change shift patterns, staffing guides, settings and the permission matrix', 'Administration'],
  ['admin.technical', 'Technical administration', 'Manage user accounts (unlock, deactivate). No access to confidential HR information', 'Administration'],
  ['staff.self', 'Staff App', 'Own rota, details, availability, holiday, sickness reporting, documents, extra shifts, swaps and notifications', 'Staff App'],
  // Stage 2: employee records
  ['employee.personal', 'See personal details', 'Home address, personal email and emergency contacts, and the record\'s change history', 'People'],
  ['employee.edit', 'Edit contact details and availability', 'Change contact details, emergency contacts, availability and working pattern for staff based at the home', 'People'],
  ['employee.manage', 'Add employees and change employment', 'Add employees; change job role, base home, contract, hours, start and leaving dates and employment status', 'People'],
  ['documents.view', 'See employee documents', 'Open employee documents except those marked HR only (every opening is logged)', 'People'],
  ['documents.manage', 'Manage employee documents', 'Upload and remove documents, including HR-only documents', 'People'],
  ['leave.approve', 'Approve holiday', 'Approve or decline holiday requests (the person\'s shifts in those dates become vacant)', 'Absence and cover'],
  ['leave.entitlement', 'Set holiday entitlements', 'Enter each person\'s holiday entitlement for a leave year', 'Absence and cover'],
  ['access.manage', 'Manage sign-ins and roles', 'Create individual sign-ins for employees and give or remove Management Website roles', 'Administration'],
  // Stage 3: HR programme
  ['attendance.view', 'View attendance', 'See clock-in and clock-out records, exceptions and attendance hours', 'Attendance'],
  ['attendance.review', 'Review attendance', 'Approve or query attendance, decide extra time and correction requests, record clock times for staff', 'Attendance'],
  ['absence.view', 'View absence records and reports', 'See absence history, return-to-work records (operational parts) and absence reports', 'Absence and cover'],
  ['absence.confidential', 'See confidential absence information', 'Confidential sickness reasons, confidential return-to-work notes and medical documents (every view is logged)', 'Absence and cover'],
  ['leave.view', 'View holiday calendars', 'See holiday calendars and the holiday overview', 'Absence and cover'],
  ['review.view', 'View probation, supervision and appraisals', 'See probation, supervision and appraisal records, private notes and agreed actions', 'People management'],
  ['review.confidential', 'See HR confidential meeting notes', 'Read and write the HR confidential part of supervision, appraisal and probation records (every view is logged)', 'People management'],
  ['review.manage', 'Record probation, supervision and appraisals', 'Record meetings, agreed actions and probation outcomes', 'People management'],
  ['compliance.view', 'View compliance status', 'See whether DBS, right to work and other checks are in place (not references or HR notes)', 'People management'],
  ['compliance.manage', 'Manage compliance records', 'Record checks, references and HR notes; set which checks each role needs', 'People management'],
  ['policy.view', 'View policy sign-off', 'See policies and who has and has not signed', 'People management'],
  ['policy.manage', 'Manage policies', 'Add policies and publish new versions for sign-off', 'People management'],
  ['recruitment.view', 'View recruitment', 'See vacancies, candidates and new starter checklists', 'People management'],
  ['recruitment.manage', 'Manage recruitment', 'Add vacancies and candidates, move them through stages, create new starter records', 'People management'],
  // Payroll: rota approval and export preparation (owner's payroll specification, 17 Dec 2026)
  ['payroll.approve_home', 'Approve payroll hours for own home', 'Review a home\'s hours for the payroll period, deal with exceptions and approve them', 'Hours and payroll'],
  ['payroll.approve_any', 'Approve payroll hours for other homes', 'Approve a home\'s payroll hours without being its manager. Not given to anyone by default', 'Hours and payroll'],
  ['payroll.adjust', 'Add payroll adjustments', 'Add authorised adjustments to hours before a home is approved', 'Hours and payroll'],
  ['payroll.consolidate', 'Consolidated payroll', 'See every home\'s approved hours, set payroll references, approve Head Office and confirm the period is ready', 'Hours and payroll'],
  ['payroll.export', 'Generate payroll export', 'Generate, download and confirm the payroll export file, which locks the period', 'Hours and payroll'],
  ['payroll.override', 'Override payroll export checks', 'Generate an export when approvals or exceptions are outstanding, with a recorded reason', 'Hours and payroll'],
  ['payroll.correct_locked', 'Correct a locked payroll period', 'Record corrections after a period is locked and generate a revised export', 'Hours and payroll'],
  ['training.view', 'View training', 'See the training matrix, training records, competencies and training reports', 'Training'],
  ['training.manage', 'Manage training', 'Set up courses, competencies and role requirements; record training for staff', 'Training'],
  ['training.verify', 'Verify training evidence', 'Check certificates and evidence and mark training records verified or rejected', 'Training'],
  ['training.cost', 'See training costs', 'See hourly rates and the estimated cost of training time in the training tracker, and change the rates', 'Training'],
  ['competency.assess', 'Assess competency', 'Record competency assessments', 'Training'],
];

/**
 * Default grants for permissions added after the first release. On an existing database these are applied once,
 * when the permission is first created, so later changes made in Settings are never overwritten.
 */
export const NEW_PERMISSION_GRANTS: Record<string, string[]> = {
  'employee.personal': ['HOME_MANAGER', 'DEPUTY_MANAGER', 'HR'],
  'employee.edit': ['HOME_MANAGER', 'HR'],
  'employee.manage': ['HR'],
  'documents.view': ['HOME_MANAGER', 'HR'],
  'documents.manage': ['HR'],
  'leave.approve': ['HOME_MANAGER', 'DEPUTY_MANAGER', 'HR'],
  'leave.entitlement': ['HR'],
  'access.manage': ['HR'],
  'attendance.view': ['HOME_MANAGER', 'DEPUTY_MANAGER', 'HR', 'FINANCE'],
  'attendance.review': ['HOME_MANAGER', 'DEPUTY_MANAGER', 'HR'],
  'absence.view': ['HOME_MANAGER', 'DEPUTY_MANAGER', 'HR'],
  'absence.confidential': ['HR'],
  'leave.view': ['HOME_MANAGER', 'DEPUTY_MANAGER', 'HR'],
  'training.view': ['HOME_MANAGER', 'DEPUTY_MANAGER', 'HR', 'TRAINING_LEAD'],
  'training.manage': ['HR', 'TRAINING_LEAD'],
  'training.verify': ['HR', 'TRAINING_LEAD'],
  'training.cost': ['HR', 'TRAINING_LEAD'],
  'competency.assess': ['HOME_MANAGER', 'HR', 'TRAINING_LEAD'],
  'review.view': ['HOME_MANAGER', 'DEPUTY_MANAGER', 'HR'],
  'review.manage': ['HOME_MANAGER', 'DEPUTY_MANAGER', 'HR'],
  'review.confidential': ['HR'],
  'compliance.view': ['HOME_MANAGER', 'DEPUTY_MANAGER', 'HR', 'TRAINING_LEAD'],
  'compliance.manage': ['HR'],
  'policy.view': ['HOME_MANAGER', 'DEPUTY_MANAGER', 'HR', 'TRAINING_LEAD'],
  'policy.manage': ['HR', 'TRAINING_LEAD'],
  'recruitment.view': ['HOME_MANAGER', 'DEPUTY_MANAGER', 'HR'],
  'recruitment.manage': ['HOME_MANAGER', 'HR'],
  // Payroll defaults are prototype assumptions for the owner to confirm (see docs/PAYROLL.md)
  'payroll.approve_home': ['HOME_MANAGER'],
  'payroll.approve_any': [],
  'payroll.adjust': ['HOME_MANAGER', 'HR', 'FINANCE'],
  'payroll.consolidate': ['HR', 'FINANCE'],
  'payroll.export': ['HR', 'FINANCE'],
  'payroll.override': ['HR', 'FINANCE'],
  'payroll.correct_locked': ['HR', 'FINANCE'],
};

/** Pay categories hours are separated into. Examples: the Sage 50 pay element for each is left blank until confirmed. */
export const PAY_CATEGORIES = [
  { code: 'ROTA', name: 'Rota hours', description: 'Paid time on published rota shifts (shift length less unpaid breaks).', sort: 1 },
  { code: 'ADDITIONAL', name: 'Additional hours (agreed)', description: 'Extra time agreed by a manager and added as an adjustment. Never added automatically.', sort: 2 },
  { code: 'OVERTIME', name: 'Overtime (agreed)', description: 'Overtime agreed by a manager and added as an adjustment. Never added automatically.', sort: 3 },
  { code: 'CALL_OUT', name: 'Maintenance call-outs', description: 'Call-outs reviewed for payroll in the Maintenance call-outs screen.', sort: 4 },
  { code: 'HOLIDAY', name: 'Holiday', description: 'Approved holiday hours as entered on the request, shared across the days that fall in the period.', sort: 5 },
];

export const DOCUMENT_CATEGORIES = [
  { code: 'CONTRACT', name: 'Contract and letters', access: 'employee', sort: 1 },
  { code: 'TRAINING', name: 'Training certificates', access: 'employee', sort: 2 },
  { code: 'SUPERVISION', name: 'Supervision and appraisal', access: 'employee', sort: 3 },
  { code: 'IDENTITY', name: 'Identity and right to work', access: 'hr', sort: 4 },
  { code: 'DBS', name: 'DBS', access: 'hr', sort: 5 },
  { code: 'MEDICAL', name: 'Fit notes and medical', access: 'hr', sort: 6 },
  { code: 'OTHER', name: 'Other', access: 'managers', sort: 9 },
];

/** Absence types: examples until Ashmere confirms its list. Sickness is created by the database migration. */
export const ABSENCE_TYPES = [
  { code: 'sickness', name: 'Sickness', sickness: true, rtw: true, sort: 1 },
  { code: 'unauthorised', name: 'Unauthorised absence', sickness: false, rtw: false, sort: 2 },
  { code: 'other_authorised', name: 'Other authorised absence', sickness: false, rtw: false, sort: 3 },
];

/** Staff compliance checks: examples until Ashmere confirms which checks each role needs. No renewal interval is held. */
export const COMPLIANCE_TYPES = [
  { code: 'DBS', name: 'DBS check', description: 'Example: level and update-service use to be confirmed by Ashmere', reference: true, sort: 1, roles: ['MANAGER', 'DEPUTY_MANAGER', 'SENIOR_CARE_ASSISTANT', 'SECOND_SENIOR', 'CARE_ASSISTANT', 'CHEF', 'KITCHEN_ASSISTANT', 'HOUSEKEEPER', 'DOMESTIC', 'MAINTENANCE'] },
  { code: 'RTW', name: 'Right to work', description: 'Example: how and when checks are repeated to be confirmed by Ashmere', reference: true, sort: 2, roles: ['MANAGER', 'DEPUTY_MANAGER', 'SENIOR_CARE_ASSISTANT', 'SECOND_SENIOR', 'CARE_ASSISTANT', 'CHEF', 'KITCHEN_ASSISTANT', 'HOUSEKEEPER', 'DOMESTIC', 'MAINTENANCE'] },
  { code: 'REFS', name: 'References', description: 'Example: number and type of references to be confirmed by Ashmere', reference: false, sort: 3, roles: [] as string[] },
  { code: 'DRIVING', name: 'Driving licence', description: 'Example: only where a role drives for work', reference: true, sort: 4, roles: [] as string[] },
];

/** New starter checklist: examples until Ashmere confirms its onboarding steps. */
export const ONBOARDING_TEMPLATE = [
  { label: 'Right to work checked', kind: 'compliance', ref: 'RTW', beforeFirstShift: true, sort: 1 },
  { label: 'DBS check in place', kind: 'compliance', ref: 'DBS', beforeFirstShift: true, sort: 2 },
  { label: 'References received', kind: 'compliance', ref: 'REFS', beforeFirstShift: false, sort: 3 },
  { label: 'Staff App sign-in set up', kind: 'sign_in', ref: null, beforeFirstShift: false, sort: 4 },
  { label: 'Policies read and signed', kind: 'policies', ref: null, beforeFirstShift: false, sort: 5 },
  { label: 'Required training booked or completed', kind: 'training', ref: null, beforeFirstShift: false, sort: 6 },
  { label: 'Contract issued', kind: 'other', ref: null, beforeFirstShift: false, sort: 7 },
];

/** Proposed rota permission matrix (D10), held as data and editable in Settings. */
export const ROLES: { code: string; name: string; description: string; scope: 'home' | 'organisation' | 'self'; perms: string[] }[] = [
  { code: 'HOME_MANAGER', name: 'Home Manager', description: 'Manages the rota for their own home', scope: 'home',
    perms: ['rota.view', 'rota.edit', 'rota.publish', 'rota.edit_published', 'rota.staffing', 'rota.override_home', 'absence.record', 'cover.send', 'cover.approve', 'callout.manage', 'actuals.enter', 'payroll.view', 'employee.view', 'audit.view'] },
  { code: 'DEPUTY_MANAGER', name: 'Deputy Manager', description: 'Manages the rota for their own home (prototype assumption: same as Home Manager except overriding home authorisation)', scope: 'home',
    perms: ['rota.view', 'rota.edit', 'rota.publish', 'rota.edit_published', 'rota.staffing', 'absence.record', 'cover.send', 'cover.approve', 'callout.manage', 'actuals.enter', 'payroll.view', 'employee.view', 'audit.view'] },
  { code: 'FINANCE', name: 'Finance', description: 'All homes: edit and publish rotas (owner decision); payroll review', scope: 'organisation',
    perms: ['rota.view', 'rota.edit', 'rota.publish', 'rota.edit_published', 'callout.manage', 'actuals.enter', 'payroll.view', 'payroll.review', 'audit.view'] },
  { code: 'HR', name: 'HR', description: 'All homes: edit and publish rotas (owner decision); authorisations, restrictions, settings', scope: 'organisation',
    perms: ['rota.view', 'rota.edit', 'rota.publish', 'rota.edit_published', 'rota.staffing', 'rota.override_home', 'absence.record', 'cover.send', 'cover.approve', 'crosshome.authorise', 'employee.view', 'restriction.manage', 'restriction.reasons', 'callout.manage', 'actuals.enter', 'payroll.view', 'payroll.review', 'audit.view', 'settings.manage'] },
  { code: 'TRAINING_LEAD', name: 'Training and quality lead', description: 'All homes: training matrix, courses, requirements, evidence verification and competency (no rota editing, no confidential HR information)', scope: 'organisation',
    perms: ['employee.view', 'audit.view'] },
  { code: 'RECRUITER', name: 'Recruitment administrator', description: 'Granted per home: vacancies and candidates for those homes only (no employee records, staff checks, rota or confidential HR information)', scope: 'home',
    perms: ['recruitment.view', 'recruitment.manage'] },
  { code: 'SYSTEM_ADMIN', name: 'Technical administrator', description: 'User accounts only; no rota editing and no confidential HR information', scope: 'organisation', perms: ['admin.technical'] },
  { code: 'STAFF', name: 'Staff member', description: 'Staff App: own published rota, extra shifts, swaps, notifications', scope: 'self', perms: ['staff.self'] },
];

export const SETTINGS = [
  { key: 'rota.week_start', value: 'monday', label: 'Rota week', description: 'Rota weeks run Monday to Sunday.', example: false, note: 'Confirmed by owner, 16 Dec 2026' },
  { key: 'publication.min_days_ahead', value: 28, label: 'Minimum publication horizon (days)', description: 'Rotas must be published at least four weeks ahead.', example: false, note: 'Four weeks confirmed; calculation method below is a prototype assumption (D14)' },
  { key: 'publication.method', value: 'A', label: 'Horizon calculation', description: 'A: every day up to today + 28 days is published. B: the four full Monday–Sunday weeks after this week are published.', example: true, note: 'Prototype assumption D14 (Option A); owner to approve' },
  { key: 'rota.cross_home_mode', value: 'block_with_override', label: 'Unauthorised home', description: 'block_with_override: blocked unless a permitted user gives a reason. block: always blocked.', example: true, note: 'Prototype assumption' },
  { key: 'example.min_rest_hours', value: 11, label: 'Minimum rest between shifts (hours)', description: 'Warning only.', example: true, note: 'Example, not an Ashmere rule (R7)' },
  { key: 'example.max_weekly_hours', value: 48, label: 'Maximum paid hours in a week', description: 'Warning only.', example: true, note: 'Example, not an Ashmere rule (R7)' },
  { key: 'example.overtime_threshold_hours', value: 40, label: 'Overtime label threshold (paid hours a week)', description: 'Extra shifts that take someone above this are labelled overtime; otherwise additional hours.', example: true, note: 'Example, not an Ashmere rule (P3, X8)' },
  { key: 'payroll.cut_off_day', value: 19, label: 'Payroll cut-off day', description: 'Payroll cut-off is the 19th of each month.', example: false, note: 'Confirmed by owner' },
  { key: 'payroll.pay_working_days_after', value: 5, label: 'Pay date (working days after cut-off)', description: 'Pay date is five working days after the 19th, skipping weekends and bank holidays.', example: false, note: 'Confirmed by owner' },
  { key: 'leave.year_start', value: '01-01', label: 'Leave year starts (MM-DD)', description: 'First day of the holiday year, used to show balances. Entitlements themselves are entered per person by HR.', example: true, note: 'Example, not an Ashmere rule: owner to confirm' },
  { key: 'notifications.channels', value: 'in_app', label: 'Notification channels', description: 'in_app: notifications appear in the app. in_app_and_push: also queue a phone push (not connected yet; queued pushes are recorded as skipped).', example: true, note: 'In-app only for now (owner, 16 Dec 2026)' },
  { key: 'documents.max_upload_mb', value: 5, label: 'Largest document upload (MB)', description: 'PDF, PNG or JPEG only.', example: true, note: 'Prototype assumption' },
  { key: 'attendance.clock_in_window_minutes', value: 30, label: 'Earliest clock-in before a shift (minutes)', description: 'Staff can clock in for a published shift from this many minutes before it starts.', example: true, note: 'Example, not an Ashmere rule: owner to confirm' },
  { key: 'attendance.late_after_minutes', value: 5, label: 'Late arrival flagged after (minutes)', description: 'A clock-in more than this many minutes after the shift start is flagged as late for the manager to review.', example: true, note: 'Example, not an Ashmere rule: owner to confirm' },
  { key: 'attendance.early_leave_after_minutes', value: 5, label: 'Early departure flagged after (minutes)', description: 'A clock-out more than this many minutes before the shift end is flagged as an early departure.', example: true, note: 'Example, not an Ashmere rule: owner to confirm' },
  { key: 'attendance.extra_time_after_minutes', value: 15, label: 'Extra time flagged after (minutes)', description: 'Time worked beyond the planned paid time by more than this is flagged for the manager to accept as additional hours or overtime, or not.', example: true, note: 'Example, not an Ashmere rule: owner to confirm' },
  { key: 'attendance.missing_clock_out_after_minutes', value: 60, label: 'Missing clock-out alert after (minutes)', description: 'If someone is still clocked in this long after their shift ended, they and their managers are alerted.', example: true, note: 'Example, not an Ashmere rule: owner to confirm' },
  { key: 'absence.long_term_after_days', value: 28, label: 'Long absence in reports (calendar days)', description: 'Absences longer than this are shown separately in absence reports. Reporting only: no action is taken automatically.', example: true, note: 'Example, not an Ashmere policy: owner to confirm' },
  { key: 'leave.overlap_scope', value: 'department', label: 'Holiday overlap warning', description: 'department: warn when others in the same department at the same home are off on the same days. home: anyone at the same home.', example: true, note: 'Example: owner to confirm' },
  { key: 'training.expiry_warning_days', value: 60, label: 'Training "due soon" warning (days)', description: 'Training that expires within this many days shows as due soon in the matrix and the Staff App.', example: true, note: 'Example, not an Ashmere rule: owner to confirm' },
  { key: 'training.rota_check', value: 'warning', label: 'Training check on the rota', description: 'When a shift has a duty linked to a course or competency (for example Medication administration) and the person has no valid verified record: off, warning (needs a reason) or block.', example: true, note: 'Example: owner to confirm' },
  { key: 'compliance.rota_check', value: 'warning', label: 'Compliance check on the rota', description: 'When someone is put on a shift and a check their role needs (for example DBS or right to work) is missing, expired or not satisfactory: off, warning (needs a reason) or block.', example: true, note: 'Example: owner to confirm' },
  { key: 'reviews.due_soon_days', value: 14, label: 'Reviews and checks "due soon" (days)', description: 'Probation end dates, supervision or appraisal next-due dates and staff check recheck or expiry dates within this many days are shown as due soon. No frequency is assumed: the next date is entered each time.', example: true, note: 'Example: owner to confirm' },
  { key: 'payroll.export_split_by_home', value: true, label: 'Payroll export: separate hours by home', description: 'true: one line per person, home and pay category. false: one line per person and pay category.', example: true, note: 'Awaiting the Sage 50 set-up (PY5)' },
  { key: 'payroll.include_holiday_hours', value: true, label: 'Payroll export: include holiday hours', description: 'Whether approved holiday hours are sent as hours, or left for payroll to handle in Sage.', example: true, note: 'Awaiting the Sage 50 set-up (PY4)' },
  { key: 'payroll.flag_missing_clock_in', value: true, label: 'Payroll: flag shifts with no clock-in', description: 'Flag worked rota shifts with no attendance record as exceptions before approval.', example: true, note: 'Prototype assumption (PY8)' },
  { key: 'payroll.bank_holiday_region', value: 'england-and-wales', label: 'Bank holiday calendar', description: 'Calendar used to skip bank holidays when working out the pay date.', example: true, note: 'Assumed England and Wales (P7)' },
];

/** England and Wales bank holidays, from gov.uk/bank-holidays (checked 16 Dec 2026). */
export const BANK_HOLIDAYS: [string, string][] = [
  ['2025-01-01', "New Year's Day"], ['2025-04-18', 'Good Friday'], ['2025-04-21', 'Easter Monday'], ['2025-05-05', 'Early May bank holiday'],
  ['2025-05-26', 'Spring bank holiday'], ['2025-08-25', 'Summer bank holiday'], ['2025-12-25', 'Christmas Day'], ['2025-12-26', 'Boxing Day'],
  ['2026-01-01', "New Year's Day"], ['2026-04-03', 'Good Friday'], ['2026-04-06', 'Easter Monday'], ['2026-05-04', 'Early May bank holiday'],
  ['2026-05-25', 'Spring bank holiday'], ['2026-08-31', 'Summer bank holiday'], ['2026-12-25', 'Christmas Day'], ['2026-12-28', 'Boxing Day (substitute day)'],
  ['2027-01-01', "New Year's Day"], ['2027-03-26', 'Good Friday'], ['2027-03-29', 'Easter Monday'], ['2027-05-03', 'Early May bank holiday'],
  ['2027-05-31', 'Spring bank holiday'], ['2027-08-30', 'Summer bank holiday'], ['2027-12-27', 'Christmas Day (substitute day)'], ['2027-12-28', 'Boxing Day (substitute day)'],
  ['2028-01-03', "New Year's Day (substitute day)"], ['2028-04-14', 'Good Friday'], ['2028-04-17', 'Easter Monday'], ['2028-05-01', 'Early May bank holiday'],
  ['2028-05-29', 'Spring bank holiday'], ['2028-08-28', 'Summer bank holiday'], ['2028-12-25', 'Christmas Day'], ['2028-12-26', 'Boxing Day'],
];

export const TEST_PASSWORD = 'Fictional-Test-2026';
