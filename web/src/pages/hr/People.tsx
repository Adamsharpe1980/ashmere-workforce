/**
 * People management on the Management Website: probation, supervision and appraisals; staff checks; policies and
 * sign-off; recruitment and new starters. Every rule that needs an owner decision is entered per record or held as an
 * example setting; nothing here assumes an Ashmere policy.
 */
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, post, qs } from '../../api';
import { useApp } from '../../app-context';
import { fmtDate, fmtDateTime } from '../../format';
import { Drawer, Empty, ErrorBox, ExamplePill, Loading, Modal, useLoad } from '../../components/ui';
import { HomeFilter, isoToLondonLocal, londonToIso, readBase64, useDefaultHome } from './common';

export const DUE: Record<string, [string, string]> = { overdue: ['Overdue', 'bad'], due_soon: ['Due soon', 'warn'], scheduled: ['Booked', 'ok'], not_set: ['No date set', ''] };
export const KIND: Record<string, string> = { supervision: 'Supervision', appraisal: 'Appraisal', probation_review: 'Probation review' };
export const CHECK: Record<string, [string, string]> = {
  in_place: ['In place', 'ok'], due_soon: ['Recheck due soon', 'warn'], review_overdue: ['Recheck overdue', 'warn'], expired: ['Expired', 'bad'], pending: ['Pending', 'info'],
  needs_hr_review: ['Needs HR review', 'bad'], missing: ['Missing', 'bad'], not_required: ['Not required', ''],
};
const PROB: Record<string, [string, string]> = { in_progress: ['In progress', 'info'], passed: ['Completed', 'ok'], not_passed: ['Not passed', 'bad'], cancelled: ['Cancelled', ''] };
export const STAGE: Record<string, [string, string]> = {
  applied: ['Applied', ''], shortlisted: ['Shortlisted', 'info'], interview: ['Interview', 'info'], offered: ['Offered', 'warn'], accepted: ['Accepted', 'ok'], started: ['New starter record created', 'teal'],
  rejected: ['Not progressed', 'bad'], withdrawn: ['Withdrawn', ''],
};
const VAC: Record<string, [string, string]> = { draft: ['Draft', ''], open: ['Open', 'ok'], on_hold: ['On hold', 'warn'], closed: ['Closed', ''], filled: ['Filled', 'teal'] };
/** The only way an Example mark is removed: someone ticks this, and it is audited. Editing alone keeps the mark. */
export function ApproveExample({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="approve-example">
      <label className="row small"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /> <strong>Ashmere has approved this</strong>: remove the Example mark</label>
      <div className="tiny muted">Leave unticked while it is still an example. Changing it does not remove the mark; only this does, and it is recorded in the audit history.</div>
    </div>
  );
}
const Pill = ({ map, k }: { map: Record<string, [string, string]>; k: string }) => <span className={`pill ${map[k]?.[1] ?? ''}`}>{map[k]?.[0] ?? k}</span>;
const d = (v: string | null | undefined) => (v ? fmtDate(v, { year: true }) : '—');

function Kpi({ v, l, tone }: { v: number | string; l: React.ReactNode; tone?: 'good' | 'warn' | 'bad' | '' }) {
  return <div className={`kpi ${tone ?? ''}`}><div className="v">{v}</div><div className="l">{l}</div></div>;
}

// =============================================================================================== reviews

export function ReviewsPage() {
  const [loc, setLoc] = useState<number | null>(useDefaultHome('review.view'));
  const [filter, setFilter] = useState<'all' | 'todo' | 'probation'>('todo');
  const [search, setSearch] = useState('');
  const { data, error } = useLoad(() => api<any>(`/reviews?${qs({ location: loc })}`), [loc]);
  const rows = (data?.rows ?? []).filter((r: any) => (!search || r.name.toLowerCase().includes(search.toLowerCase()))
    && (filter === 'all' || (filter === 'probation' ? !!r.probation : ['overdue', 'due_soon', 'not_set'].includes(r.supervision.state) || r.appraisal.state === 'overdue' || r.appraisal.state === 'due_soon' || (r.probation && r.probation.state !== 'scheduled') || r.overdueActions > 0)));
  return (
    <>
      <div className="page-head"><div><h1>Probation, supervision and appraisals</h1><p>Who is due a meeting, who is on probation, and agreed actions that are overdue. Ashmere has not yet set a supervision or appraisal frequency or a probation length: the next date is entered at each meeting.</p></div></div>
      <div className="rota-toolbar">
        <HomeFilter value={loc} onChange={setLoc} perm="review.view" />
        <select aria-label="Show" value={filter} onChange={(e) => setFilter(e.target.value as any)}><option value="todo">Needs attention</option><option value="probation">On probation</option><option value="all">Everyone</option></select>
        <input aria-label="Search" placeholder="Search employee" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      {error ? <ErrorBox error={error} /> : !data ? <Loading /> : (
        <>
          <div className="kpis">
            <Kpi v={data.summary.supervisionOverdue} l="Supervision overdue" tone={data.summary.supervisionOverdue ? 'bad' : 'good'} />
            <Kpi v={data.summary.supervisionDueSoon} l={<>Supervision due in {data.dueSoonDays} days <ExamplePill /></>} tone={data.summary.supervisionDueSoon ? 'warn' : 'good'} />
            <Kpi v={data.summary.supervisionNotSet} l="No supervision date set" tone={data.summary.supervisionNotSet ? 'warn' : 'good'} />
            <Kpi v={data.summary.appraisalOverdue} l="Appraisal overdue" tone={data.summary.appraisalOverdue ? 'bad' : 'good'} />
            <Kpi v={data.summary.onProbation} l={`On probation (${data.summary.probationEndingOrPast} ending soon or past)`} tone={data.summary.probationEndingOrPast ? 'warn' : ''} />
            <Kpi v={data.summary.overdueActions} l="Agreed actions overdue" tone={data.summary.overdueActions ? 'warn' : 'good'} />
          </div>
          <div className="card">
            <table className="t" data-testid="reviews-table"><thead><tr><th>Employee</th><th>Last supervision</th><th>Next supervision</th><th>Last appraisal</th><th>Next appraisal</th><th>Probation</th><th>Open actions</th></tr></thead><tbody>
              {rows.length === 0 ? <tr><td colSpan={7}><Empty>No one to show.</Empty></td></tr> : rows.map((r: any) => (
                <tr key={r.id}>
                  <td><Link to={`/employees/${r.id}?tab=reviews`}><strong>{r.name}</strong></Link><div className="tiny muted">{r.jobTitle} · {r.baseHome}</div></td>
                  <td>{d(r.supervision.last)}</td><td><Pill map={DUE} k={r.supervision.state} />{r.supervision.nextDue && <div className="tiny muted">{d(r.supervision.nextDue)}</div>}</td>
                  <td>{d(r.appraisal.last)}</td><td><Pill map={DUE} k={r.appraisal.state} />{r.appraisal.nextDue && <div className="tiny muted">{d(r.appraisal.nextDue)}</div>}</td>
                  <td>{r.probation ? <><Pill map={DUE} k={r.probation.state} /><div className="tiny muted">Ends {d(r.probation.endDate)}{r.probation.extended ? ' (extended)' : ''}</div></> : <span className="muted">—</span>}</td>
                  <td>{r.openActions}{r.overdueActions > 0 && <span className="pill bad" style={{ marginLeft: 6 }}>{r.overdueActions} overdue</span>}</td>
                </tr>
              ))}
            </tbody></table>
            <p className="tiny muted">{rows.length} people shown. Private notes from meetings are only shown on the person's record, to managers and HR.</p>
          </div>
        </>
      )}
    </>
  );
}

