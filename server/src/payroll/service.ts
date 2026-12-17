import { createHash } from 'node:crypto';
import type pg from 'pg';
import type { Db } from '../db/pool.ts';
import { one, q } from '../db/pool.ts';
import { audit } from '../lib/audit.ts';
import { now } from '../lib/clock.ts';
import { notifyPermissionHolders } from '../lib/notify.ts';
import { bankHolidays, loadSettings } from '../lib/settings.ts';
import { payPeriodContaining, periodForCutOff, type PayPeriod } from '../lib/payroll.ts';
import { daysBetween, fmtMinutes, hoursString, londonDate } from '../lib/time.ts';
import { can, HttpError, requirePerm, type CurrentUser } from '../auth/permissions.ts';

/**
 * Payroll: rota approval and export preparation (owner's payroll specification, 17 Dec 2026).
 *
 * The approved, published rota is the source of payroll hours. Attendance, actual times, call-outs, sickness and
 * holiday are used to raise exceptions for the Home Manager to deal with; they never change rota hours silently.
 * Anything agreed beyond the rota is an authorised adjustment, recorded on its own. Nothing here calculates pay.
 *
 * The Sage 50 import layout has not been confirmed, so the export is a clearly marked provisional file.
 */

export type Outcome = 'rota_hours_stand' | 'adjustment_added' | 'not_paid' | 'acknowledged';

export interface PayrollException {
  key: string;
  type: string;
  typeLabel: string;
  employeeId: number | null;
  employeeName: string | null;
  date: string | null;
  title: string;
  detail: string;
  blocking: boolean;
  outcomes: Outcome[];         // empty = must be fixed at source (for example publish the rota)
  fixAt: string | null;        // where to fix it when it cannot be settled here
  resolution: null | { outcome: Outcome; note: string; by: string; at: string };
}

export interface Line { employeeId: number; locationId: number; category: string; minutes: number }

const TYPE_LABELS: Record<string, string> = {
  draft: 'Rota change not published',
  missing_out: 'Missing clock-out',
  no_clock: 'No clock-in',
  attendance: 'Attendance difference',
  extra: 'Extra time recorded',
  no_shift: 'Clocked in without a rota shift',
  actual: 'Actual times difference',
  callout: 'Call-out not reviewed',
  correction: 'Attendance correction waiting',
  sickness: 'Sickness affecting planned hours',
  absence: 'Absence affecting planned hours',
  leave_pending: 'Holiday request not decided',
  over_contract: 'Additional shifts above contract',
  changed: 'Changed after publication',
};

// ------------------------------------------------------------------------------------------ periods

async function calendar(db: Db) {
  const settings = await loadSettings(db);
  const hols = await bankHolidays(db, settings.bankHolidayRegion);
  return { settings, hols };
}

export async function periodFor(db: Db, cutOff: string): Promise<PayPeriod> {
  const { settings, hols } = await calendar(db);
  const [y, m, d] = cutOff.split('-').map(Number);
  if (d !== settings.cutOffDay) throw new HttpError(400, `A payroll period is named by its cut-off date, the ${settings.cutOffDay}th.`);
  return periodForCutOff(y, m, hols, settings.cutOffDay, settings.payWorkingDaysAfter);
}

/** The stored row for a period, created the first time it is used. */
export async function ensurePeriod(db: Db, cutOff: string) {
  const p = await periodFor(db, cutOff);
  await db.query(`INSERT INTO payroll_period (start_date, cut_off, pay_date, label) VALUES ($1,$2,$3,$4) ON CONFLICT (cut_off) DO NOTHING`, [p.start, p.cutOff, p.payDate, p.label]);
  return (await one(db, `SELECT * FROM payroll_period WHERE cut_off=$1`, [p.cutOff]))!;
}

/**
 * Periods around today, and the one to process: the period just closed if today is between its cut-off and pay
 * date and it is not locked yet, otherwise the current period.
 */
export async function payrollPeriods(db: Db) {
  const { settings, hols } = await calendar(db);
  const today = londonDate(now());
  const cur = payPeriodContaining(today, hols, settings.cutOffDay, settings.payWorkingDaysAfter);
  const [y, m] = cur.cutOff.split('-').map(Number);
  const list: (PayPeriod & { locked: boolean; lockedAt: string | null; ready: boolean; exports: number; current: boolean })[] = [];
  for (let i = -3; i <= 1; i++) {
    let mm = m + i, yy = y;
    while (mm < 1) { mm += 12; yy--; }
    while (mm > 12) { mm -= 12; yy++; }
    const p = periodForCutOff(yy, mm, hols, settings.cutOffDay, settings.payWorkingDaysAfter);
    const row = await one(db, `SELECT pp.*, (SELECT count(*)::int FROM payroll_export x WHERE x.period_id=pp.id) AS exports FROM payroll_period pp WHERE cut_off=$1`, [p.cutOff]);
    list.push({ ...p, locked: !!row?.locked_at, lockedAt: row?.locked_at ?? null, ready: !!row?.ready_at, exports: row?.exports ?? 0, current: p.cutOff === cur.cutOff });
  }
  // Between a cut-off and its pay date, the period just closed is the one being processed (until it is locked)
  const prev = list.find((p) => p.cutOff < today && today <= p.payDate && !p.locked);
  const current = list.find((p) => p.current)!;
  return { today, current, processing: prev ?? current, periods: list };
}

/** Changes that would alter hours in a locked period must go through a payroll correction instead. */
export async function assertPeriodOpen(db: Db, date: string, what = 'This change') {
  const p = await one(db, `SELECT label FROM payroll_period WHERE locked_at IS NOT NULL AND $1::date BETWEEN start_date AND cut_off`, [date]);
  if (p) throw new HttpError(409, `${what} falls in the ${p.label} payroll period, which has been exported and locked. Ask HR or Finance to record a payroll correction instead.`);
}

async function lockedRow(db: Db, cutOff: string) {
  const row = await ensurePeriod(db, cutOff);
  if (row.locked_at) throw new HttpError(409, `The ${row.label} payroll period is locked. Changes now need a payroll correction by HR or Finance.`);
  return row;
}

// ------------------------------------------------------------------------------------------ permissions

export function canApproveHome(user: CurrentUser, loc: { id: number; kind: string }) {
  if (loc.kind === 'head_office') return can(user, 'payroll.consolidate') || can(user, 'payroll.approve_any', loc.id);
  return can(user, 'payroll.approve_home', loc.id) || can(user, 'payroll.approve_any', loc.id);
}
function canViewHome(user: CurrentUser, loc: { id: number; kind: string }) {
  return can(user, 'payroll.view', loc.id) || canApproveHome(user, loc) || can(user, 'payroll.consolidate');
}
async function location(db: Db, id: number) {
  const l = await one(db, `SELECT id, code, name, kind FROM location WHERE id=$1`, [id]);
  if (!l) throw new HttpError(404, 'Home not found.');
  return l as { id: number; code: string; name: string; kind: string };
}

