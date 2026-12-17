/**
 * Training matrix and competency management.
 *
 * Courses and competencies are set up by HR or the training and quality lead and linked to job roles
 * (required or recommended). Training records belong to an employee and a course; evidence is checked and the record
 * verified by someone with `training.verify`. "Required but missing" is calculated from the requirements, so gaps
 * always show. No legal requirement, renewal interval or expiry date is assumed: a course's renewal interval stays
 * "not set" until Ashmere enters it, and records then show no expiry unless one is entered.
 */
import type pg from 'pg';
import type { Db } from '../db/pool.ts';
import { one, q } from '../db/pool.ts';
import { can, HttpError, requirePerm, scopeFor, type CurrentUser } from '../auth/permissions.ts';
import { audit } from '../lib/audit.ts';
import { now } from '../lib/clock.ts';
import { loadSettings } from '../lib/settings.ts';
import { addDays, londonDate } from '../lib/time.ts';
import { notifyEmployee, notifyPermissionHolders } from '../lib/notify.ts';
import { canOnEmployee, loadEmployeeRef, requireOnEmployee } from '../people/access.ts';
import { storeDocument } from '../people/documents.ts';

export type TrainingState = 'valid' | 'due_soon' | 'expired' | 'awaiting_verification' | 'rejected' | 'missing';
export const STATE_LABEL: Record<TrainingState, string> = {
  valid: 'Valid', due_soon: 'Due soon', expired: 'Expired', awaiting_verification: 'Awaiting verification', rejected: 'Evidence rejected', missing: 'Missing',
};

export interface RecordLite { status: string; completed_on: string; expires_on: string | null }

/** The state of one person's training for one course on a date. Pure, so it can be unit tested. */
export function trainingState(records: RecordLite[], date: string, warnDays: number): { state: TrainingState; expiresOn: string | null; completedOn: string | null } {
  const verified = records.filter((r) => r.status === 'verified').sort((a, b) => (b.completed_on > a.completed_on ? 1 : -1));
  const current = verified.find((r) => !r.expires_on || r.expires_on > date);
  if (current) {
    const soon = current.expires_on && current.expires_on <= addDays(date, warnDays);
    return { state: soon ? 'due_soon' : 'valid', expiresOn: current.expires_on, completedOn: current.completed_on };
  }
  if (records.some((r) => r.status === 'awaiting_verification')) {
    const a = records.find((r) => r.status === 'awaiting_verification')!;
    return { state: 'awaiting_verification', expiresOn: a.expires_on, completedOn: a.completed_on };
  }
  if (verified.length) return { state: 'expired', expiresOn: verified[0].expires_on, completedOn: verified[0].completed_on };
  if (records.some((r) => r.status === 'rejected')) return { state: 'rejected', expiresOn: null, completedOn: null };
  return { state: 'missing', expiresOn: null, completedOn: null };
}

/** Competency: competent unless the latest assessment says otherwise or its review date has passed. */
export function competencyState(assessments: { outcome: string; assessed_on: string; review_due: string | null }[], date: string) {
  const latest = [...assessments].sort((a, b) => (b.assessed_on > a.assessed_on ? 1 : -1))[0];
  if (!latest) return { state: 'not_assessed' as const, assessedOn: null, reviewDue: null };
  if (latest.outcome !== 'competent') return { state: 'not_yet_competent' as const, assessedOn: latest.assessed_on, reviewDue: latest.review_due };
  if (latest.review_due && latest.review_due < date) return { state: 'review_overdue' as const, assessedOn: latest.assessed_on, reviewDue: latest.review_due };
  return { state: 'competent' as const, assessedOn: latest.assessed_on, reviewDue: latest.review_due };
}

function addMonths(date: string, months: number) {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + months, d));
  return t.toISOString().slice(0, 10);
}

function scopeOf(u: CurrentUser, perm: string) {
  const s = scopeFor(u, perm);
  if (s !== 'all' && !s.length) throw new HttpError(403, 'You do not have permission to do this.');
  return s === 'all' ? null : s;
}

// ---------------------------------------------------------------------------------------------- set-up

export async function catalogue(db: Db) {
  return {
    courses: await q(db, `SELECT c.*, ua.display_name AS updated_by_name,
        COALESCE((SELECT json_agg(json_build_object('id', r.id, 'jobRoleId', r.job_role_id, 'jobRole', jr.name, 'level', r.level, 'isExample', r.is_example) ORDER BY jr.sort_order)
          FROM training_requirement r JOIN job_role jr ON jr.id=r.job_role_id WHERE r.course_id=c.id AND r.ended_at IS NULL), '[]') AS requirements
      FROM training_course c LEFT JOIN user_account ua ON ua.id=c.updated_by ORDER BY c.active DESC, c.sort_order, c.name`),
    competencies: await q(db, `SELECT c.*, COALESCE((SELECT json_agg(json_build_object('id', r.id, 'jobRoleId', r.job_role_id, 'jobRole', jr.name) ORDER BY jr.sort_order)
          FROM competency_requirement r JOIN job_role jr ON jr.id=r.job_role_id WHERE r.competency_id=c.id AND r.ended_at IS NULL), '[]') AS requirements
      FROM competency c ORDER BY c.active DESC, c.sort_order, c.name`),
    jobRoles: await q(db, `SELECT jr.id, jr.name, d.name AS department FROM job_role jr JOIN department d ON d.id=jr.department_id ORDER BY jr.sort_order`),
    dutyTags: (await q(db, `SELECT DISTINCT unnest(duty_tags) AS t FROM shift WHERE deleted_at IS NULL ORDER BY 1`)).map((r) => r.t as string),
  };
}

