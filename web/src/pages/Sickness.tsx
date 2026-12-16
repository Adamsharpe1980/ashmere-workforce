import { useState } from 'react';
import { api, post } from '../api';
import { useApp } from '../app-context';
import { fmtDate, fmtDateTime } from '../format';
import type { Shift } from '../types';
import { HomeSwitch } from '../components/Layout';
import { ShiftDrawer } from '../components/ShiftDrawer';
import { ErrorBox, Loading, Modal, useLoad } from '../components/ui';
import { addDays } from '../format';

/** The quickest route from a sickness phone call to a cover request. */
export function SicknessPage() {
  const { home, meta, can, toast } = useApp();
  const today = meta?.today ?? '';
  const emps = useLoad(() => (home ? api<any[]>(`/employees?location=${home}`) : Promise.resolve([])), [home]);
  const list = useLoad(() => (home ? api<any[]>(`/absences?location=${home}`) : Promise.resolve([])), [home]);
  const [search, setSearch] = useState('');
  const [employeeId, setEmployeeId] = useState<number | null>(null);
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(today);
  const [notes, setNotes] = useState('');
  const [detail, setDetail] = useState('');
  const [result, setResult] = useState<{ vacated: Shift[] } | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const reports = useLoad(() => (home ? api<any[]>(`/sickness-reports?location=${home}`) : Promise.resolve([])), [home]);
  const [handle, setHandle] = useState<{ r: any; record: boolean } | null>(null);
  if (!home) return <Loading />;
  if (!can('absence.record', home)) return <ErrorBox error={{ message: 'You do not have permission to record sickness for this home.' }} />;
  const matches = (emps.data ?? []).filter((e) => e.base_location_id === home && e.name.toLowerCase().includes(search.toLowerCase()) && e.job_code !== 'MAINTENANCE');
  const chosen = (emps.data ?? []).find((e) => e.id === employeeId);
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await post('/absences', { employeeId, startDate: start, endDate: end, notes, confidentialDetail: detail || undefined });
      setResult(r); list.reload();
      toast(`Sickness recorded. ${r.vacated.length} shift${r.vacated.length === 1 ? '' : 's'} now vacant.`, 'ok');
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <>
      <div className="page-head"><div><h1>Record sickness</h1><p>Record the absence; the person's shifts in those dates become vacant straight away, ready for you to find cover.</p></div><HomeSwitch /></div>
      {(reports.data ?? []).some((r) => r.status === 'reported') && (
        <div className="card" style={{ borderLeft: '4px solid var(--danger)' }}>
          <h2>Reported in the Staff App</h2>
          <p className="small muted">Staff have told you they are sick. Confirm to record the absence and free up their shifts, or close the report if no absence is needed.</p>
          <table className="t"><thead><tr><th>Employee</th><th>First day off</th><th>Expects to return</th><th>Message</th><th>Reported</th><th /></tr></thead><tbody>
            {reports.data!.filter((r) => r.status === 'reported').map((r) => (
              <tr key={r.id}><td><strong>{r.employee}</strong> <span className="muted small">{r.job_title}</span></td><td>{fmtDate(r.first_day)}</td><td>{r.expected_return ? fmtDate(r.expected_return) : 'Not known'}</td>
                <td className="small">{r.message}</td><td className="small">{fmtDateTime(r.created_at)}</td>
                <td><div className="row"><button className="btn small urgent" onClick={() => setHandle({ r, record: true })}>Record</button><button className="btn small" onClick={() => setHandle({ r, record: false })}>Close</button></div></td></tr>
            ))}
          </tbody></table>
        </div>
      )}
      {!result ? (
        <div className="grid2">
          <div className="card">
            <h2>1. Who is off sick?</h2>
            <input placeholder="Type a name…" value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: '100%', margin: '10px 0' }} aria-label="Search employees" autoFocus />
            <div className="accounts" style={{ maxHeight: 320 }}>
              {matches.map((e) => <button key={e.id} type="button" onClick={() => setEmployeeId(e.id)} style={{ background: e.id === employeeId ? 'var(--teal-tint)' : undefined }}><strong style={{ minWidth: 170 }}>{e.name}</strong><span className="muted">{e.job_title}</span></button>)}
            </div>
          </div>
          <div className="card">
            <h2>2. Dates</h2>
            {chosen ? <p><strong>{chosen.name}</strong> · {chosen.job_title}</p> : <p className="muted">Choose a person first.</p>}
            <div className="form-grid">
              <label className="field">First day off<input type="date" value={start} onChange={(e) => { setStart(e.target.value); if (end < e.target.value) setEnd(e.target.value); }} /></label>
              <label className="field">Last day off (expected)<input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} /></label>
            </div>
            <label className="field" style={{ marginTop: 8 }}>Note for the rota (optional)<input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Phoned at 06:10" /></label>
            <label className="field" style={{ marginTop: 8 }}>Confidential detail (optional)<span className="hint">Health information. Stored separately and visible only to authorised HR. Keep it brief.</span><input value={detail} onChange={(e) => setDetail(e.target.value)} /></label>
            <ErrorBox error={err} />
            <button className="btn urgent sbig" style={{ marginTop: 12 }} disabled={!employeeId || busy} onClick={save}>Record sickness and free up shifts</button>
          </div>
        </div>
      ) : (
        <div className="card">
          <h2>{result.vacated.length ? `${result.vacated.length} shift${result.vacated.length === 1 ? '' : 's'} now vacant` : 'Sickness recorded'}</h2>
          {result.vacated.length === 0 && <p className="muted">They had no shifts that had not already started in those dates.</p>}
          <table className="t" style={{ marginTop: 10 }}><thead><tr><th>Date</th><th>Shift</th><th>Home</th><th>Role</th><th /></tr></thead><tbody>
            {result.vacated.map((s) => <tr key={s.id}><td>{fmtDate(s.date)}</td><td>{s.shiftName} {s.start}–{s.end}</td><td>{s.locationName}</td><td>{s.roleGroupName}</td><td><button className="btn primary small" onClick={() => setOpen(s.id)}>Find cover</button></td></tr>)}
          </tbody></table>
          <button className="btn" style={{ marginTop: 12 }} onClick={() => { setResult(null); setEmployeeId(null); setSearch(''); }}>Record another</button>
        </div>
      )}
      <div className="card">
        <h2>Recent sickness at this home</h2>
        {list.data ? (
          <table className="t" style={{ marginTop: 8 }}><thead><tr><th>Employee</th><th>From</th><th>To</th><th className="num">Shifts vacated</th><th>Recorded</th></tr></thead><tbody>
            {list.data.map((a) => <tr key={a.id}><td>{a.name} <span className="muted small">{a.job_title}</span></td><td>{fmtDate(a.start_date)}</td><td>{fmtDate(a.end_date)}</td><td className="num">{a.shifts_vacated}</td><td className="small">{fmtDateTime(a.created_at)} by {a.recorded_by}</td></tr>)}
          </tbody></table>
        ) : <Loading />}
      </div>
      {handle && <HandleReport r={handle.r} record={handle.record} onClose={() => setHandle(null)} onDone={(res) => { setHandle(null); reports.reload(); list.reload(); if (res) { setResult(res); toast(`Sickness recorded. ${res.vacated.length} shift${res.vacated.length === 1 ? '' : 's'} now vacant.`, 'ok'); } else toast('Report closed.', 'ok'); }} />}
      {open && <ShiftDrawer shiftId={open} onClose={() => setOpen(null)} onChanged={() => {}} />}
    </>
  );
}

