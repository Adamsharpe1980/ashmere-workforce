import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, post, put, qs } from '../../api';
import { useApp } from '../../app-context';
import { addDays, fmtDate, fmtDateTime } from '../../format';
import { Empty, ErrorBox, ExamplePill, Loading, Modal, useLoad } from '../../components/ui';
import { FIT, HomeFilter, readBase64, useDefaultHome } from './common';

const ABS_STATUS: Record<string, [string, string]> = { open: ['Off now', 'bad'], closed: ['Returned', 'ok'], cancelled: ['Cancelled', ''] };
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;

/** Absence management: records, return dates, return-to-work and reports. Confidential parts are HR-only. */
export function AbsencePage() {
  const { meta } = useApp();
  const today = meta?.today ?? '';
  const [tab, setTab] = useState<'records' | 'report'>('records');
  const [loc, setLoc] = useState<number | null>(useDefaultHome('absence.view'));
  const [status, setStatus] = useState('');
  const [kind, setKind] = useState('');
  const types = useLoad(() => api<any[]>('/absence-types'), []);
  const list = useLoad(() => api<any[]>(`/absence-records?${qs({ location: loc, status, kind, from: addDays(today, -365) })}`), [loc, status, kind]);
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today);
  const report = useLoad(() => tab === 'report' ? api<any>(`/absence-report?${qs({ location: loc, from, to })}`) : Promise.resolve(null), [tab, loc, from, to]);
  const [adding, setAdding] = useState(false);
  return (
    <>
      <div className="page-head"><div><h1>Absence</h1><p>Sickness and other absence for everyone, one record per person across all homes. Sickness reasons, confidential notes and fit notes are only shown to HR.</p></div>
        <button className="btn primary" onClick={() => setAdding(true)}>Record an absence</button></div>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'records'} className={tab === 'records' ? 'on' : ''} onClick={() => setTab('records')}>Absence records</button>
        <button role="tab" aria-selected={tab === 'report'} className={tab === 'report' ? 'on' : ''} onClick={() => setTab('report')}>Reports</button>
      </div>
      <div className="rota-toolbar">
        <HomeFilter value={loc} onChange={setLoc} perm="absence.view" />
        {tab === 'records' ? <>
          <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Any status</option><option value="open">Off now</option><option value="closed">Returned</option><option value="cancelled">Cancelled</option></select>
          <select aria-label="Type" value={kind} onChange={(e) => setKind(e.target.value)}><option value="">Any type</option>{(types.data ?? []).map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}</select>
        </> : <>
          <label className="row small">From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="row small">To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </>}
      </div>
      {tab === 'records' && <>
        <ErrorBox error={list.error} />
        <div className="card">{!list.data ? <Loading /> : list.data.length === 0 ? <Empty>No absence records.</Empty> : <AbsenceTable rows={list.data} showName />}</div>
      </>}
      {tab === 'report' && <AbsenceReport data={report.data} error={report.error} />}
      {adding && <RecordAbsenceModal types={types.data ?? []} onClose={() => setAdding(false)} onDone={() => { setAdding(false); list.reload(); }} />}
    </>
  );
}

export function AbsenceTable({ rows, showName }: { rows: any[]; showName?: boolean }) {
  return (
    <table className="t"><thead><tr>{showName && <th>Employee</th>}<th>Type</th><th>Dates</th><th>Days</th><th>Return</th><th>Return to work</th><th>Status</th><th /></tr></thead><tbody>
      {rows.map((a) => (
        <tr key={a.id} data-testid="absence-row">
          {showName && <td><Link to={`/employees/${a.employee_id}?tab=absence`}><strong>{a.employee}</strong></Link><div className="tiny muted">{a.job_title} · {a.base_home}</div></td>}
          <td>{a.type_name}{a.source === 'staff_app' && <div className="tiny muted">Reported in the Staff App</div>}</td>
          <td>{fmtDate(a.start_date)}{a.end_date !== a.start_date ? ` – ${fmtDate(a.end_date, { year: true })}` : ''}</td>
          <td>{days(a.start_date, a.end_date)}</td>
          <td className="small">{a.actual_return_date ? `Back ${fmtDate(a.actual_return_date)}` : a.expected_return_date ? `Expected ${fmtDate(a.expected_return_date)}` : 'Not known'}</td>
          <td className="small">{!a.needs_return_to_work ? <span className="muted">Not needed</span> : a.rtw_date ? <span className="pill ok">Done {fmtDate(a.rtw_date)}</span> : a.status === 'closed' ? <span className="pill warn">Due</span> : <span className="muted">After return</span>}</td>
          <td><span className={`pill ${ABS_STATUS[a.status][1]}`}>{ABS_STATUS[a.status][0]}</span></td>
          <td><Link className="btn small" to={`/absence/${a.id}`}>Open</Link></td>
        </tr>
      ))}
    </tbody></table>
  );
}

