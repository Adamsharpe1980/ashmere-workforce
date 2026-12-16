import { describe, expect, it } from 'vitest';
import { addDays, breakdown, isoWeekday, londonDate, londonTime, londonToInstant, shiftInstants, weekStart } from '../../server/src/lib/time.ts';

describe('Monday to Sunday rota weeks', () => {
  it('finds the Monday of any day in the week', () => {
    expect(weekStart('2026-12-16')).toBe('2026-12-14'); // Wednesday
    expect(weekStart('2026-12-14')).toBe('2026-12-14'); // Monday
    expect(weekStart('2026-12-20')).toBe('2026-12-14'); // Sunday belongs to the week before Monday 21st
    expect(weekStart('2027-01-01')).toBe('2026-12-28'); // across the year end
  });
  it('numbers weekdays 1 (Monday) to 7 (Sunday)', () => {
    expect(isoWeekday('2026-12-14')).toBe(1);
    expect(isoWeekday('2026-12-20')).toBe(7);
  });
  it('adds days across month and leap-year boundaries', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('overnight shifts crossing midnight (scenario 18)', () => {
  it('a 22:00–07:00 night is 9 hours and finishes the next morning', () => {
    const t = shiftInstants('2026-12-16', '22:00', '07:00');
    expect(t.scheduledMinutes).toBe(540);
    expect(londonDate(t.startAt)).toBe('2026-12-16');
    expect(londonDate(t.endAt)).toBe('2026-12-17');
    expect(londonTime(t.endAt)).toBe('07:00');
  });
  it('a Lodge 20:00–08:00 night is 12 hours', () => {
    expect(shiftInstants('2026-12-16', '20:00', '08:00').scheduledMinutes).toBe(720);
  });
  it('a night over the clocks going forward is one hour shorter on the clock', () => {
    // 28 March 2027: clocks go forward at 01:00 GMT
    expect(shiftInstants('2027-03-27', '22:00', '07:00').scheduledMinutes).toBe(480);
  });
  it('a night over the clocks going back is one hour longer', () => {
    // 31 October 2027: clocks go back at 02:00 BST
    expect(shiftInstants('2027-10-30', '22:00', '07:00').scheduledMinutes).toBe(600);
  });
  it('a day shift is in BST in summer and GMT in winter', () => {
    expect(londonToInstant('2027-07-01', '07:00').toISOString()).toBe('2027-07-01T06:00:00.000Z');
    expect(londonToInstant('2027-01-01', '07:00').toISOString()).toBe('2027-01-01T07:00:00.000Z');
  });
});

describe('paid and unpaid breaks (scenario 17)', () => {
  it('unpaid break comes off paid time, paid break stays in, handover shown separately', () => {
    const b = breakdown(540, 30, 30, 15);
    expect(b.paidMinutes).toBe(510);
    expect(b.unpaidBreakMinutes).toBe(30);
    expect(b.paidBreakMinutes).toBe(30);
    expect(b.handoverMinutes).toBe(15);
  });
  it('a 7.5 hour early shift with a 30 minute unpaid break pays 7 hours', () => {
    expect(breakdown(shiftInstants('2026-12-16', '07:00', '14:30').scheduledMinutes, 30, 0, 15).paidMinutes).toBe(420);
  });
});
