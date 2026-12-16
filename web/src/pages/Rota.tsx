import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError, api, post } from '../api';
import { useApp } from '../app-context';
import { addDays, dayName, fmtDate, fmtRange, hrs, SECTION_NAMES, STATE_LABEL, weekStart } from '../format';
import type { Check, Shift } from '../types';
import { HomeSwitch } from '../components/Layout';
import { ShiftDrawer } from '../components/ShiftDrawer';
import { AssignDialog } from '../components/AssignDialog';
import { AckForm, Checks, ErrorBox, Loading, Modal, useLoad } from '../components/ui';

const SECTIONS = ['CARE', 'KITCHEN', 'HSK_DOM'];

function ShiftChip({ s, onOpen, draggable, elsewhere }: { s: Shift; onOpen?: () => void; draggable?: boolean; elsewhere?: boolean }) {
  const vacant = !s.employeeId;
  const cls = ['chip', s.status === 'draft' ? 'draft' : 'published', vacant ? 'vacant' : '', elsewhere ? 'elsewhere' : ''].join(' ');
  const flags: string[] = [];
  if (s.changedAfterPublish) flags.push('Δ');
  if (s.overrideCount > 0) flags.push('!');
  if (s.openCoverRequests > 0) flags.push('⚑');
  const label = `${s.shiftName} ${s.start} to ${s.end}, ${s.roleGroupName}, ${vacant ? 'vacant' : s.employeeName}, ${s.status}`;
  return (
    <button type="button" className={cls} style={{ ['--c' as any]: s.colour }} onClick={onOpen} draggable={draggable}
      onDragStart={(e) => { e.dataTransfer.setData('text/shift', String(s.id)); e.dataTransfer.effectAllowed = 'move'; }}
      title={`${label}${s.changedAfterPublish ? ' · changed since publishing' : ''}${s.overrideCount ? ' · warnings confirmed with a reason' : ''}`} aria-label={label} data-shift-id={s.id}>
      <span className="t">{s.shiftCode ?? '•'} {s.start}–{s.end}</span>
      {s.coveringLabel && <span className="covering">{s.coveringLabel}</span>}
      <span className="s">{elsewhere ? `At ${s.locationName}` : vacant ? `Vacant ${s.roleGroupName}${s.vacancyReason === 'sickness' ? ' · sick' : ''}` : s.roleGroupName}</span>
      {flags.length > 0 && <span className="flags">{flags.map((f) => <span key={f} className="flag">{f}</span>)}</span>}
    </button>
  );
}