// ------------------------------------------------------------------------------------------ hours for one home

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** Work out a home's hours, exceptions and rota version for a period from the records as they are now. */
export async function computeHome(db: Db, period: { start_date: string; cut_off: string; id: number }, locationId: number) {
  const from = period.start_date, to = period.cut_off;
  const nowD = now();
  const settings = await loadSettings(db);

  const shifts = await q(db, `SELECT s.id, s.employee_id, s.shift_date, s.start_time, s.end_time, s.start_at, s.end_at, s.status, s.publication_id, s.changed_after_publish,
      s.unpaid_break_minutes AS unpaid, s.paid_break_minutes AS paid_break, s.handover_minutes AS handover, s.covering_label, rg.name AS role_name,
      (EXTRACT(EPOCH FROM (s.end_at - s.start_at))/60)::int AS sched
      FROM shift s JOIN role_group rg ON rg.code=s.role_group
      WHERE s.location_id=$1 AND s.deleted_at IS NULL AND s.employee_id IS NOT NULL AND s.shift_date BETWEEN $2 AND $3 ORDER BY s.shift_date, s.start_time, s.id`, [locationId, from, to]);
  const published = shifts.filter((s) => s.status === 'published');
  const drafts = shifts.filter((s) => s.status === 'draft');

  const att = await q(db, `SELECT a.*, s.end_at AS shift_end_at FROM attendance_record a LEFT JOIN shift s ON s.id=a.shift_id
      WHERE a.location_id=$1 AND a.work_date BETWEEN $2 AND $3 ORDER BY a.work_date, a.id`, [locationId, from, to]);
  const attByShift = new Map(att.filter((a) => a.shift_id).map((a) => [a.shift_id, a]));
  const actuals = await q(db, `SELECT a.*, s.shift_date FROM actual_time a JOIN shift s ON s.id=a.shift_id
      WHERE s.location_id=$1 AND s.shift_date BETWEEN $2 AND $3 AND s.deleted_at IS NULL`, [locationId, from, to]);
  const callouts = await q(db, `SELECT * FROM call_out WHERE location_id=$1 AND call_date BETWEEN $2 AND $3 ORDER BY call_date, id`, [locationId, from, to]);
  const corrections = await q(db, `SELECT c.*, COALESCE(a.work_date, s.shift_date) AS work_date FROM attendance_correction c
      LEFT JOIN attendance_record a ON a.id=c.attendance_id LEFT JOIN shift s ON s.id=c.shift_id
      WHERE c.status='requested' AND COALESCE(a.location_id, s.location_id)=$1 AND COALESCE(a.work_date, s.shift_date) BETWEEN $2 AND $3`, [locationId, from, to]);
  const adjustments = await q(db, `SELECT pa.*, pc.name AS category_name FROM payroll_adjustment pa JOIN payroll_pay_category pc ON pc.code=pa.category
      WHERE pa.period_id=$1 AND pa.location_id=$2 AND NOT pa.after_lock ORDER BY pa.id`, [period.id, locationId]);
  const liveAdj = adjustments.filter((a) => !a.voided_at);

  // People: anyone on this home's rota in the period, anyone based here, and anyone with an adjustment or call-out here
  const empIds = new Set<number>([...shifts.map((s) => s.employee_id), ...callouts.map((c) => c.employee_id), ...liveAdj.map((a) => a.employee_id), ...att.map((a) => a.employee_id)]);
  const based = await q(db, `SELECT id FROM employee WHERE base_location_id=$1 AND (is_active OR id = ANY($2::int[]))`, [locationId, [...empIds]]);
  for (const b of based) empIds.add(b.id);
  const emps = await q(db, `SELECT e.id, e.employee_no, e.first_name, e.last_name, e.first_name || ' ' || e.last_name AS name, e.contract_type, e.contracted_minutes_week,
      e.base_location_id, bl.name AS base_home, jr.name AS job_title, jr.sort_order, e.payroll_reference, e.is_active
      FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN location bl ON bl.id=e.base_location_id WHERE e.id = ANY($1::int[]) ORDER BY jr.sort_order, e.last_name, e.first_name`, [[...empIds]]);
  const empName = new Map(emps.map((e) => [e.id, e.name as string]));
  const basedHere = new Set(emps.filter((e) => e.base_location_id === locationId).map((e) => e.id as number));

  // Holiday and absence: holiday hours count at the person's base home
  const leave = await q(db, `SELECT * FROM leave_request WHERE employee_id = ANY($1::int[]) AND start_date <= $3 AND end_date >= $2 AND status IN ('approved','requested','cancellation_requested')`, [[...basedHere], from, to]);
  const absences = await q(db, `SELECT a.id, a.employee_id, a.kind, a.start_date, a.end_date, a.status, t.name AS type_name, t.is_sickness
      FROM absence a JOIN absence_type t ON t.code=a.kind WHERE a.employee_id = ANY($1::int[]) AND a.status <> 'cancelled' AND a.start_date <= $3 AND a.end_date >= $2`, [[...empIds], from, to]);

  const notes = await q(db, `SELECT n.*, u.display_name FROM payroll_exception_note n JOIN user_account u ON u.id=n.noted_by WHERE n.period_id=$1 AND n.location_id=$2`, [period.id, locationId]);
  const noteBy = new Map(notes.map((n) => [n.exception_key, n]));
  const adjBySource = new Set(liveAdj.filter((a) => a.source_key).map((a) => a.source_key as string));

  // ---------------------------------------------------------------- exceptions
  const ex: PayrollException[] = [];
  const add = (e: Omit<PayrollException, 'resolution' | 'typeLabel' | 'employeeName'> & { employeeName?: string | null }) => {
    const n = noteBy.get(e.key);
    let resolution: PayrollException['resolution'] = null;
    if (n && e.outcomes.includes(n.outcome) && (n.outcome !== 'adjustment_added' || adjBySource.has(e.key))) {
      resolution = { outcome: n.outcome, note: n.note, by: n.display_name, at: n.noted_at.toISOString() };
    }
    ex.push({ ...e, employeeName: e.employeeName ?? (e.employeeId ? empName.get(e.employeeId) ?? null : null), typeLabel: TYPE_LABELS[e.type] ?? e.type, resolution });
  };
  for (const s of drafts) {
    add({ key: `draft:${s.id}`, type: 'draft', employeeId: s.employee_id, date: s.shift_date, title: `Draft shift ${s.start_time}–${s.end_time} (${s.role_name}) is not published`,
      detail: 'Draft shifts are not payroll hours. Publish the change on the rota, or remove the shift.', blocking: true, outcomes: [], fixAt: 'rota' });
  }
  for (const s of published) {
    const a = attByShift.get(s.id);
    if (!a && settings.payrollFlagMissingClockIn && new Date(s.end_at).getTime() < nowD.getTime()) {
      add({ key: `no_clock:${s.id}`, type: 'no_clock', employeeId: s.employee_id, date: s.shift_date, title: `No clock-in for ${s.start_time}–${s.end_time}`,
        detail: `The rota shows ${fmtMinutes(s.sched - s.unpaid)} paid. There is no attendance record. No times will be made up: confirm the rota hours stand, or add an adjustment if the shift was not worked.`,
        blocking: true, outcomes: ['rota_hours_stand', 'adjustment_added'], fixAt: null });
    }
    if (s.changed_after_publish) {
      add({ key: `changed:${s.id}`, type: 'changed', employeeId: s.employee_id, date: s.shift_date, title: `Changed after the rota was published (${s.start_time}–${s.end_time})`,
        detail: 'Changed by a manager after publication. For information: the current published shift is used.', blocking: false, outcomes: ['acknowledged'], fixAt: null });
    }
  }
  for (const a of att) {
    const planned = a.planned_paid_minutes;
    if (!a.clock_out_at && (a.left_open_at || (a.shift_end_at && new Date(a.shift_end_at).getTime() < nowD.getTime()))) {
      add({ key: `missing_out:${a.id}`, type: 'missing_out', employeeId: a.employee_id, date: a.work_date, title: 'Clocked in but never clocked out',
        detail: 'No finish time will be made up. Correct it in Attendance if the person asks, or confirm the rota hours stand.', blocking: true, outcomes: ['rota_hours_stand', 'adjustment_added'], fixAt: 'attendance' });
      continue;
    }
    if (!a.shift_id) {
      add({ key: `no_shift:${a.id}`, type: 'no_shift', employeeId: a.employee_id, date: a.work_date, title: `Clocked in with no rota shift${a.worked_minutes != null ? ` (${fmtMinutes(a.worked_minutes)} recorded)` : ''}`,
        detail: 'Time without a rota shift is not paid unless you add an agreed adjustment.', blocking: true, outcomes: ['adjustment_added', 'not_paid'], fixAt: null });
      continue;
    }
    if (a.extra_minutes > 0 && a.extra_decision !== 'not_accepted') {
      add({ key: `extra:${a.id}`, type: 'extra', employeeId: a.employee_id, date: a.work_date,
        title: `${fmtMinutes(a.extra_minutes)} beyond the rota${a.extra_label ? ` (labelled ${a.extra_label === 'overtime' ? 'overtime' : 'additional hours'})` : ''}`,
        detail: `${a.extra_decision === 'accepted' ? 'Accepted in the attendance review. ' : ''}Extra time is never paid automatically. Add it as an agreed adjustment, or record that it is not paid.`,
        blocking: true, outcomes: ['adjustment_added', 'not_paid'], fixAt: null });
    }
    if (['needs_review', 'queried'].includes(a.status)) {
      const kinds = (a.exceptions as string[]).filter((k) => k !== 'extra_time').map((k) => (k === 'late' ? `late by ${a.minutes_late} min` : k === 'early_leave' ? `left ${a.minutes_early_leave} min early` : k.replace(/_/g, ' ')));
      if (kinds.length || a.status === 'queried') {
        add({ key: `attendance:${a.id}`, type: 'attendance', employeeId: a.employee_id, date: a.work_date, title: `Attendance ${a.status === 'queried' ? 'queried' : 'not reviewed'}: ${kinds.join(', ') || 'see Attendance'}`,
          detail: `Planned paid ${planned != null ? fmtMinutes(planned) : '–'}, recorded ${a.worked_minutes != null ? fmtMinutes(a.worked_minutes) : '–'}. The rota hours are not reduced automatically.`,
          blocking: true, outcomes: ['rota_hours_stand', 'adjustment_added'], fixAt: 'attendance' });
      }
    }
  }
  for (const a of actuals) {
    if (['awaiting_approval', 'queried'].includes(a.status)) {
      add({ key: `actual:${a.shift_id}`, type: 'actual', employeeId: a.employee_id, date: a.shift_date, title: `Actual times ${a.status === 'queried' ? 'queried' : 'waiting for a decision'}`,
        detail: 'Recorded actual times differ from the rota. The rota hours are not changed automatically.', blocking: true, outcomes: ['rota_hours_stand', 'adjustment_added'], fixAt: 'hours' });
    }
  }
  for (const co of callouts) {
    if (co.payroll_status !== 'reviewed') {
      add({ key: `callout:${co.id}`, type: 'callout', employeeId: co.employee_id, date: co.call_date, title: `Call-out ${co.start_time}–${co.end_time} ${co.payroll_status === 'queried' ? 'queried' : 'not reviewed'} (${fmtMinutes(co.duration_minutes)})`,
        detail: 'Only reviewed call-outs are included. Ask HR or Finance to review it in Maintenance call-outs, or record that it is not paid this period.', blocking: true, outcomes: ['not_paid'], fixAt: 'callouts' });
    }
  }
  for (const c of corrections) {
    add({ key: `correction:${c.id}`, type: 'correction', employeeId: c.employee_id, date: c.work_date, title: 'Attendance correction request waiting for a decision',
      detail: 'Decide it in Attendance first. It will then drop off this list.', blocking: true, outcomes: [], fixAt: 'attendance' });
  }
  for (const ab of absences) {
    const s = ab.start_date < from ? from : ab.start_date, e = ab.end_date > to ? to : ab.end_date;
    const onRotaHere = shifts.some((x) => x.employee_id === ab.employee_id) || basedHere.has(ab.employee_id);
    if (!onRotaHere) continue;
    add({ key: `${ab.is_sickness ? 'sickness' : 'absence'}:${ab.id}`, type: ab.is_sickness ? 'sickness' : 'absence', employeeId: ab.employee_id, date: s,
      title: `${ab.type_name}: ${daysBetween(s, e) + 1} day${daysBetween(s, e) ? 's' : ''} in this period (${s} to ${e})${ab.status === 'open' ? ', still open' : ''}`,
      detail: 'Rota shifts in the absence were made vacant when it was recorded, so they are not counted here. Check the hours are right. Sick pay is worked out in Sage, not here. No reason is shown.',
      blocking: true, outcomes: ['acknowledged'], fixAt: null });
  }
  for (const l of leave.filter((x) => x.status !== 'approved')) {
    add({ key: `leave_pending:${l.id}`, type: 'leave_pending', employeeId: l.employee_id, date: l.start_date, title: `Holiday ${l.status === 'requested' ? 'request' : 'cancellation'} not yet decided (${l.start_date} to ${l.end_date})`,
      detail: 'Holiday hours are only counted once approved. Decide it in Holidays, or note that it is left for next period.', blocking: true, outcomes: ['acknowledged'], fixAt: 'holidays' });
  }

  // ---------------------------------------------------------------- lines by employee and category
  const days = daysBetween(from, to) + 1;
  const perEmp = new Map<number, { shifts: any[]; cat: Record<string, number>; holidayDays: number; absenceDays: number; scheduled: number; unpaid: number; handover: number; otherHomes: number }>();
  const get = (id: number) => {
    if (!perEmp.has(id)) perEmp.set(id, { shifts: [], cat: {}, holidayDays: 0, absenceDays: 0, scheduled: 0, unpaid: 0, handover: 0, otherHomes: 0 });
    return perEmp.get(id)!;
  };
  for (const s of published) {
    const p = get(s.employee_id);
    const a = attByShift.get(s.id);
    p.shifts.push({ id: s.id, date: s.shift_date, start: s.start_time, end: s.end_time, role: s.role_name, covering: s.covering_label, scheduled: s.sched, unpaidBreak: s.unpaid,
      paidBreak: s.paid_break, handover: s.handover, paid: s.sched - s.unpaid, changedAfterPublish: s.changed_after_publish, publicationId: s.publication_id,
      attendance: a ? { status: a.status, clockIn: a.clock_in_at, clockOut: a.clock_out_at, worked: a.worked_minutes, exceptions: a.exceptions } : null });
    p.cat.ROTA = (p.cat.ROTA ?? 0) + s.sched - s.unpaid;
    p.scheduled += s.sched; p.unpaid += s.unpaid; p.handover += s.handover;
  }
  for (const co of callouts.filter((x) => x.payroll_status === 'reviewed')) {
    const p = get(co.employee_id);
    p.cat.CALL_OUT = (p.cat.CALL_OUT ?? 0) + co.duration_minutes;
  }
  for (const l of leave.filter((x) => x.status === 'approved')) {
    const s = l.start_date < from ? from : l.start_date, e = l.end_date > to ? to : l.end_date;
    const inDays = daysBetween(s, e) + 1, allDays = daysBetween(l.start_date, l.end_date) + 1;
    const p = get(l.employee_id);
    p.holidayDays += inDays;
    const mins = Math.round((l.minutes * inDays) / allDays);
    if (mins) p.cat.HOLIDAY = (p.cat.HOLIDAY ?? 0) + mins;
  }
  for (const ab of absences) {
    const s = ab.start_date < from ? from : ab.start_date, e = ab.end_date > to ? to : ab.end_date;
    if (perEmp.has(ab.employee_id) || basedHere.has(ab.employee_id)) get(ab.employee_id).absenceDays += daysBetween(s, e) + 1;
  }
  for (const a of liveAdj) {
    const p = get(a.employee_id);
    p.cat[a.category] = (p.cat[a.category] ?? 0) + a.minutes;
  }
  const otherHome = await q(db, `SELECT employee_id, sum((EXTRACT(EPOCH FROM (end_at - start_at))/60)::int - unpaid_break_minutes)::int AS paid FROM shift
      WHERE employee_id = ANY($1::int[]) AND location_id <> $2 AND status='published' AND deleted_at IS NULL AND shift_date BETWEEN $3 AND $4 GROUP BY employee_id`, [[...empIds], locationId, from, to]);
  for (const o of otherHome) if (perEmp.has(o.employee_id)) perEmp.get(o.employee_id)!.otherHomes = o.paid;

  const employees = emps.filter((e) => perEmp.has(e.id) || basedHere.has(e.id)).map((e) => {
    const p = get(e.id);
    const contracted = e.contract_type === 'bank' ? null : Math.round((e.contracted_minutes_week * days) / 7);
    const total = Object.values(p.cat).reduce((a, b) => a + b, 0);
    const allRota = (p.cat.ROTA ?? 0) + p.otherHomes;
    return { id: e.id, employeeNo: e.employee_no, name: e.name, firstName: e.first_name, lastName: e.last_name, jobTitle: e.job_title, contractType: e.contract_type,
      baseHome: e.base_home, basedHere: e.base_location_id === locationId, payrollReference: e.payroll_reference, contracted, shifts: p.shifts, categories: p.cat,
      scheduled: p.scheduled, unpaidBreaks: p.unpaid, handover: p.handover, holidayDays: p.holidayDays, absenceDays: p.absenceDays, otherHomesRota: p.otherHomes, total,
      overContract: contracted != null && allRota > contracted ? allRota - contracted : 0 };
  });
  for (const e of employees) {
    if (e.overContract > 0) {
      add({ key: `over_contract:${e.id}`, type: 'over_contract', employeeId: e.id, date: null, title: `Rota hours ${fmtMinutes(e.overContract)} above contracted hours for the period`,
        detail: `Contracted ${fmtMinutes(e.contracted ?? 0)} for the period; rota ${fmtMinutes((e.categories.ROTA ?? 0) + e.otherHomesRota)} across all homes. The extra shifts are on the published rota and are paid as rota hours. Check they were agreed. Whether any of it is overtime is for Ashmere to confirm.`,
        blocking: true, outcomes: ['acknowledged'], fixAt: null });
    }
  }
  const lines: Line[] = [];
  for (const e of employees) for (const [cat, m] of Object.entries(e.categories)) if (m) lines.push({ employeeId: e.id, locationId, category: cat, minutes: m });
  lines.sort((a, b) => a.employeeId - b.employeeId || a.category.localeCompare(b.category));

  // ---------------------------------------------------------------- rota version: which publications, and a fingerprint of the shifts
  const fp = shifts.map((s) => `${s.id}|${s.employee_id}|${new Date(s.start_at).toISOString()}|${new Date(s.end_at).toISOString()}|${s.unpaid}|${s.status}`).join('\n');
  const rotaVersion = { publications: [...new Set(published.map((s) => s.publication_id).filter(Boolean))].sort((a, b) => a - b), shiftCount: published.length,
    fingerprint: sha(fp).slice(0, 16), linesFingerprint: sha(JSON.stringify(lines)).slice(0, 16) };
  const totals: Record<string, number> = {};
  for (const l of lines) totals[l.category] = (totals[l.category] ?? 0) + l.minutes;
  const totalMinutes = lines.reduce((a, l) => a + l.minutes, 0);
  ex.sort((a, b) => Number(!!a.resolution) - Number(!!b.resolution) || Number(b.blocking) - Number(a.blocking) || (a.date ?? '').localeCompare(b.date ?? '') || a.key.localeCompare(b.key));
  return { employees, exceptions: ex, adjustments, lines, rotaVersion, totals, totalMinutes, days };
}

