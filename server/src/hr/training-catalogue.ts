/**
 * Loads Ashmere's training catalogue (courses, role requirements and hourly rates) from the owner's spreadsheet,
 * held in seed/training-catalogue.ts. Used by the seed and, once, when an existing database is upgraded.
 *
 * - Existing courses with the same code are updated (their records are kept); new courses are added.
 * - Example requirements from the prototype are ended and replaced by the sheet's requirements.
 * - Verified records that had no expiry get one from the course's renewal interval, so a renewal can fall due.
 * Everything is written to the audit history. All values stay editable on the Training set-up screens.
 */
import type { Db } from '../db/pool.ts';
import { one, q } from '../db/pool.ts';
import { audit } from '../lib/audit.ts';
import { CATALOGUE_COURSES, CATALOGUE_SOURCE, SUGGESTED_COURSES, TRAINING_GROUPS, TRAINING_RATES } from '../seed/training-catalogue.ts';
import { DEPARTMENTS, JOB_ROLES } from '../seed/reference.ts';

export async function catalogueLoaded(db: Db) {
  return !!(await one(db, `SELECT 1 FROM training_course WHERE source=$1 LIMIT 1`, [CATALOGUE_SOURCE]));
}

/** Departments and job roles added after the first release (inserted only when missing). */
export async function ensureJobRoles(db: Db) {
  for (const d of DEPARTMENTS) {
    await db.query(`INSERT INTO department (code, name, rota_section, sort_order) VALUES ($1,$2,$3,$4) ON CONFLICT (code) DO NOTHING`, [d.code, d.name, d.section, d.sort]);
  }
  for (const j of JOB_ROLES) {
    await db.query(`INSERT INTO job_role (code, name, department_id, role_group, is_management, sort_order)
        SELECT $1,$2,id,$4,$5,$6 FROM department WHERE code=$3 ON CONFLICT (code) DO NOTHING`, [j.code, j.name, j.dept, j.group, j.mgmt, j.sort]);
  }
}

export async function loadTrainingCatalogue(db: Db, actor: { id: number | null; displayName: string }) {
  await ensureJobRoles(db);
  const role: Record<string, number> = {};
  for (const r of await q(db, `SELECT id, code FROM job_role`)) role[r.code] = r.id;

  // Role groups and rates
  for (const g of TRAINING_GROUPS) await db.query(`UPDATE job_role SET training_group=$2 WHERE code = ANY($1)`, [g.jobRoles, g.name]);
  for (const [i, r] of TRAINING_RATES.entries()) {
    await db.query(`INSERT INTO training_rate (code, name, hourly_rate, sort_order, source, updated_by) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (code) DO NOTHING`, [r.code, r.name, r.rate, i + 1, CATALOGUE_SOURCE, actor.id]);
    if (r.jobRoles.length) await db.query(`UPDATE job_role SET training_rate_code=$2 WHERE code = ANY($1) AND training_rate_code IS NULL`, [r.jobRoles, r.code]);
  }

  // Courses
  const courseId: Record<string, number> = {};
  for (const [i, c] of CATALOGUE_COURSES.entries()) {
    const r = await one(db, `INSERT INTO training_course (code, name, category, delivery, duration_minutes, renewal_months, renewal_confirmed, evidence_required, duty_tag, is_example, active, sort_order, source, source_note, updated_by)
        VALUES ($1,$2,$3,'not_set',$4,$5,true,true,$6,false,true,$7,$8,$9,$10)
        ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, category=EXCLUDED.category, duration_minutes=EXCLUDED.duration_minutes, renewal_months=EXCLUDED.renewal_months,
          renewal_confirmed=true, duty_tag=COALESCE(EXCLUDED.duty_tag, training_course.duty_tag), is_example=false, active=true, sort_order=EXCLUDED.sort_order,
          source=EXCLUDED.source, source_note=EXCLUDED.source_note, updated_by=EXCLUDED.updated_by, updated_at=now()
        RETURNING id`, [c.code, c.name, c.category, c.minutes, c.renewalMonths, c.duty ?? null, i + 1, CATALOGUE_SOURCE, c.note ?? '', actor.id]);
    courseId[c.code] = r!.id;
  }
  for (const [i, c] of SUGGESTED_COURSES.entries()) {
    await db.query(`INSERT INTO training_course (code, name, category, delivery, duration_minutes, renewal_months, renewal_confirmed, evidence_required, is_example, active, sort_order, source, source_note, updated_by)
        VALUES ($1,$2,'Suggested','not_set',$3,NULL,false,true,false,false,$4,$5,$6,$7) ON CONFLICT (code) DO NOTHING`,
      [c.code, c.name, c.minutes, 100 + i, CATALOGUE_SOURCE, 'Listed on the "Role and courses" sheet with no roles or renewal marked. Inactive until Ashmere decides who needs it.', actor.id]);
  }
  // Prototype example courses not on the sheet are switched off (their records are kept)
  await db.query(`UPDATE training_course SET active=false, updated_at=now() WHERE is_example AND source <> $1`, [CATALOGUE_SOURCE]);

  // Requirements: end the prototype's examples, then add the sheet's
  await db.query(`UPDATE training_requirement SET ended_at=now(), ended_by=$1 WHERE is_example AND ended_at IS NULL`, [actor.id]);
  let added = 0;
  for (const c of CATALOGUE_COURSES) {
    for (const g of c.groups) {
      for (const jr of TRAINING_GROUPS.find((x) => x.code === g)!.jobRoles) {
        if (!role[jr]) continue;
        const r = await db.query(`INSERT INTO training_requirement (course_id, job_role_id, level, is_example, note, created_by)
            SELECT $1,$2,'required',false,$3,$4 WHERE NOT EXISTS (SELECT 1 FROM training_requirement WHERE course_id=$1 AND job_role_id=$2 AND ended_at IS NULL)`,
          [courseId[c.code], role[jr], `From ${CATALOGUE_SOURCE}`, actor.id]);
        added += r.rowCount ?? 0;
      }
    }
  }

  // Records with no expiry on a course that now renews
  const fixed = await db.query(`UPDATE training_record tr SET expires_on = (tr.completed_on + make_interval(months => tc.renewal_months))::date
      FROM training_course tc WHERE tc.id=tr.course_id AND tr.expires_on IS NULL AND tc.renewal_months IS NOT NULL`);

  await audit(db, actor, { action: 'training.catalogue_loaded', entityType: 'training_course', entityId: null,
    summary: `Training catalogue loaded from ${CATALOGUE_SOURCE}: ${CATALOGUE_COURSES.length} courses, ${SUGGESTED_COURSES.length} suggested courses (inactive), ${added} role requirements, ${TRAINING_RATES.length} hourly rates; ${fixed.rowCount ?? 0} existing records given an expiry from the renewal interval` });
  return { courses: CATALOGUE_COURSES.length, requirements: added, expiriesSet: fixed.rowCount ?? 0 };
}