function HandleReport({ r, record, onClose, onDone }: { r: any; record: boolean; onClose: () => void; onDone: (res: any) => void }) {
  const [start, setStart] = useState(r.first_day);
  const [end, setEnd] = useState(r.expected_return ? addDays(r.expected_return, -1) : r.first_day);
  const [note, setNote] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    try {
      if (record) onDone(await post(`/sickness-reports/${r.id}/record`, { startDate: start, endDate: end, notes: note || 'Reported in the Staff App' }));
      else { await post(`/sickness-reports/${r.id}/close`, { note }); onDone(null); }
    } catch (e) { setErr(e); }
  };
  return (
    <Modal title={record ? `Record sickness for ${r.employee}` : `Close ${r.employee}'s report`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className={`btn ${record ? 'urgent' : 'primary'}`} disabled={!record && note.trim().length < 3} onClick={save}>{record ? 'Record sickness and free up shifts' : 'Close report'}</button></>}>
      <ErrorBox error={err} />
      {r.message && <p className="small">“{r.message}”</p>}
      {record ? <div className="form-grid">
        <label className="field">First day off<input type="date" value={start} onChange={(e) => { setStart(e.target.value); if (end < e.target.value) setEnd(e.target.value); }} /></label>
        <label className="field">Last day off (expected)<input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} /></label>
      </div> : null}
      <label className="field">{record ? 'Note for the rota (optional)' : 'Why no absence is being recorded'}<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
    </Modal>
  );
}
