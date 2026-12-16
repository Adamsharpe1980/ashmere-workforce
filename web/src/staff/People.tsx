/** Staff App: my probation and meeting notes, agreed actions, policies to read and sign, and my staff checks. Own records only. */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, post } from '../api';
import { useApp } from '../app-context';
import { fmtDate, fmtDateTime } from '../format';
import { Empty, ErrorBox, ExamplePill, Loading, Modal, useLoad } from '../components/ui';
import { CHECK, KIND } from '../pages/hr/People';

const d = (v: string | null | undefined) => (v ? fmtDate(v, { year: true }) : '—');
function Back() { return <Link to="/staff/me" className="small">← Me</Link>; }

/** Things waiting for the person: shown on Home. */
export function PeopleTodo() {
  const r = useLoad(() => api<any>('/me/reviews'), []);
  const p = useLoad(() => api<any>('/me/policies'), []);
  const ack = r.data?.toAcknowledge ?? 0, sign = p.data?.toSign ?? 0;
  return (
    <>
      {ack > 0 && <Link to="/staff/me/reviews" className="scard" style={{ display: 'block', textDecoration: 'none' }} data-testid="todo-reviews"><strong>{ack} meeting note{ack > 1 ? 's' : ''} to read</strong><div className="small">Read and acknowledge your notes.</div></Link>}
      {sign > 0 && <Link to="/staff/me/policies" className="scard" style={{ display: 'block', textDecoration: 'none' }} data-testid="todo-policies"><strong>{sign} polic{sign > 1 ? 'ies' : 'y'} to read and sign</strong><div className="small">Tap to read them.</div></Link>}
    </>
  );
}

export function MyReviews() {
  const { toast } = useApp();
  const { data, error, reload } = useLoad(() => api<any>('/me/reviews'), []);
  const [ack, setAck] = useState<any>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const open = data.actions.filter((a: any) => a.status === 'open');
  const done = async (id: number) => { try { await post(`/me/agreed-actions/${id}/done`); toast('Marked as done.', 'ok'); reload(); } catch (e: any) { toast(e.message, 'bad'); } };
  return (
    <>
      <Back /><h2 style={{ margin: '6px 0 8px' }}>Probation and reviews</h2>
      {data.probation && <div className="scard" data-testid="my-probation"><strong>Probation</strong>
        <div className="small">{data.probation.status === 'in_progress' ? `In progress, ends ${d(data.probation.endDate)}${data.probation.extended ? ' (extended)' : ''}` : data.probation.status === 'passed' ? `Completed ${d(data.probation.outcomeDate)}` : data.probation.status === 'not_passed' ? 'Not passed' : 'Closed'}</div></div>}
      <h3 style={{ margin: '14px 0 8px' }}>My actions</h3>
      {open.length === 0 ? <Empty>No open actions.</Empty> : open.map((a: any) => (
        <div key={a.id} className="scard" data-testid="my-action"><strong>{a.description}</strong><div className="small">{a.owner_kind === 'employee' ? 'For you' : 'For your manager'}{a.due_date ? ` · by ${d(a.due_date)}` : ''}</div>
          {a.owner_kind === 'employee' && <button className="btn small" style={{ marginTop: 6 }} onClick={() => done(a.id)}>Mark as done</button>}</div>
      ))}
      <h3 style={{ margin: '14px 0 8px' }}>Meeting notes</h3>
      {data.reviews.length === 0 ? <Empty>No meeting notes have been shared with you yet.</Empty> : data.reviews.map((r: any) => (
        <div key={r.id} className="scard" data-testid="my-review">
          <div className="row" style={{ justifyContent: 'space-between' }}><strong>{KIND[r.kind]} · {d(r.meeting_date)}</strong>{r.acknowledged_at ? <span className="pill ok">Read</span> : <span className="pill warn">To read</span>}</div>
          <div className="tiny muted">With {r.conducted_by_name}{r.next_due ? ` · next due ${d(r.next_due)}` : ''}</div>
          <div className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 6 }}>{r.summary}</div>
          {r.actions.length > 0 && <ul className="small">{r.actions.map((a: any) => <li key={a.id}>{a.description}{a.status === 'done' ? ' ✓' : ''}</li>)}</ul>}
          {r.employee_comment && <div className="tiny muted">Your comment: “{r.employee_comment}”</div>}
          {!r.acknowledged_at && <button className="btn small primary" style={{ marginTop: 6 }} onClick={() => setAck(r)}>I have read this</button>}
        </div>
      ))}
      {ack && <AckModal r={ack} onClose={() => setAck(null)} onDone={() => { setAck(null); toast('Thank you. Your manager has been told.', 'ok'); reload(); }} />}
    </>
  );
}

