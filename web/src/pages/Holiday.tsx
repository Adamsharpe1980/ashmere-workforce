import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, post, put, qs } from '../api';
import { useApp } from '../app-context';
import { addDays, dayName, fmtDate, fmtDateTime, hm } from '../format';
import { Empty, ErrorBox, ExamplePill, Loading, Modal, useLoad } from '../components/ui';
import { DecideLeaveModal, LEAVE_STATUS } from './EmployeeProfile';
import { HomeFilter, useDefaultHome } from './hr/common';

/** Holiday management: requests with overlap and staffing checks, calendar overview, entitlements and carry-over. */
export function HolidayPage() {
  const { can } = useApp();
  const [tab, setTab] = useState<'requests' | 'calendar' | 'entitlements'>('requests');
  const [loc, setLoc] = useState<number | null>(useDefaultHome('leave.view'));
  return (
    <>
      <div className="page-head"><div><h1>Holiday</h1><p>Requests, the holiday calendar across homes, and entitlements. Approved holiday shows on the rota and stops ordinary shifts being given to the person on those days.</p></div></div>
      <div className="tabs" role="tablist">
        {([['requests', 'Requests'], ['calendar', 'Calendar'], ['entitlements', 'Entitlements & carry-over']] as const).map(([k, l]) =>
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      <div className="rota-toolbar"><HomeFilter value={loc} onChange={setLoc} perm={can('leave.view') ? 'leave.view' : 'leave.approve'} /></div>
      {tab === 'requests' && <Requests loc={loc} />}
      {tab === 'calendar' && <Calendar loc={loc} />}
      {tab === 'entitlements' && <Entitlements loc={loc} />}
    </>
  );
}

function Requests({ loc }: { loc: number | null }) {
  const { can, toast } = useApp();
  const [status, setStatus] = useState('waiting');
  const { data, error, reload } = useLoad(() => api<any[]>(`/leave?${qs({ status, location: loc })}`), [loc, status]);
  const [decide, setDecide] = useState<{ r: any; approve: boolean } | null>(null);
  const [cancelDecide, setCancelDecide] = useState<{ r: any; approve: boolean } | null>(null);
  const [checks, setChecks] = useState<number | null>(null);
  return (
    <>
      <div className="rota-toolbar">
        <select aria-label="Request status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="waiting">Waiting for a decision</option><option value="requested">New requests</option><option value="cancellation_requested">Cancellation requests</option>
          <option value="approved">Approved</option><option value="declined">Declined</option><option value="cancelled">Cancelled</option><option value="">All</option>
        </select>
      </div>
      <ErrorBox error={error} />
      <div className="card">{!data ? <Loading /> : data.length === 0 ? <Empty>No holiday requests here.</Empty> : (
        <table className="t"><thead><tr><th>Employee</th><th>Dates</th><th>Hours</th><th>Status</th><th>Notes</th><th /></tr></thead><tbody>
          {data.map((r) => {
            const mayDecide = can('leave.approve', r.base_location_id);
            return (
              <Fragment key={r.id}>
                <tr data-testid="leave-row">
                  <td><Link to={`/employees/${r.employee_id}?tab=holiday`}><strong>{r.employee}</strong></Link><div className="tiny muted">{r.job_title} · {r.base_home}</div></td>
                  <td>{fmtDate(r.start_date)}{r.end_date !== r.start_date ? ` – ${fmtDate(r.end_date, { year: true })}` : ''}{r.shifts_in_dates > 0 && r.status === 'requested' && <div className="tiny muted">{r.shifts_in_dates} rota shift(s) in these dates</div>}</td>
                  <td>{hm(r.minutes)}</td>
                  <td><span className={`pill ${LEAVE_STATUS[r.status][1]}`}>{LEAVE_STATUS[r.status][0]}</span>{r.decided_by && <div className="tiny muted">{r.decided_by}{r.decided_at ? `, ${fmtDateTime(r.decided_at)}` : ''}</div>}</td>
                  <td className="small">{r.note}{r.decision_note && <div className="tiny muted">Decision: {r.decision_note}</div>}{r.cancel_reason && <div className="tiny">Cancellation asked: “{r.cancel_reason}”</div>}{r.cancel_decision_note && <div className="tiny muted">Cancellation decision: {r.cancel_decision_note}</div>}</td>
                  <td><div className="row">
                    {(r.status === 'requested' || r.status === 'cancellation_requested') && <button className="btn small" aria-expanded={checks === r.id} onClick={() => setChecks(checks === r.id ? null : r.id)}>Checks</button>}
                    {mayDecide && r.status === 'requested' && <><button className="btn small primary" onClick={() => setDecide({ r, approve: true })}>Approve</button><button className="btn small" onClick={() => setDecide({ r, approve: false })}>Decline</button></>}
                    {mayDecide && r.status === 'cancellation_requested' && <><button className="btn small primary" onClick={() => setCancelDecide({ r, approve: true })}>Allow cancellation</button><button className="btn small" onClick={() => setCancelDecide({ r, approve: false })}>Keep holiday</button></>}
                  </div></td>
                </tr>
                {checks === r.id && <tr><td colSpan={6}><LeaveChecks id={r.id} /></td></tr>}
              </Fragment>
            );
          })}
        </tbody></table>
      )}</div>
      {decide && <DecideLeaveModal r={decide.r} approve={decide.approve} onClose={() => setDecide(null)} onDone={() => { setDecide(null); reload(); }} />}
      {cancelDecide && <CancelDecisionModal r={cancelDecide.r} approve={cancelDecide.approve} onClose={() => setCancelDecide(null)} onDone={() => { setCancelDecide(null); toast('Decision saved and the person told.', 'ok'); reload(); }} />}
    </>
  );
}

export function LeaveChecks({ id }: { id: number }) {
  const { data, error } = useLoad(() => api<any>(`/leave/${id}/checks`), [id]);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  return (
    <div className="small" data-testid="leave-checks">
      {data.warnings.length === 0 ? <div className="alert ok small">No overlapping holiday and no staffing concerns found.</div> : data.warnings.map((w: string, i: number) => <div key={i} className="alert warn small">{w}</div>)}
      {data.overlaps.length > 0 && <><strong>Others off at the same time ({data.overlapScope === 'home' ? 'same home' : 'same home and department'} <ExamplePill />)</strong>
        <ul>{data.overlaps.map((o: any) => <li key={o.id}>{o.employee} ({o.job_title}): {fmtDate(o.start_date)}–{fmtDate(o.end_date)}, {o.status === 'approved' ? 'approved' : 'waiting'}</li>)}</ul></>}
      {data.staffing.length > 0 && <><strong>Shifts this person is on in those dates</strong>
        <table className="t"><thead><tr><th>Date</th><th>Shift</th><th>Usual</th><th>Others on</th><th /></tr></thead><tbody>
          {data.staffing.map((s: any) => <tr key={s.shiftId}><td>{fmtDate(s.date)}</td><td>{s.time} · {s.role}{s.location ? ` · ${s.location}` : ''}</td><td>{s.usual ?? '—'}</td><td>{s.filledAfter ?? '—'}</td><td>{s.belowUsual ? <span className="pill warn">Below usual if approved</span> : <span className="pill ok">OK</span>}</td></tr>)}
        </tbody></table></>}
      <p className="tiny muted">The staffing check compares with the usual staffing guide, which is an example and not a legal minimum.</p>
    </div>
  );
}

function CancelDecisionModal({ r, approve, onClose, onDone }: { r: any; approve: boolean; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title={approve ? `Allow ${r.employee} to cancel their holiday` : `Keep ${r.employee}'s holiday booked`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Back</button><button className={`btn ${approve ? 'primary' : ''}`} disabled={!approve && note.trim().length < 3} onClick={async () => { try { await post(`/leave/${r.id}/cancellation`, { approve, note: note || undefined }); onDone(); } catch (e) { setErr(e); } }}>{approve ? 'Allow cancellation' : 'Keep holiday'}</button></>}>
      <ErrorBox error={err} />
      <p>{fmtDate(r.start_date)} to {fmtDate(r.end_date, { year: true })}, {hm(r.minutes)}. Reason given: “{r.cancel_reason}”.</p>
      {approve && <div className="alert info small">The hours go back to their balance. Shifts taken off for this holiday are not put back automatically: check the rota.</div>}
      <label className="field">{approve ? 'Note (optional)' : 'Reason (required)'}<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
    </Modal>
  );
}

function Calendar({ loc }: { loc: number | null }) {
  const { meta } = useApp();
  const [from, setFrom] = useState(meta?.today ?? '');
  const [dept, setDept] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const [onlyOff, setOnlyOff] = useState(true);
  const to = addDays(from, 27);
  const { data, error } = useLoad(() => api<any>(`/holiday/calendar?${qs({ location: loc, department: dept, search: search || null, from, to })}`), [loc, dept, search, from]);
  if (error) return <ErrorBox error={error} />;
  return (
    <>
      <div className="rota-toolbar">
        <button className="btn small" onClick={() => setFrom(addDays(from, -28))}>‹ Earlier</button>
        <input type="date" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} />
        <button className="btn small" onClick={() => setFrom(addDays(from, 28))}>Later ›</button>
        <select aria-label="Department" value={dept ?? ''} onChange={(e) => setDept(e.target.value ? Number(e.target.value) : null)}><option value="">All departments</option>{(data?.departments ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>
        <input aria-label="Employee" placeholder="Search employee" value={search} onChange={(e) => setSearch(e.target.value)} />
        <label className="row small"><input type="checkbox" checked={onlyOff} onChange={(e) => setOnlyOff(e.target.checked)} /> Only people with time off</label>
      </div>
      {!data ? <Loading /> : <CalendarGrid data={data} onlyOff={onlyOff} />}
    </>
  );
}

function CalendarGrid({ data, onlyOff }: { data: any; onlyOff: boolean }) {
  const days: string[] = [];
  for (let d = data.from; d <= data.to; d = addDays(d, 1)) days.push(d);
  const leaveBy = new Map<number, any[]>();
  for (const l of data.leave) leaveBy.set(l.employee_id, [...(leaveBy.get(l.employee_id) ?? []), l]);
  const absBy = new Map<number, any[]>();
  for (const a of data.absences ?? []) absBy.set(a.employee_id, [...(absBy.get(a.employee_id) ?? []), a]);
  const emps = data.employees.filter((e: any) => !onlyOff || leaveBy.has(e.id) || absBy.has(e.id));
  const off = new Map<string, any>(data.offByDay.map((d: any) => [d.date, d]));
  const we = (d: string) => ['Sat', 'Sun'].includes(dayName(d));
  return (
    <div className="card">
      <div className="legend"><span><span className="mc" style={{ background: 'var(--teal)' }} /> Approved</span><span><span className="mc" style={{ background: '#f2c94c' }} /> Waiting for a decision</span>
        <span><span className="mc" style={{ background: '#9cc' }} /> Cancellation asked</span>{data.absences && <span><span className="mc" style={{ background: 'var(--danger-solid)' }} /> Absence</span>}</div>
      <div className="matrix-wrap">
        <table className="cal" data-testid="holiday-calendar"><thead><tr><th className="name">Employee</th>{days.map((d) => <th key={d} className={we(d) ? 'we' : ''}>{dayName(d).slice(0, 2)}<br />{Number(d.slice(8))}</th>)}</tr></thead>
          <tbody>
            <tr className="count"><td className="name">Off (approved / waiting)</td>{days.map((d) => <td key={d} className={we(d) ? 'we' : ''}>{off.get(d)?.approved || ''}{off.get(d)?.requested ? <span className="tiny muted">/{off.get(d).requested}</span> : ''}</td>)}</tr>
            {emps.length === 0 ? <tr><td className="name" colSpan={days.length + 1}><Empty>No holiday in these dates.</Empty></td></tr> : emps.map((e: any) => (
              <tr key={e.id}><td className="name"><Link to={`/employees/${e.id}?tab=holiday`}>{e.name}</Link><div className="tiny muted">{e.job_title} · {e.base_home}</div></td>
                {days.map((d) => {
                  const l = (leaveBy.get(e.id) ?? []).find((x) => x.start_date <= d && x.end_date >= d);
                  const a = (absBy.get(e.id) ?? []).find((x) => x.start_date <= d && x.end_date >= d);
                  return <td key={d} className={we(d) ? 'we' : ''} title={l ? `${LEAVE_STATUS[l.status][0]}` : a ? 'Absence' : ''}>{l ? <span className={`lv ${l.status}`} /> : a ? <span className="lv absence" /> : null}</td>;
                })}</tr>
            ))}
          </tbody></table>
      </div>
      <p className="tiny muted">{data.employees.length} people in this view. Absence is shown only to people who can see absence records; reasons are never shown here.</p>
    </div>
  );
}

function Entitlements({ loc }: { loc: number | null }) {
  const { toast } = useApp();
  const { data, error, reload } = useLoad(() => api<any>(`/holiday/entitlements?${qs({ location: loc })}`), [loc]);
  const [search, setSearch] = useState('');
  const [edit, setEdit] = useState<{ row: any; kind: 'entitlement' | 'carry' } | null>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const rows = data.rows.filter((r: any) => !search || r.name.toLowerCase().includes(search.toLowerCase()));
  const missing = data.rows.filter((r: any) => r.entitlement_minutes == null && r.contract_type !== 'bank').length;
  return (
    <>
      <div className="alert info small">Leave year {fmtDate(data.year.start, { year: true })} to {fmtDate(data.year.end, { year: true })} {data.yearStartIsExample && <ExamplePill />}. Entitlements and carry-over are entered by HR for each person. The app does not calculate entitlement or apply a carry-over limit: Ashmere's policy has not been confirmed. {missing > 0 && <strong>{missing} people have no entitlement entered yet.</strong>}</div>
      <div className="rota-toolbar"><input aria-label="Search" placeholder="Search employee" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
      <div className="card">
        <table className="t"><thead><tr><th>Employee</th><th>Contract</th><th>Entitlement</th><th>Carried over</th><th>Approved</th><th>Waiting</th><th>Remaining</th><th /></tr></thead><tbody>
          {rows.map((r: any) => (
            <tr key={r.id} data-testid="entitlement-row">
              <td><Link to={`/employees/${r.id}?tab=holiday`}><strong>{r.name}</strong></Link><div className="tiny muted">{r.job_title} · {r.base_home}</div></td>
              <td className="small">{r.contract_type === 'bank' ? 'Bank' : `${hm(r.contracted_minutes_week)} a week`}</td>
              <td>{r.entitlement_minutes == null ? <span className="muted">Not entered</span> : hm(r.entitlement_minutes)}</td>
              <td>{r.carry_over_minutes == null ? <span className="muted">—</span> : hm(r.carry_over_minutes)}{r.carry_over_note && <div className="tiny muted">{r.carry_over_note}</div>}</td>
              <td>{hm(r.approved)}</td><td>{r.requested ? hm(r.requested) : '—'}</td>
              <td>{r.remaining == null ? '—' : <strong style={{ color: r.remaining < 0 ? 'var(--danger)' : undefined }}>{hm(r.remaining)}</strong>}</td>
              <td>{data.canEdit && <div className="row"><button className="btn small" onClick={() => setEdit({ row: r, kind: 'entitlement' })}>Entitlement</button><button className="btn small" onClick={() => setEdit({ row: r, kind: 'carry' })}>Carry-over</button></div>}</td>
            </tr>
          ))}
        </tbody></table>
      </div>
      {edit && <EditFigure row={edit.row} kind={edit.kind} yearStart={data.year.start} onClose={() => setEdit(null)} onDone={() => { setEdit(null); toast('Saved. The change is in the audit history.', 'ok'); reload(); }} />}
    </>
  );
}

function EditFigure({ row, kind, yearStart, onClose, onDone }: { row: any; kind: 'entitlement' | 'carry'; yearStart: string; onClose: () => void; onDone: () => void }) {
  const cur = kind === 'entitlement' ? row.entitlement_minutes : row.carry_over_minutes;
  const [hours, setHours] = useState(cur == null ? '' : String(cur / 60));
  const [note, setNote] = useState(kind === 'entitlement' ? row.entitlement_note ?? '' : row.carry_over_note ?? '');
  const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    try {
      const minutes = hours === '' ? null : Math.round(Number(hours) * 60);
      await put(kind === 'entitlement' ? `/people/${row.id}/entitlement` : `/people/${row.id}/carry-over`, { yearStart, minutes, note: note || undefined });
      onDone();
    } catch (e) { setErr(e); }
  };
  return (
    <Modal title={`${kind === 'entitlement' ? 'Holiday entitlement' : 'Carry-over'}: ${row.name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save</button></>}>
      <ErrorBox error={err} />
      <label className="field">Hours {kind === 'carry' ? 'carried into this leave year (negative if borrowed)' : 'for this leave year'}<input type="number" step={0.5} value={hours} onChange={(e) => setHours(e.target.value)} /></label>
      <label className="field">Note<input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Where the figure came from" /></label>
      <p className="tiny muted">Leave blank to clear. No limit is applied: Ashmere's carry-over rules are not confirmed.</p>
    </Modal>
  );
}
