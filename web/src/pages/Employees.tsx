import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, post } from '../api';
import { useApp } from '../app-context';
import { fmtDate, hm } from '../format';
import { HomeSwitch } from '../components/Layout';
import { Empty, ErrorBox, Loading, Modal, useLoad } from '../components/ui';

export const STATUS: Record<string, [string, string]> = { active: ['Active', 'ok'], not_working: ['Temporarily not working', 'warn'], left: ['Left', ''] };
export const SIGN_IN: Record<string, [string, string]> = { active: ['Sign-in active', 'ok'], pending: ['Sign-in not set up yet', 'warn'], closed: ['Sign-in closed', ''], none: ['No sign-in', ''] };

export function StatusPill({ status, endDate, today }: { status: string; endDate?: string | null; today?: string }) {
  if (status !== 'left' && endDate && today && endDate >= today) return <span className="pill warn">Leaving {fmtDate(endDate)}</span>;
  const [label, cls] = STATUS[status] ?? [status, ''];
  return <span className={`pill ${cls}`}>{label}</span>;
}

export function EmployeesPage() {
  const { home, can, meta } = useApp();
  const nav = useNavigate();
  const [all, setAll] = useState(false);
  const [status, setStatus] = useState('current');
  const [filter, setFilter] = useState('');
  const [adding, setAdding] = useState(false);
  const { data, error } = useLoad(() => api<any[]>(`/people?status=${status}${all || !home ? '' : `&location=${home}`}`), [home, all, status]);
  const rows = (data ?? []).filter((e) => !filter || `${e.name} ${e.preferred_name ?? ''} ${e.job_title} ${e.employee_no} ${e.department}`.toLowerCase().includes(filter.toLowerCase()));
  return (
    <>
      <div className="page-head"><div><h1>Employees</h1><p>One record per person across all homes. Fictional test employees only.</p></div>
        <div className="row">{can('employee.manage') && <button className="btn primary" onClick={() => setAdding(true)}>+ Add employee</button>}<HomeSwitch /></div></div>
      <div className="rota-toolbar">
        <input placeholder="Search by name, job, department or number" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ width: 300 }} aria-label="Search staff" />
        <select aria-label="Employment status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="current">Current staff</option><option value="active">Active</option><option value="not_working">Temporarily not working</option><option value="left">Left</option><option value="all">Everyone</option>
        </select>
        <label className="row small"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> All homes I can see</label>
        <span className="muted small">{rows.length} people</span>
      </div>
      <ErrorBox error={error} />
      {!data ? <Loading /> : rows.length === 0 ? <Empty>No staff match.</Empty> : (
        <div className="card table-wrap"><table className="t"><thead><tr><th>Name</th><th>Job</th><th>Base home</th><th>Contract</th><th>Status</th><th>Authorised homes</th><th>Can also cover</th><th>Restrictions</th></tr></thead><tbody>
          {rows.map((e) => (
            <tr key={e.id}><td><Link to={`/employees/${e.id}`}><strong>{e.name}</strong></Link>{e.preferred_name && <span className="small muted"> ({e.preferred_name})</span>}<div className="tiny muted">{e.employee_no}</div></td>
              <td className="small">{e.job_title}<div className="tiny muted">{e.department}</div></td><td className="small">{e.base_home}</td>
              <td className="small">{e.contract_type === 'bank' ? 'Bank (no fixed hours)' : `${hm(e.contracted_minutes_week)} a week`}</td>
              <td><StatusPill status={e.employment_status} endDate={e.end_date} today={meta?.today} />{e.start_date > (meta?.today ?? '') && <div><span className="pill info">Starts {fmtDate(e.start_date)}</span></div>}</td>
              <td className="small">{e.homes.join(', ')}</td><td className="small">{e.authorised_roles.join(', ') || <span className="muted">–</span>}</td>
              <td className="small">{e.restrictions.length ? e.restrictions.map((r: any, i: number) => <div key={i}><span className="pill warn">{r.text}{r.validTo ? ` (until ${fmtDate(r.validTo)})` : ''}</span></div>) : <span className="muted">–</span>}</td></tr>
          ))}
        </tbody></table></div>
      )}
      {adding && <AddEmployeeModal onClose={() => setAdding(false)} onDone={(id) => nav(`/employees/${id}`)} />}
    </>
  );
}

