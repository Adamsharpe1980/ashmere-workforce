const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function parse(d: string) { const [y, m, dd] = String(d).slice(0, 10).split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd)); }
export function addDays(d: string, n: number) { const t = parse(d); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
export function weekStart(d: string) { const t = parse(d); const wd = t.getUTCDay() || 7; return addDays(d, 1 - wd); }
export function dayName(d: string) { return DAYS[parse(d).getUTCDay()]; }
export function fmtDate(d: string, opts: { day?: boolean; year?: boolean } = {}) {
  const t = parse(d);
  return `${opts.day === false ? '' : DAYS[t.getUTCDay()] + ' '}${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]}${opts.year ? ' ' + t.getUTCFullYear() : ''}`;
}
export function fmtRange(a: string, b: string) { return `${fmtDate(a, { day: false })} – ${fmtDate(b, { day: false, year: true })}`; }
export function hm(mins: number) { const s = mins < 0 ? '-' : ''; const a = Math.abs(Math.round(mins)); return `${s}${Math.floor(a / 60)}h${a % 60 ? ' ' + String(a % 60).padStart(2, '0') + 'm' : ''}`; }
export function hrs(mins: number) { return (mins / 60).toFixed(mins % 60 === 0 ? 0 : 1); }
export function fmtDateTime(iso: string) {
  const d = new Date(iso);
  return d.toLocaleString('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
export function initials(name: string) { return name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase(); }
export const SECTION_NAMES: Record<string, string> = { CARE: 'Care', KITCHEN: 'Kitchen', HSK_DOM: 'Housekeeping & Domestic' };
export const STATE_LABEL: Record<string, string> = { covered: 'Covered', above_usual: 'Above usual', below_usual: 'Below usual pattern', no_senior: 'No Senior', not_planned: 'Not planned' };