function AbsenceReport({ data, error }: { data: any; error: unknown }) {
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const Small = ({ rows, empty }: { rows: any[]; empty: string }) => rows.length === 0 ? <Empty>{empty}</Empty> : (
    <table className="t"><tbody>{rows.map((a) => <tr key={a.id}><td><Link to={`/absence/${a.id}`}><strong>{a.employee}</strong></Link><div className="tiny muted">{a.base_home}</div></td><td className="small">{a.type_name} from {fmtDate(a.start_date)}</td>
      <td className="small">{a.actual_return_date ? `Back ${fmtDate(a.actual_return_date)}` : a.expected_return_date ? `Expected ${fmtDate(a.expected_return_date)}` : ''}</td></tr>)}</tbody></table>);
  return (
    <>
      <div className="kpis">
        <div className="kpi"><div className="v">{data.totals.episodes}</div><div className="l">Absence episodes</div></div>
        <div className="kpi"><div className="v">{data.totals.days}</div><div className="l">Calendar days</div></div>
        <div className="kpi"><div className="v">{data.totals.people}</div><div className="l">People</div></div>
        <div className={`kpi ${data.current.length ? 'bad' : 'good'}`}><div className="v">{data.current.length}</div><div className="l">Off now</div></div>
        <div className={`kpi ${data.awaitingReturnToWork.length ? 'warn' : 'good'}`}><div className="v">{data.awaitingReturnToWork.length}</div><div className="l">Return-to-work due</div></div>
        <div className={`kpi ${data.overdueReturn.length ? 'bad' : 'good'}`}><div className="v">{data.overdueReturn.length}</div><div className="l">Past expected return</div></div>
      </div>
      <div className="grid2">
        <div className="card"><h2>By home</h2><table className="t"><thead><tr><th>Home</th><th>Episodes</th><th>Days</th><th>People</th></tr></thead><tbody>{data.byHome.map((h: any) => <tr key={h.home}><td>{h.home}</td><td>{h.episodes}</td><td>{h.days}</td><td>{h.people}</td></tr>)}</tbody></table></div>
        <div className="card"><h2>By type</h2><table className="t"><thead><tr><th>Type</th><th>Episodes</th><th>Days</th></tr></thead><tbody>{data.byType.map((h: any) => <tr key={h.type}><td>{h.type}</td><td>{h.episodes}</td><td>{h.days}</td></tr>)}</tbody></table></div>
        <div className="card"><h2>Return-to-work due</h2><Small rows={data.awaitingReturnToWork} empty="None due." /></div>
        <div className="card"><h2>Long absences <span className="tiny muted">({data.longAbsenceDays}+ days)</span> <ExamplePill /></h2><Small rows={data.long} empty="None." /></div>
        <div className="card"><h2>Past their expected return</h2><Small rows={data.overdueReturn} empty="None." /></div>
        <div className="card"><h2>By person</h2><table className="t"><thead><tr><th>Employee</th><th>Episodes</th><th>Days</th></tr></thead><tbody>{data.byPerson.slice(0, 15).map((p: any) => <tr key={p.employeeId}><td><Link to={`/employees/${p.employeeId}?tab=absence`}>{p.employee}</Link><div className="tiny muted">{p.jobTitle} · {p.home}</div></td><td>{p.episodes}</td><td>{p.days}</td></tr>)}</tbody></table>
          <p className="tiny muted">Counts only. No trigger points or scores are applied: Ashmere's absence policy has not been confirmed.</p></div>
      </div>
    </>
  );
}