export async function saveCourse(c: pg.PoolClient, u: CurrentUser, id: number | null, input: { name: string; code?: string; description?: string; category?: string; delivery?: string; renewalMonths: number | null; durationMinutes?: number | null; evidenceRequired: boolean; dutyTag?: string | null; active?: boolean; reason?: string; approveExample?: boolean }) {
  requirePerm(u, 'training.manage');
  const before = id ? await one(c, `SELECT * FROM training_course WHERE id=$1`, [id]) : null;
  if (id && !before) throw new HttpError(404, 'Course not found.');
  if (before && before.renewal_months !== input.renewalMonths && !input.reason?.trim()) throw new HttpError(400, 'Changing the renewal interval needs a reason.');
  let courseId = id;
  if (id) {
    await c.query(`UPDATE training_course SET name=$2, description=$3, category=$4, delivery=$5, renewal_months=$6, renewal_confirmed=$7, evidence_required=$8, duty_tag=$9, active=$10, is_example=is_example AND NOT $12, duration_minutes=CASE WHEN $13 THEN $14::int ELSE duration_minutes END, updated_by=$11, updated_at=now() WHERE id=$1`,
      [id, input.name.trim(), input.description?.trim() ?? '', input.category?.trim() ?? '', input.delivery ?? 'not_set', input.renewalMonths, input.renewalMonths != null, input.evidenceRequired, input.dutyTag || null, input.active ?? true, u.id, !!input.approveExample, input.durationMinutes !== undefined, input.durationMinutes ?? null]);
    if (before.is_example && input.approveExample) await audit(c, u, { action: 'example.approved', entityType: 'training_course', entityId: id, summary: `Course "${input.name.trim()}" marked as approved by Ashmere (no longer an example)` });
  } else {
    const code = (input.code?.trim() || input.name).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30);
    if (await one(c, `SELECT 1 FROM training_course WHERE code=$1`, [code])) throw new HttpError(409, 'A course with that code already exists.');
    const r = await one(c, `INSERT INTO training_course (code, name, description, category, delivery, renewal_months, renewal_confirmed, evidence_required, duty_tag, is_example, updated_by, sort_order, duration_minutes)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,false,$10,(SELECT COALESCE(max(sort_order),0)+1 FROM training_course),$11) RETURNING id`,
      [code, input.name.trim(), input.description?.trim() ?? '', input.category?.trim() ?? '', input.delivery ?? 'not_set', input.renewalMonths, input.renewalMonths != null, input.evidenceRequired, input.dutyTag || null, u.id, input.durationMinutes ?? null]);
    courseId = r!.id;
  }
  await audit(c, u, { action: id ? 'training.course_changed' : 'training.course_added', entityType: 'training_course', entityId: courseId,
    summary: `Course "${input.name.trim()}" ${id ? 'changed' : 'added'}: renewal ${input.renewalMonths == null ? 'not set' : `every ${input.renewalMonths} months`}${input.dutyTag ? `; linked to the rota duty "${input.dutyTag}"` : ''}`,
    before: before ? { renewalMonths: before.renewal_months, dutyTag: before.duty_tag, active: before.active } : null, after: { renewalMonths: input.renewalMonths, dutyTag: input.dutyTag ?? null, active: input.active ?? true }, reason: input.reason?.trim() || null });
  return { id: courseId };
}

export async function setRequirement(c: pg.PoolClient, u: CurrentUser, input: { courseId: number; jobRoleId: number; level: 'required' | 'recommended' | 'none'; reason: string }) {
  requirePerm(u, 'training.manage');
  const course = await one(c, `SELECT name FROM training_course WHERE id=$1`, [input.courseId]);
  const jr = await one(c, `SELECT name FROM job_role WHERE id=$1`, [input.jobRoleId]);
  if (!course || !jr) throw new HttpError(404, 'Not found.');
  await c.query(`UPDATE training_requirement SET ended_at=now(), ended_by=$3 WHERE course_id=$1 AND job_role_id=$2 AND ended_at IS NULL`, [input.courseId, input.jobRoleId, u.id]);
  if (input.level !== 'none') {
    await c.query(`INSERT INTO training_requirement (course_id, job_role_id, level, is_example, note, created_by) VALUES ($1,$2,$3,false,$4,$5)`, [input.courseId, input.jobRoleId, input.level, input.reason.trim(), u.id]);
  }
  await audit(c, u, { action: 'training.requirement_set', entityType: 'training_course', entityId: input.courseId, summary: `"${course.name}" for ${jr.name}: ${input.level === 'none' ? 'no longer required' : input.level}`, reason: input.reason.trim() || null });
  return { ok: true };
}