export function EmployeeReviewsTab({ employeeId, name }: { employeeId: number; name: string }) {
  const { toast } = useApp();
  const { data, error, reload } = useLoad(() => api<any>(`/people/${employeeId}/reviews`), [employeeId]);
  const [meeting, setMeeting] = useState<string | null>(null);
  const [edit, setEdit] = useState<any>(null);
  const [prob, setProb] = useState<{ mode: 'start' | 'extend' | 'close'; p?: any } | null>(null);
  const [action, setAction] = useState(false);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const live = data.probations.find((p: any) => p.status === 'in_progress');
  const done = () => { reload(); };
  const setStatus = async (id: number, status: string) => {
    const note = status === 'cancelled' ? window.prompt('Why is this action cancelled?') : undefined;
    if (status === 'cancelled' && !note) return;
    try { await post(`/agreed-actions/${id}/status`, { status, note }); toast('Action updated.', 'ok'); reload(); } catch (e: any) { toast(e.message, 'bad'); }
  };
  return (
    <>
      {data.isSelf && <div className="alert info">This is your own record. Someone else records your meetings and probation.</div>}
      <div className="grid2">
        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between' }}><h2>Probation</h2>
            {data.canManageProbation && !live && <button className="btn small" onClick={() => setProb({ mode: 'start' })}>Record a probation</button>}</div>
          {data.probations.length === 0 ? <Empty>No probation recorded.</Empty> : data.probations.map((p: any) => (
            <div key={p.id} className="stack" style={{ marginBottom: 10 }} data-testid="probation">
              <dl className="dl"><dt>Status</dt><dd><Pill map={PROB} k={p.status} /> {p.state && <Pill map={DUE} k={p.state} />}</dd>
                <dt>Started</dt><dd>{d(p.start_date)}</dd><dt>Ends</dt><dd>{d(p.end_date)}{p.extended_to && <span className="tiny muted"> (extended from {d(p.planned_end_date)})</span>}</dd>
                {p.outcome_date && <><dt>Outcome</dt><dd>{d(p.outcome_date)} by {p.outcome_by_name}{p.outcome_note && <div className="tiny muted">“{p.outcome_note}”</div>}</dd></>}</dl>
              {p.status === 'in_progress' && data.canManageProbation && <div className="row" style={{ marginTop: 6 }}>
                <button className="btn small primary" onClick={() => setProb({ mode: 'close', p })}>Record outcome</button><button className="btn small" onClick={() => setProb({ mode: 'extend', p })}>Extend</button>
                <button className="btn small" onClick={() => setMeeting('probation_review')}>Record a probation review</button></div>}
            </div>
          ))}
        </div>
        <div className="card">
          <h2>Next meetings</h2>
          <dl className="dl"><dt>Supervision</dt><dd><Pill map={DUE} k={data.nextSupervision.state} /> {d(data.nextSupervision.due)}</dd>
            <dt>Appraisal</dt><dd><Pill map={DUE} k={data.nextAppraisal.state} /> {d(data.nextAppraisal.due)}</dd></dl>
          <p className="tiny muted">The next date is the one entered at the last meeting. "Due soon" uses the example setting of {data.dueSoonDays} days.</p>
          {data.canManage && <div className="row"><button className="btn small primary" onClick={() => setMeeting('supervision')}>Record a supervision</button><button className="btn small" onClick={() => setMeeting('appraisal')}>Record an appraisal</button></div>}
        </div>
      </div>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}><h2>Agreed actions</h2>{data.canManage && <button className="btn small" onClick={() => setAction(true)}>Add an action</button>}</div>
        {data.actions.length === 0 ? <Empty>No agreed actions.</Empty> : (
          <table className="t"><thead><tr><th>Action</th><th>Who</th><th>Due</th><th>Status</th><th /></tr></thead><tbody>
            {data.actions.map((a: any) => (
              <tr key={a.id} data-testid="action-row"><td>{a.description}</td><td>{a.owner_kind === 'employee' ? name : 'Manager'}</td>
                <td>{d(a.due_date)}{a.status === 'open' && a.due_date && a.due_date < data.today && <span className="pill bad" style={{ marginLeft: 6 }}>Overdue</span>}</td>
                <td><span className={`pill ${a.status === 'done' ? 'ok' : a.status === 'open' ? 'info' : ''}`}>{a.status === 'done' ? 'Done' : a.status === 'open' ? 'Open' : 'Cancelled'}</span>{a.done_by_name && <div className="tiny muted">{a.done_by_name}</div>}</td>
                <td>{data.canManage && a.status === 'open' && <div className="row"><button className="btn small" onClick={() => setStatus(a.id, 'done')}>Mark done</button><button className="btn small ghost" onClick={() => setStatus(a.id, 'cancelled')}>Cancel</button></div>}</td></tr>
            ))}
          </tbody></table>
        )}
      </div>
      <div className="card">
        <h2>Meeting records</h2>
        {data.reviews.length === 0 ? <Empty>No meetings recorded.</Empty> : data.reviews.map((r: any) => (
          <div key={r.id} className="review-item" data-testid="review-item">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div><strong>{KIND[r.kind]}</strong> · {d(r.meeting_date)} · {r.conducted_by_name} <span className="tiny muted">({r.home})</span></div>
              <div className="row">{r.shared_at ? (r.acknowledged_at ? <span className="pill ok">Acknowledged {fmtDateTime(r.acknowledged_at)}</span> : <span className="pill warn">Shared, not yet acknowledged</span>) : <span className="pill">Not shared yet</span>}
                {data.canManage && <button className="btn small" onClick={() => setEdit(r)}>Edit</button>}</div>
            </div>
            <div className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}>{r.summary || <span className="muted">No summary.</span>}</div>
            {r.private_notes && <div className="private-note"><span className="tiny">Private manager notes (managers and HR, never the employee)</span><div className="small" style={{ whiteSpace: 'pre-wrap' }}>{r.private_notes}</div></div>}
            {r.hr_confidential_notes && <div className="hr-note" data-testid="hr-confidential"><span className="tiny">HR confidential (only people with HR confidential access; viewing is logged)</span><div className="small" style={{ whiteSpace: 'pre-wrap' }}>{r.hr_confidential_notes}</div></div>}
            {r.employee_comment && <div className="small" style={{ marginTop: 4 }}><span className="muted">{name}'s comment:</span> “{r.employee_comment}”</div>}
            {r.next_due && <div className="tiny muted">Next {KIND[r.kind]?.toLowerCase()} due {d(r.next_due)}</div>}
          </div>
        ))}
      </div>
      {meeting && <MeetingModal employeeId={employeeId} name={name} kind={meeting} confidential={data.canConfidential} onClose={() => setMeeting(null)} onDone={(shared) => { setMeeting(null); toast(shared ? 'Recorded and shared with the employee.' : 'Recorded.', 'ok'); done(); }} />}
      {edit && <EditMeetingModal r={edit} confidential={data.canConfidential} onClose={() => setEdit(null)} onDone={() => { setEdit(null); toast('Saved.', 'ok'); done(); }} />}
      {prob && <ProbationModal employeeId={employeeId} name={name} mode={prob.mode} p={prob.p} onClose={() => setProb(null)} onDone={() => { setProb(null); toast('Probation updated.', 'ok'); done(); }} />}
      {action && <ActionModal employeeId={employeeId} onClose={() => setAction(false)} onDone={() => { setAction(false); toast('Action added.', 'ok'); done(); }} />}
    </>
  );
}