async function currentApproval(db: Db, periodId: number, locationId: number) {
  return one(db, `SELECT * FROM payroll_home_approval WHERE period_id=$1 AND location_id=$2 AND status='approved'`, [periodId, locationId]);
}

function approvalState(appr: any, live: { rotaVersion: any; exceptions: PayrollException[] }) {
  if (!appr) return { state: 'not_approved' as const, reasons: [] as string[] };
  const reasons: string[] = [];
  if (appr.rota_version.fingerprint !== live.rotaVersion.fingerprint) reasons.push('The rota has changed since approval.');
  if (appr.rota_version.linesFingerprint !== live.rotaVersion.linesFingerprint) reasons.push('Hours have changed since approval (for example a holiday or call-out decided later).');
  const newOpen = live.exceptions.filter((e) => e.blocking && !e.resolution && !(appr.exceptions as any[]).some((x) => x.key === e.key));
  if (newOpen.length) reasons.push(`${newOpen.length} new exception${newOpen.length > 1 ? 's' : ''} since approval.`);
  return { state: reasons.length ? ('out_of_date' as const) : ('approved' as const), reasons };
}

/** The Home Manager's payroll screen for one home. */
export async function homeReview(db: Db, user: CurrentUser, cutOff: string, locationId: number) {
  const loc = await location(db, locationId);
  if (!canViewHome(user, loc)) throw new HttpError(404, 'Not found.');
  const period = await ensurePeriod(db, cutOff);
  const live = await computeHome(db, period, locationId);
  const appr = await currentApproval(db, period.id, locationId);
  const history = await q(db, `SELECT a.id, a.approved_by_name, a.approved_at, a.comments, a.rota_version, a.totals, a.status, a.withdrawn_at, a.withdrawn_reason, wu.display_name AS withdrawn_by
      FROM payroll_home_approval a LEFT JOIN user_account wu ON wu.id=a.withdrawn_by WHERE a.period_id=$1 AND a.location_id=$2 ORDER BY a.id DESC`, [period.id, locationId]);
  const st = approvalState(appr, live);
  const categories = await q(db, `SELECT code, name, description, sage_reference, is_example FROM payroll_pay_category ORDER BY sort_order`);
  const open = live.exceptions.filter((e) => e.blocking && !e.resolution);
  const locked = !!period.locked_at;
  return {
    period: { cutOff: period.cut_off, start: period.start_date, payDate: period.pay_date, label: period.label, locked, lockedAt: period.locked_at, beforeCutOff: londonDate(now()) <= period.cut_off },
    location: loc, ...live, categories,
    approval: appr ? { id: appr.id, by: appr.approved_by_name, at: appr.approved_at, comments: appr.comments, rotaVersion: appr.rota_version, totals: appr.totals, exceptions: appr.exceptions, ...st } : { state: 'not_approved' },
    history, openBlocking: open.length,
    can: { approve: canApproveHome(user, loc) && !locked, adjust: can(user, 'payroll.adjust', locationId) && !locked && !appr, resolve: (canApproveHome(user, loc) || can(user, 'payroll.adjust', locationId)) && !locked && !appr },
  };
}

