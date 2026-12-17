import { useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useNavigate } from 'react-router-dom';
import { api, post } from '../api';
import { useApp } from '../app-context';
import { BRAND } from '../brand';
import { dayName, fmtDate, fmtDateTime, hm } from '../format';
import type { Shift } from '../types';
import { NotificationList } from '../pages/Notifications';
import { Empty, ErrorBox, Loading, Modal, useLoad } from '../components/ui';
import { TestBanner } from '../components/Layout';
import { ChangePassword, MeHome, MyAvailability, MyDetails, MyDocuments, MyHoliday, MyJob, MySickness } from './Me';
import { ClockCard, ClockPage, MyTraining, TrainingCard } from './Hr';
import { MyChecks, MyPolicies, MyReviews, PeopleTodo } from './People';

/** Staff App: a phone-sized app. Staff see their own published shifts only. */
export function StaffApp() {
  const { me, loading, refreshMe, can } = useApp();
  const nav = useNavigate();
  if (loading) return <Loading />;
  if (!me) return <Navigate to="/login" replace />;
  const logout = async () => { await post('/auth/logout'); await refreshMe(); nav('/login'); };
  if (!me.employee) return (
    <div className="staff"><TestBanner /><div className="staff-body"><div className="scard"><h2>No Staff App profile</h2><p>Your account is not linked to an employee record, so there is no personal rota to show.</p><Link to="/">Go to the Management Website</Link></div></div></div>
  );
  const isManager = Object.keys(me.permissions).some((p) => p.startsWith('rota.'));
  return (
    <div className="staff">
      <TestBanner />
      <header className="staff-top">
        <img src={BRAND.logo} alt="Ashmere" />
        <h1>Hi {me.employee.first_name}</h1>
        {isManager && can('rota.view') && <Link to="/" className="btn small" style={{ color: '#fff', borderColor: '#fff', background: 'transparent' }}>Manage</Link>}
        <button className="btn small" onClick={logout}>Sign out</button>
      </header>
      <main className="staff-body">
        <Routes>
          <Route path="/staff" element={<Home />} />
          <Route path="/staff/rota" element={<MyRota />} />
          <Route path="/staff/extra" element={<ExtraShifts />} />
          <Route path="/staff/swaps" element={<MySwaps />} />
          <Route path="/staff/inbox" element={<><h2 style={{ marginBottom: 8 }}>Inbox</h2><NotificationList compact /></>} />
          <Route path="/staff/me" element={<MeHome />} />
          <Route path="/staff/me/details" element={<MyDetails />} />
          <Route path="/staff/me/job" element={<MyJob />} />
          <Route path="/staff/me/availability" element={<MyAvailability />} />
          <Route path="/staff/me/holiday" element={<MyHoliday />} />
          <Route path="/staff/me/sickness" element={<MySickness />} />
          <Route path="/staff/me/documents" element={<MyDocuments />} />
          <Route path="/staff/me/training" element={<MyTraining />} />
          <Route path="/staff/me/reviews" element={<MyReviews />} />
          <Route path="/staff/me/policies" element={<MyPolicies />} />
          <Route path="/staff/me/checks" element={<MyChecks />} />
          <Route path="/staff/clock" element={<ClockPage />} />
          <Route path="/staff/me/password" element={<ChangePassword />} />
          <Route path="*" element={<Navigate to="/staff" replace />} />
        </Routes>
      </main>
      <nav className="staff-tabs" aria-label="Staff App">
        <NavLink to="/staff" end><span className="ico">⌂</span>Home</NavLink>
        <NavLink to="/staff/rota"><span className="ico">▦</span>My rota</NavLink>
        <NavLink to="/staff/extra"><span className="ico">＋</span>Extra shifts</NavLink>
        <NavLink to="/staff/swaps"><span className="ico">⇄</span>Swaps</NavLink>
        <NavLink to="/staff/inbox"><span className="ico">✉</span>Inbox{me.unread > 0 && <span className="badge">{me.unread}</span>}</NavLink>
        <NavLink to="/staff/me"><span className="ico">☺</span>Me</NavLink>
      </nav>
    </div>
  );
}

