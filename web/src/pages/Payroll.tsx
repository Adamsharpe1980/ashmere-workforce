import { Fragment, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, post, put } from '../api';
import { useApp } from '../app-context';
import { fmtDate, fmtDateTime, hm } from '../format';
import { ErrorBox, ExamplePill, Loading, Modal, useLoad } from '../components/ui';

/**
 * Payroll: rota approval and export preparation. Hours come from the published rota. Exceptions are raised for the
 * manager to deal with, nothing changes rota hours silently, and the export is provisional until the Sage 50
 * import layout is confirmed.
 */

const OUTCOME_LABEL: Record<string, string> = {
  rota_hours_stand: 'Rota hours stand', not_paid: 'Not paid this period', acknowledged: 'Checked', adjustment_added: 'Adjustment added',
};
const FIX_AT: Record<string, [string, string]> = {
  rota: ['/rota', 'Open the rota'], attendance: ['/attendance', 'Open Attendance'], hours: ['/hours', 'Open Hours'], callouts: ['/maintenance', 'Open Call-outs'], holidays: ['/holiday', 'Open Holidays'],
};
const hours = (m: number | undefined) => (m ? hm(m) : '–');

export function PayrollPage() {
  const { can, homes, home, setHome, meta } = useApp();
  const periods = useLoad(() => api<any>('/payroll/periods'), []);
  const [cutOff, setCutOff] = useState<string | null>(null);
  useEffect(() => { if (periods.data && !cutOff) setCutOff(periods.data.processing.cutOff); }, [periods.data, cutOff]);
  const consolidator = can('payroll.consolidate') || can('payroll.export');
  // HR and Finance start on the all-homes view; Home Managers on their own home
  const [tab, setTab] = useState<'home' | 'all'>(() => (consolidator && !can('payroll.approve_home') ? 'all' : 'home'));
  const ho = (meta?.locations ?? []).find((l: any) => l.kind === 'head_office');
  const [loc, setLoc] = useState<number | null>(null);
  const location = loc ?? home;
  const p = periods.data?.periods.find((x: any) => x.cutOff === cutOff);
  return (
    <>
      <div className="page-head">
        <div><h1>Payroll</h1><p>Hours are prepared from the approved, published rota. Attendance and other records raise exceptions for review; they never change rota hours on their own. Nothing here calculates pay.</p></div>
      </div>
      <ErrorBox error={periods.error} />
      {!periods.data || !p ? <Loading /> : (
        <>
          <div className="card payroll-period" style={{ borderLeft: '6px solid var(--leaf)' }}>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
              <div>
                <div className="small muted">Payroll period being processed</div>
                <h2 style={{ margin: '2px 0' }}>{p.label}: {fmtDate(p.start, { year: true })} to {fmtDate(p.cutOff, { year: true })}</h2>
                <div className="small">Cut-off <strong>{fmtDate(p.cutOff)}</strong> · Pay date <strong>{fmtDate(p.payDate, { year: true })}</strong>
                  {p.locked ? <span className="pill bad" style={{ marginLeft: 8 }}>Locked {fmtDateTime(p.lockedAt)}</span> : p.ready ? <span className="pill ok" style={{ marginLeft: 8 }}>Ready for export</span> : <span className="pill warn" style={{ marginLeft: 8 }}>Open</span>}
                  {p.cutOff === periods.data.processing.cutOff && <span className="pill teal" style={{ marginLeft: 6 }}>Being processed now</span>}</div>
              </div>
              <label className="field" style={{ minWidth: 220 }}>Change period
                <select value={cutOff ?? ''} onChange={(e) => setCutOff(e.target.value)} aria-label="Payroll period">
                  {periods.data.periods.map((x: any) => <option key={x.cutOff} value={x.cutOff}>{x.label} ({fmtDate(x.start)} – {fmtDate(x.cutOff)}){x.locked ? ', locked' : ''}</option>)}
                </select>
              </label>
            </div>
          </div>
          {consolidator && (
            <div className="tabs" role="tablist">
              <button role="tab" aria-selected={tab === 'home'} className={tab === 'home' ? 'on' : ''} onClick={() => setTab('home')}>Home approval</button>
              <button role="tab" aria-selected={tab === 'all'} className={tab === 'all' ? 'on' : ''} onClick={() => setTab('all')}>All homes and export</button>
            </div>
          )}
          {tab === 'home' && (
            <>
              <div className="rota-toolbar">
                <div className="home-switch" role="tablist" aria-label="Home">
                  {homes.map((h) => <button key={h.id} role="tab" aria-selected={location === h.id} className={location === h.id ? 'on' : ''} onClick={() => { setLoc(h.id); setHome(h.id); }}>{h.name}</button>)}
                  {consolidator && ho && <button role="tab" aria-selected={location === ho.id} className={location === ho.id ? 'on' : ''} onClick={() => setLoc(ho.id)}>{ho.name}</button>}
                </div>
              </div>
              {location && cutOff && <HomeReview key={`${cutOff}-${location}`} cutOff={cutOff} locationId={location} onChanged={periods.reload} />}
            </>
          )}
          {tab === 'all' && consolidator && cutOff && <Consolidated key={cutOff} cutOff={cutOff} onChanged={periods.reload} openHome={(id) => { setLoc(id); if (homes.some((h) => h.id === id)) setHome(id); setTab('home'); }} />}
        </>
      )}
    </>
  );
}