export function RotaPage() {
  const { home, meta, can, toast } = useApp();
  const [params, setParams] = useSearchParams();
  const today = meta?.today ?? new Date().toISOString().slice(0, 10);
  const monday = weekStart(params.get('week') ?? today);
  const [section, setSection] = useState<string>('ALL');
  const { data, error, reload, loading } = useLoad(() => (home ? api<any>(`/rota/week?location=${home}&week=${monday}`) : Promise.resolve(null)), [home, monday]);
  const [open, setOpen] = useState<number | null>(null);
  const [adding, setAdding] = useState<{ date: string; employeeId?: number; section: string; shiftTypeId?: number } | null>(null);
  const [assign, setAssign] = useState<{ shiftId: number; employeeId: number; name: string } | null>(null);
  const [modal, setModal] = useState<'publish' | 'copy' | 'guide' | null>(null);
  const [variation, setVariation] = useState<any>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const setWeek = (d: string) => setParams({ week: d });

  const byEmpDay = useMemo(() => {
    const m = new Map<string, Shift[]>();
    if (!data) return m;
    for (const s of [...data.shifts, ...data.elsewhere] as Shift[]) {
      if (!s.employeeId) continue;
      const k = `${s.employeeId}|${s.date}`;
      m.set(k, [...(m.get(k) ?? []), s]);
    }
    return m;
  }, [data]);

  if (!home) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const days: string[] = data.days;
  const canEdit = data.can.edit;
  const homeName = meta?.locations.find((l) => l.id === home)?.name;
  const sections = section === 'ALL' ? SECTIONS : [section];
  const empSection = (e: any) => e.section ?? (e.role_group === 'SENIOR' || e.role_group === 'CARE' ? 'CARE' : null);
  const hoursFor = (empId: number) => (data.shifts as Shift[]).concat(data.elsewhere).filter((s: Shift) => s.employeeId === empId).reduce((a: number, s: Shift) => a + s.paidMinutes, 0);
  const pubState = (date: string, sec: string) => {
    const ss = (data.shifts as Shift[]).filter((s) => s.date === date && s.section === sec);
    if (!ss.length) return 'none';
    const d = ss.filter((s) => s.status === 'draft').length;
    return d === 0 ? 'pub' : d === ss.length ? 'draft' : 'mixed';
  };
  const onDrop = async (e: React.DragEvent, empId: number, empName: string, date: string) => {
    e.preventDefault(); setDropTarget(null);
    const id = Number(e.dataTransfer.getData('text/shift'));
    const s = (data.shifts as Shift[]).find((x) => x.id === id);
    if (!s) return;
    if (s.date !== date) { toast('Drag a shift onto someone on the same day. To change the day, add a new shift.', 'bad'); return; }
    if (s.employeeId === empId) return;
    setAssign({ shiftId: id, employeeId: empId, name: empName });
  };
  const sectionHz = (sec: string) => data.horizon.sections.find((h: any) => h.section === sec);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Weekly rota · {homeName}</h1>
          <p>Employees down the left, days across the top. Dashed outline = draft (not visible to staff); solid = published. Click a shift for details, cover and history; drag a shift onto someone to move it.</p>
        </div>
        <HomeSwitch />
      </div>
      <div className="rota-toolbar">
        <div className="week-nav">
          <button onClick={() => setWeek(addDays(monday, -7))} aria-label="Previous week">‹</button>
          <strong>{fmtRange(monday, addDays(monday, 6))}</strong>
          <button onClick={() => setWeek(addDays(monday, 7))} aria-label="Next week">›</button>
        </div>
        <button className="btn small" onClick={() => setWeek(weekStart(today))}>This week</button>
        <select aria-label="Department" value={section} onChange={(e) => setSection(e.target.value)}>
          <option value="ALL">All departments</option>
          {SECTIONS.map((s) => <option key={s} value={s}>{SECTION_NAMES[s]}</option>)}
        </select>
        <span className="spacer" />
        {canEdit && <button className="btn" onClick={() => setModal('guide')}>+ Positions from usual pattern</button>}
        {canEdit && <button className="btn" onClick={() => setModal('copy')}>⎘ Copy previous week</button>}
        {data.can.publish && <button className="btn primary" onClick={() => setModal('publish')}>Publish…</button>}
        {data.can.absence && <Link className="btn urgent" to="/sickness">✚ Record sickness</Link>}
      </div>
      <div className="legend" style={{ marginBottom: 8 }}>
        <span><span className="chip published" style={{ width: 28, display: 'inline-block', ['--c' as any]: '#0B4F57' }}>&nbsp;</span>Published</span>
        <span><span className="chip draft" style={{ width: 28, display: 'inline-block', ['--c' as any]: '#0B4F57' }}>&nbsp;</span>Draft</span>
        <span><span className="chip vacant" style={{ width: 28, display: 'inline-block' }}>&nbsp;</span>Vacant</span>
        <span><b>Δ</b> changed since publishing</span><span><b>!</b> warning confirmed with reason</span><span><b>⚑</b> cover request open</span>
        <span className="cov-cell covered">Covered</span><span className="cov-cell below_usual">Below usual pattern</span><span className="cov-cell no_senior">No Senior</span>
        {loading && <span>Refreshing…</span>}
      </div>
      <div className="rota" role="region" aria-label="Rota grid">
        <table>
          <thead>
            <tr>
              <th className="namecol">Employee</th>
              {days.map((d) => <th key={d} className={d === today ? 'today' : ''}>{dayName(d)} {fmtDate(d, { day: false })}
                <span className="pubstate">{sections.map((sec) => { const st = pubState(d, sec); return <span key={sec} title={`${SECTION_NAMES[sec]}: ${st === 'pub' ? 'published' : st === 'draft' ? 'draft' : st === 'mixed' ? 'partly published' : 'no shifts'}`} className={`secline ${st}`} style={{ display: section === 'ALL' ? 'inline-block' : 'block', margin: 1 }}>{section === 'ALL' ? SECTION_NAMES[sec][0] : st === 'pub' ? 'Published' : st === 'draft' ? 'Draft' : st === 'mixed' ? 'Partly published' : 'No shifts'}</span>; })}</span>
              </th>)}
              <th className="hourscol">Paid hours<br /><span className="tiny muted">week / contract</span></th>
            </tr>
          </thead>
          <tbody>
            {sections.map((sec) => {
              const emps = (data.employees as any[]).filter((e) => empSection(e) === sec || (data.shifts as Shift[]).some((s) => s.section === sec && s.employeeId === e.id));
              const vacant = (data.shifts as Shift[]).filter((s) => s.section === sec && !s.employeeId);
              const types = (data.coverage.types as any[]).filter((t) => t.rota_section === sec);
              const hz = sectionHz(sec);
              return [
                <tr key={`${sec}-h`} className="section-row"><td colSpan={9}>{SECTION_NAMES[sec]}{hz && <span style={{ fontWeight: 400, marginLeft: 12, fontSize: '.76rem' }}>{hz.meets ? `✓ published ${hz.daysAhead} days ahead` : `✗ published ${Math.max(0, hz.daysAhead)} of the required ${hz.required} days ahead`}</span>}</td></tr>,
                <tr key={`${sec}-cov`} className="cov-row">
                  <td className="namecol"><strong>Coverage</strong><div className="tiny muted">Filled against usual pattern (a guide, not a minimum)</div></td>
                  {days.map((d) => (
                    <td key={d}>
                      <div className="cov">
                        {types.map((t) => {
                          const c = data.coverage.cells.find((x: any) => x.date === d && x.shiftTypeId === t.id);
                          if (!c) return null;
                          const detail = c.roles.map((r: any) => `${r.roleName} ${r.filled}/${r.usual}${r.optional ? ` (+${r.optional} optional)` : ''}`).join(', ');
                          return (
                            <button key={t.id} type="button" className={`cov-cell ${c.state}`} style={{ border: 0, font: 'inherit', cursor: 'pointer' }} onClick={() => setVariation({ ...c, date: d })}
                              title={`${t.name}: ${detail}. ${STATE_LABEL[c.state]}${c.variation ? `. Variation: ${c.variation.reason}` : ''}`} aria-label={`${t.name} coverage ${d}: ${detail}`}>
                              <span>{t.code}</span>
                              <span>{sec === 'CARE' ? c.roles.map((r: any) => `${r.roleGroup === 'SENIOR' ? 'S' : 'C'}${r.filled}/${r.usual}`).join(' ') : `${c.totalFilled}/${c.totalUsual}`}{c.variation ? ' ✎' : ''}</span>
                            </button>
                          );
                        })}
                      </div>
                    </td>
                  ))}
                  <td />
                </tr>,
                <tr key={`${sec}-v`} className="vacant-row">
                  <td className="namecol">Vacant shifts <span className="pill bad">{vacant.length}</span><div className="tiny muted">Drag onto a person, or click to find cover</div></td>
                  {days.map((d) => (
                    <td key={d} className={`day ${d === today ? 'today' : ''}`}>
                      {vacant.filter((s) => s.date === d).map((s) => <ShiftChip key={s.id} s={s} onOpen={() => setOpen(s.id)} draggable={canEdit} />)}
                      {canEdit && <button className="add" onClick={() => setAdding({ date: d, section: sec })} aria-label={`Add vacant ${SECTION_NAMES[sec]} shift on ${d}`}>+ add</button>}
                    </td>
                  ))}
                  <td />
                </tr>,
                ...emps.map((e) => {
                  const paid = hoursFor(e.id);
                  const over = e.contract_type !== 'bank' && paid > e.contracted_minutes_week;
                  return (
                    <tr key={`${sec}-${e.id}`}>
                      <td className="namecol">
                        <div className="emp-name"><Link to={`/employees/${e.id}`} style={{ color: 'inherit', textDecoration: 'none' }}>{e.name}</Link></div>
                        <div className="emp-meta">
                          <span>{e.job_title}</span>
                          {e.base_location_id !== home && <span className="pill info" title="Based at another home">{e.base_home}</span>}
                          {e.contract_type === 'bank' && <span className="pill">Bank</span>}
                          {e.authorised_roles.map((r: string) => <span key={r} className="pill teal">{r}</span>)}
                          {e.restrictions.map((r: any, i: number) => <span key={i} className="restr" title={r.validTo ? `Temporary until ${r.validTo}` : 'Working restriction'}>{r.text}{r.validTo ? ` (to ${fmtDate(r.validTo, { day: false })})` : ''}</span>)}
                        </div>
                      </td>
                      {days.map((d) => {
                        const k = `${e.id}|${d}`;
                        const shifts = (byEmpDay.get(k) ?? []).filter((s) => s.locationId !== home || s.section === sec);
                        const absence = e.absences.find((a: any) => a.start <= d && a.end >= d);
                        const absent = !!absence;
                        const hol = (e.leave ?? []).find((l: any) => l.start <= d && l.end >= d);
                        return (
                          <td key={d} className={`day ${d === today ? 'today' : ''} ${absent ? 'absent' : ''} ${dropTarget === `${sec}${k}` ? 'drop' : ''}`}
                            onDragOver={canEdit ? (ev) => { ev.preventDefault(); setDropTarget(`${sec}${k}`); } : undefined} onDragLeave={() => setDropTarget(null)}
                            onDrop={canEdit ? (ev) => onDrop(ev, e.id, e.name, d) : undefined} title={absent ? (absence.sickness === false ? absence.type : 'Off sick') : hol ? (hol.status === 'requested' ? 'Holiday requested, not yet decided' : 'On approved holiday') : undefined}>
                            {absent && <span className="pill bad" style={{ fontSize: '.64rem' }}>{absence.sickness === false ? 'Absent' : 'Off sick'}</span>}
                            {!absent && hol && <span className={`pill ${hol.status === 'requested' ? 'warn' : 'teal'}`} style={{ fontSize: '.64rem' }} data-testid="holiday-pill">{hol.status === 'requested' ? 'Holiday asked' : 'Holiday'}</span>}
                            {shifts.map((s) => <ShiftChip key={s.id} s={s} elsewhere={s.locationId !== home} onOpen={s.locationId === home ? () => setOpen(s.id) : undefined} draggable={canEdit && s.locationId === home} />)}
                            {canEdit && !absent && <button className="add" onClick={() => setAdding({ date: d, employeeId: e.id, section: sec })} aria-label={`Add shift for ${e.name} on ${d}`}>+ add</button>}
                          </td>
                        );
                      })}
                      <td className="hourscol"><span className={over ? 'over' : ''}>{hrs(paid)}h</span> / {e.contract_type === 'bank' ? 'bank' : `${hrs(e.contracted_minutes_week)}h`}
                        {over && <div className="tiny over">+{hrs(paid - e.contracted_minutes_week)}h over contract</div>}
                        {e.contract_type !== 'bank' && paid < e.contracted_minutes_week && <div className="tiny under">{hrs(e.contracted_minutes_week - paid)}h under</div>}
                      </td>
                    </tr>
                  );
                }),
              ];
            })}
          </tbody>
        </table>
      </div>
      {open && <ShiftDrawer shiftId={open} onClose={() => setOpen(null)} onChanged={reload} />}
      {adding && <AddShiftModal home={home} ctx={adding} employees={data.employees} onClose={() => setAdding(null)} onDone={() => { setAdding(null); reload(); }} />}
      {assign && <AssignDialog shiftId={assign.shiftId} employeeId={assign.employeeId} employeeName={assign.name} onClose={() => setAssign(null)} onDone={() => { setAssign(null); reload(); }} />}
      {modal === 'publish' && <PublishModal home={home} monday={monday} horizon={data.horizon} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
      {modal === 'copy' && <CopyModal home={home} monday={monday} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
      {modal === 'guide' && <GuideModal home={home} monday={monday} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
      {variation && <VariationModal home={home} cell={variation} canStaffing={data.can.staffing} canEdit={canEdit} onClose={() => setVariation(null)} onDone={() => { setVariation(null); reload(); }} />}
    </>
  );
}

function SectionPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="row">
      {SECTIONS.map((s) => <label key={s} className="check"><input type="checkbox" checked={value.includes(s)} onChange={(e) => onChange(e.target.checked ? [...value, s] : value.filter((x) => x !== s))} />{SECTION_NAMES[s]}</label>)}
    </div>
  );
}