function AddEmployeeModal({ onClose, onDone }: { onClose: () => void; onDone: (id: number) => void }) {
  const { home, meta, toast, can } = useApp();
  const opts = useLoad(() => api<any>('/people/form-options'), []);
  const [f, setF] = useState<any>({ firstName: '', lastName: '', preferredName: '', email: '', phone: '', baseLocationId: home ?? '', jobRoleId: '', contractType: 'contracted', hours: '', startDate: meta?.today ?? '' });
  const [err, setErr] = useState<unknown>(null);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setErr(null);
    try {
      const r = await post<{ id: number; employeeNo: string }>('/people', {
        firstName: f.firstName, lastName: f.lastName, preferredName: f.preferredName || null, email: f.email, phone: f.phone || null,
        baseLocationId: Number(f.baseLocationId), jobRoleId: Number(f.jobRoleId), contractType: f.contractType,
        contractedMinutesWeek: f.contractType === 'bank' ? 0 : Math.round(Number(f.hours || 0) * 60), startDate: f.startDate,
      });
      toast(`Employee ${r.employeeNo} added.`, 'ok');
      onDone(r.id);
    } catch (e) { setErr(e); }
  };
  const ok = f.firstName.trim() && f.lastName.trim() && f.email.trim() && f.baseLocationId && f.jobRoleId && f.startDate && (f.contractType === 'bank' || Number(f.hours) > 0);
  return (
    <Modal wide title="Add an employee" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!ok} onClick={save}>Add employee</button></>}>
      <div className="alert warn small">{opts.data?.fictionalRules ?? 'Fictional people only.'}</div>
      <ErrorBox error={err} />
      {!opts.data ? <Loading /> : <>
        <div className="form-grid">
          <label className="field">First name<input value={f.firstName} onChange={set('firstName')} /></label>
          <label className="field">Last name<input value={f.lastName} onChange={set('lastName')} /></label>
          <label className="field">Preferred name (optional)<input value={f.preferredName} onChange={set('preferredName')} /></label>
          <label className="field">Work email (their sign-in)<input type="email" value={f.email} onChange={set('email')} placeholder="name@example.test" /></label>
          <label className="field">Mobile phone<input value={f.phone} onChange={set('phone')} placeholder="07700 900123" /></label>
          <label className="field">Start date<input type="date" value={f.startDate} onChange={set('startDate')} /></label>
        </div>
        <div className="form-grid" style={{ marginTop: 8 }}>
          <label className="field">Base home<select value={f.baseLocationId} onChange={set('baseLocationId')}><option value="">Choose…</option>{opts.data.homes.filter((h: any) => can('employee.manage', h.id)).map((h: any) => <option key={h.id} value={h.id}>{h.name}</option>)}</select></label>
          <label className="field">Job role<select value={f.jobRoleId} onChange={set('jobRoleId')}><option value="">Choose…</option>{opts.data.jobRoles.map((j: any) => <option key={j.id} value={j.id}>{j.name} ({j.department})</option>)}</select></label>
          <label className="field">Contract<select value={f.contractType} onChange={set('contractType')}><option value="contracted">Contracted hours</option><option value="bank">Bank (no contracted hours)</option></select></label>
          {f.contractType === 'contracted' && <label className="field">Contracted hours a week<input type="number" min={0} step={0.5} value={f.hours} onChange={set('hours')} /></label>}
        </div>
        <p className="tiny muted" style={{ marginTop: 8 }}>They are authorised at their base home straight away. Other homes, extra roles, availability and a Staff App sign-in are added from their profile.</p>
      </>}
    </Modal>
  );
}