function ShiftLine({ s }: { s: Shift }) {
  return (
    <div className="sshift">
      <div className="sdate"><span>{dayName(s.date)}</span><b>{Number(s.date.slice(8))}</b><span>{fmtDate(s.date, { day: false }).split(' ')[1]}</span></div>
      <div>
        <strong>{s.shiftName} · {s.start}–{s.end}</strong>{s.isNight && <span className="pill" style={{ marginLeft: 6 }}>Night</span>}
        <div className="small">{s.locationName} · {s.roleGroupName}{s.coveringLabel ? ` (${s.coveringLabel})` : ''}</div>
        <div className="tiny muted">Paid {hm(s.paidMinutes)}{s.unpaidBreakMinutes ? ` · unpaid break ${s.unpaidBreakMinutes} min` : ''}{s.handoverMinutes ? ` · handover ${s.handoverMinutes} min` : ''}{s.changedAfterPublish ? ' · changed since published' : ''}</div>
      </div>
    </div>
  );
}

function Home() {
  const { me, meta } = useApp();
  const shifts = useLoad(() => api<Shift[]>('/me/shifts'), []);
  const offers = useLoad(() => api<any[]>('/me/offers'), []);
  const swaps = useLoad(() => api<any[]>('/me/swaps'), []);
  const upcoming = (shifts.data ?? []).filter((s) => s.endAt > (meta?.now ?? ''));
  const next = upcoming[0];
  const openOffers = (offers.data ?? []).filter((o) => o.myResponse !== 'volunteered' && o.myResponse !== 'declined');
  const toAnswer = (swaps.data ?? []).filter((s) => s.status === 'awaiting_colleague' && s.colleague.id === me?.employee?.id);
  return (
    <>
      <ClockCard />
      <div className="scard next">
        <div className="small" style={{ opacity: .85 }}>Your next shift</div>
        {shifts.data ? next ? <><h2>{fmtDate(next.date)} · {next.start}–{next.end}</h2><div>{next.shiftName} at {next.locationName} · {next.roleGroupName}</div></> : <h2>No shifts published yet</h2> : <Loading />}
      </div>
      {openOffers.length > 0 && <Link to="/staff/extra" className="scard" style={{ display: 'block', textDecoration: 'none' }}><strong>{openOffers.length} extra shift{openOffers.length > 1 ? 's' : ''} available</strong><div className="small">Tap to see them and volunteer.</div></Link>}
      <TrainingCard />
      <PeopleTodo />
      {toAnswer.length > 0 && <Link to="/staff/swaps" className="scard" style={{ display: 'block', textDecoration: 'none' }}><strong>{toAnswer.length} swap request{toAnswer.length > 1 ? 's' : ''} need your answer</strong></Link>}
      <h3 style={{ margin: '14px 0 8px' }}>Coming up</h3>
      {shifts.error ? <ErrorBox error={shifts.error} /> : !shifts.data ? <Loading /> : upcoming.length === 0 ? <Empty>No upcoming shifts.</Empty> : upcoming.slice(1, 6).map((s) => <div key={s.id} className="scard"><ShiftLine s={s} /></div>)}
      <p className="tiny muted" style={{ marginTop: 10 }}>You only see shifts that have been published. Draft rotas are not shown.</p>
    </>
  );
}

function MyRota() {
  const { meta, toast } = useApp();
  const { data, error, reload } = useLoad(() => api<Shift[]>('/me/shifts'), []);
  const [swap, setSwap] = useState<Shift | null>(null);
  const [help, setHelp] = useState<Shift | null>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const now = meta?.now ?? '';
  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}><h2>My rota</h2><Link to="/staff/swaps" className="btn small">My swap requests</Link></div>
      {data.length === 0 ? <Empty>No published shifts.</Empty> : data.map((s: any) => {
        const future = s.startAt > now;
        return (
          <div key={s.id} className="scard" style={{ opacity: s.endAt < now ? 0.6 : 1 }} data-testid="my-shift">
            <ShiftLine s={s} />
            {future && (
              <div className="row" style={{ marginTop: 8 }}>
                {s.swapPending ? <span className="pill info">Swap {s.swapPending === 'awaiting_colleague' ? 'waiting for colleague' : 'waiting for manager'}</span> : <button className="btn small" onClick={() => setSwap(s)}>Request a swap</button>}
                {s.helpRequested ? <span className="pill warn">Help requested</span> : <button className="btn small" onClick={() => setHelp(s)}>I can't work this</button>}
              </div>
            )}
          </div>
        );
      })}
      {swap && <SwapPicker mine={swap} onClose={() => setSwap(null)} onDone={() => { setSwap(null); reload(); toast('Swap request sent to your colleague.', 'ok'); }} />}
      {help && <HelpModal shift={help} onClose={() => setHelp(null)} onDone={() => { setHelp(null); reload(); toast('Your manager has been told.', 'ok'); }} />}
    </>
  );
}