function MeetingModal({ employeeId, name, kind: k0, confidential, onClose, onDone }: { employeeId: number; name: string; kind: string; confidential: boolean; onClose: () => void; onDone: (shared: boolean) => void }) {
  const { meta } = useApp();
  const [f, setF] = useState({ kind: k0, meetingDate: meta?.today ?? '', summary: '', privateNotes: '', hrConfidentialNotes: '', nextDue: '', share: true });
  const [actions, setActions] = useState<{ description: string; ownerKind: 'employee' | 'manager'; dueDate: string }[]>([]);
  const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    try {
      await post('/reviews', { employeeId, ...f, hrConfidentialNotes: confidential ? f.hrConfidentialNotes : undefined, nextDue: f.nextDue || null, actions: actions.filter((a) => a.description.trim()).map((a) => ({ ...a, dueDate: a.dueDate || null })) });
      onDone(f.share);
    } catch (e) { setErr(e); }
  };
  return (
    <Modal wide title={`Record a meeting with ${name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!f.meetingDate} onClick={save}>Save</button></>}>
      <ErrorBox error={err} />
      <div className="grid2">
        <label className="field">Type<select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="supervision">Supervision</option><option value="appraisal">Appraisal</option><option value="probation_review">Probation review</option></select></label>
        <label className="field">Date of the meeting<input type="date" value={f.meetingDate} max={meta?.today} onChange={(e) => setF({ ...f, meetingDate: e.target.value })} /></label>
      </div>
      <label className="field">Summary (shared with {name})<textarea rows={4} value={f.summary} onChange={(e) => setF({ ...f, summary: e.target.value })} /></label>
      <label className="field">Private manager notes (managers and HR only, never shown to {name})<textarea rows={2} value={f.privateNotes} onChange={(e) => setF({ ...f, privateNotes: e.target.value })} /></label>
      {confidential && <label className="field">HR confidential notes<span className="hint">Only people with HR confidential access see these (not Home Managers). Use for health, personal or other sensitive matters.</span><textarea rows={2} value={f.hrConfidentialNotes} onChange={(e) => setF({ ...f, hrConfidentialNotes: e.target.value })} /></label>}
      <label className="field">Next {KIND[f.kind]?.toLowerCase()} due<span className="hint">Enter the date you agree. No frequency is assumed until Ashmere sets one.</span><input type="date" value={f.nextDue} onChange={(e) => setF({ ...f, nextDue: e.target.value })} /></label>
      <h3>Agreed actions</h3>
      {actions.map((a, i) => (
        <div key={i} className="row" style={{ marginBottom: 6 }}>
          <input aria-label="Action" placeholder="What was agreed" style={{ flex: 1 }} value={a.description} onChange={(e) => setActions(actions.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} />
          <select aria-label="Who" value={a.ownerKind} onChange={(e) => setActions(actions.map((x, j) => (j === i ? { ...x, ownerKind: e.target.value as any } : x)))}><option value="employee">{name}</option><option value="manager">Manager</option></select>
          <input aria-label="Due" type="date" value={a.dueDate} onChange={(e) => setActions(actions.map((x, j) => (j === i ? { ...x, dueDate: e.target.value } : x)))} />
          <button className="btn small ghost" onClick={() => setActions(actions.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <button className="btn small" onClick={() => setActions([...actions, { description: '', ownerKind: 'employee', dueDate: '' }])}>Add an action</button>
      <label className="row small" style={{ marginTop: 10 }}><input type="checkbox" checked={f.share} onChange={(e) => setF({ ...f, share: e.target.checked })} /> Share the summary with {name} now (they are asked to read and acknowledge it in the Staff App)</label>
    </Modal>
  );
}

function EditMeetingModal({ r, confidential, onClose, onDone }: { r: any; confidential: boolean; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ summary: r.summary, privateNotes: r.private_notes, hrConfidentialNotes: r.hr_confidential_notes ?? '', nextDue: r.next_due ?? '', share: false, reason: '' });
  const [err, setErr] = useState<unknown>(null);
  const changedShared = r.shared_at && f.summary.trim() !== r.summary;
  return (
    <Modal wide title={`${KIND[r.kind]} on ${d(r.meeting_date)}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={async () => { try { await post(`/reviews/${r.id}`, { ...f, hrConfidentialNotes: confidential ? f.hrConfidentialNotes : undefined, nextDue: f.nextDue || null, reason: f.reason || undefined }); onDone(); } catch (e) { setErr(e); } }}>Save</button></>}>
      <ErrorBox error={err} />
      <label className="field">Summary (shared with the employee){r.acknowledged_at && <span className="hint">Acknowledged, so it can no longer be changed.</span>}<textarea rows={4} disabled={!!r.acknowledged_at} value={f.summary} onChange={(e) => setF({ ...f, summary: e.target.value })} /></label>
      {changedShared && <label className="field">Why are you changing a shared summary?<input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></label>}
      <label className="field">Private manager notes<textarea rows={3} value={f.privateNotes} onChange={(e) => setF({ ...f, privateNotes: e.target.value })} /></label>
      {confidential && <label className="field">HR confidential notes<textarea rows={2} value={f.hrConfidentialNotes} onChange={(e) => setF({ ...f, hrConfidentialNotes: e.target.value })} /></label>}
      <label className="field">Next due<input type="date" value={f.nextDue} onChange={(e) => setF({ ...f, nextDue: e.target.value })} /></label>
      {!r.shared_at && <label className="row small"><input type="checkbox" checked={f.share} onChange={(e) => setF({ ...f, share: e.target.checked })} /> Share with the employee now</label>}
    </Modal>
  );
}

function ProbationModal({ employeeId, name, mode, p, onClose, onDone }: { employeeId: number; name: string; mode: 'start' | 'extend' | 'close'; p?: any; onClose: () => void; onDone: () => void }) {
  const { meta } = useApp();
  const [f, setF] = useState({ startDate: '', plannedEndDate: '', extendTo: '', reason: '', outcome: 'passed', outcomeDate: meta?.today ?? '', note: '' });
  const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    try {
      if (mode === 'start') await post('/probations', { employeeId, startDate: f.startDate, plannedEndDate: f.plannedEndDate });
      if (mode === 'extend') await post(`/probations/${p.id}/extend`, { extendTo: f.extendTo, reason: f.reason });
      if (mode === 'close') await post(`/probations/${p.id}/close`, { outcome: f.outcome, outcomeDate: f.outcomeDate, note: f.note });
      onDone();
    } catch (e) { setErr(e); }
  };
  return (
    <Modal title={mode === 'start' ? `Record a probation for ${name}` : mode === 'extend' ? 'Extend probation' : 'Record the probation outcome'} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save</button></>}>
      <ErrorBox error={err} />
      {mode === 'start' && <>
        <label className="field">Start date<input type="date" value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} /></label>
        <label className="field">Planned end date<span className="hint">Enter it from the contract. No probation length is assumed until Ashmere confirms its policy.</span><input type="date" value={f.plannedEndDate} onChange={(e) => setF({ ...f, plannedEndDate: e.target.value })} /></label>
      </>}
      {mode === 'extend' && <>
        <p className="small">Currently ends {d(p.end_date)}.</p>
        <label className="field">New end date<input type="date" value={f.extendTo} onChange={(e) => setF({ ...f, extendTo: e.target.value })} /></label>
        <label className="field">Reason<input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></label>
      </>}
      {mode === 'close' && <>
        <label className="field">Outcome<select value={f.outcome} onChange={(e) => setF({ ...f, outcome: e.target.value })}><option value="passed">Completed successfully</option><option value="not_passed">Not passed</option><option value="cancelled">Cancelled (recorded in error)</option></select></label>
        <label className="field">Date<input type="date" value={f.outcomeDate} max={meta?.today} onChange={(e) => setF({ ...f, outcomeDate: e.target.value })} /></label>
        <label className="field">Note<input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
        <p className="tiny muted">What happens next (letters, notice, contract changes) follows Ashmere's process; this records the outcome only.</p>
      </>}
    </Modal>
  );
}

function ActionModal({ employeeId, onClose, onDone }: { employeeId: number; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ description: '', ownerKind: 'employee', dueDate: '' });
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title="Add an agreed action" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={async () => { try { await post('/agreed-actions', { employeeId, ...f, dueDate: f.dueDate || null }); onDone(); } catch (e) { setErr(e); } }}>Add</button></>}>
      <ErrorBox error={err} />
      <label className="field">What was agreed<input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
      <label className="field">Who does it<select value={f.ownerKind} onChange={(e) => setF({ ...f, ownerKind: e.target.value })}><option value="employee">The employee</option><option value="manager">The manager</option></select></label>
      <label className="field">Due date<input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></label>
    </Modal>
  );
}

// =============================================================================================== staff checks

