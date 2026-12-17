/** HR programme (stage 3) pure rules: attendance exceptions, training and competency states, the rota training check. */
import { describe, expect, it } from 'vitest';
import { evaluateAttendance } from '../../server/src/hr/attendance.ts';
import { competencyState, trainingState } from '../../server/src/hr/training.ts';
import { runChecks, type EmpCtx, type TargetShift } from '../../server/src/rota/checks.ts';
import type { Settings } from '../../server/src/lib/settings.ts';
import { shiftInstants } from '../../server/src/lib/time.ts';

const settings: Settings = { minDaysAhead: 28, publicationMethod: 'A', minRestHours: 11, maxWeeklyHours: 48, overtimeThresholdHours: 40, cutOffDay: 19, payWorkingDaysAfter: 5, bankHolidayRegion: 'england-and-wales', crossHomeMode: 'block_with_override', leaveYearStart: '01-01', notificationChannels: 'in_app', maxUploadMb: 5, clockInWindowMinutes: 30, lateAfterMinutes: 5, earlyLeaveAfterMinutes: 5, extraTimeAfterMinutes: 15, missingClockOutAfterMinutes: 60, longAbsenceDays: 28, leaveOverlapScope: 'department', trainingExpiryWarningDays: 60, trainingRotaCheck: 'warning', complianceRotaCheck: 'warning', reviewsDueSoonDays: 14, payrollSplitByHome: true, payrollIncludeHoliday: true, payrollFlagMissingClockIn: true };
const T = (hhmm: string) => new Date(`2026-12-16T${hhmm}:00Z`);
const planned = { plannedStartAt: T('07:00'), plannedEndAt: T('14:30'), plannedPaidMinutes: 420, unpaidBreakMinutes: 30, hasShift: true };

describe('attendance against the published shift', () => {
  it('on time and on schedule has no exceptions', () => {
    const r = evaluateAttendance({ ...planned, clockInAt: T('06:55'), clockOutAt: T('14:32') }, settings);
    expect(r.exceptions).toEqual([]);
    expect(r.worked).toBe(427);
  });
  it('late only after the configured grace minutes', () => {
    expect(evaluateAttendance({ ...planned, clockInAt: T('07:05'), clockOutAt: null }, settings).exceptions).toEqual([]);
    const r = evaluateAttendance({ ...planned, clockInAt: T('07:06'), clockOutAt: null }, settings);
    expect(r.exceptions).toEqual(['late']);
    expect(r.minutesLate).toBe(6);
    expect(evaluateAttendance({ ...planned, clockInAt: T('07:06'), clockOutAt: null }, { ...settings, lateAfterMinutes: 10 }).exceptions).toEqual([]);
  });
  it('early departure and extra time', () => {
    expect(evaluateAttendance({ ...planned, clockInAt: T('07:00'), clockOutAt: T('14:00') }, settings).exceptions).toEqual(['early_leave']);
    const x = evaluateAttendance({ ...planned, clockInAt: T('07:00'), clockOutAt: T('15:30') }, settings);
    expect(x.exceptions).toEqual(['extra_time']);
    expect(x.extra).toBe(60);
    expect(evaluateAttendance({ ...planned, clockInAt: T('07:00'), clockOutAt: T('14:40') }, settings).exceptions).toEqual([]);
  });
  it('no shift is flagged and every worked minute is extra', () => {
    const r = evaluateAttendance({ clockInAt: T('09:00'), clockOutAt: T('11:00'), plannedStartAt: null, plannedEndAt: null, plannedPaidMinutes: null, unpaidBreakMinutes: 0, hasShift: false }, settings);
    expect(r.exceptions).toEqual(['no_shift']);
    expect(r.extra).toBe(120);
  });
});

describe('training state', () => {
  const v = (completed: string, expires: string | null, status = 'verified') => ({ status, completed_on: completed, expires_on: expires });
  it('missing, awaiting check, rejected', () => {
    expect(trainingState([], '2026-12-16', 60).state).toBe('missing');
    expect(trainingState([v('2026-12-01', null, 'awaiting_verification')], '2026-12-16', 60).state).toBe('awaiting_verification');
    expect(trainingState([v('2026-12-01', null, 'rejected')], '2026-12-16', 60).state).toBe('rejected');
  });
  it('a verified record with no expiry recorded stays valid (no interval is assumed)', () => {
    expect(trainingState([v('2020-01-01', null)], '2026-12-16', 60).state).toBe('valid');
  });
  it('due soon inside the warning window, expired after the date', () => {
    expect(trainingState([v('2026-01-01', '2027-01-20')], '2026-12-16', 60).state).toBe('due_soon');
    expect(trainingState([v('2026-01-01', '2027-01-20')], '2026-12-16', 20).state).toBe('valid');
    expect(trainingState([v('2025-01-01', '2026-12-01')], '2026-12-16', 60).state).toBe('expired');
  });
  it('a newer verified record replaces an expired one', () => {
    expect(trainingState([v('2025-01-01', '2026-12-01'), v('2026-12-10', '2027-12-10')], '2026-12-16', 60).state).toBe('valid');
  });
});

