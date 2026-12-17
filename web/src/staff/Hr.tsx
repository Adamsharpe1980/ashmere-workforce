import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, post } from '../api';
import { useApp } from '../app-context';
import { addDays, fmtDate, fmtDateTime, hm } from '../format';
import { Empty, ErrorBox, Loading, Modal, useLoad } from '../components/ui';
import { ATT_STATUS, EXCEPTION, FIT, TRAINING_STATE, fmtTime, isoToLondonLocal, londonToIso, readBase64 } from '../pages/hr/common';

/** Clock in / out card for the Staff App home screen. */
export function ClockCard() {
  const { data, error, reload } = useLoad(() => api<any>('/me/attendance'), []);
  if (error) return <ErrorBox error={error} />;
  if (!data) return null;
  return <ClockPanel data={data} reload={reload} compact />;
}

function ClockPanel({ data, reload, compact }: { data: any; reload: () => void; compact?: boolean }) {
  const { toast } = useApp();
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [noShift, setNoShift] = useState(false);
  const [note, setNote] = useState('');
  const act = async (path: string, body: any = {}) => {
    setBusy(true); setErr(null);
    try {
      const r = await post<any>(path, body);
      if (path.endsWith('clock-in')) toast(`Clocked in${r.shift ? ` for ${r.shift.start}–${r.shift.end}` : ''}.${r.minutesLate > 0 && r.exceptions.includes('late') ? ` ${r.minutesLate} minutes late.` : ''}${r.missingClockOut ? ' Your earlier clock-out is missing: please ask for a correction.' : ''}`, 'ok');
      else toast(`Clocked out. ${hm(r.worked)} worked.`, 'ok');
      setNoShift(false); setNote(''); reload();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const o = data.open;
  return (
    <div className="scard clock" data-testid="clock-card">
      <ErrorBox error={err} />
      {o ? (
        <>
          <div className="small muted">Clocked in at {o.location_name}</div>
          <div className="big">{fmtTime(o.clock_in_at)}</div>
          <div className="small">{o.planned_start_at ? `Shift ${fmtTime(o.planned_start_at)}–${fmtTime(o.planned_end_at)}` : 'No published shift'}{o.work_date ? ` · ${fmtDate(o.work_date)}` : ''}</div>
          {o.exceptions.includes('missing_clock_out') && <div className="alert warn small">You are still clocked in from {fmtDate(o.work_date)}. If you forgot to clock out, clock out and ask for a correction.</div>}
          <button className="btn primary sbig" disabled={busy} onClick={() => act('/me/clock-out')}>Clock out</button>
        </>
      ) : data.next ? (
        <>
          <div className="small muted">Your shift at {data.next.location_name}</div>
          <div className="big">{data.next.start_time}–{data.next.end_time}</div>
          <button className="btn primary sbig" disabled={busy} onClick={() => act('/me/clock-in')}>Clock in</button>
        </>
      ) : (
        <>
          <div className="small muted">Clock in & out</div>
          <div>{data.upcoming ? <>Your next shift is <strong>{fmtDate(data.upcoming.shift_date)} {data.upcoming.start_time}–{data.upcoming.end_time}</strong>. You can clock in {data.windowMinutes} minutes before it starts.</> : 'You have no published shift coming up.'}</div>
          {!noShift ? <button className="btn small" style={{ marginTop: 8 }} onClick={() => setNoShift(true)}>Clock in without a shift</button> : (
            <div style={{ marginTop: 8 }}>
              <label className="field">Why are you working? (your manager will review it)<input value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: asked to stay by the nurse in charge" /></label>
              <button className="btn primary sbig" disabled={busy || note.trim().length < 3} onClick={() => act('/me/clock-in', { note })}>Clock in</button>
            </div>
          )}
        </>
      )}
      {compact && <Link to="/staff/clock" className="small" style={{ display: 'block', marginTop: 8 }}>My clock history and corrections ›</Link>}
    </div>
  );
}

export function ClockPage() {
  const { toast } = useApp();
  const { data, error, reload } = useLoad(() => api<any>('/me/attendance'), []);
  const [corr, setCorr] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const pending = new Set(data.corrections.filter((c: any) => c.status === 'requested').map((c: any) => c.attendance_id));
  const withdraw = async (id: number) => { try { await post(`/me/attendance-corrections/${id}/withdraw`); toast('Correction withdrawn.', 'ok'); reload(); } catch (e) { setErr(e); } };
  return (
    <>
      <Link to="/staff" className="small">← Home</Link><h2 style={{ margin: '6px 0 8px' }}>Clock in & out</h2>
      <ClockPanel data={data} reload={reload} />
      <ErrorBox error={err} />
      {data.missed.length > 0 && <>
        <h3 style={{ margin: '14px 0 8px' }}>Shifts with no clock-in</h3>
        {data.missed.map((s: any) => (
          <div key={s.id} className="scard" data-testid="missed-shift"><strong>{fmtDate(s.shift_date)} · {s.start_time}–{s.end_time}</strong><div className="small">{s.location_name}</div>
            <button className="btn small" style={{ marginTop: 6 }} onClick={() => setCorr({ shift: s })}>I worked this: ask for a correction</button></div>
        ))}
      </>}
      <h3 style={{ margin: '14px 0 8px' }}>Last four weeks</h3>
      {data.recent.length === 0 ? <Empty>No clock records yet.</Empty> : data.recent.map((r: any) => (
        <div key={r.id} className="scard" data-testid="my-attendance">
          <div className="row" style={{ justifyContent: 'space-between' }}><strong>{fmtDate(r.work_date)}{r.start_time ? ` · ${r.start_time}–${r.end_time}` : ''}</strong><span className={`pill ${ATT_STATUS[r.status][1]}`}>{ATT_STATUS[r.status][0]}</span></div>
          <div className="small">Clocked {fmtTime(r.clock_in_at)} – {r.clock_out_at ? fmtTime(r.clock_out_at) : 'not clocked out'}{r.worked_minutes != null ? ` · ${hm(r.worked_minutes)} worked` : ''}</div>
          {r.exceptions.length > 0 && <div style={{ marginTop: 4 }}>{r.exceptions.map((x: string) => <span key={x} className={`pill ${EXCEPTION[x]?.[1]}`} style={{ marginRight: 4 }}>{EXCEPTION[x]?.[0]}</span>)}</div>}
          {r.extra_minutes > 0 && <div className="tiny muted">{hm(r.extra_minutes)} beyond your shift{r.extra_decision ? `: ${r.extra_decision === 'accepted' ? 'accepted by your manager' : 'not accepted'}` : ', waiting for your manager'}</div>}
          {r.review_note && <div className="tiny">Manager: “{r.review_note}”</div>}
          {r.status !== 'approved' && !pending.has(r.id) && <button className="btn small" style={{ marginTop: 6 }} onClick={() => setCorr({ attendance: r })}>Ask for a correction</button>}
          {pending.has(r.id) && <div className="tiny"><span className="pill info">Correction asked</span></div>}
        </div>
      ))}
      {data.corrections.length > 0 && <>
        <h3 style={{ margin: '14px 0 8px' }}>My correction requests</h3>
        {data.corrections.map((c: any) => (
          <div key={c.id} className="scard"><div className="row" style={{ justifyContent: 'space-between' }}><span className="small">Asked {fmtDateTime(c.requested_at)}</span>
            <span className={`pill ${c.status === 'approved' ? 'ok' : c.status === 'declined' ? 'bad' : c.status === 'requested' ? 'warn' : ''}`}>{c.status === 'requested' ? 'Waiting for your manager' : c.status === 'approved' ? 'Accepted' : c.status === 'declined' ? 'Declined' : 'Withdrawn'}</span></div>
            <div className="small">{c.requested_in_at ? `In ${fmtTime(c.requested_in_at)} ` : ''}{c.requested_out_at ? `Out ${fmtTime(c.requested_out_at)}` : ''} · “{c.reason}”</div>
            {c.decision_note && <div className="tiny">Manager: “{c.decision_note}”</div>}
            {c.status === 'requested' && <button className="btn small" style={{ marginTop: 6 }} onClick={() => withdraw(c.id)}>Withdraw</button>}</div>
        ))}
      </>}
      <p className="tiny muted" style={{ marginTop: 10 }}>Your clock times are compared with your published shifts. They do not change your rota.</p>
      {corr && <CorrectionModal t={corr} onClose={() => setCorr(null)} onDone={() => { setCorr(null); toast('Sent to your manager.', 'ok'); reload(); }} />}
    </>
  );
}

function CorrectionModal({ t, onClose, onDone }: { t: { attendance?: any; shift?: any }; onClose: () => void; onDone: () => void }) {
  const a = t.attendance, s = t.shift;
  const dateOf = a?.work_date ?? s?.shift_date;
  const [f, setF] = useState({ clockIn: a ? isoToLondonLocal(a.clock_in_at) : `${dateOf}T${s.start_time}`, clockOut: a?.clock_out_at ? isoToLondonLocal(a.clock_out_at) : a ? '' : `${dateOf}T${s.end_time}`, reason: '' });
  const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    try { await post('/me/attendance-corrections', { attendanceId: a?.id ?? null, shiftId: a ? null : s.id, clockIn: f.clockIn ? londonToIso(f.clockIn) : null, clockOut: f.clockOut ? londonToIso(f.clockOut) : null, reason: f.reason }); onDone(); } catch (e) { setErr(e); }
  };
  return (
    <Modal title={`Correct ${fmtDate(dateOf)}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={f.reason.trim().length < 3} onClick={save}>Send</button></>}>
      <ErrorBox error={err} />
      <label className="field">Clock in<input type="datetime-local" value={f.clockIn} onChange={(e) => setF({ ...f, clockIn: e.target.value })} /></label>
      <label className="field">Clock out<input type="datetime-local" value={f.clockOut} onChange={(e) => setF({ ...f, clockOut: e.target.value })} /></label>
      <label className="field">What happened?<input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="For example: I forgot to clock out" /></label>
    </Modal>
  );
}

/** Staff App home: a short training tracker that links to My training. */
export function TrainingCard() {
  const { data } = useLoad(() => api<any>('/me/training'), []);
  if (!data) return null;
  const needed = data.courses.filter((c: any) => c.level);
  if (!needed.length) return null;
  const now_ = needed.filter((c: any) => ['missing', 'expired', 'rejected'].includes(c.state)).length;
  const soon = needed.filter((c: any) => c.state === 'due_soon').length;
  const ok = needed.filter((c: any) => ['valid', 'due_soon'].includes(c.state)).length;
  const pct = Math.round((ok / needed.length) * 100);
  return (
    <Link to="/staff/me/training" className="scard" data-testid="training-card" style={{ display: 'block', color: 'inherit', textDecoration: 'none' }}>
      <div className="row" style={{ justifyContent: 'space-between' }}><strong>My training</strong><strong>{pct}% in date</strong></div>
      <div className="track-bar" style={{ margin: '6px 0' }}><span style={{ width: `${pct}%` }} /></div>
      <div className="small">{now_ || soon ? [now_ ? `${now_} to do now` : '', soon ? `${soon} due soon` : ''].filter(Boolean).join(' · ') : 'All up to date'} <span className="muted">›</span></div>
    </Link>
  );
}

/** Staff App: my training tracker, with certificate upload for checking. */
export function MyTraining() {
  const { toast } = useApp();
  const { data, error, reload } = useLoad(() => api<any>('/me/training'), []);
  const [add, setAdd] = useState<any>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const needed = data.courses.filter((c: any) => c.level);
  const todo = needed.filter((c: any) => ['missing', 'expired', 'due_soon', 'rejected'].includes(c.state));
  const now_ = needed.filter((c: any) => ['missing', 'expired', 'rejected'].includes(c.state));
  const soon = needed.filter((c: any) => c.state === 'due_soon');
  const waiting = needed.filter((c: any) => c.state === 'awaiting_verification');
  const done = needed.filter((c: any) => c.state === 'valid').sort((x: any, y: any) => (x.expiresOn ?? '9999') < (y.expiresOn ?? '9999') ? -1 : 1);
  const inDate = done.length + soon.length;
  const pct = needed.length ? Math.round((inDate / needed.length) * 100) : 100;
  const mins = (xs: any[]) => xs.reduce((t, c) => t + (c.duration_minutes ?? 0), 0);
  const len = (c: any) => [c.duration_minutes ? `${c.duration_minutes} min` : null, c.renewal_months ? `renew every ${c.renewal_months === 12 ? 'year' : `${c.renewal_months / 12} years`}` : 'once only'].filter(Boolean).join(' · ');
  const card = (c: any, action: boolean) => (
    <div key={c.id} className="scard" data-testid="my-course">
      <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}><strong>{c.name}</strong><span className={`pill ${TRAINING_STATE[c.state]?.[1]}`}>{TRAINING_STATE[c.state]?.[0]}</span></div>
      <div className="small">{c.completedOn ? `Completed ${fmtDate(c.completedOn, { year: true })}` : 'No record yet'}{c.expiresOn && c.state !== 'awaiting_verification' ? ` · ${c.state === 'expired' ? 'expired' : 'due again'} ${fmtDate(c.expiresOn, { year: true })}` : ''}{c.state === 'awaiting_verification' ? ' · waiting for HR or the training lead to check the certificate' : ''}{c.level === 'recommended' ? ' · recommended' : ''}</div>
      <div className="tiny muted">{len(c)}</div>
      {action && c.state !== 'awaiting_verification' && <button className="btn small" style={{ marginTop: 6 }} onClick={() => setAdd(c)}>Upload a certificate</button>}
    </div>
  );
  const year = data.date ? addDays(data.date, 365) : '';
  const upcoming = done.filter((c: any) => c.expiresOn && c.expiresOn <= year);
  return (
    <>
      <Link to="/staff/me" className="small">← Me</Link><h2 style={{ margin: '6px 0 8px' }}>My training</h2>
      <div className="scard" data-testid="my-training-summary">
        <div className="row" style={{ justifyContent: 'space-between' }}><strong>{todo.length === 0 ? 'Your training is up to date.' : `${todo.length} course${todo.length === 1 ? '' : 's'} need attention`}</strong><strong>{pct}%</strong></div>
        <div className="track-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Training in date" style={{ margin: '6px 0' }}><span style={{ width: `${pct}%` }} /></div>
        <div className="tiny muted">{inDate} of {needed.length} courses your role needs are in date.{now_.length ? ` About ${Math.round(mins(now_) / 6) / 10} hours of training to do now.` : ''} Only records checked by HR or the training lead count.</div>
        <div className="row small" style={{ gap: 10, marginTop: 6, flexWrap: 'wrap' }}>
          <span><span className="pill bad">{now_.length}</span> to do now</span><span><span className="pill warn">{soon.length}</span> due soon</span><span><span className="pill info">{waiting.length}</span> being checked</span><span><span className="pill ok">{done.length}</span> up to date</span>
        </div>
      </div>
      {now_.length > 0 && <><h3 style={{ margin: '14px 0 8px' }}>To do now</h3>{now_.map((c: any) => card(c, true))}</>}
      {soon.length > 0 && <><h3 style={{ margin: '14px 0 8px' }}>Due soon</h3>{soon.map((c: any) => card(c, true))}</>}
      {waiting.length > 0 && <><h3 style={{ margin: '14px 0 8px' }}>Being checked</h3>{waiting.map((c: any) => card(c, false))}</>}
      {upcoming.length > 0 && <><h3 style={{ margin: '14px 0 8px' }}>Coming up in the next year</h3>
        <div className="scard">{upcoming.map((c: any) => <div key={c.id} className="row small" style={{ justifyContent: 'space-between', padding: '3px 0' }}><span>{c.name}</span><span className="muted">{fmtDate(c.expiresOn, { year: true })}</span></div>)}</div></>}
      {done.length > 0 && <details style={{ marginTop: 14 }}><summary><strong>Up to date ({done.length})</strong></summary>{done.map((c: any) => card(c, true))}</details>}
      {data.competencies.filter((c: any) => c.required).length > 0 && <>
        <h3 style={{ margin: '14px 0 8px' }}>Competency</h3>
        {data.competencies.filter((c: any) => c.required).map((c: any) => (
          <div key={c.id} className="scard"><div className="row" style={{ justifyContent: 'space-between' }}><strong>{c.name}</strong><span className={`pill ${TRAINING_STATE[c.state]?.[1]}`}>{TRAINING_STATE[c.state]?.[0]}</span></div>
            <div className="tiny muted">{c.assessedOn ? `Last assessed ${fmtDate(c.assessedOn, { year: true })}` : 'Your manager arranges this on shift.'}</div></div>
        ))}
      </>}
      {data.records.some((r: any) => r.status === 'rejected') && <>
        <h3 style={{ margin: '14px 0 8px' }}>Sent back to you</h3>
        {data.records.filter((r: any) => r.status === 'rejected').map((r: any) => <div key={r.id} className="scard"><strong>{r.course}</strong><div className="small">“{r.verification_note}”</div></div>)}
      </>}
      {add && <UploadCertificate course={add} onClose={() => setAdd(null)} onDone={() => { setAdd(null); toast('Sent for checking.', 'ok'); reload(); }} />}
    </>
  );
}

function UploadCertificate({ course, onClose, onDone }: { course: any; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ completedOn: '', expiresOn: '', provider: '' });
  const [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    try { await post('/me/training', { courseId: course.id, completedOn: f.completedOn, expiresOn: f.expiresOn || null, provider: f.provider || undefined, certificate: file ? { fileName: file.name, contentBase64: await readBase64(file) } : null }); onDone(); } catch (e) { setErr(e); }
  };
  return (
    <Modal title={course.name} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!f.completedOn || (course.evidence_required && !file)} onClick={save}>Send for checking</button></>}>
      <ErrorBox error={err} />
      <label className="field">Date completed<input type="date" value={f.completedOn} onChange={(e) => setF({ ...f, completedOn: e.target.value })} /></label>
      {!course.renewal_months && <label className="field">Expiry date on the certificate (if there is one)<input type="date" value={f.expiresOn} onChange={(e) => setF({ ...f, expiresOn: e.target.value })} /></label>}
      <label className="field">Training provider (optional)<input value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value })} /></label>
      <label className="field">Certificate (photo or PDF){course.evidence_required ? '' : ' (optional)'}<input type="file" accept=".pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
      <p className="tiny muted">HR or the training lead will check it. It counts once it has been checked.</p>
    </Modal>
  );
}

/** Staff App: my absence history (no confidential detail), with fit note upload. */
export function MyAbsences({ refresh = 0 }: { refresh?: number }) {
  const { toast } = useApp();
  const { data, error, reload } = useLoad(() => api<any[]>('/me/absences'), [refresh]);
  const [up, setUp] = useState<any>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  return (
    <>
      <h3 style={{ margin: '14px 0 8px' }}>My absence history</h3>
      {data.length === 0 ? <Empty>No absence recorded.</Empty> : data.map((a) => (
        <div key={a.id} className="scard" data-testid="my-absence">
          <div className="row" style={{ justifyContent: 'space-between' }}><strong>{a.type_name}: {fmtDate(a.start_date)}{a.end_date !== a.start_date ? ` – ${fmtDate(a.end_date)}` : ''}</strong>
            <span className={`pill ${a.status === 'open' ? 'bad' : a.status === 'closed' ? 'ok' : ''}`}>{a.status === 'open' ? 'Off' : a.status === 'closed' ? 'Back at work' : 'Cancelled'}</span></div>
          <div className="small">{a.actual_return_date ? `Back ${fmtDate(a.actual_return_date)}` : a.expected_return_date ? `Expected back ${fmtDate(a.expected_return_date)}` : ''}{a.rtw_date ? ` · return-to-work ${fmtDate(a.rtw_date)} (${FIT[a.rtw_fit]?.toLowerCase()})` : ''}</div>
          {a.rtw_adjustments && <div className="tiny">Adjustments: {a.rtw_adjustments}</div>}
          {a.documents > 0 && <div className="tiny muted">{a.documents} document(s) sent to HR</div>}
          {a.status !== 'cancelled' && <button className="btn small" style={{ marginTop: 6 }} onClick={() => setUp(a)}>Send a fit note</button>}
        </div>
      ))}
      {up && <FitNote a={up} onClose={() => setUp(null)} onDone={() => { setUp(null); toast('Sent to HR.', 'ok'); reload(); }} />}
    </>
  );
}

function FitNote({ a, onClose, onDone }: { a: any; onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title="Send a fit note" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!file} onClick={async () => { try { await post(`/me/absences/${a.id}/documents`, { title: 'Fit note', fileName: file!.name, contentBase64: await readBase64(file!) }); onDone(); } catch (e) { setErr(e); } }}>Send</button></>}>
      <ErrorBox error={err} />
      <label className="field">Photo or PDF of the fit note<input type="file" accept=".pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
      <p className="tiny muted">Only HR can open it. Your manager sees that a document was received, not what it says.</p>
    </Modal>
  );
}
