/** People management (stage 4) pure rules: due dates, probation end, staff check state, the rota compliance check, recruitment stages and the new starter checklist. */
import { describe, expect, it } from 'vitest';
import { dueState, probationEnd } from '../../server/src/hr/reviews.ts';
import { complianceState } from '../../server/src/hr/compliance.ts';
import { allowedNext, derivedDone, readiness } from '../../server/src/hr/recruitment.ts';
import { runChecks, type EmpCtx, type TargetShift } from '../../server/src/rota/checks.ts';
import type { Settings } from '../../server/src/lib/settings.ts';
import { shiftInstants } from '../../server/src/lib/time.ts';

const settings: Settings = { minDaysAhead: 28, publicationMethod: 'A', minRestHours: 11, maxWeeklyHours: 48, overtimeThresholdHours: 40, cutOffDay: 19, payWorkingDaysAfter: 5, bankHolidayRegion: 'england-and-wales', crossHomeMode: 'block_with_override', leaveYearStart: '01-01', notificationChannels: 'in_app', maxUploadMb: 5, clockInWindowMinutes: 30, lateAfterMinutes: 5, earlyLeaveAfterMinutes: 5, extraTimeAfterMinutes: 15, missingClockOutAfterMinutes: 60, longAbsenceDays: 28, leaveOverlapScope: 'department', trainingExpiryWarningDays: 60, trainingRotaCheck: 'warning', complianceRotaCheck: 'warning', reviewsDueSoonDays: 14, payrollSplitByHome: true, payrollIncludeHoliday: true, payrollFlagMissingClockIn: true };
const TODAY = '2026-12-16';

describe('due dates entered at meetings', () => {
  it('no date is "not set"; past is overdue; within the setting is due soon; otherwise booked', () => {
    expect(dueState(null, TODAY, 14)).toBe('not_set');
    expect(dueState('2026-12-15', TODAY, 14)).toBe('overdue');
    expect(dueState('2026-12-16', TODAY, 14)).toBe('due_soon');
    expect(dueState('2026-12-30', TODAY, 14)).toBe('due_soon');
    expect(dueState('2026-12-31', TODAY, 14)).toBe('scheduled');
    expect(dueState('2026-12-20', TODAY, 0)).toBe('scheduled');
  });
  it('an extension replaces the planned probation end', () => {
    expect(probationEnd({ planned_end_date: '2027-01-01', extended_to: null })).toBe('2027-01-01');
    expect(probationEnd({ planned_end_date: '2027-01-01', extended_to: '2027-03-01' })).toBe('2027-03-01');
  });
});

describe('staff check state', () => {
  const rec = (over: Partial<{ outcome: string; expires_on: string | null; review_due: string | null }> = {}) => ({ outcome: 'satisfactory', expires_on: null, review_due: null, checked_on: '2026-01-01', ...over });
  it('follows the current record only, with no assumed recheck interval', () => {
    expect(complianceState(null, TODAY, 14)).toBe('missing');
    expect(complianceState(rec(), TODAY, 14)).toBe('in_place');
    expect(complianceState(rec({ outcome: 'pending' }), TODAY, 14)).toBe('pending');
    expect(complianceState(rec({ outcome: 'needs_hr_review' }), TODAY, 14)).toBe('needs_hr_review');
    expect(complianceState(rec({ expires_on: '2026-12-15' }), TODAY, 14)).toBe('expired');
    expect(complianceState(rec({ expires_on: '2026-12-16' }), TODAY, 14)).toBe('due_soon');
    expect(complianceState(rec({ review_due: '2026-12-01' }), TODAY, 14)).toBe('review_overdue');
    expect(complianceState(rec({ review_due: '2027-06-01' }), TODAY, 14)).toBe('in_place');
  });
});

describe('compliance check on the rota', () => {
  const emp = (over: Partial<EmpCtx> = {}): EmpCtx => ({ id: 1, name: 'Test Person', isActive: true, baseLocationId: 2, substantiveGroup: 'CARE', jobTitle: 'Care Assistant', authorisedGroups: [], authorisedLocationIds: [2],
    contractedMinutesWeek: 37.5 * 60, contractType: 'contracted', restrictions: [], absences: [], shifts: [], ...over });
  const t = shiftInstants('2026-12-16', '07:00', '14:30');
  const sh: TargetShift = { id: 99, locationId: 2, locationName: 'Sutton Court', shiftDate: '2026-12-16', startTime: '07:00', endTime: '14:30', startAt: t.startAt, endAt: t.endAt, roleGroup: 'CARE', roleGroupName: 'Care', dutyTags: [], isNight: false, paidMinutes: 420 };
  const lvl = (s: Settings, e = emp({ complianceGaps: ['DBS check'] })) => runChecks(e, sh, s).filter((x) => x.code === 'COMPLIANCE_GAP').map((x) => x.level);
  it('warns by default, blocks or is off by setting, and says nothing when checks are in place', () => {
    expect(lvl(settings)).toEqual(['warning']);
    expect(lvl({ ...settings, complianceRotaCheck: 'block' })).toEqual(['block']);
    expect(lvl({ ...settings, complianceRotaCheck: 'off' })).toEqual([]);
    expect(lvl(settings, emp())).toEqual([]);
    expect(runChecks(emp({ complianceGaps: ['DBS check', 'Right to work'] }), sh, settings).find((x) => x.code === 'COMPLIANCE_GAP')!.message).toContain('DBS check, Right to work');
  });
});

describe('recruitment stages and the new starter checklist', () => {
  it('only allowed moves; "started" is reached only by creating the record', () => {
    expect(allowedNext('applied')).not.toContain('accepted');
    expect(allowedNext('offered')).toContain('accepted');
    expect(allowedNext('accepted')).not.toContain('started');
    expect(allowedNext('started')).toEqual([]);
  });
  it('automatic items tick themselves from the record; manual ones do not', () => {
    expect(derivedDone('compliance', { complianceState: 'in_place' })).toBe(true);
    expect(derivedDone('compliance', { complianceState: 'review_overdue' })).toBe(true);
    expect(derivedDone('compliance', { complianceState: 'pending' })).toBe(false);
    expect(derivedDone('compliance', { complianceState: 'missing' })).toBe(false);
    expect(derivedDone('sign_in', { hasSignIn: false })).toBe(false);
    expect(derivedDone('policies', { policiesToSign: 0 })).toBe(true);
    expect(derivedDone('policies', { policiesToSign: 2 })).toBe(false);
    expect(derivedDone('other', {})).toBeNull();
  });
  it('readiness for the first shift: awaiting checks wins, then other "before the first shift" items, otherwise ready', () => {
    expect(readiness({ missingChecks: [], openBeforeFirstShift: [] })).toBe('ready');
    expect(readiness({ missingChecks: ['DBS check'], openBeforeFirstShift: [] })).toBe('awaiting_checks');
    expect(readiness({ missingChecks: [], openBeforeFirstShift: [{ kind: 'compliance', label: 'Right to work checked' }] })).toBe('awaiting_checks');
    expect(readiness({ missingChecks: [], openBeforeFirstShift: [{ kind: 'other', label: 'Induction day' }] })).toBe('onboarding_outstanding');
    expect(readiness({ missingChecks: ['DBS check'], openBeforeFirstShift: [{ kind: 'other', label: 'Induction day' }] })).toBe('awaiting_checks');
  });
});