describe('competency state', () => {
  it('uses the latest assessment and the assessor\'s review date', () => {
    expect(competencyState([], '2026-12-16').state).toBe('not_assessed');
    expect(competencyState([{ outcome: 'competent', assessed_on: '2026-01-01', review_due: null }], '2026-12-16').state).toBe('competent');
    expect(competencyState([{ outcome: 'not_yet_competent', assessed_on: '2026-12-01', review_due: null }], '2026-12-16').state).toBe('not_yet_competent');
    expect(competencyState([{ outcome: 'competent', assessed_on: '2026-01-01', review_due: '2026-06-01' }], '2026-12-16').state).toBe('review_overdue');
  });
});

describe('training check on the rota', () => {
  const emp = (over: Partial<EmpCtx> = {}): EmpCtx => ({ id: 1, name: 'Test Person', isActive: true, baseLocationId: 2, substantiveGroup: 'SENIOR', jobTitle: 'Senior Care Assistant', authorisedGroups: [], authorisedLocationIds: [2],
    contractedMinutesWeek: 37.5 * 60, contractType: 'contracted', restrictions: [], absences: [], shifts: [], ...over });
  const t = shiftInstants('2026-12-16', '07:00', '14:30');
  const sh: TargetShift = { id: 99, locationId: 2, locationName: 'Sutton Court', shiftDate: '2026-12-16', startTime: '07:00', endTime: '14:30', startAt: t.startAt, endAt: t.endAt, roleGroup: 'SENIOR', roleGroupName: 'Senior',
    dutyTags: ['Medication administration', 'Shift lead'], isNight: false, paidMinutes: 420 };
  const gap = [{ duty: 'Medication administration', what: 'Medication administration (missing)' }];
  const lvl = (s: Settings, e = emp({ dutyGaps: gap })) => runChecks(e, sh, s).filter((x) => x.code === 'TRAINING_GAP').map((x) => x.level);
  it('warns by default, blocks or is off by setting, and ignores gaps for duties the shift does not have', () => {
    expect(lvl(settings)).toEqual(['warning']);
    expect(lvl({ ...settings, trainingRotaCheck: 'block' })).toEqual(['block']);
    expect(lvl({ ...settings, trainingRotaCheck: 'off' })).toEqual([]);
    expect(lvl(settings, emp({ dutyGaps: [{ duty: 'Food preparation', what: 'Food hygiene (missing)' }] }))).toEqual([]);
    expect(lvl(settings, emp())).toEqual([]);
  });
});

import { monthKeys, trainingCost } from '../../server/src/hr/training.ts';
import { CATALOGUE_COURSES, TRAINING_GROUPS, TRAINING_RATES } from '../../server/src/seed/training-catalogue.ts';
import { JOB_ROLES } from '../../server/src/seed/reference.ts';

describe('Training tracker helpers', () => {
  it('works out cost as hourly rate × course length, and nothing when either is unknown', () => {
    expect(trainingCost(60, 12.8)).toBe(12.8);
    expect(trainingCost(20, 12.8)).toBe(4.27);
    expect(trainingCost(180, 12.8)).toBe(38.4);
    expect(trainingCost(null, 12.8)).toBeNull();
    expect(trainingCost(30, null)).toBeNull();
  });
  it('lists months across a year end', () => {
    expect(monthKeys('2026-12-17', 3)).toEqual(['2026-12', '2027-01', '2027-02']);
  });
  it('the catalogue only refers to job roles and groups that exist, with no duplicate codes', () => {
    const roles = new Set(JOB_ROLES.map((j) => j.code));
    for (const g of TRAINING_GROUPS) for (const j of g.jobRoles) expect(roles.has(j), j).toBe(true);
    for (const r of TRAINING_RATES) for (const j of r.jobRoles) expect(roles.has(j), j).toBe(true);
    const groups = new Set(TRAINING_GROUPS.map((g) => g.code));
    for (const c of CATALOGUE_COURSES) for (const g of c.groups) expect(groups.has(g), `${c.code} ${g}`).toBe(true);
    expect(new Set(CATALOGUE_COURSES.map((c) => c.code)).size).toBe(CATALOGUE_COURSES.length);
    expect(CATALOGUE_COURSES.every((c) => c.renewalMonths === null || [12, 24, 36].includes(c.renewalMonths))).toBe(true);
  });
});
