import type { Db } from '../db/pool.ts';
import { one, q } from '../db/pool.ts';
import { can, HttpError, type CurrentUser } from '../auth/permissions.ts';

export interface EmployeeRef {
  id: number;
  name: string;
  baseLocationId: number;
  homes: number[]; // base home and homes the person is currently authorised to work at
  status: 'active' | 'not_working' | 'left';
}

/** One employee record across the organisation: load it with every home it is linked to. */
export async function loadEmployeeRef(db: Db, id: number): Promise<EmployeeRef> {
  const e = await one(db, `SELECT id, first_name || ' ' || last_name AS name, base_location_id, employment_status FROM employee WHERE id=$1`, [id]);
  if (!e) throw new HttpError(404, 'Employee not found.');
  const auth = await q(db, `SELECT location_id FROM employee_location_authorisation WHERE employee_id=$1 AND withdrawn_at IS NULL`, [id]);
  return { id: e.id, name: e.name, baseLocationId: e.base_location_id, status: e.employment_status, homes: [...new Set([e.base_location_id, ...auth.map((a) => Number(a.location_id))])] };
}

/**
 * May the user use this permission on this employee?
 * 'any'  – at the base home or any home the person is authorised to work at (viewing)
 * 'base' – at the base home only (changing the record)
 */
export function canOnEmployee(u: CurrentUser, perm: string, e: EmployeeRef, mode: 'any' | 'base' = 'any') {
  return mode === 'base' ? can(u, perm, e.baseLocationId) : e.homes.some((h) => can(u, perm, h));
}

export async function requireOnEmployee(db: Db, u: CurrentUser, perm: string, employeeId: number, mode: 'any' | 'base' = 'any') {
  const e = await loadEmployeeRef(db, employeeId);
  // Someone who cannot see the record at all gets "not found", so ids cannot be used to discover people
  if (!canOnEmployee(u, 'employee.view', e) && !canOnEmployee(u, perm, e)) throw new HttpError(404, 'Employee not found.');
  if (!canOnEmployee(u, perm, e, mode)) throw new HttpError(403, 'You do not have permission to do this.', { permission: perm });
  return e;
}
