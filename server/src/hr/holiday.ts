/**
 * Holiday management for managers and HR: the organisation-wide overview, home calendars with filters,
 * overlap and staffing checks before a decision, and entitlement and carry-over administration.
 * No entitlement, leave year, carry-over limit or overlap limit is assumed: those are HR entries or example settings.
 */
import type { Db } from '../db/pool.ts';
import { one, q } from '../db/pool.ts';
import { can, HttpError, scopeFor, type CurrentUser } from '../auth/permissions.ts';
import { now } from '../lib/clock.ts';
import { loadSettings } from '../lib/settings.ts';
import { addDays, londonDate } from '../lib/time.ts';
import { coverage } from '../rota/service.ts';
import { canOnEmployee, loadEmployeeRef } from '../people/access.ts';
import { leaveSummary, leaveYear } from '../people/leave.ts';

function scopeOf(u: CurrentUser, perm: string) {
  const s = scopeFor(u, perm);
  if (s !== 'all' && !s.length) throw new HttpError(403, 'You do not have permission to do this.');
  return s === 'all' ? null : s;
}

/**
 * Calendar of who is off: approved holiday, holiday waiting for a decision and (for people who may see absence)
 * absences, by person and day. Filters: home, department, one employee or a name search.
 */
export async function holidayCalendar(db: Db, u: CurrentUser, input: { locationId?: number | null; departmentId?: number | null; employeeId?: number | null; search?: string | null; from: string; to: string }) {
  const scope = scopeOf(u, 'leave.view');
  if (input.locationId && !can(u, 'leave.view', input.locationId)) throw new HttpError(403, 'You do not have permission to do this.');
  if (input.to < input.from) throw new HttpError(400, 'The end of the range must be after the start.');
  if (input.to > addDays(input.from, 92)) throw new HttpError(400, 'Show up to three months at a time.');
  const employees = await q(db, `SELECT e.id, e.first_name || ' ' || e.last_name AS name, jr.name AS job_title, d.id AS department_id, d.name AS department, bl.name AS base_home, e.base_location_id
      FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN department d ON d.id=jr.department_id JOIN location bl ON bl.id=e.base_location_id
      WHERE e.employment_status <> 'left' AND ($1::int[] IS NULL OR e.base_location_id = ANY($1)) AND ($2::int IS NULL OR e.base_location_id=$2)
        AND ($3::int IS NULL OR d.id=$3) AND ($4::int IS NULL OR e.id=$4) AND ($5::text IS NULL OR (e.first_name || ' ' || e.last_name) ILIKE '%' || $5 || '%')
      ORDER BY bl.sort_order, d.name, jr.sort_order, e.last_name`, [scope, input.locationId ?? null, input.departmentId ?? null, input.employeeId ?? null, input.search?.trim() || null]);
  const ids = employees.map((e) => e.id);
  const leave = await q(db, `SELECT id, employee_id, start_date, end_date, minutes, status FROM leave_request WHERE employee_id = ANY($1) AND status IN ('approved','requested','cancellation_requested')
      AND end_date >= $2 AND start_date <= $3 ORDER BY start_date`, [ids, input.from, input.to]);
  const showAbsence = scopeFor(u, 'absence.view');
  const absences = showAbsence === 'all' || (showAbsence as number[]).length
    ? (await q(db, `SELECT a.employee_id, a.start_date, a.end_date, t.name AS type_name, e.base_location_id FROM absence a JOIN absence_type t ON t.code=a.kind JOIN employee e ON e.id=a.employee_id
        WHERE a.employee_id = ANY($1) AND a.status <> 'cancelled' AND a.end_date >= $2 AND a.start_date <= $3`, [ids, input.from, input.to]))
        .filter((a) => showAbsence === 'all' || (showAbsence as number[]).includes(a.base_location_id))
    : [];
  const days: string[] = [];
  for (let d = input.from; d <= input.to; d = addDays(d, 1)) days.push(d);
  const offByDay = days.map((d) => ({ date: d, approved: leave.filter((l) => l.status !== 'requested' && l.start_date <= d && l.end_date >= d).length, requested: leave.filter((l) => l.status === 'requested' && l.start_date <= d && l.end_date >= d).length }));
  const departments = await q(db, `SELECT id, name FROM department ORDER BY name`);
  return { from: input.from, to: input.to, days, employees, leave, absences: absences.map(({ base_location_id: _b, ...a }) => a), offByDay, departments };
}

