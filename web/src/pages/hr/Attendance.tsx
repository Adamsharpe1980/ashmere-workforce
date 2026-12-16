import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, post, qs } from '../../api';
import { useApp } from '../../app-context';
import { addDays, fmtDate, fmtDateTime, hm } from '../../format';
import { Empty, ErrorBox, ExamplePill, Loading, Modal, useLoad } from '../../components/ui';
import { ATT_STATUS, EXCEPTION, HomeFilter, fmtTime, isoToLondonLocal, londonToIso, useDefaultHome } from './common';

/** Attendance: clock-in and clock-out records compared with the published rota. Planned hours stay on the rota. */
export function AttendancePage() {
  const { meta } = useApp();
  const today = meta?.today ?? '';
  const [loc, setLoc] = useState<number | null>(useDefaultHome('attendance.view', false));
  const [from, setFrom] = useState(addDays(today, -6));
  const [to, setTo] = useState(today);
  const [show, setShow] = useState<'review' | 'all'>('review');
  const { data, error, reload } = useLoad(() => loc ? api<any>(`/attendance?${qs({ location: loc, from, to })}`) : Promise.resolve(null), [loc, from, to]);
  const [review, setReview] = useState<any>(null);
  const [times, setTimes] = useState<any>(null);
  const [corr, setCorr] = useState<{ c: any; approve: boolean } | null>(null);
  const [allMissing, setAllMissing] = useState(false);
  const rows = (data?.records ?? []).filter((r: any) => show === 'all' || r.status === 'needs_review' || r.status === 'queried' || r.status === 'open');
  return (
    <>
      <div className="page-head"><div><h1>Attendance</h1><p>Clock-in and clock-out times from the Staff App, compared with the published rota. Planned rota hours are never changed by attendance.</p></div></div>
      <div className="rota-toolbar">
        <HomeFilter value={loc} onChange={setLoc} allowAll={false} perm="attendance.view" />
        <label className="row small">From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="row small">To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <select aria-label="Show" value={show} onChange={(e) => setShow(e.target.value as any)}><option value="review">Needs attention</option><option value="all">All records</option></select>
      </div>
      <ErrorBox error={error} />
      {!data ? <Loading /> : (
        <>
          <div className="kpis">
            <div className="kpi"><div className="v">{hm(data.totals.planned)}</div><div className="l">Planned on the published rota</div></div>
            <div className="kpi"><div className="v">{hm(data.totals.worked)}</div><div className="l">Worked (clocked, less unpaid breaks)</div></div>
            <div className={`kpi ${data.totals.needsReview ? 'warn' : 'good'}`}><div className="v">{data.totals.needsReview}</div><div className="l">Need review</div></div>
            <div className="kpi"><div className="v">{data.totals.open}</div><div className="l">Clocked in now</div></div>
            <div className={`kpi ${data.notClockedIn.length ? 'warn' : 'good'}`}><div className="v">{data.notClockedIn.length}</div><div className="l">Shifts with no clock-in</div></div>
          </div>
          {data.corrections.filter((c: any) => c.status === 'requested').length > 0 && (
            <div className="card"><h2>Correction requests</h2>
              <table className="t"><thead><tr><th>Employee</th><th>Shift</th><th>Recorded</th><th>Asked for</th><th>Reason</th><th /></tr></thead><tbody>
                {data.corrections.filter((c: any) => c.status === 'requested').map((c: any) => (
                  <tr key={c.id} data-testid="correction-row">
                    <td><strong>{c.employee}</strong></td>
                    <td>{fmtDate(c.work_date ?? c.shift_date)}{c.start_time ? ` · ${c.start_time}–${c.end_time}` : ''}</td>
                    <td className="small">{c.attendance_id ? `${fmtTime(c.clock_in_at)} – ${fmtTime(c.clock_out_at)}` : 'No clock-in'}</td>
                    <td className="small">{c.requested_in_at ? `In ${fmtTime(c.requested_in_at)}` : ''}{c.requested_in_at && c.requested_out_at ? ', ' : ''}{c.requested_out_at ? `Out ${fmtTime(c.requested_out_at)}` : ''}</td>
                    <td className="small">{c.reason}</td>
                    <td>{data.canReview && <div className="row"><button className="btn small primary" onClick={() => setCorr({ c, approve: true })}>Accept</button><button className="btn small" onClick={() => setCorr({ c, approve: false })}>Decline</button></div>}</td>
                  </tr>
                ))}
              </tbody></table>
            </div>
          )}
          <div className="card">
            <h2>Attendance records</h2>
            {rows.length === 0 ? <Empty>Nothing needs attention for these dates.</Empty> : (
              <table className="t"><thead><tr><th>Employee</th><th>Date</th><th>Planned</th><th>Clocked</th><th>Worked</th><th>Flags</th><th>Status</th><th /></tr></thead><tbody>
                {rows.map((r: any) => (
                  <tr key={r.id} data-testid="attendance-row">
                    <td><Link to={`/employees/${r.employee_id}`}><strong>{r.employee}</strong></Link><div className="tiny muted">{r.job_title}</div></td>
                    <td>{fmtDate(r.work_date)}</td>
                    <td className="small">{r.start_time ? `${r.start_time}–${r.end_time}` : <span className="muted">No shift</span>}{r.planned_paid_minutes != null && <div className="tiny muted">{hm(r.planned_paid_minutes)} paid</div>}</td>
                    <td className="small">{fmtTime(r.clock_in_at)} – {r.clock_out_at ? fmtTime(r.clock_out_at) : <span className="muted">not yet</span>}{r.source !== 'staff_app' && <div className="tiny muted">Entered by a manager</div>}</td>
                    <td className="small">{r.worked_minutes != null ? hm(r.worked_minutes) : '—'}{r.extra_minutes > 0 && <div className="tiny">+{hm(r.extra_minutes)} {r.extra_label === 'overtime' ? 'overtime' : 'additional'}{r.extra_decision ? ` (${r.extra_decision === 'accepted' ? 'accepted' : 'not accepted'})` : ''}</div>}</td>
                    <td>{r.exceptions.map((x: string) => <span key={x} className={`pill ${EXCEPTION[x]?.[1] ?? ''}`} style={{ marginRight: 4 }}>{EXCEPTION[x]?.[0] ?? x}{x === 'late' ? ` ${r.minutes_late}m` : x === 'early_leave' ? ` ${r.minutes_early_leave}m` : ''}</span>)}{r.note && <div className="tiny muted">“{r.note}”</div>}</td>
                    <td><span className={`pill ${ATT_STATUS[r.status][1]}`}>{ATT_STATUS[r.status][0]}</span>{r.reviewed_by_name && <div className="tiny muted">{r.reviewed_by_name}</div>}{r.review_note && <div className="tiny muted">“{r.review_note}”</div>}</td>
                    <td>{data.canReview && <div className="row">
                      {r.clock_out_at && r.status !== 'approved' && <button className="btn small primary" onClick={() => setReview(r)}>Review</button>}
                      <button className="btn small" onClick={() => setTimes({ attendance: r })}>Edit times</button>
                    </div>}</td>
                  </tr>
                ))}
              </tbody></table>
            )}
          </div>
          {data.notClockedIn.length > 0 && (
            <div className="card"><h2>Published shifts with no clock-in</h2>
              <table className="t"><thead><tr><th>Employee</th><th>Date</th><th>Shift</th><th /></tr></thead><tbody>
                {(allMissing ? data.notClockedIn : data.notClockedIn.slice(0, 15)).map((s: any) => (
                  <tr key={s.shift_id} data-testid="no-clock-row"><td><strong>{s.employee}</strong><div className="tiny muted">{s.job_title}</div></td><td>{fmtDate(s.shift_date)}</td><td>{s.start_time}–{s.end_time}</td>
                    <td>{data.canReview && <button className="btn small" onClick={() => setTimes({ shift: s })}>Record times</button>}</td></tr>
                ))}
              </tbody></table>
              {!allMissing && data.notClockedIn.length > 15 && <button className="btn small" onClick={() => setAllMissing(true)}>Show all {data.notClockedIn.length}</button>}
              <p className="tiny muted">This may mean the person forgot to clock in, was absent, or the shift is still to start. Nothing is assumed.</p>
            </div>
          )}
          <p className="tiny muted">Late, early and extra-time thresholds are example settings <ExamplePill /> until Ashmere confirms them (Settings). "Overtime" or "additional" is a label only, from the example overtime threshold: pay treatment is for Ashmere and payroll to decide.</p>
        </>
      )}
      {review && <ReviewModal r={review} onClose={() => setReview(null)} onDone={() => { setReview(null); reload(); }} />}
      {times && <TimesModal t={times} onClose={() => setTimes(null)} onDone={() => { setTimes(null); reload(); }} />}
      {corr && <CorrectionModal c={corr.c} approve={corr.approve} onClose={() => setCorr(null)} onDone={() => { setCorr(null); reload(); }} />}
    </>
  );
}