function RecordAbsenceModal({ types, onClose, onDone, employee }: { types: any[]; onClose: () => void; onDone: () => void; employee?: { id: number; name: string } }) {
  const { meta, toast } = useApp();
  const emps = useLoad(() => employee ? Promise.resolve([]) : api<any[]>('/people?status=active'), []);
  const [search, setSearch] = useState('');
  const [f, setF] = useState({ employeeId: employee?.id ?? 0, kind: 'sickness', startDate: meta?.today ?? '', endDate: meta?.today ?? '', notes: '', confidentialDetail: '' });
  const [err, setErr] = useState<unknown>(null);
  const list = (Array.isArray(emps.data) ? emps.data : (emps.data as any)?.rows ?? []).filter((e: any) => !search || e.name.toLowerCase().includes(search.toLowerCase())).slice(0, 8);
  const save = async () => {
    try { const r = await post<any>('/absence-records', { ...f, notes: f.notes || undefined, confidentialDetail: f.confidentialDetail || undefined }); toast(`Absence recorded.${r.vacated?.length ? ` ${r.vacated.length} shift(s) are now vacant for cover.` : ''}`, 'ok'); onDone(); } catch (e) { setErr(e); }
  };
  return (
    <Modal title={employee ? `Record an absence for ${employee.name}` : 'Record an absence'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!f.employeeId} onClick={save}>Record</button></>}>
      <ErrorBox error={err} />
      {!employee && <label className="field">Employee<input placeholder="Type a name" value={search} onChange={(e) => { setSearch(e.target.value); setF({ ...f, employeeId: 0 }); }} />
        {search && !f.employeeId && <div className="picklist">{list.map((e: any) => <button key={e.id} type="button" className="btn small ghost" onClick={() => { setF({ ...f, employeeId: e.id }); setSearch(e.name); }}>{e.name} <span className="tiny muted">{e.job_title ?? e.jobTitle} · {e.base_home ?? e.baseHome}</span></button>)}</div>}</label>}
      <div className="form-grid">
        <label className="field">Type<select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{types.map((t) => <option key={t.code} value={t.code}>{t.name}{t.is_example ? ' (example)' : ''}</option>)}</select></label>
        <label className="field">First day<input type="date" value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value, endDate: f.endDate < e.target.value ? e.target.value : f.endDate })} /></label>
        <label className="field">Last day expected off<input type="date" value={f.endDate} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></label>
      </div>
      <label className="field">Note (seen by managers)<input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="For example: phoned in" /></label>
      <label className="field">Confidential reason (HR only)<span className="hint">Health details go here, not in the note.</span><input value={f.confidentialDetail} onChange={(e) => setF({ ...f, confidentialDetail: e.target.value })} /></label>
      <div className="alert warn small">Their shifts in these dates that have not started will be taken off the rota and shown as vacant for cover.</div>
    </Modal>
  );
}

