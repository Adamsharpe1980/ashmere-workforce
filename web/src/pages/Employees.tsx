import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, post } from '../api';
import { useApp } from '../app-context';
import { fmtDate, fmtDateTime, hm } from '../format';
import { HomeSwitch } from '../components/Layout';
import { Empty, ErrorBox, Loading, Modal, useLoad } from '../components/ui';

export function EmployeesPage() {
  const { home } = useApp();
  const [all, setAll] = useState(false);
  const [filter, setFilter] = useState('');
  const { data, error } = useLoad(() => api<any[]>(`/employees${all || !home ? '' : `?location=${home}`}`), [home, all]);
  const rows = (data ?? []).filter((e) => !filter || `${e.name} ${e.job_title} ${e.employee_no}`.toLowerCase().includes(filter.toLowerCase()));
  return (
    <>
      <div className="page-head"><div><h1>Staff</h1><p>Fictional test employees. Shows who is authorised to work where, extra roles they can cover, and current working restrictions.</p></div><HomeSwitch /></div>
      <div className="rota-toolbar">
        <input placeholder="Search by name, job or number" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ width: 280 }} aria-label="Search staff" />
        <label className="row small"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> All homes I can see</label>
        <span className="muted small">{rows.length} people</span>
      </div>
      <ErrorBox error={error} />
      {!data ? <Loading /> : rows.length === 0 ? <Empty>No staff match.</Empty> : (
        <div className="card table-wrap"><table className="t"><thead><tr><th>Name</th><th>Job</th><th>Base home</th><th>Contract</th><th>Authorised homes</th><th>Can also cover</th><th>Restrictions</th></tr></thead><tbody>
          {rows.map((e) => (
            <tr key={e.id}><td><Link to={`/employees/${e.id}`}><strong>{e.name}</strong></Link><div className="tiny muted">{e.employee_no}</div></td><td className="small">{e.job_title}</td><td className="small">{e.base_home}</td>
              <td className="small">{e.contract_type === 'bank' ? 'Bank (no fixed hours)' : `${hm(e.contracted_minutes_week)} a week`}</td>
              <td className="small">{e.homes.join(', ')}</td><td className="small">{e.authorised_roles.join(', ') || <span className="muted">–</span>}</td>
              <td className="small">{e.restrictions.length ? e.restrictions.map((r: any, i: number) => <div key={i}><span className="pill warn">{r.text}{r.validTo ? ` (until ${fmtDate(r.validTo)})` : ''}</span></div>) : <span className="muted">–</span>}</td></tr>
          ))}
        </tbody></table></div>
      )}
    </>
  );
}

