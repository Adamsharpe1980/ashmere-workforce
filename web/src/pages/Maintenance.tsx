import { useState } from 'react';
import { api, post } from '../api';
import { useApp } from '../app-context';
import { fmtDate, fmtDateTime, hm } from '../format';
import { ErrorBox, Loading, useLoad } from '../components/ui';

const WD = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function MaintenancePage() {
  const { meta, me, toast } = useApp();
  const { data, error, reload } = useLoad(() => api<any>('/maintenance'), []);
  const homes = (meta?.locations ?? []).filter((l) => l.kind === 'home');
  const [f, setF] = useState({ employeeId: '', locationId: '', date: meta?.today ?? '', start: '', end: '', reason: '', authorisedByName: me?.displayName ?? '' });
  const [err, setErr] = useState<unknown>(null);
  const [notes, setNotes] = useState<Record<number, string>>({});
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const save = async () => {
    setErr(null);
    try {
      const r = await post('/callouts', { ...f, employeeId: Number(f.employeeId), locationId: Number(f.locationId) });
      toast(`Call-out recorded: ${hm(r.durationMinutes)}${r.overlapsNormalHours ? ' (note: overlaps normal working hours)' : ''}. Sent for payroll review.`, 'ok');
      setF({ ...f, start: '', end: '', reason: '' }); reload();
    } catch (e) { setErr(e); }
  };
  const review = async (id: number, status: string) => {
    try { await post(`/callouts/${id}/review`, { status, note: notes[id] ?? '' }); toast('Payroll review recorded.', 'ok'); reload(); } catch (e) { setErr(e); }
  };
  return (
    <>
      <div className="page-head"><div><h1>Maintenance: fixed hours and call-outs</h1><p>Maintenance staff work fixed hours, not the shift rota. Extra call-outs are recorded here and sent for payroll review.</p></div></div>
      <div className="card">
        <h2>Normal working patterns</h2>
        <table className="t" style={{ marginTop: 8 }}><thead><tr><th>Employee</th><th>Based at</th><th>Authorised homes</th>{[1, 2, 3, 4, 5, 6, 7].map((d) => <th key={d}>{WD[d]}</th>)}<th className="num">Hours a week</th></tr></thead><tbody>
          {data.staff.map((s: any) => <tr key={s.id}><td><strong>{s.name}</strong></td><td>{s.base_home}</td><td className="small">{s.homes.join(', ')}</td>
            {[1, 2, 3, 4, 5, 6, 7].map((d) => { const p = s.pattern.find((x: any) => x.weekday === d); return <td key={d} className="small">{p ? `${p.start}–${p.end}` : <span className="muted">–</span>}</td>; })}
            <td className="num">{hm(s.patternMinutesWeek)}</td></tr>)}
        </tbody></table>
      </div>
      <div className="card">
        <h2>Record a call-out</h2>
        <ErrorBox error={err} />
        <div className="form-grid" style={{ marginTop: 8 }}>
          <label className="field">Employee attending<select value={f.employeeId} onChange={(e) => setF({ ...f, employeeId: e.target.value })}><option value="">Choose…</option>{data.staff.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          <label className="field">Home<select value={f.locationId} onChange={(e) => setF({ ...f, locationId: e.target.value })}><option value="">Choose…</option>{homes.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</select></label>
          <label className="field">Date<input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
          <label className="field">Start<input type="time" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></label>
          <label className="field">Finish<span className="hint">Earlier than start = next day</span><input type="time" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></label>
          <label className="field">Authorised by<span className="hint">Any authorised person</span><input list="authorisers" value={f.authorisedByName} onChange={(e) => setF({ ...f, authorisedByName: e.target.value })} /></label>
        </div>
        <datalist id="authorisers">{data.authorisers.map((a: any) => <option key={a.id} value={a.display_name} />)}</datalist>
        <label className="field" style={{ marginTop: 8 }}>Reason<input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="e.g. Boiler failure, no heating on ground floor" /></label>
        <button className="btn primary" style={{ marginTop: 10 }} disabled={!f.employeeId || !f.locationId || !f.start || !f.end} onClick={save}>Record call-out</button>
      </div>
      <div className="card">
        <h2>Call-out log</h2>
        <table className="t" style={{ marginTop: 8 }}><thead><tr><th>Date</th><th>Employee</th><th>Home</th><th>Time</th><th className="num">Duration</th><th>Reason</th><th>Authorised by</th><th>Payroll review</th></tr></thead><tbody>
          {data.callOuts.map((c: any) => (
            <tr key={c.id}><td>{fmtDate(c.call_date)}</td><td>{c.employee_name}</td><td>{c.location_name}</td><td>{c.start_time}–{c.end_time}</td><td className="num">{hm(c.duration_minutes)}</td><td className="small">{c.reason}</td>
              <td className="small">{c.authorised_by_name}<div className="tiny muted">Recorded by {c.recorded_by}, {fmtDateTime(c.created_at)}</div></td>
              <td><span className={`pill ${c.payroll_status === 'reviewed' ? 'ok' : c.payroll_status === 'queried' ? 'bad' : 'warn'}`}>{c.payroll_status.replace('_', ' ')}</span>
                {c.reviewed_by && <div className="tiny muted">{c.reviewed_by}{c.review_note ? `: ${c.review_note}` : ''}</div>}
                {data.canReview && c.payroll_status === 'awaiting_review' && <div className="row" style={{ marginTop: 4 }}><input placeholder="Note" style={{ width: 110 }} value={notes[c.id] ?? ''} onChange={(e) => setNotes({ ...notes, [c.id]: e.target.value })} /><button className="btn small" onClick={() => review(c.id, 'reviewed')}>Reviewed</button><button className="btn small danger" onClick={() => review(c.id, 'queried')}>Query</button></div>}
              </td></tr>
          ))}
        </tbody></table>
      </div>
    </>
  );
}
