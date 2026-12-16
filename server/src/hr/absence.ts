/**
 * Absence management: absence records and history, expected and actual return dates, return-to-work records,
 * supporting documents and management reports.
 *
 * Recording an absence (by a manager, or automatically when someone reports sick in the Staff App) takes the person
 * off rota shifts that have not started in those dates and leaves them vacant for cover.
 * Confidential detail (sickness reasons, confidential return-to-work notes, fit notes and medical documents) is kept
 * in separate tables and HR-only documents, and is returned only to holders of `absence.confidential`.
 */
import type pg from 'pg';
import type { Db } from '../db/pool.ts';
import { one, q } from '../db/pool.ts';
import { can, HttpError, requirePerm, scopeFor, type CurrentUser } from '../auth/permissions.ts';
import { audit } from '../lib/audit.ts';
import { now } from '../lib/clock.ts';
import { loadSettings } from '../lib/settings.ts';
import { addDays, daysBetween, londonDate } from '../lib/time.ts';
import { notifyEmployee, notifyPermissionHolders } from '../lib/notify.ts';
import { unassign } from '../rota/service.ts';
import { canOnEmployee, loadEmployeeRef, requireOnEmployee } from '../people/access.ts';
import { storeDocument } from '../people/documents.ts';

export interface AbsenceInput { employeeId: number; kind?: string; startDate: string; endDate: string; notes?: string; confidentialDetail?: string }

/** Take the person off shifts that have not started in the dates; they become vacant for cover. */
async function vacate(c: pg.PoolClient, u: CurrentUser, employeeId: number, from: string, to: string, label: string, reason: string) {
  const affected = await q(c, `SELECT id FROM shift WHERE employee_id=$1 AND deleted_at IS NULL AND shift_date BETWEEN $2 AND $3 AND start_at > $4 ORDER BY start_at`, [employeeId, from, to, now()]);
  const vacated = [];
  for (const s of affected) vacated.push(await unassign(c, u, s.id, label, reason, { skipEditCheck: true, notify: false }));
  return vacated;
}

/**
 * Record an absence. `endDate` is the last day off (expected, while the absence is open).
 * Permission is checked here unless `opts.self` (the person reporting their own sickness in the Staff App).
 */