export async function saveCompetency(c: pg.PoolClient, u: CurrentUser, id: number | null, input: { name: string; description?: string; dutyTag?: string | null; active?: boolean; jobRoleIds: number[]; approveExample?: boolean }) {
  requirePerm(u, 'training.manage');
  let compId = id;
  if (id) {
    const prev = await one(c, `SELECT is_example FROM competency WHERE id=$1`, [id]);
    if (!prev) throw new HttpError(404, 'Competency not found.');
    await c.query(`UPDATE competency SET name=$2, description=$3, duty_tag=$4, active=$5, is_example=is_example AND NOT $6 WHERE id=$1`, [id, input.name.trim(), input.description?.trim() ?? '', input.dutyTag || null, input.active ?? true, !!input.approveExample]);
    if (prev.is_example && input.approveExample) await audit(c, u, { action: 'example.approved', entityType: 'competency', entityId: id, summary: `Competency "${input.name.trim()}" marked as approved by Ashmere (no longer an example)` });
  } else {
    const code = input.name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30);
    if (await one(c, `SELECT 1 FROM competency WHERE code=$1`, [code])) throw new HttpError(409, 'A competency with that name already exists.');
    compId = (await one(c, `INSERT INTO competency (code, name, description, duty_tag, is_example, sort_order) VALUES ($1,$2,$3,$4,false,(SELECT COALESCE(max(sort_order),0)+1 FROM competency)) RETURNING id`,
      [code, input.name.trim(), input.description?.trim() ?? '', input.dutyTag || null]))!.id;
  }
  await c.query(`UPDATE competency_requirement SET ended_at=now() WHERE competency_id=$1 AND ended_at IS NULL AND NOT (job_role_id = ANY($2))`, [compId, input.jobRoleIds]);
  for (const j of input.jobRoleIds) {
    await c.query(`INSERT INTO competency_requirement (competency_id, job_role_id, is_example) SELECT $1,$2,false WHERE NOT EXISTS (SELECT 1 FROM competency_requirement WHERE competency_id=$1 AND job_role_id=$2 AND ended_at IS NULL)`, [compId, j]);
  }
  await audit(c, u, { action: id ? 'training.competency_changed' : 'training.competency_added', entityType: 'competency', entityId: compId, summary: `Competency "${input.name.trim()}" ${id ? 'changed' : 'added'}` });
  return { id: compId };
}

// ---------------------------------------------------------------------------------------------- records