export function CompliancePage() {
  const { can } = useApp();
  const [tab, setTab] = useState<'matrix' | 'setup'>('matrix');
  const [loc, setLoc] = useState<number | null>(useDefaultHome('compliance.view'));
  return (
    <>
      <div className="page-head"><div><h1>Staff checks</h1><p>DBS, right to work, references and other checks, by person. Check types and which roles need them are examples until Ashmere confirms them; recheck dates are entered by HR, not assumed. Certificate numbers, share codes, notes and scans are HR only.</p></div></div>
      <div className="tabs" role="tablist">{([['matrix', 'Who has what'], ['setup', 'Check types']] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
      {tab === 'matrix' && <><div className="rota-toolbar"><HomeFilter value={loc} onChange={setLoc} perm="compliance.view" /></div><ComplianceMatrix loc={loc} /></>}
      {tab === 'setup' && <ComplianceSetup canManage={can('compliance.manage')} />}
    </>
  );
}

function ComplianceMatrix({ loc }: { loc: number | null }) {
  const [gapsOnly, setGapsOnly] = useState(false);
  const [search, setSearch] = useState('');
  const { data, error } = useLoad(() => api<any>(`/compliance?${qs({ location: loc })}`), [loc]);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const bad = (s: string) => !['in_place', 'not_required'].includes(s);
  const rows = data.rows.filter((r: any) => (!search || r.name.toLowerCase().includes(search.toLowerCase())) && (!gapsOnly || r.cells.some((c: any) => bad(c.state))));
  return (
    <>
      <div className="kpis">
        <Kpi v={data.summary.required} l="Required (person × check)" />
        <Kpi v={data.summary.inPlace} l="In place" tone="good" />
        <Kpi v={data.summary.gaps} l="Missing, expired or not cleared" tone={data.summary.gaps ? 'bad' : 'good'} />
        <Kpi v={data.summary.reviewOverdue} l="Recheck overdue" tone={data.summary.reviewOverdue ? 'warn' : 'good'} />
        <Kpi v={data.summary.dueSoon} l="Recheck or expiry due soon" tone={data.summary.dueSoon ? 'warn' : 'good'} />
      </div>
      <div className="rota-toolbar">
        <input aria-label="Search" placeholder="Search employee" value={search} onChange={(e) => setSearch(e.target.value)} />
        <label className="row small"><input type="checkbox" checked={gapsOnly} onChange={(e) => setGapsOnly(e.target.checked)} /> Only people with something to do</label>
      </div>
      <div className="card">
        <table className="t" data-testid="compliance-table"><thead><tr><th>Employee</th>{data.types.map((t: any) => <th key={t.code}>{t.name} {t.is_example && <ExamplePill />}</th>)}</tr></thead><tbody>
          {rows.map((r: any) => (
            <tr key={r.id}><td><Link to={`/employees/${r.id}?tab=checks`}><strong>{r.name}</strong></Link><div className="tiny muted">{r.job_title} · {r.base_home}{r.start_date > data.today ? ` · starts ${d(r.start_date)}` : ''}</div></td>
              {r.cells.map((c: any) => <td key={c.typeCode}>{c.state === 'not_required' ? <span className="muted tiny">Not required</span> : <><Pill map={CHECK} k={c.state} />{(c.reviewDue || c.expiresOn) && <div className="tiny muted">{c.expiresOn ? `Expires ${d(c.expiresOn)}` : `Recheck ${d(c.reviewDue)}`}</div>}</>}</td>)}</tr>
          ))}
        </tbody></table>
        <p className="tiny muted">{rows.length} people shown. The rota warns when someone is put on a shift without a required check in place (setting: Compliance check on the rota).</p>
      </div>
    </>
  );
}

function ComplianceSetup({ canManage }: { canManage: boolean }) {
  const { toast } = useApp();
  const { data, error, reload } = useLoad(() => api<any>('/compliance/setup'), []);
  const [edit, setEdit] = useState<any>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between' }}><h2>Check types</h2>{canManage && <button className="btn small primary" onClick={() => setEdit({ name: '', description: '', has_reference: true, active: true, requirements: [] })}>Add a check type</button>}</div>
      <table className="t"><thead><tr><th>Check</th><th>Needed for</th><th>Reference kept</th><th /></tr></thead><tbody>
        {data.types.map((t: any) => (
          <tr key={t.code}><td><strong>{t.name}</strong> {t.is_example && <ExamplePill />}{!t.active && <span className="pill">Not in use</span>}<div className="tiny muted">{t.description}</div></td>
            <td className="small">{t.requirements.length ? t.requirements.map((r: any) => r.jobRole).join(', ') : <span className="muted">No job role yet</span>}</td>
            <td>{t.has_reference ? 'Yes (HR only)' : 'No'}</td><td>{canManage && <button className="btn small" onClick={() => setEdit(t)}>Edit</button>}</td></tr>
        ))}
      </tbody></table>
      {edit && <CheckTypeModal t={edit} jobRoles={data.jobRoles} onClose={() => setEdit(null)} onDone={() => { setEdit(null); toast('Saved.', 'ok'); reload(); }} />}
    </div>
  );
}

function CheckTypeModal({ t, jobRoles, onClose, onDone }: { t: any; jobRoles: any[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: t.name, description: t.description, hasReference: t.has_reference, active: t.active, jobRoleIds: t.requirements.map((r: any) => r.jobRoleId) as number[], reason: '', approveExample: false });
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title={t.code ? `Edit: ${t.name}` : 'Add a check type'} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={async () => { try { await post('/compliance/types', { code: t.code ?? null, ...f }); onDone(); } catch (e) { setErr(e); } }}>Save</button></>}>
      <ErrorBox error={err} />
      <label className="field">Name<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <label className="field">Description<input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
      <label className="row small"><input type="checkbox" checked={f.hasReference} onChange={(e) => setF({ ...f, hasReference: e.target.checked })} /> Keep a reference number (HR only)</label>
      <label className="row small"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> In use</label>
      <div className="field">Needed for these job roles<div className="picklist">{jobRoles.map((j) => <label key={j.id} className="row small"><input type="checkbox" checked={f.jobRoleIds.includes(j.id)} onChange={(e) => setF({ ...f, jobRoleIds: e.target.checked ? [...f.jobRoleIds, j.id] : f.jobRoleIds.filter((x) => x !== j.id) })} /> {j.name}</label>)}</div></div>
      {t.is_example && <ApproveExample checked={f.approveExample} onChange={(v) => setF({ ...f, approveExample: v })} />}
      <label className="field">Reason for the change (kept in the audit history)<input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></label>
    </Modal>
  );
}

export function EmployeeChecksTab({ employeeId, name }: { employeeId: number; name: string }) {
  const { can, toast } = useApp();
  const { data, error, reload } = useLoad(() => (can('compliance.view') ? api<any>(`/people/${employeeId}/compliance`) : Promise.resolve(null)), [employeeId]);
  const [rec, setRec] = useState<any>(null);
  const withdraw = async (id: number) => {
    const reason = window.prompt('Why is this record being withdrawn?');
    if (!reason) return;
    try { await post(`/compliance/records/${id}/withdraw`, { reason }); toast('Withdrawn.', 'ok'); reload(); } catch (e: any) { toast(e.message, 'bad'); }
  };
  return (
    <>
      <OnboardingCard employeeId={employeeId} />
      {can('compliance.view') && (error ? <ErrorBox error={error} /> : !data ? <Loading /> : (
        <div className="card">
          <h2>Staff checks</h2>
          {!data.showsDetail && <p className="tiny muted">You can see whether each check is in place. References, notes and documents are visible to HR only.</p>}
          <table className="t" data-testid="checks-table"><thead><tr><th>Check</th><th>Status</th><th>Checked</th><th>Recheck / expiry</th>{data.showsDetail && <><th>Reference</th><th>HR notes</th></>}<th /></tr></thead><tbody>
            {data.checks.map((c: any) => (
              <tr key={c.code}><td><strong>{c.name}</strong> {c.isExample && <ExamplePill />}<div className="tiny muted">{c.required ? 'Required for their role' : 'Not required for their role'}</div></td>
                <td><Pill map={CHECK} k={c.state} /></td><td>{d(c.checkedOn)}{c.checkedBy && <div className="tiny muted">{c.checkedBy}</div>}</td>
                <td>{c.expiresOn ? `Expires ${d(c.expiresOn)}` : c.reviewDue ? `Recheck ${d(c.reviewDue)}` : '—'}</td>
                {data.showsDetail && <><td className="small">{c.current?.reference || '—'}{c.current?.documentId && <div><a href={`/api/documents/${c.current.documentId}/file`}>Open document</a></div>}</td><td className="small">{c.current?.hrNotes || '—'}</td></>}
                <td>{data.canManage && <div className="row"><button className="btn small" onClick={() => setRec(c)}>Record a check</button>{c.current && <button className="btn small ghost" onClick={() => withdraw(c.current.id)}>Withdraw</button>}</div>}</td></tr>
            ))}
          </tbody></table>
          {data.showsDetail && data.checks.some((c: any) => c.history?.length) && <><h3>Earlier records</h3><table className="t"><tbody>
            {data.checks.flatMap((c: any) => (c.history ?? []).map((h: any) => <tr key={h.id}><td>{c.name}</td><td>{d(h.checkedOn)}</td><td>{h.checkedBy}</td><td className="small">{h.reference}</td><td><span className="pill">{h.status === 'superseded' ? 'Replaced' : 'Withdrawn'}</span></td></tr>))}
          </tbody></table></>}
        </div>
      ))}
      {rec && <RecordCheckModal employeeId={employeeId} name={name} c={rec} onClose={() => setRec(null)} onDone={() => { setRec(null); toast('Check recorded.', 'ok'); reload(); }} />}
    </>
  );
}

