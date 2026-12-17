import { describe, expect, it } from 'vitest';
import { runChecks, type EmpCtx, type TargetShift } from '../../server/src/rota/checks.ts';
import type { Settings } from '../../server/src/lib/settings.ts';
import { shiftInstants } from '../../server/src/lib/time.ts';
import { leaveYear } from '../../server/src/people/leave.ts';
import { checkPasswordRules } from '../../server/src/people/accounts.ts';
import { assertFictionalEmail, assertFictionalPhone, assertFictionalPostcode } from '../../server/src/people/fictional.ts';

const settings: Settings = { minDaysAhead: 28, publicationMethod: 'A', minRestHours: 11, maxWeeklyHours: 48, overtimeThresholdHours: 40, cutOffDay: 19, payWorkingDaysAfter: 5, bankHolidayRegion: 'england-and-wales', crossHomeMode: 'block_with_override', leaveYearStart: '01-01', notificationChannels: 'in_app', maxUploadMb: 5, clockInWindowMinutes: 30, lateAfterMinutes: 5, earlyLeaveAfterMinutes: 5, extraTimeAfterMinutes: 15, missingClockOutAfterMinutes: 60, longAbsenceDays: 28, leaveOverlapScope: 'department', trainingExpiryWarningDays: 60, trainingRotaCheck: 'warning', complianceRotaCheck: 'warning', reviewsDueSoonDays: 14, payrollSplitByHome: true, payrollIncludeHoliday: true, payrollFlagMissingClockIn: true };
const emp = (over: Partial<EmpCtx> = {}): EmpCtx => ({ id: 1, name: 'Test Person', isActive: true, baseLocationId: 2, substantiveGroup: 'CARE', jobTitle: 'Care Assistant', authorisedGroups: [], authorisedLocationIds: [2],
  contractedMinutesWeek: 37.5 * 60, contractType: 'contracted', restrictions: [], absences: [], shifts: [], ...over });
function shift(date: string, start = '07:00', end = '14:30'): TargetShift {
  const t = shiftInstants(date, start, end);
  return { id: 99, locationId: 2, locationName: 'Sutton Court', shiftDate: date, startTime: start, endTime: end, startAt: t.startAt, endAt: t.endAt, roleGroup: 'CARE', roleGroupName: 'Care', dutyTags: [], isNight: false, paidMinutes: t.scheduledMinutes - 30 };
}
const level = (e: EmpCtx, s: TargetShift, code: string) => runChecks(e, s, settings).find((x) => x.code === code)?.level;

describe('rota checks that use the employee record', () => {
  it('blocks someone temporarily not working', () => expect(level(emp({ employmentStatus: 'not_working' }), shift('2026-12-16'), 'NOT_WORKING')).toBe('block'));
  it('blocks a shift before the start date, but not on it', () => {
    expect(level(emp({ startDate: '2026-12-17' }), shift('2026-12-16'), 'NOT_STARTED')).toBe('block');
    expect(level(emp({ startDate: '2026-12-16' }), shift('2026-12-16'), 'NOT_STARTED')).toBeUndefined();
  });
  it('blocks a shift after the last working day, but not on it', () => {
    expect(level(emp({ endDate: '2026-12-15' }), shift('2026-12-16'), 'LEFT')).toBe('block');
    expect(level(emp({ endDate: '2026-12-16' }), shift('2026-12-16'), 'LEFT')).toBeUndefined();
  });
  it('blocks approved holiday', () => expect(level(emp({ leave: [{ startDate: '2026-12-15', endDate: '2026-12-16' }] }), shift('2026-12-16'), 'ON_LEAVE')).toBe('block'));
  it('availability is a warning only: unavailable day, or outside a limited window', () => {
    // 2026-12-16 is a Wednesday (3)
    expect(level(emp({ availability: [{ weekday: 3, state: 'unavailable', earliest: null, latest: null }] }), shift('2026-12-16'), 'UNAVAILABLE')).toBe('warning');
    expect(level(emp({ availability: [{ weekday: 3, state: 'limited', earliest: '09:00', latest: '17:00' }] }), shift('2026-12-16'), 'UNAVAILABLE')).toBe('warning');
    expect(level(emp({ availability: [{ weekday: 3, state: 'limited', earliest: '07:00', latest: '15:00' }] }), shift('2026-12-16'), 'UNAVAILABLE')).toBeUndefined();
    expect(level(emp({ availability: [{ weekday: 4, state: 'unavailable', earliest: null, latest: null }] }), shift('2026-12-16'), 'UNAVAILABLE')).toBeUndefined();
  });
});

describe('leave year (from the example setting)', () => {
  it('calendar year by default', () => expect(leaveYear('2026-12-16', '01-01')).toEqual({ start: '2026-01-01', end: '2026-12-31' }));
  it('an April start', () => {
    expect(leaveYear('2026-12-16', '04-01')).toEqual({ start: '2026-04-01', end: '2027-03-31' });
    expect(leaveYear('2027-02-01', '04-01')).toEqual({ start: '2026-04-01', end: '2027-03-31' });
  });
});

describe('password rules and the fictional-data guard', () => {
  it('password rules', () => {
    expect(checkPasswordRules('short', 'a.b@example.test')).not.toBeNull();
    expect(checkPasswordRules('password123', 'a.b@example.test')).not.toBeNull();
    expect(checkPasswordRules('jo.bloggs-rocks', 'jo.bloggs@example.test')).not.toBeNull();
    expect(checkPasswordRules('Correct-Horse-42', 'jo.bloggs@example.test')).toBeNull();
  });
  it('only fictional emails, phone numbers and postcodes are accepted', () => {
    expect(() => assertFictionalEmail('x@example.test', 'Email')).not.toThrow();
    expect(() => assertFictionalEmail('x@gmail.com', 'Email')).toThrow();
    expect(() => assertFictionalPhone('07700 900123', 'Phone')).not.toThrow();
    expect(() => assertFictionalPhone('07911 123456', 'Phone')).toThrow();
    expect(() => assertFictionalPostcode('ZZ99 1AB')).not.toThrow();
    expect(() => assertFictionalPostcode('NG1 1AA')).toThrow();
  });
});