/** One absence: dates, return, return-to-work and documents. */
export function AbsenceDetailPage() {
  const { id } = useParams();
  const { toast, meta } = useApp();
  const { data, error, reload } = useLoad(() => api<any>(`/absence-records/${id}`), [id]);
  const [dialog, setDialog] = useState<string | null>(null);
  if (error) return <><div className="small"><Link to="/absence">← Absence</Link></div><ErrorBox error={error} /></>;
  if (!data) return <Loading />;
  const a = data.absence;
  const done = (msg: string) => { setDialog(null); toast(msg, 'ok'); reload(); };
  return (
    <>
      <div className="page-head">
        <div><div className="small"><Link to="/absence">← Absence</Link></div>
          <h1>{a.type_name}: {a.employee}</h1>
          <p>{a.job_title} · {a.base_home} · <span className={`pill ${ABS_STATUS[a.status][1]}`}>{ABS_STATUS[a.status][0]}</span></p></div>
        {data.can.record && a.status !== 'cancelled' && <div className="row">
          {a.status === 'open' && <><button className="btn" onClick={() => setDialog('dates')}>Change expected return</button><button className="btn primary" onClick={() => setDialog('return')}>Record return</button></>}
          {a.status === 'closed' && a.needs_return_to_work && <button className="btn primary" onClick={() => setDialog('rtw')}>{data.returnToWork ? 'Edit return-to-work' : 'Record return-to-work'}</button>}
          <button className="btn" onClick={() => setDialog('cancel')}>Cancel record</button>
        </div>}
      </div>
      <div className="grid2">
        <div className="card"><h2>Absence</h2>
          <dl className="dl">
            <dt>Dates</dt><dd>{fmtDate(a.start_date, { year: true })} to {fmtDate(a.end_date, { year: true })} ({days(a.start_date, a.end_date)} days)</dd>
            <dt>Expected return</dt><dd>{a.expected_return_date ? fmtDate(a.expected_return_date, { year: true }) : 'Not known'}</dd>
            <dt>Actual return</dt><dd>{a.actual_return_date ? fmtDate(a.actual_return_date, { year: true }) : a.status === 'open' ? 'Still off' : '—'}</dd>
            <dt>Recorded</dt><dd>{a.source === 'staff_app' ? 'Reported by the person in the Staff App' : `By ${a.recorded_by}`}, {fmtDateTime(a.created_at)}</dd>
            <dt>Note</dt><dd>{a.notes || '—'}</dd>
          </dl>
          {a.status === 'open' && meta?.today && a.expected_return_date && a.expected_return_date < meta.today && <div className="alert warn small">The expected return date has passed. Record their return or change the expected date.</div>}
        </div>
        <div className="card"><h2>Return-to-work</h2>
          {!a.needs_return_to_work ? <Empty>Not needed for this absence type (example setting).</Empty> : !data.returnToWork ? <Empty>{a.status === 'closed' ? 'Not recorded yet.' : 'Recorded after they return.'}</Empty> : (
            <dl className="dl">
              <dt>Meeting</dt><dd>{fmtDate(data.returnToWork.meeting_date, { year: true })} with {data.returnToWork.conducted_by_name}</dd>
              <dt>Outcome</dt><dd>{FIT[data.returnToWork.fit_to_return]}</dd>
              {data.returnToWork.adjustments && <><dt>Adjustments</dt><dd>{data.returnToWork.adjustments}</dd></>}
              <dt>Notes</dt><dd>{data.returnToWork.notes || '—'}</dd>
            </dl>
          )}
          <p className="tiny muted">What a return-to-work meeting must cover is for Ashmere to confirm. This is a simple record.</p>
        </div>
      </div>
      {data.confidential ? (
        <div className="card" style={{ borderLeft: '4px solid var(--danger)' }} data-testid="confidential">
          <h2>Confidential (HR only) <span className="pill bad">Restricted</span></h2>
          <dl className="dl"><dt>Reason</dt><dd>{data.confidential.reason ?? '—'}</dd><dt>Return-to-work detail</dt><dd>{data.confidential.rtw ?? '—'}</dd></dl>
          <h3>Fit notes and medical documents</h3>
          {data.confidential.documents.length === 0 ? <Empty>None.</Empty> : <ul>{data.confidential.documents.map((d: any) => <li key={d.id}><a href={`/api/documents/${d.id}/file`}>{d.title || d.file_name}</a> <span className="tiny muted">{d.uploaded_by_name}, {fmtDateTime(d.uploaded_at)}</span></li>)}</ul>}
          <button className="btn small" onClick={() => setDialog('doc')}>Add a document</button>
          <p className="tiny muted">Opening this section is recorded in the audit history.</p>
        </div>
      ) : (
        <div className="card"><p className="small muted" data-testid="no-confidential">Sickness reasons, confidential notes and medical documents are only shown to HR. {a.documents > 0 ? `${a.documents} document(s) are held.` : ''}</p></div>
      )}
      {dialog === 'dates' && <DatesModal a={a} onClose={() => setDialog(null)} onDone={(r) => done(`Expected return changed.${r.vacated?.length ? ` ${r.vacated.length} more shift(s) are now vacant.` : ''}`)} />}
      {dialog === 'return' && <ReturnModal a={a} onClose={() => setDialog(null)} onDone={() => done('Return recorded.')} />}
      {dialog === 'rtw' && <RtwModal a={a} rtw={data.returnToWork} confidential={!!data.confidential} onClose={() => setDialog(null)} onDone={() => done('Return-to-work saved.')} />}
      {dialog === 'cancel' && <CancelModal a={a} onClose={() => setDialog(null)} onDone={() => done('Absence record cancelled.')} />}
      {dialog === 'doc' && <DocModal a={a} onClose={() => setDialog(null)} onDone={() => done('Document added (HR only).')} />}
    </>
  );
}

