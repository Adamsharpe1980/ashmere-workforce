import { useApp } from '../../app-context';

/** Home filter for HR pages: "All homes" for organisation-wide users, otherwise only the homes the person can see. */
export function HomeFilter({ value, onChange, allowAll = true, perm }: { value: number | null; onChange: (v: number | null) => void; allowAll?: boolean; perm: string }) {
  const { meta, me } = useApp();
  const p = me?.permissions[perm];
  const homes = (meta?.locations ?? []).filter((l) => l.kind === 'home' && (p === 'all' || (Array.isArray(p) && p.includes(l.id))));
  const all = p === 'all' && allowAll;
  return (
    <select aria-label="Home" value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      {all && <option value="">All homes</option>}
      {homes.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
    </select>
  );
}

/** First home the user can see for a permission, preferring the home chosen in the header. */
export function useDefaultHome(perm: string, allowAll = true): number | null {
  const { meta, me, home } = useApp();
  const p = me?.permissions[perm];
  if (p === 'all') return allowAll ? null : home ?? (meta?.locations ?? []).find((l) => l.kind === 'home')?.id ?? null;
  const ids = Array.isArray(p) ? p : [];
  return home && ids.includes(home) ? home : ids[0] ?? null;
}

export const fmtTime = (iso: string | null) => iso ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }) : '—';

export const EXCEPTION: Record<string, [string, string]> = {
  late: ['Late', 'warn'], early_leave: ['Left early', 'warn'], missing_clock_out: ['Missing clock-out', 'bad'], no_shift: ['No shift', 'info'], extra_time: ['Extra time', 'teal'],
};
export const ATT_STATUS: Record<string, [string, string]> = {
  open: ['Clocked in', 'info'], complete: ['Matches the rota', 'ok'], needs_review: ['Needs review', 'warn'], approved: ['Approved', 'ok'], queried: ['Queried', 'bad'],
};
export const TRAINING_STATE: Record<string, [string, string]> = {
  valid: ['Valid', 'ok'], due_soon: ['Due soon', 'warn'], expired: ['Expired', 'bad'], awaiting_verification: ['Awaiting check', 'info'], rejected: ['Rejected', 'bad'],
  missing: ['Missing', 'bad'], not_required: ['Not required', ''], competent: ['Competent', 'ok'], not_yet_competent: ['Not yet competent', 'bad'], not_assessed: ['Not assessed', 'bad'], review_due: ['Review due', 'warn'], review_overdue: ['Review overdue', 'warn'],
};
export const FIT: Record<string, string> = { yes: 'Fit to return', yes_with_adjustments: 'Fit to return with adjustments', not_yet: 'Not yet fit to return' };

export function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

/** London local date-time (yyyy-mm-ddThh:mm) to an ISO instant with the right offset (GMT or BST). */
export function londonToIso(local: string): string {
  const [d, t] = local.split('T');
  const guess = new Date(`${d}T${t}:00Z`);
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', hour12: false }).formatToParts(guess);
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const offset = ((h - guess.getUTCHours()) + 24) % 24; // 0 in winter, 1 in summer
  return new Date(guess.getTime() - offset * 3600000).toISOString();
}
export function isoToLondonLocal(iso: string | null): string {
  if (!iso) return '';
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(iso));
  const g = (k: string) => p.find((x) => x.type === k)?.value ?? '';
  return `${g('year')}-${g('month')}-${g('day')}T${g('hour') === '24' ? '00' : g('hour')}:${g('minute')}`;
}
