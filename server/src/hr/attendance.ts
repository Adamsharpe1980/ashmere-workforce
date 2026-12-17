/**
 * Attendance: clock-in and clock-out from the Staff App, compared with the published rota.
 * Planned rota hours stay on the shift; attendance is a separate record and never changes the rota.
 * Exceptions (late, early departure, missing clock-out, no shift, extra time) are flagged for a manager to review.
 * No pay rules are applied: the manager approves the attendance and decides whether extra time is accepted,
 * labelled additional hours or overtime against the example weekly threshold.
 */
import type pg from 'pg';
import type { Db } from '../db/pool.ts';
import { one, q } from '../db/pool.ts';
import { HttpError, requirePerm, scopeFor, type CurrentUser } from '../auth/permissions.ts';
import { audit } from '../lib/audit.ts';
import { now } from '../lib/clock.ts';
import { loadSettings, type Settings } from '../lib/settings.ts';
import { addDays, londonDate, londonTime, weekStart } from '../lib/time.ts';
import { notifyEmployee, notifyPermissionHolders } from '../lib/notify.ts';
import { loadEmployeeRef } from '../people/access.ts';
import { assertPeriodOpen } from '../payroll/service.ts';

const MIN = 60000;
const mins = (a: Date | string, b: Date | string) => Math.round((new Date(b).getTime() - new Date(a).getTime()) / MIN);
/** Records with no planned shift are alerted this long after clock-in (prototype assumption). */
export const NO_SHIFT_ALERT_HOURS = 12;

export const EXCEPTION_LABEL: Record<string, string> = {
  late: 'Late arrival', early_leave: 'Early departure', missing_clock_out: 'Missing clock-out', no_shift: 'No published shift', extra_time: 'Extra time',
};

/** Work out exceptions and minutes for a record from its times and plan. Pure, so it can be unit tested. */
export function evaluateAttendance(r: { clockInAt: Date; clockOutAt: Date | null; plannedStartAt: Date | null; plannedEndAt: Date | null; plannedPaidMinutes: number | null; unpaidBreakMinutes: number; hasShift: boolean },
  s: Pick<Settings, 'lateAfterMinutes' | 'earlyLeaveAfterMinutes' | 'extraTimeAfterMinutes'>) {
  const exceptions: string[] = [];
  let minutesLate = 0, minutesEarly = 0, worked: number | null = null, extra = 0;
  if (!r.hasShift) exceptions.push('no_shift');
  if (r.plannedStartAt) {
    minutesLate = Math.max(0, mins(r.plannedStartAt, r.clockInAt));
    if (minutesLate > s.lateAfterMinutes) exceptions.push('late');
  }
  if (r.clockOutAt) {
    worked = Math.max(0, mins(r.clockInAt, r.clockOutAt) - r.unpaidBreakMinutes);
    if (r.plannedEndAt) {
      minutesEarly = Math.max(0, mins(r.clockOutAt, r.plannedEndAt));
      if (minutesEarly > s.earlyLeaveAfterMinutes) exceptions.push('early_leave');
    }
    if (r.plannedPaidMinutes != null) {
      const over = worked - r.plannedPaidMinutes;
      if (over > s.extraTimeAfterMinutes) { extra = over; exceptions.push('extra_time'); }
    } else {
      extra = worked;
    }
  }
  return { exceptions, minutesLate, minutesEarly, worked, extra };
}

