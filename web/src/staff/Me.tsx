import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, post, put } from '../api';
import { useApp } from '../app-context';
import { fmtDate, fmtDateTime, hm } from '../format';
import { Empty, ErrorBox, Loading, Modal, useLoad } from '../components/ui';
import { AV_LABEL, AvailabilityForm, ContactForm, EmergencyForm, LeaveBalance } from '../pages/EmployeeProfile';
import { MyAbsences } from './Hr';

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const LEAVE_STATUS: Record<string, [string, string]> = { requested: ['Waiting for your manager', 'warn'], approved: ['Approved', 'ok'], declined: ['Declined', 'bad'], cancelled: ['Cancelled', ''], cancellation_requested: ['Cancellation asked', 'info'] };
const SICK_STATUS: Record<string, [string, string]> = { reported: ['Manager told, waiting for them to confirm', 'warn'], recorded: ['Recorded, your manager has been told', 'ok'], closed: ['Closed by your manager', ''], withdrawn: ['You withdrew it', ''] };

function Back() { return <Link to="/staff/me" className="small">← Me</Link>; }

export function MeHome() {
  const { me } = useApp();
  const { data } = useLoad(() => api<any>('/me/profile'), []);
  const items: [string, string, string, string][] = [
    ['/staff/me/details', '☺', 'My details', 'Contact details, address and emergency contacts'],
    ['/staff/me/job', '▤', 'My job', 'Role, homes, contracted hours and working pattern'],
    ['/staff/me/availability', '◷', 'Availability', 'Days and times you can work'],
    ['/staff/clock', '◷', 'Clock in & out', 'Clock times, history and corrections'],
    ['/staff/me/holiday', '☀', 'Holiday', 'Balance, requests and history'],
    ['/staff/me/sickness', '✚', 'Sickness and absence', 'Report sickness, send a fit note, see your history'],
    ['/staff/me/training', '✓', 'My training', 'What your role needs and certificates'],
    ['/staff/me/reviews', '◎', 'Probation and reviews', 'Meeting notes, actions and probation'],
    ['/staff/me/policies', '§', 'Policies', 'Read and sign policies'],
    ['/staff/me/checks', '✔', 'My checks', 'DBS, right to work and other checks'],
    ['/staff/me/documents', '⎘', 'Documents', 'Your contract, letters and certificates'],
    ['/staff/me/password', '⚿', 'Change password', 'Sign out on other devices too'],
  ];
  return (
    <>
      <div className="scard next">
        <div className="small" style={{ opacity: .85 }}>{data?.employee.employeeNo ?? ''}</div>
        <h2>{me?.employee?.first_name} {me?.employee?.last_name}</h2>
        <div>{me?.employee?.job_title} · {me?.employee?.base_home}</div>
      </div>
      <div className="scard me-menu" style={{ padding: 0 }}>
        {items.map(([to, ico, title, sub]) => (
          <Link key={to} to={to}><span className="ico">{ico}</span><span className="grow"><strong>{title}</strong><div className="tiny muted">{sub}</div></span><span className="chev">›</span></Link>
        ))}
      </div>
      <h3 style={{ margin: '14px 0 8px' }}>Coming later</h3>
      <div className="scard me-menu" style={{ padding: 0 }}>
        <div className="soon"><span className="ico">£</span><span className="grow"><strong>Payslips</strong><div className="tiny">Not built yet: waits for the payroll decision</div></span><span className="pill">Not started</span></div>
      </div>
    </>
  );
}

