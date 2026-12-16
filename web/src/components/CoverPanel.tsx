import { useState } from 'react';
import { api, post, ApiError } from '../api';
import { useApp } from '../app-context';
import { fmtDate, fmtDateTime } from '../format';
import type { Check, Shift } from '../types';
import { AckForm, ErrorBox, Loading, useLoad } from './ui';

interface Candidate {
  employeeId: number; name: string; jobTitle: string; baseHome: string; contractType: string; contractedHours: number; scheduledHoursThisWeek: number;
  remainingContractHours: number; payLabel: 'additional' | 'overtime'; category: 'suitable' | 'with_warnings' | 'other_home' | 'ineligible';
  checks: Check[]; response: string | null; targeted: boolean; covering: string | null;
}

const CAT: Record<string, string> = { suitable: 'Suitable', with_warnings: 'Suitable with warnings', other_home: 'Not authorised at this home', ineligible: 'Cannot take this shift' };

/** Suggests cover for a vacancy, sends requests and lets the manager approve a volunteer. Never allocates automatically. */
export function CoverPanel({ shift, onChanged, helpRequestId }: { shift: Shift; onChanged: () => void; helpRequestId?: number }) {
  const { can, toast } = useApp();
  const { data, error, reload } = useLoad(() => api<{ candidates: Candidate[] }>(`/shifts/${shift.id}/candidates`), [shift.id]);
  const reqs = useLoad(() => api<any[]>(`/cover-requests?status=open&location=${shift.locationId}`), [shift.id]);
  const [selected, setSelected] = useState<number[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [approving, setApproving] = useState<{ crId: number; employeeId: number; name: string; missing: Check[]; blocks: Check[] } | null>(null);
  const [acks, setAcks] = useState<Record<string, string>>({});
  const [showIneligible, setShowIneligible] = useState(false);
  const canSend = can('cover.send', shift.locationId);
  const canApprove = can('cover.approve', shift.locationId);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const open = (reqs.data ?? []).filter((r) => r.shift_id === shift.id);
  const send = async (audience: 'selected' | 'suitable_group') => {
    setBusy(true); setErr(null);
    try {
      const r = await post(`/shifts/${shift.id}/cover-requests`, { audience, employeeIds: audience === 'selected' ? selected : undefined, message: message || undefined, helpRequestId });
      toast(`Cover request sent to ${r.recipients.length} ${r.recipients.length === 1 ? 'person' : 'people'} through the Staff App.`, 'ok');
      setSelected([]); reload(); reqs.reload(); onChanged();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const approve = async (crId: number, employeeId: number, name: string, a: Record<string, string> = {}) => {
    setBusy(true); setErr(null);
    try {
      await post(`/cover-requests/${crId}/approve`, { employeeId, acks: a });
      toast(`${name} approved for the shift. The rota is updated and staff have been notified.`, 'ok');
      setApproving(null); setAcks({}); reload(); reqs.reload(); onChanged();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.details?.missing) setApproving({ crId, employeeId, name, missing: e.details.missing, blocks: e.details.blocks ?? [] });
      else setErr(e);
    } finally { setBusy(false); }
  };
  const list = data.candidates.filter((c) => showIneligible || c.category !== 'ineligible');
  const ineligibleCount = data.candidates.filter((c) => c.category === 'ineligible').length;
  return (
    <div>
      <ErrorBox error={err} />
      {open.length > 0 && (
        <div className="card" style={{ background: 'var(--teal-tint)' }}>
          <h3>Cover requests sent</h3>
          {open.map((r) => (
            <div key={r.id} style={{ marginTop: 8 }}>
              <div className="small muted">Sent {fmtDateTime(r.sent_at)} by {r.sent_by} to {r.recipients} {r.audience === 'selected' ? 'selected' : 'suitable'} staff</div>
              {r.responses.length === 0 && <div className="small">No replies yet.</div>}
              {r.responses.map((x: any) => (
                <div key={x.employeeId} className="row" style={{ justifyContent: 'space-between', padding: '4px 0', borderBottom: '1px solid var(--line)' }}>
                  <span><strong>{x.name}</strong> <span className={`pill ${x.response === 'volunteered' ? 'ok' : ''}`}>{x.response}</span> <span className={`pill ${x.payLabel === 'overtime' ? 'warn' : 'info'}`}>{x.payLabel === 'overtime' ? 'Overtime' : 'Additional hours'}</span></span>
                  {x.response === 'volunteered' && canApprove && <button className="btn primary small" disabled={busy} onClick={() => approve(r.id, x.employeeId, x.name)}>Approve {x.name.split(' ')[0]}</button>}
                </div>
              ))}
              {canSend && <button className="btn small ghost" onClick={async () => { await post(`/cover-requests/${r.id}/cancel`); reqs.reload(); onChanged(); }}>Withdraw request</button>}
            </div>
          ))}
        </div>
      )}
      {approving && (
        <div className="card">
          <h3>Approve {approving.name}?</h3>
          {approving.blocks.length > 0 && <ErrorBox error={{ message: 'This person cannot be given the shift.', details: { blocks: approving.blocks } }} />}
          <AckForm items={approving.missing} acks={acks} setAcks={setAcks} />
          <div className="row"><button className="btn primary" disabled={busy || approving.blocks.length > 0} onClick={() => approve(approving.crId, approving.employeeId, approving.name, acks)}>Approve with reasons</button><button className="btn" onClick={() => setApproving(null)}>Cancel</button></div>
        </div>
      )}
      <div className="row" style={{ justifyContent: 'space-between', margin: '6px 0' }}>
        <h3>Suggested cover</h3>
        <span className="tiny muted">Sorted: under contracted hours first, then this home's staff. Suggestions only; nothing is allocated automatically.</span>
      </div>
      {list.map((c) => (
        <div key={c.employeeId} className={`cand ${c.category === 'ineligible' || c.category === 'other_home' ? 'ineligible' : ''}`} data-testid={`cand-${c.employeeId}`}>
          <input type="checkbox" aria-label={`Select ${c.name}`} disabled={!canSend || !(c.category === 'suitable' || c.category === 'with_warnings')} checked={selected.includes(c.employeeId)}
            onChange={(e) => setSelected(e.target.checked ? [...selected, c.employeeId] : selected.filter((x) => x !== c.employeeId))} />
          <div>
            <div><strong>{c.name}</strong> <span className="muted small">{c.jobTitle} · {c.baseHome}{c.contractType === 'bank' ? ' · bank' : ''}</span></div>
            <div className="why">
              {c.scheduledHoursThisWeek.toFixed(1)}h this week{c.contractType === 'bank' ? '' : ` of ${c.contractedHours}h contracted`}
              {c.covering && <> · <span className="pill teal">{c.covering}</span></>}
              {c.response && <> · <span className="pill ok">{c.response}</span></>}{c.targeted && !c.response && <> · <span className="pill info">request sent</span></>}
              {c.checks.filter((k) => k.level !== 'info').map((k, i) => <div key={i} className={k.level === 'block' || k.level === 'override' ? 'b' : 'w'}>{k.level === 'block' || k.level === 'override' ? '✗' : '!'} {k.message}</div>)}
            </div>
          </div>
          <div className="col" style={{ alignItems: 'flex-end' }}>
            <span className={`pill ${c.category === 'suitable' ? 'ok' : c.category === 'with_warnings' ? 'warn' : 'bad'}`}>{CAT[c.category]}</span>
            {(c.category === 'suitable' || c.category === 'with_warnings') && <span className={`pill ${c.payLabel === 'overtime' ? 'warn' : 'info'}`}>{c.payLabel === 'overtime' ? 'Overtime' : 'Additional hours'}</span>}
          </div>
        </div>
      ))}
      {ineligibleCount > 0 && <button className="btn small ghost" onClick={() => setShowIneligible(!showIneligible)}>{showIneligible ? 'Hide' : 'Show'} {ineligibleCount} people who cannot take it, and why</button>}
      {canSend && (
        <div className="card" style={{ marginTop: 10 }}>
          <h3>Advertise this shift</h3>
          <p className="small muted">{shift.locationName} · {fmtDate(shift.date)} · {shift.start}–{shift.end} · {shift.roleGroupName}. Staff see it in the Staff App and can volunteer. You choose and approve.</p>
          <label className="field">Message to staff (optional)<input value={message} onChange={(e) => setMessage(e.target.value)} placeholder="e.g. Short notice: sickness cover" /></label>
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn primary" disabled={busy || !selected.length} onClick={() => send('selected')}>Send to {selected.length || ''} selected</button>
            <button className="btn" disabled={busy || !data.candidates.some((c) => c.category === 'suitable')} onClick={() => send('suitable_group')}>Send to all {data.candidates.filter((c) => c.category === 'suitable').length} suitable staff</button>
          </div>
        </div>
      )}
    </div>
  );
}