function AddShiftModal({ home, ctx, employees, onClose, onDone }: { home: number; ctx: { date: string; employeeId?: number; section: string }; employees: any[]; onClose: () => void; onDone: () => void }) {
  const { meta, toast } = useApp();
  const emp = employees.find((e) => e.id === ctx.employeeId);
  const types = (meta?.shiftTypes ?? []).filter((t) => t.location_id === home && t.rota_section === ctx.section);
  const groups = (meta?.roleGroups ?? []).filter((g) => g.rota_section === ctx.section);
  const empGroups: string[] = emp ? [emp.role_group, ...emp.authorised_groups].filter(Boolean) : [];
  const [typeId, setTypeId] = useState<number>(types[0]?.id ?? 0);
  const t = types.find((x) => x.id === typeId);
  const defaultGroup = (emp && t?.default_role_groups.find((g) => empGroups.includes(g))) || t?.default_role_groups[0] || groups[0]?.code;
  const [group, setGroup] = useState<string>('');
  const [count, setCount] = useState(1);
  const [acks, setAcks] = useState<Record<string, string>>({});
  const [result, setResult] = useState<{ blocks: Check[]; missing: Check[]; checks: Check[] } | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const g = group || defaultGroup;
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      await post('/shifts', { locationId: home, date: ctx.date, shiftTypeId: typeId, roleGroup: g, employeeId: ctx.employeeId ?? null, acks, count: ctx.employeeId ? 1 : count });
      toast(ctx.employeeId ? `Shift added for ${emp?.name}.` : `${count} vacant position${count > 1 ? 's' : ''} added.`, 'ok');
      onDone();
    } catch (e) {
      if (e instanceof ApiError && e.details?.checks) setResult(e.details); else setErr(e);
    } finally { setBusy(false); }
  };
  const blocked = result && result.blocks.length > 0;
  return (
    <Modal title={emp ? `Add a shift for ${emp.name}` : `Add a vacant ${SECTION_NAMES[ctx.section]} position`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !typeId || !!blocked || (result ? !result.missing.every((m) => acks[m.code]?.trim()) : false)} onClick={save}>{result?.missing.length ? 'Confirm and add' : 'Add shift'}</button></>}>
      <p className="muted small">{fmtDate(ctx.date, { year: true })}. New shifts are drafts unless this date range is already published, in which case they go live and staff are notified.</p>
      <ErrorBox error={err} />
      <div className="form-grid">
        <label className="field">Shift<select value={typeId} onChange={(e) => { setTypeId(Number(e.target.value)); setResult(null); setGroup(''); }}>
          {types.map((x) => <option key={x.id} value={x.id}>{x.name} {x.start_time}–{x.end_time}</option>)}</select></label>
        <label className="field">Position<select value={g} onChange={(e) => { setGroup(e.target.value); setResult(null); }}>
          {groups.map((x) => <option key={x.code} value={x.code}>{x.name}{emp && !empGroups.includes(x.code) ? ' (not held)' : ''}</option>)}</select></label>
        {!ctx.employeeId && <label className="field">How many<input type="number" min={1} max={10} value={count} onChange={(e) => setCount(Number(e.target.value))} /></label>}
      </div>
      {t && <p className="small muted" style={{ marginTop: 8 }}>Handover {t.handover_minutes ? `${t.handover_minutes} min before start` : 'not applicable'} · unpaid break {t.unpaid_break_minutes}m · paid break {t.paid_break_minutes}m{!t.breaks_confirmed && ' · breaks to be confirmed (X5)'}</p>}
      {result && <><Checks checks={result.checks} />{!blocked && <AckForm items={result.missing} acks={acks} setAcks={setAcks} />}</>}
    </Modal>
  );
}