const KINDS: Record<string, string> = { no_nights: 'No night shifts', no_days: 'Not on certain days', max_hours: 'Maximum hours a week', time_window: 'Only between certain times', no_role: 'Must not work a role', no_duty: 'Must not do a duty' };
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function EmployeePage() {
  const { id } = useParams();
  const { meta, toast } = useApp();
  const { data, error, reload } = useLoad(() => api<any>(`/employees/${id}`), [id]);
  const [grant, setGrant] = useState(false);
  const [restr, setRestr] = useState(false);
  const [withdraw, setWithdraw] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const e = data.employee;
  const live = data.homes.filter((h: any) => !h.withdrawn_at);
  const endRestriction = async (rid: number) => { try { await post(`/restrictions/${rid}/end`, {}); toast('Restriction ended.', 'ok'); reload(); } catch (x) { setErr(x); } };
  return (
    <>
      <div className="page-head"><div><div className="small"><Link to="/employees">← Staff</Link></div><h1>{e.name}</h1><p>{e.jobTitle} · based at {e.baseHome} · {e.contractType === 'bank' ? 'Bank' : `${hm(e.contractedMinutesWeek)} contracted a week`} · {e.employeeNo}</p></div></div>
      <ErrorBox error={err} />
      <div className="grid2">
        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between' }}><h2>Homes they can work at</h2>{data.can.authorise && <button className="btn small" onClick={() => setGrant(true)}>Authorise another home</button>}</div>
          <table className="t" style={{ marginTop: 8 }}><thead><tr><th>Home</th><th>Authorised</th><th>Status</th><th /></tr></thead><tbody>
            {data.homes.map((h: any) => (
              <tr key={h.id}><td><strong>{h.location}</strong></td><td className="small">{fmtDateTime(h.granted_at)} by {h.granted_by_name}{h.reason ? <div className="tiny muted">“{h.reason}”</div> : null}</td>
                <td>{h.withdrawn_at ? <span className="pill">Withdrawn {fmtDate(h.withdrawn_at)} by {h.withdrawn_by_name}</span> : <span className="pill ok">Authorised</span>}</td>
                <td>{data.can.authorise && !h.withdrawn_at && h.location_id !== e.baseLocationId && <button className="btn small danger" onClick={() => setWithdraw(h)}>Withdraw</button>}</td></tr>
            ))}
          </tbody></table>
          {data.roles.length > 0 && <><h3 style={{ marginTop: 14 }}>Extra roles they are authorised to cover</h3><ul>{data.roles.filter((r: any) => !r.withdrawn_at).map((r: any) => <li key={r.id}>{r.label}{r.note ? <span className="muted small"> ({r.note})</span> : null}</li>)}</ul></>}
        </div>
        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between' }}><h2>Working restrictions</h2>{data.can.restrictions && <button className="btn small" onClick={() => setRestr(true)}>Add restriction</button>}</div>
          <p className="tiny muted">Managers see the operational wording only. {data.can.reasons ? 'You can see confidential reasons; viewing them is recorded in the audit history.' : 'Confidential reasons are visible to HR only.'}</p>
          {data.restrictions.length === 0 ? <Empty>No restrictions.</Empty> : (
            <table className="t"><tbody>{data.restrictions.map((r: any) => {
              const expired = r.ended_at || (r.valid_to && r.valid_to < (meta?.today ?? ''));
              return (
                <tr key={r.id}><td><strong>{r.operational_text}</strong><div className="tiny muted">{KINDS[r.kind]}{r.valid_from ? ` · from ${fmtDate(r.valid_from)}` : ''}{r.valid_to ? ` · until ${fmtDate(r.valid_to)}` : ' · no end date'}</div>
                  {r.confidential_reason && <div className="tiny" style={{ color: 'var(--bad)' }}>Confidential: {r.confidential_reason}</div>}</td>
                  <td>{expired ? <span className="pill">{r.ended_at ? 'Ended' : 'Expired'}</span> : <span className="pill warn">Active</span>}</td>
                  <td>{data.can.restrictions && !expired && <button className="btn small" onClick={() => endRestriction(r.id)}>End</button>}</td></tr>
              );
            })}</tbody></table>
          )}
        </div>
      </div>
      {data.pattern.length > 0 && <div className="card"><h2>Fixed working pattern</h2><p>{data.pattern.map((p: any) => `${WEEKDAYS[p.weekday - 1]} ${p.start_time}–${p.end_time}`).join(' · ')}</p></div>}
      <div className="card">
        <h2>Upcoming shifts</h2>
        {data.upcoming.length === 0 ? <Empty>No upcoming shifts.</Empty> : <table className="t"><thead><tr><th>Date</th><th>Home</th><th>Shift</th><th>Role</th><th>Status</th></tr></thead><tbody>
          {data.upcoming.map((s: any) => <tr key={s.id}><td>{fmtDate(s.date)}</td><td>{s.locationName}</td><td>{s.shiftName} {s.start}–{s.end}</td><td>{s.roleGroupName}{s.coveringLabel ? ` (${s.coveringLabel})` : ''}</td><td><span className={`pill ${s.status === 'published' ? 'ok' : 'draft'}`}>{s.status === 'published' ? 'Published' : 'Draft'}</span></td></tr>)}
        </tbody></table>}
      </div>
      {data.absences.length > 0 && <div className="card"><h2>Absences</h2><table className="t"><tbody>{data.absences.map((a: any) => <tr key={a.id}><td>Sickness</td><td>{fmtDate(a.start_date)} – {a.end_date ? fmtDate(a.end_date) : 'open'}</td><td className="small muted">Recorded by {a.recorded_by}</td></tr>)}</tbody></table></div>}
      {grant && <GrantModal emp={e} live={live} onClose={() => setGrant(false)} onDone={() => { setGrant(false); reload(); toast('Home authorisation granted and recorded.', 'ok'); }} />}
      {withdraw && <WithdrawModal auth={withdraw} name={e.name} onClose={() => setWithdraw(null)} onDone={() => { setWithdraw(null); reload(); toast('Authorisation withdrawn.', 'ok'); }} />}
      {restr && <RestrictionModal emp={e} onClose={() => setRestr(false)} onDone={() => { setRestr(false); reload(); toast('Restriction added.', 'ok'); }} />}
    </>
  );
}

