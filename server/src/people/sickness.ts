/**
 * Sickness reported by staff in the Staff App. The report records a sickness absence straight away: shifts that
 * have not started in those dates are taken off the person's rota and become vacant for cover, and managers are told.
 * Without an expected return date, only the first day is covered; the manager extends it or records the return.
 */
import type pg from 'pg';
import type { Db } from '../db/pool.ts';
import { one, q } from '../db/pool.ts';
import { HttpError, requirePerm, type CurrentUser } from '../auth/permissions.ts';
import { audit } from '../lib/audit.ts';
import { now } from '../lib/clock.ts';
import { addDays, londonDate } from '../lib/time.ts';
import { notifyEmployee, notifyPermissionHolders } from '../lib/notify.ts';
import { recordSickness } from '../rota/cover.ts';
import { recordAbsence } from '../hr/absence.ts';
import { loadEmployeeRef } from './access.ts';

export async function reportSickness(c: pg.PoolClient, u: CurrentUser & { employeeId: number }, input: { firstDay: string; expectedReturn?: string | null; message?: string }) {
  const ref = await loadEmployeeRef(c, u.employeeId);
  const today = londonDate(now());
  if (input.firstDay < addDays(today, -7) || input.firstDay > addDays(today, 14)) throw new HttpError(400, 'The first day off must be within a week before or two weeks after today.');
  if (input.expectedReturn && input.expectedReturn <= input.firstDay) throw new HttpError(400, 'The expected return must be after the first day off.');
  if (await one(c, `SELECT 1 FROM sickness_report WHERE employee_id=$1 AND status='reported'`, [u.employeeId])) throw new HttpError(409, 'You already have a sickness report waiting for your manager.');
  const lastDay = input.expectedReturn ? addDays(input.expectedReturn, -1) : input.firstDay;
  if (await one(c, `SELECT 1 FROM absence WHERE employee_id=$1 AND status <> 'cancelled' AND start_date <= $3 AND end_date >= $2`, [u.employeeId, input.firstDay, lastDay])) {
    throw new HttpError(409, 'You are already recorded as absent on those days. Please contact your manager to change it.');
  }
  const r = await one(c, `INSERT INTO sickness_report (employee_id, first_day, expected_return, message) VALUES ($1,$2,$3,$4) RETURNING id`,
    [u.employeeId, input.firstDay, input.expectedReturn ?? null, input.message?.trim() ?? '']);
  await audit(c, u, { action: 'sickness.reported', entityType: 'employee', entityId: u.employeeId, locationId: ref.baseLocationId,
    summary: `${ref.name} reported sickness in the Staff App from ${input.firstDay}${input.expectedReturn ? `, expecting to return ${input.expectedReturn}` : ''}` });
  // The absence is recorded at once, and the affected shifts become vacant for cover
  const res = await recordAbsence(c, u, { employeeId: u.employeeId, kind: 'sickness', startDate: input.firstDay, endDate: lastDay, notes: input.message?.trim() ? 'Reported in the Staff App (message to manager on the report)' : 'Reported in the Staff App' },
    { self: true, source: 'staff_app', sicknessReportId: r!.id });
  await c.query(`UPDATE sickness_report SET status='recorded', absence_id=$2, handled_at=now() WHERE id=$1`, [r!.id, res.absenceId]);
  // Managers who record sickness at each affected home, and always the base home
  const homes = new Set<number>([ref.baseLocationId, ...res.vacated.map((s: any) => s.locationId as number)]);
  for (const h of homes) {
    const n = res.vacated.filter((s: any) => s.locationId === h).length;
    await notifyPermissionHolders(c, 'absence.record', h, 'sickness.reported', `${ref.name} has reported sick`,
      `From ${input.firstDay}${input.expectedReturn ? `, expecting to return ${input.expectedReturn}` : ' (no return date given: one day recorded)'}. ${n ? `${n} shift(s) here are now vacant and need cover.` : 'No shifts here in those dates.'}${input.message?.trim() ? ` Message: ${input.message.trim()}` : ''}`,
      { sicknessReportId: r!.id, absenceId: res.absenceId, employeeId: u.employeeId }, { homeScopedOnly: true });
  }
  return { id: r!.id as number, absenceId: res.absenceId, shiftsAffected: res.vacated.length };
}