function AckModal({ r, onClose, onDone }: { r: any; onClose: () => void; onDone: () => void }) {
  const [comment, setComment] = useState('');
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal title="Acknowledge your notes" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={async () => { try { await post(`/me/reviews/${r.id}/acknowledge`, { comment: comment || undefined }); onDone(); } catch (e) { setErr(e); } }}>Confirm</button></>}>
      <ErrorBox error={err} />
      <p className="small">This confirms you have read the notes from your {KIND[r.kind].toLowerCase()} on {d(r.meeting_date)}. It does not mean you agree with everything in them.</p>
      <label className="field">Comment (optional, your manager will see it)<textarea rows={3} value={comment} onChange={(e) => setComment(e.target.value)} /></label>
    </Modal>
  );
}

export function MyPolicies() {
  const { toast } = useApp();
  const { data, error, reload } = useLoad(() => api<any>('/me/policies'), []);
  const [open, setOpen] = useState<any>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  return (
    <>
      <Back /><h2 style={{ margin: '6px 0 8px' }}>Policies</h2>
      <div className="scard"><strong>{data.toSign === 0 ? 'You are up to date.' : `${data.toSign} to read and sign`}</strong><div className="tiny muted">Policies that apply to your role. The ones in this test system are fictional placeholders.</div></div>
      {data.policies.length === 0 ? <Empty>No policies.</Empty> : data.policies.map((p: any) => (
        <button key={p.version_id} className="scard" style={{ display: 'block', width: '100%', textAlign: 'left', font: 'inherit', cursor: 'pointer' }} onClick={() => setOpen(p)} data-testid="my-policy">
          <div className="row" style={{ justifyContent: 'space-between' }}><strong>{p.title} {p.is_example && <ExamplePill />}</strong>{p.toSign ? <span className={`pill ${p.overdue ? 'bad' : 'warn'}`}>{p.overdue ? 'Overdue' : 'To sign'}</span> : p.acknowledged_at ? <span className="pill ok">Signed</span> : <span className="pill">For information</span>}</div>
          <div className="tiny muted">Version {p.version_label} · from {d(p.effective_date)}{p.toSign && p.signoff_due ? ` · please sign by ${d(p.signoff_due)}` : ''}{p.acknowledged_at ? ` · you signed ${fmtDateTime(p.acknowledged_at)}` : ''}</div>
        </button>
      ))}
      {open && <PolicyReader p={open} onClose={() => setOpen(null)} onDone={() => { setOpen(null); toast('Thank you. Recorded.', 'ok'); reload(); }} />}
    </>
  );
}

function PolicyReader({ p, onClose, onDone }: { p: any; onClose: () => void; onDone: () => void }) {
  const [read, setRead] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  return (
    <Modal wide title={`${p.title} (version ${p.version_label})`} onClose={onClose}
      footer={p.toSign ? <><button className="btn" onClick={onClose}>Later</button><button className="btn primary" disabled={!read} onClick={async () => { try { await post(`/me/policy-versions/${p.version_id}/acknowledge`); onDone(); } catch (e) { setErr(e); } }}>Confirm I have read it</button></> : <button className="btn" onClick={onClose}>Close</button>}>
      <ErrorBox error={err} />
      {p.change_summary && <p className="small"><strong>What changed:</strong> {p.change_summary}</p>}
      {p.document_name && <p><a href={`/api/me/policy-versions/${p.version_id}/document`} target="_blank" rel="noreferrer">Open the PDF</a></p>}
      {p.body && <div className="policy-read">{p.body}</div>}
      {p.toSign && <label className="row small" style={{ marginTop: 10 }}><input type="checkbox" checked={read} onChange={(e) => setRead(e.target.checked)} /> I have read and understood this policy</label>}
    </Modal>
  );
}

export function MyChecks() {
  const { data, error } = useLoad(() => api<any[]>('/me/checks'), []);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  return (
    <>
      <Back /><h2 style={{ margin: '6px 0 8px' }}>My checks</h2>
      <div className="scard"><div className="tiny muted">The checks your role needs, such as DBS and right to work. HR keeps the details; if something needs updating, HR will contact you.</div></div>
      {data.length === 0 ? <Empty>No checks are needed for your role.</Empty> : data.map((c: any) => (
        <div key={c.name} className="scard" data-testid="my-check"><div className="row" style={{ justifyContent: 'space-between' }}><strong>{c.name}</strong><span className={`pill ${CHECK[c.state]?.[1]}`}>{CHECK[c.state]?.[0]}</span></div>
          <div className="tiny muted">{c.checkedOn ? `Checked ${d(c.checkedOn)}` : 'Not recorded yet'}{c.expiresOn ? ` · expires ${d(c.expiresOn)}` : c.reviewDue ? ` · recheck by ${d(c.reviewDue)}` : ''}</div></div>
      ))}
    </>
  );
}
