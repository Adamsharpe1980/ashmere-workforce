import { useState } from 'react';
import { api, post } from '../api';
import { useApp } from '../app-context';
import { fmtDate, fmtDateTime } from '../format';
import { Empty, ErrorBox, Loading, useLoad } from '../components/ui';

const STATUS: Record<string, [string, string]> = {
  awaiting_colleague: ['Waiting for colleague', 'info'], awaiting_manager: ['Waiting for approval', 'warn'], approved: ['Approved', 'ok'],
  rejected: ['Rejected', 'bad'], colleague_declined: ['Colleague declined', ''], cancelled: ['Withdrawn', ''],
};

export function SwapsPage() {
  const { toast } = useApp();
  const [status, setStatus] = useState('awaiting_manager');
  const { data, error, reload } = useLoad(() => api<any[]>(`/swaps?status=${status}`), [status]);
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const [err, setErr] = useState<unknown>(null);
  const decide = async (id: number, approve: boolean) => {
    setErr(null);
    try { await post(`/swaps/${id}/decide`, { approve, reason: reasons[id] ?? '' }); toast(approve ? 'Swap approved. The rota is updated and both staff notified.' : 'Swap rejected. Both staff have been told why.', 'ok'); reload(); } catch (e) { setErr(e); }
  };
  return (
    <>
      <div className="page-head"><div><h1>Shift swap requests</h1><p>Swaps are only between people with the same job role (Managers and Deputies may swap Senior shifts). The colleague must accept first; the rota changes only when you approve.</p></div></div>
      <div className="tabs">{['awaiting_manager', 'awaiting_colleague', 'approved', 'rejected', 'all'].map((s) => <button key={s} className={status === s ? 'on' : ''} onClick={() => setStatus(s)}>{s === 'all' ? 'All' : STATUS[s][0]}</button>)}</div>
      <ErrorBox error={err || error} />
      {!data ? <Loading /> : data.length === 0 ? <Empty>No swap requests here.</Empty> : data.map((s) => (
        <div key={s.id} className="card">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h3>Swap #{s.id}: {s.requester.name} ⇄ {s.colleague.name}</h3>
            <span className={`pill ${STATUS[s.status][1]}`}>{STATUS[s.status][0]}</span>
          </div>
          <div className="grid2" style={{ marginTop: 10 }}>
            <div><div className="small muted">{s.requester.name} ({s.requester.job}) gives</div>{s.requesterShift && <strong>{s.requesterShift.locationName} · {fmtDate(s.requesterShift.date)} · {s.requesterShift.shiftName} {s.requesterShift.start}–{s.requesterShift.end}</strong>}</div>
            <div><div className="small muted">{s.colleague.name} ({s.colleague.job}) gives</div>{s.colleagueShift && <strong>{s.colleagueShift.locationName} · {fmtDate(s.colleagueShift.date)} · {s.colleagueShift.shiftName} {s.colleagueShift.start}–{s.colleagueShift.end}</strong>}</div>
          </div>
          {s.note && <p className="small">Note: “{s.note}”</p>}
          <div className="tiny muted">Requested {fmtDateTime(s.createdAt)}{s.colleagueRespondedAt ? ` · colleague replied ${fmtDateTime(s.colleagueRespondedAt)}` : ''}{s.decidedAt ? ` · decided ${fmtDateTime(s.decidedAt)} by ${s.managerName}` : ''}{s.decisionReason ? ` · “${s.decisionReason}”` : ''}</div>
          {s.evaluation && (
            <div style={{ marginTop: 10 }}>
              {s.evaluation.valid ? <div className="alert ok">Checks passed: same job role, both authorised at the home, available, no conflicts.</div> : <div className="alert bad" style={{ flexDirection: 'column' }}><strong>This swap fails the checks and cannot be approved:</strong><ul>{s.evaluation.reasons.map((r: string, i: number) => <li key={i}>{r}</li>)}</ul></div>}
              {s.evaluation.warnings.length > 0 && <div className="alert warn" style={{ flexDirection: 'column' }}><strong>Warnings (a reason is needed to approve):</strong><ul>{s.evaluation.warnings.map((w: string, i: number) => <li key={i}>{w}</li>)}</ul></div>}
              {s.canDecide && (
                <div className="row">
                  <input style={{ flex: 1 }} placeholder={!s.evaluation.valid ? 'Reason for rejecting (required)' : s.evaluation.warnings.length ? 'Reason (required: see warnings above)' : 'Note (optional; required to reject)'} value={reasons[s.id] ?? ''} onChange={(e) => setReasons({ ...reasons, [s.id]: e.target.value })} aria-label="Decision reason" />
                  <button className="btn primary" disabled={!s.evaluation.valid} onClick={() => decide(s.id, true)}>Approve swap</button>
                  <button className="btn danger" onClick={() => decide(s.id, false)}>Reject</button>
                </div>
              )}
            </div>
          )}
        </div>
      ))}
    </>
  );
}