export async function withdrawSicknessReport(c: pg.PoolClient, u: CurrentUser & { employeeId: number }, id: number) {
  const r = await one(c, `SELECT * FROM sickness_report WHERE id=$1 FOR UPDATE`, [id]);
  if (!r || r.employee_id !== u.employeeId) throw new HttpError(404, 'Report not found.');
  const abs = r.absence_id ? await one(c, `SELECT * FROM absence WHERE id=$1`, [r.absence_id]) : null;
  if (r.status === 'recorded' && (!abs || abs.status !== 'open' || abs.source !== 'staff_app' || abs.updated_at.getTime() !== abs.created_at.getTime())) {
    throw new HttpError(409, 'Your manager has already dealt with this. Please contact them.');
  }
  if (!['reported', 'recorded'].includes(r.status)) throw new HttpError(409, 'Your manager has already dealt with this report.');
  const ref = await loadEmployeeRef(c, u.employeeId);
  await c.query(`UPDATE sickness_report SET status='withdrawn', handled_at=now() WHERE id=$1`, [id]);
  if (abs) await c.query(`UPDATE absence SET status='cancelled', closed_at=now(), updated_at=now() WHERE id=$1`, [abs.id]);
  await audit(c, u, { action: 'sickness.report_withdrawn', entityType: 'employee', entityId: u.employeeId, locationId: ref.baseLocationId, summary: `${ref.name} withdrew their sickness report${abs ? '; the absence was cancelled' : ''}` });
  await notifyPermissionHolders(c, 'absence.record', ref.baseLocationId, 'sickness.withdrawn', `${ref.name} withdrew their sickness report`,
    abs ? 'The absence has been cancelled. Shifts that were made vacant are still vacant: put them back on if they can work.' : 'No absence was recorded.', { sicknessReportId: id }, { homeScopedOnly: true });
  return { ok: true };
}

export async function listSicknessReports(db: Db, u: CurrentUser, locationId: number | null) {
  const scope = u.grants.some((g) => g.permissions.has('absence.record') && g.locationId === null) ? null
    : [...new Set(u.grants.filter((g) => g.permissions.has('absence.record')).map((g) => g.locationId as number))];
  if (scope && !scope.length) throw new HttpError(403, 'You do not have permission to do this.');
  return q(db, `SELECT r.id, r.employee_id, e.first_name || ' ' || e.last_name AS employee, jr.name AS job_title, l.name AS base_home, r.first_day, r.expected_return, r.message, r.status, r.created_at,
        r.handled_at, r.handled_note, ua.display_name AS handled_by
      FROM sickness_report r JOIN employee e ON e.id=r.employee_id JOIN job_role jr ON jr.id=e.job_role_id JOIN location l ON l.id=e.base_location_id LEFT JOIN user_account ua ON ua.id=r.handled_by
      WHERE ($1::int[] IS NULL OR e.base_location_id = ANY($1) OR EXISTS (SELECT 1 FROM employee_location_authorisation a WHERE a.employee_id=e.id AND a.withdrawn_at IS NULL AND a.location_id = ANY($1)))
        AND ($2::int IS NULL OR e.base_location_id=$2) AND (r.status='reported' OR r.created_at > now() - interval '14 days')
      ORDER BY (r.status='reported') DESC, r.created_at DESC`, [scope, locationId]);
}

export async function recordFromReport(c: pg.PoolClient, u: CurrentUser, id: number, input: { startDate: string; endDate: string; notes?: string; confidentialDetail?: string }) {
  const r = await one(c, `SELECT * FROM sickness_report WHERE id=$1 FOR UPDATE`, [id]);
  if (!r) throw new HttpError(404, 'Report not found.');
  if (r.status !== 'reported') throw new HttpError(409, 'This report has already been dealt with.');
  const res = await recordSickness(c, u, { employeeId: r.employee_id, startDate: input.startDate, endDate: input.endDate, notes: input.notes ?? 'Reported in the Staff App', confidentialDetail: input.confidentialDetail });
  await c.query(`UPDATE sickness_report SET status='recorded', absence_id=$2, handled_by=$3, handled_at=now() WHERE id=$1`, [id, res.absenceId, u.id]);
  return res;
}

export async function closeReport(c: pg.PoolClient, u: CurrentUser, id: number, note: string) {
  const r = await one(c, `SELECT r.*, e.base_location_id, e.first_name || ' ' || e.last_name AS name FROM sickness_report r JOIN employee e ON e.id=r.employee_id WHERE r.id=$1 FOR UPDATE`, [id]);
  if (!r) throw new HttpError(404, 'Report not found.');
  requirePerm(u, 'absence.record', r.base_location_id);
  if (r.status !== 'reported') throw new HttpError(409, 'This report has already been dealt with.');
  if (!note.trim()) throw new HttpError(400, 'Please say why no absence is being recorded.');
  await c.query(`UPDATE sickness_report SET status='closed', handled_by=$2, handled_at=now(), handled_note=$3 WHERE id=$1`, [id, u.id, note.trim()]);
  await audit(c, u, { action: 'sickness.report_closed', entityType: 'employee', entityId: r.employee_id, locationId: r.base_location_id, summary: `Sickness report from ${r.name} closed without recording an absence`, reason: note.trim() });
  await notifyEmployee(c, r.employee_id, 'sickness.closed', 'Your sickness report was closed', `No absence was recorded. ${note.trim()}`, { sicknessReportId: id });
  return { ok: true };
}