export function MyDetails() {
  const { toast } = useApp();
  const { data, error, reload } = useLoad(() => api<any>('/me/profile'), []);
  const [edit, setEdit] = useState<string | null>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const e = data.employee;
  return (
    <>
      <Back /><h2 style={{ margin: '6px 0 8px' }}>My details</h2>
      <div className="scard">
        <div className="row" style={{ justifyContent: 'space-between' }}><h3>Contact details</h3>{edit !== 'contact' && <button className="btn small" onClick={() => setEdit('contact')}>Edit</button>}</div>
        {edit === 'contact' ? <ContactForm rules={data.fictionalRules} initial={e} onCancel={() => setEdit(null)} onSave={async (v) => { await put('/me/contact', v); toast('Your details are saved.', 'ok'); setEdit(null); reload(); }} /> : (
          <table className="kv"><tbody>
            <tr><th>Name</th><td>{e.firstName} {e.lastName}{e.preferredName ? ` (${e.preferredName})` : ''}</td></tr>
            <tr><th>Work email</th><td>{e.workEmail}</td></tr>
            <tr><th>Mobile</th><td>{e.phone ?? '–'}</td></tr>
            <tr><th>Personal email</th><td>{e.personalEmail ?? '–'}</td></tr>
            <tr><th>Home address</th><td>{[e.addressLine1, e.addressLine2, e.town, e.postcode].filter(Boolean).join(', ') || '–'}</td></tr>
          </tbody></table>
        )}
        <p className="tiny muted" style={{ marginTop: 6 }}>To change your name or work email, please ask HR.</p>
      </div>
      <div className="scard">
        <div className="row" style={{ justifyContent: 'space-between' }}><h3>Emergency contacts</h3>{edit !== 'em' && <button className="btn small" onClick={() => setEdit('em')}>Edit</button>}</div>
        {edit === 'em' ? <EmergencyForm initial={data.emergencyContacts} onCancel={() => setEdit(null)} onSave={async (v) => { await put('/me/emergency-contacts', { contacts: v }); toast('Emergency contacts saved.', 'ok'); setEdit(null); reload(); }} />
          : data.emergencyContacts.length === 0 ? <Empty>No emergency contact yet. Please add one.</Empty>
          : data.emergencyContacts.map((c: any, i: number) => <div key={i} style={{ padding: '6px 0' }}><strong>{c.name}</strong> <span className="small muted">{c.relationship}</span><div className="small">{c.phone}{c.altPhone ? ` · ${c.altPhone}` : ''}</div></div>)}
      </div>
    </>
  );
}

export function MyJob() {
  const { data, error } = useLoad(() => api<any>('/me/profile'), []);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const e = data.employee;
  return (
    <>
      <Back /><h2 style={{ margin: '6px 0 8px' }}>My job</h2>
      <div className="scard"><table className="kv"><tbody>
        <tr><th>Employee number</th><td>{e.employeeNo}</td></tr>
        <tr><th>Job</th><td>{e.jobTitle} ({e.department})</td></tr>
        <tr><th>Base home</th><td>{e.baseHome}</td></tr>
        <tr><th>Homes you can work at</th><td>{data.homes.map((h: any) => h.name).join(', ')}</td></tr>
        {data.authorisedRoles.length > 0 && <tr><th>You can also cover</th><td>{data.authorisedRoles.map((r: any) => r.label).join(', ')}</td></tr>}
        <tr><th>Contract</th><td>{e.contractType === 'bank' ? 'Bank (no contracted hours)' : `${hm(e.contractedMinutesWeek)} a week`}</td></tr>
        <tr><th>Started</th><td>{fmtDate(e.startDate, { year: true })}</td></tr>
        {e.endDate && <tr><th>Last working day</th><td>{fmtDate(e.endDate, { year: true })}</td></tr>}
      </tbody></table></div>
      {data.pattern.length > 0 && <div className="scard"><h3>Usual working pattern</h3>{data.pattern.map((p: any) => <div key={p.weekday} className="small">{DAY_NAMES[p.weekday - 1]}: {p.start_time}–{p.end_time}</div>)}</div>}
      {data.restrictions.length > 0 && <div className="scard"><h3>Working arrangements on the rota</h3>{data.restrictions.map((r: any, i: number) => <div key={i} className="small">{r.operational_text}{r.valid_to ? ` (until ${fmtDate(r.valid_to)})` : ''}</div>)}<p className="tiny muted">If anything here looks wrong, please speak to your manager or HR.</p></div>}
    </>
  );
}