function SwapPicker({ mine, onClose, onDone }: { mine: Shift; onClose: () => void; onDone: () => void }) {
  const { data, error } = useLoad(() => api<any[]>(`/me/shifts/${mine.id}/swap-options`), [mine.id]);
  const [pick, setPick] = useState<any>(null);
  const [note, setNote] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const send = async () => { setErr(null); try { await post('/me/swaps', { myShiftId: mine.id, colleagueShiftId: pick.shift.id, note }); onDone(); } catch (e) { setErr(e); } };
  const list = (data ?? []).filter((o) => showAll || o.valid);
  return (
    <Modal title="Swap a shift" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!pick} onClick={send}>Send request</button></>}>
      <p className="small">You give: <strong>{fmtDate(mine.date)} {mine.start}–{mine.end}</strong>. Pick the shift you would take instead. Your colleague must accept, then a manager approves.</p>
      <ErrorBox error={err || error} />
      {!data ? <Loading /> : <>
        <label className="row small" style={{ margin: '6px 0' }}><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show shifts that can't be swapped, and why</label>
        {list.length === 0 ? <Empty>No colleagues with the same role have a shift you could swap within two weeks.</Empty> : (
          <div style={{ maxHeight: 340, overflow: 'auto' }}>{list.map((o) => (
            <label key={o.shift.id} className="scard" style={{ display: 'block', cursor: o.valid ? 'pointer' : 'default', outline: pick?.shift.id === o.shift.id ? '2px solid var(--teal)' : undefined }}>
              <div className="row"><input type="radio" name="swap" disabled={!o.valid} checked={pick?.shift.id === o.shift.id} onChange={() => setPick(o)} />
                <div><strong>{o.shift.employeeName}</strong><div className="small">{fmtDate(o.shift.date)} · {o.shift.shiftName} {o.shift.start}–{o.shift.end} · {o.shift.locationName}</div></div></div>
              {!o.valid && <ul className="tiny" style={{ color: 'var(--bad)' }}>{o.reasons.map((r: string, i: number) => <li key={i}>{r}</li>)}</ul>}
              {o.valid && o.warnings.length > 0 && <div className="tiny" style={{ color: 'var(--warn-ink, #8a5a00)' }}>Manager will check: {o.warnings.join(' ')}</div>}
            </label>
          ))}</div>
        )}
        <label className="field">Note for your colleague (optional)<input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></label>
      </>}
    </Modal>
  );
}

function HelpModal({ shift, onClose, onDone }: { shift: Shift; onClose: () => void; onDone: () => void }) {
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const send = async () => { try { await post('/me/help', { shiftId: shift.id, message: msg }); onDone(); } catch (e) { setErr(e); } };
  return (
    <Modal title="Ask your manager for help" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={msg.trim().length < 3} onClick={send}>Send</button></>}>
      <p className="small">{fmtDate(shift.date)} {shift.start}–{shift.end}. Your manager decides what happens; your shift stays on the rota until they do. If you are ill, please also phone the home.</p>
      <ErrorBox error={err} />
      <label className="field">What's the problem?<input value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="e.g. Childcare has fallen through" /></label>
    </Modal>
  );
}

