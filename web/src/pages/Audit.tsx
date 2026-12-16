import { useState } from 'react';
import { api, qs } from '../api';
import { useApp } from '../app-context';
import { fmtDateTime } from '../format';
import { Empty, ErrorBox, Loading, useLoad } from '../components/ui';

const AREAS = [['', 'Everything'], ['shift.', 'Shifts'], ['rota.', 'Rota and publishing'], ['absence.', 'Sickness'], ['help.', 'Help requests'], ['cover.', 'Cover requests'], ['swap.', 'Swaps'], ['crosshome.', 'Cross-home authorisation'], ['restriction', 'Restrictions'], ['callout.', 'Call-outs'], ['actual.', 'Actual hours'], ['settings.', 'Settings'], ['permissions.', 'Permissions'], ['staffing.', 'Staffing guides'], ['auth.', 'Sign-ins'], ['user.', 'User accounts']];

export function AuditPage() {
  const { homes } = useApp();
  const [f, setF] = useState({ location: '', action: '', q: '', from: '', to: '' });
  const [applied, setApplied] = useState(f);
  const { data, error } = useLoad(() => api<any[]>(`/audit?${qs({ ...applied, limit: 300 })}`), [JSON.stringify(applied)]);
  const [open, setOpen] = useState<number | null>(null);
  return (
    <>
      <div className="page-head"><div><h1>Audit history</h1><p>Every change and decision is recorded here with who, when and why. Entries can never be edited or deleted.</p></div></div>
      <div className="card">
        <div className="form-grid">
          <label className="field">Home<select value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })}><option value="">All I can see</option>{homes.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</select></label>
          <label className="field">Area<select value={f.action} onChange={(e) => setF({ ...f, action: e.target.value })}>{AREAS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label className="field">Search<input value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Name, text or reason" /></label>
          <label className="field">From<input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
          <label className="field">To<input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
        </div>
        <button className="btn primary" style={{ marginTop: 8 }} onClick={() => setApplied(f)}>Show</button>
      </div>
      <ErrorBox error={error} />
      {!data ? <Loading /> : data.length === 0 ? <Empty>No audit entries match.</Empty> : (
        <div className="card table-wrap"><table className="t"><thead><tr><th>When</th><th>Who</th><th>Home</th><th>What happened</th><th>Reason</th></tr></thead><tbody>
          {data.map((a) => (
            <tr key={a.id} onClick={() => setOpen(open === a.id ? null : a.id)} style={{ cursor: 'pointer' }}>
              <td className="small" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(a.occurred_at)}</td><td className="small">{a.actor_name}</td><td className="small">{a.location ?? '–'}</td>
              <td><span className="tiny muted">{a.action}</span><div>{a.summary}</div>
                {open === a.id && (a.before || a.after) && <pre className="tiny" style={{ whiteSpace: 'pre-wrap', background: 'var(--bg)', padding: 8, borderRadius: 6 }}>{a.before ? `Before: ${JSON.stringify(a.before, null, 1)}\n` : ''}{a.after ? `After: ${JSON.stringify(a.after, null, 1)}` : ''}</pre>}</td>
              <td className="small">{a.reason ?? ''}</td></tr>
          ))}
        </tbody></table></div>
      )}
    </>
  );
}