export function MyAvailability() {
  const { toast } = useApp();
  const { data, error, reload } = useLoad(() => api<any>('/me/profile'), []);
  const [edit, setEdit] = useState(false);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  return (
    <>
      <Back /><h2 style={{ margin: '6px 0 8px' }}>Availability</h2>
      <p className="small muted">Tell your managers which days and times you can work. They will see a warning if they offer you a shift outside these times.</p>
      <div className="scard">
        {edit ? <AvailabilityForm initial={data.availability} onCancel={() => setEdit(false)} onSave={async (days) => { await put('/me/availability', { days }); toast('Availability saved. Your manager has been told.', 'ok'); setEdit(false); reload(); }} /> : <>
          {DAY_NAMES.map((d, i) => {
            const a = data.availability.find((x: any) => x.weekday === i + 1);
            return <div key={d} className="row" style={{ justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--line)' }}><strong>{d}</strong><span>{a ? <span className={`pill ${a.state === 'unavailable' ? 'bad' : 'warn'}`}>{AV_LABEL[a.state]}{a.state === 'limited' ? ` ${a.earliest}–${a.latest}` : ''}</span> : <span className="pill ok">Available</span>}</span></div>;
          })}
          <button className="btn primary sbig" style={{ marginTop: 10 }} onClick={() => setEdit(true)}>Change availability</button>
        </>}
      </div>
    </>
  );
}

export function MyHoliday() {
  const { toast, meta } = useApp();
  const { data, error, reload } = useLoad(() => api<any>('/me/leave'), []);
  const [asking, setAsking] = useState(false);
  const [askCancel, setAskCancel] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const cancel = async (id: number) => { setErr(null); try { await post(`/me/leave/${id}/cancel`); toast('Request cancelled.', 'ok'); reload(); } catch (e) { setErr(e); } };
  const today = meta?.today ?? '';
  const current = data.requests.filter((r: any) => r.end_date >= today && r.status !== 'cancelled' && r.status !== 'declined');
  const history = data.requests.filter((r: any) => !current.includes(r));
  return (
    <>
      <Back /><h2 style={{ margin: '6px 0 8px' }}>Holiday</h2>
      <div className="scard">
        <div className="small muted" style={{ marginBottom: 8 }}>Leave year {fmtDate(data.year.start, { year: true })} to {fmtDate(data.year.end, { year: true })}</div>
        <LeaveBalance leave={data} />
        {data.entitlementMinutes == null && <p className="tiny muted" style={{ marginTop: 8 }}>Your entitlement has not been entered yet. HR will add it.</p>}
      </div>
      <button className="btn primary sbig" onClick={() => setAsking(true)} style={{ marginBottom: 10 }}>Request holiday</button>
      <ErrorBox error={err} />
      <h3 style={{ margin: '14px 0 8px' }}>Booked and waiting</h3>
      {current.length === 0 ? <Empty>No holiday booked or waiting.</Empty> : current.map((r: any) => (
        <div key={r.id} className="scard" data-testid="leave-request">
          <div className="row" style={{ justifyContent: 'space-between' }}><strong>{fmtDate(r.start_date)}{r.end_date !== r.start_date ? ` – ${fmtDate(r.end_date)}` : ''}</strong><span className={`pill ${LEAVE_STATUS[r.status][1]}`}>{LEAVE_STATUS[r.status][0]}</span></div>
          <div className="small">{hm(r.minutes)}{r.note ? ` · “${r.note}”` : ''}</div>
          {r.decision_note && <div className="small">Manager: “{r.decision_note}”</div>}
          {r.cancel_decision_note && <div className="small">Cancellation: “{r.cancel_decision_note}”</div>}
          {r.status === 'requested' && <button className="btn small" style={{ marginTop: 6 }} onClick={() => cancel(r.id)}>Cancel request</button>}
          {r.status === 'approved' && r.start_date > today && <button className="btn small" style={{ marginTop: 6 }} onClick={() => setAskCancel(r)}>Ask to cancel this holiday</button>}
          {r.status === 'cancellation_requested' && <div className="tiny muted">You asked to cancel this. It stays booked until your manager agrees.</div>}
        </div>
      ))}
      {history.length > 0 && <>
        <h3 style={{ margin: '14px 0 8px' }}>History</h3>
        {history.map((r: any) => (
          <div key={r.id} className="scard" data-testid="leave-history" style={{ opacity: .85 }}>
            <div className="row" style={{ justifyContent: 'space-between' }}><span>{fmtDate(r.start_date)}{r.end_date !== r.start_date ? ` – ${fmtDate(r.end_date)}` : ''} · {hm(r.minutes)}</span><span className={`pill ${LEAVE_STATUS[r.status][1]}`}>{r.status === 'approved' ? 'Taken' : LEAVE_STATUS[r.status][0]}</span></div>
            {r.decision_note && <div className="tiny muted">Manager: “{r.decision_note}”</div>}
          </div>
        ))}
      </>}
      {askCancel && <AskCancel r={askCancel} onClose={() => setAskCancel(null)} onDone={() => { setAskCancel(null); toast('Sent to your manager. The holiday stays booked until they agree.', 'ok'); reload(); }} />}
      {asking && <AskHoliday onClose={() => setAsking(false)} onDone={() => { setAsking(false); toast('Request sent to your manager.', 'ok'); reload(); }} />}
    </>
  );
}

function AskCancel({ r, onClose, onDone }: { r: any; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title="Ask to cancel holiday" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Back</button><button className="btn primary" disabled={reason.trim().length < 3} onClick={async () => { try { await post(`/me/leave/${r.id}/cancellation`, { reason }); onDone(); } catch (e) { setErr(e); } }}>Send to my manager</button></>}>
      <ErrorBox error={err} />
      <p>{fmtDate(r.start_date)}{r.end_date !== r.start_date ? ` to ${fmtDate(r.end_date)}` : ''}, {hm(r.minutes)}.</p>
      <label className="field">Why do you want to cancel it?<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <p className="tiny muted">Your manager decides. Shifts are not put back on your rota automatically.</p>
    </Modal>
  );
}