function RecordCheckModal({ employeeId, name, c, onClose, onDone }: { employeeId: number; name: string; c: any; onClose: () => void; onDone: () => void }) {
  const { meta } = useApp();
  const [f, setF] = useState({ checkedOn: meta?.today ?? '', expiresOn: '', reviewDue: '', reference: '', hrNotes: '', outcome: 'satisfactory' });
  const [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    try {
      await post('/compliance/records', { employeeId, typeCode: c.code, ...f, expiresOn: f.expiresOn || null, reviewDue: f.reviewDue || null, document: file ? { fileName: file.name, contentBase64: await readBase64(file) } : null });
      onDone();
    } catch (e) { setErr(e); }
  };
  return (
    <Modal title={`${c.name} for ${name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save</button></>}>
      <ErrorBox error={err} />
      <label className="field">Date checked<input type="date" value={f.checkedOn} max={meta?.today} onChange={(e) => setF({ ...f, checkedOn: e.target.value })} /></label>
      <label className="field">Outcome<select value={f.outcome} onChange={(e) => setF({ ...f, outcome: e.target.value })}><option value="satisfactory">Satisfactory</option><option value="pending">Pending (waiting for the result)</option><option value="needs_hr_review">Needs HR review</option></select></label>
      {c.hasReference && <label className="field">Reference (certificate number, share code…)<span className="hint">HR only.</span><input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></label>}
      <label className="field">Expiry shown on the document (if any)<input type="date" value={f.expiresOn} onChange={(e) => setF({ ...f, expiresOn: e.target.value })} /></label>
      <label className="field">Recheck by (if any)<span className="hint">No recheck interval is assumed until Ashmere sets one.</span><input type="date" value={f.reviewDue} onChange={(e) => setF({ ...f, reviewDue: e.target.value })} /></label>
      <label className="field">HR notes<input value={f.hrNotes} onChange={(e) => setF({ ...f, hrNotes: e.target.value })} /></label>
      <label className="field">Scan or PDF (optional, HR only)<input type="file" accept="application/pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
    </Modal>
  );
}

// =============================================================================================== new starter checklist

const READY: Record<string, [string, string]> = { ready: ['Ready for first shift', 'ok'], awaiting_checks: ['Awaiting checks', 'bad'], onboarding_outstanding: ['Onboarding outstanding', 'warn'] };
export function ReadinessPill({ r }: { r: { status: string } }) { return <Pill map={READY} k={r.status} />; }

export function OnboardingCard({ employeeId }: { employeeId: number }) {
  const { toast } = useApp();
  const { data, reload } = useLoad(() => api<any>(`/people/${employeeId}/onboarding`), [employeeId]);
  if (!data || !data.tasks.length) return null;
  const set = async (id: number, status: string) => {
    const note = status === 'not_needed' ? window.prompt('Why is this not needed?') : undefined;
    if (status === 'not_needed' && !note) return;
    try { await post(`/onboarding-tasks/${id}`, { status, note }); reload(); } catch (e: any) { toast(e.message, 'bad'); }
  };
  return (
    <div className="card" data-testid="onboarding">
      <div className="row" style={{ justifyContent: 'space-between' }}><h2>New starter checklist <ExamplePill /></h2>{data.readiness && <ReadinessPill r={data.readiness} />}</div>
      {data.readiness && <div className={`alert ${data.readiness.status === 'ready' ? 'ok' : 'warn'}`} data-testid="readiness">
        <div><strong>{data.readiness.label}</strong>{data.readiness.startDate && <> · starts {d(data.readiness.startDate)}</>}
          {data.readiness.missingChecks.length > 0 && <div className="small">Checks not in place: {data.readiness.missingChecks.join(', ')}</div>}
          {data.readiness.outstandingItems.length > 0 && <div className="small">Before the first shift: {data.readiness.outstandingItems.join(', ')}</div>}
          {data.readiness.status === 'ready' && <div className="small">Every required check is in place and every "before the first shift" item is done{data.readiness.otherOpen ? `; ${data.readiness.otherOpen} other item${data.readiness.otherOpen > 1 ? 's' : ''} still open` : ''}.</div>}</div>
      </div>}
      <table className="t"><tbody>
        {data.tasks.map((t: any) => (
          <tr key={t.id}><td>{t.status === 'done' ? '✓' : t.status === 'not_needed' ? '–' : '○'}</td><td><strong>{t.label}</strong>{t.beforeFirstShift && <span className="pill warn" style={{ marginLeft: 6 }}>Before first shift</span>}
            <div className="tiny muted">{t.automatic ? 'Ticks itself from the record' : t.doneBy ? `${t.doneBy}, ${fmtDateTime(t.doneAt)}` : ''}{t.note ? ` · ${t.note}` : ''}</div></td>
            <td><span className={`pill ${t.status === 'done' ? 'ok' : t.status === 'open' ? 'info' : ''}`}>{t.status === 'done' ? 'Done' : t.status === 'open' ? 'To do' : 'Not needed'}</span></td>
            <td>{data.canEdit && <div className="row">{!t.automatic && t.status === 'open' && <button className="btn small" onClick={() => set(t.id, 'done')}>Done</button>}
              {t.status === 'open' && <button className="btn small ghost" onClick={() => set(t.id, 'not_needed')}>Not needed</button>}
              {t.status !== 'open' && !t.automatic && <button className="btn small ghost" onClick={() => set(t.id, 'open')}>Reopen</button>}</div>}</td></tr>
        ))}
      </tbody></table>
      <p className="tiny muted">The checklist items are examples until Ashmere confirms its new starter steps.</p>
    </div>
  );
}

// =============================================================================================== policies

export function PoliciesPage() {
  const { toast } = useApp();
  const nav = useNavigate();
  const { data, error, reload } = useLoad(() => api<any>('/policies'), []);
  const [add, setAdd] = useState(false);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  return (
    <>
      <div className="page-head"><div><h1>Policies and sign-off</h1><p>Publish a policy to the people it applies to and see who has read and confirmed it. The policies shown in this test system are fictional placeholders, not Ashmere policies.</p></div>
        {data.canManage && <button className="btn primary" onClick={() => setAdd(true)}>Add a policy</button>}</div>
      <div className="card">
        <table className="t" data-testid="policies-table"><thead><tr><th>Policy</th><th>Applies to</th><th>Current version</th><th>Signed</th><th>Sign by</th></tr></thead><tbody>
          {data.policies.map((p: any) => (
            <tr key={p.id} className="clickable" onClick={() => nav(`/policies/${p.id}`)}>
              <td><Link to={`/policies/${p.id}`}><strong>{p.title}</strong></Link> {p.is_example && <ExamplePill />}{!p.active && <span className="pill">Withdrawn</span>}<div className="tiny muted">{p.category}</div></td>
              <td className="small">{p.audience.length ? p.audience.join(', ') : 'Everyone'}</td>
              <td>{p.version_id ? <>Version {p.version_label}<div className="tiny muted">From {d(p.effective_date)}</div></> : <span className="muted">Not published{p.drafts ? ` (${p.drafts} draft)` : ''}</span>}</td>
              <td>{p.version_id && p.requires_signoff ? <><strong>{p.signed}</strong> of {p.applies_to}<div className="bar"><span style={{ width: `${p.applies_to ? Math.round((p.signed / p.applies_to) * 100) : 0}%` }} /></div></> : <span className="muted">No sign-off</span>}</td>
              <td>{p.signoff_due ? <>{d(p.signoff_due)}{p.overdue && <span className="pill bad" style={{ marginLeft: 6 }}>{p.outstanding} overdue</span>}</> : '—'}</td>
            </tr>
          ))}
        </tbody></table>
      </div>
      {add && <PolicyModal jobRoles={data.jobRoles} onClose={() => setAdd(false)} onDone={(id) => { setAdd(false); toast('Policy added. Now add its first version.', 'ok'); reload(); nav(`/policies/${id}`); }} />}
    </>
  );
}

function PolicyModal({ p, jobRoles, onClose, onDone }: { p?: any; jobRoles: any[]; onClose: () => void; onDone: (id: number) => void }) {
  const [f, setF] = useState({ title: p?.title ?? '', category: p?.category ?? '', jobRoleIds: (p?.audience ?? []).map((a: any) => a.id) as number[], active: p?.active ?? true, approveExample: false });
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title={p ? 'Edit policy' : 'Add a policy'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={async () => { try { const r = await post('/policies', { id: p?.id ?? null, ...f }); onDone(r.id); } catch (e) { setErr(e); } }}>Save</button></>}>
      <ErrorBox error={err} />
      <label className="field">Title<input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
      <label className="field">Category<input value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} /></label>
      <div className="field">Applies to<span className="hint">Leave all unticked for everyone.</span><div className="picklist">{jobRoles.map((j) => <label key={j.id} className="row small"><input type="checkbox" checked={f.jobRoleIds.includes(j.id)} onChange={(e) => setF({ ...f, jobRoleIds: e.target.checked ? [...f.jobRoleIds, j.id] : f.jobRoleIds.filter((x) => x !== j.id) })} /> {j.name}</label>)}</div></div>
      {p && <label className="row small"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> In use (untick to withdraw)</label>}
      {p?.is_example && <ApproveExample checked={f.approveExample} onChange={(v) => setF({ ...f, approveExample: v })} />}
    </Modal>
  );
}

export function PolicyDetailPage() {
  const { id } = useParams();
  const { toast } = useApp();
  const [loc, setLoc] = useState<number | null>(useDefaultHome('policy.view'));
  const [outstandingOnly, setOutstandingOnly] = useState(true);
  const { data, error, reload } = useLoad(() => api<any>(`/policies/${id}?${qs({ location: loc })}`), [id, loc]);
  const jr = useLoad(() => api<any>('/policies'), []);
  const [ver, setVer] = useState(false);
  const [edit, setEdit] = useState(false);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const p = data.policy, cur = data.current;
  const people = data.people.filter((x: any) => !outstandingOnly || !x.acknowledged_at);
  const publish = async (vid: number) => { try { const r = await post(`/policy-versions/${vid}/publish`); toast(`Published. ${r.notified} people asked to sign.`, 'ok'); reload(); } catch (e: any) { toast(e.message, 'bad'); } };
  return (
    <>
      <Link to="/policies" className="small">← Policies</Link>
      <div className="page-head"><div><h1>{p.title} {p.is_example && <ExamplePill />}</h1><p>{p.category} · applies to {data.audience.length ? data.audience.map((a: any) => a.name).join(', ') : 'everyone'}</p></div>
        {data.canManage && <div className="row"><button className="btn" onClick={() => setEdit(true)}>Edit</button><button className="btn primary" onClick={() => setVer(true)}>Add a new version</button></div>}</div>
      <div className="grid2">
        <div className="card">
          <h2>Current version</h2>
          {!cur ? <Empty>Not published yet.</Empty> : <>
            <dl className="dl"><dt>Version</dt><dd>{cur.version_label}</dd><dt>In force from</dt><dd>{d(cur.effective_date)}</dd><dt>Published</dt><dd>{fmtDateTime(cur.published_at)} by {cur.published_by_name}</dd>
              <dt>Sign-off</dt><dd>{cur.requires_signoff ? (cur.signoff_due ? `Requested by ${d(cur.signoff_due)}` : 'Requested, no deadline set') : 'Not needed'}</dd>{cur.change_summary && <><dt>What changed</dt><dd>{cur.change_summary}</dd></>}</dl>
            {cur.document_name && <p><a href={`/api/policy-versions/${cur.id}/document`} target="_blank" rel="noreferrer">Open the PDF ({cur.document_name})</a></p>}
            {cur.body && <div className="policy-body">{cur.body}</div>}
          </>}
        </div>
        <div className="card">
          <h2>Sign-off by home</h2>
          {data.byHome.length === 0 ? <Empty>No one to show.</Empty> : <table className="t"><thead><tr><th>Home</th><th>Signed</th><th /></tr></thead><tbody>
            {data.byHome.map((h: any) => <tr key={h.locationId}><td>{h.home}</td><td><strong>{h.signed}</strong> of {h.appliesTo}</td><td style={{ width: '40%' }}><div className="bar"><span style={{ width: `${h.appliesTo ? Math.round((h.signed / h.appliesTo) * 100) : 0}%` }} /></div></td></tr>)}
          </tbody></table>}
          <div className="rota-toolbar" style={{ marginTop: 10 }}><HomeFilter value={loc} onChange={setLoc} perm="policy.view" /><label className="row small"><input type="checkbox" checked={outstandingOnly} onChange={(e) => setOutstandingOnly(e.target.checked)} /> Only people still to sign</label></div>
          <table className="t" data-testid="signoff-people"><tbody>
            {people.slice(0, 60).map((x: any) => <tr key={x.id}><td><Link to={`/employees/${x.id}`}>{x.name}</Link><div className="tiny muted">{x.job_title} · {x.home}</div></td><td>{x.acknowledged_at ? <span className="pill ok">Signed {fmtDateTime(x.acknowledged_at)}</span> : <span className="pill warn">Not yet</span>}</td></tr>)}
          </tbody></table>
          {people.length > 60 && <p className="tiny muted">Showing 60 of {people.length}.</p>}
        </div>
      </div>
      <div className="card">
        <h2>Versions</h2>
        <table className="t"><thead><tr><th>Version</th><th>In force from</th><th>Published</th><th>Confirmations</th><th>What changed</th><th /></tr></thead><tbody>
          {data.versions.map((v: any) => <tr key={v.id}><td>{v.version_label}{v.id === cur?.id && <span className="pill ok" style={{ marginLeft: 6 }}>Current</span>}</td><td>{d(v.effective_date)}</td>
            <td>{v.published_at ? `${fmtDateTime(v.published_at)}, ${v.published_by_name}` : <span className="pill">Draft</span>}</td><td>{v.acknowledgements}</td><td className="small">{v.change_summary}</td>
            <td>{!v.published_at && data.canManage && <button className="btn small primary" onClick={() => publish(v.id)}>Publish</button>}</td></tr>)}
        </tbody></table>
      </div>
      {ver && <VersionModal policyId={p.id} onClose={() => setVer(false)} onDone={(n) => { setVer(false); toast(n == null ? 'Saved as a draft.' : `Published. ${n} people asked to sign.`, 'ok'); reload(); }} />}
      {edit && <PolicyModal p={{ ...p, audience: data.audience }} jobRoles={jr.data?.jobRoles ?? []} onClose={() => setEdit(false)} onDone={() => { setEdit(false); toast('Saved.', 'ok'); reload(); }} />}
    </>
  );
}

function VersionModal({ policyId, onClose, onDone }: { policyId: number; onClose: () => void; onDone: (notified: number | null) => void }) {
  const { meta } = useApp();
  const [f, setF] = useState({ versionLabel: '', effectiveDate: meta?.today ?? '', body: '', changeSummary: '', requiresSignoff: true, signoffDue: '', publish: true });
  const [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    try {
      const r = await post(`/policies/${policyId}/versions`, { ...f, signoffDue: f.signoffDue || null, document: file ? { fileName: file.name, contentBase64: await readBase64(file) } : null });
      onDone(f.publish ? r.notified : null);
    } catch (e) { setErr(e); }
  };
  return (
    <Modal wide title="Add a new version" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>{f.publish ? 'Publish' : 'Save draft'}</button></>}>
      <ErrorBox error={err} />
      <div className="grid2">
        <label className="field">Version<input placeholder="for example 2.0" value={f.versionLabel} onChange={(e) => setF({ ...f, versionLabel: e.target.value })} /></label>
        <label className="field">In force from<input type="date" value={f.effectiveDate} onChange={(e) => setF({ ...f, effectiveDate: e.target.value })} /></label>
      </div>
      <label className="field">What changed<input value={f.changeSummary} onChange={(e) => setF({ ...f, changeSummary: e.target.value })} /></label>
      <label className="field">Policy text<span className="hint">Paste the text, attach a PDF, or both.</span><textarea rows={8} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></label>
      <label className="field">PDF (optional)<input type="file" accept="application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
      <label className="row small"><input type="checkbox" checked={f.requiresSignoff} onChange={(e) => setF({ ...f, requiresSignoff: e.target.checked })} /> Ask people to read and confirm it</label>
      {f.requiresSignoff && <label className="field">Confirm by (optional)<span className="hint">No deadline is assumed until Ashmere sets one.</span><input type="date" value={f.signoffDue} onChange={(e) => setF({ ...f, signoffDue: e.target.value })} /></label>}
      <label className="row small"><input type="checkbox" checked={f.publish} onChange={(e) => setF({ ...f, publish: e.target.checked })} /> Publish now (otherwise saved as a draft)</label>
    </Modal>
  );
}

// =============================================================================================== recruitment

export function RecruitmentPage() {
  const { toast, can } = useApp();
  const nav = useNavigate();
  const [tab, setTab] = useState<'vacancies' | 'starters'>('vacancies');
  const [loc, setLoc] = useState<number | null>(useDefaultHome('recruitment.view'));
  const [status, setStatus] = useState('');
  const { data, error, reload } = useLoad(() => api<any>(`/recruitment/vacancies?${qs({ location: loc, status: status || null })}`), [loc, status]);
  const starters = useLoad(() => (can('employee.view') ? api<any[]>('/recruitment/new-starters') : Promise.resolve([])), []);
  const [add, setAdd] = useState(false);
  return (
    <>
      <div className="page-head"><div><h1>Recruitment and new starters</h1><p>Vacancies by home, candidates through each stage, and the new starter checklist once someone accepts. Stages and the checklist are examples until Ashmere confirms its process. Only fictional candidates can be entered here.</p></div>
        {data?.canManage && <button className="btn primary" onClick={() => setAdd(true)}>Add a vacancy</button>}</div>
      <div className="tabs" role="tablist">{([['vacancies', 'Vacancies'], ['starters', `New starters${starters.data?.length ? ` (${starters.data.length})` : ''}`]] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
      {tab === 'vacancies' && <>
        <div className="rota-toolbar"><HomeFilter value={loc} onChange={setLoc} perm="recruitment.view" />
          <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Any status</option>{Object.entries(VAC).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></div>
        {error ? <ErrorBox error={error} /> : !data ? <Loading /> : (
          <div className="card"><table className="t" data-testid="vacancies-table"><thead><tr><th>Vacancy</th><th>Home</th><th>Status</th><th>Candidates</th><th>Closes</th></tr></thead><tbody>
            {data.vacancies.length === 0 ? <tr><td colSpan={5}><Empty>No vacancies.</Empty></td></tr> : data.vacancies.map((v: any) => (
              <tr key={v.id} className="clickable" onClick={() => nav(`/recruitment/${v.id}`)}>
                <td><Link to={`/recruitment/${v.id}`}><strong>{v.title}</strong></Link><div className="tiny muted">{v.job_role} · {v.contract_type === 'bank' ? 'Bank' : v.minutes_week ? `${v.minutes_week / 60} hours a week` : 'Contracted'} · {v.positions} post{v.positions > 1 ? 's' : ''}</div></td>
                <td>{v.home}</td><td><Pill map={VAC} k={v.status} /></td>
                <td className="small">{Object.keys(v.stages).length ? Object.entries(v.stages).map(([k, n]) => `${STAGE[k]?.[0] ?? k} ${n}`).join(' · ') : <span className="muted">None yet</span>}</td>
                <td>{d(v.closes_on)}</td></tr>
            ))}
          </tbody></table></div>
        )}
      </>}
      {tab === 'starters' && (starters.error ? <ErrorBox error={starters.error} /> : !starters.data ? <Loading /> : (
        <div className="card"><h2>New starters: readiness for the first shift</h2>
          {starters.data.length === 0 ? <Empty>No open new starter checklists.</Empty> : <table className="t"><thead><tr><th>New starter</th><th>Starts</th><th>Readiness</th><th>Open items</th><th>Before first shift</th></tr></thead><tbody>
            {starters.data.map((s: any) => <tr key={s.id}><td><Link to={`/employees/${s.id}?tab=checks`}><strong>{s.name}</strong></Link><div className="tiny muted">{s.employee_no} · {s.job_title} · {s.home}</div></td><td>{d(s.start_date)}</td><td>{s.readiness && <ReadinessPill r={s.readiness} />}{s.readiness?.missingChecks?.length > 0 && <div className="tiny muted">{s.readiness.missingChecks.join(', ')}</div>}</td><td>{s.open} of {s.total}</td>
              <td>{s.outstandingBeforeFirstShift ? <span className="pill warn">{s.outstandingBeforeFirstShift} open</span> : <span className="pill ok">All done</span>}</td></tr>)}
          </tbody></table>}
        </div>
      ))}
      {add && <VacancyModal onClose={() => setAdd(false)} onDone={(id) => { setAdd(false); toast('Vacancy added.', 'ok'); reload(); nav(`/recruitment/${id}`); }} />}
    </>
  );
}

function VacancyModal({ v, onClose, onDone }: { v?: any; onClose: () => void; onDone: (id: number) => void }) {
  const { meta, me } = useApp();
  const perm = me?.permissions['recruitment.manage'];
  const homes = (meta?.locations ?? []).filter((l) => l.kind === 'home' && (perm === 'all' || (Array.isArray(perm) && perm.includes(l.id))));
  const [f, setF] = useState({ title: v?.title ?? '', jobRoleId: v?.job_role_id ?? meta?.jobRoles?.[0]?.id, locationId: v?.location_id ?? homes[0]?.id, contractType: v?.contract_type ?? 'contracted', hours: v?.minutes_week ? String(v.minutes_week / 60) : '',
    positions: v?.positions ?? 1, status: v?.status ?? 'open', closesOn: v?.closes_on ?? '', notes: v?.notes ?? '' });
  const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    try {
      const r = await post('/recruitment/vacancies', { id: v?.id ?? null, title: f.title, jobRoleId: Number(f.jobRoleId), locationId: Number(f.locationId), contractType: f.contractType, minutesWeek: f.contractType === 'bank' || !f.hours ? null : Math.round(Number(f.hours) * 60),
        positions: Number(f.positions), status: f.status, closesOn: f.closesOn || null, notes: f.notes });
      onDone(r.id);
    } catch (e) { setErr(e); }
  };
  return (
    <Modal title={v ? 'Edit vacancy' : 'Add a vacancy'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save</button></>}>
      <ErrorBox error={err} />
      <label className="field">Title<input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
      <div className="grid2">
        <label className="field">Home<select value={f.locationId} onChange={(e) => setF({ ...f, locationId: Number(e.target.value) })}>{homes.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</select></label>
        <label className="field">Job role<select value={f.jobRoleId} onChange={(e) => setF({ ...f, jobRoleId: Number(e.target.value) })}>{(meta?.jobRoles ?? []).map((j: any) => <option key={j.id} value={j.id}>{j.name}</option>)}</select></label>
        <label className="field">Contract<select value={f.contractType} onChange={(e) => setF({ ...f, contractType: e.target.value })}><option value="contracted">Contracted</option><option value="bank">Bank</option></select></label>
        {f.contractType === 'contracted' && <label className="field">Hours a week<input type="number" min={0} step={0.5} value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value })} /></label>}
        <label className="field">Posts<input type="number" min={1} max={50} value={f.positions} onChange={(e) => setF({ ...f, positions: Number(e.target.value) })} /></label>
        <label className="field">Status<select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>{Object.entries(VAC).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="field">Closing date<input type="date" value={f.closesOn} onChange={(e) => setF({ ...f, closesOn: e.target.value })} /></label>
      </div>
      <label className="field">Notes<input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
    </Modal>
  );
}

const PIPE = ['applied', 'shortlisted', 'interview', 'offered', 'accepted'];

export function VacancyDetailPage() {
  const { id } = useParams();
  const { toast } = useApp();
  const { data, error, reload } = useLoad(() => api<any>(`/recruitment/vacancies/${id}`), [id]);
  const [addC, setAddC] = useState(false);
  const [edit, setEdit] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const v = data.vacancy;
  const closed = data.candidates.filter((c: any) => !PIPE.includes(c.stage));
  return (
    <>
      <Link to="/recruitment" className="small">← Recruitment</Link>
      <div className="page-head"><div><h1>{v.title} <Pill map={VAC} k={v.status} /></h1><p>{v.home} · {v.job_role} · {v.contract_type === 'bank' ? 'Bank' : v.minutes_week ? `${v.minutes_week / 60} hours a week` : 'Contracted'} · {v.positions} post{v.positions > 1 ? 's' : ''}{v.closes_on ? ` · closes ${d(v.closes_on)}` : ''}</p></div>
        {data.canManage && <div className="row"><button className="btn" onClick={() => setEdit(true)}>Edit</button><button className="btn primary" onClick={() => setAddC(true)}>Add a candidate</button></div>}</div>
      <div className="pipeline" data-testid="pipeline">
        {PIPE.map((s) => {
          const list = data.candidates.filter((c: any) => c.stage === s);
          return (
            <div key={s} className="pipe-col"><div className="pipe-head">{STAGE[s][0]} <span className="muted">{list.length}</span></div>
              {list.map((c: any) => <button key={c.id} className="pipe-card" onClick={() => setOpen(c.id)}><strong>{c.first_name} {c.last_name}</strong><div className="tiny muted">{c.source}</div>{c.interview_at && s === 'interview' && <div className="tiny">Interview {fmtDateTime(c.interview_at)}</div>}</button>)}
            </div>
          );
        })}
      </div>
      {closed.length > 0 && <div className="card"><h2>Closed</h2><table className="t"><tbody>{closed.map((c: any) => <tr key={c.id}><td><button className="linkish" onClick={() => setOpen(c.id)}>{c.first_name} {c.last_name}</button></td><td><Pill map={STAGE} k={c.stage} /></td><td>{c.employee_id && <Link to={`/employees/${c.employee_id}?tab=checks`}>{c.employee_no}</Link>}</td></tr>)}</tbody></table></div>}
      {addC && <CandidateModal vacancyId={v.id} onClose={() => setAddC(false)} onDone={() => { setAddC(false); toast('Candidate added.', 'ok'); reload(); }} />}
      {edit && <VacancyModal v={v} onClose={() => setEdit(false)} onDone={() => { setEdit(false); toast('Saved.', 'ok'); reload(); }} />}
      {open && <CandidateDrawer id={open} onClose={() => setOpen(null)} onChanged={reload} />}
    </>
  );
}

function CandidateModal({ vacancyId, onClose, onDone }: { vacancyId: number; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ firstName: '', lastName: '', email: '', phone: '', source: '' });
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title="Add a candidate" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={async () => { try { await post(`/recruitment/vacancies/${vacancyId}/candidates`, f); onDone(); } catch (e) { setErr(e); } }}>Add</button></>}>
      <ErrorBox error={err} />
      <p className="tiny muted">Test environment: fictional people only (an @example.test email and a 07700 900xxx number).</p>
      <div className="grid2">
        <label className="field">First name<input value={f.firstName} onChange={(e) => setF({ ...f, firstName: e.target.value })} /></label>
        <label className="field">Last name<input value={f.lastName} onChange={(e) => setF({ ...f, lastName: e.target.value })} /></label>
        <label className="field">Email<input value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
        <label className="field">Phone<input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></label>
      </div>
      <label className="field">Where they heard about the job<input value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} /></label>
    </Modal>
  );
}

function CandidateDrawer({ id, onClose, onChanged }: { id: number; onClose: () => void; onChanged: () => void }) {
  const { toast, meta } = useApp();
  const nav = useNavigate();
  const { data, error, reload } = useLoad(() => api<any>(`/recruitment/candidates/${id}`), [id]);
  const [move, setMove] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [interviewAt, setInterviewAt] = useState('');
  const [start, setStart] = useState({ startDate: '', open: false });
  const [err, setErr] = useState<unknown>(null);
  const refresh = () => { reload(); onChanged(); };
  if (error) return <Drawer title="Candidate" onClose={onClose}><ErrorBox error={error} /></Drawer>;
  if (!data) return <Drawer title="Candidate" onClose={onClose}><Loading /></Drawer>;
  const c = data.candidate;
  const doMove = async () => {
    try { await post(`/recruitment/candidates/${id}/stage`, { stage: move, note: note || undefined, interviewAt: move === 'interview' && interviewAt ? londonToIso(interviewAt) : undefined }); setMove(null); setNote(''); toast('Updated.', 'ok'); refresh(); } catch (e) { setErr(e); }
  };
  const addNote = async () => { try { await post(`/recruitment/candidates/${id}/notes`, { note }); setNote(''); refresh(); } catch (e) { setErr(e); } };
  const createStarter = async () => {
    try { const r = await post(`/recruitment/candidates/${id}/start`, { startDate: start.startDate }); toast(`Employee record ${r.employeeNo} created with a new starter checklist.`, 'ok'); onChanged(); nav(`/employees/${r.employeeId}?tab=checks`); } catch (e) { setErr(e); }
  };
  return (
    <Drawer title={`${c.first_name} ${c.last_name}`} onClose={onClose}>
      <ErrorBox error={err} />
      <dl className="dl"><dt>Vacancy</dt><dd>{data.vacancy.title} · {data.vacancy.home}</dd><dt>Stage</dt><dd><Pill map={STAGE} k={c.stage} /></dd>{c.contactHidden ? <><dt>Contact details</dt><dd className="muted small">Only people who manage recruitment for this home see these.</dd></> : <><dt>Email</dt><dd>{c.email}</dd><dt>Phone</dt><dd>{c.phone || '—'}</dd></>}
        {c.interview_at && <><dt>Interview</dt><dd>{fmtDateTime(c.interview_at)}</dd></>}{c.employee_id && <><dt>Employee record</dt><dd><Link to={`/employees/${c.employee_id}?tab=checks`}>{c.employee_no}</Link></dd></>}</dl>
      {data.canManage && c.next.length > 0 && <div className="stack" style={{ marginTop: 12 }}>
        <div className="row" style={{ flexWrap: 'wrap' }}>{c.next.map((s: string) => <button key={s} className={`btn small ${move === s ? 'primary' : ''}`} onClick={() => setMove(s)}>Move to {STAGE[s][0].toLowerCase()}</button>)}</div>
        {move && <>
          {move === 'interview' && <label className="field">Interview date and time<input type="datetime-local" value={interviewAt || isoToLondonLocal(c.interview_at)} onChange={(e) => setInterviewAt(e.target.value)} /></label>}
          <label className="field">{['rejected', 'withdrawn'].includes(move) ? 'Why' : 'Note (optional)'}<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <button className="btn primary small" onClick={doMove}>Confirm</button>
        </>}
      </div>}
      {data.canCreateEmployee && <div className="card" style={{ marginTop: 12 }}>
        <h3>Set up as a new starter</h3>
        <p className="small">Creates their employee record with the normal checks and starts the new starter checklist.</p>
        <label className="field">Start date<input type="date" min={meta?.today} value={start.startDate} onChange={(e) => setStart({ ...start, startDate: e.target.value })} /></label>
        <button className="btn primary small" disabled={!start.startDate} onClick={createStarter}>Create employee record</button>
      </div>}
      {data.canManage && !move && <div className="row" style={{ marginTop: 12 }}><input aria-label="Note" placeholder="Add a note" style={{ flex: 1 }} value={note} onChange={(e) => setNote(e.target.value)} /><button className="btn small" disabled={!note.trim()} onClick={addNote}>Add</button></div>}
      <h3 style={{ marginTop: 14 }}>History</h3>
      <table className="t"><tbody>{data.events.map((e: any) => <tr key={e.id}><td className="small">{fmtDateTime(e.at)}</td><td className="small">{e.kind === 'stage' ? <>{e.from_stage ? `${STAGE[e.from_stage]?.[0]} → ` : ''}<strong>{STAGE[e.to_stage]?.[0]}</strong></> : 'Note'}{e.detail && <div className="tiny muted">{e.detail}</div>}</td><td className="tiny muted">{e.by_name}</td></tr>)}</tbody></table>
    </Drawer>
  );
}
