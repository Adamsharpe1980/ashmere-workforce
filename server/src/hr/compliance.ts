/**
 * Staff compliance records: DBS, right to work, references, registrations and any other check Ashmere adds.
 *
 * Check types and which job roles need them are examples until Ashmere confirms them. No recheck interval is assumed:
 * HR enters a "review due" date and, where the document has one, an expiry date. References, certificate numbers,
 * share codes, HR notes and scanned documents are visible to people with compliance.manage only (HR). Managers and
 * the training lead (compliance.view) see whether each check is in place, never the detail. Staff see their own status.
 */
import type pg from 'pg';
import type { Db } from '../db/pool.ts';
import { one, q } from '../db/pool.ts';
import { can, HttpError, requirePerm, scopeFor, type CurrentUser } from '../auth/permissions.ts';
import { audit } from '../lib/audit.ts';
import { now } from '../lib/clock.ts';
import { loadSettings } from '../lib/settings.ts';
import { addDays, londonDate } from '../lib/time.ts';
import { notifyPermissionHolders } from '../lib/notify.ts';
import { canOnEmployee, requireOnEmployee } from '../people/access.ts';
import { storeDocument } from '../people/documents.ts';

export type ComplianceState = 'in_place' | 'due_soon' | 'review_overdue' | 'expired' | 'pending' | 'needs_hr_review' | 'missing';
export const COMPLIANCE_LABEL: Record<ComplianceState, string> = {
  in_place: 'In place', due_soon: 'Recheck due soon', review_overdue: 'Recheck overdue', expired: 'Expired', pending: 'Pending', needs_hr_review: 'Needs HR review', missing: 'Missing',
};
/** States that mean the check is not in place, for the rota and the new starter checklist. */
export const GAP_STATES: ComplianceState[] = ['missing', 'expired', 'pending', 'needs_hr_review'];

export interface CheckLite { outcome: string; expires_on: string | null; review_due: string | null; checked_on: string }

/** Pure: the state of one person's check of one type on a date, from the current record (if any). */
export function complianceState(current: CheckLite | null | undefined, date: string, soonDays: number): ComplianceState {
  if (!current) return 'missing';
  if (current.outcome === 'pending') return 'pending';
  if (current.outcome === 'needs_hr_review') return 'needs_hr_review';
  if (current.expires_on && current.expires_on < date) return 'expired';
  if (current.review_due && current.review_due < date) return 'review_overdue';
  const soon = addDays(date, soonDays);
  if ((current.expires_on && current.expires_on <= soon) || (current.review_due && current.review_due <= soon)) return 'due_soon';
  return 'in_place';
}

function scopeOf(u: CurrentUser, perm: string) {
  const s = scopeFor(u, perm);
  if (s !== 'all' && !s.length) throw new HttpError(403, 'You do not have permission to do this.');
  return s === 'all' ? null : s;
}

// ---------------------------------------------------------------------------------------------- set-up

export async function complianceCatalogue(db: Db) {
  return {
    types: await q(db, `SELECT t.*, COALESCE((SELECT json_agg(json_build_object('jobRoleId', r.job_role_id, 'jobRole', jr.name, 'isExample', r.is_example) ORDER BY jr.sort_order)
        FROM compliance_requirement r JOIN job_role jr ON jr.id=r.job_role_id WHERE r.type_code=t.code AND r.ended_at IS NULL), '[]') AS requirements
      FROM compliance_type t ORDER BY t.active DESC, t.sort_order, t.name`),
    jobRoles: await q(db, `SELECT jr.id, jr.name, d.name AS department FROM job_role jr JOIN department d ON d.id=jr.department_id ORDER BY jr.sort_order`),
  };
}

