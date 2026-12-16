import type { Db } from '../db/pool.ts';
import { q, one } from '../db/pool.ts';
import { addDays } from '../lib/time.ts';
import type { EmpCtx, TargetShift } from './checks.ts';
import { dutyGaps } from '../hr/training.ts';
import { complianceGaps } from '../hr/compliance.ts';

/** Load allocation context for several employees around a date window. */
export async function loadEmpCtx(db: Db, employeeIds: number[], fromDate: string, toDate: string, excludeShiftIds: number[] = []): Promise<Map<number, EmpCtx>> {
  const out = new Map<number, EmpCtx>();
  if (!employeeIds.length) return out;
  const from = addDays(fromDate, -8), to = addDays(toDate, 8);
  const emps = await q(db, `
    SELECT e.id, e.first_name || ' ' || e.last_name AS name, e.is_active, e.base_location_id, jr.role_group, jr.name AS job_title,
           e.contracted_minutes_week, e.contract_type, e.employment_status, e.start_date, e.end_date
    FROM employee e JOIN job_role jr ON jr.id = e.job_role_id WHERE e.id = ANY($1)`, [employeeIds]);
  for (const e of emps) {
    out.set(e.id, {
      id: e.id, name: e.name, isActive: e.is_active, baseLocationId: e.base_location_id, substantiveGroup: e.role_group,
      jobTitle: e.job_title, authorisedGroups: [], authorisedLocationIds: [], contractedMinutesWeek: e.contracted_minutes_week,
      contractType: e.contract_type, restrictions: [], absences: [], shifts: [],
      employmentStatus: e.employment_status, startDate: e.start_date, endDate: e.end_date, leave: [], availability: [],
    });
  }
  for (const r of await q(db, `SELECT employee_id, role_group FROM employee_authorised_role WHERE employee_id = ANY($1) AND withdrawn_at IS NULL`, [employeeIds])) {
    out.get(r.employee_id)!.authorisedGroups.push(r.role_group);
  }
  for (const r of await q(db, `SELECT employee_id, location_id FROM employee_location_authorisation WHERE employee_id = ANY($1) AND withdrawn_at IS NULL`, [employeeIds])) {
    out.get(r.employee_id)!.authorisedLocationIds.push(r.location_id);
  }
  for (const r of await q(db, `SELECT id, employee_id, kind, params, operational_text, valid_from, valid_to FROM restriction WHERE employee_id = ANY($1) AND ended_at IS NULL`, [employeeIds])) {
    out.get(r.employee_id)!.restrictions.push({ id: r.id, kind: r.kind, params: r.params, operationalText: r.operational_text, validFrom: r.valid_from, validTo: r.valid_to });
  }
  for (const r of await q(db, `SELECT employee_id, start_date, end_date FROM absence WHERE status <> 'cancelled' AND employee_id = ANY($1) AND end_date >= $2 AND start_date <= $3`, [employeeIds, from, to])) {
    out.get(r.employee_id)!.absences.push({ startDate: r.start_date, endDate: r.end_date });
  }
  for (const r of await q(db, `SELECT employee_id, start_date, end_date FROM leave_request WHERE employee_id = ANY($1) AND status IN ('approved','cancellation_requested') AND end_date >= $2 AND start_date <= $3`, [employeeIds, from, to])) {
    out.get(r.employee_id)!.leave!.push({ startDate: r.start_date, endDate: r.end_date });
  }
  for (const [id, gaps] of await dutyGaps(db, employeeIds, fromDate)) out.get(id)!.dutyGaps = gaps;
  for (const [id, gaps] of await complianceGaps(db, employeeIds, fromDate)) out.get(id)!.complianceGaps = gaps;
  for (const r of await q(db, `SELECT employee_id, weekday, state, earliest, latest FROM availability WHERE employee_id = ANY($1)`, [employeeIds])) {
    out.get(r.employee_id)!.availability!.push({ weekday: r.weekday, state: r.state, earliest: r.earliest, latest: r.latest });
  }
  for (const r of await q(db, `
    SELECT s.id, s.employee_id, s.location_id, l.name AS location_name, s.shift_date, s.start_at, s.end_at,
           (EXTRACT(EPOCH FROM (s.end_at - s.start_at))/60)::int - s.unpaid_break_minutes AS paid
    FROM shift s JOIN location l ON l.id = s.location_id
    WHERE s.employee_id = ANY($1) AND s.deleted_at IS NULL AND s.shift_date BETWEEN $2 AND $3 AND NOT (s.id = ANY($4))`, [employeeIds, from, to, excludeShiftIds])) {
    out.get(r.employee_id)!.shifts.push({ id: r.id, locationId: r.location_id, locationName: r.location_name, shiftDate: r.shift_date, startAt: r.start_at, endAt: r.end_at, paidMinutes: r.paid });
  }
  return out;
}

export async function loadTargetShift(db: Db, shiftId: number): Promise<TargetShift & { status: string; employeeId: number | null; rotaSection: string; deleted: boolean }> {
  const r = await one(db, `
    SELECT s.*, l.name AS location_name, rg.name AS role_group_name, COALESCE(st.is_night, s.end_time <= s.start_time) AS is_night
    FROM shift s JOIN location l ON l.id = s.location_id JOIN role_group rg ON rg.code = s.role_group
    LEFT JOIN shift_type st ON st.id = s.shift_type_id WHERE s.id = $1`, [shiftId]);
  if (!r) throw Object.assign(new Error('Shift not found'), { status: 404 });
  return toTarget(r);
}

export function toTarget(r: any) {
  return {
    id: r.id, locationId: r.location_id, locationName: r.location_name, shiftDate: r.shift_date, startTime: r.start_time, endTime: r.end_time,
    startAt: r.start_at, endAt: r.end_at, roleGroup: r.role_group, roleGroupName: r.role_group_name, dutyTags: r.duty_tags ?? [],
    isNight: r.is_night, paidMinutes: Math.round((r.end_at.getTime() - r.start_at.getTime()) / 60000) - r.unpaid_break_minutes,
    status: r.status, employeeId: r.employee_id, rotaSection: r.rota_section, deleted: !!r.deleted_at,
  };
}