export async function recomputeAttendance(c: pg.PoolClient, id: number) {
  const r = (await one(c, `SELECT * FROM attendance_record WHERE id=$1`, [id]))!;
  const settings = await loadSettings(c);
  const ev = evaluateAttendance({ clockInAt: r.clock_in_at, clockOutAt: r.clock_out_at, plannedStartAt: r.planned_start_at, plannedEndAt: r.planned_end_at,
    plannedPaidMinutes: r.planned_paid_minutes, unpaidBreakMinutes: r.unpaid_break_minutes, hasShift: r.shift_id != null }, settings);
  const keepMissing = r.exceptions.includes('missing_clock_out') ? ['missing_clock_out'] : [];
  const exceptions = [...new Set([...ev.exceptions, ...keepMissing])];
  let label: string | null = null;
  if (ev.extra > 0) {
    // Example label only: planned paid hours that week plus the extra time, against the example overtime threshold
    const mon = weekStart(r.work_date);
    const wk = await one(c, `SELECT COALESCE(sum((EXTRACT(EPOCH FROM (end_at - start_at))/60)::int - unpaid_break_minutes),0)::int AS m FROM shift
        WHERE employee_id=$1 AND deleted_at IS NULL AND status='published' AND shift_date BETWEEN $2 AND $3`, [r.employee_id, mon, addDays(mon, 6)]);
    label = wk!.m + ev.extra > settings.overtimeThresholdHours * 60 ? 'overtime' : 'additional';
  }
  const status = r.status === 'approved' || r.status === 'queried' ? r.status : !r.clock_out_at ? (r.left_open_at ? 'needs_review' : 'open') : exceptions.length ? 'needs_review' : 'complete';
  await c.query(`UPDATE attendance_record SET exceptions=$2, minutes_late=$3, minutes_early_leave=$4, worked_minutes=$5, extra_minutes=$6, extra_label=$7, status=$8 WHERE id=$1`,
    [id, exceptions, ev.minutesLate, ev.minutesEarly, ev.worked, ev.extra, label, status]);
  return { ...ev, exceptions, label, status };
}

/** The published shift the person can clock in for now, if any. */
async function clockableShift(db: Db, employeeId: number, settings: Settings) {
  const t = now();
  return one(db, `SELECT s.id, s.location_id, s.shift_date, s.start_at, s.end_at, s.unpaid_break_minutes, s.start_time, s.end_time, l.name AS location_name,
        (EXTRACT(EPOCH FROM (s.end_at - s.start_at))/60)::int - s.unpaid_break_minutes AS paid
      FROM shift s JOIN location l ON l.id=s.location_id
      WHERE s.employee_id=$1 AND s.deleted_at IS NULL AND s.status='published' AND s.start_at - make_interval(mins => $3) <= $2 AND s.end_at > $2
        AND NOT EXISTS (SELECT 1 FROM attendance_record a WHERE a.shift_id=s.id)
      ORDER BY s.start_at LIMIT 1`, [employeeId, t, settings.clockInWindowMinutes]);
}

export async function myAttendance(db: Db, employeeId: number) {
  const settings = await loadSettings(db);
  const open = await one(db, `SELECT a.*, l.name AS location_name FROM attendance_record a JOIN location l ON l.id=a.location_id WHERE a.employee_id=$1 AND a.clock_out_at IS NULL AND a.left_open_at IS NULL`, [employeeId]);
  const next = open ? null : await clockableShift(db, employeeId, settings);
  const upcoming = open || next ? null : await one(db, `SELECT s.id, s.shift_date, s.start_time, s.end_time, s.start_at, l.name AS location_name FROM shift s JOIN location l ON l.id=s.location_id
      WHERE s.employee_id=$1 AND s.deleted_at IS NULL AND s.status='published' AND s.start_at > $2 ORDER BY s.start_at LIMIT 1`, [employeeId, now()]);
  const recent = await q(db, `SELECT a.id, a.work_date, a.clock_in_at, a.clock_out_at, a.exceptions, a.status, a.worked_minutes, a.planned_paid_minutes, a.extra_minutes, a.extra_label, a.extra_decision,
        a.review_note, s.start_time, s.end_time, l.name AS location_name
      FROM attendance_record a JOIN location l ON l.id=a.location_id LEFT JOIN shift s ON s.id=a.shift_id
      WHERE a.employee_id=$1 AND a.work_date >= $2 ORDER BY a.clock_in_at DESC`, [employeeId, addDays(londonDate(now()), -28)]);
  const corrections = await q(db, `SELECT id, attendance_id, shift_id, requested_in_at, requested_out_at, reason, status, requested_at, decision_note FROM attendance_correction
      WHERE employee_id=$1 AND requested_at > now() - interval '60 days' ORDER BY requested_at DESC`, [employeeId]);
  // Past published shifts with no attendance: the person can ask for a correction
  const missed = await q(db, `SELECT s.id, s.shift_date, s.start_time, s.end_time, l.name AS location_name FROM shift s JOIN location l ON l.id=s.location_id
      WHERE s.employee_id=$1 AND s.deleted_at IS NULL AND s.status='published' AND s.end_at < $2 AND s.shift_date >= $3
        AND NOT EXISTS (SELECT 1 FROM attendance_record a WHERE a.shift_id=s.id)
        AND NOT EXISTS (SELECT 1 FROM attendance_correction x WHERE x.shift_id=s.id AND x.status='requested') ORDER BY s.start_at DESC`, [employeeId, now(), addDays(londonDate(now()), -14)]);
  return { open, next, upcoming, recent, corrections, missed, windowMinutes: settings.clockInWindowMinutes };
}

