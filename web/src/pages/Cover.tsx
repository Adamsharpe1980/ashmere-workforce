import { useState } from 'react';
import { api, post } from '../api';
import { useApp } from '../app-context';
import { fmtDate, fmtDateTime } from '../format';
import type { Shift } from '../types';
import { HomeSwitch } from '../components/Layout';
import { ShiftDrawer } from '../components/ShiftDrawer';
import { CoverPanel } from '../components/CoverPanel';
import { Drawer, Empty, ErrorBox, Loading, useLoad } from '../components/ui';

export function CoverPage() {
  const { home, can, toast } = useApp();
  const vac = useLoad(() => (home ? api<Shift[]>(`/vacancies?location=${home}&days=28`) : Promise.resolve([])), [home]);
  const reqs = useLoad(() => (home ? api<any[]>(`/cover-requests?status=open&location=${home}`) : Promise.resolve([])), [home]);
  const help = useLoad(() => api<any[]>(`/help-requests`), [home]);
  const [open, setOpen] = useState<number | null>(null);
  const [helpCover, setHelpCover] = useState<{ shift: Shift; id: number } | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const reload = () => { vac.reload(); reqs.reload(); help.reload(); };
  if (!home) return <Loading />;
  const openHelp = (help.data ?? []).filter((h) => h.status === 'open' && h.location_id === home);
  return (
    <>
      <div className="page-head"><div><h1>Vacancies &amp; cover</h1><p>Every unfilled shift in the next 28 days, open cover requests with volunteers, and staff who have asked for help.</p></div><HomeSwitch /></div>
      <ErrorBox error={err || vac.error || reqs.error} />
      {openHelp.length > 0 && (
        <div className="card">
          <h2>Staff asking for help ({openHelp.length})</h2>
          <p className="small muted">The shift stays theirs until you approve a change.</p>
          <table className="t"><tbody>{openHelp.map((h) => (
            <tr key={h.id}><td><strong>{h.employee_name}</strong><div className="small muted">“{h.message}” · {fmtDateTime(h.created_at)}</div></td>
              <td>{h.shift && `${fmtDate(h.shift.date)} ${h.shift.shiftName} ${h.shift.start}–${h.shift.end}`}</td>
              <td className="num"><div className="row" style={{ justifyContent: 'flex-end' }}>
                {can('cover.send', home) && h.shift && <button className="btn primary small" onClick={() => setHelpCover({ shift: h.shift, id: h.id })}>Find cover</button>}
                {can('cover.approve', home) && <button className="btn small" onClick={async () => { try { await post(`/help-requests/${h.id}/decide`, { decision: 'declined', note: 'Please work the shift as planned' }); toast('Help request declined; the employee has been told.', 'ok'); reload(); } catch (e) { setErr(e); } }}>Decline</button>}
              </div></td></tr>
          ))}</tbody></table>
        </div>
      )}
      <div className="card">
        <h2>Open cover requests ({reqs.data?.length ?? 0})</h2>
        {!reqs.data ? <Loading /> : reqs.data.length === 0 ? <Empty>No open cover requests.</Empty> : (
          <table className="t"><thead><tr><th>Shift</th><th>Sent</th><th>Replies</th><th /></tr></thead><tbody>
            {reqs.data.map((r) => (
              <tr key={r.id}><td><strong>{fmtDate(r.shift.date)} · {r.shift.shiftName} {r.shift.start}–{r.shift.end}</strong><div className="small muted">{r.shift.roleGroupName}{r.shift.employeeName ? ` · currently ${r.shift.employeeName} (help requested)` : ''}</div></td>
                <td className="small">{fmtDateTime(r.sent_at)}<br />{r.recipients} staff · {r.sent_by}</td>
                <td>{r.responses.filter((x: any) => x.response === 'volunteered').map((x: any) => <span key={x.employeeId} className="pill ok" style={{ marginRight: 4 }}>✋ {x.name}</span>)}{r.responses.filter((x: any) => x.response === 'volunteered').length === 0 && <span className="muted small">No volunteers yet</span>}</td>
                <td className="num"><button className="btn primary small" onClick={() => setOpen(r.shift.id)}>Review</button></td></tr>
            ))}
          </tbody></table>
        )}
      </div>
      <div className="card">
        <h2>Vacant shifts, next 28 days ({vac.data?.length ?? 0})</h2>
        {!vac.data ? <Loading /> : vac.data.length === 0 ? <Empty>No vacancies. Every position in the next 28 days is filled.</Empty> : (
          <table className="t"><thead><tr><th>Date</th><th>Shift</th><th>Position</th><th>Why vacant</th><th>Status</th><th /></tr></thead><tbody>
            {vac.data.map((s) => (
              <tr key={s.id}><td>{fmtDate(s.date)}</td><td>{s.shiftName} {s.start}–{s.end}</td><td>{s.roleGroupName}</td>
                <td>{s.vacancyReason === 'sickness' ? <span className="pill bad">Sickness · {s.vacatedEmployeeName}</span> : s.vacancyReason === 'removed' ? <span className="pill">Removed · {s.vacatedEmployeeName}</span> : <span className="pill">Unfilled</span>}</td>
                <td><span className={`pill ${s.status === 'published' ? 'ok' : 'warn'}`}>{s.status}</span>{s.openCoverRequests > 0 && <span className="pill info" style={{ marginLeft: 4 }}>⚑ request sent</span>}</td>
                <td className="num"><button className="btn primary small" onClick={() => setOpen(s.id)}>Find cover</button></td></tr>
            ))}
          </tbody></table>
        )}
      </div>
      {open && <ShiftDrawer shiftId={open} onClose={() => setOpen(null)} onChanged={reload} />}
      {helpCover && <Drawer title={`Find cover for ${helpCover.shift.employeeName}`} onClose={() => setHelpCover(null)}>
        <div className="alert info">{helpCover.shift.employeeName} stays on this shift until you approve a volunteer.</div>
        <CoverPanel shift={helpCover.shift} helpRequestId={helpCover.id} onChanged={reload} />
      </Drawer>}
    </>
  );
}
