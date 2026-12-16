import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, post, put, qs } from '../../api';
import { useApp } from '../../app-context';
import { fmtDate, fmtDateTime } from '../../format';
import { Empty, ErrorBox, ExamplePill, Loading, Modal, useLoad } from '../../components/ui';
import { HomeFilter, TRAINING_STATE, readBase64, useDefaultHome } from './common';
import { ApproveExample } from './People';

const SHORT: Record<string, string> = { valid: '✓', due_soon: '!', expired: '✕', missing: '–', awaiting_verification: '?', rejected: '✕', not_required: '·', competent: '✓', not_yet_competent: '✕', not_assessed: '–', review_due: '!', review_overdue: '!' };
const DELIVERY: Record<string, string> = { not_set: 'Not set', classroom: 'Classroom', online: 'Online', practical: 'Practical', mixed: 'Mixed' };

/** Training matrix and competency: role-based requirements, verified records, competency assessments and reports. */
export function TrainingPage() {
  const { can } = useApp();
  const [tab, setTab] = useState<'matrix' | 'verify' | 'report' | 'setup'>('matrix');
  const [loc, setLoc] = useState<number | null>(useDefaultHome('training.view'));
  const queue = useLoad(() => can('training.verify') ? api<any[]>('/training/verification') : Promise.resolve([]), [tab]);
  const tabs: [typeof tab, string][] = [['matrix', 'Training matrix'], ...(can('training.verify') ? [['verify', `Certificates to check${queue.data?.length ? ` (${queue.data.length})` : ''}`]] as [typeof tab, string][] : []), ['report', 'HR and quality report'], ['setup', 'Courses & competencies']];
  return (
    <>
      <div className="page-head"><div><h1>Training and competency</h1><p>What each role needs, who holds it, and what is missing or out of date. Courses, requirements and competencies here are examples until Ashmere confirms them; no renewal interval is assumed.</p></div></div>
      <div className="tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
      {tab !== 'setup' && tab !== 'verify' && <div className="rota-toolbar"><HomeFilter value={loc} onChange={setLoc} perm="training.view" /></div>}
      {tab === 'matrix' && <Matrix loc={loc} />}
      {tab === 'verify' && <Verify rows={queue.data} error={queue.error} reload={queue.reload} />}
      {tab === 'report' && <Report loc={loc} />}
      {tab === 'setup' && <Setup />}
    </>
  );
}