export async function clockIn(c: pg.PoolClient, u: CurrentUser & { employeeId: number }, input: { note?: string }) {
  const ref = await loadEmployeeRef(c, u.employeeId);
  if (ref.status !== 'active') throw new HttpError(409, 'Your record is not active, so you cannot clock in.');
  const settings = await loadSettings(c);
  const stillOpen = await one(c, `SELECT id, work_date, planned_end_at, clock_in_at FROM attendance_record WHERE employee_id=$1 AND clock_out_at IS NULL AND left_open_at IS NULL FOR UPDATE`, [u.employeeId]);
  let setAside: { id: number; workDate: string } | null = null;
  if (stillOpen) {
    // A forgotten clock-out from an earlier shift is set aside (still flagged for review); a current one blocks a second clock-in
    const staleAfter = stillOpen.planned_end_at ? new Date(stillOpen.planned_end_at).getTime() + settings.missingClockOutAfterMinutes * 60000
      : new Date(stillOpen.clock_in_at).getTime() + NO_SHIFT_ALERT_HOURS * 3600000;
    if (now().getTime() < staleAfter) throw new HttpError(409, 'You are already clocked in.');
    await c.query(`UPDATE attendance_record SET left_open_at=now(), exceptions=array(SELECT DISTINCT unnest(exceptions || '{missing_clock_out}'::text[])), status='needs_review' WHERE id=$1`, [stillOpen.id]);
    setAside = { id: stillOpen.id, workDate: stillOpen.work_date };
  }
  const s = await clockableShift(c, u.employeeId, settings);
  const t = now();
  if (!s && !input.note?.trim()) throw new HttpError(400, `You have no published shift starting in the next ${settings.clockInWindowMinutes} minutes. To clock in anyway, say why (your manager will review it).`);
  const r = await one(c, `INSERT INTO attendance_record (employee_id, shift_id, location_id, work_date, clock_in_at, clock_in_by, source, planned_start_at, planned_end_at, planned_paid_minutes, unpaid_break_minutes, note)
      VALUES ($1,$2,$3,$4,$5,$6,'staff_app',$7,$8,$9,$10,$11) RETURNING id`,
    [u.employeeId, s?.id ?? null, s?.location_id ?? ref.baseLocationId, s?.shift_date ?? londonDate(t), t, u.id, s?.start_at ?? null, s?.end_at ?? null, s?.paid ?? null, s?.unpaid_break_minutes ?? 0, input.note?.trim() ?? '']);
  const ev = await recomputeAttendance(c, r!.id);
  await audit(c, u, { action: 'attendance.clock_in', entityType: 'attendance', entityId: r!.id, locationId: s?.location_id ?? ref.baseLocationId,
    summary: `${ref.name} clocked in at ${londonTime(t)}${s ? ` for ${s.start_time}–${s.end_time} at ${s.location_name}` : ' with no published shift'}${ev.minutesLate > settings.lateAfterMinutes ? ` (${ev.minutesLate} minutes late)` : ''}` });
  if (!s || ev.exceptions.includes('late')) {
    await notifyPermissionHolders(c, 'attendance.review', s?.location_id ?? ref.baseLocationId, 'attendance.exception', `${ref.name} clocked in${s ? ` ${ev.minutesLate} minutes late` : ' with no shift'}`,
      s ? `Shift ${s.start_time}–${s.end_time} at ${s.location_name}.` : `Reason given: ${input.note?.trim()}`, { attendanceId: r!.id }, { homeScopedOnly: true });
  }
  return { id: r!.id as number, missingClockOut: setAside, shift: s ? { id: s.id, start: s.start_time, end: s.end_time, location: s.location_name } : null, exceptions: ev.exceptions, minutesLate: ev.minutesLate };
}

