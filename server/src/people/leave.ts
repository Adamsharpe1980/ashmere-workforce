/**
 * Holiday: structure for requests, approval and balances. No entitlement is assumed: HR enters each person's
 * entitlement for a leave year, and until then the balance shows "not set".
 */
import type pg from 'pg';
import type { Db } from '../db/pool.ts';
import { one, q } from '../db/pool.ts';
import { HttpError, type CurrentUser } from '../auth/permissions.ts';
import { audit } from '../lib/audit.ts';
import { now } from '../lib/clock.ts';
import { londonDate } from '../lib/time.ts';
import { loadSettings } from '../lib/settings.ts';
import { notifyEmployee, notifyPermissionHolders } from '../lib/notify.ts';
import { unassign } from '../rota/service.ts';
import { loadEmployeeRef, requireOnEmployee } from './access.ts';

const h = (m: number) => `${Number((m / 60).toFixed(2))} hours`;

/** The leave year containing a date, from the "Leave year starts" setting (MM-DD). */
export function leaveYear(date: string, yearStart: string) {
  const y = Number(date.slice(0, 4));
  let start = `${y}-${yearStart}`;
  if (start > date) start = `${y - 1}-${yearStart}`;
  const next = `${Number(start.slice(0, 4)) + 1}-${yearStart}`;
  const end = new Date(Date.parse(next + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10);
  return { start, end };
}

export async function leaveSummary(db: Db, employeeId: number, at?: string) {
  const settings = await loadSettings(db);
  const today = at ?? londonDate(now());
  const year = leaveYear(today, settings.leaveYearStart);
  const ent = await one(db, `SELECT entitlement_minutes, note, set_at FROM leave_entitlement WHERE employee_id=$1 AND year_start=$2`, [employeeId, year.start]);
  const carry = await one(db, `SELECT minutes, note FROM leave_carry_over WHERE employee_id=$1 AND year_start=$2`, [employeeId, year.start]);
  const sums = await one(db, `SELECT COALESCE(sum(minutes) FILTER (WHERE status IN ('approved','cancellation_requested')),0)::int AS approved,
        COALESCE(sum(minutes) FILTER (WHERE status='requested'),0)::int AS requested,
        COALESCE(sum(minutes) FILTER (WHERE status IN ('approved','cancellation_requested') AND end_date < $4),0)::int AS taken
      FROM leave_request WHERE employee_id=$1 AND start_date BETWEEN $2 AND $3`, [employeeId, year.start, year.end, londonDate(now())]);
  const requests = await q(db, `SELECT lr.id, lr.start_date, lr.end_date, lr.minutes, lr.note, lr.status, lr.requested_at, lr.decided_at, lr.decision_note, ua.display_name AS decided_by,
        lr.cancel_reason, lr.cancel_requested_at, lr.cancel_decided_at, lr.cancel_decision_note
      FROM leave_request lr LEFT JOIN user_account ua ON ua.id=lr.decided_by WHERE lr.employee_id=$1 ORDER BY lr.start_date DESC LIMIT 100`, [employeeId]);
  const entitlement = ent?.entitlement_minutes ?? null;
  const carried = carry?.minutes ?? 0;
  return {
    year, yearStartIsExample: true,
    entitlementMinutes: entitlement, entitlementNote: ent?.note ?? '',
    carryOverMinutes: carry ? carried : null, carryOverNote: carry?.note ?? '',
    approvedMinutes: sums!.approved, requestedMinutes: sums!.requested, takenMinutes: sums!.taken,
    remainingMinutes: entitlement == null ? null : entitlement + carried - sums!.approved,
    requests,
  };
}

export async function requestLeave(c: pg.PoolClient, u: CurrentUser, employeeId: number, input: { startDate: string; endDate: string; minutes: number; note?: string }, self: boolean) {
  const ref = self ? await loadEmployeeRef(c, employeeId) : await requireOnEmployee(c, u, 'leave.approve', employeeId, 'base');
  if (input.endDate < input.startDate) throw new HttpError(400, 'The last day must be on or after the first day.');
  if (input.startDate < londonDate(now())) throw new HttpError(400, 'Holiday can only be requested for today or later.');
  if (input.minutes <= 0) throw new HttpError(400, 'Enter how many hours of holiday this uses.');
  const clash = await one(c, `SELECT start_date, end_date FROM leave_request WHERE employee_id=$1 AND status IN ('requested','approved') AND start_date <= $3 AND end_date >= $2`, [employeeId, input.startDate, input.endDate]);
  if (clash) throw new HttpError(409, `There is already a holiday request for ${clash.start_date} to ${clash.end_date}.`);
  const r = await one(c, `INSERT INTO leave_request (employee_id, start_date, end_date, minutes, note, requested_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [employeeId, input.startDate, input.endDate, input.minutes, input.note?.trim() ?? '', u.id]);
  const shifts = await one(c, `SELECT count(*)::int AS n FROM shift WHERE employee_id=$1 AND deleted_at IS NULL AND shift_date BETWEEN $2 AND $3`, [employeeId, input.startDate, input.endDate]);
  await audit(c, u, { action: 'leave.requested', entityType: 'employee', entityId: employeeId, locationId: ref.baseLocationId,
    summary: `Holiday requested for ${ref.name}: ${input.startDate} to ${input.endDate} (${h(input.minutes)})${self ? '' : ` on their behalf by ${u.displayName}`}` });
  await notifyPermissionHolders(c, 'leave.approve', ref.baseLocationId, 'leave.requested', `Holiday request from ${ref.name}`,
    `${input.startDate} to ${input.endDate}, ${h(input.minutes)}. ${shifts!.n} rota shift(s) in those dates.`, { leaveRequestId: r!.id, employeeId }, { homeScopedOnly: true });
  return { id: r!.id as number, shiftsInDates: shifts!.n };
}

export async function decideLeave(c: pg.PoolClient, u: CurrentUser, id: number, input: { approve: boolean; note?: string }) {
  const lr = await one(c, `SELECT * FROM leave_request WHERE id=$1 FOR UPDATE`, [id]);
  if (!lr) throw new HttpError(404, 'Holiday request not found.');
  const ref = await requireOnEmployee(c, u, 'leave.approve', lr.employee_id, 'base');
  if (lr.status !== 'requested') throw new HttpError(409, 'This request has already been decided.');
  if (!input.approve && !input.note?.trim()) throw new HttpError(400, 'Please give a reason for declining.');
  await c.query(`UPDATE leave_request SET status=$2, decided_by=$3, decided_at=now(), decision_note=$4 WHERE id=$1`, [id, input.approve ? 'approved' : 'declined', u.id, input.note?.trim() || null]);
  let vacated = 0;
  if (input.approve) {
    const rows = await q(c, `SELECT id FROM shift WHERE employee_id=$1 AND deleted_at IS NULL AND shift_date BETWEEN $2 AND $3 AND start_at > $4 ORDER BY start_at`, [lr.employee_id, lr.start_date, lr.end_date, now()]);
    for (const r of rows) await unassign(c, u, r.id, 'Holiday approved', 'holiday', { skipEditCheck: true, notify: false });
    vacated = rows.length;
  }
  await audit(c, u, { action: input.approve ? 'leave.approved' : 'leave.declined', entityType: 'employee', entityId: lr.employee_id, locationId: ref.baseLocationId,
    summary: `Holiday ${input.approve ? 'approved' : 'declined'} for ${ref.name}: ${lr.start_date} to ${lr.end_date}${vacated ? `; ${vacated} shift(s) now vacant` : ''}`, reason: input.note?.trim() || null });
  await notifyEmployee(c, lr.employee_id, 'leave.decided', input.approve ? 'Holiday approved' : 'Holiday declined',
    `${lr.start_date} to ${lr.end_date}: ${input.approve ? 'approved' : 'declined'}${input.note?.trim() ? `. ${input.note.trim()}` : ''}.${vacated ? ` ${vacated} shift(s) in those dates have been taken off your rota.` : ''}`, { leaveRequestId: id });
  return { vacated };
}

/** Cancel a request that has not been decided yet. Approved holiday needs a cancellation request (manager decides). */
export async function cancelLeave(c: pg.PoolClient, u: CurrentUser & { employeeId: number }, id: number) {
  const lr = await one(c, `SELECT * FROM leave_request WHERE id=$1 FOR UPDATE`, [id]);
  if (!lr || lr.employee_id !== u.employeeId) throw new HttpError(404, 'Holiday request not found.');
  if (lr.status === 'approved') throw new HttpError(409, 'This holiday is approved: ask your manager to cancel it instead.');
  if (lr.status !== 'requested') throw new HttpError(409, 'This request can no longer be cancelled.');
  const ref = await loadEmployeeRef(c, lr.employee_id);
  await c.query(`UPDATE leave_request SET status='cancelled' WHERE id=$1`, [id]);
  await audit(c, u, { action: 'leave.cancelled', entityType: 'employee', entityId: lr.employee_id, locationId: ref.baseLocationId, summary: `Holiday request by ${ref.name} withdrawn before a decision: ${lr.start_date} to ${lr.end_date}` });
  return { ok: true };
}

/** Ask to cancel approved holiday that has not started. A manager approves or declines. */
export async function requestLeaveCancellation(c: pg.PoolClient, u: CurrentUser & { employeeId: number }, id: number, reason: string) {
  const lr = await one(c, `SELECT * FROM leave_request WHERE id=$1 FOR UPDATE`, [id]);
  if (!lr || lr.employee_id !== u.employeeId) throw new HttpError(404, 'Holiday request not found.');
  if (lr.status !== 'approved') throw new HttpError(409, 'Only approved holiday needs a cancellation request.');
  if (lr.start_date <= londonDate(now())) throw new HttpError(409, 'Holiday that has started cannot be cancelled here. Please speak to your manager.');
  if (!reason.trim()) throw new HttpError(400, 'Please say why.');
  const ref = await loadEmployeeRef(c, lr.employee_id);
  await c.query(`UPDATE leave_request SET status='cancellation_requested', cancel_reason=$2, cancel_requested_at=now(), cancel_decided_by=NULL, cancel_decided_at=NULL, cancel_decision_note=NULL WHERE id=$1`, [id, reason.trim()]);
  await audit(c, u, { action: 'leave.cancellation_requested', entityType: 'employee', entityId: lr.employee_id, locationId: ref.baseLocationId, summary: `${ref.name} asked to cancel approved holiday ${lr.start_date} to ${lr.end_date}`, reason: reason.trim() });
  await notifyPermissionHolders(c, 'leave.approve', ref.baseLocationId, 'leave.cancellation_requested', `${ref.name} asked to cancel approved holiday`,
    `${lr.start_date} to ${lr.end_date}. Reason: ${reason.trim()}`, { leaveRequestId: id }, { homeScopedOnly: true });
  return { ok: true };
}

export async function decideLeaveCancellation(c: pg.PoolClient, u: CurrentUser, id: number, input: { approve: boolean; note?: string }) {
  const lr = await one(c, `SELECT * FROM leave_request WHERE id=$1 FOR UPDATE`, [id]);
  if (!lr) throw new HttpError(404, 'Holiday request not found.');
  const ref = await requireOnEmployee(c, u, 'leave.approve', lr.employee_id, 'base');
  if (lr.status !== 'cancellation_requested') throw new HttpError(409, 'There is no cancellation request waiting.');
  if (!input.approve && !input.note?.trim()) throw new HttpError(400, 'Please give a reason for declining.');
  await c.query(`UPDATE leave_request SET status=$2, cancel_decided_by=$3, cancel_decided_at=now(), cancel_decision_note=$4 WHERE id=$1`, [id, input.approve ? 'cancelled' : 'approved', u.id, input.note?.trim() || null]);
  await audit(c, u, { action: input.approve ? 'leave.cancellation_approved' : 'leave.cancellation_declined', entityType: 'employee', entityId: lr.employee_id, locationId: ref.baseLocationId,
    summary: `Cancellation of ${ref.name}'s holiday ${lr.start_date} to ${lr.end_date} ${input.approve ? 'approved (shifts made vacant for it stay vacant)' : 'declined: the holiday stands'}`, reason: input.note?.trim() || null });
  await notifyEmployee(c, lr.employee_id, 'leave.cancellation_decided', input.approve ? 'Holiday cancelled' : 'Holiday cancellation declined',
    `${lr.start_date} to ${lr.end_date}: ${input.approve ? 'cancelled. You may be offered shifts on those days again.' : 'still approved.'}${input.note?.trim() ? ` ${input.note.trim()}` : ''}`, { leaveRequestId: id });
  return { ok: true };
}

export async function setCarryOver(c: pg.PoolClient, u: CurrentUser, employeeId: number, input: { yearStart: string; minutes: number | null; note?: string }) {
  const ref = await requireOnEmployee(c, u, 'leave.entitlement', employeeId, 'base');
  const before = await one(c, `SELECT minutes FROM leave_carry_over WHERE employee_id=$1 AND year_start=$2`, [employeeId, input.yearStart]);
  if (input.minutes == null) await c.query(`DELETE FROM leave_carry_over WHERE employee_id=$1 AND year_start=$2`, [employeeId, input.yearStart]);
  else await c.query(`INSERT INTO leave_carry_over (employee_id, year_start, minutes, note, set_by) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (employee_id, year_start) DO UPDATE SET minutes=EXCLUDED.minutes, note=EXCLUDED.note, set_by=EXCLUDED.set_by, set_at=now()`, [employeeId, input.yearStart, input.minutes, input.note?.trim() ?? '', u.id]);
  await audit(c, u, { action: 'leave.carry_over_set', entityType: 'employee', entityId: employeeId, locationId: ref.baseLocationId,
    summary: `Holiday carried into the year from ${input.yearStart} for ${ref.name}: ${input.minutes == null ? 'removed' : h(input.minutes)}`, before: before ? { minutes: before.minutes } : null, after: { minutes: input.minutes }, reason: input.note?.trim() || null });
  return { ok: true };
}

export async function setEntitlement(c: pg.PoolClient, u: CurrentUser, employeeId: number, input: { yearStart: string; minutes: number | null; note?: string }) {
  const ref = await requireOnEmployee(c, u, 'leave.entitlement', employeeId, 'base');
  const before = await one(c, `SELECT entitlement_minutes FROM leave_entitlement WHERE employee_id=$1 AND year_start=$2`, [employeeId, input.yearStart]);
  await c.query(`INSERT INTO leave_entitlement (employee_id, year_start, entitlement_minutes, note, set_by) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (employee_id, year_start) DO UPDATE SET entitlement_minutes=EXCLUDED.entitlement_minutes, note=EXCLUDED.note, set_by=EXCLUDED.set_by, set_at=now()`,
    [employeeId, input.yearStart, input.minutes, input.note?.trim() ?? '', u.id]);
  await audit(c, u, { action: 'leave.entitlement_set', entityType: 'employee', entityId: employeeId, locationId: ref.baseLocationId,
    summary: `Holiday entitlement for ${ref.name} (year from ${input.yearStart}) set to ${input.minutes == null ? 'not set' : h(input.minutes)}`,
    before: before ? { minutes: before.entitlement_minutes } : null, after: { minutes: input.minutes } });
  return { ok: true };
}

/** Holiday requests a manager can act on. */
export async function listLeave(db: Db, scope: 'all' | number[], status: string | null, locationId: number | null) {
  return q(db, `SELECT lr.id, lr.employee_id, e.first_name || ' ' || e.last_name AS employee, jr.name AS job_title, l.name AS base_home, e.base_location_id,
        lr.start_date, lr.end_date, lr.minutes, lr.note, lr.status, lr.requested_at, lr.decided_at, lr.decision_note, ua.display_name AS decided_by, lr.cancel_reason, lr.cancel_decision_note,
        (SELECT count(*)::int FROM shift s WHERE s.employee_id=lr.employee_id AND s.deleted_at IS NULL AND s.shift_date BETWEEN lr.start_date AND lr.end_date) AS shifts_in_dates
      FROM leave_request lr JOIN employee e ON e.id=lr.employee_id JOIN job_role jr ON jr.id=e.job_role_id JOIN location l ON l.id=e.base_location_id
      LEFT JOIN user_account ua ON ua.id=lr.decided_by
      WHERE ($1::int[] IS NULL OR e.base_location_id = ANY($1)) AND ($2::text IS NULL OR lr.status=$2 OR ($2='waiting' AND lr.status IN ('requested','cancellation_requested'))) AND ($3::int IS NULL OR e.base_location_id=$3)
      ORDER BY (lr.status IN ('requested','cancellation_requested')) DESC, lr.start_date LIMIT 300`, [scope === 'all' ? null : scope, status, locationId]);
}
