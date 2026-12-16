import type { Db } from '../db/pool.ts';
import { q } from '../db/pool.ts';

export async function notifyUser(db: Db, userId: number, kind: string, title: string, body: string, payload: Record<string, unknown> = {}) {
  await db.query(`INSERT INTO notification (user_id, kind, title, body, payload) VALUES ($1,$2,$3,$4,$5)`, [userId, kind, title, body, JSON.stringify(payload)]);
}

/** Notify an employee through their Staff App account. Returns false if they have no active account. */
export async function notifyEmployee(db: Db, employeeId: number, kind: string, title: string, body: string, payload: Record<string, unknown> = {}) {
  const rows = await q(db, `SELECT id FROM user_account WHERE employee_id = $1 AND is_active`, [employeeId]);
  if (!rows.length) return false;
  await notifyUser(db, rows[0].id, kind, title, body, payload);
  return true;
}

/** Notify everyone who holds a permission for a location (e.g. managers who approve swaps). */
export async function notifyPermissionHolders(db: Db, perm: string, locationId: number, kind: string, title: string, body: string, payload: Record<string, unknown> = {}, opts: { homeScopedOnly?: boolean } = {}) {
  const rows = await q(db, `
    SELECT DISTINCT ua.id FROM user_account ua
    JOIN user_role ur ON ur.user_id = ua.id
    JOIN role_permission rp ON rp.role_code = ur.role_code AND rp.permission_code = $1
    WHERE ua.is_active AND (ur.location_id = $2 ${opts.homeScopedOnly ? '' : 'OR ur.location_id IS NULL'})`, [perm, locationId]);
  for (const r of rows) await notifyUser(db, r.id, kind, title, body, payload);
  return rows.length;
}
