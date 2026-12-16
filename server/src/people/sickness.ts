/**
 * Sickness reported by staff in the Staff App. The report tells the manager straight away; the manager then
 * records the absence (which frees up the shifts, as before) or closes the report.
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
import { loadEmployeeRef } from './access.ts';

export async function reportSickness(c: pg.PoolClient, u: CurrentUser & { employeeId: number }, input: { firstDay: string; expectedReturn?: string | null; message?: string }) {
  const ref = await loadEmployeeRef(c, u.employeeId);
  const today = londonDate(now());
  if (input.firstDay < addDays(today, -7) || input.firstDay > addDays(today, 14)) throw new HttpError(400, 'The first day off must be within a week before or two weeks after today.');
  if (input.expectedReturn && input.expectedReturn <= input.firstDay) throw new HttpError(400, 'The expected return must be after the first day off.');
  if (await one(c, `SELECT 1 FROM sickness_report WHERE employee_id=$1 AND status='reported'`, [u.employeeId])) throw new HttpError(409, 'You already have a sickness report waiting for your manager.');
  const r = await one(c, `INSERT INTO sickness_report (employee_id, first_day, expected_return, message) VALUES ($1,$2,$3,$4) RETURNING id`,
    [u.employeeId, input.firstDay, input.expectedReturn ?? null, input.message?.trim() ?? '']);
  const next = await one(c, `SELECT count(*)::int AS n, min(shift_date) AS first FROM shift WHERE employee_id=$1 AND deleted_at IS NULL AND status='published' AND shift_date >= $2 AND shift_date < COALESCE($3::date, $2::date + 1) AND start_at > $4`,
    [u.employeeId, input.firstDay, input.expectedReturn ?? null, now()]);
  await audit(c, u, { action: 'sickness.reported', entityType: 'employee', entityId: u.employeeId, locationId: ref.baseLocationId,
    summary: `${ref.name} reported sickness in the Staff App from ${input.firstDay}${input.expectedReturn ? `, expecting to return ${input.expectedReturn}` : ''}` });
  // Managers who record sickness at each home the person has upcoming shifts, and always the base home
  const homes = new Set<number>([ref.baseLocationId]);
  for (const s of await q(c, `SELECT DISTINCT location_id FROM shift WHERE employee_id=$1 AND deleted_at IS NULL AND shift_date >= $2 AND shift_date < COALESCE($3::date, $2::date + 1)`, [u.employeeId, input.firstDay, input.expectedReturn ?? null])) homes.add(s.location_id);
  for (const h of homes) {
    await notifyPermissionHolders(c, 'absence.record', h, 'sickness.reported', `${ref.name} has reported sick`,
      `From ${input.firstDay}${input.expectedReturn ? `, expecting to return ${input.expectedReturn}` : ''}. ${next!.n ? `${next!.n} shift(s) affected, the first on ${next!.first}.` : 'No published shifts in those dates.'} Open Record sickness to confirm it.`,
      { sicknessReportId: r!.id, employeeId: u.employeeId }, { homeScopedOnly: true });
  }
  return { id: r!.id as number, shiftsAffected: next!.n };
}

export async function withdrawSicknessReport(c: pg.PoolClient, u: CurrentUser & { employeeId: number }, id: number) {
  const r = await one(c, `SELECT * FROM sickness_report WHERE id=$1 FOR UPDATE`, [id]);
  if (!r || r.employee_id !== u.employeeId) throw new HttpError(404, 'Report not found.');
  if (r.status !== 'reported') throw new HttpError(409, 'Your manager has already dealt with this report.');
  const ref = await loadEmployeeRef(c, u.employeeId);
  await c.query(`UPDATE sickness_report SET status='withdrawn', handled_at=now() WHERE id=$1`, [id]);
  await audit(c, u, { action: 'sickness.report_withdrawn', entityType: 'employee', entityId: u.employeeId, locationId: ref.baseLocationId, summary: `${ref.name} withdrew their sickness report` });
  await notifyPermissionHolders(c, 'absence.record', ref.baseLocationId, 'sickness.withdrawn', `${ref.name} withdrew their sickness report`, 'No absence was recorded.', { sicknessReportId: id }, { homeScopedOnly: true });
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