export async function saveComplianceType(c: pg.PoolClient, u: CurrentUser, code: string | null, input: { name: string; description?: string; hasReference: boolean; active?: boolean; jobRoleIds: number[]; reason?: string; approveExample?: boolean }) {
  requirePerm(u, 'compliance.manage');
  let typeCode = code;
  if (code) {
    const prev = await one(c, `SELECT is_example FROM compliance_type WHERE code=$1`, [code]);
    if (!prev) throw new HttpError(404, 'Check type not found.');
    // Editing keeps the Example mark: only an explicit approval removes it (from the type and its role requirements)
    await c.query(`UPDATE compliance_type SET name=$2, description=$3, has_reference=$4, active=$5, is_example=is_example AND NOT $6 WHERE code=$1`, [code, input.name.trim(), input.description?.trim() ?? '', input.hasReference, input.active ?? true, !!input.approveExample]);
    if (prev.is_example && input.approveExample) {
      await c.query(`UPDATE compliance_requirement SET is_example=false WHERE type_code=$1 AND ended_at IS NULL`, [code]);
      await audit(c, u, { action: 'example.approved', entityType: 'compliance_type', entityId: code, summary: `Check "${input.name.trim()}" and the roles that need it marked as approved by Ashmere (no longer an example)` });
    }
  } else {
    typeCode = input.name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30);
    if (!typeCode) throw new HttpError(400, 'Enter a name.');
    if (await one(c, `SELECT 1 FROM compliance_type WHERE code=$1`, [typeCode])) throw new HttpError(409, 'A check with that name already exists.');
    await c.query(`INSERT INTO compliance_type (code, name, description, has_reference, is_example, sort_order) VALUES ($1,$2,$3,$4,false,(SELECT COALESCE(max(sort_order),0)+1 FROM compliance_type))`,
      [typeCode, input.name.trim(), input.description?.trim() ?? '', input.hasReference]);
  }
  const before = (await q(c, `SELECT job_role_id FROM compliance_requirement WHERE type_code=$1 AND ended_at IS NULL`, [typeCode])).map((r) => r.job_role_id as number);
  await c.query(`UPDATE compliance_requirement SET ended_at=now() WHERE type_code=$1 AND ended_at IS NULL AND NOT (job_role_id = ANY($2))`, [typeCode, input.jobRoleIds]);
  for (const j of input.jobRoleIds) {
    await c.query(`INSERT INTO compliance_requirement (type_code, job_role_id, is_example) SELECT $1,$2,(SELECT is_example FROM compliance_type WHERE code=$1) WHERE NOT EXISTS (SELECT 1 FROM compliance_requirement WHERE type_code=$1 AND job_role_id=$2 AND ended_at IS NULL)`, [typeCode, j]);
  }
  await audit(c, u, { action: code ? 'compliance.type_changed' : 'compliance.type_added', entityType: 'compliance_type', entityId: typeCode,
    summary: `Check "${input.name.trim()}" ${code ? 'changed' : 'added'}: needed for ${input.jobRoleIds.length} job role(s)`, before: { jobRoleIds: before }, after: { jobRoleIds: input.jobRoleIds, active: input.active ?? true }, reason: input.reason?.trim() || null });
  return { code: typeCode };
}

// ---------------------------------------------------------------------------------------------- status

async function stateFor(db: Db, employeeIds: number[], date: string, soonDays: number) {
  const recs = await q(db, `SELECT employee_id, type_code, outcome, expires_on, review_due, checked_on FROM compliance_record WHERE employee_id = ANY($1) AND status='current'`, [employeeIds]);
  return (employeeId: number, type: string) => {
    const r = recs.find((x) => x.employee_id === employeeId && x.type_code === type);
    return { state: complianceState(r, date, soonDays), checkedOn: r?.checked_on ?? null, expiresOn: r?.expires_on ?? null, reviewDue: r?.review_due ?? null };
  };
}

export async function complianceMatrix(db: Db, u: CurrentUser, input: { locationId?: number | null; jobRoleId?: number | null }) {
  const scope = scopeOf(u, 'compliance.view');
  if (input.locationId && !can(u, 'compliance.view', input.locationId)) throw new HttpError(403, 'You do not have permission to do this.');
  const s = await loadSettings(db);
  const today = londonDate(now());
  const employees = await q(db, `SELECT e.id, e.first_name || ' ' || e.last_name AS name, jr.id AS job_role_id, jr.name AS job_title, bl.name AS base_home, e.employment_status, e.start_date
      FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN location bl ON bl.id=e.base_location_id
      WHERE e.employment_status <> 'left' AND ($1::int[] IS NULL OR e.base_location_id = ANY($1)) AND ($2::int IS NULL OR e.base_location_id=$2) AND ($3::int IS NULL OR jr.id=$3)
      ORDER BY bl.sort_order, jr.sort_order, e.last_name`, [scope, input.locationId ?? null, input.jobRoleId ?? null]);
  const types = await q(db, `SELECT code, name, is_example FROM compliance_type WHERE active ORDER BY sort_order, name`);
  const reqs = await q(db, `SELECT type_code, job_role_id FROM compliance_requirement WHERE ended_at IS NULL`);
  const st = await stateFor(db, employees.map((e) => e.id), today, s.reviewsDueSoonDays);
  type Cell = { typeCode: string; required: boolean; state: string; checkedOn: string | null; expiresOn: string | null; reviewDue: string | null };
  const rows: (Record<string, any> & { cells: Cell[] })[] = employees.map((e) => ({
    ...(e as any),
    cells: types.map((t): Cell => {
      const required = reqs.some((r) => r.type_code === t.code && r.job_role_id === e.job_role_id);
      const x = st(e.id, t.code);
      return { typeCode: t.code, required, ...x, state: !required && x.state === 'missing' ? 'not_required' : x.state };
    }),
  }));
  const req = rows.flatMap((r) => r.cells.filter((c) => c.required));
  return {
    today, types, rows,
    summary: {
      required: req.length,
      inPlace: req.filter((c) => c.state === 'in_place' || c.state === 'due_soon').length,
      dueSoon: req.filter((c) => c.state === 'due_soon').length,
      reviewOverdue: req.filter((c) => c.state === 'review_overdue').length,
      gaps: req.filter((c) => GAP_STATES.includes(c.state as ComplianceState)).length,
    },
    canManage: can(u, 'compliance.manage'),
  };
}