function AskHoliday({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { meta } = useApp();
  const [f, setF] = useState({ startDate: meta?.today ?? '', endDate: meta?.today ?? '', hours: '', note: '' });
  const [err, setErr] = useState<unknown>(null);
  const save = async () => { try { await post('/me/leave', { startDate: f.startDate, endDate: f.endDate, minutes: Math.round(Number(f.hours) * 60), note: f.note || undefined }); onDone(); } catch (e) { setErr(e); } };
  return (
    <Modal title="Request holiday" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!(Number(f.hours) > 0)} onClick={save}>Send request</button></>}>
      <ErrorBox error={err} />
      <div className="form-grid">
        <label className="field">First day<input type="date" value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value, endDate: f.endDate < e.target.value ? e.target.value : f.endDate })} /></label>
        <label className="field">Last day<input type="date" value={f.endDate} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></label>
        <label className="field">Hours of holiday<input type="number" min={0.5} step={0.5} value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value })} /></label>
        <label className="field">Note (optional)<input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
      </div>
      <p className="tiny muted">Your manager decides. If it is approved, any shifts you have on those days are taken off your rota.</p>
    </Modal>
  );
}

export function MySickness() {
  const { toast, meta } = useApp();
  const { data, error, reload } = useLoad(() => api<any[]>('/me/sickness'), []);
  const [f, setF] = useState({ firstDay: meta?.today ?? '', expectedReturn: '', message: '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const open = (data ?? []).find((r) => r.can_withdraw);
  const send = async () => {
    setBusy(true); setErr(null);
    try { const r = await post<any>('/me/sickness', { firstDay: f.firstDay, expectedReturn: f.expectedReturn || null, message: f.message || undefined }); toast(`Your manager has been told.${r.shiftsAffected ? ` ${r.shiftsAffected} shift(s) affected.` : ''}`, 'ok'); reload(); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const withdraw = async (id: number) => { try { await post(`/me/sickness/${id}/withdraw`); toast('Report withdrawn.', 'ok'); reload(); } catch (e) { setErr(e); } };
  return (
    <>
      <Back /><h2 style={{ margin: '6px 0 8px' }}>Sickness and absence</h2>
      <div className="alert warn small">If you are due on shift soon, please also phone the home so they know straight away.</div>
      <ErrorBox error={err || error} />
      {open ? (
        <div className="scard"><strong>You reported sickness from {fmtDate(open.first_day)}.</strong><div className="small">It has been recorded and your manager has been told. Shifts on those days have been taken off your rota so cover can be found.{open.expected_return_date ? ` Expected back ${fmtDate(open.expected_return_date)}.` : ''}</div>
          <button className="btn small" style={{ marginTop: 8 }} onClick={() => withdraw(open.id)}>I'm better: withdraw this report</button></div>
      ) : (
        <div className="scard">
          <div className="form-grid">
            <label className="field">First day off<input type="date" value={f.firstDay} onChange={(e) => setF({ ...f, firstDay: e.target.value })} /></label>
            <label className="field">Expect to be back (optional)<input type="date" value={f.expectedReturn} onChange={(e) => setF({ ...f, expectedReturn: e.target.value })} /></label>
            <label className="field">Message for your manager (optional)<span className="hint">Keep health details brief. Your manager will see this. You can send a fit note to HR below.</span><input value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} maxLength={300} /></label>
          </div>
          <button className="btn urgent sbig" style={{ marginTop: 10 }} disabled={busy} onClick={send}>Tell my manager</button>
        </div>
      )}
      <h3 style={{ margin: '14px 0 8px' }}>Recent reports</h3>
      {!data ? <Loading /> : data.length === 0 ? <Empty>None.</Empty> : data.map((r) => (
        <div key={r.id} className="scard"><div className="row" style={{ justifyContent: 'space-between' }}><strong>From {fmtDate(r.first_day)}</strong><span className={`pill ${SICK_STATUS[r.status][1]}`}>{SICK_STATUS[r.status][0]}</span></div>
          <div className="tiny muted">Sent {fmtDateTime(r.created_at)}{r.handled_note ? ` · ${r.handled_note}` : ''}</div></div>
      ))}
      <MyAbsences refresh={(data ?? []).length * 10 + (data ?? []).filter((r: any) => r.can_withdraw).length} />
    </>
  );
}

export function MyDocuments() {
  const { data, error } = useLoad(() => api<any[]>('/me/documents'), []);
  return (
    <>
      <Back /><h2 style={{ margin: '6px 0 8px' }}>Documents</h2>
      <ErrorBox error={error} />
      {!data ? <Loading /> : data.length === 0 ? <Empty>No documents shared with you yet.</Empty> : data.map((d) => (
        <a key={d.id} href={`/api/me/documents/${d.id}/file`} className="scard" style={{ display: 'block', textDecoration: 'none', color: 'inherit' }} data-testid="my-document">
          <strong>{d.title}</strong><div className="small">{d.category_name}{d.expires_on ? ` · expires ${fmtDate(d.expires_on, { year: true })}` : ''}</div><div className="tiny muted">Added {fmtDateTime(d.uploaded_at)} · tap to download</div>
        </a>
      ))}
    </>
  );
}

export function ChangePassword() {
  const { toast } = useApp();
  const [f, setF] = useState({ current: '', next: '', again: '' });
  const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    setErr(null);
    if (f.next !== f.again) { setErr({ message: 'The new passwords do not match.' }); return; }
    try { await post('/auth/password', { current: f.current, next: f.next }); toast('Password changed. You have been signed out on other devices.', 'ok'); setF({ current: '', next: '', again: '' }); } catch (e) { setErr(e); }
  };
  return (
    <>
      <Back /><h2 style={{ margin: '6px 0 8px' }}>Change password</h2>
      <div className="scard">
        <ErrorBox error={err} />
        <label className="field">Current password<input type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></label>
        <label className="field">New password<span className="hint">At least 10 characters. Not your email address.</span><input type="password" autoComplete="new-password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></label>
        <label className="field">New password again<input type="password" autoComplete="new-password" value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} /></label>
        <button className="btn primary sbig" style={{ marginTop: 8 }} disabled={!f.current || !f.next} onClick={save}>Change password</button>
      </div>
    </>
  );
}
