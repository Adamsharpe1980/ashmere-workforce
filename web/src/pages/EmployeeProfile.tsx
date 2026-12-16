import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api, post, put } from '../api';
import { useApp } from '../app-context';
import { fmtDate, fmtDateTime, hm } from '../format';
import { Empty, ErrorBox, Loading, Modal, useLoad } from '../components/ui';
import { GrantModal, KINDS, RestrictionModal, WEEKDAYS, WithdrawModal } from './EmployeeModals';
import { STATUS, StatusPill } from './Employees';
import { AbsenceTable, RecordAbsenceModal } from './hr/Absence';
import { EmployeeTrainingTab } from './hr/Training';
import { EmployeeChecksTab, EmployeeReviewsTab } from './hr/People';

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const ACCESS: Record<string, string> = { employee: 'Employee, managers and HR', managers: 'Managers and HR', hr: 'HR only' };
const HISTORY_TYPE: Record<string, string> = { started: 'Started', job: 'Job role', base_home: 'Base home', hours: 'Hours', contract: 'Contract', status: 'Status', left: 'Leaving', returned: 'Returned' };
export const LEAVE_STATUS: Record<string, [string, string]> = { requested: ['Waiting for a decision', 'warn'], approved: ['Approved', 'ok'], declined: ['Declined', 'bad'], cancelled: ['Cancelled', ''], cancellation_requested: ['Approved: cancellation asked', 'info'] };

const TABS: [string, string][] = [['overview', 'Overview'], ['personal', 'Personal & contacts'], ['availability', 'Availability & pattern'], ['holiday', 'Holiday'], ['absence', 'Absence'], ['training', 'Training'], ['reviews', 'Probation & reviews'], ['checks', 'Checks & starter'], ['documents', 'Documents'], ['access', 'Sign-in & access'], ['history', 'History']];

export function EmployeePage() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'overview';
  const { meta, can } = useApp();
  const { data, error, reload } = useLoad(() => api<any>(`/people/${id}`), [id]);
  const [dialog, setDialog] = useState<string | null>(null);
  if (error) return <><div className="small"><Link to="/employees">← Employees</Link></div><ErrorBox error={error} /></>;
  if (!data) return <Loading />;
  const e = data.employee;
  const visible = TABS.filter(([k]) => k === 'overview' || k === 'availability' || k === 'history'
    || (k === 'personal' && data.personal) || (k === 'holiday' && data.leave) || (k === 'absence' && (can('absence.view') || can('absence.record'))) || (k === 'training' && can('training.view')) || (k === 'reviews' && can('review.view')) || (k === 'checks' && (can('compliance.view') || can('employee.view'))) || (k === 'documents' && data.documents) || (k === 'access' && data.can.access));
  const done = () => { setDialog(null); reload(); };
  return (
    <>
      <div className="page-head">
        <div>
          <div className="small"><Link to="/employees">← Employees</Link></div>
          <h1>{e.name}{e.preferredName && <span className="muted" style={{ fontWeight: 400 }}> ({e.preferredName})</span>}</h1>
          <p>{e.jobTitle} · based at {e.baseHome} · {e.contractType === 'bank' ? 'Bank' : `${hm(e.contractedMinutesWeek)} contracted a week`} · {e.employeeNo} <StatusPill status={e.status} endDate={e.endDate} today={meta?.today} /></p>
        </div>
        {data.can.manage && <div className="row"><button className="btn" onClick={() => setDialog('employment')}>Change job or contract</button><button className="btn" onClick={() => setDialog('status')}>Change status</button></div>}
      </div>
      <div className="tabs" role="tablist">{visible.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setParams({ tab: k })}>{l}</button>)}</div>
      {tab === 'overview' && <Overview data={data} reload={reload} />}
      {tab === 'personal' && data.personal && <Personal data={data} reload={reload} />}
      {tab === 'availability' && <AvailabilityTab data={data} reload={reload} />}
      {tab === 'holiday' && data.leave && <HolidayTab data={data} reload={reload} />}
      {tab === 'absence' && <AbsenceTab employee={e} />}
      {tab === 'training' && <EmployeeTrainingTab employeeId={e.id} name={e.name} />}
      {tab === 'reviews' && <EmployeeReviewsTab employeeId={e.id} name={e.name} />}
      {tab === 'checks' && <EmployeeChecksTab employeeId={e.id} name={e.name} />}
      {tab === 'documents' && data.documents && <DocumentsTab data={data} reload={reload} />}
      {tab === 'access' && data.can.access && <AccessTab data={data} reload={reload} />}
      {tab === 'history' && <HistoryTab data={data} />}
      {dialog === 'employment' && <EmploymentModal data={data} onClose={() => setDialog(null)} onDone={done} />}
      {dialog === 'status' && <StatusModal data={data} onClose={() => setDialog(null)} onDone={done} />}
    </>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return <tr><th style={{ width: 200, textAlign: 'left', fontWeight: 600 }} className="small">{k}</th><td className="small">{v ?? <span className="muted">–</span>}</td></tr>;
}

