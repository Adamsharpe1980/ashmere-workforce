import type { Db } from '../db/pool.ts';
import { q } from '../db/pool.ts';

export interface Grant {
  role: string;
  locationId: number | null; // null = organisation-wide
  permissions: Set<string>;
}

export interface CurrentUser {
  id: number;
  email: string;
  displayName: string;
  employeeId: number | null;
  homeLocationId: number | null;
  grants: Grant[];
}

export async function loadGrants(db: Db, userId: number): Promise<Grant[]> {
  const rows = await q(db, `
    SELECT ur.role_code, ur.location_id, COALESCE(array_agg(rp.permission_code) FILTER (WHERE rp.permission_code IS NOT NULL), '{}') AS perms
    FROM user_role ur LEFT JOIN role_permission rp ON rp.role_code = ur.role_code
    WHERE ur.user_id = $1 GROUP BY ur.id, ur.role_code, ur.location_id`, [userId]);
  return rows.map((r) => ({ role: r.role_code, locationId: r.location_id, permissions: new Set(r.perms as string[]) }));
}

/** True if the user holds the permission for this location (or anywhere, if no location given). */
export function can(user: CurrentUser, perm: string, locationId?: number | null): boolean {
  return user.grants.some((g) => g.permissions.has(perm) && (locationId == null || g.locationId === null || g.locationId === locationId));
}

/** Locations where the user holds a permission: 'all' or a list of ids. */
export function scopeFor(user: CurrentUser, perm: string): 'all' | number[] {
  const gs = user.grants.filter((g) => g.permissions.has(perm));
  if (gs.some((g) => g.locationId === null)) return 'all';
  return [...new Set(gs.map((g) => g.locationId as number))];
}

export function allPermissions(user: CurrentUser): Record<string, 'all' | number[]> {
  const out: Record<string, 'all' | number[]> = {};
  const codes = new Set(user.grants.flatMap((g) => [...g.permissions]));
  for (const c of codes) out[c] = scopeFor(user, c);
  return out;
}

export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}

export function requirePerm(user: CurrentUser | null, perm: string, locationId?: number | null): CurrentUser {
  if (!user) throw new HttpError(401, 'Please sign in.');
  if (!can(user, perm, locationId)) throw new HttpError(403, 'You do not have permission to do this.', { permission: perm, locationId });
  return user;
}