// ------------------------------------------------------------------------------------------ actions before approval

async function assertCanWork(c: pg.PoolClient, user: CurrentUser, cutOff: string, locationId: number) {
  const loc = await location(c, locationId);
  if (!canApproveHome(user, loc) && !can(user, 'payroll.adjust', locationId)) {
    if (!canViewHome(user, loc)) throw new HttpError(404, 'Not found.');
    throw new HttpError(403, 'You do not have permission to do this.');
  }
  const period = await lockedRow(c, cutOff);
  if (await currentApproval(c, period.id, locationId)) throw new HttpError(409, `${loc.name}'s hours are already approved for ${period.label}. Withdraw the approval first to make changes.`);
  return { loc, period };
}

export async function resolveExceptions(c: pg.PoolClient, user: CurrentUser, cutOff: string, locationId: number, input: { keys: string[]; outcome: Outcome; note: string }) {
  const { loc, period } = await assertCanWork(c, user, cutOff, locationId);
  if (!input.note.trim()) throw new HttpError(400, 'Please add a note saying how this was checked.');
  if (input.outcome === 'adjustment_added') throw new HttpError(400, 'Add the adjustment itself; the exception is settled when it is saved.');
  const live = await computeHome(c, period, locationId);
  const byKey = new Map(live.exceptions.map((e) => [e.key, e]));
  for (const k of input.keys) {
    const e = byKey.get(k);
    if (!e) throw new HttpError(404, 'That exception is no longer open. Refresh the page.');
    if (!e.outcomes.includes(input.outcome)) throw new HttpError(400, e.outcomes.length ? `“${e.typeLabel}” cannot be settled that way.` : `“${e.typeLabel}” has to be fixed at source, not settled here.`);
  }
  for (const k of input.keys) {
    const e = byKey.get(k)!;
    await c.query(`INSERT INTO payroll_exception_note (period_id, location_id, exception_key, outcome, note, noted_by) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (period_id, location_id, exception_key) DO UPDATE SET outcome=EXCLUDED.outcome, note=EXCLUDED.note, noted_by=EXCLUDED.noted_by, noted_at=now()`,
      [period.id, locationId, k, input.outcome, input.note.trim(), user.id]);
    await audit(c, user, { action: 'payroll.exception_noted', entityType: 'payroll_period', entityId: period.id, locationId,
      summary: `${loc.name}, ${period.label}: ${e.typeLabel}${e.employeeName ? ` for ${e.employeeName}` : ''}${e.date ? ` (${e.date})` : ''} marked “${input.outcome.replace(/_/g, ' ')}”`,
      after: { key: k, outcome: input.outcome }, reason: input.note.trim() });
  }
  return { settled: input.keys.length };
}

