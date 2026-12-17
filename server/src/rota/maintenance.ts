import type pg from 'pg';
import type { Db } from '../db/pool.ts';
import { q, one } from '../db/pool.ts';
import { audit } from '../lib/audit.ts';
import { notifyEmployee } from '../lib/notify.ts';
import { shiftInstants, isoWeekday, fmtMinutes } from '../lib/time.ts';
import { HttpError, requirePerm, type CurrentUser } from '../auth/permissions.ts';
import { assertPeriodOpen } from '../payroll/service.ts';

export async function maintenanceStaff(db: Db) {
  const emps = await q(db, `SELECT e.id, e.first_name || ' ' || e.last_name AS name, l.name AS base_home, e.contracted_minutes_week,
      COALESCE((SELECT json_agg(json_build_object('weekday', p.weekday, 'start', p.start_time, 'end', p.end_time, 'unpaidBreak', p.unpaid_break_minutes) ORDER BY p.weekday) FROM fixed_working_pattern p WHERE p.employee_id=e.id), '[]') AS pattern,
      COALESCE((SELECT json_agg(l2.name ORDER BY l2.sort_order) FROM employee_location_authorisation a JOIN location l2 ON l2.id=a.location_id WHERE a.employee_id=e.id AND a.withdrawn_at IS NULL), '[]') AS homes
      FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN location l ON l.id=e.base_location_id WHERE jr.code='MAINTENANCE' AND e.is_active ORDER BY e.last_name`);
  return emps.map((e) => ({ ...e, patternMinutesWeek: e.pattern.reduce((a: number, p: any) => a + shiftInstants('2026-01-05', p.start, p.end).scheduledMinutes - p.unpaidBreak, 0) }));
}

export async function recordCallOut(c: pg.PoolClient, user: CurrentUser, input: { employeeId: number; locationId: number; date: string; start: string; end: string; reason: string; authorisedByName: string; authorisedByUserId?: number | null }) {
  requirePerm(user, 'callout.manage', input.locationId);
  await assertPeriodOpen(c, input.date, 'This call-out');
  const emp = await one(c, `SELECT e.id, e.first_name || ' ' || e.last_name AS name, jr.code FROM employee e JOIN job_role jr ON jr.id=e.job_role_id WHERE e.id=$1`, [input.employeeId]);
  if (!emp || emp.code !== 'MAINTENANCE') throw new HttpError(400, 'Call-outs are recorded for maintenance employees.');
  if (!input.reason.trim()) throw new HttpError(400, 'Please give the reason for the call-out.');
  if (!input.authorisedByName.trim()) throw new HttpError(400, 'Please record who authorised the call-out.');
  const loc = await one(c, `SELECT name FROM location WHERE id=$1`, [input.locationId]);
  if (!loc) throw new HttpError(404, 'Home not found.');
  const authorised = await one(c, `SELECT 1 FROM employee_location_authorisation WHERE employee_id=$1 AND location_id=$2 AND withdrawn_at IS NULL`, [emp.id, input.locationId]);
  if (!authorised) throw new HttpError(409, `${emp.name} is not authorised to work at ${loc.name}.`);
  const t = shiftInstants(input.date, input.start, input.end);
  // Warn if the call-out overlaps the person's normal fixed hours
  const pat = await one(c, `SELECT start_time, end_time FROM fixed_working_pattern WHERE employee_id=$1 AND weekday=$2`, [emp.id, isoWeekday(input.date)]);
  let overlapsNormalHours = false;
  if (pat) {
    const p = shiftInstants(input.date, pat.start_time, pat.end_time);
    overlapsNormalHours = p.startAt < t.endAt && t.startAt < p.endAt;
  }
  const row = await one(c, `INSERT INTO call_out (employee_id, location_id, call_date, start_time, end_time, start_at, end_at, duration_minutes, reason, authorised_by_name, authorised_by_user, recorded_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [emp.id, input.locationId, input.date, input.start, input.end, t.startAt, t.endAt, t.scheduledMinutes, input.reason, input.authorisedByName, input.authorisedByUserId ?? null, user.id]);
  await audit(c, user, { action: 'callout.recorded', entityType: 'call_out', entityId: row!.id, locationId: input.locationId,
    summary: `Call-out recorded: ${emp.name} at ${loc!.name}, ${input.date} ${input.start}–${input.end} (${fmtMinutes(t.scheduledMinutes)}), authorised by ${input.authorisedByName}`,
    after: { reason: input.reason, durationMinutes: t.scheduledMinutes } });
  await notifyEmployee(c, emp.id, 'callout.recorded', 'Call-out recorded', `Your call-out at ${loc!.name} on ${input.date} ${input.start}–${input.end} (${fmtMinutes(t.scheduledMinutes)}) has been recorded for payroll review.`, { callOutId: row!.id });
  return { id: row!.id, durationMinutes: t.scheduledMinutes, overlapsNormalHours };
}

export async function listCallOuts(db: Db, locationIds: 'all' | number[], from: string, to: string) {
  return q(db, `SELECT co.id, co.employee_id, e.first_name || ' ' || e.last_name AS employee_name, co.location_id, l.name AS location_name, co.call_date, co.start_time, co.end_time,
      co.duration_minutes, co.reason, co.authorised_by_name, ru.display_name AS recorded_by, co.payroll_status, rv.display_name AS reviewed_by, co.reviewed_at, co.review_note, co.created_at
      FROM call_out co JOIN employee e ON e.id=co.employee_id JOIN location l ON l.id=co.location_id JOIN user_account ru ON ru.id=co.recorded_by LEFT JOIN user_account rv ON rv.id=co.reviewed_by
      WHERE co.call_date BETWEEN $1 AND $2 AND ($3::int[] IS NULL OR co.location_id = ANY($3)) ORDER BY co.call_date DESC, co.start_time DESC`, [from, to, locationIds === 'all' ? null : locationIds]);
}

export async function reviewCallOut(c: pg.PoolClient, user: CurrentUser, id: number, status: 'reviewed' | 'queried', note: string) {
  const co = await one(c, `SELECT * FROM call_out WHERE id=$1`, [id]);
  if (!co) throw new HttpError(404, 'Call-out not found.');
  requirePerm(user, 'payroll.review', co.location_id);
  await assertPeriodOpen(c, co.call_date, 'This call-out');
  await c.query(`UPDATE call_out SET payroll_status=$2, reviewed_by=$3, reviewed_at=now(), review_note=$4 WHERE id=$1`, [id, status, user.id, note]);
  await audit(c, user, { action: `callout.${status}`, entityType: 'call_out', entityId: id, locationId: co.location_id, summary: `Call-out #${id} marked ${status} for payroll`, before: { status: co.payroll_status }, after: { status }, reason: note });
}