/** Record training. From the Staff App (self) it always waits for verification; certificates are kept as training documents. */
export async function addTrainingRecord(c: pg.PoolClient, u: CurrentUser, input: { employeeId: number; courseId: number; completedOn: string; expiresOn?: string | null; provider?: string;
  certificate?: { fileName: string; contentBase64: string } | null; verifyNow?: boolean; note?: string }, self = false) {
  const ref = self ? await loadEmployeeRef(c, input.employeeId) : await requireOnEmployee(c, u, 'training.manage', input.employeeId, 'any');
  if (self && input.employeeId !== u.employeeId) throw new HttpError(404, 'Not found.');
  const course = await one(c, `SELECT * FROM training_course WHERE id=$1 AND active`, [input.courseId]);
  if (!course) throw new HttpError(400, 'Choose a course.');
  const today = londonDate(now());
  if (input.completedOn > today) throw new HttpError(400, 'The completion date cannot be in the future.');
  if (course.evidence_required && !input.certificate && self) throw new HttpError(400, 'This course needs a certificate or other evidence. Attach a photo or PDF.');
  const expires = course.renewal_months ? addMonths(input.completedOn, course.renewal_months) : (input.expiresOn || null);
  if (expires && expires <= input.completedOn) throw new HttpError(400, 'The expiry must be after the completion date.');
  let docId: number | null = null;
  if (input.certificate) {
    docId = (await storeDocument(c, u, input.employeeId, { category: 'TRAINING', title: `${course.name} certificate`, fileName: input.certificate.fileName, contentBase64: input.certificate.contentBase64, access: 'employee', expiresOn: expires }, { notify: false })).id;
  }
  const verifyNow = !self && input.verifyNow && canOnEmployee(u, 'training.verify', ref);
  if (verifyNow && input.employeeId === u.employeeId) throw new HttpError(403, 'Someone else must verify your own training.');
  const r = await one(c, `INSERT INTO training_record (employee_id, course_id, completed_on, expires_on, provider, certificate_document_id, status, submitted_via, submitted_by, verified_by, verified_by_name, verified_at, verification_note)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [input.employeeId, course.id, input.completedOn, expires, input.provider?.trim() ?? '', docId, verifyNow ? 'verified' : 'awaiting_verification', self ? 'staff_app' : 'management', u.id,
      verifyNow ? u.id : null, verifyNow ? u.displayName : null, verifyNow ? now() : null, verifyNow ? (input.note?.trim() || 'Verified when recorded') : null]);
  await audit(c, u, { action: 'training.recorded', entityType: 'employee', entityId: input.employeeId, locationId: ref.baseLocationId,
    summary: `Training recorded for ${ref.name}: ${course.name}, completed ${input.completedOn}${expires ? `, expires ${expires}` : ', no expiry recorded'}${verifyNow ? ' (verified)' : ' (awaiting verification)'}${self ? ', sent from the Staff App' : ''}` });
  if (!verifyNow) {
    await notifyPermissionHolders(c, 'training.verify', ref.baseLocationId, 'training.awaiting_verification', `Training to verify: ${ref.name}`, `${course.name}, completed ${input.completedOn}.`, { trainingRecordId: r!.id });
  }
  return { id: r!.id as number, expiresOn: expires, status: verifyNow ? 'verified' : 'awaiting_verification' };
}

export async function verifyTrainingRecord(c: pg.PoolClient, u: CurrentUser, id: number, input: { verified: boolean; note?: string; expiresOn?: string | null }) {
  const r = await one(c, `SELECT tr.*, tc.name AS course_name, tc.renewal_months FROM training_record tr JOIN training_course tc ON tc.id=tr.course_id WHERE tr.id=$1 FOR UPDATE OF tr`, [id]);
  if (!r) throw new HttpError(404, 'Training record not found.');
  const ref = await requireOnEmployee(c, u, 'training.verify', r.employee_id, 'any');
  if (r.employee_id === u.employeeId) throw new HttpError(403, 'Someone else must verify your own training.');
  if (r.status !== 'awaiting_verification') throw new HttpError(409, 'This record has already been checked.');
  if (!input.verified && !input.note?.trim()) throw new HttpError(400, 'Say why the evidence is not accepted.');
  if (r.certificate_document_id == null && input.verified && !input.note?.trim()) throw new HttpError(400, 'There is no certificate attached: note what evidence you checked.');
  const expires = r.renewal_months ? r.expires_on : (input.expiresOn !== undefined ? input.expiresOn : r.expires_on);
  await c.query(`UPDATE training_record SET status=$2, verified_by=$3, verified_by_name=$4, verified_at=now(), verification_note=$5, expires_on=$6 WHERE id=$1`,
    [id, input.verified ? 'verified' : 'rejected', u.id, u.displayName, input.note?.trim() || null, expires]);
  await audit(c, u, { action: input.verified ? 'training.verified' : 'training.rejected', entityType: 'employee', entityId: r.employee_id, locationId: ref.baseLocationId,
    summary: `${r.course_name} for ${ref.name} ${input.verified ? 'verified' : 'not accepted'}`, reason: input.note?.trim() || null });
  await notifyEmployee(c, r.employee_id, 'training.checked', input.verified ? `${r.course_name}: verified` : `${r.course_name}: evidence not accepted`, input.note?.trim() || '', { trainingRecordId: id });
  return { ok: true };
}

export async function assessCompetency(c: pg.PoolClient, u: CurrentUser, input: { employeeId: number; competencyId: number; assessedOn: string; outcome: 'competent' | 'not_yet_competent'; reviewDue?: string | null; notes?: string }) {
  const ref = await requireOnEmployee(c, u, 'competency.assess', input.employeeId, 'any');
  if (input.employeeId === u.employeeId) throw new HttpError(403, 'Someone else must assess your competency.');
  const comp = await one(c, `SELECT * FROM competency WHERE id=$1 AND active`, [input.competencyId]);
  if (!comp) throw new HttpError(400, 'Choose a competency.');
  if (input.assessedOn > londonDate(now())) throw new HttpError(400, 'The assessment date cannot be in the future.');
  if (input.reviewDue && input.reviewDue <= input.assessedOn) throw new HttpError(400, 'The review date must be after the assessment.');
  if (input.outcome === 'not_yet_competent' && !input.notes?.trim()) throw new HttpError(400, 'Note what still needs to be achieved.');
  const r = await one(c, `INSERT INTO competency_assessment (employee_id, competency_id, assessed_on, assessor_id, assessor_name, outcome, review_due, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [input.employeeId, comp.id, input.assessedOn, u.id, u.displayName, input.outcome, input.reviewDue || null, input.notes?.trim() ?? '']);
  await audit(c, u, { action: 'competency.assessed', entityType: 'employee', entityId: input.employeeId, locationId: ref.baseLocationId,
    summary: `${comp.name} assessed for ${ref.name}: ${input.outcome === 'competent' ? 'competent' : 'not yet competent'}${input.reviewDue ? `, review by ${input.reviewDue}` : ''}` });
  await notifyEmployee(c, input.employeeId, 'competency.assessed', `${comp.name}: ${input.outcome === 'competent' ? 'assessed as competent' : 'not yet competent'}`, input.notes?.trim() || '', { assessmentId: r!.id });
  return { id: r!.id as number };
}

// ---------------------------------------------------------------------------------------------- views

async function stateFor(db: Db, employeeIds: number[], date: string) {
  const settings = await loadSettings(db);
  const records = await q(db, `SELECT employee_id, course_id, status, completed_on, expires_on FROM training_record WHERE employee_id = ANY($1)`, [employeeIds]);
  const assessments = await q(db, `SELECT employee_id, competency_id, outcome, assessed_on, review_due FROM competency_assessment WHERE employee_id = ANY($1)`, [employeeIds]);
  return {
    warnDays: settings.trainingExpiryWarningDays,
    course: (emp: number, course: number) => trainingState(records.filter((r) => r.employee_id === emp && r.course_id === course), date, settings.trainingExpiryWarningDays),
    competency: (emp: number, comp: number) => competencyState(assessments.filter((a) => a.employee_id === emp && a.competency_id === comp), date),
  };
}

export interface MatrixCell { courseId: number; level: string | null; state: string; expiresOn: string | null; completedOn: string | null }
export interface CompetencyCell { competencyId: number; required: boolean; state: string; assessedOn: string | null; reviewDue: string | null }
export interface MatrixRow { id: number; name: string; job_role_id: number; job_title: string; training_group: string | null; department: string; base_home: string; base_location_id: number; cells: MatrixCell[]; competencies: CompetencyCell[] }

/** The matrix: people down the side, courses across, one state per cell. Required-but-missing always shows. */
export async function trainingMatrix(db: Db, u: CurrentUser, input: { locationId?: number | null; jobRoleId?: number | null; departmentId?: number | null }) {
  const scope = scopeOf(u, 'training.view');
  if (input.locationId && !can(u, 'training.view', input.locationId)) throw new HttpError(403, 'You do not have permission to do this.');
  const today = londonDate(now());
  const employees = await q(db, `SELECT e.id, e.first_name || ' ' || e.last_name AS name, jr.id AS job_role_id, jr.name AS job_title, jr.training_group, d.name AS department, bl.name AS base_home, e.base_location_id
      FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN department d ON d.id=jr.department_id JOIN location bl ON bl.id=e.base_location_id
      WHERE e.employment_status <> 'left' AND ($1::int[] IS NULL OR e.base_location_id = ANY($1)) AND ($2::int IS NULL OR e.base_location_id=$2) AND ($3::int IS NULL OR jr.id=$3) AND ($4::int IS NULL OR d.id=$4)
      ORDER BY bl.sort_order, jr.sort_order, e.last_name`, [scope, input.locationId ?? null, input.jobRoleId ?? null, input.departmentId ?? null]);
  const courses = await q(db, `SELECT id, code, name, category, renewal_months, renewal_confirmed, is_example, duty_tag, duration_minutes, source_note FROM training_course WHERE active ORDER BY sort_order, name`);
  const reqs = await q(db, `SELECT course_id, job_role_id, level FROM training_requirement WHERE ended_at IS NULL`);
  const comps = await q(db, `SELECT id, code, name, duty_tag, is_example FROM competency WHERE active ORDER BY sort_order, name`);
  const compReqs = await q(db, `SELECT competency_id, job_role_id FROM competency_requirement WHERE ended_at IS NULL`);
  const st = await stateFor(db, employees.map((e) => e.id), today);
  const rows: MatrixRow[] = employees.map((e) => ({
    ...(e as any),
    cells: courses.map((c) => {
      const level = reqs.find((r) => r.course_id === c.id && r.job_role_id === e.job_role_id)?.level ?? null;
      const s = st.course(e.id, c.id);
      return { courseId: c.id, level, ...s, state: !level && s.state === 'missing' ? 'not_required' : s.state };
    }),
    competencies: comps.map((c) => {
      const required = compReqs.some((r) => r.competency_id === c.id && r.job_role_id === e.job_role_id);
      const s = st.competency(e.id, c.id);
      return { competencyId: c.id, required, ...s, state: !required && s.state === 'not_assessed' ? 'not_required' : s.state };
    }),
  }));
  const required = rows.flatMap((r) => r.cells.filter((c) => c.level === 'required'));
  const summary = {
    required: required.length,
    valid: required.filter((c) => c.state === 'valid').length,
    dueSoon: required.filter((c) => c.state === 'due_soon').length,
    expired: required.filter((c) => c.state === 'expired').length,
    missing: required.filter((c) => c.state === 'missing' || c.state === 'rejected').length,
    awaiting: required.filter((c) => c.state === 'awaiting_verification').length,
  };
  return { date: today, warnDays: st.warnDays, courses, competencies: comps, rows, summary,
    compliancePercent: summary.required ? Math.round(((summary.valid + summary.dueSoon) / summary.required) * 100) : null };
}

/** Compliance by home and course, and the list of gaps, for HR and Quality. */
export async function trainingReport(db: Db, u: CurrentUser, input: { locationId?: number | null }) {
  const m = await trainingMatrix(db, u, input);
  const byCourse = m.courses.map((c, i) => {
    const cells = m.rows.map((r) => r.cells[i]).filter((x) => x.level === 'required');
    const ok = cells.filter((x) => x.state === 'valid' || x.state === 'due_soon').length;
    return { course: c.name, renewal: c.renewal_months ? `${c.renewal_months} months` : 'Not set', required: cells.length, ok,
      dueSoon: cells.filter((x) => x.state === 'due_soon').length, expired: cells.filter((x) => x.state === 'expired').length,
      missing: cells.filter((x) => x.state === 'missing' || x.state === 'rejected').length, awaiting: cells.filter((x) => x.state === 'awaiting_verification').length,
      percent: cells.length ? Math.round((ok / cells.length) * 100) : null };
  });
  const homes = [...new Set(m.rows.map((r) => r.base_home))];
  const byHome = homes.map((h) => {
    const cells = m.rows.filter((r) => r.base_home === h).flatMap((r) => r.cells.filter((x) => x.level === 'required'));
    const ok = cells.filter((x) => x.state === 'valid' || x.state === 'due_soon').length;
    return { home: h, required: cells.length, ok, percent: cells.length ? Math.round((ok / cells.length) * 100) : null };
  });
  const gaps = m.rows.flatMap((r) => r.cells.filter((x) => x.level === 'required' && !['valid', 'due_soon'].includes(x.state)).map((x) => ({
    employeeId: r.id, employee: r.name, home: r.base_home, jobTitle: r.job_title, course: m.courses.find((c) => c.id === x.courseId)!.name, state: x.state, expiresOn: x.expiresOn })));
  const dueSoon = m.rows.flatMap((r) => r.cells.filter((x) => x.state === 'due_soon').map((x) => ({ employee: r.name, home: r.base_home, course: m.courses.find((c) => c.id === x.courseId)!.name, expiresOn: x.expiresOn })));
  const competencyGaps = m.rows.flatMap((r) => r.competencies.filter((x) => x.required && x.state !== 'competent').map((x) => ({
    employee: r.name, home: r.base_home, competency: m.competencies.find((c) => c.id === x.competencyId)!.name, state: x.state })));
  return { date: m.date, summary: m.summary, compliancePercent: m.compliancePercent, byCourse, byHome, gaps, dueSoon, competencyGaps,
    renewalNotSet: m.courses.filter((c) => !c.renewal_months).map((c) => c.name) };
}

export async function verificationQueue(db: Db, u: CurrentUser) {
  const scope = scopeOf(u, 'training.verify');
  return q(db, `SELECT tr.id, tr.employee_id, e.first_name || ' ' || e.last_name AS employee, bl.name AS base_home, tc.name AS course, tc.renewal_months, tr.completed_on, tr.expires_on, tr.provider,
        tr.certificate_document_id, tr.submitted_via, tr.submitted_at, ua.display_name AS submitted_by
      FROM training_record tr JOIN employee e ON e.id=tr.employee_id JOIN location bl ON bl.id=e.base_location_id JOIN training_course tc ON tc.id=tr.course_id LEFT JOIN user_account ua ON ua.id=tr.submitted_by
      WHERE tr.status='awaiting_verification' AND ($1::int[] IS NULL OR e.base_location_id = ANY($1)) ORDER BY tr.submitted_at`, [scope]);
}

/** One person's training and competencies (profile tab and Staff App). */
export async function employeeTraining(db: Db, employeeId: number) {
  const e = await one(db, `SELECT job_role_id FROM employee WHERE id=$1`, [employeeId]);
  if (!e) throw new HttpError(404, 'Employee not found.');
  const today = londonDate(now());
  const st = await stateFor(db, [employeeId], today);
  const courses = await q(db, `SELECT c.id, c.name, c.category, c.renewal_months, c.duration_minutes, c.evidence_required, c.duty_tag, c.is_example, r.level
      FROM training_course c LEFT JOIN training_requirement r ON r.course_id=c.id AND r.job_role_id=$1 AND r.ended_at IS NULL WHERE c.active ORDER BY (r.level IS NULL), r.level, c.sort_order, c.name`, [e.job_role_id]);
  const records = await q(db, `SELECT tr.id, tr.course_id, tc.name AS course, tr.completed_on, tr.expires_on, tr.provider, tr.status, tr.submitted_via, tr.submitted_at, tr.verified_by_name, tr.verified_at, tr.verification_note, tr.certificate_document_id
      FROM training_record tr JOIN training_course tc ON tc.id=tr.course_id WHERE tr.employee_id=$1 ORDER BY tr.completed_on DESC, tr.id DESC`, [employeeId]);
  const comps = await q(db, `SELECT c.id, c.name, c.description, c.duty_tag, EXISTS (SELECT 1 FROM competency_requirement r WHERE r.competency_id=c.id AND r.job_role_id=$1 AND r.ended_at IS NULL) AS required
      FROM competency c WHERE c.active ORDER BY c.sort_order`, [e.job_role_id]);
  const assessments = await q(db, `SELECT a.id, a.competency_id, c.name AS competency, a.assessed_on, a.assessor_name, a.outcome, a.review_due, a.notes FROM competency_assessment a JOIN competency c ON c.id=a.competency_id
      WHERE a.employee_id=$1 ORDER BY a.assessed_on DESC, a.id DESC`, [employeeId]);
  return {
    date: today, warnDays: st.warnDays,
    courses: courses.map((c) => { const s = st.course(employeeId, c.id); return { ...c, ...s, state: !c.level && s.state === 'missing' ? 'not_required' : s.state }; }),
    records,
    competencies: comps.map((c) => { const s = st.competency(employeeId, c.id); return { ...c, ...s, state: !c.required && s.state === 'not_assessed' ? 'not_required' : s.state }; }),
    assessments,
  };
}

/**
 * For the rota: duties a person cannot be shown as covered for on a date, because a course or competency
 * linked to that duty is not valid. Used by the allocation checks.
 */
export async function dutyGaps(db: Db, employeeIds: number[], date: string) {
  const out = new Map<number, { duty: string; what: string }[]>();
  if (!employeeIds.length) return out;
  const courses = await q(db, `SELECT id, name, duty_tag FROM training_course WHERE active AND duty_tag IS NOT NULL`);
  const comps = await q(db, `SELECT id, name, duty_tag FROM competency WHERE active AND duty_tag IS NOT NULL`);
  if (!courses.length && !comps.length) return out;
  const st = await stateFor(db, employeeIds, date);
  for (const id of employeeIds) {
    const gaps: { duty: string; what: string }[] = [];
    for (const c of courses) {
      const s = st.course(id, c.id).state;
      if (s !== 'valid' && s !== 'due_soon') gaps.push({ duty: c.duty_tag, what: `${c.name} (${STATE_LABEL[s as TrainingState].toLowerCase()})` });
    }
    for (const c of comps) {
      const s = st.competency(id, c.id).state;
      if (s !== 'competent') gaps.push({ duty: c.duty_tag, what: `${c.name} competency (${s.replace(/_/g, ' ')})` });
    }
    out.set(id, gaps);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------- tracker and costs

export interface TrackerItem { employeeId: number; employee: string; home: string; jobTitle: string; courseId: number; course: string; category: string; state: string;
  dueOn: string; overdue: boolean; minutes: number | null; hourlyRate: number | null; cost: number | null }

/** Months from a date, as YYYY-MM keys (pure). */
export function monthKeys(from: string, months: number) {
  const [y, m] = from.split('-').map(Number);
  return Array.from({ length: months }, (_, i) => { const t = new Date(Date.UTC(y, m - 1 + i, 1)); return t.toISOString().slice(0, 7); });
}

/** Cost of paid training time: rate x minutes. Null when either is unknown (pure). */
export function trainingCost(minutes: number | null, hourlyRate: number | null) {
  if (minutes == null || hourlyRate == null) return null;
  return Math.round(hourlyRate * minutes / 60 * 100) / 100;
}

/**
 * The training tracker: every required course that is overdue now (missing, expired, rejected), waiting for a
 * certificate check, or falling due within the horizon, with course time and (with training.cost) estimated cost.
 */
export async function trainingTracker(db: Db, u: CurrentUser, input: { locationId?: number | null; jobRoleId?: number | null; months?: number }) {
  const months = Math.min(Math.max(input.months ?? 12, 1), 36);
  const m = await trainingMatrix(db, u, input);
  const showCost = can(u, 'training.cost');
  const rates = new Map((await q(db, `SELECT jr.id, tr.hourly_rate FROM job_role jr LEFT JOIN training_rate tr ON tr.code=jr.training_rate_code`)).map((r) => [r.id, r.hourly_rate == null ? null : Number(r.hourly_rate)]));
  // The horizon runs to the end of the last month shown (this month counts as the first)
  const horizonEnd = addMonths(`${m.date.slice(0, 7)}-01`, months);
  const courses = new Map(m.courses.map((c) => [c.id, c]));
  const items: TrackerItem[] = [];
  for (const r of m.rows) {
    for (const cell of r.cells) {
      if (cell.level !== 'required') continue;
      const course = courses.get(cell.courseId)!;
      let dueOn: string | null = null;
      if (['missing', 'rejected'].includes(cell.state)) dueOn = m.date;
      else if (cell.state === 'awaiting_verification') dueOn = m.date;
      else if (cell.expiresOn && cell.expiresOn < horizonEnd) dueOn = cell.expiresOn;
      if (!dueOn) continue;
      const overdue = ['missing', 'rejected', 'expired'].includes(cell.state);
      const rate = rates.get(r.job_role_id) ?? null;
      items.push({ employeeId: r.id, employee: r.name, home: r.base_home, jobTitle: r.job_title, courseId: course.id, course: course.name, category: course.category,
        state: cell.state, dueOn, overdue, minutes: course.duration_minutes, hourlyRate: showCost ? rate : null, cost: showCost ? trainingCost(course.duration_minutes, rate) : null });
    }
  }
  items.sort((a, b) => (a.overdue === b.overdue ? (a.dueOn < b.dueOn ? -1 : a.dueOn > b.dueOn ? 1 : a.employee.localeCompare(b.employee)) : a.overdue ? -1 : 1));
  const sum = (xs: TrackerItem[]) => ({
    count: xs.length,
    minutes: xs.reduce((t, x) => t + (x.minutes ?? 0), 0),
    noLength: xs.filter((x) => x.minutes == null).length,
    cost: showCost ? Math.round(xs.reduce((t, x) => t + (x.cost ?? 0), 0) * 100) / 100 : null,
    noCost: showCost ? xs.filter((x) => x.cost == null).length : null,
  });
  const todo = items.filter((x) => x.state !== 'awaiting_verification');
  const now_ = todo.filter((x) => x.overdue);
  const in30 = todo.filter((x) => !x.overdue && x.dueOn <= addDays(m.date, 30));
  const keys = monthKeys(m.date, months);
  const byMonth = [{ month: 'overdue', ...sum(now_) }, ...keys.map((k) => ({ month: k, ...sum(todo.filter((x) => !x.overdue && x.dueOn.slice(0, 7) === k)) }))];
  const homes = [...new Set(m.rows.map((r) => r.base_home))];
  const byHome = homes.map((h) => ({ home: h, overdue: sum(now_.filter((x) => x.home === h)), upcoming: sum(todo.filter((x) => !x.overdue && x.home === h)) }));
  const byCourse = m.courses.map((c) => ({ courseId: c.id, course: c.name, minutes: c.duration_minutes, renewalMonths: c.renewal_months,
    overdue: now_.filter((x) => x.courseId === c.id).length, upcoming: todo.filter((x) => !x.overdue && x.courseId === c.id).length,
    cost: showCost ? Math.round(todo.filter((x) => x.courseId === c.id).reduce((t, x) => t + (x.cost ?? 0), 0) * 100) / 100 : null }))
    .filter((c) => c.overdue + c.upcoming > 0);
  return { date: m.date, months, horizonEnd, showCost, compliancePercent: m.compliancePercent, summary: m.summary,
    totals: { overdue: sum(now_), next30: sum(in30), horizon: sum(todo.filter((x) => !x.overdue)), awaiting: items.filter((x) => x.state === 'awaiting_verification').length },
    byMonth, byHome, byCourse, items };
}

export async function trainingRates(db: Db, u: CurrentUser) {
  requirePerm(u, 'training.cost');
  return {
    rates: (await q(db, `SELECT code, name, hourly_rate, source, updated_at, (SELECT display_name FROM user_account WHERE id=updated_by) AS updated_by_name FROM training_rate ORDER BY sort_order, name`))
      .map((r) => ({ ...r, hourly_rate: r.hourly_rate == null ? null : Number(r.hourly_rate) })),
    jobRoles: await q(db, `SELECT jr.id, jr.name, jr.training_group, jr.training_rate_code FROM job_role jr ORDER BY jr.sort_order`),
  };
}

export async function saveTrainingRate(c: pg.PoolClient, u: CurrentUser, code: string, input: { hourlyRate: number | null; reason: string }) {
  requirePerm(u, 'training.cost');
  requirePerm(u, 'training.manage');
  const before = await one(c, `SELECT * FROM training_rate WHERE code=$1 FOR UPDATE`, [code]);
  if (!before) throw new HttpError(404, 'Rate not found.');
  if (!input.reason.trim()) throw new HttpError(400, 'Say why the rate is changing.');
  await c.query(`UPDATE training_rate SET hourly_rate=$2, updated_by=$3, updated_at=now() WHERE code=$1`, [code, input.hourlyRate, u.id]);
  await audit(c, u, { action: 'training.rate_changed', entityType: 'training_rate', entityId: code, summary: `Training cost rate "${before.name}" changed`,
    before: { hourlyRate: before.hourly_rate == null ? null : Number(before.hourly_rate) }, after: { hourlyRate: input.hourlyRate }, reason: input.reason.trim() });
  return { ok: true };
}

export async function setJobRoleRate(c: pg.PoolClient, u: CurrentUser, jobRoleId: number, input: { rateCode: string | null; reason: string }) {
  requirePerm(u, 'training.cost');
  requirePerm(u, 'training.manage');
  const jr = await one(c, `SELECT name, training_rate_code FROM job_role WHERE id=$1`, [jobRoleId]);
  if (!jr) throw new HttpError(404, 'Job role not found.');
  if (input.rateCode && !(await one(c, `SELECT 1 FROM training_rate WHERE code=$1`, [input.rateCode]))) throw new HttpError(400, 'Choose a rate.');
  await c.query(`UPDATE job_role SET training_rate_code=$2 WHERE id=$1`, [jobRoleId, input.rateCode]);
  await audit(c, u, { action: 'training.role_rate_set', entityType: 'job_role', entityId: jobRoleId, summary: `Training cost rate for ${jr.name}: ${input.rateCode ?? 'none'}`,
    before: { rateCode: jr.training_rate_code }, after: { rateCode: input.rateCode }, reason: input.reason.trim() || null });
  return { ok: true };
}