function Matrix({ loc }: { loc: number | null }) {
  const { meta } = useApp();
  const [jobRole, setJobRole] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const [gapsOnly, setGapsOnly] = useState(false);
  const { data, error } = useLoad(() => api<any>(`/training/matrix?${qs({ location: loc, jobRole })}`), [loc, jobRole]);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const bad = (s: string) => ['expired', 'missing', 'rejected', 'not_yet_competent', 'not_assessed', 'due_soon', 'awaiting_verification', 'review_due'].includes(s);
  const rows = data.rows.filter((r: any) => (!search || r.name.toLowerCase().includes(search.toLowerCase())) && (!gapsOnly || r.cells.some((c: any) => bad(c.state)) || r.competencies.some((c: any) => bad(c.state))));
  return (
    <>
      <div className="kpis">
        <div className={`kpi ${data.compliancePercent >= 90 ? 'good' : 'warn'}`}><div className="v">{data.compliancePercent}%</div><div className="l">Required training valid</div></div>
        <div className="kpi"><div className="v">{data.summary.required}</div><div className="l">Required (person × course)</div></div>
        <div className={`kpi ${data.summary.expired ? 'bad' : 'good'}`}><div className="v">{data.summary.expired}</div><div className="l">Expired</div></div>
        <div className={`kpi ${data.summary.missing ? 'bad' : 'good'}`}><div className="v">{data.summary.missing}</div><div className="l">Missing</div></div>
        <div className={`kpi ${data.summary.dueSoon ? 'warn' : 'good'}`}><div className="v">{data.summary.dueSoon}</div><div className="l">Due in {data.warnDays} days <ExamplePill /></div></div>
        <div className="kpi"><div className="v">{data.summary.awaiting}</div><div className="l">Awaiting a certificate check</div></div>
      </div>
      <div className="rota-toolbar">
        <select aria-label="Job role" value={jobRole ?? ''} onChange={(e) => setJobRole(e.target.value ? Number(e.target.value) : null)}><option value="">All job roles</option>{(meta?.jobRoles ?? []).map((j: any) => <option key={j.id} value={j.id}>{j.name}</option>)}</select>
        <input aria-label="Search" placeholder="Search employee" value={search} onChange={(e) => setSearch(e.target.value)} />
        <label className="row small"><input type="checkbox" checked={gapsOnly} onChange={(e) => setGapsOnly(e.target.checked)} /> Only people with something to do</label>
      </div>
      <div className="card">
        <div className="legend">{['valid', 'due_soon', 'expired', 'missing', 'awaiting_verification', 'not_required'].map((s) => <span key={s}><span className={`mc ${s}`}>{SHORT[s]}</span> {TRAINING_STATE[s][0]}</span>)}</div>
        <div className="matrix-wrap">
          <table className="matrix" data-testid="training-matrix"><thead><tr><th className="name">Employee</th>
            {data.courses.map((c: any) => <th key={`c${c.id}`} className="rot" title={c.renewal_months ? `Renew every ${c.renewal_months} months` : 'Renewal interval not set'}><div>{c.name}</div></th>)}
            {data.competencies.map((c: any) => <th key={`k${c.id}`} className="rot" style={{ background: 'var(--teal-tint)' }}><div>{c.name}</div></th>)}
          </tr></thead>
            <tbody>{rows.length === 0 ? <tr><td className="name">No one matches.</td></tr> : rows.map((r: any) => (
              <tr key={r.id}><td className="name"><Link to={`/employees/${r.id}?tab=training`}>{r.name}</Link><div className="tiny muted">{r.job_title} · {r.base_home}</div></td>
                {r.cells.map((c: any) => <td key={c.courseId} className="cell" title={`${TRAINING_STATE[c.state]?.[0] ?? c.state}${c.completedOn ? `, completed ${fmtDate(c.completedOn, { year: true })}` : ''}${c.expiresOn ? `, expires ${fmtDate(c.expiresOn, { year: true })}` : ''}${c.level === 'recommended' ? ' (recommended)' : ''}`}><span className={`mc ${c.state}`}>{SHORT[c.state] ?? '?'}</span></td>)}
                {r.competencies.map((c: any) => <td key={`k${c.competencyId}`} className="cell" title={`${TRAINING_STATE[c.state]?.[0] ?? c.state}${c.assessedOn ? `, assessed ${fmtDate(c.assessedOn, { year: true })}` : ''}`}><span className={`mc ${c.state}`}>{SHORT[c.state] ?? '?'}</span></td>)}
              </tr>
            ))}</tbody></table>
        </div>
        <p className="tiny muted">{rows.length} people shown. Hover a cell for dates. Only verified records count as valid. Expiry dates come from the certificate unless Ashmere sets a renewal interval for the course.</p>
      </div>
    </>
  );
}

