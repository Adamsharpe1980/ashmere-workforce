import { useState } from 'react';
import { api, del, patch, post } from '../api';
import { useApp } from '../app-context';
import { fmtDate, fmtDateTime, hm } from '../format';
import type { Shift } from '../types';
import { AssignDialog } from './AssignDialog';
import { CoverPanel } from './CoverPanel';
import { Checks, Drawer, ErrorBox, Loading, useLoad } from './ui';

export function ShiftSummary({ s }: { s: Shift }) {
  return (
    <div className="card" style={{ background: '#fafcfd' }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div><strong style={{ fontSize: '1.05rem' }}>{s.shiftName} · {s.start}–{s.end}</strong><div className="muted small">{s.locationName} · {fmtDate(s.date, { year: true })} · {s.roleGroupName} position</div></div>
        <div className="col" style={{ alignItems: 'flex-end' }}>
          <span className={`pill ${s.status === 'published' ? 'ok' : 'warn'}`}>{s.status === 'published' ? 'Published' : 'Draft'}</span>
          {s.changedAfterPublish && <span className="pill info">Changed since publishing</span>}
        </div>
      </div>
      <div className="row small" style={{ marginTop: 8 }}>
        <span>On shift: <strong>{s.employeeName ?? <span style={{ color: 'var(--danger)' }}>Vacant</span>}</strong>{s.employeeJobTitle && <span className="muted"> ({s.employeeJobTitle})</span>}</span>
        {s.coveringLabel && <span className="pill teal">{s.coveringLabel}</span>}
        {!s.employeeId && s.vacancyReason && <span className="pill bad">{s.vacancyReason === 'sickness' ? `Vacant: sickness (${s.vacatedEmployeeName})` : s.vacancyReason === 'removed' ? `Vacant: removed${s.vacatedEmployeeName ? ` (${s.vacatedEmployeeName})` : ''}` : 'Vacant'}</span>}
      </div>
      <table className="t" style={{ marginTop: 8 }}>
        <tbody>
          <tr><td>Scheduled</td><td className="num">{hm(s.scheduledMinutes)}</td><td>Handover before start{s.handoverMinutes ? '' : ' (not applicable)'}</td><td className="num">{s.handoverMinutes ? `${s.handoverMinutes}m` : '–'}</td></tr>
          <tr><td>Unpaid break</td><td className="num">{s.unpaidBreakMinutes}m</td><td>Paid break</td><td className="num">{s.paidBreakMinutes}m</td></tr>
          <tr><td><strong>Paid time</strong></td><td className="num"><strong>{hm(s.paidMinutes)}</strong></td><td colSpan={2} className="tiny muted">{s.breaksConfirmed ? 'Handover shown separately; pay treatment to be confirmed (P5).' : 'Breaks for this shift type are not yet confirmed (X5).'}</td></tr>
        </tbody>
      </table>
    </div>
  );
}

export function ShiftDrawer({ shiftId, onClose, onChanged }: { shiftId: number; onClose: () => void; onChanged: () => void }) {
  const { can, toast } = useApp();
  const { data, error, reload } = useLoad(() => api<any>(`/shifts/${shiftId}`), [shiftId]);
  const cands = useLoad(() => api<any>(`/shifts/${shiftId}/candidates`), [shiftId]);
  const [tab, setTab] = useState<string>('');
  const [assign, setAssign] = useState<{ id: number; name: string } | null>(null);
  const [pick, setPick] = useState('');
  const [times, setTimes] = useState<{ start: string; end: string; unpaid: number; reason: string } | null>(null);
  const [actual, setActual] = useState<{ start: string; end: string; unpaid: number } | null>(null);
  const [reason, setReason] = useState('');
  const [delReason, setDelReason] = useState('');
  const [err, setErr] = useState<unknown>(null);
  if (error) return <Drawer title="Shift" onClose={onClose}><ErrorBox error={error} /></Drawer>;
  if (!data) return <Drawer title="Shift" onClose={onClose}><Loading /></Drawer>;
  const s: Shift = data.shift;
  const started = new Date(s.startAt).getTime() < Date.now();
  const editable = !started && can('rota.edit', s.locationId) && (s.status === 'draft' || can('rota.edit_published', s.locationId));
  const active = tab || (!s.employeeId && !started ? 'cover' : 'details');
  const refresh = () => { reload(); cands.reload(); onChanged(); };
  const run = async (fn: () => Promise<any>, msg: string) => {
    setErr(null);
    try { await fn(); toast(msg, 'ok'); refresh(); } catch (e) { setErr(e); }
  };
  return (
    <Drawer title={`${s.shiftName} shift`} onClose={onClose}>
      <ShiftSummary s={s} />
      <ErrorBox error={err} />
      <div className="tabs">
        <button className={active === 'details' ? 'on' : ''} onClick={() => setTab('details')}>Person &amp; times</button>
        {!started && <button className={active === 'cover' ? 'on' : ''} onClick={() => setTab('cover')}>Find cover</button>}
        {started && s.employeeId && <button className={active === 'actual' ? 'on' : ''} onClick={() => setTab('actual')}>Actual times</button>}
        <button className={active === 'history' ? 'on' : ''} onClick={() => setTab('history')}>History ({data.history.length})</button>
      </div>
      {active === 'details' && (
        <div className="col">
          {started && <div className="alert info">This shift has started. It can no longer be changed on the rota; record actual times instead.</div>}
          {s.status === 'published' && editable && <div className="alert warn">This shift is published. Any change is visible to staff immediately and they are notified.</div>}
          {data.checks && data.checks.filter((c: any) => c.level !== 'info').length > 0 && <><h4>Current warnings</h4><Checks checks={data.checks.filter((c: any) => c.level !== 'info')} /></>}
          {data.overrides.length > 0 && (
            <div className="alert warn" style={{ flexDirection: 'column' }}><strong>Warnings confirmed for this allocation</strong>
              {data.overrides.map((o: any, i: number) => <div key={i} className="small">{o.message} <em>Reason: “{o.reason}” ({o.by}, {fmtDateTime(o.created_at)})</em></div>)}
            </div>
          )}
          {editable && (
            <div className="card">
              <h3>{s.employeeId ? 'Change who is on this shift' : 'Place someone on this shift'}</h3>
              <div className="row" style={{ marginTop: 8 }}>
                <select aria-label="Choose employee" value={pick} onChange={(e) => setPick(e.target.value)} style={{ flex: 1 }}>
                  <option value="">Choose a person…</option>
                  {(cands.data?.candidates ?? []).map((c: any) => <option key={c.employeeId} value={c.employeeId} disabled={c.category === 'ineligible'}>
                    {c.category === 'suitable' ? '✓' : c.category === 'with_warnings' ? '!' : '✗'} {c.name} ({c.jobTitle}, {c.baseHome}) · {c.scheduledHoursThisWeek.toFixed(1)}h this week</option>)}
                </select>
                <button className="btn primary" disabled={!pick} onClick={() => { const c = cands.data.candidates.find((x: any) => String(x.employeeId) === pick); setAssign({ id: c.employeeId, name: c.name }); }}>Check &amp; place</button>
              </div>
              {s.employeeId && (
                <div className="row" style={{ marginTop: 10 }}>
                  <input placeholder="Reason for removing (required)" value={reason} onChange={(e) => setReason(e.target.value)} style={{ flex: 1 }} aria-label="Reason for removing" />
                  <button className="btn danger" disabled={!reason.trim()} onClick={() => run(() => post(`/shifts/${s.id}/unassign`, { reason }), 'Person removed; the shift is now vacant.')}>Remove person (make vacant)</button>
                </div>
              )}
            </div>
          )}
          {editable && (
            <div className="card">
              <h3>Times</h3>
              {!times ? <button className="btn small" style={{ marginTop: 8 }} onClick={() => setTimes({ start: s.start, end: s.end, unpaid: s.unpaidBreakMinutes, reason: '' })}>Change times</button> : (
                <div className="form-grid" style={{ marginTop: 8 }}>
                  <label className="field">Start<input type="time" value={times.start} onChange={(e) => setTimes({ ...times, start: e.target.value })} /></label>
                  <label className="field">Finish<input type="time" value={times.end} onChange={(e) => setTimes({ ...times, end: e.target.value })} /></label>
                  <label className="field">Unpaid break (min)<input type="number" min={0} value={times.unpaid} onChange={(e) => setTimes({ ...times, unpaid: Number(e.target.value) })} /></label>
                  <label className="field">Reason<input value={times.reason} onChange={(e) => setTimes({ ...times, reason: e.target.value })} /></label>
                  <div className="row"><button className="btn primary" onClick={() => run(() => patch(`/shifts/${s.id}`, { start: times.start, end: times.end, unpaidBreakMinutes: times.unpaid, reason: times.reason }), 'Shift times updated.').then(() => setTimes(null))}>Save times</button><button className="btn" onClick={() => setTimes(null)}>Cancel</button></div>
                </div>
              )}
            </div>
          )}
          {editable && (
            <div className="card">
              <h3>Remove this position</h3>
              <p className="small muted">Use this when the position is not needed (for example a planned staffing change). To record why the staffing differs from the usual pattern, add a variation reason on the coverage row.</p>
              <div className="row"><input placeholder="Reason (required)" value={delReason} onChange={(e) => setDelReason(e.target.value)} style={{ flex: 1 }} aria-label="Reason for deleting" />
                <button className="btn danger" disabled={!delReason.trim()} onClick={() => run(() => del(`/shifts/${s.id}`, { reason: delReason }), 'Shift removed from the rota.').then(onClose)}>Delete shift</button></div>
            </div>
          )}
        </div>
      )}
      {active === 'cover' && <CoverPanel shift={s} onChanged={refresh} />}
      {active === 'actual' && (
        <div className="col">
          <p className="small muted">Test actual times are compared with the rota. Differences are flagged for approval and never change the rota hours.</p>
          {data.actual && <div className="alert info">Recorded: {fmtDateTime(data.actual.actual_start_at)} to {fmtDateTime(data.actual.actual_end_at)}, unpaid break {data.actual.unpaid_break_minutes}m · status <strong>{data.actual.status.replace('_', ' ')}</strong></div>}
          {can('actuals.enter', s.locationId) && (actual ? (
            <div className="form-grid">
              <label className="field">Actual start<input type="time" value={actual.start} onChange={(e) => setActual({ ...actual, start: e.target.value })} /></label>
              <label className="field">Actual finish<input type="time" value={actual.end} onChange={(e) => setActual({ ...actual, end: e.target.value })} /></label>
              <label className="field">Unpaid break (min)<input type="number" value={actual.unpaid} onChange={(e) => setActual({ ...actual, unpaid: Number(e.target.value) })} /></label>
              <div className="row"><button className="btn primary" onClick={() => run(() => post(`/shifts/${s.id}/actual`, { start: actual.start, end: actual.end, unpaidBreakMinutes: actual.unpaid }), 'Actual times saved.').then(() => setActual(null))}>Save actual times</button></div>
            </div>
          ) : <button className="btn" onClick={() => setActual({ start: s.start, end: s.end, unpaid: s.unpaidBreakMinutes })}>Enter actual times</button>)}
        </div>
      )}
      {active === 'history' && (
        <ul className="timeline">
          {data.history.map((h: any, i: number) => <li key={i}><strong>{h.summary}</strong><div className="tiny muted">{fmtDateTime(h.occurred_at)} · {h.actor_name}{h.reason ? ` · Reason: ${h.reason}` : ''}</div></li>)}
          {data.history.length === 0 && <li className="muted">No changes recorded since the test data was loaded.</li>}
        </ul>
      )}
      {assign && <AssignDialog shiftId={s.id} employeeId={assign.id} employeeName={assign.name} onClose={() => setAssign(null)} onDone={() => { setAssign(null); setPick(''); refresh(); }} />}
    </Drawer>
  );
}
