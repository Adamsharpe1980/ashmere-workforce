import { useState } from 'react';
import { api, put } from '../api';
import { useApp } from '../app-context';
import { fmtDate, fmtDateTime } from '../format';
import { ErrorBox, ExamplePill, Loading, Modal, useLoad } from '../components/ui';
import { ApproveExample } from './hr/People';

export function SettingsPage() {
  const [tab, setTab] = useState('settings');
  return (
    <>
      <div className="page-head"><div><h1>Settings &amp; permissions</h1><p>Values marked <ExamplePill /> are placeholders for testing. They are not Ashmere policy or legal limits until the owner confirms them.</p></div></div>
      <div className="tabs">{[['settings', 'General'], ['shifts', 'Shift patterns'], ['guides', 'Staffing guides'], ['perms', 'Permissions'], ['bh', 'Bank holidays']].map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
      {tab === 'perms' ? <Permissions /> : <SettingsTabs tab={tab} />}
    </>
  );
}

function SettingsTabs({ tab }: { tab: string }) {
  const { toast, can, homes } = useApp();
  const { data, error, reload } = useLoad(() => api<any>('/settings'), []);
  const [edit, setEdit] = useState<{ kind: string; row: any } | null>(null);
  const [home, setHome] = useState<number | ''>('');
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const done = (m: string) => { setEdit(null); reload(); toast(m, 'ok'); };
  if (tab === 'settings') return (
    <div className="card"><table className="t"><thead><tr><th>Setting</th><th>Value</th><th>Status</th><th>Last changed</th><th /></tr></thead><tbody>
      {data.settings.map((s: any) => (
        <tr key={s.key}><td><strong>{s.label}</strong><div className="tiny muted">{s.description}</div></td><td><code>{JSON.stringify(s.value)}</code></td>
          <td>{s.is_example ? <ExamplePill /> : <span className="pill ok">Confirmed</span>}{s.status_note && <div className="tiny muted">{s.status_note}</div>}</td>
          <td className="small">{s.updated_by ? `${s.updated_by}, ${fmtDateTime(s.updated_at)}` : '–'}</td>
          <td>{data.canEdit && <button className="btn small" onClick={() => setEdit({ kind: 'setting', row: s })}>Change</button>}</td></tr>
      ))}
    </tbody></table>{edit && <EditSetting row={edit.row} onClose={() => setEdit(null)} onDone={() => done('Setting changed and recorded in the audit history.')} />}</div>
  );
  const filterHome = (r: any) => !home || r.location_id === home;
  if (tab === 'shifts') return (
    <div className="card">
      <HomeFilter value={home} onChange={setHome} homes={homes} />
      <p className="small muted">Changing a pattern applies to new shifts only; shifts already on the rota keep their times. Kitchen and housekeeping breaks are not yet confirmed.</p>
      <table className="t"><thead><tr><th>Home</th><th>Shift</th><th>Section</th><th>Times</th><th>Handover</th><th>Paid break</th><th>Unpaid break</th><th /></tr></thead><tbody>
        {data.shiftTypes.filter(filterHome).map((s: any) => (
          <tr key={s.id}><td>{s.location_name}</td><td><span className="dot" style={{ background: s.colour }} /> <strong>{s.name}</strong> ({s.code})</td><td className="small">{s.rota_section}</td><td>{s.start_time}–{s.end_time}{s.is_night ? ' (night)' : ''}</td>
            <td>{s.handover_minutes} min</td><td>{s.paid_break_minutes} min</td><td>{s.unpaid_break_minutes} min{!s.breaks_confirmed && <span className="pill warn" style={{ marginLeft: 4 }}>Not confirmed</span>}</td>
            <td>{data.canEdit && <button className="btn small" onClick={() => setEdit({ kind: 'shift', row: s })}>Change</button>}</td></tr>
        ))}
      </tbody></table>{edit && <EditShiftType row={edit.row} onClose={() => setEdit(null)} onDone={() => done('Shift pattern changed.')} />}</div>
  );
  if (tab === 'guides') return (
    <div className="card">
      <HomeFilter value={home} onChange={setHome} homes={homes} />
      <p className="small muted">Staffing guides are the usual numbers the home plans for. They are planning guides from the owner, not legal minimums. Coverage compares the rota with them.</p>
      <table className="t"><thead><tr><th>Home</th><th>Shift</th><th>Role</th><th className="num">Usual</th><th className="num">Optional extra</th><th /></tr></thead><tbody>
        {data.guides.filter(filterHome).map((g: any) => (
          <tr key={g.id}><td>{g.location_name}</td><td>{g.shift_name}</td><td>{g.role_name}</td><td className="num">{g.usual_count}</td><td className="num">{g.optional_count}</td>
            <td>{can('rota.staffing', g.location_id) && <button className="btn small" onClick={() => setEdit({ kind: 'guide', row: g })}>Change</button>}</td></tr>
        ))}
      </tbody></table>{edit && <EditGuide row={edit.row} onClose={() => setEdit(null)} onDone={() => done('Staffing guide changed.')} />}</div>
  );
  return (
    <div className="card"><p className="small muted">England and Wales bank holidays (from GOV.UK). Used to work out pay dates.</p>
      <table className="t"><tbody>{data.bankHolidays.map((b: any) => <tr key={b.holiday_date}><td>{fmtDate(b.holiday_date, { year: true })}</td><td>{b.name}</td></tr>)}</tbody></table></div>
  );
}

function HomeFilter({ value, onChange, homes }: any) {
  return <label className="field" style={{ maxWidth: 240, marginBottom: 8 }}>Home<select value={value} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : '')}><option value="">All homes</option>{homes.map((h: any) => <option key={h.id} value={h.id}>{h.name}</option>)}</select></label>;
}

