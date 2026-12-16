import { useState } from 'react';
import { api, post } from '../api';
import { useApp } from '../app-context';
import { addDays, fmtDate, fmtDateTime, hm, weekStart } from '../format';
import { HomeSwitch } from '../components/Layout';
import { ErrorBox, ExamplePill, Loading, useLoad } from '../components/ui';

export function HoursPage() {
  const { home, meta, toast } = useApp();
  const today = meta?.today ?? '';
  const periods = useLoad(() => api<any>('/pay-periods'), []);
  const [range, setRange] = useState<{ from: string; to: string; label: string }>({ from: weekStart(today), to: addDays(weekStart(today), 6), label: 'This week' });
  const { data, error, reload } = useLoad(() => (home ? api<any>(`/hours?location=${home}&from=${range.from}&to=${range.to}`) : Promise.resolve(null)), [home, range.from, range.to]);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [err, setErr] = useState<unknown>(null);
  const decide = async (shiftId: number, decision: string) => {
    try { await post(`/shifts/${shiftId}/actual/decide`, { decision, note: notes[shiftId] ?? '' }); toast('Decision recorded.', 'ok'); reload(); } catch (e) { setErr(e); }
  };
  const lastWeek = addDays(weekStart(today), -7);
  return (
    <>
      <div className="page-head"><div><h1>Hours &amp; pay periods</h1><p>Contracted, rota and actual hours are kept separate. Rota hours never become payroll hours automatically; differences are flagged for approval.</p></div><HomeSwitch /></div>
      {periods.data && (
        <div className="card">
          <h2>Pay periods</h2>
          <p className="small muted">Cut-off on the 19th; pay date five working days later, skipping weekends and bank holidays (confirmed). Period starts on the 20th and the England and Wales bank holiday calendar is assumed <ExamplePill /> (P7).</p>
          <table className="t"><thead><tr><th>Period</th><th>From</th><th>Cut-off</th><th>Pay date</th><th /></tr></thead><tbody>
            {periods.data.periods.map((p: any) => (
              <tr key={p.cutOff} style={p.cutOff === periods.data.current.cutOff ? { background: 'var(--teal-tint)' } : undefined}><td><strong>{p.label}</strong>{p.cutOff === periods.data.current.cutOff && <span className="pill teal" style={{ marginLeft: 6 }}>Current</span>}</td>
                <td>{fmtDate(p.start, { year: true })}</td><td>{fmtDate(p.cutOff, { year: true })}</td><td><strong>{fmtDate(p.payDate, { year: true })}</strong></td>
                <td><button className="btn small" onClick={() => setRange({ from: p.start, to: p.cutOff, label: `Pay period ${p.label}` })}>Show hours</button></td></tr>
            ))}
          </tbody></table>
        </div>
      )}
      <div className="rota-toolbar">
        <strong>{range.label}: {fmtDate(range.from)} – {fmtDate(range.to)}</strong>
        <button className="btn small" onClick={() => setRange({ from: weekStart(today), to: addDays(weekStart(today), 6), label: 'This week' })}>This week</button>
        <button className="btn small" onClick={() => setRange({ from: lastWeek, to: addDays(lastWeek, 6), label: 'Last week' })}>Last week</button>
        <button className="btn small" onClick={() => setRange({ from: addDays(weekStart(today), 7), to: addDays(weekStart(today), 13), label: 'Next week' })}>Next week</button>
      </div>
      <ErrorBox error={err || error} />
      {!data ? <Loading /> : (
        <>
          <div className="card">
            <h2>Hours by person</h2>
            <p className="small muted">“Rota paid” is scheduled time minus unpaid breaks; paid night breaks stay inside paid time. Handover is shown separately and is not added to paid time until payroll treatment is confirmed (P5).</p>
            <div className="table-wrap"><table className="t"><thead><tr><th>Employee</th><th>Job</th><th className="num">Contracted</th><th className="num">Shifts</th><th className="num">Scheduled</th><th className="num">Unpaid breaks</th><th className="num">Paid breaks</th><th className="num">Rota paid</th><th className="num">Published</th><th className="num">Handover</th><th className="num">Over contract</th><th className="num">Covering other role</th><th className="num">At other homes</th><th className="num">Call-outs</th><th className="num">Actual (test)</th></tr></thead><tbody>
              {data.rows.map((r: any) => (
                <tr key={r.id}><td><strong>{r.name}</strong>{r.base_home && <div className="tiny muted">{r.base_home}</div>}</td><td className="small">{r.job_title}</td>
                  <td className="num">{r.contract_type === 'bank' ? 'Bank' : hm(r.contracted)}</td><td className="num">{r.shifts}{r.draft_shifts ? <span className="tiny muted"> ({r.draft_shifts} draft)</span> : ''}</td>
                  <td className="num">{hm(r.scheduled)}</td><td className="num">{hm(r.unpaid_breaks)}</td><td className="num">{hm(r.paid_breaks)}</td><td className="num"><strong>{hm(r.paid)}</strong></td><td className="num">{hm(r.published_paid)}</td>
                  <td className="num">{hm(r.handover)}</td><td className={`num ${r.overContract ? 'over' : ''}`}>{r.overContract ? hm(r.overContract) : '–'}</td><td className="num">{r.covering_paid ? hm(r.covering_paid) : '–'}</td><td className="num">{r.other_home_paid ? hm(r.other_home_paid) : '–'}</td>
                  <td className="num">{r.callouts ? hm(r.callouts) : '–'}</td><td className="num">{r.actual_paid ? hm(r.actual_paid) : '–'}{r.differences_awaiting > 0 && <span className="pill warn" style={{ marginLeft: 4 }}>{r.differences_awaiting}</span>}</td></tr>
              ))}
            </tbody></table></div>
          </div>
          <div className="card">
            <h2>Planned versus actual (test actuals)</h2>
            <p className="small muted">Enter test actuals from a shift's “Actual times” tab on the rota. Differences need approval with a note; approved differences never change the rota.</p>
            <div className="table-wrap"><table className="t"><thead><tr><th>Date</th><th>Employee</th><th>Planned</th><th className="num">Planned paid</th><th>Actual</th><th className="num">Actual paid</th><th className="num">Difference</th><th>Status</th></tr></thead><tbody>
              {data.plannedVsActual.filter((r: any) => r.actual_paid != null).map((r: any) => {
                const diff = r.actual_paid - r.planned_paid;
                return (
                  <tr key={r.shift_id}><td>{fmtDate(r.shift_date)}</td><td>{r.employee_name}</td><td>{r.start_time}–{r.end_time}</td><td className="num">{hm(r.planned_paid)}</td>
                    <td className="small">{fmtDateTime(r.actual_start_at)} – {fmtDateTime(r.actual_end_at)}</td><td className="num">{hm(r.actual_paid)}</td><td className={`num ${diff ? 'over' : ''}`}>{diff > 0 ? '+' : ''}{diff ? hm(diff) : '0'}</td>
                    <td>{r.status === 'awaiting_approval' && data.canReview ? (
                      <div className="row"><input style={{ width: 120 }} placeholder="Note (required)" value={notes[r.shift_id] ?? ''} onChange={(e) => setNotes({ ...notes, [r.shift_id]: e.target.value })} aria-label="Decision note" />
                        <button className="btn small" onClick={() => decide(r.shift_id, 'approved')}>Approve</button><button className="btn small danger" onClick={() => decide(r.shift_id, 'queried')}>Query</button></div>
                    ) : <span className={`pill ${r.status === 'matches' || r.status === 'approved' ? 'ok' : r.status === 'queried' ? 'bad' : 'warn'}`}>{r.status.replace('_', ' ')}</span>}{r.decided_by && <div className="tiny muted">{r.decided_by}: {r.decision_note}</div>}</td></tr>
                );
              })}
            </tbody></table></div>
          </div>
        </>
      )}
    </>
  );
}
