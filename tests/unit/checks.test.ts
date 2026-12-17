import { describe, expect, it } from 'vitest';
import { evaluate, payLabel, runChecks, type EmpCtx, type TargetShift } from '../../server/src/rota/checks.ts';
import type { Settings } from '../../server/src/lib/settings.ts';
import { shiftInstants } from '../../server/src/lib/time.ts';

const settings: Settings = { minDaysAhead: 28, publicationMethod: 'A', minRestHours: 11, maxWeeklyHours: 48, overtimeThresholdHours: 40, cutOffDay: 19, payWorkingDaysAfter: 5, bankHolidayRegion: 'england-and-wales', crossHomeMode: 'block_with_override', leaveYearStart: '01-01', notificationChannels: 'in_app', maxUploadMb: 5, clockInWindowMinutes: 30, lateAfterMinutes: 5, earlyLeaveAfterMinutes: 5, extraTimeAfterMinutes: 15, missingClockOutAfterMinutes: 60, longAbsenceDays: 28, leaveOverlapScope: 'department', trainingExpiryWarningDays: 60, trainingRotaCheck: 'warning', complianceRotaCheck: 'warning', reviewsDueSoonDays: 14, payrollSplitByHome: true, payrollIncludeHoliday: true, payrollFlagMissingClockIn: true };

function emp(over: Partial<EmpCtx> = {}): EmpCtx {
  return { id: 1, name: 'Test Person', isActive: true, baseLocationId: 2, substantiveGroup: 'CARE', jobTitle: 'Care Assistant', authorisedGroups: [], authorisedLocationIds: [2],
    contractedMinutesWeek: 37.5 * 60, contractType: 'contracted', restrictions: [], absences: [], shifts: [], ...over };
}
function shift(date: string, start: string, end: string, over: Partial<TargetShift> = {}): TargetShift {
  const t = shiftInstants(date, start, end);
  return { id: 99, locationId: 2, locationName: 'Sutton Court', shiftDate: date, startTime: start, endTime: end, startAt: t.startAt, endAt: t.endAt, roleGroup: 'CARE', roleGroupName: 'Care',
    dutyTags: ['Personal care'], isNight: end <= start, paidMinutes: t.scheduledMinutes - 30, ...over };
}
function lite(id: number, date: string, start: string, end: string, locationId = 2) {
  const t = shiftInstants(date, start, end);
  return { id, locationId, shiftDate: date, startAt: t.startAt, endAt: t.endAt, paidMinutes: t.scheduledMinutes - 30 };
}
const codes = (r: { code: string }[]) => r.map((x) => x.code);

describe('allocation checks', () => {
  it('a suitable person passes with no issues', () => {
    expect(runChecks(emp(), shift('2026-12-16', '07:00', '14:30'), settings)).toEqual([]);
  });
  it('blocks a role the person does not hold', () => {
    const r = runChecks(emp(), shift('2026-12-16', '07:00', '14:30', { roleGroup: 'SENIOR', roleGroupName: 'Senior' }), settings);
    expect(r.find((x) => x.code === 'ROLE_NOT_HELD')?.level).toBe('block');
  });
  it('allows an authorised extra role (e.g. Manager or Deputy covering Senior, scenario 14)', () => {
    const mgr = emp({ substantiveGroup: null, jobTitle: 'Deputy Manager', authorisedGroups: ['SENIOR'] });
    expect(codes(runChecks(mgr, shift('2026-12-16', '07:00', '14:30', { roleGroup: 'SENIOR', roleGroupName: 'Senior' }), settings))).not.toContain('ROLE_NOT_HELD');
  });
  it('an unauthorised home needs an override with a reason, or is blocked (scenario 12)', () => {
    const r = runChecks(emp(), shift('2026-12-16', '07:00', '14:30', { locationId: 3, locationName: 'Sutton Manor' }), settings);
    expect(r.find((x) => x.code === 'HOME_NOT_AUTHORISED')?.level).toBe('override');
    expect(evaluate(r, {}, false).ok).toBe(false);
    expect(evaluate(r, {}, false).blocks[0].code).toBe('HOME_NOT_AUTHORISED');
    expect(evaluate(r, {}, true).ok).toBe(false);
    expect(evaluate(r, { HOME_NOT_AUTHORISED: 'Emergency cover agreed' }, true).ok).toBe(true);
    const strict = runChecks(emp(), shift('2026-12-16', '07:00', '14:30', { locationId: 3, locationName: 'Sutton Manor' }), { ...settings, crossHomeMode: 'block' });
    expect(strict.find((x) => x.code === 'HOME_NOT_AUTHORISED')?.level).toBe('block');
    expect(evaluate(strict, { HOME_NOT_AUTHORISED: 'x' }, true).ok).toBe(false);
  });
  it('blocks someone off sick', () => {
    const r = runChecks(emp({ absences: [{ startDate: '2026-12-15', endDate: '2026-12-17' }] }), shift('2026-12-16', '07:00', '14:30'), settings);
    expect(r.find((x) => x.code === 'ON_ABSENCE')?.level).toBe('block');
  });
  it('blocks double booking, including at another home and across midnight', () => {
    const night = emp({ shifts: [lite(5, '2026-12-15', '22:00', '07:00', 3)] });
    expect(codes(runChecks(night, shift('2026-12-16', '06:30', '14:30'), settings))).toContain('DOUBLE_BOOKED');
    expect(codes(runChecks(night, shift('2026-12-16', '07:00', '14:30'), settings))).not.toContain('DOUBLE_BOOKED');
  });
  it('flags short rest against the example setting (warning only)', () => {
    const r = runChecks(emp({ shifts: [lite(5, '2026-12-15', '14:30', '22:00')] }), shift('2026-12-16', '07:00', '14:30'), settings);
    expect(r.find((x) => x.code === 'REST_EXAMPLE')?.level).toBe('warning');
    expect(codes(runChecks(emp({ shifts: [lite(5, '2026-12-15', '14:30', '22:00')] }), shift('2026-12-16', '07:00', '14:30'), { ...settings, minRestHours: 8 }))).not.toContain('REST_EXAMPLE');
  });
});