export async function clockOut(c: pg.PoolClient, u: CurrentUser & { employeeId: number }, input: { note?: string }) {
  const r = await one(c, `SELECT * FROM attendance_record WHERE employee_id=$1 AND clock_out_at IS NULL AND left_open_at IS NULL FOR UPDATE`, [u.employeeId]);
  if (!r) throw new HttpError(409, 'You are not clocked in.');
  const t = now();
  if (t.getTime() <= new Date(r.clock_in_at).getTime()) throw new HttpError(409, 'Clock-out must be after clock-in.');
  await c.query(`UPDATE attendance_record SET clock_out_at=$2, clock_out_by=$3, note=CASE WHEN $4 = '' THEN note ELSE trim(note || ' ' || $4) END WHERE id=$1`, [r.id, t, u.id, input.note?.trim() ?? '']);
  const ev = await recomputeAttendance(c, r.id);
  const ref = await loadEmployeeRef(c, u.employeeId);
  await audit(c, u, { action: 'attendance.clock_out', entityType: 'attendance', entityId: r.id, locationId: r.location_id,
    summary: `${ref.name} clocked out at ${londonTime(t)}; worked ${ev.worked} minutes${r.planned_paid_minutes != null ? ` (planned ${r.planned_paid_minutes})` : ''}${ev.exceptions.length ? `; flagged: ${ev.exceptions.map((x) => EXCEPTION_LABEL[x]).join(', ')}` : ''}` });
  return { worked: ev.worked, planned: r.planned_paid_minutes, exceptions: ev.exceptions, extra: ev.extra, extraLabel: ev.label, status: ev.status };
}

/** Background check: alert anyone still clocked in well after their shift ended, and their managers. Runs every minute. */
export async function alertMissingClockOuts(db: Db) {
  const settings = await loadSettings(db);
  const rows = await q(db, `SELECT a.id, a.employee_id, a.location_id, a.exceptions, e.first_name || ' ' || e.last_name AS name, a.planned_end_at
      FROM attendance_record a JOIN employee e ON e.id=a.employee_id
      WHERE a.clock_out_at IS NULL AND a.missing_alert_sent_at IS NULL AND (
        (a.planned_end_at IS NOT NULL AND a.planned_end_at + make_interval(mins => $2) < $1) OR
        (a.planned_end_at IS NULL AND a.clock_in_at + make_interval(hours => $3) < $1))`, [now(), settings.missingClockOutAfterMinutes, NO_SHIFT_ALERT_HOURS]);
  for (const r of rows) {
    await db.query(`UPDATE attendance_record SET missing_alert_sent_at=now(), exceptions=array(SELECT DISTINCT unnest(exceptions || '{missing_clock_out}'::text[])), status='needs_review' WHERE id=$1`, [r.id]);
    await notifyEmployee(db, r.employee_id, 'attendance.missing_clock_out', 'You are still clocked in', 'Please clock out now, or ask for a correction in Clock in & out if you forgot.', { attendanceId: r.id });
    await notifyPermissionHolders(db, 'attendance.review', r.location_id, 'attendance.missing_clock_out', `${r.name} has not clocked out`,
      `Still clocked in ${settings.missingClockOutAfterMinutes}+ minutes after their shift ended. Check and record the finish time if needed.`, { attendanceId: r.id }, { homeScopedOnly: true });
    await audit(db, { id: null, displayName: 'System' }, { action: 'attendance.missing_clock_out', entityType: 'attendance', entityId: r.id, locationId: r.location_id, summary: `Missing clock-out alert for ${r.name}` });
  }
  return rows.length;
}

// ---------------------------------------------------------------------------------------------- corrections