// ------------------------------------------------------------------------------------------ one home

function HomeReview({ cutOff, locationId, onChanged }: { cutOff: string; locationId: number; onChanged: () => void }) {
  const { toast } = useApp();
  const { data, error, reload } = useLoad(() => api<any>(`/payroll/${cutOff}/homes/${locationId}`), [cutOff, locationId]);
  const [err, setErr] = useState<unknown>(null);
  const [open, setOpen] = useState<Record<number, boolean>>({});
  const [settle, setSettle] = useState<{ keys: string[]; outcomes: string[]; title: string } | null>(null);
  const [adjust, setAdjust] = useState<{ employeeId?: number; sourceKey?: string; category?: string; minutes?: number; title?: string } | null>(null);
  const [comments, setComments] = useState('');
  const [withdraw, setWithdraw] = useState(false);
  const [showSettled, setShowSettled] = useState(false);
  const [filter, setFilter] = useState('');
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const openEx = data.exceptions.filter((e: any) => e.blocking && !e.resolution);
  const info = data.exceptions.filter((e: any) => !e.blocking && !e.resolution);
  const settled = data.exceptions.filter((e: any) => e.resolution);
  const byType = new Map<string, any[]>();
  for (const e of openEx) byType.set(e.type, [...(byType.get(e.type) ?? []), e]);
  const approve = async () => {
    setErr(null);
    try { await post(`/payroll/${cutOff}/homes/${locationId}/approve`, { comments }); toast('Payroll hours approved.', 'ok'); setComments(''); reload(); onChanged(); } catch (e) { setErr(e); }
  };
  const emps = data.employees.filter((e: any) => !filter || e.name.toLowerCase().includes(filter.toLowerCase()));
  const appr = data.approval;
  const totalShifts = data.employees.reduce((a: number, e: any) => a + e.shifts.length, 0);
  return (
    <>
      <ErrorBox error={err} />
      {appr.state === 'approved' && <div className="alert ok"><div><strong>Approved by {appr.by}</strong> on {fmtDateTime(appr.at)}. Rota version {appr.rotaVersion.fingerprint} (published versions {appr.rotaVersion.publications.map((x: number) => `#${x}`).join(', ') || 'none'}, {appr.rotaVersion.shiftCount} shifts).{appr.comments && <> Comments: “{appr.comments}”</>}</div></div>}
      {appr.state === 'out_of_date' && <div className="alert bad"><div><strong>The approval by {appr.by} is out of date.</strong><ul>{appr.reasons.map((r: string) => <li key={r}>{r}</li>)}</ul>Withdraw it, check the changes, and approve again.</div></div>}
      {data.period.locked && <div className="alert info"><div>This period has been exported and locked. Any change now is a payroll correction made by HR or Finance.</div></div>}
      {data.period.beforeCutOff && !data.period.locked && <div className="alert warn"><div>The cut-off has not been reached yet. Shifts after today are scheduled, not yet worked, and may still change.</div></div>}

      <div className="kpis">
        <div className="kpi"><div className="v">{data.employees.filter((e: any) => e.total).length}</div><div className="l">People with hours</div></div>
        <div className="kpi"><div className="v">{totalShifts}</div><div className="l">Published shifts</div></div>
        <div className="kpi"><div className="v">{hours(data.totals.ROTA)}</div><div className="l">Rota hours</div></div>
        {data.categories.filter((c: any) => c.code !== 'ROTA' && data.totals[c.code]).map((c: any) => <div key={c.code} className="kpi"><div className="v">{hm(data.totals[c.code])}</div><div className="l">{c.name}</div></div>)}
        <div className="kpi good"><div className="v">{hours(data.totalMinutes)}</div><div className="l">Total for payroll</div></div>
        <div className={`kpi ${openEx.length ? 'bad' : 'good'}`}><div className="v">{openEx.length}</div><div className="l">Exceptions to deal with</div></div>
      </div>

      <div className="card">
        <h2>Exceptions {openEx.length > 0 && <span className="pill bad">{openEx.length} to deal with</span>}</h2>
        <p className="small muted">These must be dealt with before the hours can be approved. Each decision is recorded with your note. Rota hours are never reduced or increased automatically: a change in hours is an adjustment with a reason.</p>
        {openEx.length === 0 && <p className="small"><span className="pill ok">All dealt with</span></p>}
        {[...byType.entries()].map(([type, list]) => (
          <div key={type} className="payroll-extype" style={{ marginBottom: 12 }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h3 style={{ margin: '8px 0 4px' }}>{list[0].typeLabel} <span className="pill">{list.length}</span></h3>
              {data.can.resolve && list.length > 1 && list[0].outcomes.some((o: string) => o !== 'adjustment_added') && (
                <button className="btn small" onClick={() => setSettle({ keys: list.map((e: any) => e.key), outcomes: list[0].outcomes.filter((o: string) => o !== 'adjustment_added'), title: `${list.length} × ${list[0].typeLabel}` })}>Deal with all {list.length}</button>
              )}
            </div>
            <p className="tiny muted" style={{ marginTop: 0 }}>{list[0].detail}</p>
            <div className="table-wrap"><table className="t"><tbody>
              {list.slice(0, 50).map((e: any) => (
                <tr key={e.key}><td style={{ width: 110 }}>{e.date ? fmtDate(e.date) : ''}</td><td><strong>{e.employeeName}</strong></td><td className="small">{e.title}</td>
                  <td className="num" style={{ whiteSpace: 'nowrap' }}>
                    {e.outcomes.length === 0 && e.fixAt && <Link className="btn small" to={FIX_AT[e.fixAt][0]}>{FIX_AT[e.fixAt][1]}</Link>}
                    {data.can.resolve && e.outcomes.filter((o: string) => o !== 'adjustment_added').length > 0 && <button className="btn small" onClick={() => setSettle({ keys: [e.key], outcomes: e.outcomes.filter((o: string) => o !== 'adjustment_added'), title: `${e.typeLabel}: ${e.employeeName ?? ''}` })}>Record decision</button>}
                    {data.can.adjust && e.outcomes.includes('adjustment_added') && <button className="btn small" onClick={() => setAdjust({ employeeId: e.employeeId, sourceKey: e.key, category: e.type === 'extra' ? 'ADDITIONAL' : 'ROTA', title: `${e.typeLabel}: ${e.employeeName}, ${e.date ? fmtDate(e.date) : ''}` })}>Add adjustment</button>}
                    {e.fixAt && e.outcomes.length > 0 && <Link className="tiny" style={{ marginLeft: 6 }} to={FIX_AT[e.fixAt][0]}>{FIX_AT[e.fixAt][1]}</Link>}
                  </td></tr>
              ))}
              {list.length > 50 && <tr><td colSpan={4} className="small muted">and {list.length - 50} more. Use “Deal with all” or the source screen.</td></tr>}
            </tbody></table></div>
          </div>
        ))}
        {info.length > 0 && <details><summary className="small">For information: {info.length} shift{info.length > 1 ? 's' : ''} changed after the rota was published</summary>
          <ul className="small">{info.slice(0, 40).map((e: any) => <li key={e.key}>{e.date && fmtDate(e.date)} · {e.employeeName}: {e.title}</li>)}</ul></details>}
        {settled.length > 0 && <p className="small"><button className="btn small ghost" onClick={() => setShowSettled(!showSettled)}>{showSettled ? 'Hide' : 'Show'} {settled.length} dealt with</button></p>}
        {showSettled && <div className="table-wrap"><table className="t"><thead><tr><th>Date</th><th>Employee</th><th>Exception</th><th>Decision</th><th>Note</th><th>By</th></tr></thead><tbody>
          {settled.map((e: any) => <tr key={e.key}><td>{e.date ? fmtDate(e.date) : ''}</td><td>{e.employeeName}</td><td className="small">{e.typeLabel}: {e.title}</td><td><span className="pill ok">{OUTCOME_LABEL[e.resolution.outcome]}</span></td><td className="small">{e.resolution.note}</td><td className="small">{e.resolution.by}<div className="tiny muted">{fmtDateTime(e.resolution.at)}</div></td></tr>)}
        </tbody></table></div>}
      </div>

      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <h2>Hours by person</h2>
          <input placeholder="Find a person" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Find a person" style={{ maxWidth: 220 }} />
        </div>
        <p className="small muted">Rota hours are paid time on published shifts: shift length less unpaid breaks. Handover is shown but not added until its payroll treatment is confirmed. Contracted hours are pro rata for the {data.days} days in the period. Click a name to compare each shift with the published rota and clocking.</p>
        <div className="table-wrap"><table className="t"><thead><tr><th>Employee</th><th>Job role</th><th className="num">Contracted</th><th className="num">Shifts</th><th className="num">Unpaid breaks</th><th className="num">Rota hours</th>
          {data.categories.filter((c: any) => c.code !== 'ROTA').map((c: any) => <th key={c.code} className="num">{c.name}</th>)}<th className="num">Total</th><th>Absence</th><th>Flags</th></tr></thead><tbody>
          {emps.map((e: any) => (
            <Fragment key={e.id}>
              <tr className={open[e.id] ? 'sel' : ''}>
                <td><button className="linkish" onClick={() => setOpen({ ...open, [e.id]: !open[e.id] })} aria-expanded={!!open[e.id]}><strong>{e.name}</strong></button><div className="tiny muted">{e.employeeNo}{!e.basedHere && ` · based at ${e.baseHome}`}</div></td>
                <td className="small">{e.jobTitle}</td><td className="num">{e.contracted == null ? 'Bank' : hm(e.contracted)}</td><td className="num">{e.shifts.length}</td><td className="num">{hours(e.unpaidBreaks)}</td>
                <td className="num"><strong>{hours(e.categories.ROTA)}</strong></td>
                {data.categories.filter((c: any) => c.code !== 'ROTA').map((c: any) => <td key={c.code} className="num">{hours(e.categories[c.code])}</td>)}
                <td className="num"><strong>{hours(e.total)}</strong></td>
                <td className="small">{e.absenceDays ? <span className="pill bad">{e.absenceDays}d absent</span> : ''}{e.holidayDays ? <span className="pill info">{e.holidayDays}d holiday</span> : ''}</td>
                <td className="small">{e.overContract > 0 && <span className="pill warn">+{hm(e.overContract)} over contract</span>}{e.otherHomesRota > 0 && <span className="pill">{hm(e.otherHomesRota)} at other homes</span>}</td>
              </tr>
              {open[e.id] && (
                <tr><td colSpan={9 + data.categories.length}>
                  {e.shifts.length === 0 ? <p className="small muted">No published shifts at this home in the period.</p> : (
                    <table className="t inner"><thead><tr><th>Date</th><th>Shift</th><th>Role</th><th className="num">Length</th><th className="num">Unpaid break</th><th className="num">Paid</th><th>Rota</th><th>Clocking</th></tr></thead><tbody>
                      {e.shifts.map((s: any) => (
                        <tr key={s.id}><td>{fmtDate(s.date)}</td><td>{s.start}–{s.end}</td><td className="small">{s.role}{s.covering && <div className="tiny muted">{s.covering}</div>}</td><td className="num">{hm(s.scheduled)}</td><td className="num">{hours(s.unpaidBreak)}</td><td className="num"><strong>{hm(s.paid)}</strong></td>
                          <td>{s.changedAfterPublish ? <span className="pill warn">Changed after publishing</span> : <span className="pill ok">As published</span>}</td>
                          <td className="small">{s.attendance ? <>{s.attendance.clockIn ? fmtDateTime(s.attendance.clockIn).split(', ').pop() : ''}–{s.attendance.clockOut ? fmtDateTime(s.attendance.clockOut).split(', ').pop() : '?'} {s.attendance.worked != null && `(${hm(s.attendance.worked)})`} <span className={`pill ${['approved', 'complete'].includes(s.attendance.status) ? 'ok' : 'warn'}`}>{s.attendance.status.replace('_', ' ')}</span></> : <span className="muted">No clocking</span>}</td></tr>
                      ))}
                    </tbody></table>
                  )}
                  {data.can.adjust && <button className="btn small" style={{ marginTop: 6 }} onClick={() => setAdjust({ employeeId: e.id, title: e.name })}>Add adjustment for {e.firstName}</button>}
                </td></tr>
              )}
            </Fragment>
          ))}
        </tbody></table></div>
      </div>

      <div className="card">
        <h2>Adjustments</h2>
        <p className="small muted">Agreed changes to hours, kept apart from the rota. Each one needs a reason and is recorded in the audit history. A mistake is voided, never deleted.</p>
        {data.adjustments.length === 0 ? <p className="small muted">No adjustments.</p> : (
          <table className="t"><thead><tr><th>Employee</th><th>Category</th><th className="num">Hours</th><th>Reason</th><th>Added by</th><th /></tr></thead><tbody>
            {data.adjustments.map((a: any) => {
              const emp = data.employees.find((e: any) => e.id === a.employee_id);
              return <tr key={a.id} style={a.voided_at ? { opacity: .55, textDecoration: 'line-through' } : undefined}><td>{emp?.name}</td><td>{a.category_name}</td><td className="num">{a.minutes > 0 ? '+' : ''}{hm(a.minutes)}</td><td className="small">{a.reason}{a.voided_at && <div className="tiny">Voided: {a.void_reason}</div>}</td><td className="small">{a.created_by_name}<div className="tiny muted">{fmtDateTime(a.created_at)}</div></td>
                <td>{data.can.adjust && !a.voided_at && <VoidButton id={a.id} onDone={reload} />}</td></tr>;
            })}
          </tbody></table>
        )}
        {data.can.adjust && <button className="btn small" onClick={() => setAdjust({})}>Add adjustment</button>}
      </div>

      <div className="card" id="approve">
        <h2>Approve payroll hours for {data.location.name}</h2>
        {appr.state === 'not_approved' ? (
          data.can.approve ? (
            <>
              <p className="small">You are approving {hm(data.totalMinutes)} for {data.employees.filter((e: any) => e.total).length} people in {data.period.label}, from the published rota (version {data.rotaVersion.fingerprint}). Your name, the time, the rota version and how each exception was dealt with are recorded.</p>
              <label className="field">Comments or exceptions to note (optional)<textarea rows={2} value={comments} onChange={(e) => setComments(e.target.value)} /></label>
              <button className="btn primary" disabled={openEx.length > 0} onClick={approve}>Approve payroll hours</button>
              {openEx.length > 0 && <span className="small muted" style={{ marginLeft: 8 }}>Deal with the {openEx.length} exception{openEx.length > 1 ? 's' : ''} first.</span>}
            </>
          ) : <p className="small muted">Approval is made by the home's manager.{data.location.kind === 'head_office' && ' Head Office hours are approved by HR or Finance.'}</p>
        ) : (
          <>
            <p className="small">Approved by <strong>{appr.by}</strong>, {fmtDateTime(appr.at)}. Totals at approval: {hm(appr.totals.total)} for {appr.totals.employees} people.</p>
            {!data.period.locked && (data.can.approve) && <button className="btn small danger" onClick={() => setWithdraw(true)}>Withdraw approval</button>}
          </>
        )}
        {data.history.filter((h: any) => h.status === 'withdrawn').length > 0 && (
          <details style={{ marginTop: 8 }}><summary className="small">Earlier approvals</summary>
            <ul className="small">{data.history.filter((h: any) => h.status === 'withdrawn').map((h: any) => <li key={h.id}>Approved by {h.approved_by_name} {fmtDateTime(h.approved_at)}; withdrawn by {h.withdrawn_by} {fmtDateTime(h.withdrawn_at)}: {h.withdrawn_reason}</li>)}</ul></details>
        )}
      </div>

      {settle && <SettleModal cutOff={cutOff} locationId={locationId} {...settle} onClose={() => setSettle(null)} onDone={() => { setSettle(null); reload(); }} />}
      {adjust && <AdjustModal cutOff={cutOff} locationId={locationId} employees={data.employees} categories={data.categories} {...adjust} onClose={() => setAdjust(null)} onDone={() => { setAdjust(null); reload(); }} />}
      {withdraw && <ReasonModal title="Withdraw approval" label="Why is the approval being withdrawn?" action="Withdraw approval" onClose={() => setWithdraw(false)}
        submit={(reason) => post(`/payroll/${cutOff}/homes/${locationId}/withdraw`, { reason })} onDone={() => { setWithdraw(false); reload(); onChanged(); }} />}
    </>
  );
}

function VoidButton({ id, onDone }: { id: number; onDone: () => void }) {
  const [show, setShow] = useState(false);
  return (<>
    <button className="btn small ghost" onClick={() => setShow(true)}>Void</button>
    {show && <ReasonModal title="Void adjustment" label="Why is this being voided?" action="Void" onClose={() => setShow(false)} submit={(reason) => post(`/payroll/adjustments/${id}/void`, { reason })} onDone={() => { setShow(false); onDone(); }} />}
  </>);
}

function ReasonModal({ title, label, action, submit, onClose, onDone }: { title: string; label: string; action: string; submit: (reason: string) => Promise<unknown>; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title={title} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={async () => { try { await submit(reason); onDone(); } catch (e) { setErr(e); } }}>{action}</button></>}>
      <ErrorBox error={err} />
      <label className="field">{label}<textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></label>
    </Modal>
  );
}