export async function addAdjustment(c: pg.PoolClient, user: CurrentUser, cutOff: string, locationId: number, input: { employeeId: number; category: string; minutes: number; reason: string; sourceKey?: string | null }) {
  requirePerm(user, 'payroll.adjust', locationId);
  const { loc, period } = await assertCanWork(c, user, cutOff, locationId);
  return insertAdjustment(c, user, period, loc, input, false);
}

async function insertAdjustment(c: pg.PoolClient, user: CurrentUser, period: any, loc: { id: number; name: string }, input: { employeeId: number; category: string; minutes: number; reason: string; sourceKey?: string | null }, afterLock: boolean) {
  if (!input.reason.trim()) throw new HttpError(400, 'Please give the reason for the adjustment and who agreed it.');
  if (!input.minutes) throw new HttpError(400, 'Enter the hours to add or take away.');
  const cat = await one(c, `SELECT code, name FROM payroll_pay_category WHERE code=$1`, [input.category]);
  if (!cat) throw new HttpError(400, 'Unknown pay category.');
  const emp = await one(c, `SELECT id, first_name || ' ' || last_name AS name FROM employee WHERE id=$1`, [input.employeeId]);
  if (!emp) throw new HttpError(404, 'Employee not found.');
  if (input.sourceKey) {
    const live = await computeHome(c, period, loc.id);
    const e = live.exceptions.find((x) => x.key === input.sourceKey);
    if (!e || !e.outcomes.includes('adjustment_added')) throw new HttpError(400, 'That exception cannot be settled with an adjustment.');
    if (e.employeeId && e.employeeId !== input.employeeId) throw new HttpError(400, 'The adjustment must be for the person the exception is about.');
  }
  const r = await one(c, `INSERT INTO payroll_adjustment (period_id, location_id, employee_id, category, minutes, reason, source_key, after_lock, created_by, created_by_name)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, [period.id, loc.id, input.employeeId, input.category, input.minutes, input.reason.trim(), input.sourceKey ?? null, afterLock, user.id, user.displayName]);
  if (input.sourceKey) {
    await c.query(`INSERT INTO payroll_exception_note (period_id, location_id, exception_key, outcome, note, noted_by) VALUES ($1,$2,$3,'adjustment_added',$4,$5)
        ON CONFLICT (period_id, location_id, exception_key) DO UPDATE SET outcome='adjustment_added', note=EXCLUDED.note, noted_by=EXCLUDED.noted_by, noted_at=now()`,
      [period.id, loc.id, input.sourceKey, `Adjustment #${r!.id}: ${input.reason.trim()}`, user.id]);
  }
  await audit(c, user, { action: afterLock ? 'payroll.correction_added' : 'payroll.adjustment_added', entityType: 'payroll_adjustment', entityId: r!.id, locationId: loc.id,
    summary: `${afterLock ? 'Correction' : 'Adjustment'} for ${emp.name} at ${loc.name}, ${period.label}: ${input.minutes > 0 ? '+' : ''}${fmtMinutes(input.minutes)} ${cat.name}`,
    after: { employeeId: input.employeeId, category: input.category, minutes: input.minutes, sourceKey: input.sourceKey ?? null }, reason: input.reason.trim() });
  return { id: r!.id as number };
}

export async function voidAdjustment(c: pg.PoolClient, user: CurrentUser, id: number, reason: string) {
  const a = await one(c, `SELECT pa.*, pp.cut_off, pp.label, pp.locked_at, l.name AS location_name FROM payroll_adjustment pa JOIN payroll_period pp ON pp.id=pa.period_id JOIN location l ON l.id=pa.location_id WHERE pa.id=$1`, [id]);
  if (!a) throw new HttpError(404, 'Not found.');
  if (a.voided_at) throw new HttpError(409, 'Already voided.');
  if (!reason.trim()) throw new HttpError(400, 'Please give a reason.');
  if (a.after_lock) {
    requirePerm(user, 'payroll.correct_locked', a.location_id);
    const used = await one(c, `SELECT 1 FROM payroll_export WHERE period_id=$1 AND status='confirmed' AND (summary->'correctionIds') @> to_jsonb($2::int)`, [a.period_id, id]);
    if (used) throw new HttpError(409, 'This correction is in a confirmed export. Record a further correction instead.');
  } else {
    requirePerm(user, 'payroll.adjust', a.location_id);
    await assertCanWork(c, user, a.cut_off, a.location_id);
  }
  await c.query(`UPDATE payroll_adjustment SET voided_by=$2, voided_at=now(), void_reason=$3 WHERE id=$1`, [id, user.id, reason.trim()]);
  await audit(c, user, { action: 'payroll.adjustment_voided', entityType: 'payroll_adjustment', entityId: id, locationId: a.location_id,
    summary: `${a.after_lock ? 'Correction' : 'Adjustment'} #${id} voided (${a.location_name}, ${a.label}). The original is kept.`, reason: reason.trim() });
}

export async function approveHome(c: pg.PoolClient, user: CurrentUser, cutOff: string, locationId: number, comments: string) {
  const loc = await location(c, locationId);
  if (!canApproveHome(user, loc)) {
    if (!canViewHome(user, loc)) throw new HttpError(404, 'Not found.');
    throw new HttpError(403, `You are not authorised to approve payroll hours for ${loc.name}.`);
  }
  const period = await lockedRow(c, cutOff);
  if (await currentApproval(c, period.id, locationId)) throw new HttpError(409, `${loc.name} is already approved for ${period.label}.`);
  const live = await computeHome(c, period, locationId);
  const open = live.exceptions.filter((e) => e.blocking && !e.resolution);
  if (open.length) throw new HttpError(409, `${open.length} exception${open.length > 1 ? 's need' : ' needs'} dealing with before these hours can be approved.`, { open: open.map((e) => e.key) });
  const exceptions = live.exceptions.map((e) => ({ key: e.key, type: e.type, typeLabel: e.typeLabel, employeeId: e.employeeId, employeeName: e.employeeName, date: e.date, title: e.title, blocking: e.blocking, resolution: e.resolution }));
  const r = await one(c, `INSERT INTO payroll_home_approval (period_id, location_id, approved_by, approved_by_name, rota_version, comments, exceptions, lines, totals)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, approved_at`,
    [period.id, locationId, user.id, user.displayName, JSON.stringify(live.rotaVersion), comments.trim(), JSON.stringify(exceptions), JSON.stringify(live.lines), JSON.stringify({ ...live.totals, total: live.totalMinutes, employees: live.employees.filter((e) => e.total).length })]);
  await audit(c, user, { action: 'payroll.home_approved', entityType: 'payroll_home_approval', entityId: r!.id, locationId,
    summary: `Payroll hours approved for ${loc.name}, ${period.label} (${period.start_date} to ${period.cut_off}): ${hoursString(live.totalMinutes)} hours, ${exceptions.length} exception${exceptions.length === 1 ? '' : 's'} dealt with. Rota version ${live.rotaVersion.fingerprint}`,
    after: { rotaVersion: live.rotaVersion, totals: live.totals, comments: comments.trim() } });
  await notifyPermissionHolders(c, 'payroll.consolidate', locationId, 'payroll.home_approved', 'Payroll hours approved', `${loc.name}'s hours for ${period.label} were approved by ${user.displayName}.`, { cutOff: period.cut_off, locationId });
  return { id: r!.id as number };
}