function PublishModal({ home, monday, horizon, onClose, onDone }: { home: number; monday: string; horizon: any; onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  const [from, setFrom] = useState(monday);
  const [to, setTo] = useState(addDays(monday, 6));
  const [secs, setSecs] = useState<string[]>(['CARE']);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await post('/rota/publish', { locationId: home, sections: secs, from, to });
      const n = r.results.reduce((a: number, x: any) => a + x.newlyPublished, 0);
      toast(`Published ${n} shift${n === 1 ? '' : 's'}. ${r.notified} staff notified in the Staff App.`, 'ok');
      onDone();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal title="Publish rota" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !secs.length} onClick={go}>Publish to staff</button></>}>
      <p className="small">Publish one section at a time if you like: anything outside the dates and departments you choose stays in draft. Staff see published shifts straight away and get a notification. A copy of what was published is kept.</p>
      <ErrorBox error={err} />
      <div className="form-grid">
        <label className="field">From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="field">To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      <div className="row" style={{ margin: '8px 0' }}>
        <button className="btn small" onClick={() => { setFrom(monday); setTo(addDays(monday, 6)); }}>This week</button>
        <button className="btn small" onClick={() => { setFrom(monday); setTo(addDays(monday, 27)); }}>Four weeks from this week</button>
      </div>
      <SectionPicker value={secs} onChange={setSecs} />
      <div className="alert info" style={{ marginTop: 10 }}><div>Published so far: {horizon.sections.map((h: any) => `${SECTION_NAMES[h.section]} to ${h.publishedThrough ? fmtDate(h.publishedThrough) : 'nothing'}`).join(' · ')}</div></div>
    </Modal>
  );
}