function ReasonFooter({ onClose, onSave, ok }: { onClose: () => void; onSave: () => void; ok: boolean }) {
  return <><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!ok} onClick={onSave}>Save</button></>;
}

function EditSetting({ row, onClose, onDone }: any) {
  const [v, setV] = useState(typeof row.value === 'string' ? row.value : JSON.stringify(row.value));
  const [reason, setReason] = useState('');
  const [approve, setApprove] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    let value: unknown = v;
    if (typeof row.value === 'number') value = Number(v);
    try { await put(`/settings/${row.key}`, { value, reason, approveExample: approve || undefined }); onDone(); } catch (e) { setErr(e); }
  };
  const options = row.key === 'publication.method' ? ['A', 'B'] : row.key === 'rota.cross_home_mode' ? ['block', 'block_with_override'] : row.key === 'notifications.channels' ? ['in_app', 'in_app_and_push'] : row.key === 'leave.overlap_scope' ? ['department', 'home'] : (row.key === 'training.rota_check' || row.key === 'compliance.rota_check') ? ['off', 'warning', 'block'] : null;
  return (
    <Modal title={`Change: ${row.label}`} onClose={onClose} footer={<ReasonFooter onClose={onClose} onSave={save} ok={reason.trim().length >= 3} />}>
      <ErrorBox error={err} /><p className="small">{row.description}</p>
      <label className="field">Value{options ? <select value={v} onChange={(e) => setV(e.target.value)}>{options.map((o) => <option key={o}>{o}</option>)}</select> : <input value={v} onChange={(e) => setV(e.target.value)} />}</label>
      {row.is_example && <ApproveExample checked={approve} onChange={setApprove} />}
      <label className="field">Reason for the change<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
    </Modal>
  );
}
function EditShiftType({ row, onClose, onDone }: any) {
  const [f, setF] = useState({ start: row.start_time, end: row.end_time, handoverMinutes: row.handover_minutes, paidBreakMinutes: row.paid_break_minutes, unpaidBreakMinutes: row.unpaid_break_minutes, reason: '' });
  const [err, setErr] = useState<unknown>(null);
  const save = async () => { try { await put(`/shift-types/${row.id}`, f); onDone(); } catch (e) { setErr(e); } };
  const num = (k: string) => <input type="number" min={0} value={(f as any)[k]} onChange={(e) => setF({ ...f, [k]: Number(e.target.value) })} />;
  return (
    <Modal title={`${row.location_name}: ${row.name} shift`} onClose={onClose} footer={<ReasonFooter onClose={onClose} onSave={save} ok={f.reason.trim().length >= 3} />}>
      <ErrorBox error={err} />
      <div className="form-grid">
        <label className="field">Start<input type="time" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></label>
        <label className="field">End<input type="time" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></label>
        <label className="field">Handover (min){num('handoverMinutes')}</label>
        <label className="field">Paid break (min){num('paidBreakMinutes')}</label>
        <label className="field">Unpaid break (min){num('unpaidBreakMinutes')}</label>
      </div>
      <label className="field">Reason<input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></label>
    </Modal>
  );
}
function EditGuide({ row, onClose, onDone }: any) {
  const [f, setF] = useState({ usualCount: row.usual_count, optionalCount: row.optional_count, reason: '' });
  const [err, setErr] = useState<unknown>(null);
  const save = async () => { try { await put(`/staffing-guide/${row.id}`, f); onDone(); } catch (e) { setErr(e); } };
  return (
    <Modal title={`${row.location_name} ${row.shift_name}: usual ${row.role_name}`} onClose={onClose} footer={<ReasonFooter onClose={onClose} onSave={save} ok={f.reason.trim().length >= 3} />}>
      <ErrorBox error={err} />
      <div className="form-grid">
        <label className="field">Usual number<input type="number" min={0} value={f.usualCount} onChange={(e) => setF({ ...f, usualCount: Number(e.target.value) })} /></label>
        <label className="field">Optional extra<input type="number" min={0} value={f.optionalCount} onChange={(e) => setF({ ...f, optionalCount: Number(e.target.value) })} /></label>
      </div>
      <p className="small muted">For a single day or shift, use “Change staffing” on the rota instead.</p>
      <label className="field">Reason<input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></label>
    </Modal>
  );
}