describe('restrictions are detected (scenario 13)', () => {
  const R = (kind: any, params: any, extra: any = {}) => ({ id: 1, kind, params, operationalText: 'Test restriction', validFrom: null, validTo: null, ...extra });
  it('no nights', () => {
    expect(codes(runChecks(emp({ restrictions: [R('no_nights', {})] }), shift('2026-12-16', '22:00', '07:00'), settings))).toContain('RESTRICTION_NIGHTS');
    expect(codes(runChecks(emp({ restrictions: [R('no_nights', {})] }), shift('2026-12-16', '07:00', '14:30'), settings))).not.toContain('RESTRICTION_NIGHTS');
  });
  it('days of the week', () => {
    expect(codes(runChecks(emp({ restrictions: [R('no_days', { days: [6, 7] })] }), shift('2026-12-19', '07:00', '14:30'), settings))).toContain('RESTRICTION_DAYS');
    expect(codes(runChecks(emp({ restrictions: [R('no_days', { days: [6, 7] })] }), shift('2026-12-18', '07:00', '14:30'), settings))).not.toContain('RESTRICTION_DAYS');
  });
  it('maximum hours', () => {
    const e = emp({ restrictions: [R('max_hours', { max_minutes_week: 24 * 60 })], shifts: [lite(5, '2026-12-14', '07:00', '14:30'), lite(6, '2026-12-15', '07:00', '14:30'), lite(7, '2026-12-17', '07:00', '14:30')] });
    expect(codes(runChecks(e, shift('2026-12-18', '07:00', '14:30'), settings))).toContain('RESTRICTION_HOURS');
  });
  it('time window', () => {
    const e = emp({ restrictions: [R('time_window', { earliest: '07:00', latest: '15:00' })] });
    expect(codes(runChecks(e, shift('2026-12-16', '07:00', '14:30'), settings))).not.toContain('RESTRICTION_TIMES');
    expect(codes(runChecks(e, shift('2026-12-16', '14:30', '22:00'), settings))).toContain('RESTRICTION_TIMES');
  });
  it('role and duty', () => {
    const e = emp({ authorisedGroups: ['SENIOR'], restrictions: [R('no_role', { role_group: 'SENIOR' }), R('no_duty', { duty: 'Medication administration' })] });
    const r = runChecks(e, shift('2026-12-16', '07:00', '14:30', { roleGroup: 'SENIOR', roleGroupName: 'Senior', dutyTags: ['Medication administration'] }), settings);
    expect(codes(r)).toEqual(expect.arrayContaining(['RESTRICTION_ROLE', 'RESTRICTION_DUTY']));
  });
  it('temporary restrictions apply only within their dates', () => {
    const e = emp({ restrictions: [R('no_nights', {}, { validTo: '2026-12-20' })] });
    expect(codes(runChecks(e, shift('2026-12-19', '22:00', '07:00'), settings))).toContain('RESTRICTION_NIGHTS');
    expect(codes(runChecks(e, shift('2026-12-21', '22:00', '07:00'), settings))).not.toContain('RESTRICTION_NIGHTS');
  });
  it('warnings need a reason before they can go ahead', () => {
    const r = runChecks(emp({ restrictions: [R('no_nights', {})] }), shift('2026-12-16', '22:00', '07:00'), settings);
    expect(evaluate(r, {}, false).ok).toBe(false);
    expect(evaluate(r, { RESTRICTION_NIGHTS: '  ' }, false).ok).toBe(false);
    expect(evaluate(r, { RESTRICTION_NIGHTS: 'Agreed with employee for this week only' }, false).ok).toBe(true);
  });
});

describe('contracted, additional and overtime hours', () => {
  it('labels extra hours as additional until the example overtime threshold, then overtime', () => {
    const four = [14, 15, 16, 17].map((d, i) => lite(10 + i, `2026-12-${d}`, '08:00', '20:00'));
    const e = emp({ shifts: four.slice(0, 2) });
    expect(payLabel(e, shift('2026-12-18', '07:00', '14:30'), settings)).toBe('additional');
    expect(payLabel(emp({ shifts: four }), shift('2026-12-18', '07:00', '14:30'), settings)).toBe('overtime');
  });
  it('reports hours over contract as information only', () => {
    const e = emp({ contractedMinutesWeek: 7 * 60, shifts: [lite(5, '2026-12-14', '07:00', '14:30')] });
    const r = runChecks(e, shift('2026-12-16', '07:00', '14:30'), settings);
    expect(r.find((x) => x.code === 'OVER_CONTRACT')?.level).toBe('info');
    expect(evaluate(r, {}, false).ok).toBe(true);
  });
});
