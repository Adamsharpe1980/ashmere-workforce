import type { Db } from '../db/pool.ts';
import { one } from '../db/pool.ts';
import { DOCUMENT_CATEGORIES, NEW_PERMISSION_GRANTS, PERMISSIONS, ROLES, SETTINGS } from './reference.ts';

/**
 * Bring reference data on an existing database up to date after an upgrade: new permissions (with their default
 * grants, applied only when the permission is first created), document categories and settings. Never changes a
 * setting value or a permission grant that already exists, so choices made in Settings are kept.
 */
export async function ensureReference(db: Db) {
  const hasRoles = await one(db, `SELECT count(*)::int AS n FROM app_role`);
  if (!hasRoles || hasRoles.n === 0) return; // empty database: the seed loads everything
  for (const [i, p] of PERMISSIONS.entries()) {
    const r = await db.query(`INSERT INTO permission (code, name, description, area, sort_order) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, description=EXCLUDED.description, area=EXCLUDED.area, sort_order=EXCLUDED.sort_order
        RETURNING (xmax = 0) AS inserted`, [...p, i]);
    if (r.rows[0].inserted) await grantDefaults(db, p[0]);
  }
  for (const r of ROLES) await db.query(`UPDATE app_role SET description=$2 WHERE code=$1`, [r.code, r.description]);
  await ensureCategoriesAndSettings(db);
}

export async function grantDefaults(db: Db, permission: string) {
  for (const role of NEW_PERMISSION_GRANTS[permission] ?? []) {
    await db.query(`INSERT INTO role_permission (role_code, permission_code) SELECT $1, $2 WHERE EXISTS (SELECT 1 FROM app_role WHERE code=$1) ON CONFLICT DO NOTHING`, [role, permission]);
  }
}

export async function ensureCategoriesAndSettings(db: Db) {
  for (const d of DOCUMENT_CATEGORIES) {
    await db.query(`INSERT INTO document_category (code, name, default_access, sort_order) VALUES ($1,$2,$3,$4) ON CONFLICT (code) DO NOTHING`, [d.code, d.name, d.access, d.sort]);
  }
  for (const s of SETTINGS) {
    await db.query(`INSERT INTO setting (key, value, label, description, is_example, status_note) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (key) DO NOTHING`,
      [s.key, JSON.stringify(s.value), s.label, s.description, s.example, s.note]);
  }
}