function CopyModal({ home, monday, onClose, onDone }: { home: number; monday: string; onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  const [from, setFrom] = useState(addDays(monday, -7));
  const [secs, setSecs] = useState<string[]>([...SECTIONS]);
  const [report, setReport] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true); setErr(null);
    try { const r = await post('/rota/copy-week', { locationId: home, fromWeek: weekStart(from), toWeek: monday, sections: secs }); setReport(r); toast(`Copied ${r.created} shifts as drafts.`, 'ok'); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Copy a week into ${fmtRange(monday, addDays(monday, 6))}`} onClose={report ? onDone : onClose}
      footer={report ? <button className="btn primary" onClick={onDone}>Done</button> : <><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !secs.length} onClick={go}>Copy as drafts</button></>}>
      {!report ? (
        <>
          <p className="small">Copies every shift and person from the chosen week as drafts. Days that already have shifts are left alone. Each person is checked again; anyone who now has a problem (sickness, restriction, rest, hours) is left off and the shift is copied as vacant.</p>
          <ErrorBox error={err} />
          <label className="field">Copy from the week starting<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <div style={{ marginTop: 8 }}><SectionPicker value={secs} onChange={setSecs} /></div>
        </>
      ) : (
        <>
          <div className="alert ok">{report.created} shifts copied as drafts; {report.assigned} people copied with them.</div>
          {report.leftVacant.length > 0 && <div className="alert warn" style={{ flexDirection: 'column' }}><strong>Left vacant ({report.leftVacant.length}) because a check failed:</strong>
            <ul>{report.leftVacant.slice(0, 20).map((v: any, i: number) => <li key={i}>{fmtDate(v.date)} · {v.employee}: {v.reason}</li>)}</ul></div>}
          {report.skippedDays.length > 0 && <div className="small muted">Skipped (already had shifts, or already published): {report.skippedDays.join(', ')}</div>}
        </>
      )}
    </Modal>
  );
}

function GuideModal({ home, monday, onClose, onDone }: { home: number; monday: string; onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  const [secs, setSecs] = useState<string[]>([...SECTIONS]);
  const [err, setErr] = useState<unknown>(null);
  const go = async () => {
    try { const r = await post('/rota/fill-from-guide', { locationId: home, week: monday, sections: secs }); toast(`${r.created} vacant draft positions created.`, 'ok'); onDone(); } catch (e) { setErr(e); }
  };
  return (
    <Modal title="Create positions from the usual pattern" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={go}>Create vacant positions</button></>}>
      <p className="small">For each day this week that has no shifts yet, creates vacant draft positions matching the usual staffing pattern (for care: one Senior and three Care staff per shift). You then fill them, add or remove positions as needed, and record a reason for any variation.</p>
      <ErrorBox error={err} />
      <SectionPicker value={secs} onChange={setSecs} />
    </Modal>
  );
}

function VariationModal({ home, cell, canStaffing, canEdit, onClose, onDone }: { home: number; cell: any; canStaffing: boolean; canEdit: boolean; onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  const [reason, setReason] = useState(cell.variation?.reason ?? '');
  const [err, setErr] = useState<unknown>(null);
  const save = async () => {
    try { await post('/rota/variation', { locationId: home, date: cell.date, shiftTypeId: cell.shiftTypeId, reason }); toast('Staffing variation reason saved.', 'ok'); onDone(); } catch (e) { setErr(e); }
  };
  const addPos = async (roleGroup: string) => {
    try { await post('/shifts', { locationId: home, date: cell.date, shiftTypeId: cell.shiftTypeId, roleGroup, count: 1 }); toast('Position added.', 'ok'); onDone(); } catch (e) { setErr(e); }
  };
  return (
    <Modal title={`${cell.shiftName} · ${fmtDate(cell.date)}`} onClose={onClose} footer={<button className="btn" onClick={onClose}>Close</button>}>
      <ErrorBox error={err} />
      <table className="t"><thead><tr><th>Role</th><th className="num">Positions</th><th className="num">Filled</th><th className="num">Usual</th><th>Optional</th><th /></tr></thead>
        <tbody>{cell.roles.map((r: any) => <tr key={r.roleGroup}><td>{r.roleName}</td><td className="num">{r.positions}</td><td className="num">{r.filled}</td><td className="num">{r.usual}</td><td>{r.optional ? `+${r.optional}` : ''}</td>
          <td>{canEdit && <button className="btn small" onClick={() => addPos(r.roleGroup)}>+ Add {r.roleName} position</button>}</td></tr>)}</tbody></table>
      <p className="small" style={{ marginTop: 8 }}>Status: <span className={`cov-cell ${cell.state}`} style={{ display: 'inline-flex' }}>{STATE_LABEL[cell.state]}</span>. The usual pattern is a guide, not a minimum. Managers can staff above or below it and record why.</p>
      {canStaffing && (
        <div className="col">
          <label className="field">Reason for staffing variation<textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Second Senior added for a new admission; or reduced because two residents are in hospital" /></label>
          <div><button className="btn primary" disabled={reason.trim().length < 3} onClick={save}>Save reason</button></div>
          {cell.variation && <div className="tiny muted">Last recorded by {cell.variation.recordedBy}</div>}
        </div>
      )}
    </Modal>
  );
}