/** One person's checks. Detail (reference, HR notes, document, history) only for compliance.manage. */
export async function employeeCompliance(db: Db, u: CurrentUser, employeeId: number) {
  const ref = await requireOnEmployee(db, u, 'compliance.view', employeeId, 'any');
  const hr = canOnEmployee(u, 'compliance.manage', ref);
  const s = await loadSettings(db);
  const today = londonDate(now());
  const emp = await one(db, `SELECT job_role_id FROM employee WHERE id=$1`, [employeeId]);
  const types = await q(db, `SELECT t.code, t.name, t.description, t.has_reference, t.is_example,
      EXISTS (SELECT 1 FROM compliance_requirement r WHERE r.type_code=t.code AND r.job_role_id=$1 AND r.ended_at IS NULL) AS required
      FROM compliance_type t WHERE t.active ORDER BY t.sort_order, t.name`, [emp!.job_role_id]);
  const recs = await q(db, `SELECT r.*, d.title AS document_title FROM compliance_record r LEFT JOIN employee_document d ON d.id=r.document_id AND d.removed_at IS NULL
      WHERE r.employee_id=$1 ORDER BY r.checked_on DESC, r.id DESC`, [employeeId]);
  return {
    canManage: hr && u.employeeId !== employeeId,
    showsDetail: hr,
    checks: types.map((t) => {
      const cur = recs.find((r) => r.type_code === t.code && r.status === 'current');
      const state = complianceState(cur, today, s.reviewsDueSoonDays);
      const base = { code: t.code, name: t.name, description: t.description, hasReference: t.has_reference, isExample: t.is_example, required: t.required,
        state: !t.required && state === 'missing' ? 'not_required' : state, checkedOn: cur?.checked_on ?? null, expiresOn: cur?.expires_on ?? null, reviewDue: cur?.review_due ?? null, checkedBy: cur?.checked_by_name ?? null };
      if (!hr) return base;
      return { ...base, current: cur ? { id: cur.id, reference: cur.reference, hrNotes: cur.hr_notes, outcome: cur.outcome, documentId: cur.document_id, documentTitle: cur.document_title } : null,
        history: recs.filter((r) => r.type_code === t.code && r.status !== 'current').map((r) => ({ id: r.id, checkedOn: r.checked_on, outcome: r.outcome, status: r.status, checkedBy: r.checked_by_name, reference: r.reference })) };
    }),
  };
}

// ---------------------------------------------------------------------------------------------- recording

const DOC_CATEGORY: Record<string, string> = { DBS: 'DBS', RTW: 'IDENTITY' };