// ------------------------------------------------------------------------------------------ overview
function Overview({ data, reload }: { data: any; reload: () => void }) {
  const { meta, toast } = useApp();
  const e = data.employee;
  const [grant, setGrant] = useState(false);
  const [restr, setRestr] = useState(false);
  const [withdraw, setWithdraw] = useState<any>(null);
  const [addRole, setAddRole] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const live = data.homes.filter((h: any) => !h.withdrawn_at);
  const endRestriction = async (rid: number) => { try { await post(`/restrictions/${rid}/end`, {}); toast('Restriction ended.', 'ok'); reload(); } catch (x) { setErr(x); } };
  const withdrawRole = async (r: any) => {
    try { await post(`/authorised-roles/${r.id}/withdraw`, { reason: 'Withdrawn from the employee profile' }); toast('Extra role withdrawn.', 'ok'); reload(); } catch (x) { setErr(x); }
  };
  return (
    <>
      <ErrorBox error={err} />
      <div className="grid2">
        <div className="card">
          <h2>Employment</h2>
          <table className="t" style={{ marginTop: 6 }}><tbody>
            <Row k="Employee number" v={e.employeeNo} />
            <Row k="Job role" v={`${e.jobTitle} (${e.department})`} />
            <Row k="Base home" v={e.baseHome} />
            <Row k="Contract" v={e.contractType === 'bank' ? 'Bank (no contracted hours)' : `${hm(e.contractedMinutesWeek)} a week`} />
            <Row k="Start date" v={<>{fmtDate(e.startDate, { year: true })}{e.startDate > (meta?.today ?? '') && <span className="pill info" style={{ marginLeft: 6 }}>Not started yet</span>}</>} />
            <Row k="Status" v={<><StatusPill status={e.status} endDate={e.endDate} today={meta?.today} />{e.endDate && <span className="small"> Last working day {fmtDate(e.endDate, { year: true })}</span>}</>} />
            <Row k="Work email" v={e.workEmail} />
            <Row k="Mobile" v={e.phone} />
          </tbody></table>
        </div>
        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between' }}><h2>Homes they can work at</h2>{data.can.authorise && <button className="btn small" onClick={() => setGrant(true)}>Authorise another home</button>}</div>
          <table className="t" style={{ marginTop: 8 }}><thead><tr><th>Home</th><th>Authorised</th><th>Status</th><th /></tr></thead><tbody>
            {data.homes.map((h: any) => (
              <tr key={h.id}><td><strong>{h.location}</strong></td><td className="small">{fmtDateTime(h.granted_at)} by {h.granted_by_name}{h.reason ? <div className="tiny muted">“{h.reason}”</div> : null}</td>
                <td>{h.withdrawn_at ? <span className="pill">Withdrawn {fmtDate(h.withdrawn_at)} by {h.withdrawn_by_name}</span> : <span className="pill ok">Authorised</span>}</td>
                <td>{data.can.authorise && !h.withdrawn_at && h.location_id !== e.baseLocationId && <button className="btn small danger" onClick={() => setWithdraw(h)}>Withdraw</button>}</td></tr>
            ))}
          </tbody></table>
          <div className="row" style={{ justifyContent: 'space-between', marginTop: 14 }}><h3>Extra roles they are authorised to cover</h3>{data.can.manage && <button className="btn small" onClick={() => setAddRole(true)}>Add</button>}</div>
          {data.roles.filter((r: any) => !r.withdrawn_at).length === 0 ? <p className="small muted">None. They work as {e.jobTitle}.</p>
            : <ul>{data.roles.filter((r: any) => !r.withdrawn_at).map((r: any) => <li key={r.id}>{r.label}{r.note ? <span className="muted small"> ({r.note})</span> : null} {data.can.manage && <button className="btn small ghost" onClick={() => withdrawRole(r)}>Withdraw</button>}</li>)}</ul>}
        </div>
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
      <div className="card">
        <h2>Upcoming shifts</h2>
        {data.upcoming.length === 0 ? <Empty>No upcoming shifts.</Empty> : <table className="t"><thead><tr><th>Date</th><th>Home</th><th>Shift</th><th>Role</th><th>Status</th></tr></thead><tbody>
          {data.upcoming.map((s: any) => <tr key={s.id}><td>{fmtDate(s.date)}</td><td>{s.locationName}</td><td>{s.shiftName} {s.start}–{s.end}</td><td>{s.roleGroupName}{s.coveringLabel ? ` (${s.coveringLabel})` : ''}</td><td><span className={`pill ${s.status === 'published' ? 'ok' : 'draft'}`}>{s.status === 'published' ? 'Published' : 'Draft'}</span></td></tr>)}
        </tbody></table>}
      </div>
      {data.absences?.length > 0 && <div className="card"><h2>Sickness absence</h2><table className="t"><tbody>{data.absences.map((a: any) => <tr key={a.id}><td>Sickness</td><td>{fmtDate(a.start_date)} – {fmtDate(a.end_date)}</td><td className="small muted">Recorded by {a.recorded_by}</td></tr>)}</tbody></table></div>}
      {grant && <GrantModal emp={e} live={live} onClose={() => setGrant(false)} onDone={() => { setGrant(false); reload(); toast('Home authorisation granted and recorded.', 'ok'); }} />}
      {withdraw && <WithdrawModal auth={withdraw} name={e.name} onClose={() => setWithdraw(null)} onDone={() => { setWithdraw(null); reload(); toast('Authorisation withdrawn.', 'ok'); }} />}
      {restr && <RestrictionModal emp={e} onClose={() => setRestr(false)} onDone={() => { setRestr(false); reload(); toast('Restriction added.', 'ok'); }} />}
      {addRole && <AddRoleModal emp={e} onClose={() => setAddRole(false)} onDone={() => { setAddRole(false); reload(); toast('Extra role added.', 'ok'); }} />}
    </>
  );
}

function AddRoleModal({ emp, onClose, onDone }: any) {
  const { meta } = useApp();
  const [f, setF] = useState({ roleGroup: 'SENIOR', label: 'Senior cover', reason: '' });
  const [err, setErr] = useState<unknown>(null);
  const save = async () => { try { await post(`/people/${emp.id}/authorised-roles`, f); onDone(); } catch (e) { setErr(e); } };
  return (
    <Modal title={`Let ${emp.name} cover another role`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={f.reason.trim().length < 3} onClick={save}>Add</button></>}>
      <ErrorBox error={err} />
      <label className="field">Role<select value={f.roleGroup} onChange={(e) => setF({ ...f, roleGroup: e.target.value, label: `${meta?.roleGroups.find((r) => r.code === e.target.value)?.name} cover` })}>{meta?.roleGroups.map((r) => <option key={r.code} value={r.code}>{r.name}</option>)}</select></label>
      <label className="field">Label shown on the rota<input value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} /></label>
      <label className="field">Reason<input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="e.g. Completed senior induction" /></label>
    </Modal>
  );
}

