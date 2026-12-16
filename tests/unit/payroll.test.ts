import { describe, expect, it } from 'vitest';
import { payDateFor, payPeriodContaining, periodForCutOff } from '../../server/src/lib/payroll.ts';
import { BANK_HOLIDAYS } from '../../server/src/seed/reference.ts';

const hols = new Set(BANK_HOLIDAYS.map(([d]) => d));

describe('payroll cut-off and pay date (scenario 19)', () => {
  it('pays five working days after the 19th when there are no weekends in the way', () => {
    // Mon 19 Oct 2026 -> Mon 26 Oct (Tue..Fri = 4, Mon = 5)
    expect(payDateFor('2026-10-19', hols)).toBe('2026-10-26');
  });
  it('skips weekends', () => {
    // Thu 19 Nov 2026: Fri 20, Mon 23, Tue 24, Wed 25, Thu 26
    expect(payDateFor('2026-11-19', hols)).toBe('2026-11-26');
  });
  it('skips Christmas and Boxing Day bank holidays', () => {
    // Sat 19 Dec 2026: Mon 21, Tue 22, Wed 23, Thu 24, Fri 25 is Christmas, Mon 28 is the Boxing Day substitute -> Tue 29
    expect(hols.has('2026-12-25')).toBe(true);
    expect(hols.has('2026-12-28')).toBe(true);
    expect(payDateFor('2026-12-19', hols)).toBe('2026-12-29');
  });
  it('skips Easter Monday', () => {
    // Good Friday 2027 is 26 March and Easter Monday 29 March; Fri 19 Mar -> Mon 22, Tue 23, Wed 24, Thu 25, Tue 30
    expect(payDateFor('2027-03-19', hols)).toBe('2027-03-30');
    // Mon 19 Apr 2027 -> Tue 20 .. Mon 26
    expect(payDateFor('2027-04-19', hols)).toBe('2027-04-26');
  });
  it('a period runs from the 20th to the 19th (prototype assumption P7)', () => {
    const p = payPeriodContaining('2026-12-16', hols);
    expect(p).toMatchObject({ start: '2026-11-20', cutOff: '2026-12-19', label: 'December 2026' });
    expect(payPeriodContaining('2026-12-20', hols).cutOff).toBe('2027-01-19');
    expect(periodForCutOff(2027, 1, hols).start).toBe('2026-12-20');
  });
  it('the cut-off day and working days are configurable', () => {
    expect(payDateFor('2026-10-19', hols, 3)).toBe('2026-10-22');
    expect(periodForCutOff(2026, 10, hols, 25).cutOff).toBe('2026-10-25');
  });
});