export async function recordCheck(c: pg.PoolClient, u: CurrentUser, input: { employeeId: number; typeCode: string; checkedOn: string; expiresOn?: string | null; reviewDue?: string | null;
  reference?: string; hrNotes?: string; outcome: 'satisfactory' | 'pending' | 'needs_hr_review'; document?: { fileName: string; contentBase64: string } | null }) {
  const ref = await requireOnEmployee(c, u, 'compliance.manage', input.employeeId, 'any');
  if (input.employeeId === u.employeeId) throw new HttpError(403, 'Someone else must record your own checks.');
  const type = await one(c, `SELECT * FROM compliance_type WHERE code=$1 AND active`, [input.typeCode]);
  if (!type) throw new HttpError(400, 'Choose a check.');
  if (input.checkedOn > londonDate(now())) throw new HttpError(400, 'The check date cannot be in the future.');
  if (input.reviewDue && input.reviewDue <= input.checkedOn) throw new HttpError(400, 'The recheck date must be after the check.');
  if (input.expiresOn && input.expiresOn <= input.checkedOn) throw new HttpError(400, 'The expiry must be after the check.');
  if (input.outcome === 'needs_hr_review' && !input.hrNotes?.trim()) throw new HttpError(400, 'Note what needs HR review.');
  let docId: number | null = null;
  if (input.document) {
    docId = (await storeDocument(c, u, input.employeeId, { category: DOC_CATEGORY[type.code] ?? 'OTHER', title: `${type.name} (${input.checkedOn})`, fileName: input.document.fileName, contentBase64: input.document.contentBase64, access: 'hr', expiresOn: input.expiresOn ?? null }, { notify: false })).id;
  }
  const prev = await one(c, `SELECT id, checked_on, outcome FROM compliance_record WHERE employee_id=$1 AND type_code=$2 AND status='current'`, [input.employeeId, type.code]);
  if (prev) await c.query(`UPDATE compliance_record SET status='superseded' WHERE id=$1`, [prev.id]);
  const r = await one(c, `INSERT INTO compliance_record (employee_id, type_code, checked_on, expires_on, review_due, reference, hr_notes, outcome, document_id, checked_by, checked_by_name)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [input.employeeId, type.code, input.checkedOn, input.expiresOn || null, input.reviewDue || null, input.reference?.trim() ?? '', input.hrNotes?.trim() ?? '', input.outcome, docId, u.id, u.displayName]);
  // The audit trail says what happened, never the reference or notes
  await audit(c, u, { action: 'compliance.recorded', entityType: 'employee', entityId: input.employeeId, locationId: ref.baseLocationId,
    summary: `${type.name} recorded for ${ref.name}: checked ${input.checkedOn}, ${input.outcome.replace(/_/g, ' ')}${input.reviewDue ? `, recheck by ${input.reviewDue}` : ''}${prev ? ' (replaces the previous record)' : ''}` });
  if (input.outcome !== 'satisfactory') {
    await notifyPermissionHolders(c, 'compliance.view', ref.baseLocationId, 'compliance.not_in_place', `${type.name} not yet in place: ${ref.name}`, `Recorded as ${input.outcome.replace(/_/g, ' ')}.`, { employeeId: input.employeeId }, { homeScopedOnly: true });
  }
  return { id: r!.id as number };
}

export async function withdrawCheck(c: pg.PoolClient, u: CurrentUser, id: number, reason: string) {
  const r = await one(c, `SELECT r.*, t.name AS type_name FROM compliance_record r JOIN compliance_type t ON t.code=r.type_code WHERE r.id=$1 FOR UPDATE OF r`, [id]);
  if (!r) throw new HttpError(404, 'Not found.');
  const ref = await requireOnEmployee(c, u, 'compliance.manage', r.employee_id, 'any');
  if (r.employee_id === u.employeeId) throw new HttpError(403, 'Someone else must change your own checks.');
  if (r.status !== 'current') throw new HttpError(409, 'Only the current record can be withdrawn.');
  await c.query(`UPDATE compliance_record SET status='withdrawn' WHERE id=$1`, [id]);
  await audit(c, u, { action: 'compliance.withdrawn', entityType: 'employee', entityId: r.employee_id, locationId: ref.baseLocationId, summary: `${r.type_name} record of ${r.checked_on} for ${ref.name} withdrawn`, reason });
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------- Staff App and rota

export async function myCompliance(db: Db, employeeId: number) {
  const s = await loadSettings(db);
  const today = londonDate(now());
  const emp = await one(db, `SELECT job_role_id FROM employee WHERE id=$1`, [employeeId]);
  const types = await q(db, `SELECT t.code, t.name FROM compliance_type t WHERE t.active AND EXISTS (SELECT 1 FROM compliance_requirement r WHERE r.type_code=t.code AND r.job_role_id=$1 AND r.ended_at IS NULL) ORDER BY t.sort_order`, [emp!.job_role_id]);
  const st = await stateFor(db, [employeeId], today, s.reviewsDueSoonDays);
  return types.map((t) => { const x = st(employeeId, t.code); return { name: t.name, state: x.state, checkedOn: x.checkedOn, reviewDue: x.reviewDue, expiresOn: x.expiresOn }; });
}

/** Required checks that are not in place on a date, by employee (for the rota and the new starter checklist). */
export async function complianceGaps(db: Db, employeeIds: number[], date: string) {
  const out = new Map<number, string[]>();
  if (!employeeIds.length) return out;
  const emps = await q(db, `SELECT id, job_role_id FROM employee WHERE id = ANY($1)`, [employeeIds]);
  const reqs = await q(db, `SELECT r.type_code, r.job_role_id, t.name FROM compliance_requirement r JOIN compliance_type t ON t.code=r.type_code AND t.active WHERE r.ended_at IS NULL`);
  const st = await stateFor(db, employeeIds, date, 0);
  for (const e of emps) {
    const gaps = reqs.filter((r) => r.job_role_id === e.job_role_id && GAP_STATES.includes(st(e.id, r.type_code).state)).map((r) => r.name as string);
    if (gaps.length) out.set(e.id, gaps);
  }
  return out;
}
