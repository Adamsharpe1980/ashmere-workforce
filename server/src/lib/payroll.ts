import { addDays, isoWeekday } from './time.ts';

/**
 * Payroll calendar.
 * Confirmed: cut-off is the 19th of each month; pay date is five working days after the 19th,
 * skipping weekends and applicable bank holidays.
 * Prototype assumptions (P7): the period runs from the 20th of the previous month to the 19th;
 * the cut-off does not move when the 19th is a weekend; England and Wales bank holidays apply.
 */
export interface PayPeriod {
  start: string;
  cutOff: string;
  payDate: string;
  label: string;
}

const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];

export function payDateFor(cutOff: string, holidays: Set<string>, workingDaysAfter = 5): string {
  let d = cutOff;
  let counted = 0;
  while (counted < workingDaysAfter) {
    d = addDays(d, 1);
    if (isoWeekday(d) <= 5 && !holidays.has(d)) counted++;
  }
  return d;
}

export function payPeriodContaining(date: string, holidays: Set<string>, cutOffDay = 19, workingDaysAfter = 5): PayPeriod {
  const [y, m, d] = date.split('-').map(Number);
  let cy = y, cm = m;
  if (d > cutOffDay) { cm += 1; if (cm > 12) { cm = 1; cy += 1; } }
  return periodForCutOff(cy, cm, holidays, cutOffDay, workingDaysAfter);
}

export function periodForCutOff(year: number, month: number, holidays: Set<string>, cutOffDay = 19, workingDaysAfter = 5): PayPeriod {
  const cutOff = `${year}-${String(month).padStart(2, '0')}-${String(cutOffDay).padStart(2, '0')}`;
  let py = year, pm = month - 1;
  if (pm < 1) { pm = 12; py -= 1; }
  const start = addDays(`${py}-${String(pm).padStart(2, '0')}-${String(cutOffDay).padStart(2, '0')}`, 1);
  return { start, cutOff, payDate: payDateFor(cutOff, holidays, workingDaysAfter), label: `${MONTHS[month - 1]} ${year}` };
}