function Verify({ rows, error, reload }: { rows: any[] | null; error: unknown; reload: () => void }) {
  const [v, setV] = useState<{ r: any; ok: boolean } | null>(null);
  const { toast } = useApp();
  if (error) return <ErrorBox error={error} />;
  if (!rows) return <Loading />;
  return (
    <div className="card">
      <h2>Certificates waiting to be checked</h2>
      {rows.length === 0 ? <Empty>Nothing waiting.</Empty> : (
        <table className="t"><thead><tr><th>Employee</th><th>Course</th><th>Completed</th><th>Expiry entered</th><th>Certificate</th><th>Sent</th><th /></tr></thead><tbody>
          {rows.map((r) => (
            <tr key={r.id} data-testid="verify-row">
              <td><Link to={`/employees/${r.employee_id}?tab=training`}><strong>{r.employee}</strong></Link><div className="tiny muted">{r.base_home}</div></td>
              <td>{r.course}</td><td>{fmtDate(r.completed_on, { year: true })}</td><td>{r.expires_on ? fmtDate(r.expires_on, { year: true }) : '—'}</td>
              <td>{r.certificate_document_id ? <a href={`/api/documents/${r.certificate_document_id}/file`} target="_blank" rel="noreferrer">Open</a> : <span className="muted">None</span>}</td>
              <td className="small">{r.submitted_by}, {fmtDateTime(r.submitted_at)}{r.submitted_via === 'staff_app' && <div className="tiny muted">From the Staff App</div>}</td>
              <td><div className="row"><button className="btn small primary" onClick={() => setV({ r, ok: true })}>Verify</button><button className="btn small" onClick={() => setV({ r, ok: false })}>Reject</button></div></td>
            </tr>
          ))}
        </tbody></table>
      )}
      <p className="tiny muted">You cannot verify your own training. Who verified each record, and when, is kept with the record.</p>
      {v && <VerifyModal r={v.r} ok={v.ok} onClose={() => setV(null)} onDone={() => { setV(null); toast(v.ok ? 'Record verified.' : 'Record rejected; the person has been told.', 'ok'); reload(); }} />}
    </div>
  );
}

