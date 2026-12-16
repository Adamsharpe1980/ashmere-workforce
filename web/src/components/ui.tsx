import { useEffect, useState, type ReactNode } from 'react';
import { ApiError } from '../api';
import type { Check } from '../types';

export function Modal({ title, onClose, children, footer, wide }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined}>
        <div className="modal-head"><h2 style={{ flex: 1 }}>{title}</h2><button className="btn ghost small" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function Drawer({ title, onClose, children, footer }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <>
      <div className="overlay" style={{ zIndex: 89, background: 'rgba(26,32,44,.25)' }} onMouseDown={onClose} />
      <aside className="drawer" role="dialog" aria-label={typeof title === 'string' ? title : 'Panel'}>
        <div className="modal-head"><h2 style={{ flex: 1 }}>{title}</h2><button className="btn ghost small" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="drawer-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </aside>
    </>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  const e = error as ApiError;
  const d = e.details;
  const list: string[] = [];
  if (d?.reasons) list.push(...d.reasons);
  if (d?.notEligible) list.push(...d.notEligible);
  if (Array.isArray(d) && typeof d[0] === 'string') list.push(...d);
  if (d?.blocks) list.push(...d.blocks.map((b: Check) => b.message));
  return (
    <div className="alert bad" role="alert"><div><strong>{e.message ?? String(error)}</strong>{list.length > 0 && <ul>{list.map((x, i) => <li key={i}>{x}</li>)}</ul>}</div></div>
  );
}

export function Checks({ checks }: { checks: Check[] }) {
  if (!checks?.length) return <div className="alert ok">No problems found.</div>;
  return <ul className="checks">{checks.map((c, i) => <li key={i} className={c.level}><strong>{c.level === 'block' ? 'Blocked' : c.level === 'override' ? 'Needs authorised override' : c.level === 'warning' ? 'Warning' : 'Note'}:</strong> {c.message}</li>)}</ul>;
}

/** Asks for a reason for every warning or override before an allocation goes ahead. */
export function AckForm({ items, acks, setAcks }: { items: Check[]; acks: Record<string, string>; setAcks: (a: Record<string, string>) => void }) {
  if (!items.length) return null;
  return (
    <div className="alert warn" style={{ flexDirection: 'column' }}>
      <strong>Confirm with a reason to continue</strong>
      {items.map((c) => (
        <label key={c.code} className="field" style={{ width: '100%' }}>
          <span>{c.message}</span>
          <input aria-label={`Reason for ${c.code}`} placeholder="Reason (recorded in the audit history)" value={acks[c.code] ?? ''} onChange={(e) => setAcks({ ...acks, [c.code]: e.target.value })} />
        </label>
      ))}
    </div>
  );
}

export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    setLoading(true);
    fn().then((d) => { if (live) { setData(d); setError(null); } }).catch((e) => live && setError(e)).finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [...deps, n]); // eslint-disable-line
  return { data, error, loading, reload: () => setN((x) => x + 1), setData };
}

export function Loading() { return <div className="empty">Loading…</div>; }
export function Empty({ children }: { children: ReactNode }) { return <div className="empty">{children}</div>; }
export function ExamplePill() { return <span className="pill example" title="Example value: not an Ashmere rule until confirmed">Example</span>; }