export async function withdrawApproval(c: pg.PoolClient, user: CurrentUser, cutOff: string, locationId: number, reason: string) {
  const loc = await location(c, locationId);
  if (!canApproveHome(user, loc) && !can(user, 'payroll.consolidate')) throw new HttpError(canViewHome(user, loc) ? 403 : 404, 'You do not have permission to do this.');
  const period = await lockedRow(c, cutOff);
  const appr = await currentApproval(c, period.id, locationId);
  if (!appr) throw new HttpError(409, 'There is no approval to withdraw.');
  if (!reason.trim()) throw new HttpError(400, 'Please give a reason.');
  await c.query(`UPDATE payroll_home_approval SET status='withdrawn', withdrawn_by=$2, withdrawn_at=now(), withdrawn_reason=$3 WHERE id=$1`, [appr.id, user.id, reason.trim()]);
  await c.query(`UPDATE payroll_period SET ready_by=NULL, ready_at=NULL, ready_note=NULL WHERE id=$1`, [period.id]);
  await audit(c, user, { action: 'payroll.approval_withdrawn', entityType: 'payroll_home_approval', entityId: appr.id, locationId,
    summary: `Payroll approval withdrawn for ${loc.name}, ${period.label}. The original approval record is kept.`, reason: reason.trim() });
}

// ------------------------------------------------------------------------------------------ consolidated position

async function consolidate(db: Db, period: any) {
  const locs = await q(db, `SELECT id, code, name, kind FROM location ORDER BY sort_order, id`);
  const homes = [];
  const rows = new Map<number, { minutes: Record<number, number>; categories: Record<string, number>; corrections: number }>();
  const settings = await loadSettings(db);
  for (const l of locs) {
    const live = await computeHome(db, period, l.id);
    const appr = await currentApproval(db, period.id, l.id);
    const st = approvalState(appr, live);
    const required = l.kind === 'home' || live.lines.length > 0 || !!appr;
    const lines: Line[] = appr ? appr.lines : live.lines;
    const total = lines.reduce((a, x) => a + x.minutes, 0);
    homes.push({ id: l.id, code: l.code, name: l.name, kind: l.kind, required, state: st.state, reasons: st.reasons, approvedBy: appr?.approved_by_name ?? null, approvedAt: appr?.approved_at ?? null,
      comments: appr?.comments ?? '', rotaVersion: appr?.rota_version ?? live.rotaVersion, totalMinutes: total, employees: new Set(lines.map((x) => x.employeeId)).size,
      openExceptions: live.exceptions.filter((e) => e.blocking && !e.resolution).length, usingApproved: !!appr, lines });
    for (const x of lines) {
      if (!rows.has(x.employeeId)) rows.set(x.employeeId, { minutes: {}, categories: {}, corrections: 0 });
      const r = rows.get(x.employeeId)!;
      r.minutes[l.id] = (r.minutes[l.id] ?? 0) + x.minutes;
      r.categories[x.category] = (r.categories[x.category] ?? 0) + x.minutes;
    }
  }
  const corrections = await q(db, `SELECT pa.*, pc.name AS category_name, l.name AS location_name, e.first_name || ' ' || e.last_name AS employee_name
      FROM payroll_adjustment pa JOIN payroll_pay_category pc ON pc.code=pa.category JOIN location l ON l.id=pa.location_id JOIN employee e ON e.id=pa.employee_id
      WHERE pa.period_id=$1 AND pa.after_lock ORDER BY pa.id`, [period.id]);
  for (const x of corrections.filter((c) => !c.voided_at)) {
    if (!rows.has(x.employee_id)) rows.set(x.employee_id, { minutes: {}, categories: {}, corrections: 0 });
    const r = rows.get(x.employee_id)!;
    r.minutes[x.location_id] = (r.minutes[x.location_id] ?? 0) + x.minutes;
    r.categories[x.category] = (r.categories[x.category] ?? 0) + x.minutes;
    r.corrections += x.minutes;
  }
  const emps = await q(db, `SELECT e.id, e.employee_no, e.first_name, e.last_name, e.first_name || ' ' || e.last_name AS name, e.payroll_reference, jr.name AS job_title, bl.name AS base_home
      FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN location bl ON bl.id=e.base_location_id WHERE e.id = ANY($1::int[]) ORDER BY e.last_name, e.first_name`, [[...rows.keys()]]);
  const employees = emps.map((e) => {
    const r = rows.get(e.id)!;
    return { ...e, byHome: r.minutes, categories: r.categories, corrections: r.corrections, total: Object.values(r.categories).reduce((a, b) => a + b, 0) };
  });
  return { homes, employees, corrections, settings };
}

function readiness(period: any, data: Awaited<ReturnType<typeof consolidate>>) {
  const problems: { code: string; message: string }[] = [];
  for (const h of data.homes.filter((x) => x.required)) {
    if (h.state === 'not_approved') problems.push({ code: `not_approved:${h.id}`, message: `${h.name} has not approved its hours.` });
    if (h.state === 'out_of_date') problems.push({ code: `out_of_date:${h.id}`, message: `${h.name}'s approval is out of date: ${h.reasons.join(' ')}` });
  }
  const noRef = data.employees.filter((e) => !e.payroll_reference && e.total);
  if (noRef.length) problems.push({ code: 'payroll_reference', message: `${noRef.length} ${noRef.length === 1 ? 'person has' : 'people have'} no payroll reference: ${noRef.slice(0, 5).map((e) => e.name).join(', ')}${noRef.length > 5 ? ', …' : ''}.` });
  if (!period.ready_at && !period.locked_at) problems.push({ code: 'not_ready', message: 'HR or Finance has not confirmed the period is ready for export.' });
  return problems;
}

export async function consolidated(db: Db, user: CurrentUser, cutOff: string) {
  if (!can(user, 'payroll.consolidate') && !can(user, 'payroll.export')) throw new HttpError(404, 'Not found.');
  const period = await ensurePeriod(db, cutOff);
  const data = await consolidate(db, period);
  const exports = await q(db, `SELECT id, revision, format, file_name, file_sha256, employee_count, total_minutes, summary, override_reason, overridden_checks, generated_by_name, generated_at,
      status, confirmed_at, confirm_note, (SELECT display_name FROM user_account WHERE id=confirmed_by) AS confirmed_by FROM payroll_export WHERE period_id=$1 ORDER BY revision DESC`, [period.id]);
  const categories = await q(db, `SELECT code, name, description, sage_reference, is_example FROM payroll_pay_category ORDER BY sort_order`);
  const problems = readiness(period, data);
  const readyBlockers = problems.filter((p) => p.code !== 'not_ready');
  const lastConfirmed = exports.find((x) => x.status === 'confirmed');
  const pendingCorrections = data.corrections.filter((c) => !c.voided_at && !(lastConfirmed?.summary?.correctionIds ?? []).includes(c.id));
  return {
    period: { cutOff: period.cut_off, start: period.start_date, payDate: period.pay_date, label: period.label, locked: !!period.locked_at, lockedAt: period.locked_at,
      ready: !!period.ready_at, readyAt: period.ready_at, readyNote: period.ready_note, readyBy: period.ready_by ? (await one(db, `SELECT display_name FROM user_account WHERE id=$1`, [period.ready_by]))?.display_name : null },
    homes: data.homes.map(({ lines, ...h }) => h), employees: data.employees, corrections: data.corrections, categories, exports, problems, pendingCorrections: pendingCorrections.length,
    settings: { splitByHome: data.settings.payrollSplitByHome, includeHoliday: data.settings.payrollIncludeHoliday },
    can: { confirmReady: can(user, 'payroll.consolidate') && !period.locked_at && !period.ready_at && readyBlockers.length === 0,
      export: can(user, 'payroll.export'), override: can(user, 'payroll.override'), correct: can(user, 'payroll.correct_locked') && !!period.locked_at,
      setReference: can(user, 'payroll.consolidate'), setSage: can(user, 'payroll.export') },
  };
}