function ExtraShifts() {
  const { toast, refreshMe } = useApp();
  const { data, error, reload } = useLoad(() => api<any[]>('/me/offers'), []);
  const [err, setErr] = useState<unknown>(null);
  const respond = async (id: number, response: string) => {
    setErr(null);
    try { await post(`/me/offers/${id}/respond`, { response }); toast(response === 'volunteered' ? 'Thanks! Your manager will confirm if you get the shift.' : 'Response saved.', 'ok'); reload(); refreshMe(); } catch (e) { setErr(e); }
  };
  return (
    <>
      <h2 style={{ marginBottom: 8 }}>Extra shifts</h2>
      <p className="small muted">Shifts your managers have offered to you. Volunteering does not book you on; a manager must approve.</p>
      <ErrorBox error={err || error} />
      {!data ? <Loading /> : data.length === 0 ? <Empty>No extra shifts offered right now.</Empty> : data.map((o) => (
        <div key={o.id} className="scard" data-testid="offer">
          <ShiftLine s={o.shift} />
          <div className="small" style={{ marginTop: 6 }}>{o.payLabel === 'overtime' ? <span className="pill warn">Would be overtime</span> : <span className="pill info">Additional hours</span>} {o.message && <span>“{o.message}”</span>}</div>
          <div className="row" style={{ marginTop: 8 }}>
            {o.myResponse === 'volunteered' ? <><span className="pill ok">You volunteered</span><button className="btn small" onClick={() => respond(o.id, 'withdrawn')}>Withdraw</button></> :
              o.myResponse === 'declined' ? <><span className="pill">You declined</span><button className="btn small" onClick={() => respond(o.id, 'volunteered')}>Volunteer after all</button></> :
              <><button className="btn primary sbig" style={{ flex: 1 }} onClick={() => respond(o.id, 'volunteered')}>I can do this</button><button className="btn" onClick={() => respond(o.id, 'declined')}>Not this time</button></>}
          </div>
        </div>
      ))}
    </>
  );
}

const SWAP_STATUS: Record<string, [string, string]> = { awaiting_colleague: ['Waiting for colleague', 'info'], awaiting_manager: ['Waiting for manager', 'warn'], approved: ['Approved', 'ok'], rejected: ['Rejected', 'bad'], colleague_declined: ['Declined', ''], cancelled: ['Withdrawn', ''] };

function MySwaps() {
  const { me, toast, refreshMe } = useApp();
  const { data, error, reload } = useLoad(() => api<any[]>('/me/swaps'), []);
  const [err, setErr] = useState<unknown>(null);
  const act = async (path: string, body: unknown, msg: string) => { setErr(null); try { await post(path, body); toast(msg, 'ok'); reload(); refreshMe(); } catch (e) { setErr(e); } };
  return (
    <>
      <h2 style={{ marginBottom: 8 }}>Swaps</h2>
      <p className="small muted">To ask for a swap, open My rota and choose “Request a swap” on a shift.</p>
      <ErrorBox error={err || error} />
      {!data ? <Loading /> : data.length === 0 ? <Empty>No swap requests.</Empty> : data.map((s) => {
        const mineAsk = s.requester.id === me?.employee?.id;
        const myShift = mineAsk ? s.requesterShift : s.colleagueShift;
        const theirShift = mineAsk ? s.colleagueShift : s.requesterShift;
        return (
          <div key={s.id} className="scard" data-testid="swap">
            <div className="row" style={{ justifyContent: 'space-between' }}><strong>{mineAsk ? `You asked ${s.colleague.name}` : `${s.requester.name} asked you`}</strong><span className={`pill ${SWAP_STATUS[s.status][1]}`}>{SWAP_STATUS[s.status][0]}</span></div>
            <div className="small" style={{ marginTop: 4 }}>You give: {myShift ? `${fmtDate(myShift.date)} ${myShift.start}–${myShift.end}` : '–'}<br />You take: {theirShift ? `${fmtDate(theirShift.date)} ${theirShift.start}–${theirShift.end} (${theirShift.locationName})` : '–'}</div>
            {s.note && <div className="small">“{s.note}”</div>}
            {s.decisionReason && <div className="small">Manager: “{s.decisionReason}”</div>}
            <div className="tiny muted">{fmtDateTime(s.createdAt)}</div>
            {!mineAsk && s.status === 'awaiting_colleague' && <div className="row" style={{ marginTop: 8 }}><button className="btn primary" onClick={() => act(`/me/swaps/${s.id}/respond`, { accept: true }, 'Accepted. A manager will now review it.')}>Accept</button><button className="btn" onClick={() => act(`/me/swaps/${s.id}/respond`, { accept: false }, 'Declined.')}>Decline</button></div>}
            {mineAsk && ['awaiting_colleague', 'awaiting_manager'].includes(s.status) && <button className="btn small" style={{ marginTop: 8 }} onClick={() => act(`/me/swaps/${s.id}/cancel`, {}, 'Swap request withdrawn.')}>Withdraw request</button>}
          </div>
        );
      })}
    </>
  );
}