function Permissions() {
  const { toast, refreshMe } = useApp();
  const { data, error, reload } = useLoad(() => api<any>('/permissions-matrix'), []);
  const [pending, setPending] = useState<{ role: any; perm: any; granted: boolean } | null>(null);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<unknown>(null);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const has = (r: string, p: string) => data.grants.some((g: any) => g.role_code === r && g.permission_code === p);
  const save = async () => {
    try { await put('/permissions-matrix', { role: pending!.role.code, permission: pending!.perm.code, granted: pending!.granted, reason }); setPending(null); setReason(''); reload(); refreshMe(); toast('Permission changed and recorded.', 'ok'); } catch (e) { setErr(e); }
  };
  return (
    <div className="card table-wrap">
      <p className="small muted">Home Manager and Deputy roles apply only to the homes they are assigned to. {data.canEdit ? 'Click a box to change it; every change needs a reason and is audited.' : 'Only HR can change permissions.'}</p>
      <table className="t perm"><thead><tr><th>Permission</th>{data.roles.map((r: any) => <th key={r.code} className="num" title={r.description}>{r.name}</th>)}</tr></thead><tbody>
        {data.permissions.map((p: any) => (
          <tr key={p.code}><td><strong>{p.name}</strong><div className="tiny muted">{p.description}</div></td>
            {data.roles.map((r: any) => {
              const on = has(r.code, p.code);
              return <td key={r.code} className="num"><input type="checkbox" aria-label={`${p.name} for ${r.name}`} checked={on} disabled={!data.canEdit} onChange={() => { setErr(null); setPending({ role: r, perm: p, granted: !on }); }} /></td>;
            })}</tr>
        ))}
      </tbody></table>
      {pending && (
        <Modal title={`${pending.granted ? 'Give' : 'Remove'} “${pending.perm.name}” ${pending.granted ? 'to' : 'from'} ${pending.role.name}`} onClose={() => setPending(null)} footer={<ReasonFooter onClose={() => setPending(null)} onSave={save} ok={reason.trim().length >= 3} />}>
          <ErrorBox error={err} />
          <label className="field">Reason<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        </Modal>
      )}
    </div>
  );
}