function GrantModal({ emp, live, onClose, onDone }: any) {
  const { homes, can } = useApp();
  const options = homes.filter((h) => !live.some((l: any) => l.location_id === h.id) && can('crosshome.authorise', h.id));
  const [loc, setLoc] = useState<string | number>(options[0]?.id ?? '');
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const save = async () => { try { await post(`/employees/${emp.id}/location-auth`, { locationId: Number(loc), reason }); onDone(); } catch (e) { setErr(e); } };
  return (
    <Modal title={`Authorise ${emp.name} at another home`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!loc || reason.trim().length < 3} onClick={save}>Authorise</button></>}>
      <ErrorBox error={err} />
      {options.length === 0 ? <p>There are no other homes you can authorise them for.</p> : <>
        <label className="field">Home<select value={loc} onChange={(e) => setLoc(e.target.value)}>{options.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</select></label>
        <label className="field">Reason<input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Agreed with both Home Managers to cover nights" /></label>
      </>}
    </Modal>
  );
}
function WithdrawModal({ auth, name, onClose, onDone }: any) {
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const save = async () => { try { await post(`/location-auth/${auth.id}/withdraw`, { reason }); onDone(); } catch (e) { setErr(e); } };
  return (
    <Modal title={`Withdraw ${name} from ${auth.location}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn danger" disabled={reason.trim().length < 3} onClick={save}>Withdraw</button></>}>
      <ErrorBox error={err} />
      <p className="small">Existing shifts are not removed automatically; they will show a warning on the rota so you can reallocate them.</p>
      <label className="field">Reason<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
    </Modal>
  );
}
function RestrictionModal({ emp, onClose, onDone }: any) {
  const { meta } = useApp();
  const [f, setF] = useState<any>({ kind: 'no_nights', operationalText: '', confidentialReason: '', validFrom: '', validTo: '', days: [] as number[], maxHours: 24, from: '07:00', to: '19:00', roleGroup: 'SENIOR', duty: '' });
  const [err, setErr] = useState<unknown>(null);
  const params = () => {
    switch (f.kind) {
      case 'no_days': return { days: f.days };
      case 'max_hours': return { max_minutes_week: Math.round(Number(f.maxHours) * 60) };
      case 'time_window': return { earliest: f.from, latest: f.to };
      case 'no_role': return { role_group: f.roleGroup };
      case 'no_duty': return { duty: f.duty };
      default: return {};
    }
  };
  const save = async () => {
    try { await post(`/employees/${emp.id}/restrictions`, { kind: f.kind, params: params(), operationalText: f.operationalText, confidentialReason: f.confidentialReason || undefined, validFrom: f.validFrom || null, validTo: f.validTo || null }); onDone(); } catch (e) { setErr(e); }
  };
  return (
    <Modal title={`Add a working restriction for ${emp.name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={f.operationalText.trim().length < 3} onClick={save}>Add restriction</button></>}>
      <ErrorBox error={err} />
      <div className="form-grid">
        <label className="field">Type<select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        {f.kind === 'max_hours' && <label className="field">Max hours a week<input type="number" value={f.maxHours} onChange={(e) => setF({ ...f, maxHours: e.target.value })} /></label>}
        {f.kind === 'time_window' && <><label className="field">From<input type="time" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label><label className="field">To<input type="time" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label></>}
        {f.kind === 'no_role' && <label className="field">Role<select value={f.roleGroup} onChange={(e) => setF({ ...f, roleGroup: e.target.value })}>{meta?.roleGroups.map((r) => <option key={r.code} value={r.code}>{r.name}</option>)}</select></label>}
        {f.kind === 'no_duty' && <label className="field">Duty<input value={f.duty} onChange={(e) => setF({ ...f, duty: e.target.value })} placeholder="e.g. Medication administration" /></label>}
      </div>
      {f.kind === 'no_days' && <div className="row" style={{ margin: '8px 0' }}>{WEEKDAYS.map((d, i) => <label key={d} className="row small"><input type="checkbox" checked={f.days.includes(i + 1)} onChange={(e) => setF({ ...f, days: e.target.checked ? [...f.days, i + 1] : f.days.filter((x: number) => x !== i + 1) })} />{d}</label>)}</div>}
      <label className="field">What managers see<input value={f.operationalText} onChange={(e) => setF({ ...f, operationalText: e.target.value })} placeholder="e.g. No night shifts" /></label>
      <label className="field">Confidential reason (HR only, optional)<input value={f.confidentialReason} onChange={(e) => setF({ ...f, confidentialReason: e.target.value })} /></label>
      <div className="form-grid"><label className="field">Starts<input type="date" value={f.validFrom} onChange={(e) => setF({ ...f, validFrom: e.target.value })} /></label><label className="field">Ends (blank = no end)<input type="date" value={f.validTo} onChange={(e) => setF({ ...f, validTo: e.target.value })} /></label></div>
    </Modal>
  );
}