/** Before deciding: who else is off at the same time, and what the rota looks like without this person. */
export async function leaveChecks(db: Db, u: CurrentUser, leaveRequestId: number) {
  const lr = await one(db, `SELECT lr.*, e.base_location_id, jr.department_id, e.first_name || ' ' || e.last_name AS name FROM leave_request lr JOIN employee e ON e.id=lr.employee_id JOIN job_role jr ON jr.id=e.job_role_id WHERE lr.id=$1`, [leaveRequestId]);
  if (!lr) throw new HttpError(404, 'Holiday request not found.');
  const ref = await loadEmployeeRef(db, lr.employee_id);
  if (!canOnEmployee(u, 'leave.approve', ref) && !canOnEmployee(u, 'leave.view', ref)) throw new HttpError(404, 'Holiday request not found.');
  const settings = await loadSettings(db);
  const overlaps = await q(db, `SELECT lr.id, e.first_name || ' ' || e.last_name AS employee, jr.name AS job_title, lr.start_date, lr.end_date, lr.status
      FROM leave_request lr JOIN employee e ON e.id=lr.employee_id JOIN job_role jr ON jr.id=e.job_role_id
      WHERE lr.id <> $1 AND lr.status IN ('approved','requested','cancellation_requested') AND lr.start_date <= $3 AND lr.end_date >= $2
        AND e.base_location_id=$4 AND ($5::int IS NULL OR jr.department_id=$5) ORDER BY lr.start_date`,
    [lr.id, lr.start_date, lr.end_date, lr.base_location_id, settings.leaveOverlapScope === 'department' ? lr.department_id : null]);
  // The person's shifts in those dates, and the coverage of each once they are taken off
  const shifts = await q(db, `SELECT s.id, s.location_id, l.name AS location, s.shift_date, s.shift_type_id, s.start_time, s.end_time, s.role_group, rg.name AS role_name, s.start_at
      FROM shift s JOIN location l ON l.id=s.location_id JOIN role_group rg ON rg.code=s.role_group
      WHERE s.employee_id=$1 AND s.deleted_at IS NULL AND s.shift_date BETWEEN $2 AND $3 ORDER BY s.start_at`, [lr.employee_id, lr.start_date, lr.end_date]);
  const covByLoc = new Map<number, any>();
  const staffing = [];
  for (const s of shifts) {
    if (!covByLoc.has(s.location_id)) covByLoc.set(s.location_id, await coverage(db, s.location_id, lr.start_date, lr.end_date));
    const cell = covByLoc.get(s.location_id).cells.find((x: any) => x.date === s.shift_date && x.shiftTypeId === s.shift_type_id);
    const role = cell?.roles.find((r: any) => r.roleGroup === s.role_group);
    const after = role ? role.filled - 1 : null;
    staffing.push({ shiftId: s.id, location: s.location, date: s.shift_date, time: `${s.start_time}–${s.end_time}`, role: s.role_name, started: new Date(s.start_at) <= now(),
      usual: role?.usual ?? null, filledNow: role?.filled ?? null, filledAfter: after, belowUsual: role ? after! < role.usual : false });
  }
  return { request: { id: lr.id, employee: lr.name, startDate: lr.start_date, endDate: lr.end_date, status: lr.status }, overlapScope: settings.leaveOverlapScope, overlaps, staffing,
    warnings: [
      ...(overlaps.length ? [`${overlaps.length} other ${settings.leaveOverlapScope === 'department' ? 'person in the same department' : 'person at the same home'}${overlaps.length === 1 ? ' is' : 's are'} off or asking for time off in these dates.`] : []),
      ...(staffing.some((s) => s.belowUsual) ? [`${staffing.filter((s) => s.belowUsual).length} shift(s) would drop below the usual staffing guide until cover is found.`] : []),
    ] };
}

/** Entitlements, carry-over and use for everyone at the chosen homes, for one leave year. */
export async function entitlementList(db: Db, u: CurrentUser, input: { locationId?: number | null; at?: string | null }) {
  const scope = scopeOf(u, 'leave.view');
  const settings = await loadSettings(db);
  const year = leaveYear(input.at ?? londonDate(now()), settings.leaveYearStart);
  const rows = await q(db, `SELECT e.id, e.first_name || ' ' || e.last_name AS name, jr.name AS job_title, bl.name AS base_home, e.base_location_id, e.contract_type, e.contracted_minutes_week,
        le.entitlement_minutes, le.note AS entitlement_note, co.minutes AS carry_over_minutes, co.note AS carry_over_note,
        COALESCE((SELECT sum(minutes) FROM leave_request lr WHERE lr.employee_id=e.id AND lr.status IN ('approved','cancellation_requested') AND lr.start_date BETWEEN $3 AND $4),0)::int AS approved,
        COALESCE((SELECT sum(minutes) FROM leave_request lr WHERE lr.employee_id=e.id AND lr.status='requested' AND lr.start_date BETWEEN $3 AND $4),0)::int AS requested
      FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN location bl ON bl.id=e.base_location_id
      LEFT JOIN leave_entitlement le ON le.employee_id=e.id AND le.year_start=$3 LEFT JOIN leave_carry_over co ON co.employee_id=e.id AND co.year_start=$3
      WHERE e.employment_status <> 'left' AND ($1::int[] IS NULL OR e.base_location_id = ANY($1)) AND ($2::int IS NULL OR e.base_location_id=$2)
      ORDER BY bl.sort_order, jr.sort_order, e.last_name`, [scope, input.locationId ?? null, year.start, year.end]);
  return { year, yearStartIsExample: true, canEdit: can(u, 'leave.entitlement'),
    rows: rows.map((r) => ({ ...r, remaining: r.entitlement_minutes == null ? null : r.entitlement_minutes + (r.carry_over_minutes ?? 0) - r.approved })) };
}

export { leaveSummary };