export function VerifyModal({ r, ok, onClose, onDone }: { r: any; ok: boolean; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [expiresOn, setExpiresOn] = useState(r.expires_on ?? '');
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title={`${ok ? 'Verify' : 'Reject'}: ${r.course} for ${r.employee ?? ''}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className={`btn ${ok ? 'primary' : 'danger'}`} disabled={!ok && note.trim().length < 3} onClick={async () => { try { await post(`/training/records/${r.id}/verify`, { verified: ok, note: note || undefined, expiresOn: ok && !r.renewal_months ? expiresOn || null : undefined }); onDone(); } catch (e) { setErr(e); } }}>{ok ? 'Verify' : 'Reject'}</button></>}>
      <ErrorBox error={err} />
      {ok && !r.renewal_months && <label className="field">Expiry date shown on the certificate (if any)<input type="date" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} /></label>}
      <label className="field">{ok ? 'Note (optional)' : 'Reason (the person will see this)'}<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
    </Modal>
  );
}

function Report({ loc }: { loc: number | null }) {
  const { data, error } = useLoad(() => api<any>(`/training/report?${qs({ location: loc })}`), [loc]);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  return (
    <>
      <div className="kpis">
        <div className={`kpi ${data.compliancePercent >= 90 ? 'good' : 'warn'}`}><div className="v">{data.compliancePercent}%</div><div className="l">Required training valid</div></div>
        <div className={`kpi ${data.summary.expired ? 'bad' : 'good'}`}><div className="v">{data.summary.expired}</div><div className="l">Expired</div></div>
        <div className={`kpi ${data.summary.missing ? 'bad' : 'good'}`}><div className="v">{data.summary.missing}</div><div className="l">Missing</div></div>
        <div className={`kpi ${data.summary.dueSoon ? 'warn' : 'good'}`}><div className="v">{data.summary.dueSoon}</div><div className="l">Due soon</div></div>
        <div className="kpi"><div className="v">{data.summary.awaiting}</div><div className="l">Awaiting a check</div></div>
      </div>
      <div className="grid2">
        <div className="card"><h2>By course</h2><table className="t"><thead><tr><th>Course</th><th>Renewal</th><th>Required</th><th>Valid</th><th>Due soon</th><th>Expired</th><th>Missing</th><th>%</th></tr></thead><tbody>
          {data.byCourse.map((c: any) => <tr key={c.course}><td>{c.course}</td><td className="small">{c.renewal}</td><td>{c.required}</td><td>{c.ok}</td><td>{c.dueSoon}</td><td>{c.expired}</td><td>{c.missing}</td><td><strong>{c.percent}%</strong></td></tr>)}
        </tbody></table></div>
        <div className="card"><h2>By home</h2><table className="t"><thead><tr><th>Home</th><th>Required</th><th>Valid</th><th>%</th></tr></thead><tbody>
          {data.byHome.map((h: any) => <tr key={h.home}><td>{h.home}</td><td>{h.required}</td><td>{h.ok}</td><td><strong>{h.percent}%</strong></td></tr>)}
        </tbody></table></div>
        <div className="card"><h2>Expired or missing</h2>{data.gaps.length === 0 ? <Empty>None.</Empty> : <table className="t"><tbody>{data.gaps.slice(0, 40).map((g: any, i: number) => <tr key={i}><td><Link to={`/employees/${g.employeeId}?tab=training`}>{g.employee}</Link><div className="tiny muted">{g.jobTitle} · {g.home}</div></td><td>{g.course}</td><td><span className={`pill ${TRAINING_STATE[g.state]?.[1]}`}>{TRAINING_STATE[g.state]?.[0]}</span>{g.expiresOn && <div className="tiny muted">{fmtDate(g.expiresOn, { year: true })}</div>}</td></tr>)}</tbody></table>}</div>
        <div className="card"><h2>Due soon</h2>{data.dueSoon.length === 0 ? <Empty>None.</Empty> : <table className="t"><tbody>{data.dueSoon.map((g: any, i: number) => <tr key={i}><td>{g.employee}<div className="tiny muted">{g.home}</div></td><td>{g.course}</td><td>{fmtDate(g.expiresOn, { year: true })}</td></tr>)}</tbody></table>}
          <h2 style={{ marginTop: 14 }}>Competency gaps</h2>{data.competencyGaps.length === 0 ? <Empty>None.</Empty> : <table className="t"><tbody>{data.competencyGaps.map((g: any, i: number) => <tr key={i}><td>{g.employee}<div className="tiny muted">{g.home}</div></td><td>{g.competency}</td><td><span className={`pill ${TRAINING_STATE[g.state]?.[1]}`}>{TRAINING_STATE[g.state]?.[0]}</span></td></tr>)}</tbody></table>}</div>
      </div>
    </>
  );
}

function Setup() {
  const { can, toast, meta } = useApp();
  const { data, error, reload } = useLoad(() => api<any>('/training/catalogue'), []);
  const [course, setCourse] = useState<any>(null);
  const [comp, setComp] = useState<any>(null);
  const [req, setReq] = useState<{ course: any; role: any; level: string } | null>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const manage = can('training.manage');
  const roles = data.jobRoles ?? meta?.jobRoles ?? [];
  return (
    <>
      <div className="alert info small">Everything here is an <ExamplePill /> starting point for Ashmere to replace. The app does not hold any legal training requirement, renewal interval or expiry rule of its own. A course linked to a rota duty (for example Medication administration) is checked when someone is put on a shift with that duty; the check level is a setting.</div>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}><h2>Courses and which roles need them</h2>{manage && <button className="btn small primary" onClick={() => setCourse({})}>Add a course</button>}</div>
        <div className="matrix-wrap"><table className="matrix" data-testid="requirements"><thead><tr><th className="name">Course</th><th>Renewal</th><th>Evidence</th><th>Rota duty</th>{roles.map((r: any) => <th key={r.id} className="rot"><div>{r.name}</div></th>)}</tr></thead><tbody>
          {data.courses.map((c: any) => (
            <tr key={c.id}><td className="name"><strong>{c.name}</strong>{c.is_example && <> <ExamplePill /></>}{!c.active && <span className="pill">Inactive</span>}<div className="tiny muted">{c.category} · {DELIVERY[c.delivery]}</div>{manage && <button className="btn small ghost" onClick={() => setCourse(c)}>Edit</button>}</td>
              <td className="small">{c.renewal_months ? `${c.renewal_months} months` : <span className="muted">Not set</span>}</td><td className="small">{c.evidence_required ? 'Certificate' : 'Not needed'}</td><td className="small">{c.duty_tag ?? '—'}</td>
              {roles.map((r: any) => { const q = c.requirements.find((x: any) => x.jobRoleId === r.id); const level = q?.level ?? 'none'; return (
                <td key={r.id} className="cell">{manage ? <button className="btn small ghost" style={{ padding: '0 4px' }} aria-label={`${c.name} for ${r.name}: ${level}`} onClick={() => setReq({ course: c, role: r, level })}><span className={`mc ${level === 'required' ? 'valid' : level === 'recommended' ? 'due_soon' : 'not_required'}`}>{level === 'required' ? 'R' : level === 'recommended' ? 'r' : '·'}</span></button>
                  : <span className={`mc ${level === 'required' ? 'valid' : level === 'recommended' ? 'due_soon' : 'not_required'}`}>{level === 'required' ? 'R' : level === 'recommended' ? 'r' : '·'}</span>}</td>); })}
            </tr>
          ))}
        </tbody></table></div>
        <p className="tiny muted">R = required, r = recommended. Changing a requirement is recorded in the audit history.</p>
      </div>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}><h2>Competencies</h2>{manage && <button className="btn small primary" onClick={() => setComp({ requirements: [] })}>Add a competency</button>}</div>
        <table className="t"><thead><tr><th>Competency</th><th>Rota duty</th><th>Required for</th><th /></tr></thead><tbody>
          {data.competencies.map((c: any) => <tr key={c.id}><td><strong>{c.name}</strong>{c.is_example && <> <ExamplePill /></>}<div className="tiny muted">{c.description}</div></td><td className="small">{c.duty_tag ?? '—'}</td>
            <td className="small">{(c.requirements ?? []).map((r: any) => r.jobRole).join(', ') || '—'}</td><td>{manage && <button className="btn small" onClick={() => setComp(c)}>Edit</button>}</td></tr>)}
        </tbody></table>
        <p className="tiny muted">Competency is assessed by an authorised assessor (managers, HR or the training lead). A review date is entered by the assessor; none is assumed.</p>
      </div>
      {course && <CourseModal c={course} duties={data.dutyTags ?? []} onClose={() => setCourse(null)} onDone={() => { setCourse(null); toast('Course saved.', 'ok'); reload(); }} />}
      {comp && <CompetencyModal c={comp} roles={roles} duties={data.dutyTags ?? []} onClose={() => setComp(null)} onDone={() => { setComp(null); toast('Competency saved.', 'ok'); reload(); }} />}
      {req && <RequirementModal r={req} onClose={() => setReq(null)} onDone={() => { setReq(null); toast('Requirement changed.', 'ok'); reload(); }} />}
    </>
  );
}

function CourseModal({ c, duties, onClose, onDone }: { c: any; duties: string[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: c.name ?? '', category: c.category ?? '', delivery: c.delivery ?? 'not_set', renewalMonths: c.renewal_months ?? '', evidenceRequired: c.evidence_required ?? true, dutyTag: c.duty_tag ?? '', active: c.active ?? true, reason: '', approveExample: false });
  const [err, setErr] = useState<unknown>(null);
  const renewalChanged = c.id && String(c.renewal_months ?? '') !== String(f.renewalMonths);
  const save = async () => {
    const body = { name: f.name, category: f.category, delivery: f.delivery, renewalMonths: f.renewalMonths === '' ? null : Number(f.renewalMonths), evidenceRequired: f.evidenceRequired, dutyTag: f.dutyTag || null, active: f.active, reason: f.reason || undefined, approveExample: f.approveExample || undefined };
    try { if (c.id) await put(`/training/courses/${c.id}`, body); else await post('/training/courses', body); onDone(); } catch (e) { setErr(e); }
  };
  return (
    <Modal title={c.id ? `Edit course: ${c.name}` : 'Add a course'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={f.name.trim().length < 2 || (renewalChanged && f.reason.trim().length < 3)} onClick={save}>Save</button></>}>
      <ErrorBox error={err} />
      <div className="form-grid">
        <label className="field">Name<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="field">Category<input value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} /></label>
        <label className="field">Delivery<select value={f.delivery} onChange={(e) => setF({ ...f, delivery: e.target.value })}>{Object.entries(DELIVERY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="field">Renewal every (months)<span className="hint">Leave blank until Ashmere confirms it</span><input type="number" min={1} max={120} value={f.renewalMonths} onChange={(e) => setF({ ...f, renewalMonths: e.target.value })} /></label>
        <label className="field">Linked rota duty<select value={f.dutyTag} onChange={(e) => setF({ ...f, dutyTag: e.target.value })}><option value="">None</option>{duties.map((d) => <option key={d} value={d}>{d}</option>)}</select></label>
      </div>
      <label className="row small"><input type="checkbox" checked={f.evidenceRequired} onChange={(e) => setF({ ...f, evidenceRequired: e.target.checked })} /> A certificate is needed before the record can be verified</label>
      <label className="row small"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Active</label>
      {renewalChanged && <label className="field">Reason for changing the renewal interval<input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="For example: confirmed by the owner on …" /></label>}
      {c.is_example && <ApproveExample checked={f.approveExample} onChange={(v) => setF({ ...f, approveExample: v })} />}
    </Modal>
  );
}

function CompetencyModal({ c, roles, duties, onClose, onDone }: { c: any; roles: any[]; duties: string[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: c.name ?? '', description: c.description ?? '', dutyTag: c.duty_tag ?? '', active: c.active ?? true, jobRoleIds: (c.requirements ?? []).map((r: any) => r.jobRoleId) as number[], approveExample: false });
  const [err, setErr] = useState<unknown>(null);
  const save = async () => { try { const b = { ...f, dutyTag: f.dutyTag || null }; if (c.id) await put(`/training/competencies/${c.id}`, b); else await post('/training/competencies', b); onDone(); } catch (e) { setErr(e); } };
  return (
    <Modal title={c.id ? `Edit competency: ${c.name}` : 'Add a competency'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={f.name.trim().length < 2} onClick={save}>Save</button></>}>
      <ErrorBox error={err} />
      <label className="field">Name<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <label className="field">Description<input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
      <label className="field">Linked rota duty<select value={f.dutyTag} onChange={(e) => setF({ ...f, dutyTag: e.target.value })}><option value="">None</option>{duties.map((d) => <option key={d} value={d}>{d}</option>)}</select></label>
      <fieldset className="field"><legend>Required for</legend>{roles.map((r) => <label key={r.id} className="row small"><input type="checkbox" checked={f.jobRoleIds.includes(r.id)} onChange={(e) => setF({ ...f, jobRoleIds: e.target.checked ? [...f.jobRoleIds, r.id] : f.jobRoleIds.filter((x) => x !== r.id) })} /> {r.name}</label>)}</fieldset>
      {c.is_example && <ApproveExample checked={f.approveExample} onChange={(v) => setF({ ...f, approveExample: v })} />}
    </Modal>
  );
}

function RequirementModal({ r, onClose, onDone }: { r: { course: any; role: any; level: string }; onClose: () => void; onDone: () => void }) {
  const [level, setLevel] = useState(r.level);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title={`${r.course.name} for ${r.role.name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={level === r.level} onClick={async () => { try { await put('/training/requirements', { courseId: r.course.id, jobRoleId: r.role.id, level, reason }); onDone(); } catch (e) { setErr(e); } }}>Save</button></>}>
      <ErrorBox error={err} />
      <label className="field">Requirement<select value={level} onChange={(e) => setLevel(e.target.value)}><option value="required">Required</option><option value="recommended">Recommended</option><option value="none">Not needed</option></select></label>
      <label className="field">Reason (optional)<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
    </Modal>
  );
}

/** Training tab on an employee's profile. */
export function EmployeeTrainingTab({ employeeId, name }: { employeeId: number; name: string }) {
  const { meta, toast } = useApp();
  const { data, error, reload } = useLoad(() => api<any>(`/people/${employeeId}/training`), [employeeId]);
  const [add, setAdd] = useState<any>(null);
  const [assess, setAssess] = useState<any>(null);
  const [v, setV] = useState<{ r: any; ok: boolean } | null>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  return (
    <>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}><h2>Training for their role</h2>{data.can.manage && <button className="btn small primary" onClick={() => setAdd({})}>Add a training record</button>}</div>
        <table className="t"><thead><tr><th>Course</th><th>Need</th><th>State</th><th>Completed</th><th>Expires</th><th /></tr></thead><tbody>
          {data.courses.filter((c: any) => c.level || c.state !== 'not_required').map((c: any) => (
            <tr key={c.id} data-testid="course-row"><td>{c.name}{c.duty_tag && <div className="tiny muted">Rota duty: {c.duty_tag}</div>}</td><td className="small">{c.level === 'required' ? 'Required' : c.level === 'recommended' ? 'Recommended' : 'Not required'}</td>
              <td><span className={`pill ${TRAINING_STATE[c.state]?.[1]}`}>{TRAINING_STATE[c.state]?.[0] ?? c.state}</span></td>
              <td>{c.completedOn ? fmtDate(c.completedOn, { year: true }) : '—'}</td><td>{c.expiresOn ? fmtDate(c.expiresOn, { year: true }) : c.completedOn ? <span className="muted">No expiry recorded</span> : '—'}</td>
              <td>{data.can.manage && <button className="btn small" onClick={() => setAdd({ courseId: c.id })}>Add record</button>}</td></tr>
          ))}
        </tbody></table>
      </div>
      <div className="card"><h2>Competency</h2>
        <table className="t"><thead><tr><th>Competency</th><th>Need</th><th>State</th><th>Last assessed</th><th /></tr></thead><tbody>
          {data.competencies.filter((c: any) => c.required || c.state !== 'not_required').map((c: any) => (
            <tr key={c.id}><td>{c.name}</td><td className="small">{c.required ? 'Required' : 'Not required'}</td><td><span className={`pill ${TRAINING_STATE[c.state]?.[1]}`}>{TRAINING_STATE[c.state]?.[0] ?? c.state}</span></td>
              <td>{c.assessedOn ? fmtDate(c.assessedOn, { year: true }) : '—'}</td><td>{data.can.assess && <button className="btn small" onClick={() => setAssess({ competencyId: c.id, name: c.name })}>Record assessment</button>}</td></tr>
          ))}
        </tbody></table>
      </div>
      <div className="card"><h2>All training records</h2>
        {data.records.length === 0 ? <Empty>No training records.</Empty> : <table className="t"><thead><tr><th>Course</th><th>Completed</th><th>Expires</th><th>Status</th><th>Certificate</th><th /></tr></thead><tbody>
          {data.records.map((r: any) => (
            <tr key={r.id}><td>{r.course}<div className="tiny muted">{r.provider}</div></td><td>{fmtDate(r.completed_on, { year: true })}</td><td>{r.expires_on ? fmtDate(r.expires_on, { year: true }) : '—'}</td>
              <td><span className={`pill ${r.status === 'verified' ? 'ok' : r.status === 'rejected' ? 'bad' : 'info'}`}>{r.status === 'verified' ? 'Verified' : r.status === 'rejected' ? 'Rejected' : 'Awaiting check'}</span>
                {r.verified_by_name && <div className="tiny muted">{r.verified_by_name}, {fmtDateTime(r.verified_at)}</div>}{r.verification_note && <div className="tiny muted">“{r.verification_note}”</div>}</td>
              <td>{r.certificate_document_id ? <a href={`/api/documents/${r.certificate_document_id}/file`}>Open</a> : '—'}</td>
              <td>{data.can.verify && r.status === 'awaiting_verification' && <div className="row"><button className="btn small primary" onClick={() => setV({ r: { ...r, employee: name }, ok: true })}>Verify</button><button className="btn small" onClick={() => setV({ r: { ...r, employee: name }, ok: false })}>Reject</button></div>}</td></tr>
          ))}
        </tbody></table>}
        {data.assessments.length > 0 && <><h3>Assessments</h3><table className="t"><tbody>{data.assessments.map((a: any) => <tr key={a.id}><td>{a.competency}</td><td>{fmtDate(a.assessed_on, { year: true })}</td><td>{a.assessor_name}</td><td><span className={`pill ${a.outcome === 'competent' ? 'ok' : 'bad'}`}>{a.outcome === 'competent' ? 'Competent' : 'Not yet competent'}</span></td><td className="small">{a.notes}</td></tr>)}</tbody></table></>}
      </div>
      {add && <AddRecordModal employeeId={employeeId} courses={data.courses} preset={add} canVerify={data.can.verify} onClose={() => setAdd(null)} onDone={() => { setAdd(null); toast('Training record added.', 'ok'); reload(); }} />}
      {assess && <AssessModal employeeId={employeeId} a={assess} today={meta?.today ?? ''} onClose={() => setAssess(null)} onDone={() => { setAssess(null); toast('Assessment recorded.', 'ok'); reload(); }} />}
      {v && <VerifyModal r={v.r} ok={v.ok} onClose={() => setV(null)} onDone={() => { setV(null); reload(); }} />}
    </>
  );
}