export async function recordAbsence(c: pg.PoolClient, u: CurrentUser, input: AbsenceInput, opts: { self?: boolean; source?: 'manager' | 'staff_app'; sicknessReportId?: number } = {}) {
  const emp = await one(c, `SELECT id, first_name || ' ' || last_name AS name, base_location_id FROM employee WHERE id=$1`, [input.employeeId]);
  if (!emp) throw new HttpError(404, 'Employee not found.');
  if (!opts.self) requirePerm(u, 'absence.record', emp.base_location_id);
  const kind = input.kind ?? 'sickness';
  const type = await one(c, `SELECT * FROM absence_type WHERE code=$1 AND active`, [kind]);
  if (!type) throw new HttpError(400, 'Choose a type of absence.');
  if (input.endDate < input.startDate) throw new HttpError(400, 'The last day must be on or after the first day.');
  const overlap = await one(c, `SELECT start_date, end_date FROM absence WHERE employee_id=$1 AND status <> 'cancelled' AND start_date <= $3 AND end_date >= $2`, [emp.id, input.startDate, input.endDate]);
  if (overlap) throw new HttpError(409, `${emp.name} already has an absence recorded from ${overlap.start_date} to ${overlap.end_date}. Change that one instead.`);
  const today = londonDate(now());
  const closed = input.endDate < today;
  const abs = await one(c, `INSERT INTO absence (employee_id, kind, start_date, end_date, notes, recorded_by, status, expected_return_date, actual_return_date, source, sickness_report_id, closed_at, closed_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [emp.id, kind, input.startDate, input.endDate, input.notes ?? '', u.id, closed ? 'closed' : 'open', addDays(input.endDate, 1), closed ? addDays(input.endDate, 1) : null,
      opts.source ?? 'manager', opts.sicknessReportId ?? null, closed ? now() : null, closed ? u.id : null]);
  if (input.confidentialDetail?.trim()) await c.query(`INSERT INTO absence_confidential (absence_id, detail) VALUES ($1,$2)`, [abs!.id, input.confidentialDetail.trim()]);
  await audit(c, u, { action: 'absence.recorded', entityType: 'absence', entityId: abs!.id, locationId: emp.base_location_id,
    summary: `${type.name} recorded for ${emp.name}: ${input.startDate} to ${input.endDate}${opts.source === 'staff_app' ? ' (reported in the Staff App)' : ''}`, after: { kind, startDate: input.startDate, endDate: input.endDate } });
  const vacated = await vacate(c, u, emp.id, input.startDate, input.endDate, `${type.name} absence recorded`, type.is_sickness ? 'sickness' : 'absence');
  if (vacated.length && !opts.self) {
    await notifyEmployee(c, emp.id, 'absence.recorded', `${type.name} recorded`,
      `Your ${type.name.toLowerCase()} absence from ${input.startDate} to ${input.endDate} has been recorded. ${vacated.length} shift${vacated.length === 1 ? ' has' : 's have'} been taken off your rota.`, { absenceId: abs!.id });
  }
  return { absenceId: abs!.id as number, vacated };
}

async function loadAbsence(c: Db, id: number) {
  const a = await one(c, `SELECT a.*, t.name AS type_name, t.is_sickness, t.needs_return_to_work, e.base_location_id, e.first_name || ' ' || e.last_name AS employee
      FROM absence a JOIN absence_type t ON t.code=a.kind JOIN employee e ON e.id=a.employee_id WHERE a.id=$1`, [id]);
  if (!a) throw new HttpError(404, 'Absence not found.');
  return a;
}

/** Change the expected last day. Extending takes the person off more shifts; shortening does not put them back on. */
export async function changeAbsenceDates(c: pg.PoolClient, u: CurrentUser, id: number, input: { endDate: string; reason: string }) {
  const a = await loadAbsence(c, id);
  requirePerm(u, 'absence.record', a.base_location_id);
  if (a.status !== 'open') throw new HttpError(409, 'Only an open absence can be changed.');
  if (input.endDate < a.start_date) throw new HttpError(400, 'The last day cannot be before the first day.');
  const clash = await one(c, `SELECT 1 FROM absence WHERE employee_id=$1 AND id<>$2 AND status <> 'cancelled' AND start_date <= $3 AND end_date >= $4`, [a.employee_id, id, input.endDate, a.start_date]);
  if (clash) throw new HttpError(409, 'That would overlap another absence.');
  await c.query(`UPDATE absence SET end_date=$2, expected_return_date=$3, updated_at=now() WHERE id=$1`, [id, input.endDate, addDays(input.endDate, 1)]);
  const vacated = input.endDate > a.end_date ? await vacate(c, u, a.employee_id, addDays(a.end_date, 1), input.endDate, `${a.type_name} absence extended`, a.is_sickness ? 'sickness' : 'absence') : [];
  await audit(c, u, { action: 'absence.dates_changed', entityType: 'absence', entityId: id, locationId: a.base_location_id,
    summary: `${a.type_name} for ${a.employee}: expected last day changed from ${a.end_date} to ${input.endDate}${vacated.length ? `; ${vacated.length} more shift(s) now vacant` : ''}`,
    before: { endDate: a.end_date }, after: { endDate: input.endDate }, reason: input.reason });
  if (vacated.length) await notifyEmployee(c, a.employee_id, 'absence.extended', 'Absence updated', `Your absence now runs to ${input.endDate}. ${vacated.length} more shift(s) have been taken off your rota.`, { absenceId: id });
  return { vacated: vacated.length };
}

/** Record the day the person came back. Closes the absence. */
export async function recordReturn(c: pg.PoolClient, u: CurrentUser, id: number, input: { returnDate: string; note?: string }) {
  const a = await loadAbsence(c, id);
  requirePerm(u, 'absence.record', a.base_location_id);
  if (a.status !== 'open') throw new HttpError(409, 'This absence is already closed.');
  if (input.returnDate <= a.start_date) throw new HttpError(400, 'The return date must be after the first day off.');
  if (input.returnDate > addDays(londonDate(now()), 1)) throw new HttpError(400, 'Record the return on or after the day they come back.');
  const lastDay = addDays(input.returnDate, -1);
  await c.query(`UPDATE absence SET status='closed', actual_return_date=$2, end_date=$3, closed_by=$4, closed_at=now(), updated_at=now() WHERE id=$1`, [id, input.returnDate, lastDay, u.id]);
  await audit(c, u, { action: 'absence.returned', entityType: 'absence', entityId: id, locationId: a.base_location_id,
    summary: `${a.employee} returned on ${input.returnDate} (${a.type_name}, ${daysBetween(a.start_date, lastDay) + 1} calendar day(s))${a.needs_return_to_work ? '. Return-to-work record needed' : ''}`, reason: input.note?.trim() || null });
  return { ok: true, needsReturnToWork: a.needs_return_to_work };
}

export async function cancelAbsence(c: pg.PoolClient, u: CurrentUser, id: number, reason: string) {
  const a = await loadAbsence(c, id);
  requirePerm(u, 'absence.record', a.base_location_id);
  if (a.status === 'cancelled') throw new HttpError(409, 'Already cancelled.');
  if (!reason.trim()) throw new HttpError(400, 'Please give a reason.');
  await c.query(`UPDATE absence SET status='cancelled', updated_at=now(), closed_by=$2, closed_at=now() WHERE id=$1`, [id, u.id]);
  await audit(c, u, { action: 'absence.cancelled', entityType: 'absence', entityId: id, locationId: a.base_location_id,
    summary: `${a.type_name} absence for ${a.employee} (${a.start_date} to ${a.end_date}) cancelled as recorded in error. Shifts already made vacant stay vacant.`, reason: reason.trim() });
  return { ok: true };
}

export async function saveReturnToWork(c: pg.PoolClient, u: CurrentUser, id: number, input: { meetingDate: string; fitToReturn: 'yes' | 'yes_with_adjustments' | 'not_yet'; adjustments?: string; notes?: string; confidentialDetail?: string }) {
  const a = await loadAbsence(c, id);
  requirePerm(u, 'absence.record', a.base_location_id);
  if (a.status === 'cancelled') throw new HttpError(409, 'This absence was cancelled.');
  if (a.employee_id === u.employeeId) throw new HttpError(403, 'Someone else must record your return-to-work.');
  if (input.meetingDate < a.start_date) throw new HttpError(400, 'The meeting date cannot be before the absence started.');
  if (input.fitToReturn === 'yes_with_adjustments' && !input.adjustments?.trim()) throw new HttpError(400, 'Describe the adjustments (operational wording only).');
  const existed = await one(c, `SELECT 1 FROM return_to_work WHERE absence_id=$1`, [id]);
  await c.query(`INSERT INTO return_to_work (absence_id, meeting_date, conducted_by, conducted_by_name, fit_to_return, adjustments, notes) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (absence_id) DO UPDATE SET meeting_date=EXCLUDED.meeting_date, conducted_by=EXCLUDED.conducted_by, conducted_by_name=EXCLUDED.conducted_by_name,
        fit_to_return=EXCLUDED.fit_to_return, adjustments=EXCLUDED.adjustments, notes=EXCLUDED.notes`,
    [id, input.meetingDate, u.id, u.displayName, input.fitToReturn, input.adjustments?.trim() ?? '', input.notes?.trim() ?? '']);
  if (input.confidentialDetail?.trim()) {
    await c.query(`INSERT INTO return_to_work_confidential (absence_id, detail) VALUES ($1,$2) ON CONFLICT (absence_id) DO UPDATE SET detail=EXCLUDED.detail`, [id, input.confidentialDetail.trim()]);
  }
  await audit(c, u, { action: existed ? 'absence.rtw_updated' : 'absence.rtw_recorded', entityType: 'absence', entityId: id, locationId: a.base_location_id,
    summary: `Return-to-work ${existed ? 'updated' : 'recorded'} for ${a.employee} (${a.type_name}, ${a.start_date}): ${input.fitToReturn === 'yes' ? 'fit to return' : input.fitToReturn === 'yes_with_adjustments' ? 'fit to return with adjustments' : 'not yet fit to return'}${input.confidentialDetail?.trim() ? '; confidential note added (HR only)' : ''}` });
  return { ok: true };
}

export async function addAbsenceDocument(c: pg.PoolClient, u: CurrentUser, id: number, input: { title: string; fileName: string; contentBase64: string }, self = false) {
  const a = await loadAbsence(c, id);
  if (self) {
    if (a.employee_id !== u.employeeId) throw new HttpError(404, 'Absence not found.');
  } else {
    await requireOnEmployee(c, u, 'documents.manage', a.employee_id, 'any');
  }
  return storeDocument(c, u, a.employee_id, { category: 'MEDICAL', title: input.title || 'Fit note', fileName: input.fileName, contentBase64: input.contentBase64, access: 'hr', absenceId: id }, { notify: false });
}

const ABSENCE_SELECT = `SELECT a.id, a.employee_id, e.first_name || ' ' || e.last_name AS employee, jr.name AS job_title, d.name AS department, bl.name AS base_home, e.base_location_id,
    a.kind, t.name AS type_name, t.is_sickness, t.needs_return_to_work, a.start_date, a.end_date, a.expected_return_date, a.actual_return_date, a.status, a.source, a.notes,
    ua.display_name AS recorded_by, a.created_at,
    r.meeting_date AS rtw_date, r.fit_to_return AS rtw_fit, r.conducted_by_name AS rtw_by,
    (SELECT count(*)::int FROM employee_document doc WHERE doc.absence_id=a.id AND doc.removed_at IS NULL) AS documents
  FROM absence a JOIN absence_type t ON t.code=a.kind JOIN employee e ON e.id=a.employee_id JOIN job_role jr ON jr.id=e.job_role_id JOIN department d ON d.id=jr.department_id
  JOIN location bl ON bl.id=e.base_location_id JOIN user_account ua ON ua.id=a.recorded_by LEFT JOIN return_to_work r ON r.absence_id=a.id`;

function viewScope(u: CurrentUser) {
  const s = scopeFor(u, 'absence.view');
  if (s !== 'all' && !s.length) throw new HttpError(403, 'You do not have permission to do this.');
  return s === 'all' ? null : s;
}

/** Full detail of one absence. Confidential parts only for `absence.confidential` holders, and viewing them is logged. */
export async function getAbsence(db: Db, u: CurrentUser, id: number) {
  const a = await loadAbsence(db, id);
  const ref = await loadEmployeeRef(db, a.employee_id);
  if (!canOnEmployee(u, 'absence.view', ref) && !canOnEmployee(u, 'absence.record', ref)) throw new HttpError(404, 'Absence not found.');
  const row = (await one(db, `${ABSENCE_SELECT} WHERE a.id=$1`, [id]))!;
  const rtw = await one(db, `SELECT meeting_date, conducted_by_name, fit_to_return, adjustments, notes, created_at FROM return_to_work WHERE absence_id=$1`, [id]);
  const confidential = canOnEmployee(u, 'absence.confidential', ref);
  let conf: { reason: string | null; rtw: string | null; documents: any[] } | null = null;
  if (confidential) {
    conf = {
      reason: (await one(db, `SELECT detail FROM absence_confidential WHERE absence_id=$1`, [id]))?.detail ?? null,
      rtw: (await one(db, `SELECT detail FROM return_to_work_confidential WHERE absence_id=$1`, [id]))?.detail ?? null,
      documents: await q(db, `SELECT id, title, file_name, uploaded_by_name, uploaded_at FROM employee_document WHERE absence_id=$1 AND removed_at IS NULL ORDER BY uploaded_at`, [id]),
    };
    await audit(db, u, { action: 'restricted.viewed', entityType: 'absence', entityId: id, locationId: a.base_location_id, summary: `Viewed confidential absence information for ${a.employee}` });
  }
  return { absence: row, returnToWork: rtw, confidential: conf, can: { record: can(u, 'absence.record', a.base_location_id), confidential, documents: canOnEmployee(u, 'documents.manage', ref) } };
}

export async function listAbsences(db: Db, u: CurrentUser, input: { locationId?: number | null; status?: string | null; kind?: string | null; employeeId?: number | null; from?: string | null; to?: string | null }) {
  const scope = viewScope(u);
  if (input.locationId && !can(u, 'absence.view', input.locationId)) throw new HttpError(403, 'You do not have permission to do this.');
  return q(db, `${ABSENCE_SELECT} WHERE ($1::int[] IS NULL OR e.base_location_id = ANY($1)) AND ($2::int IS NULL OR e.base_location_id=$2)
      AND ($3::text IS NULL OR a.status=$3) AND ($4::text IS NULL OR a.kind=$4) AND ($5::int IS NULL OR a.employee_id=$5)
      AND ($6::date IS NULL OR a.end_date >= $6) AND ($7::date IS NULL OR a.start_date <= $7)
      ORDER BY (a.status='open') DESC, a.start_date DESC LIMIT 400`,
    [scope, input.locationId ?? null, input.status ?? null, input.kind ?? null, input.employeeId ?? null, input.from ?? null, input.to ?? null]);
}

/**
 * Absence report for a period: by home, by type and by person, with current absences, returns without a
 * return-to-work record and long absences. Counts calendar days inside the period. No trigger scores are applied.
 */
export async function absenceReport(db: Db, u: CurrentUser, input: { locationId?: number | null; from: string; to: string }) {
  const rows = (await listAbsences(db, u, { locationId: input.locationId, from: input.from, to: input.to })).filter((a) => a.status !== 'cancelled');
  const settings = await loadSettings(db);
  const today = londonDate(now());
  const daysIn = (a: any) => {
    const s = a.start_date > input.from ? a.start_date : input.from;
    const end = a.status === 'open' && a.end_date < today ? today : a.end_date;
    const e = end < input.to ? end : input.to;
    return e >= s ? daysBetween(s, e) + 1 : 0;
  };
  const byHome = new Map<string, { home: string; episodes: number; days: number; people: Set<number> }>();
  const byType = new Map<string, { type: string; episodes: number; days: number }>();
  const byPerson = new Map<number, { employeeId: number; employee: string; home: string; jobTitle: string; episodes: number; days: number }>();
  for (const a of rows) {
    const d = daysIn(a);
    const h = byHome.get(a.base_home) ?? { home: a.base_home, episodes: 0, days: 0, people: new Set() };
    h.episodes++; h.days += d; h.people.add(a.employee_id); byHome.set(a.base_home, h);
    const t = byType.get(a.type_name) ?? { type: a.type_name, episodes: 0, days: 0 };
    t.episodes++; t.days += d; byType.set(a.type_name, t);
    const p = byPerson.get(a.employee_id) ?? { employeeId: a.employee_id, employee: a.employee, home: a.base_home, jobTitle: a.job_title, episodes: 0, days: 0 };
    p.episodes++; p.days += d; byPerson.set(a.employee_id, p);
  }
  const length = (a: any) => daysBetween(a.start_date, a.status === 'open' && a.end_date < today ? today : a.end_date) + 1;
  return {
    from: input.from, to: input.to, longAbsenceDays: settings.longAbsenceDays,
    totals: { episodes: rows.length, days: rows.reduce((t, a) => t + daysIn(a), 0), people: byPerson.size },
    byHome: [...byHome.values()].map((h) => ({ home: h.home, episodes: h.episodes, days: h.days, people: h.people.size })),
    byType: [...byType.values()],
    byPerson: [...byPerson.values()].sort((a, b) => b.days - a.days || b.episodes - a.episodes),
    current: rows.filter((a) => a.status === 'open' && a.start_date <= today),
    overdueReturn: rows.filter((a) => a.status === 'open' && a.end_date < today),
    awaitingReturnToWork: rows.filter((a) => a.status === 'closed' && a.needs_return_to_work && !a.rtw_date),
    long: rows.filter((a) => length(a) > settings.longAbsenceDays).map((a) => ({ ...a, length: length(a) })),
  };
}

/** A person's own absence history (Staff App): no confidential detail, documents counted only. */
export async function myAbsences(db: Db, employeeId: number) {
  return q(db, `SELECT a.id, t.name AS type_name, a.start_date, a.end_date, a.expected_return_date, a.actual_return_date, a.status, a.source,
      r.meeting_date AS rtw_date, r.fit_to_return AS rtw_fit, r.adjustments AS rtw_adjustments,
      (SELECT count(*)::int FROM employee_document d WHERE d.absence_id=a.id AND d.removed_at IS NULL) AS documents
    FROM absence a JOIN absence_type t ON t.code=a.kind LEFT JOIN return_to_work r ON r.absence_id=a.id
    WHERE a.employee_id=$1 AND a.status <> 'cancelled' ORDER BY a.start_date DESC LIMIT 30`, [employeeId]);
}

export async function absenceTypes(db: Db) {
  return q(db, `SELECT code, name, is_sickness, needs_return_to_work, is_example FROM absence_type WHERE active ORDER BY sort_order`);
}

export { notifyPermissionHolders };
