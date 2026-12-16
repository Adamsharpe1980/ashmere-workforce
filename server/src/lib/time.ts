/**
 * Date and time helpers. All rota times are wall-clock times in Europe/London.
 * A shift belongs to the date it starts (X7); a finish earlier than the start means the next day.
 */
const TZ = 'Europe/London';

const dtf = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

function parts(d: Date) {
  const o: Record<string, number> = {};
  for (const p of dtf.formatToParts(d)) if (p.type !== 'literal') o[p.type] = Number(p.value);
  return o as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** Offset of Europe/London from UTC at an instant, in minutes (0 in winter, 60 in summer). */
function offsetMinutes(d: Date): number {
  const p = parts(d);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - d.getTime()) / 60000);
}

/** Convert a London wall-clock date + time to a UTC instant. */
export function londonToInstant(date: string, time: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let off = offsetMinutes(new Date(guess));
  let t = guess - off * 60000;
  const off2 = offsetMinutes(new Date(t));
  if (off2 !== off) t = guess - off2 * 60000;
  return new Date(t);
}

/** London calendar date (YYYY-MM-DD) for an instant. */
export function londonDate(d: Date): string {
  const p = parts(d);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}
export function londonTime(d: Date): string {
  const p = parts(d);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

export function pad(n: number) {
  return String(n).padStart(2, '0');
}

export function parseHm(t: string): number {
  const m = /^([0-2]\d):([0-5]\d)$/.exec(t);
  if (!m) throw new Error(`Invalid time ${t}`);
  const v = Number(m[1]) * 60 + Number(m[2]);
  if (v >= 24 * 60) throw new Error(`Invalid time ${t}`);
  return v;
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

/** ISO weekday 1 = Monday ... 7 = Sunday */
export function isoWeekday(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return wd === 0 ? 7 : wd;
}

/** Monday of the Monday–Sunday rota week containing date. */
export function weekStart(date: string): string {
  return addDays(date, 1 - isoWeekday(date));
}

export function daysBetween(a: string, b: string): number {
  const [y1, m1, d1] = a.split('-').map(Number);
  const [y2, m2, d2] = b.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

export interface ShiftTimes {
  startAt: Date;
  endAt: Date;
  /** Elapsed minutes on the clock (handles midnight and clock changes) */
  scheduledMinutes: number;
}

/** Start and finish instants for a shift starting on `date`. Finish at or before start = next day. */
export function shiftInstants(date: string, start: string, end: string): ShiftTimes {
  const s = parseHm(start);
  const e = parseHm(end);
  const endDate = e <= s ? addDays(date, 1) : date;
  const startAt = londonToInstant(date, start);
  const endAt = londonToInstant(endDate, end);
  return { startAt, endAt, scheduledMinutes: Math.round((endAt.getTime() - startAt.getTime()) / 60000) };
}

export interface MinutesBreakdown {
  scheduledMinutes: number;
  unpaidBreakMinutes: number;
  paidBreakMinutes: number;
  paidMinutes: number;      // scheduled minus unpaid break (paid break stays inside paid time)
  handoverMinutes: number;  // shown separately; payroll treatment not assumed (P5)
}

export function breakdown(scheduledMinutes: number, unpaid: number, paid: number, handover: number): MinutesBreakdown {
  return {
    scheduledMinutes,
    unpaidBreakMinutes: unpaid,
    paidBreakMinutes: paid,
    paidMinutes: Math.max(0, scheduledMinutes - unpaid),
    handoverMinutes: handover,
  };
}

export function fmtMinutes(m: number): string {
  const sign = m < 0 ? '-' : '';
  const a = Math.abs(m);
  return `${sign}${Math.floor(a / 60)}h ${pad(a % 60)}m`;
}

export function hoursString(m: number): string {
  return (m / 60).toFixed(2);
}
