import { useState } from 'react';
import { post } from '../api';
import { useApp } from '../app-context';
import { ErrorBox, Modal } from '../components/ui';

export const KINDS: Record<string, string> = { no_nights: 'No night shifts', no_days: 'Not on certain days', max_hours: 'Maximum hours a week', time_window: 'Only between certain times', no_role: 'Must not work a role', no_duty: 'Must not do a duty' };
export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function GrantModal({ emp, live, onClose, onDone }: any) {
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
export function WithdrawModal({ auth, name, onClose, onDone }: any) {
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
export function RestrictionModal({ emp, onClose, onDone }: any) {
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