export async function requestCorrection(c: pg.PoolClient, u: CurrentUser & { employeeId: number }, input: { attendanceId?: number | null; shiftId?: number | null; clockIn?: string | null; clockOut?: string | null; reason: string }) {
  if (!input.attendanceId && !input.shiftId) throw new HttpError(400, 'Choose the shift or attendance record to correct.');
  if (!input.reason.trim()) throw new HttpError(400, 'Please say what happened.');
  let locationId: number;
  if (input.attendanceId) {
    const a = await one(c, `SELECT * FROM attendance_record WHERE id=$1`, [input.attendanceId]);
    if (!a || a.employee_id !== u.employeeId) throw new HttpError(404, 'Record not found.');
    if (a.status === 'approved') throw new HttpError(409, 'This attendance has been approved. Please speak to your manager.');
    locationId = a.location_id;
  } else {
    const s = await one(c, `SELECT * FROM shift WHERE id=$1 AND deleted_at IS NULL`, [input.shiftId]);
    if (!s || s.employee_id !== u.employeeId) throw new HttpError(404, 'Shift not found.');
    if (await one(c, `SELECT 1 FROM attendance_record WHERE shift_id=$1`, [s.id])) throw new HttpError(409, 'That shift already has an attendance record: ask to correct the record instead.');
    if (!input.clockIn || !input.clockOut) throw new HttpError(400, 'Give the times you started and finished.');
    locationId = s.location_id;
  }
  if (input.clockIn && input.clockOut && new Date(input.clockOut) <= new Date(input.clockIn)) throw new HttpError(400, 'The finish must be after the start.');
  if (input.clockOut && new Date(input.clockOut) > now()) throw new HttpError(400, 'The finish time cannot be in the future.');
  if (await one(c, `SELECT 1 FROM attendance_correction WHERE employee_id=$1 AND status='requested' AND (attendance_id=$2 OR shift_id=$3)`, [u.employeeId, input.attendanceId ?? null, input.shiftId ?? null])) {
    throw new HttpError(409, 'You already have a correction waiting for this.');
  }
  const r = await one(c, `INSERT INTO attendance_correction (employee_id, attendance_id, shift_id, requested_in_at, requested_out_at, reason, requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [u.employeeId, input.attendanceId ?? null, input.shiftId ?? null, input.clockIn ?? null, input.clockOut ?? null, input.reason.trim(), u.id]);
  const ref = await loadEmployeeRef(c, u.employeeId);
  await audit(c, u, { action: 'attendance.correction_requested', entityType: 'attendance', entityId: input.attendanceId ?? undefined, locationId, summary: `${ref.name} asked for an attendance correction`, reason: input.reason.trim() });
  await notifyPermissionHolders(c, 'attendance.review', locationId, 'attendance.correction', `${ref.name} asked for an attendance correction`, input.reason.trim(), { correctionId: r!.id }, { homeScopedOnly: true });
  return { id: r!.id as number };
}

export async function decideCorrection(c: pg.PoolClient, u: CurrentUser, id: number, input: { approve: boolean; note?: string }) {
  const x = await one(c, `SELECT x.*, COALESCE(a.location_id, s.location_id) AS location_id FROM attendance_correction x LEFT JOIN attendance_record a ON a.id=x.attendance_id LEFT JOIN shift s ON s.id=x.shift_id WHERE x.id=$1 FOR UPDATE OF x`, [id]);
  if (!x) throw new HttpError(404, 'Correction not found.');
  requirePerm(u, 'attendance.review', x.location_id);
  if (x.status !== 'requested') throw new HttpError(409, 'This correction has already been decided.');
  if (!input.approve && !input.note?.trim()) throw new HttpError(400, 'Please give a reason for declining.');
  if (input.approve) {
    const d = await one(c, `SELECT COALESCE(a.work_date, s.shift_date) AS d FROM attendance_correction x LEFT JOIN attendance_record a ON a.id=x.attendance_id LEFT JOIN shift s ON s.id=x.shift_id WHERE x.id=$1`, [id]);
    if (d?.d) await assertPeriodOpen(c, d.d, 'This attendance record');
  }
  let attendanceId = x.attendance_id as number | null;
  if (input.approve) {
    if (attendanceId) {
      await c.query(`UPDATE attendance_record SET clock_in_at=COALESCE($2, clock_in_at), clock_out_at=COALESCE($3, clock_out_at), clock_out_by=CASE WHEN $3::timestamptz IS NULL THEN clock_out_by ELSE $4 END,
          source='correction', exceptions=array_remove(exceptions, 'missing_clock_out'), status=CASE WHEN status IN ('approved','queried') THEN 'needs_review' ELSE status END WHERE id=$1`,
        [attendanceId, x.requested_in_at, x.requested_out_at, u.id]);
    } else {
      const s = (await one(c, `SELECT *, (EXTRACT(EPOCH FROM (end_at - start_at))/60)::int - unpaid_break_minutes AS paid FROM shift WHERE id=$1`, [x.shift_id]))!;
      const r = await one(c, `INSERT INTO attendance_record (employee_id, shift_id, location_id, work_date, clock_in_at, clock_out_at, clock_in_by, clock_out_by, source, planned_start_at, planned_end_at, planned_paid_minutes, unpaid_break_minutes, note)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$7,'correction',$8,$9,$10,$11,$12) RETURNING id`,
        [x.employee_id, s.id, s.location_id, s.shift_date, x.requested_in_at, x.requested_out_at, u.id, s.start_at, s.end_at, s.paid, s.unpaid_break_minutes, `Correction: ${x.reason}`]);
      attendanceId = r!.id;
    }
    await recomputeAttendance(c, attendanceId!);
  }
  await c.query(`UPDATE attendance_correction SET status=$2, decided_by=$3, decided_at=now(), decision_note=$4, attendance_id=COALESCE(attendance_id, $5) WHERE id=$1`,
    [id, input.approve ? 'approved' : 'declined', u.id, input.note?.trim() || null, attendanceId]);
  const ref = await loadEmployeeRef(c, x.employee_id);
  await audit(c, u, { action: input.approve ? 'attendance.correction_approved' : 'attendance.correction_declined', entityType: 'attendance', entityId: attendanceId ?? undefined, locationId: x.location_id,
    summary: `Attendance correction for ${ref.name} ${input.approve ? 'approved' : 'declined'}`, reason: input.note?.trim() || null });
  await notifyEmployee(c, x.employee_id, 'attendance.correction_decided', input.approve ? 'Attendance correction approved' : 'Attendance correction declined', input.note?.trim() || (input.approve ? 'Your times have been updated.' : ''), { correctionId: id });
  return { attendanceId };
}

export async function withdrawCorrection(c: pg.PoolClient, u: CurrentUser & { employeeId: number }, id: number) {
  const x = await one(c, `SELECT * FROM attendance_correction WHERE id=$1 FOR UPDATE`, [id]);
  if (!x || x.employee_id !== u.employeeId) throw new HttpError(404, 'Correction not found.');
  if (x.status !== 'requested') throw new HttpError(409, 'This correction has already been decided.');
  await c.query(`UPDATE attendance_correction SET status='withdrawn', decided_at=now() WHERE id=$1`, [id]);
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------- manager review

/** A manager records or changes clock times (for example a forgotten clock-out). Always needs a reason. */
export async function setTimes(c: pg.PoolClient, u: CurrentUser, input: { attendanceId?: number | null; shiftId?: number | null; clockIn: string; clockOut?: string | null; reason: string }) {
  if (!input.reason.trim()) throw new HttpError(400, 'Please give a reason.');
  if (input.clockOut && new Date(input.clockOut) <= new Date(input.clockIn)) throw new HttpError(400, 'The finish must be after the start.');
  if (input.clockOut && new Date(input.clockOut) > now()) throw new HttpError(400, 'The finish time cannot be in the future.');
  let id: number;
  let before: unknown = null;
  if (input.attendanceId) {
    const a = await one(c, `SELECT * FROM attendance_record WHERE id=$1 FOR UPDATE`, [input.attendanceId]);
    if (!a) throw new HttpError(404, 'Record not found.');
    requirePerm(u, 'attendance.review', a.location_id);
    await assertPeriodOpen(c, a.work_date, 'This attendance record');
    before = { clockIn: a.clock_in_at, clockOut: a.clock_out_at };
    await c.query(`UPDATE attendance_record SET clock_in_at=$2, clock_out_at=$3, clock_out_by=CASE WHEN $3::timestamptz IS NULL THEN NULL ELSE $4 END, source='manager',
        exceptions=CASE WHEN $3::timestamptz IS NULL THEN exceptions ELSE array_remove(exceptions, 'missing_clock_out') END, status=CASE WHEN status IN ('approved','queried') THEN 'needs_review' ELSE status END WHERE id=$1`,
      [a.id, input.clockIn, input.clockOut ?? null, u.id]);
    id = a.id;
  } else {
    const s = await one(c, `SELECT *, (EXTRACT(EPOCH FROM (end_at - start_at))/60)::int - unpaid_break_minutes AS paid FROM shift WHERE id=$1 AND deleted_at IS NULL`, [input.shiftId]);
    if (!s || !s.employee_id) throw new HttpError(404, 'Shift not found or nobody is on it.');
    requirePerm(u, 'attendance.review', s.location_id);
    await assertPeriodOpen(c, s.shift_date, 'This attendance record');
    if (await one(c, `SELECT 1 FROM attendance_record WHERE shift_id=$1`, [s.id])) throw new HttpError(409, 'This shift already has an attendance record.');
    if (!input.clockOut && await one(c, `SELECT 1 FROM attendance_record WHERE employee_id=$1 AND clock_out_at IS NULL AND left_open_at IS NULL`, [s.employee_id])) throw new HttpError(409, 'This person is already clocked in elsewhere.');
    const r = await one(c, `INSERT INTO attendance_record (employee_id, shift_id, location_id, work_date, clock_in_at, clock_out_at, clock_in_by, clock_out_by, source, planned_start_at, planned_end_at, planned_paid_minutes, unpaid_break_minutes)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'manager',$9,$10,$11,$12) RETURNING id`,
      [s.employee_id, s.id, s.location_id, s.shift_date, input.clockIn, input.clockOut ?? null, u.id, input.clockOut ? u.id : null, s.start_at, s.end_at, s.paid, s.unpaid_break_minutes]);
    id = r!.id;
  }
  const ev = await recomputeAttendance(c, id);
  const a = (await one(c, `SELECT a.location_id, a.employee_id FROM attendance_record a WHERE a.id=$1`, [id]))!;
  const ref = await loadEmployeeRef(c, a.employee_id);
  await audit(c, u, { action: 'attendance.times_set', entityType: 'attendance', entityId: id, locationId: a.location_id, summary: `Clock times recorded by a manager for ${ref.name}`,
    before, after: { clockIn: input.clockIn, clockOut: input.clockOut ?? null }, reason: input.reason.trim() });
  return { id, ...ev };
}

export async function reviewAttendance(c: pg.PoolClient, u: CurrentUser, id: number, input: { decision: 'approved' | 'queried'; extraDecision?: 'accepted' | 'not_accepted' | null; note?: string }) {
  const a = await one(c, `SELECT * FROM attendance_record WHERE id=$1 FOR UPDATE`, [id]);
  if (!a) throw new HttpError(404, 'Record not found.');
  requirePerm(u, 'attendance.review', a.location_id);
  await assertPeriodOpen(c, a.work_date, 'This attendance record');
  if (!a.clock_out_at) throw new HttpError(409, 'Record the clock-out time before reviewing.');
  if (a.employee_id === u.employeeId) throw new HttpError(403, 'You cannot review your own attendance.');
  const note = input.note?.trim() ?? '';
  if (input.decision === 'queried' && !note) throw new HttpError(400, 'Please say what needs checking.');
  if (a.extra_minutes > 0 && a.exceptions.includes('extra_time') && input.decision === 'approved' && !input.extraDecision) throw new HttpError(400, 'Say whether the extra time is accepted.');
  if (input.extraDecision === 'not_accepted' && !note) throw new HttpError(400, 'Please give a reason for not accepting the extra time.');
  if (a.exceptions.length && input.decision === 'approved' && !note) throw new HttpError(400, 'This record has exceptions: add a short note.');
  const approved = input.decision !== 'approved' ? null
    : input.extraDecision === 'not_accepted' && a.planned_paid_minutes != null ? Math.min(a.worked_minutes, a.planned_paid_minutes) : a.worked_minutes;
  await c.query(`UPDATE attendance_record SET status=$2, extra_decision=$3, approved_paid_minutes=$4, reviewed_by=$5, reviewed_at=now(), review_note=$6 WHERE id=$1`,
    [id, input.decision, input.extraDecision ?? null, approved, u.id, note || null]);
  const ref = await loadEmployeeRef(c, a.employee_id);
  await audit(c, u, { action: `attendance.${input.decision}`, entityType: 'attendance', entityId: id, locationId: a.location_id,
    summary: `Attendance ${input.decision} for ${ref.name}, ${a.work_date}${approved != null ? `: ${approved} minutes approved` : ''}${input.extraDecision ? `; extra time ${input.extraDecision === 'accepted' ? `accepted as ${a.extra_label === 'overtime' ? 'overtime' : 'additional hours'}` : 'not accepted'}` : ''}`,
    reason: note || null });
  if (input.decision === 'queried' || input.extraDecision === 'not_accepted') {
    await notifyEmployee(c, a.employee_id, 'attendance.reviewed', input.decision === 'queried' ? 'Your manager queried your attendance' : 'Extra time not accepted', `${a.work_date}: ${note}`, { attendanceId: id });
  }
  return { approvedMinutes: approved };
}

/** Attendance for managers: records with exceptions first, plus published shifts that have started with nobody clocked in. */
export async function listAttendance(db: Db, u: CurrentUser, input: { locationId: number; from: string; to: string }) {
  requirePerm(u, 'attendance.view', input.locationId);
  const settings = await loadSettings(db);
  const records = await q(db, `SELECT a.*, e.first_name || ' ' || e.last_name AS employee, jr.name AS job_title, s.start_time, s.end_time, s.role_group, rv.display_name AS reviewed_by_name
      FROM attendance_record a JOIN employee e ON e.id=a.employee_id JOIN job_role jr ON jr.id=e.job_role_id LEFT JOIN shift s ON s.id=a.shift_id LEFT JOIN user_account rv ON rv.id=a.reviewed_by
      WHERE a.location_id=$1 AND a.work_date BETWEEN $2 AND $3
      ORDER BY CASE a.status WHEN 'needs_review' THEN 0 WHEN 'open' THEN 1 WHEN 'queried' THEN 2 WHEN 'complete' THEN 3 ELSE 4 END, a.clock_in_at DESC`, [input.locationId, input.from, input.to]);
  const notClockedIn = await q(db, `SELECT s.id AS shift_id, s.shift_date, s.start_time, s.end_time, s.start_at, s.end_at, e.id AS employee_id, e.first_name || ' ' || e.last_name AS employee, jr.name AS job_title
      FROM shift s JOIN employee e ON e.id=s.employee_id JOIN job_role jr ON jr.id=e.job_role_id
      WHERE s.location_id=$1 AND s.deleted_at IS NULL AND s.status='published' AND s.shift_date BETWEEN $2 AND $3 AND s.start_at + make_interval(mins => $5) < $4
        AND NOT EXISTS (SELECT 1 FROM attendance_record a WHERE a.shift_id=s.id)
      ORDER BY s.start_at DESC LIMIT 200`, [input.locationId, input.from, input.to, now(), settings.lateAfterMinutes]);
  const corrections = await q(db, `SELECT x.*, e.first_name || ' ' || e.last_name AS employee, a.clock_in_at, a.clock_out_at, COALESCE(s.shift_date, a.work_date) AS work_date, COALESCE(s.start_time, s2.start_time) AS start_time, COALESCE(s.end_time, s2.end_time) AS end_time
      FROM attendance_correction x JOIN employee e ON e.id=x.employee_id LEFT JOIN attendance_record a ON a.id=x.attendance_id LEFT JOIN shift s ON s.id=x.shift_id LEFT JOIN shift s2 ON s2.id=a.shift_id
      WHERE COALESCE(a.location_id, s.location_id)=$1 AND (x.status='requested' OR x.decided_at > now() - interval '14 days') ORDER BY (x.status='requested') DESC, x.requested_at DESC`, [input.locationId]);
  const totals = {
    planned: records.reduce((t, r) => t + (r.planned_paid_minutes ?? 0), 0),
    worked: records.reduce((t, r) => t + (r.worked_minutes ?? 0), 0),
    approved: records.reduce((t, r) => t + (r.approved_paid_minutes ?? 0), 0),
    extraAccepted: records.filter((r) => r.extra_decision === 'accepted').reduce((t, r) => t + r.extra_minutes, 0),
    needsReview: records.filter((r) => r.status === 'needs_review').length,
    open: records.filter((r) => r.status === 'open').length,
  };
  return { records, notClockedIn, corrections, totals, canReview: scopeFor(u, 'attendance.review') === 'all' || (scopeFor(u, 'attendance.review') as number[]).includes(input.locationId) };
}