function AddRecordModal({ employeeId, courses, preset, canVerify, onClose, onDone }: { employeeId: number; courses: any[]; preset: any; canVerify: boolean; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ courseId: preset.courseId ?? courses[0]?.id, completedOn: '', expiresOn: '', provider: '', verifyNow: canVerify });
  const [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const course = courses.find((c) => c.id === Number(f.courseId));
  const save = async () => {
    try {
      await post('/training/records', { employeeId, courseId: Number(f.courseId), completedOn: f.completedOn, expiresOn: f.expiresOn || null, provider: f.provider || undefined, verifyNow: f.verifyNow,
        certificate: file ? { fileName: file.name, contentBase64: await readBase64(file) } : null });
      onDone();
    } catch (e) { setErr(e); }
  };
  return (
    <Modal title="Add a training record" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!f.completedOn} onClick={save}>Save</button></>}>
      <ErrorBox error={err} />
      <div className="form-grid">
        <label className="field">Course<select value={f.courseId} onChange={(e) => setF({ ...f, courseId: Number(e.target.value) })}>{courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label className="field">Completed on<input type="date" value={f.completedOn} onChange={(e) => setF({ ...f, completedOn: e.target.value })} /></label>
        {!course?.renewal_months && <label className="field">Expiry on the certificate (if any)<input type="date" value={f.expiresOn} onChange={(e) => setF({ ...f, expiresOn: e.target.value })} /></label>}
        <label className="field">Provider<input value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value })} /></label>
      </div>
      <label className="field">Certificate{course?.evidence_required ? ' (needed to verify)' : ' (optional)'}<input type="file" accept=".pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
      {canVerify && <label className="row small"><input type="checkbox" checked={f.verifyNow} onChange={(e) => setF({ ...f, verifyNow: e.target.checked })} /> I have checked the evidence: mark as verified now</label>}
      {course?.renewal_months && <p className="tiny muted">The expiry date is worked out from the course's renewal interval ({course.renewal_months} months).</p>}
    </Modal>
  );
}