function SettleModal({ cutOff, locationId, keys, outcomes, title, onClose, onDone }: { cutOff: string; locationId: number; keys: string[]; outcomes: string[]; title: string; onClose: () => void; onDone: () => void }) {
  const [outcome, setOutcome] = useState(outcomes[0]);
  const [note, setNote] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const save = async () => { try { await post(`/payroll/${cutOff}/homes/${locationId}/exceptions`, { keys, outcome, note }); onDone(); } catch (e) { setErr(e); } };
  return (
    <Modal title="Record decision" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save decision</button></>}>
      <ErrorBox error={err} />
      <p className="small"><strong>{title}</strong></p>
      <fieldset className="field"><legend>Decision</legend>
        {outcomes.map((o) => <label key={o} className="row" style={{ gap: 6 }}><input type="radio" name="outcome" checked={outcome === o} onChange={() => setOutcome(o)} />{OUTCOME_LABEL[o]}</label>)}
      </fieldset>
      <label className="field">How was this checked? (required)<textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: confirmed with the nurse in charge that the shift was worked in full" /></label>
      <p className="tiny muted">To change the hours, use “Add adjustment” instead. Decisions are recorded with your name in the audit history.</p>
    </Modal>
  );
}

function AdjustModal({ cutOff, locationId, employees, categories, employeeId, sourceKey, category, title, onClose, onDone, correction }: {
  cutOff: string; locationId: number; employees: any[]; categories: any[]; employeeId?: number; sourceKey?: string; category?: string; title?: string; onClose: () => void; onDone: () => void; correction?: { locations: any[] };
}) {
  const [emp, setEmp] = useState<number | ''>(employeeId ?? '');
  const [cat, setCat] = useState(category ?? 'ADDITIONAL');
  const [sign, setSign] = useState<1 | -1>(1);
  const [h, setH] = useState('');
  const [m, setM] = useState('');
  const [reason, setReason] = useState('');
  const [loc, setLoc] = useState<number>(locationId);
  const [err, setErr] = useState<unknown>(null);
  const minutes = sign * ((Number(h) || 0) * 60 + (Number(m) || 0));
  const save = async () => {
    try {
      if (correction) await post(`/payroll/${cutOff}/corrections`, { locationId: loc, employeeId: emp, category: cat, minutes, reason });
      else await post(`/payroll/${cutOff}/homes/${locationId}/adjustments`, { employeeId: emp, category: cat, minutes, reason, sourceKey: sourceKey ?? null });
      onDone();
    } catch (e) { setErr(e); }
  };
  return (
    <Modal title={correction ? 'Payroll correction after lock' : 'Add adjustment'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save {correction ? 'correction' : 'adjustment'}</button></>}>
      <ErrorBox error={err} />
      {title && <p className="small"><strong>{title}</strong></p>}
      {correction && <label className="field">Home<select value={loc} onChange={(e) => setLoc(Number(e.target.value))}>{correction.locations.map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>}
      <label className="field">Employee<select value={emp} disabled={!!employeeId && !correction} onChange={(e) => setEmp(Number(e.target.value))}><option value="">Choose…</option>{employees.map((e: any) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></label>
      <label className="field">Pay category<select value={cat} onChange={(e) => setCat(e.target.value)}>{categories.map((c: any) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></label>
      <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
        <label className="field">Add or take away<select value={sign} onChange={(e) => setSign(Number(e.target.value) as 1 | -1)}><option value={1}>Add</option><option value={-1}>Take away</option></select></label>
        <label className="field">Hours<input type="number" min={0} max={99} value={h} onChange={(e) => setH(e.target.value)} style={{ width: 80 }} /></label>
        <label className="field">Minutes<input type="number" min={0} max={59} value={m} onChange={(e) => setM(e.target.value)} style={{ width: 80 }} /></label>
      </div>
      <label className="field">Reason and who agreed it (required)<textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <p className="tiny muted">{correction ? 'The original approved figures and export are kept. The correction goes into a revised export.' : 'The rota is not changed. The adjustment is recorded separately and becomes part of this home\'s approval.'}</p>
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------ all homes

function Consolidated({ cutOff, onChanged, openHome }: { cutOff: string; onChanged: () => void; openHome: (id: number) => void }) {
  const { toast } = useApp();
  const { data, error, reload } = useLoad(() => api<any>(`/payroll/${cutOff}/consolidated`), [cutOff]);
  const [err, setErr] = useState<unknown>(null);
  const [override, setOverride] = useState(false);
  const [confirm, setConfirm] = useState<any>(null);
  const [ready, setReady] = useState(false);
  const [ref, setRef] = useState<any>(null);
  const [sage, setSage] = useState<any>(null);
  const [corr, setCorr] = useState(false);
  const [filter, setFilter] = useState('');
  const homes = useMemo(() => (data?.homes ?? []).filter((h: any) => h.required || h.totalMinutes), [data]);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const generate = async (overrideReason?: string) => {
    setErr(null);
    try { const r = await post<any>(`/payroll/${cutOff}/exports`, { overrideReason: overrideReason ?? null }); toast(`Export revision ${r.revision} generated.`, 'ok'); setOverride(false); reload(); onChanged(); } catch (e) { setErr(e); }
  };
  const latest = data.exports[0];
  const blockers = data.problems;
  const total = data.employees.reduce((a: number, e: any) => a + e.total, 0);
  const emps = data.employees.filter((e: any) => !filter || e.name.toLowerCase().includes(filter.toLowerCase()) || (e.payroll_reference ?? '').toLowerCase().includes(filter.toLowerCase()));
  return (
    <>
      <ErrorBox error={err} />
      <div className="alert warn"><div><strong>Provisional export layout.</strong> The Sage 50 product, import file layout, pay elements and payroll reference format have not been confirmed, so the file is for testing only and must not be imported into Sage. Fictional data only.</div></div>
      <div className="card">
        <h2>Home approvals</h2>
        <table className="t"><thead><tr><th>Home</th><th>Status</th><th className="num">People</th><th className="num">Hours</th><th>Approved by</th><th>Rota version</th><th /></tr></thead><tbody>
          {homes.map((h: any) => (
            <tr key={h.id}><td><strong>{h.name}</strong></td>
              <td>{h.state === 'approved' ? <span className="pill ok">Approved</span> : h.state === 'out_of_date' ? <span className="pill bad" title={h.reasons.join(' ')}>Out of date</span> : <span className="pill warn">Not approved</span>}
                {h.openExceptions > 0 && <span className="pill bad" style={{ marginLeft: 4 }}>{h.openExceptions} exceptions open</span>}{h.state === 'out_of_date' && <div className="tiny muted">{h.reasons.join(' ')}</div>}</td>
              <td className="num">{h.employees}</td><td className="num">{hm(h.totalMinutes)}{!h.usingApproved && <div className="tiny muted">not yet approved</div>}</td>
              <td className="small">{h.approvedBy ? <>{h.approvedBy}<div className="tiny muted">{fmtDateTime(h.approvedAt)}</div></> : '–'}</td>
              <td className="tiny">{h.rotaVersion.fingerprint}<div className="muted">published {h.rotaVersion.publications.map((x: number) => `#${x}`).join(', ') || '–'}</div></td>
              <td><button className="btn small" onClick={() => openHome(h.id)}>Open</button></td></tr>
          ))}
        </tbody></table>
      </div>

      <div className="card">
        <h2>Ready for export?</h2>
        {data.period.locked ? <p className="small"><span className="pill bad">Locked</span> The period was exported and locked on {fmtDateTime(data.period.lockedAt)}.</p> : blockers.length === 0 ? <p className="small"><span className="pill ok">Ready</span> Confirmed by {data.period.readyBy} on {fmtDateTime(data.period.readyAt)}{data.period.readyNote && `: “${data.period.readyNote}”`}.</p> : (
          <ul className="small checklist">{blockers.map((p: any) => <li key={p.code}><span className="pill warn">To do</span> {p.message}</li>)}</ul>
        )}
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {data.can.confirmReady && <button className="btn" onClick={() => setReady(true)}>Confirm ready for export</button>}
          {data.can.export && !data.period.locked && <button className="btn primary" disabled={blockers.length > 0} onClick={() => generate()}>Generate Sage 50 Payroll Export</button>}
          {data.can.export && !data.period.locked && blockers.length > 0 && data.can.override && <button className="btn danger" onClick={() => setOverride(true)}>Generate with override…</button>}
          {data.period.locked && data.can.correct && <button className="btn" onClick={() => setCorr(true)}>Add correction</button>}
          {data.period.locked && data.can.correct && data.pendingCorrections > 0 && <button className="btn primary" onClick={() => generate()}>Generate revised export ({data.pendingCorrections} correction{data.pendingCorrections > 1 ? 's' : ''})</button>}
        </div>
        <p className="tiny muted" style={{ marginTop: 8 }}>Only approved hours and authorised adjustments are exported. Each export is kept with an exact copy of the file and its fingerprint. Confirming that an export has been imported locks the period; later changes are corrections and produce a revised export, keeping the original.</p>
      </div>

      <div className="card">
        <h2>Exports</h2>
        {data.exports.length === 0 ? <p className="small muted">No exports yet.</p> : (
          <div className="table-wrap"><table className="t"><thead><tr><th>Revision</th><th>Generated</th><th className="num">People</th><th className="num">Hours</th><th>By category</th><th>Status</th><th>Files</th><th /></tr></thead><tbody>
            {data.exports.map((x: any) => (
              <tr key={x.id}><td><strong>{x.revision}</strong>{x.summary.revisedFrom && <div className="tiny muted">revises {x.summary.revisedFrom}</div>}{x.override_reason && <div><span className="pill bad" title={x.override_reason}>Override</span></div>}</td>
                <td className="small">{x.generated_by_name}<div className="tiny muted">{fmtDateTime(x.generated_at)}</div></td>
                <td className="num">{x.employee_count}</td><td className="num"><strong>{hm(x.total_minutes)}</strong></td>
                <td className="tiny">{Object.entries(x.summary.byCategory).map(([k, v]: any) => <div key={k}>{k}: {hm(v)}</div>)}</td>
                <td>{x.status === 'confirmed' ? <><span className="pill ok">Confirmed</span><div className="tiny muted">{x.confirmed_by}, {fmtDateTime(x.confirmed_at)}</div></> : x.status === 'superseded' ? <span className="pill">Replaced</span> : <span className="pill warn">Not yet confirmed</span>}
                  {x.summary.excluded > 0 && <div className="tiny">{x.summary.excluded} item{x.summary.excluded > 1 ? 's' : ''} in exception report</div>}</td>
                <td className="small"><a href={`/api/payroll/exports/${x.id}/file`}>Export file</a><br /><a href={`/api/payroll/exports/${x.id}/report`}>Exception report</a><div className="tiny muted" title={x.file_sha256}>SHA-256 {x.file_sha256.slice(0, 10)}…</div></td>
                <td>{x.status === 'generated' && data.can.export && <button className="btn small primary" onClick={() => setConfirm(x)}>Confirm imported</button>}</td></tr>
            ))}
          </tbody></table></div>
        )}
        {latest?.summary?.changes?.length > 0 && <p className="small">Revision {latest.revision} differs from revision {latest.summary.revisedFrom} in {latest.summary.changes.length} line{latest.summary.changes.length > 1 ? 's' : ''}.</p>}
      </div>

      {data.corrections.length > 0 && (
        <div className="card"><h2>Corrections after lock</h2>
          <table className="t"><thead><tr><th>Employee</th><th>Home</th><th>Category</th><th className="num">Hours</th><th>Reason</th><th>By</th></tr></thead><tbody>
            {data.corrections.map((x: any) => <tr key={x.id} style={x.voided_at ? { opacity: .55, textDecoration: 'line-through' } : undefined}><td>{x.employee_name}</td><td>{x.location_name}</td><td>{x.category_name}</td><td className="num">{x.minutes > 0 ? '+' : ''}{hm(x.minutes)}</td><td className="small">{x.reason}</td><td className="small">{x.created_by_name}<div className="tiny muted">{fmtDateTime(x.created_at)}</div></td></tr>)}
          </tbody></table></div>
      )}

      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <h2>All employees: {data.employees.length} people, {hm(total)}</h2>
          <input placeholder="Find a person or reference" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Find a person" style={{ maxWidth: 240 }} />
        </div>
        <p className="small muted">Each person appears once, with hours against each home they worked at. Approved figures are used where a home has approved; otherwise the current figures are shown for information.</p>
        <div className="table-wrap"><table className="t"><thead><tr><th>Employee</th><th>Payroll reference</th>{homes.map((h: any) => <th key={h.id} className="num">{h.name}</th>)}
          {data.categories.map((c: any) => <th key={c.code} className="num">{c.name}</th>)}<th className="num">Total</th></tr></thead><tbody>
          {emps.map((e: any) => (
            <tr key={e.id}><td><strong>{e.name}</strong><div className="tiny muted">{e.employee_no} · {e.job_title}</div></td>
              <td>{e.payroll_reference ?? <span className="pill bad">Missing</span>}{data.can.setReference && <button className="btn small ghost" onClick={() => setRef(e)} aria-label={`Set payroll reference for ${e.name}`}>✎</button>}</td>
              {homes.map((h: any) => <td key={h.id} className="num">{hours(e.byHome[h.id])}</td>)}
              {data.categories.map((c: any) => <td key={c.code} className="num">{hours(e.categories[c.code])}</td>)}
              <td className="num"><strong>{hm(e.total)}</strong>{e.corrections ? <div className="tiny">incl. {hm(e.corrections)} corrections</div> : null}</td></tr>
          ))}
        </tbody></table></div>
      </div>

      <div className="card">
        <h2>Sage 50 set-up <ExamplePill /></h2>
        <p className="small muted">The pay element each category maps to in Sage 50. These are blank until Ashmere confirms its Sage set-up. Export settings: hours {data.settings.splitByHome ? 'separated by home' : 'combined across homes'}; holiday hours {data.settings.includeHoliday ? 'included' : 'left for Sage'} (change in Settings).</p>
        <table className="t"><thead><tr><th>Pay category</th><th>What it contains</th><th>Sage pay element</th><th /></tr></thead><tbody>
          {data.categories.map((c: any) => <tr key={c.code}><td><strong>{c.name}</strong></td><td className="small">{c.description}</td><td>{c.sage_reference ?? <span className="pill warn">Not set</span>}</td><td>{data.can.setSage && <button className="btn small ghost" onClick={() => setSage(c)}>Edit</button>}</td></tr>)}
        </tbody></table>
      </div>

      {override && <ReasonModal title="Generate with override" label={`These checks will be overridden: ${blockers.map((p: any) => p.message).join(' ')} Give the reason (recorded in the audit history and the exception report).`} action="Generate export" onClose={() => setOverride(false)} submit={(r) => generate(r) as Promise<void>} onDone={() => setOverride(false)} />}
      {ready && <ReasonModal title="Confirm ready for export" label="Note (optional), for example how the totals were checked" action="Confirm ready" onClose={() => setReady(false)} submit={(note) => post(`/payroll/${cutOff}/ready`, { note })} onDone={() => { setReady(false); reload(); onChanged(); }} />}
      {confirm && <ReasonModal title={`Confirm export revision ${confirm.revision}`} label={`Confirm this file has been imported into payroll.${data.period.locked ? '' : ' This locks the period: later changes will need a correction and a revised export.'} Note (optional):`} action="Confirm and lock" onClose={() => setConfirm(null)}
        submit={(note) => post(`/payroll/exports/${confirm.id}/confirm`, { note })} onDone={() => { setConfirm(null); reload(); onChanged(); }} />}
      {ref && <RefModal emp={ref} onClose={() => setRef(null)} onDone={() => { setRef(null); reload(); }} />}
      {sage && <SageModal cat={sage} onClose={() => setSage(null)} onDone={() => { setSage(null); reload(); }} />}
      {corr && <AdjustModal cutOff={cutOff} locationId={homes[0]?.id} employees={data.employees} categories={data.categories} category="ROTA" correction={{ locations: homes }} onClose={() => setCorr(false)} onDone={() => { setCorr(false); reload(); }} />}
    </>
  );
}

function RefModal({ emp, onClose, onDone }: { emp: any; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState(emp.payroll_reference ?? '');
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title={`Payroll reference: ${emp.name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={async () => { try { await put(`/payroll/employees/${emp.id}/reference`, { reference: v, reason }); onDone(); } catch (e) { setErr(e); } }}>Save</button></>}>
      <ErrorBox error={err} />
      <label className="field">Payroll reference (format not yet confirmed)<input value={v} onChange={(e) => setV(e.target.value)} /></label>
      <label className="field">Reason (required)<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
    </Modal>
  );
}

function SageModal({ cat, onClose, onDone }: { cat: any; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState(cat.sage_reference ?? '');
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title={`Sage 50 pay element: ${cat.name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={async () => { try { await put(`/payroll/categories/${cat.code}/sage`, { sageReference: v || null, reason }); onDone(); } catch (e) { setErr(e); } }}>Save</button></>}>
      <ErrorBox error={err} />
      <label className="field">Sage pay element or column (leave blank if not known)<input value={v} onChange={(e) => setV(e.target.value)} /></label>
      <label className="field">Reason (required)<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
    </Modal>
  );
}