export async function confirmReady(c: pg.PoolClient, user: CurrentUser, cutOff: string, note: string) {
  requirePerm(user, 'payroll.consolidate');
  const period = await lockedRow(c, cutOff);
  if (period.ready_at) throw new HttpError(409, 'Already confirmed as ready.');
  const data = await consolidate(c, period);
  const problems = readiness(period, data).filter((p) => p.code !== 'not_ready');
  if (problems.length) throw new HttpError(409, `Not ready: ${problems.map((p) => p.message).join(' ')}`, { problems });
  await c.query(`UPDATE payroll_period SET ready_by=$2, ready_at=now(), ready_note=$3 WHERE id=$1`, [period.id, user.id, note.trim()]);
  const total = data.employees.reduce((a, e) => a + e.total, 0);
  await audit(c, user, { action: 'payroll.ready_confirmed', entityType: 'payroll_period', entityId: period.id,
    summary: `${period.label} payroll confirmed ready for export: ${data.employees.length} people, ${hoursString(total)} hours`, reason: note.trim() || null });
}

export async function setPayrollReference(c: pg.PoolClient, user: CurrentUser, employeeId: number, reference: string, reason: string) {
  requirePerm(user, 'payroll.consolidate');
  const ref = reference.trim();
  if (!ref) throw new HttpError(400, 'Enter a payroll reference.');
  if (!reason.trim()) throw new HttpError(400, 'Please give a reason.');
  const emp = await one(c, `SELECT id, payroll_reference, first_name || ' ' || last_name AS name FROM employee WHERE id=$1`, [employeeId]);
  if (!emp) throw new HttpError(404, 'Employee not found.');
  const clash = await one(c, `SELECT 1 FROM employee WHERE payroll_reference=$1 AND id<>$2`, [ref, employeeId]);
  if (clash) throw new HttpError(409, 'Another employee already has that payroll reference.');
  await c.query(`UPDATE employee SET payroll_reference=$2, updated_at=now() WHERE id=$1`, [employeeId, ref]);
  await audit(c, user, { action: 'employee.payroll_reference', entityType: 'employee', entityId: employeeId, summary: `Payroll reference for ${emp.name} set to ${ref}`,
    before: { payrollReference: emp.payroll_reference }, after: { payrollReference: ref }, reason: reason.trim() });
}

export async function setSageReference(c: pg.PoolClient, user: CurrentUser, code: string, sageReference: string | null, reason: string) {
  requirePerm(user, 'payroll.export');
  const cat = await one(c, `SELECT * FROM payroll_pay_category WHERE code=$1`, [code]);
  if (!cat) throw new HttpError(404, 'Unknown pay category.');
  if (!reason.trim()) throw new HttpError(400, 'Please give a reason.');
  const v = sageReference?.trim() || null;
  await c.query(`UPDATE payroll_pay_category SET sage_reference=$2, updated_by=$3, updated_at=now() WHERE code=$1`, [code, v, user.id]);
  await audit(c, user, { action: 'payroll.sage_reference', entityType: 'payroll_pay_category', entityId: code, summary: `Sage 50 pay element for ${cat.name} set to ${v ?? '(not set)'}`,
    before: { sageReference: cat.sage_reference }, after: { sageReference: v }, reason: reason.trim() });
}

// ------------------------------------------------------------------------------------------ export

