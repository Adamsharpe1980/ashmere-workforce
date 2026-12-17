import type { Db } from '../db/pool.ts';
import { catalogueLoaded, ensureJobRoles, loadTrainingCatalogue } from '../hr/training-catalogue.ts';
import { one } from '../db/pool.ts';
import { assignFictionalPayrollReferences } from '../payroll/service.ts';
import { ABSENCE_TYPES, COMPLIANCE_TYPES, PAY_CATEGORIES, ONBOARDING_TEMPLATE, DOCUMENT_CATEGORIES, NEW_PERMISSION_GRANTS, PERMISSIONS, ROLES, SETTINGS } from './reference.ts';

/**
 * Bring reference data on an existing database up to date after an upgrade: new permissions (with their default
 * grants, applied only when the permission is first created), document categories and settings. Never changes a
 * setting value or a permission grant that already exists, so choices made in Settings are kept.
 */
export async function ensureReference(db: Db) {
  const hasRoles = await one(db, `SELECT count(*)::int AS n FROM app_role`);
  if (!hasRoles || hasRoles.n === 0) return; // empty database: the seed loads everything
  // Roles added after the first release, with their starting permissions (only when the role is new)
  for (const [i, r] of ROLES.entries()) {
    const ins = await db.query(`INSERT INTO app_role VALUES ($1,$2,$3,$4,$5) ON CONFLICT (code) DO NOTHING RETURNING code`, [r.code, r.name, r.description, r.scope, i]);
    if (ins.rowCount) for (const p of r.perms) await db.query(`INSERT INTO role_permission (role_code, permission_code) SELECT $1, $2 WHERE EXISTS (SELECT 1 FROM permission WHERE code=$2) ON CONFLICT DO NOTHING`, [r.code, p]);
  }
  for (const [i, p] of PERMISSIONS.entries()) {
    const r = await db.query(`INSERT INTO permission (code, name, description, area, sort_order) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, description=EXCLUDED.description, area=EXCLUDED.area, sort_order=EXCLUDED.sort_order
        RETURNING (xmax = 0) AS inserted`, [...p, i]);
    if (r.rows[0].inserted) await grantDefaults(db, p[0]);
  }
  for (const r of ROLES) await db.query(`UPDATE app_role SET description=$2 WHERE code=$1`, [r.code, r.description]);
  await ensureCategoriesAndSettings(db);
  // Training catalogue from the owner's spreadsheet (17 Dec 2026): loaded once into an existing database
  await ensureJobRoles(db);
  if (!(await catalogueLoaded(db))) await loadTrainingCatalogue(db, { id: null, displayName: 'System (upgrade)' });
  // Payroll (17 Dec 2026): fictional payroll references for an existing fictional database that has none
  if (!(await one(db, `SELECT 1 FROM employee WHERE payroll_reference IS NOT NULL LIMIT 1`))) await assignFictionalPayrollReferences(db);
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
  for (const t of ABSENCE_TYPES) {
    await db.query(`INSERT INTO absence_type (code, name, is_sickness, needs_return_to_work, is_example, sort_order) VALUES ($1,$2,$3,$4,true,$5) ON CONFLICT (code) DO NOTHING`, [t.code, t.name, t.sickness, t.rtw, t.sort]);
  }
  for (const t of COMPLIANCE_TYPES) {
    const ins = await db.query(`INSERT INTO compliance_type (code, name, description, has_reference, is_example, sort_order) VALUES ($1,$2,$3,$4,true,$5) ON CONFLICT (code) DO NOTHING RETURNING code`, [t.code, t.name, t.description, t.reference, t.sort]);
    if (ins.rowCount) for (const r of t.roles) {
      await db.query(`INSERT INTO compliance_requirement (type_code, job_role_id, is_example) SELECT $1, id, true FROM job_role WHERE code=$2 ON CONFLICT DO NOTHING`, [t.code, r]);
    }
  }
  if (!(await one(db, `SELECT 1 FROM onboarding_template_item LIMIT 1`))) {
    for (const t of ONBOARDING_TEMPLATE) {
      await db.query(`INSERT INTO onboarding_template_item (label, kind, ref, before_first_shift, is_example, sort_order) VALUES ($1,$2,$3,$4,true,$5)`, [t.label, t.kind, t.ref, t.beforeFirstShift, t.sort]);
    }
  }
  for (const p of PAY_CATEGORIES) {
    await db.query(`INSERT INTO payroll_pay_category (code, name, description, is_example, sort_order) VALUES ($1,$2,$3,true,$4) ON CONFLICT (code) DO NOTHING`, [p.code, p.name, p.description, p.sort]);
  }
  for (const s of SETTINGS) {
    await db.query(`INSERT INTO setting (key, value, label, description, is_example, status_note) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (key) DO NOTHING`,
      [s.key, JSON.stringify(s.value), s.label, s.description, s.example, s.note]);
  }
}