function ReviewModal({ r, onClose, onDone }: { r: any; onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  const hasExtra = r.exceptions.includes('extra_time');
  const [f, setF] = useState({ decision: 'approved', extraDecision: hasExtra ? '' : null as string | null, note: r.review_note ?? '' });
  const [err, setErr] = useState<unknown>(null);
  const needsNote = f.decision === 'queried' || f.extraDecision === 'not_accepted' || r.exceptions.length > 0;
  const save = async () => { try { await post(`/attendance/${r.id}/review`, { decision: f.decision, extraDecision: f.extraDecision || null, note: f.note || undefined }); toast(f.decision === 'approved' ? 'Attendance approved.' : 'Attendance queried.', 'ok'); onDone(); } catch (e) { setErr(e); } };
  return (
    <Modal title={`Review attendance: ${r.employee}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={(hasExtra && !f.extraDecision) || (needsNote && f.note.trim().length < 3)} onClick={save}>Save review</button></>}>
      <ErrorBox error={err} />
      <p>{fmtDate(r.work_date)} · planned {r.start_time ? `${r.start_time}–${r.end_time} (${hm(r.planned_paid_minutes)} paid)` : 'no shift'} · clocked {fmtTime(r.clock_in_at)}–{fmtTime(r.clock_out_at)} ({hm(r.worked_minutes ?? 0)} worked)</p>
      <label className="field">Decision<select value={f.decision} onChange={(e) => setF({ ...f, decision: e.target.value })}><option value="approved">Approve</option><option value="queried">Query with the person</option></select></label>
      {hasExtra && <label className="field">Extra time ({hm(r.extra_minutes)}, labelled {r.extra_label})<select value={f.extraDecision ?? ''} onChange={(e) => setF({ ...f, extraDecision: e.target.value })}><option value="">Choose…</option><option value="accepted">Accept the extra time</option><option value="not_accepted">Do not accept the extra time</option></select></label>}
      <label className="field">{needsNote ? 'Note (required)' : 'Note (optional)'}<input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
      <p className="tiny muted">Approved hours are recorded for the pay period report. Nothing is sent to payroll.</p>
    </Modal>
  );
}

function TimesModal({ t, onClose, onDone }: { t: { attendance?: any; shift?: any }; onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  const a = t.attendance;
  const [f, setF] = useState({ clockIn: isoToLondonLocal(a?.clock_in_at ?? t.shift?.start_at ?? null), clockOut: isoToLondonLocal(a?.clock_out_at ?? t.shift?.end_at ?? null), reason: '' });
  const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    try {
      await post('/attendance/times', { attendanceId: a?.id ?? null, shiftId: a ? null : t.shift.shift_id, clockIn: londonToIso(f.clockIn), clockOut: f.clockOut ? londonToIso(f.clockOut) : null, reason: f.reason });
      toast('Times saved.', 'ok'); onDone();
    } catch (e) { setErr(e); }
  };
  return (
    <Modal title={`${a ? 'Edit' : 'Record'} times: ${a?.employee ?? t.shift.employee}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!f.clockIn || f.reason.trim().length < 3} onClick={save}>Save</button></>}>
      <ErrorBox error={err} />
      <div className="form-grid">
        <label className="field">Clock in<input type="datetime-local" value={f.clockIn} onChange={(e) => setF({ ...f, clockIn: e.target.value })} /></label>
        <label className="field">Clock out<input type="datetime-local" value={f.clockOut} onChange={(e) => setF({ ...f, clockOut: e.target.value })} /></label>
      </div>
      <label className="field">Reason (kept in the audit history)<input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="For example: confirmed with the nurse in charge" /></label>
      <p className="tiny muted">The original clock times stay in the audit history. The rota shift is not changed.</p>
    </Modal>
  );
}

function CorrectionModal({ c, approve, onClose, onDone }: { c: any; approve: boolean; onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  const [note, setNote] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const save = async () => { try { await post(`/attendance-corrections/${c.id}/decide`, { approve, note: note || undefined }); toast(approve ? 'Correction accepted. The times have been updated.' : 'Correction declined.', 'ok'); onDone(); } catch (e) { setErr(e); } };
  return (
    <Modal title={`${approve ? 'Accept' : 'Decline'} correction: ${c.employee}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className={`btn ${approve ? 'primary' : 'danger'}`} disabled={!approve && note.trim().length < 3} onClick={save}>{approve ? 'Accept' : 'Decline'}</button></>}>
      <ErrorBox error={err} />
      <p className="small">“{c.reason}” · asked {fmtDateTime(c.requested_at)}</p>
      <label className="field">{approve ? 'Note (optional)' : 'Reason for declining'}<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
    </Modal>
  );
}