const csvCell = (v: unknown) => {
  const s = v == null ? '' : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;   // no spreadsheet formulas
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const csv = (rows: unknown[][]) => rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

export async function generateExport(c: pg.PoolClient, user: CurrentUser, cutOff: string, input: { overrideReason?: string | null }) {
  requirePerm(user, 'payroll.export');
  const period = await ensurePeriod(c, cutOff);
  await c.query(`SELECT 1 FROM payroll_period WHERE id=$1 FOR UPDATE`, [period.id]);
  const data = await consolidate(c, period);
  const previous = await q(c, `SELECT * FROM payroll_export WHERE period_id=$1 ORDER BY revision DESC`, [period.id]);
  const lastConfirmed = previous.find((x) => x.status === 'confirmed');
  const liveCorrections = data.corrections.filter((x) => !x.voided_at);
  if (period.locked_at) {
    requirePerm(user, 'payroll.correct_locked');
    const done = new Set<number>(lastConfirmed?.summary?.correctionIds ?? []);
    const voidedSince = data.corrections.filter((x) => x.voided_at && done.has(x.id));
    if (!liveCorrections.some((x) => !done.has(x.id)) && !voidedSince.length) throw new HttpError(409, 'The period is locked and there are no new corrections, so there is nothing to revise.');
  }
  const problems = period.locked_at ? [] : readiness(period, data);
  const override = input.overrideReason?.trim() || null;
  if (problems.length) {
    if (!override) throw new HttpError(409, 'The export cannot be generated yet.', { problems });
    requirePerm(user, 'payroll.override');
  }
  const settings = data.settings;
  const cats = new Map((await q(c, `SELECT code, name, sage_reference FROM payroll_pay_category`)).map((x) => [x.code, x]));
  const empInfo = new Map(data.employees.map((e) => [e.id, e]));
  const homeName = new Map(data.homes.map((h) => [h.id, h.name]));

  // Only approved hours, plus authorised corrections after lock
  const rows = new Map<string, { employeeId: number; locationId: number | null; category: string; minutes: number }>();
  const report: unknown[][] = [['Type', 'Employee', 'Employee number', 'Home', 'Pay category', 'Hours', 'Detail']];
  const put = (employeeId: number, locationId: number, category: string, minutes: number) => {
    const lid = settings.payrollSplitByHome ? locationId : null;
    const k = `${employeeId}|${lid ?? ''}|${category}`;
    const r = rows.get(k) ?? { employeeId, locationId: lid, category, minutes: 0 };
    r.minutes += minutes;
    rows.set(k, r);
  };
  for (const h of data.homes) {
    if (!h.required && !h.lines.length) continue;
    if (h.state === 'not_approved') {
      if (h.lines.length) report.push(['Home not approved', '', '', h.name, '', hoursString(h.totalMinutes), 'Left out: only approved hours are exported']);
      continue;
    }
    for (const l of h.lines) put(l.employeeId, l.locationId, l.category, l.minutes);
    if (h.state === 'out_of_date') report.push(['Approval out of date', '', '', h.name, '', hoursString(h.totalMinutes), `Exported as approved. ${h.reasons.join(' ')}`]);
  }
  for (const x of liveCorrections) put(x.employee_id, x.location_id, x.category, x.minutes);

  const out: unknown[][] = [['Payroll reference', 'Employee number', 'Surname', 'First name', 'Home', 'Pay category', 'Sage pay element', 'Hours']];
  let total = 0;
  const included = new Set<number>();
  const byCategory: Record<string, number> = {};
  const byHome: Record<string, number> = {};
  const sorted = [...rows.values()].sort((a, b) => {
    const ea = empInfo.get(a.employeeId)!, eb = empInfo.get(b.employeeId)!;
    return (ea?.last_name ?? '').localeCompare(eb?.last_name ?? '') || a.employeeId - b.employeeId || (a.locationId ?? 0) - (b.locationId ?? 0) || a.category.localeCompare(b.category);
  });
  for (const r of sorted) {
    const e = empInfo.get(r.employeeId)!;
    const cat = cats.get(r.category)!;
    const home = r.locationId ? homeName.get(r.locationId)! : 'All homes';
    if (!r.minutes) continue;
    if (r.category === 'HOLIDAY' && !settings.payrollIncludeHoliday) { report.push(['Holiday not sent as hours', e.name, e.employee_no, home, cat.name, hoursString(r.minutes), 'Setting: holiday hours are left for payroll to handle in Sage']); continue; }
    if (!e.payroll_reference) { report.push(['No payroll reference', e.name, e.employee_no, home, cat.name, hoursString(r.minutes), 'Left out until a payroll reference is set']); continue; }
    if (r.minutes < 0) report.push(['Negative total', e.name, e.employee_no, home, cat.name, hoursString(r.minutes), 'Included as a negative figure: check in Sage']);
    out.push([e.payroll_reference, e.employee_no, e.last_name, e.first_name, home, cat.name, cat.sage_reference ?? 'NOT SET', hoursString(r.minutes)]);
    total += r.minutes; included.add(r.employeeId);
    byCategory[cat.name] = (byCategory[cat.name] ?? 0) + r.minutes;
    byHome[home] = (byHome[home] ?? 0) + r.minutes;
  }
  for (const h of data.homes) if (h.openExceptions && h.state !== 'not_approved') report.push(['Open exception', '', '', h.name, '', '', `${h.openExceptions} exception(s) raised since approval and not dealt with`]);
  if (override) report.push(['Override', '', '', '', '', '', `${user.displayName}: ${override}. Checks overridden: ${problems.map((p) => p.message).join(' ')}`]);

  const revision = (previous[0]?.revision ?? 0) + 1;
  // Changes compared with the last confirmed export, for a revised export
  let changes: { key: string; before: number; after: number }[] = [];
  if (lastConfirmed) {
    const before = new Map<string, number>(Object.entries(lastConfirmed.summary.lines ?? {}));
    const after = new Map<string, number>();
    for (const r of rows.values()) after.set(`${r.employeeId}|${r.locationId ?? ''}|${r.category}`, r.minutes);
    for (const k of new Set([...before.keys(), ...after.keys()])) if ((before.get(k) ?? 0) !== (after.get(k) ?? 0)) changes.push({ key: k, before: before.get(k) ?? 0, after: after.get(k) ?? 0 });
  }
  const unconfigured = [...cats.values()].filter((x) => !x.sage_reference).map((x) => x.name);
  const header = `Ashmere Workforce payroll hours, ${period.label} (${period.start_date} to ${period.cut_off}), revision ${revision}. PROVISIONAL LAYOUT: not a confirmed Sage 50 import file. Fictional test data.`;
  const content = csv([[header], ...out]);
  const reportCsv = csv([[`Exception report: ${period.label}, revision ${revision}`], ...report]);
  const fileName = `ashmere-payroll-${period.cut_off}-r${revision}-PROVISIONAL.csv`;
  const summary = { employees: included.size, totalMinutes: total, byCategory, byHome, splitByHome: settings.payrollSplitByHome, includeHoliday: settings.payrollIncludeHoliday,
    homes: data.homes.filter((h) => h.required || h.lines.length).map((h) => ({ id: h.id, name: h.name, state: h.state, approvedBy: h.approvedBy, approvedAt: h.approvedAt, rotaVersion: h.rotaVersion })),
    correctionIds: liveCorrections.map((x) => x.id), excluded: report.length - 1, unconfiguredSageElements: unconfigured, revisedFrom: lastConfirmed?.revision ?? null, changes,
    lines: Object.fromEntries([...rows.values()].map((r) => [`${r.employeeId}|${r.locationId ?? ''}|${r.category}`, r.minutes])) };
  await c.query(`UPDATE payroll_export SET status='superseded' WHERE period_id=$1 AND status='generated'`, [period.id]);
  const r = await one(c, `INSERT INTO payroll_export (period_id, revision, format, file_name, file_content, file_sha256, exception_report, employee_count, total_minutes, summary,
      override_reason, overridden_checks, generated_by, generated_by_name) VALUES ($1,$2,'provisional',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [period.id, revision, fileName, content, sha(content), reportCsv, included.size, total, JSON.stringify(summary), override, override ? JSON.stringify(problems) : null, user.id, user.displayName]);
  await audit(c, user, { action: override ? 'payroll.export_generated_override' : 'payroll.export_generated', entityType: 'payroll_export', entityId: r!.id,
    summary: `Payroll export generated for ${period.label}, revision ${revision}${lastConfirmed ? ` (revised from ${lastConfirmed.revision})` : ''}: ${included.size} people, ${hoursString(total)} hours, ${report.length - 1} item(s) in the exception report${override ? '. Checks overridden' : ''}`,
    after: { revision, fileName, sha256: sha(content), employees: included.size, totalMinutes: total }, reason: override });
  return { id: r!.id as number, revision, fileName, employees: included.size, totalMinutes: total, excluded: report.length - 1 };
}

export async function confirmExport(c: pg.PoolClient, user: CurrentUser, exportId: number, note: string) {
  requirePerm(user, 'payroll.export');
  const x = await one(c, `SELECT x.*, pp.label, pp.locked_at FROM payroll_export x JOIN payroll_period pp ON pp.id=x.period_id WHERE x.id=$1`, [exportId]);
  if (!x) throw new HttpError(404, 'Not found.');
  if (x.status !== 'generated') throw new HttpError(409, x.status === 'confirmed' ? 'Already confirmed.' : 'A newer export has replaced this one.');
  if (x.locked_at) requirePerm(user, 'payroll.correct_locked');
  await c.query(`UPDATE payroll_export SET status='confirmed', confirmed_by=$2, confirmed_at=now(), confirm_note=$3 WHERE id=$1`, [exportId, user.id, note.trim()]);
  if (!x.locked_at) await c.query(`UPDATE payroll_period SET locked_by=$2, locked_at=now() WHERE id=$1`, [x.period_id, user.id]);
  await audit(c, user, { action: 'payroll.export_confirmed', entityType: 'payroll_export', entityId: exportId,
    summary: `Payroll export for ${x.label}, revision ${x.revision}, confirmed as sent to payroll${x.locked_at ? '' : '. The period is now locked'}`, reason: note.trim() || null });
}

export async function addCorrection(c: pg.PoolClient, user: CurrentUser, cutOff: string, input: { locationId: number; employeeId: number; category: string; minutes: number; reason: string }) {
  requirePerm(user, 'payroll.correct_locked');
  const period = await ensurePeriod(c, cutOff);
  if (!period.locked_at) throw new HttpError(409, 'The period is not locked yet. Changes go through the home\'s review and approval.');
  const loc = await location(c, input.locationId);
  return insertAdjustment(c, user, period, loc, input, true);
}

export async function exportFile(db: Db, user: CurrentUser, exportId: number, kind: 'file' | 'report') {
  requirePerm(user, 'payroll.export');
  const x = await one(db, `SELECT * FROM payroll_export WHERE id=$1`, [exportId]);
  if (!x) throw new HttpError(404, 'Not found.');
  if (kind === 'file' && sha(x.file_content) !== x.file_sha256) throw new HttpError(500, 'The stored export does not match its fingerprint.');
  await audit(db, user, { action: 'payroll.export_downloaded', entityType: 'payroll_export', entityId: exportId, summary: `${kind === 'file' ? 'Payroll export' : 'Exception report'} revision ${x.revision} downloaded` });
  return kind === 'file' ? { name: x.file_name, content: x.file_content } : { name: x.file_name.replace('.csv', '-exceptions.csv'), content: x.exception_report };
}

/** Fictional payroll references for fictional employees that have none, so the export can be tested. */
export async function assignFictionalPayrollReferences(db: Db) {
  await db.query(`UPDATE employee SET payroll_reference = 'TEST-' || regexp_replace(employee_no, '[^0-9]', '', 'g')
      WHERE payroll_reference IS NULL AND is_fictional AND start_date <= $1`, [londonDate(now())]);
}