function AssessModal({ employeeId, a, today, onClose, onDone }: { employeeId: number; a: any; today: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ assessedOn: today, outcome: 'competent', reviewDue: '', notes: '' });
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title={`Assessment: ${a.name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={f.outcome === 'not_yet_competent' && f.notes.trim().length < 3} onClick={async () => { try { await post('/training/assessments', { employeeId, competencyId: a.competencyId, assessedOn: f.assessedOn, outcome: f.outcome, reviewDue: f.reviewDue || null, notes: f.notes || undefined }); onDone(); } catch (e) { setErr(e); } }}>Save</button></>}>
      <ErrorBox error={err} />
      <div className="form-grid">
        <label className="field">Assessed on<input type="date" value={f.assessedOn} onChange={(e) => setF({ ...f, assessedOn: e.target.value })} /></label>
        <label className="field">Outcome<select value={f.outcome} onChange={(e) => setF({ ...f, outcome: e.target.value })}><option value="competent">Competent</option><option value="not_yet_competent">Not yet competent</option></select></label>
        <label className="field">Review by (optional)<input type="date" value={f.reviewDue} onChange={(e) => setF({ ...f, reviewDue: e.target.value })} /></label>
      </div>
      <label className="field">Notes{f.outcome === 'not_yet_competent' ? ' (what is needed next)' : ''}<input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
      <p className="tiny muted">You cannot assess yourself. The assessment is recorded under your name.</p>
    </Modal>
  );
}