function EmploymentModal({ data, onClose, onDone }: any) {
  const { meta, toast } = useApp();
  const e = data.employee;
  const opts = useLoad(() => api<any>('/people/form-options'), []);
  const [f, setF] = useState<any>({ firstName: e.firstName, lastName: e.lastName, email: e.workEmail ?? '', jobRoleId: e.jobRoleId, baseLocationId: e.baseLocationId, contractType: e.contractType,
    hours: e.contractedMinutesWeek / 60, startDate: e.startDate, effectiveDate: meta?.today ?? '', reason: '' });
  const [err, setErr] = useState<unknown>(null);
  const set = (k: string) => (ev: any) => setF({ ...f, [k]: ev.target.value });
  const save = async () => {
    try {
      const r = await put<any>(`/people/${e.id}/employment`, { firstName: f.firstName, lastName: f.lastName, email: f.email, jobRoleId: Number(f.jobRoleId), baseLocationId: Number(f.baseLocationId),
        contractType: f.contractType, contractedMinutesWeek: f.contractType === 'bank' ? 0 : Math.round(Number(f.hours) * 60), startDate: f.startDate, effectiveDate: f.effectiveDate, reason: f.reason });
      toast(r.changed.length ? `Saved: ${r.changed.join(', ')}.` : 'Nothing changed.', 'ok');
      onDone();
    } catch (x) { setErr(x); }
  };
  return (
    <Modal wide title={`Change job or contract: ${e.name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={f.reason.trim().length < 3} onClick={save}>Save changes</button></>}>
      <ErrorBox error={err} />
      {!opts.data ? <Loading /> : <>
        <div className="form-grid">
          <label className="field">First name<input value={f.firstName} onChange={set('firstName')} /></label>
          <label className="field">Last name<input value={f.lastName} onChange={set('lastName')} /></label>
          <label className="field">Work email (their sign-in)<input value={f.email} onChange={set('email')} /></label>
          <label className="field">Job role<select value={f.jobRoleId} onChange={set('jobRoleId')}>{opts.data.jobRoles.map((j: any) => <option key={j.id} value={j.id}>{j.name} ({j.department})</option>)}</select></label>
          <label className="field">Base home<select value={f.baseLocationId} onChange={set('baseLocationId')}>{opts.data.homes.map((h: any) => <option key={h.id} value={h.id}>{h.name}</option>)}</select></label>
          <label className="field">Contract<select value={f.contractType} onChange={set('contractType')}><option value="contracted">Contracted hours</option><option value="bank">Bank (no contracted hours)</option></select></label>
          {f.contractType === 'contracted' && <label className="field">Contracted hours a week<input type="number" step={0.5} min={0} value={f.hours} onChange={set('hours')} /></label>}
          <label className="field">Start date<input type="date" value={f.startDate} onChange={set('startDate')} /></label>
        </div>
        <div className="form-grid" style={{ marginTop: 8 }}>
          <label className="field">Change takes effect<input type="date" value={f.effectiveDate} onChange={set('effectiveDate')} /></label>
          <label className="field" style={{ gridColumn: 'span 2' }}>Reason (kept in their employment history)<input value={f.reason} onChange={set('reason')} /></label>
        </div>
        <p className="tiny muted">Existing rota shifts are not changed. The rota checks the new details the next time someone is placed on a shift.</p>
      </>}
    </Modal>
  );
}

function StatusModal({ data, onClose, onDone }: any) {
  const { meta, toast } = useApp();
  const e = data.employee;
  const [f, setF] = useState({ status: e.status === 'active' && !e.endDate ? 'left' : 'active', effectiveDate: meta?.today ?? '', reason: '' });
  const [err, setErr] = useState<unknown>(null);
  const save = async () => { try { const r = await post<any>(`/people/${e.id}/status`, f); toast(`Status updated.${r.vacated ? ` ${r.vacated} future shift(s) are now vacant.` : ''}`, 'ok'); onDone(); } catch (x) { setErr(x); } };
  return (
    <Modal title={`Change status: ${e.name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={f.reason.trim().length < 3} onClick={save}>Save</button></>}>
      <ErrorBox error={err} />
      <p className="small">Now: <StatusPill status={e.status} endDate={e.endDate} today={meta?.today} /></p>
      <label className="field">New status<select value={f.status} onChange={(ev) => setF({ ...f, status: ev.target.value })}>
        <option value="active">{e.status === 'active' && e.endDate ? 'Cancel the leaving date' : STATUS.active[0]}</option><option value="not_working">{STATUS.not_working[0]}</option><option value="left">Leaving / left</option></select></label>
      <label className="field">{f.status === 'left' ? 'Last working day' : 'From'}<input type="date" value={f.effectiveDate} onChange={(ev) => setF({ ...f, effectiveDate: ev.target.value })} /></label>
      <label className="field">Reason<input value={f.reason} onChange={(ev) => setF({ ...f, reason: ev.target.value })} /></label>
      <p className="tiny muted">{f.status === 'left' ? 'Shifts after the last working day become vacant now. Once that day has passed their status becomes Left and their sign-in closes.'
        : f.status === 'not_working' ? 'Shifts from this date become vacant, and the rota will not let them be placed on shifts until they are set back to Active.' : 'They can be placed on shifts again. A closed sign-in must be set up again from Sign-in & access.'}</p>
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------ personal
export function ContactForm({ initial, onSave, onCancel, rules }: { initial: any; onSave: (v: any) => Promise<void>; onCancel: () => void; rules?: string }) {
  const [f, setF] = useState<any>({ preferredName: initial.preferredName ?? '', phone: initial.phone ?? '', personalEmail: initial.personalEmail ?? '', addressLine1: initial.addressLine1 ?? '', addressLine2: initial.addressLine2 ?? '', town: initial.town ?? '', postcode: initial.postcode ?? '' });
  const [err, setErr] = useState<unknown>(null);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  return (
    <div>
      {rules && <div className="alert warn small">{rules}</div>}
      <ErrorBox error={err} />
      <div className="form-grid">
        <label className="field">Preferred name<input value={f.preferredName} onChange={set('preferredName')} /></label>
        <label className="field">Mobile phone<input value={f.phone} onChange={set('phone')} inputMode="tel" /></label>
        <label className="field">Personal email<input value={f.personalEmail} onChange={set('personalEmail')} inputMode="email" /></label>
        <label className="field">Address line 1<input value={f.addressLine1} onChange={set('addressLine1')} /></label>
        <label className="field">Address line 2<input value={f.addressLine2} onChange={set('addressLine2')} /></label>
        <label className="field">Town<input value={f.town} onChange={set('town')} /></label>
        <label className="field">Postcode<input value={f.postcode} onChange={set('postcode')} /></label>
      </div>
      <div className="row" style={{ marginTop: 10 }}><button className="btn primary" onClick={async () => { setErr(null); try { await onSave(f); } catch (e) { setErr(e); } }}>Save details</button><button className="btn" onClick={onCancel}>Cancel</button></div>
    </div>
  );
}

export function EmergencyForm({ initial, onSave, onCancel }: { initial: any[]; onSave: (v: any[]) => Promise<void>; onCancel: () => void }) {
  const [list, setList] = useState<any[]>(initial.length ? initial.map((c) => ({ ...c, altPhone: c.altPhone ?? '' })) : [{ name: '', relationship: '', phone: '', altPhone: '' }]);
  const [err, setErr] = useState<unknown>(null);
  const upd = (i: number, k: string, v: string) => setList(list.map((c, j) => (j === i ? { ...c, [k]: v } : c)));
  return (
    <div>
      <ErrorBox error={err} />
      {list.map((c, i) => (
        <div key={i} className="form-grid" style={{ marginBottom: 8 }}>
          <label className="field">Name<input value={c.name} onChange={(e) => upd(i, 'name', e.target.value)} aria-label={`Emergency contact ${i + 1} name`} /></label>
          <label className="field">Relationship<input value={c.relationship} onChange={(e) => upd(i, 'relationship', e.target.value)} /></label>
          <label className="field">Phone<input value={c.phone} onChange={(e) => upd(i, 'phone', e.target.value)} inputMode="tel" aria-label={`Emergency contact ${i + 1} phone`} /></label>
          <label className="field">Other phone<input value={c.altPhone} onChange={(e) => upd(i, 'altPhone', e.target.value)} inputMode="tel" /></label>
          <div className="field"><span>&nbsp;</span><button className="btn small" onClick={() => setList(list.filter((_, j) => j !== i))}>Remove</button></div>
        </div>
      ))}
      <div className="row">
        {list.length < 3 && <button className="btn small" onClick={() => setList([...list, { name: '', relationship: '', phone: '', altPhone: '' }])}>+ Add another contact</button>}
        <button className="btn primary" onClick={async () => { setErr(null); try { await onSave(list.filter((c) => c.name.trim() || c.phone.trim()).map((c) => ({ ...c, altPhone: c.altPhone || null }))); } catch (e) { setErr(e); } }}>Save contacts</button>
        <button className="btn" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function Personal({ data, reload }: { data: any; reload: () => void }) {
  const { toast } = useApp();
  const opts = useLoad(() => api<any>('/people/form-options'), []);
  const [editing, setEditing] = useState<string | null>(null);
  const e = data.employee, p = data.personal;
  return (
    <div className="grid2">
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}><h2>Contact details</h2>{data.can.edit && editing !== 'contact' && <button className="btn small" onClick={() => setEditing('contact')}>Edit</button>}</div>
        {editing === 'contact' ? <ContactForm rules={opts.data?.fictionalRules} initial={{ ...p, preferredName: e.preferredName, phone: e.phone }} onCancel={() => setEditing(null)}
          onSave={async (v) => { await put(`/people/${e.id}/contact`, v); toast('Contact details saved.', 'ok'); setEditing(null); reload(); }} /> : (
          <table className="t" style={{ marginTop: 6 }}><tbody>
            <Row k="Preferred name" v={e.preferredName} />
            <Row k="Work email" v={e.workEmail} />
            <Row k="Mobile" v={e.phone} />
            <Row k="Personal email" v={p.personalEmail} />
            <Row k="Home address" v={[p.addressLine1, p.addressLine2, p.town, p.postcode].filter(Boolean).join(', ') || null} />
          </tbody></table>
        )}
        <p className="tiny muted" style={{ marginTop: 8 }}>Visible to people allowed to see personal details. Staff can update these themselves in the Staff App.</p>
      </div>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}><h2>Emergency contacts</h2>{data.can.edit && editing !== 'emergency' && <button className="btn small" onClick={() => setEditing('emergency')}>Edit</button>}</div>
        {editing === 'emergency' ? <EmergencyForm initial={p.emergencyContacts} onCancel={() => setEditing(null)} onSave={async (v) => { await put(`/people/${e.id}/emergency-contacts`, { contacts: v }); toast('Emergency contacts saved.', 'ok'); setEditing(null); reload(); }} />
          : p.emergencyContacts.length === 0 ? <Empty>No emergency contact recorded.</Empty> : (
            <table className="t"><thead><tr><th>Name</th><th>Relationship</th><th>Phone</th></tr></thead><tbody>
              {p.emergencyContacts.map((c: any, i: number) => <tr key={i}><td><strong>{c.name}</strong></td><td>{c.relationship}</td><td>{c.phone}{c.altPhone ? <div className="tiny muted">{c.altPhone}</div> : null}</td></tr>)}
            </tbody></table>
          )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------ availability and pattern
export const AV_LABEL: Record<string, string> = { available: 'Available', unavailable: 'Not available', limited: 'Only some hours' };

export function AvailabilityForm({ initial, onSave, onCancel }: { initial: any[]; onSave: (days: any[]) => Promise<void>; onCancel?: () => void }) {
  const [days, setDays] = useState(DAY_NAMES.map((_, i) => {
    const a = initial.find((x) => x.weekday === i + 1);
    return { weekday: i + 1, state: a?.state ?? 'available', earliest: a?.earliest ?? '09:00', latest: a?.latest ?? '17:00', note: a?.note ?? '' };
  }));
  const [err, setErr] = useState<unknown>(null);
  const upd = (i: number, k: string, v: string) => setDays(days.map((d, j) => (j === i ? { ...d, [k]: v } : d)));
  return (
    <div>
      <ErrorBox error={err} />
      {days.map((d, i) => (
        <div key={d.weekday} className="avail-row">
          <strong>{DAY_NAMES[i]}</strong>
          <select aria-label={`${DAY_NAMES[i]} availability`} value={d.state} onChange={(e) => upd(i, 'state', e.target.value)}>
            <option value="available">Available</option><option value="limited">Only some hours</option><option value="unavailable">Not available</option>
          </select>
          {d.state === 'limited' && <span className="row"><input type="time" aria-label={`${DAY_NAMES[i]} from`} value={d.earliest} onChange={(e) => upd(i, 'earliest', e.target.value)} />to<input type="time" aria-label={`${DAY_NAMES[i]} to`} value={d.latest} onChange={(e) => upd(i, 'latest', e.target.value)} /></span>}
          {d.state !== 'available' && <input placeholder="Note (optional)" value={d.note} onChange={(e) => upd(i, 'note', e.target.value)} aria-label={`${DAY_NAMES[i]} note`} />}
        </div>
      ))}
      <div className="row" style={{ marginTop: 10 }}>
        <button className="btn primary" onClick={async () => { setErr(null); try { await onSave(days.map((d) => ({ ...d, earliest: d.state === 'limited' ? d.earliest : null, latest: d.state === 'limited' ? d.latest : null }))); } catch (e) { setErr(e); } }}>Save availability</button>
        {onCancel && <button className="btn" onClick={onCancel}>Cancel</button>}
      </div>
    </div>
  );
}

function AvailabilityTab({ data, reload }: { data: any; reload: () => void }) {
  const { toast } = useApp();
  const [edit, setEdit] = useState<string | null>(null);
  const e = data.employee;
  return (
    <div className="grid2">
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}><h2>Availability</h2>{data.can.edit && edit !== 'av' && <button className="btn small" onClick={() => setEdit('av')}>Edit</button>}</div>
        <p className="tiny muted">The days and times they have said they can work. The rota warns, and asks for a reason, if they are given a shift outside it. It never blocks.</p>
        {edit === 'av' ? <AvailabilityForm initial={data.availability} onCancel={() => setEdit(null)} onSave={async (days) => { await put(`/people/${e.id}/availability`, { days }); toast('Availability saved.', 'ok'); setEdit(null); reload(); }} /> : (
          <table className="t"><tbody>{DAY_NAMES.map((d, i) => {
            const a = data.availability.find((x: any) => x.weekday === i + 1);
            return <tr key={d}><th className="small" style={{ textAlign: 'left', width: 120 }}>{d}</th><td>{a ? <span className={`pill ${a.state === 'unavailable' ? 'bad' : 'warn'}`}>{AV_LABEL[a.state]}{a.state === 'limited' ? ` ${a.earliest}–${a.latest}` : ''}</span> : <span className="pill ok">Available</span>}{a?.note && <span className="tiny muted"> {a.note}</span>}</td></tr>;
          })}</tbody></table>
        )}
      </div>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}><h2>Usual working pattern</h2>{data.can.edit && edit !== 'pattern' && <button className="btn small" onClick={() => setEdit('pattern')}>Edit</button>}</div>
        <p className="tiny muted">Fixed days and times, for people who do not work from the shift rota (for example Maintenance). Care, kitchen and housekeeping staff work from the rota.</p>
        {edit === 'pattern' ? <PatternForm emp={e} initial={data.pattern} onCancel={() => setEdit(null)} onDone={() => { toast('Working pattern saved.', 'ok'); setEdit(null); reload(); }} />
          : data.pattern.length === 0 ? <Empty>No fixed pattern: works from the rota.</Empty> : (
            <table className="t"><tbody>{data.pattern.map((p: any) => <tr key={p.weekday}><th className="small" style={{ textAlign: 'left', width: 120 }}>{DAY_NAMES[p.weekday - 1]}</th><td>{p.start_time}–{p.end_time}{p.unpaid_break_minutes ? <span className="tiny muted"> · unpaid break {p.unpaid_break_minutes} min</span> : null}</td></tr>)}</tbody></table>
          )}
      </div>
    </div>
  );
}

function PatternForm({ emp, initial, onCancel, onDone }: any) {
  const [days, setDays] = useState(DAY_NAMES.map((_, i) => {
    const p = initial.find((x: any) => x.weekday === i + 1);
    return { weekday: i + 1, on: !!p, start: p?.start_time ?? '09:00', end: p?.end_time ?? '17:00', unpaidBreakMinutes: p?.unpaid_break_minutes ?? 30 };
  }));
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const upd = (i: number, k: string, v: any) => setDays(days.map((d, j) => (j === i ? { ...d, [k]: v } : d)));
  const save = async () => { try { await put(`/people/${emp.id}/working-pattern`, { days: days.filter((d) => d.on).map(({ on, ...d }) => ({ ...d, unpaidBreakMinutes: Number(d.unpaidBreakMinutes) })), reason }); onDone(); } catch (e) { setErr(e); } };
  return (
    <div>
      <ErrorBox error={err} />
      {days.map((d, i) => (
        <div key={d.weekday} className="avail-row">
          <label className="row"><input type="checkbox" checked={d.on} onChange={(e) => upd(i, 'on', e.target.checked)} /><strong>{DAY_NAMES[i]}</strong></label>
          {d.on && <span className="row"><input type="time" value={d.start} onChange={(e) => upd(i, 'start', e.target.value)} />to<input type="time" value={d.end} onChange={(e) => upd(i, 'end', e.target.value)} />
            <label className="row tiny">Unpaid break<input type="number" min={0} style={{ width: 70 }} value={d.unpaidBreakMinutes} onChange={(e) => upd(i, 'unpaidBreakMinutes', e.target.value)} />min</label></span>}
        </div>
      ))}
      <label className="field">Reason<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <div className="row"><button className="btn primary" disabled={reason.trim().length < 3} onClick={save}>Save pattern</button><button className="btn" onClick={onCancel}>Cancel</button></div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------ holiday
export function LeaveBalance({ leave }: { leave: any }) {
  return (
    <div className="grid3" style={{ gap: 10 }}>
      <div className="stat"><b>{leave.entitlementMinutes == null ? 'Not set' : hm(leave.entitlementMinutes)}</b><span>Entitlement this leave year</span></div>
      <div className="stat"><b>{hm(leave.approvedMinutes)}</b><span>Approved{leave.requestedMinutes ? ` (+${hm(leave.requestedMinutes)} waiting)` : ''}</span></div>
      <div className="stat"><b>{leave.remainingMinutes == null ? '–' : hm(leave.remainingMinutes)}</b><span>Remaining</span></div>
    </div>
  );
}

function HolidayTab({ data, reload }: { data: any; reload: () => void }) {
  const { toast } = useApp();
  const e = data.employee, leave = data.leave;
  const [dialog, setDialog] = useState<string | null>(null);
  const [decide, setDecide] = useState<{ r: any; approve: boolean } | null>(null);
  return (
    <>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}><h2>Holiday balance</h2>
          <div className="row">{data.can.setEntitlement && <button className="btn small" onClick={() => setDialog('ent')}>Set entitlement</button>}{data.can.approveLeave && <button className="btn small" onClick={() => setDialog('req')}>Request on their behalf</button>}</div></div>
        <p className="tiny muted">Leave year {fmtDate(leave.year.start, { year: true })} to {fmtDate(leave.year.end, { year: true })} (start date is an example setting). Entitlements are entered by HR; none are assumed.{leave.entitlementNote ? ` Note: ${leave.entitlementNote}` : ''}</p>
        <LeaveBalance leave={leave} />
      </div>
      <div className="card">
        <h2>Requests</h2>
        {leave.requests.length === 0 ? <Empty>No holiday requests.</Empty> : <LeaveTable rows={leave.requests} canDecide={data.can.approveLeave} onDecide={(r, approve) => setDecide({ r, approve })} />}
      </div>
      {dialog === 'ent' && <EntitlementModal emp={e} leave={leave} onClose={() => setDialog(null)} onDone={() => { setDialog(null); toast('Entitlement saved.', 'ok'); reload(); }} />}
      {dialog === 'req' && <RequestLeaveModal path={`/people/${e.id}/leave`} title={`Request holiday for ${e.name}`} onClose={() => setDialog(null)} onDone={() => { setDialog(null); toast('Holiday request added.', 'ok'); reload(); }} />}
      {decide && <DecideLeaveModal r={{ ...decide.r, employee: e.name }} approve={decide.approve} onClose={() => setDecide(null)} onDone={() => { setDecide(null); reload(); }} />}
    </>
  );
}

export function LeaveTable({ rows, canDecide, onDecide, showName }: { rows: any[]; canDecide: boolean; onDecide: (r: any, approve: boolean) => void; showName?: boolean }) {
  return (
    <table className="t"><thead><tr>{showName && <th>Employee</th>}<th>Dates</th><th>Hours</th><th>Status</th><th>Note</th><th /></tr></thead><tbody>
      {rows.map((r) => (
        <tr key={r.id}>
          {showName && <td><Link to={`/employees/${r.employee_id}?tab=holiday`}><strong>{r.employee}</strong></Link><div className="tiny muted">{r.job_title} · {r.base_home}</div></td>}
          <td>{fmtDate(r.start_date)}{r.end_date !== r.start_date ? ` – ${fmtDate(r.end_date, { year: true })}` : ''}{r.shifts_in_dates != null && r.status === 'requested' && <div className="tiny muted">{r.shifts_in_dates} rota shift(s) in these dates</div>}</td>
          <td>{hm(r.minutes)}</td>
          <td><span className={`pill ${LEAVE_STATUS[r.status][1]}`}>{LEAVE_STATUS[r.status][0]}</span>{r.decided_by && <div className="tiny muted">{r.decided_by}{r.decided_at ? `, ${fmtDateTime(r.decided_at)}` : ''}</div>}</td>
          <td className="small">{r.note}{r.decision_note && <div className="tiny muted">Decision: {r.decision_note}</div>}</td>
          <td>{canDecide && r.status === 'requested' && <div className="row"><button className="btn small primary" onClick={() => onDecide(r, true)}>Approve</button><button className="btn small" onClick={() => onDecide(r, false)}>Decline</button></div>}</td>
        </tr>
      ))}
    </tbody></table>
  );
}

export function DecideLeaveModal({ r, approve, onClose, onDone }: any) {
  const { toast } = useApp();
  const [note, setNote] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const save = async () => { try { const res = await post<any>(`/leave/${r.id}/decide`, { approve, note: note || undefined }); toast(approve ? `Holiday approved.${res.vacated ? ` ${res.vacated} shift(s) are now vacant.` : ''}` : 'Holiday declined.', 'ok'); onDone(); } catch (e) { setErr(e); } };
  return (
    <Modal title={`${approve ? 'Approve' : 'Decline'} holiday for ${r.employee}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className={`btn ${approve ? 'primary' : 'danger'}`} disabled={!approve && note.trim().length < 3} onClick={save}>{approve ? 'Approve' : 'Decline'}</button></>}>
      <ErrorBox error={err} />
      <p>{fmtDate(r.start_date)} to {fmtDate(r.end_date, { year: true })}, {hm(r.minutes)}.</p>
      {approve && <div className="alert warn small">Any of their shifts in these dates that have not started will be taken off their rota and left vacant, ready for you to find cover.</div>}
      <label className="field">{approve ? 'Note (optional)' : 'Reason for declining'}<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
    </Modal>
  );
}

export function RequestLeaveModal({ path, title, onClose, onDone }: { path: string; title: string; onClose: () => void; onDone: () => void }) {
  const { meta } = useApp();
  const [f, setF] = useState({ startDate: meta?.today ?? '', endDate: meta?.today ?? '', hours: '', note: '' });
  const [err, setErr] = useState<unknown>(null);
  const save = async () => { try { await post(path, { startDate: f.startDate, endDate: f.endDate, minutes: Math.round(Number(f.hours) * 60), note: f.note || undefined }); onDone(); } catch (e) { setErr(e); } };
  return (
    <Modal title={title} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!(Number(f.hours) > 0)} onClick={save}>Send request</button></>}>
      <ErrorBox error={err} />
      <div className="form-grid">
        <label className="field">First day<input type="date" value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value, endDate: f.endDate < e.target.value ? e.target.value : f.endDate })} /></label>
        <label className="field">Last day<input type="date" value={f.endDate} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></label>
        <label className="field">Hours of holiday<input type="number" min={0.5} step={0.5} value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value })} /></label>
      </div>
      <label className="field">Note (optional)<input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
      <p className="tiny muted">Enter the hours this holiday uses. How holiday hours are worked out is for Ashmere to confirm, so the app does not calculate them.</p>
    </Modal>
  );
}

function EntitlementModal({ emp, leave, onClose, onDone }: any) {
  const [hours, setHours] = useState(leave.entitlementMinutes == null ? '' : String(leave.entitlementMinutes / 60));
  const [note, setNote] = useState(leave.entitlementNote ?? '');
  const [err, setErr] = useState<unknown>(null);
  const save = async () => { try { await put(`/people/${emp.id}/entitlement`, { yearStart: leave.year.start, minutes: hours === '' ? null : Math.round(Number(hours) * 60), note }); onDone(); } catch (e) { setErr(e); } };
  return (
    <Modal title={`Holiday entitlement: ${emp.name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save</button></>}>
      <ErrorBox error={err} />
      <p className="small">Leave year starting {fmtDate(leave.year.start, { year: true })}. Leave blank for “not set”.</p>
      <label className="field">Entitlement (hours)<input type="number" min={0} step={0.5} value={hours} onChange={(e) => setHours(e.target.value)} /></label>
      <label className="field">Note<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------ documents
function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

function DocumentsTab({ data, reload }: { data: any; reload: () => void }) {
  const { toast } = useApp();
  const e = data.employee;
  const [upload, setUpload] = useState(false);
  const [remove, setRemove] = useState<any>(null);
  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between' }}><h2>Documents</h2>{data.can.manageDocuments && <button className="btn small primary" onClick={() => setUpload(true)}>Upload a document</button>}</div>
      <p className="tiny muted">PDF, PNG or JPEG. Each document says who can see it. Every opening is recorded in the audit history. No retention period has been set yet (owner decision).</p>
      {data.documents.length === 0 ? <Empty>No documents you can see.</Empty> : (
        <table className="t"><thead><tr><th>Document</th><th>Type</th><th>Who can see it</th><th>Expires</th><th>Added</th><th /></tr></thead><tbody>
          {data.documents.map((d: any) => (
            <tr key={d.id}><td><a href={`/api/documents/${d.id}/file`}><strong>{d.title}</strong></a><div className="tiny muted">{d.file_name} · {Math.max(1, Math.round(d.size_bytes / 1024))} KB</div></td>
              <td className="small">{d.category_name}</td><td><span className={`pill ${d.access === 'hr' ? 'bad' : d.access === 'managers' ? 'warn' : 'ok'}`}>{ACCESS[d.access]}</span></td>
              <td className="small">{d.expires_on ? fmtDate(d.expires_on, { year: true }) : '–'}</td><td className="small">{fmtDateTime(d.uploaded_at)}<div className="tiny muted">{d.uploaded_by_name}</div></td>
              <td>{data.can.manageDocuments && <button className="btn small" onClick={() => setRemove(d)}>Remove</button>}</td></tr>
          ))}
        </tbody></table>
      )}
      {upload && <UploadModal emp={e} onClose={() => setUpload(false)} onDone={() => { setUpload(false); toast('Document uploaded.', 'ok'); reload(); }} />}
      {remove && <RemoveDocModal doc={remove} onClose={() => setRemove(null)} onDone={() => { setRemove(null); toast('Document removed.', 'ok'); reload(); }} />}
    </div>
  );
}

function UploadModal({ emp, onClose, onDone }: any) {
  const opts = useLoad(() => api<any>('/people/form-options'), []);
  const [f, setF] = useState<any>({ category: '', title: '', access: '', expiresOn: '' });
  const [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const cat = opts.data?.documentCategories.find((c: any) => c.code === f.category);
  const save = async () => {
    if (!file) return;
    setBusy(true); setErr(null);
    try { await post(`/people/${emp.id}/documents`, { category: f.category, title: f.title || cat?.name, fileName: file.name, contentBase64: await readBase64(file), access: f.access || cat?.default_access, expiresOn: f.expiresOn || null }); onDone(); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Upload a document for ${emp.name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!file || !f.category || busy} onClick={save}>{busy ? 'Uploading…' : 'Upload'}</button></>}>
      <div className="alert warn small">Fictional test documents only. Do not upload real employee documents.</div>
      <ErrorBox error={err} />
      {!opts.data ? <Loading /> : <>
        <label className="field">Type<select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value, access: '' })}><option value="">Choose…</option>{opts.data.documentCategories.map((c: any) => <option key={c.code} value={c.code}>{c.name}</option>)}</select></label>
        <label className="field">Title<input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder={cat?.name ?? ''} /></label>
        <label className="field">Who can see it<select value={f.access || cat?.default_access || 'hr'} onChange={(e) => setF({ ...f, access: e.target.value })}>{Object.entries(ACCESS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="field">Expires (optional)<input type="date" value={f.expiresOn} onChange={(e) => setF({ ...f, expiresOn: e.target.value })} /></label>
        <label className="field">File<input type="file" accept="application/pdf,image/png,image/jpeg" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
      </>}
    </Modal>
  );
}

function RemoveDocModal({ doc, onClose, onDone }: any) {
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const save = async () => { try { await post(`/documents/${doc.id}/remove`, { reason }); onDone(); } catch (e) { setErr(e); } };
  return (
    <Modal title={`Remove "${doc.title}"`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn danger" disabled={reason.trim().length < 3} onClick={save}>Remove</button></>}>
      <ErrorBox error={err} />
      <p className="small">The file is deleted. A record that it was held, and who removed it, is kept.</p>
      <label className="field">Reason<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------ sign-in and access
function AccessTab({ data, reload }: { data: any; reload: () => void }) {
  const { toast } = useApp();
  const e = data.employee, a = data.account;
  const opts = useLoad(() => api<any>('/people/form-options'), []);
  const [code, setCode] = useState<any>(null);
  const [adding, setAdding] = useState(false);
  const [remove, setRemove] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const issue = async () => { setErr(null); try { setCode(await post(`/people/${e.id}/sign-in`, { reason: a ? 'Sign-in reset from the employee profile' : '' })); reload(); } catch (x) { setErr(x); } };
  const state = !a ? 'No sign-in yet' : !a.is_active ? 'Closed' : a.must_set_password ? 'Waiting for them to set it up' : 'Active';
  return (
    <div className="grid2">
      <div className="card">
        <h2>Staff App sign-in</h2>
        <ErrorBox error={err} />
        <table className="t" style={{ marginTop: 6 }}><tbody>
          <Row k="Sign-in email" v={e.workEmail} />
          <Row k="State" v={<span className={`pill ${state === 'Active' ? 'ok' : state === 'Closed' || !a ? '' : 'warn'}`}>{state}</span>} />
          {a?.must_set_password && a.setup_code_expires_at && <Row k="Setup code expires" v={fmtDateTime(a.setup_code_expires_at)} />}
          {a && <Row k="Last signed in" v={a.last_login_at ? fmtDateTime(a.last_login_at) : 'Never'} />}
          {a?.locked_until && new Date(a.locked_until) > new Date() && <Row k="Locked until" v={fmtDateTime(a.locked_until)} />}
        </tbody></table>
        {e.status !== 'left' && <div className="row" style={{ marginTop: 10 }}><button className="btn primary" onClick={issue}>{a ? 'Reset sign-in and issue a new setup code' : 'Create sign-in'}</button></div>}
        <p className="tiny muted" style={{ marginTop: 8 }}>Each person has their own sign-in. They choose their own password using a one-time setup code that you give them in person. Nobody else knows their password.</p>
      </div>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}><h2>Roles</h2>{a && <button className="btn small" onClick={() => setAdding(true)}>Give a role</button>}</div>
        {!a ? <Empty>Create a sign-in first.</Empty> : (
          <table className="t"><tbody>{a.roles.map((r: any) => <tr key={r.id}><td><strong>{r.name}</strong>{r.location_name ? ` · ${r.location_name}` : r.default_scope === 'organisation' ? ' · all homes' : ''}</td><td>{r.role_code !== 'STAFF' && <button className="btn small" onClick={() => setRemove(r)}>Remove</button>}</td></tr>)}</tbody></table>
        )}
        <p className="tiny muted" style={{ marginTop: 8 }}>What each role can do is set in Settings → Permissions.</p>
      </div>
      {code && (
        <Modal title="One-time setup code" onClose={() => setCode(null)} footer={<button className="btn primary" onClick={() => setCode(null)}>Done</button>}>
          <p>Give this code to <strong>{e.name}</strong> in person. It works once and expires in {code.expiresInDays} days. It will not be shown again.</p>
          <div className="setup-code" data-testid="setup-code">{code.setupCode}</div>
          <p className="small">They go to the sign-in page, choose <strong>Set up your sign-in</strong>, and enter <strong>{code.email}</strong>, this code and a password of their choice.</p>
        </Modal>
      )}
      {adding && opts.data && <GiveRoleModal account={a} roles={opts.data.roles} homes={opts.data.homes} onClose={() => setAdding(false)} onDone={() => { setAdding(false); toast('Role given.', 'ok'); reload(); }} />}
      {remove && <RemoveRoleModal role={remove} onClose={() => setRemove(null)} onDone={() => { setRemove(null); toast('Role removed.', 'ok'); reload(); }} />}
    </div>
  );
}

function GiveRoleModal({ account, roles, homes, onClose, onDone }: any) {
  const options = roles.filter((r: any) => r.code !== 'STAFF');
  const [f, setF] = useState<any>({ role: options[0]?.code ?? '', locationId: '', reason: '' });
  const [err, setErr] = useState<unknown>(null);
  const role = options.find((r: any) => r.code === f.role);
  const save = async () => { try { await post(`/users/${account.id}/roles`, { role: f.role, locationId: role?.default_scope === 'home' ? Number(f.locationId) : null, reason: f.reason }); onDone(); } catch (e) { setErr(e); } };
  return (
    <Modal title="Give a role" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={f.reason.trim().length < 3 || (role?.default_scope === 'home' && !f.locationId)} onClick={save}>Give role</button></>}>
      <ErrorBox error={err} />
      <label className="field">Role<select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{options.map((r: any) => <option key={r.code} value={r.code}>{r.name}</option>)}</select></label>
      {role && <p className="tiny muted">{role.description}</p>}
      {role?.default_scope === 'home' && <label className="field">Home<select value={f.locationId} onChange={(e) => setF({ ...f, locationId: e.target.value })}><option value="">Choose…</option>{homes.map((h: any) => <option key={h.id} value={h.id}>{h.name}</option>)}</select></label>}
      <label className="field">Reason<input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></label>
    </Modal>
  );
}

function RemoveRoleModal({ role, onClose, onDone }: any) {
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const save = async () => { try { await post(`/user-roles/${role.id}/remove`, { reason }); onDone(); } catch (e) { setErr(e); } };
  return (
    <Modal title={`Remove ${role.name}${role.location_name ? ` at ${role.location_name}` : ''}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn danger" disabled={reason.trim().length < 3} onClick={save}>Remove</button></>}>
      <ErrorBox error={err} />
      <label className="field">Reason<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------ history
function HistoryTab({ data }: { data: any }) {
  return (
    <div className="grid2">
      <div className="card">
        <h2>Employment history</h2>
        {!data.employmentHistory ? <Empty>You do not have access to employment history.</Empty> : data.employmentHistory.length === 0 ? <Empty>No history yet.</Empty> : (
          <ul className="timeline">{data.employmentHistory.map((h: any) => (
            <li key={h.id}><span className="pill teal">{HISTORY_TYPE[h.change_type] ?? h.change_type}</span> <strong>{fmtDate(h.effective_date, { year: true })}</strong><div>{h.summary}</div>
              {h.reason && <div className="tiny muted">Reason: {h.reason}</div>}<div className="tiny muted">Recorded by {h.recorded_by_name}, {fmtDateTime(h.recorded_at)}</div></li>
          ))}</ul>
        )}
      </div>
      <div className="card">
        <h2>Change history</h2>
        <p className="tiny muted">Every change to this record. Personal values are not copied into the history, only what changed.</p>
        {!data.changeHistory ? <Empty>You do not have access to the change history.</Empty> : data.changeHistory.length === 0 ? <Empty>No changes yet.</Empty> : (
          <ul className="timeline">{data.changeHistory.map((h: any) => (
            <li key={h.id}><div>{h.summary}</div>{h.reason && <div className="tiny muted">Reason: {h.reason}</div>}<div className="tiny muted">{h.actor_name}, {fmtDateTime(h.occurred_at)}</div></li>
          ))}</ul>
        )}
      </div>
    </div>
  );
}

export { WEEKDAYS };

function AbsenceTab({ employee }: { employee: any }) {
  const { can } = useApp();
  const list = useLoad(() => api<any[]>(`/absence-records?employee=${employee.id}`), [employee.id]);
  const types = useLoad(() => api<any[]>('/absence-types'), []);
  const [adding, setAdding] = useState(false);
  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between' }}><h2>Absence history</h2>{can('absence.record') && <button className="btn small primary" onClick={() => setAdding(true)}>Record an absence</button>}</div>
      <ErrorBox error={list.error} />
      {!list.data ? <Loading /> : list.data.length === 0 ? <Empty>No absence recorded.</Empty> : <AbsenceTable rows={list.data} />}
      <p className="tiny muted">Reasons and medical documents are on each absence record and are shown to HR only.</p>
      {adding && <RecordAbsenceModal types={types.data ?? []} employee={{ id: employee.id, name: employee.name }} onClose={() => setAdding(false)} onDone={() => { setAdding(false); list.reload(); }} />}
    </div>
  );
}