function DatesModal({ a, onClose, onDone }: { a: any; onClose: () => void; onDone: (r: any) => void }) {
  const [f, setF] = useState({ endDate: a.end_date, reason: '' });
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title="Change expected return" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={f.reason.trim().length < 3} onClick={async () => { try { onDone(await post(`/absence-records/${a.id}/dates`, f)); } catch (e) { setErr(e); } }}>Save</button></>}>
      <ErrorBox error={err} />
      <label className="field">Last day expected off<input type="date" min={a.start_date} value={f.endDate} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></label>
      <label className="field">Reason<input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="For example: new fit note received" /></label>
      <p className="tiny muted">Extending the absence takes any further shifts off their rota and shows them as vacant. Shortening it does not put shifts back automatically.</p>
    </Modal>
  );
}
function ReturnModal({ a, onClose, onDone }: { a: any; onClose: () => void; onDone: () => void }) {
  const { meta } = useApp();
  const [f, setF] = useState({ returnDate: meta?.today ?? '', note: '' });
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title={`Record return: ${a.employee}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={async () => { try { await post(`/absence-records/${a.id}/return`, { returnDate: f.returnDate, note: f.note || undefined }); onDone(); } catch (e) { setErr(e); } }}>Save</button></>}>
      <ErrorBox error={err} />
      <label className="field">First day back<input type="date" min={addDays(a.start_date, 1)} value={f.returnDate} onChange={(e) => setF({ ...f, returnDate: e.target.value })} /></label>
      <label className="field">Note (optional)<input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
    </Modal>
  );
}
function RtwModal({ a, rtw, confidential, onClose, onDone }: { a: any; rtw: any; confidential: boolean; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ meetingDate: rtw?.meeting_date ?? a.actual_return_date ?? '', fitToReturn: rtw?.fit_to_return ?? 'yes', adjustments: rtw?.adjustments ?? '', notes: rtw?.notes ?? '', confidentialDetail: '' });
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title={`Return-to-work: ${a.employee}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!f.meetingDate || (f.fitToReturn === 'yes_with_adjustments' && f.adjustments.trim().length < 3)} onClick={async () => { try { await put(`/absence-records/${a.id}/return-to-work`, { ...f, confidentialDetail: f.confidentialDetail || undefined }); onDone(); } catch (e) { setErr(e); } }}>Save</button></>}>
      <ErrorBox error={err} />
      <div className="form-grid">
        <label className="field">Meeting date<input type="date" value={f.meetingDate} onChange={(e) => setF({ ...f, meetingDate: e.target.value })} /></label>
        <label className="field">Outcome<select value={f.fitToReturn} onChange={(e) => setF({ ...f, fitToReturn: e.target.value })}>{Object.entries(FIT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      </div>
      {f.fitToReturn === 'yes_with_adjustments' && <label className="field">Adjustments agreed<input value={f.adjustments} onChange={(e) => setF({ ...f, adjustments: e.target.value })} /></label>}
      <label className="field">Notes (seen by managers and HR)<input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
      <label className="field">Confidential detail (HR only)<span className="hint">{confidential ? 'Health details go here.' : 'You can add it, but only HR can read it back.'}</span><input value={f.confidentialDetail} onChange={(e) => setF({ ...f, confidentialDetail: e.target.value })} /></label>
    </Modal>
  );
}
function CancelModal({ a, onClose, onDone }: { a: any; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title="Cancel this absence record" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Keep it</button><button className="btn danger" disabled={reason.trim().length < 3} onClick={async () => { try { await post(`/absence-records/${a.id}/cancel`, { reason }); onDone(); } catch (e) { setErr(e); } }}>Cancel record</button></>}>
      <ErrorBox error={err} />
      <label className="field">Reason<input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: recorded against the wrong person" /></label>
      <p className="tiny muted">Shifts that were made vacant stay vacant. Put the person back on them from the rota if they can work.</p>
    </Modal>
  );
}
function DocModal({ a, onClose, onDone }: { a: any; onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('Fit note');
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title="Add a fit note or medical document" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!file} onClick={async () => { try { await post(`/absence-records/${a.id}/documents`, { title, fileName: file!.name, contentBase64: await readBase64(file!) }); onDone(); } catch (e) { setErr(e); } }}>Upload</button></>}>
      <ErrorBox error={err} />
      <label className="field">Title<input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <label className="field">File (PDF or photo)<input type="file" accept=".pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
      <p className="tiny muted">Kept as an HR-only document on their record. Fictional documents only in this test version.</p>
    </Modal>
  );
}

export { RecordAbsenceModal };
