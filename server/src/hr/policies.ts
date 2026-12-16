/**
 * Policies and sign-off.
 *
 * HR (or the training and quality lead) adds a policy, chooses who it applies to (job roles, or everyone), and
 * publishes versions as text or a PDF. Publishing a version that needs sign-off notifies everyone it applies to;
 * they read it and confirm in the Staff App. Progress is shown by home with the list of people still to sign.
 * The prototype only holds fictional example policies; no Ashmere policy text is invented. A sign-off deadline is
 * entered when publishing, never assumed.
 */
import type pg from 'pg';
import type { Db } from '../db/pool.ts';
import { one, q } from '../db/pool.ts';
import { can, HttpError, requirePerm, scopeFor, type CurrentUser } from '../auth/permissions.ts';
import { audit } from '../lib/audit.ts';
import { now } from '../lib/clock.ts';
import { loadSettings } from '../lib/settings.ts';
import { londonDate } from '../lib/time.ts';
import { notifyEmployee } from '../lib/notify.ts';

function scopeOf(u: CurrentUser, perm: string) {
  const s = scopeFor(u, perm);
  if (s !== 'all' && !s.length) throw new HttpError(403, 'You do not have permission to do this.');
  return s === 'all' ? null : s;
}

/** Employees a policy applies to: everyone who has not left, or only the chosen job roles. */
const APPLIES = `e.employment_status <> 'left' AND (NOT EXISTS (SELECT 1 FROM policy_audience pa WHERE pa.policy_id=p.id) OR e.job_role_id IN (SELECT pa.job_role_id FROM policy_audience pa WHERE pa.policy_id=p.id))`;
/** The version currently in force: the latest published one. */
const CURRENT = `(SELECT v.id FROM policy_version v WHERE v.policy_id=p.id AND v.published_at IS NOT NULL ORDER BY v.published_at DESC, v.id DESC LIMIT 1)`;

export async function policyList(db: Db, u: CurrentUser) {
  const scope = scopeOf(u, 'policy.view');
  const today = londonDate(now());
  const rows = await q(db, `SELECT p.*, cv.id AS version_id, cv.version_label, cv.effective_date, cv.requires_signoff, cv.signoff_due, cv.published_at,
      COALESCE((SELECT json_agg(jr.name ORDER BY jr.sort_order) FROM policy_audience pa JOIN job_role jr ON jr.id=pa.job_role_id WHERE pa.policy_id=p.id), '[]') AS audience,
      (SELECT count(*)::int FROM employee e WHERE ${APPLIES} AND ($1::int[] IS NULL OR e.base_location_id = ANY($1))) AS applies_to,
      (SELECT count(*)::int FROM employee e JOIN policy_acknowledgement a ON a.employee_id=e.id AND a.version_id=cv.id WHERE ${APPLIES} AND ($1::int[] IS NULL OR e.base_location_id = ANY($1))) AS signed,
      (SELECT count(*)::int FROM policy_version v WHERE v.policy_id=p.id AND v.published_at IS NULL) AS drafts
    FROM policy p LEFT JOIN policy_version cv ON cv.id = ${CURRENT}
    ORDER BY p.active DESC, p.category, p.title`, [scope]);
  return {
    today, canManage: can(u, 'policy.manage'),
    policies: rows.map((r) => ({ ...r, outstanding: r.version_id && r.requires_signoff ? r.applies_to - r.signed : 0, overdue: !!(r.version_id && r.requires_signoff && r.signoff_due && r.signoff_due < today && r.applies_to > r.signed) })),
    jobRoles: await q(db, `SELECT jr.id, jr.name FROM job_role jr ORDER BY jr.sort_order`),
  };
}

export async function policyDetail(db: Db, u: CurrentUser, id: number, input: { locationId?: number | null } = {}) {
  const scope = scopeOf(u, 'policy.view');
  if (input.locationId && !can(u, 'policy.view', input.locationId)) throw new HttpError(403, 'You do not have permission to do this.');
  const p = await one(db, `SELECT p.*, ${CURRENT} AS current_version_id FROM policy p WHERE p.id=$1`, [id]);
  if (!p) throw new HttpError(404, 'Policy not found.');
  const versions = await q(db, `SELECT v.id, v.version_label, v.effective_date, v.body, v.document_name, v.change_summary, v.requires_signoff, v.signoff_due, v.published_at, v.published_by_name, v.created_at,
      (SELECT count(*)::int FROM policy_acknowledgement a WHERE a.version_id=v.id) AS acknowledgements
      FROM policy_version v WHERE v.policy_id=$1 ORDER BY v.published_at DESC NULLS FIRST, v.id DESC`, [id]);
  const audience = await q(db, `SELECT jr.id, jr.name FROM policy_audience pa JOIN job_role jr ON jr.id=pa.job_role_id WHERE pa.policy_id=$1 ORDER BY jr.sort_order`, [id]);
  const people = p.current_version_id ? await q(db, `SELECT e.id, e.first_name || ' ' || e.last_name AS name, jr.name AS job_title, l.id AS location_id, l.name AS home, a.acknowledged_at
      FROM policy p JOIN employee e ON ${APPLIES} JOIN job_role jr ON jr.id=e.job_role_id JOIN location l ON l.id=e.base_location_id
      LEFT JOIN policy_acknowledgement a ON a.employee_id=e.id AND a.version_id=$2
      WHERE p.id=$1 AND ($3::int[] IS NULL OR e.base_location_id = ANY($3)) AND ($4::int IS NULL OR e.base_location_id=$4)
      ORDER BY l.sort_order, (a.acknowledged_at IS NULL) DESC, e.last_name`, [id, p.current_version_id, scope, input.locationId ?? null]) : [];
  const homes = new Map<number, { locationId: number; home: string; appliesTo: number; signed: number }>();
  for (const r of people) {
    const h = homes.get(r.location_id) ?? { locationId: r.location_id, home: r.home, appliesTo: 0, signed: 0 };
    h.appliesTo++; if (r.acknowledged_at) h.signed++;
    homes.set(r.location_id, h);
  }
  return {
    policy: p, audience, versions, byHome: [...homes.values()], people, canManage: can(u, 'policy.manage'),
    current: versions.find((v) => v.id === p.current_version_id) ?? null,
  };
}

export async function savePolicy(c: pg.PoolClient, u: CurrentUser, id: number | null, input: { title: string; category?: string; jobRoleIds: number[]; active?: boolean; approveExample?: boolean }) {
  requirePerm(u, 'policy.manage');
  let policyId = id;
  if (id) {
    const prev = await one(c, `SELECT is_example FROM policy WHERE id=$1`, [id]);
    if (!prev) throw new HttpError(404, 'Policy not found.');
    // Editing keeps the Example mark: only an explicit approval removes it
    await c.query(`UPDATE policy SET title=$2, category=$3, active=$4, is_example=is_example AND NOT $5 WHERE id=$1`, [id, input.title.trim(), input.category?.trim() ?? '', input.active ?? true, !!input.approveExample]);
    if (prev.is_example && input.approveExample) await audit(c, u, { action: 'example.approved', entityType: 'policy', entityId: id, summary: `Policy "${input.title.trim()}" marked as approved by Ashmere (no longer an example)` });
    await c.query(`DELETE FROM policy_audience WHERE policy_id=$1`, [id]);
  } else {
    const code = input.title.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
    if (!code) throw new HttpError(400, 'Enter a title.');
    if (await one(c, `SELECT 1 FROM policy WHERE code=$1`, [code])) throw new HttpError(409, 'A policy with that title already exists.');
    policyId = (await one(c, `INSERT INTO policy (code, title, category, is_example, created_by) VALUES ($1,$2,$3,false,$4) RETURNING id`, [code, input.title.trim(), input.category?.trim() ?? '', u.id]))!.id;
  }
  for (const j of [...new Set(input.jobRoleIds)]) await c.query(`INSERT INTO policy_audience VALUES ($1,$2)`, [policyId, j]);
  await audit(c, u, { action: id ? 'policy.changed' : 'policy.added', entityType: 'policy', entityId: policyId,
    summary: `Policy "${input.title.trim()}" ${id ? 'changed' : 'added'}; applies to ${input.jobRoleIds.length ? `${input.jobRoleIds.length} job role(s)` : 'everyone'}${input.active === false ? '; withdrawn' : ''}` });
  return { id: policyId as number };
}

/** Add a version and (optionally) publish it straight away. A PDF can be attached instead of, or as well as, text. */
export async function addPolicyVersion(c: pg.PoolClient, u: CurrentUser, policyId: number, input: { versionLabel: string; effectiveDate: string; body?: string; document?: { fileName: string; contentBase64: string } | null;
  changeSummary?: string; requiresSignoff: boolean; signoffDue?: string | null; publish: boolean }) {
  requirePerm(u, 'policy.manage');
  const p = await one(c, `SELECT * FROM policy WHERE id=$1 FOR UPDATE`, [policyId]);
  if (!p) throw new HttpError(404, 'Policy not found.');
  if (!p.active) throw new HttpError(409, 'This policy has been withdrawn.');
  if (!input.body?.trim() && !input.document) throw new HttpError(400, 'Add the policy text or attach a PDF.');
  if (await one(c, `SELECT 1 FROM policy_version WHERE policy_id=$1 AND version_label=$2`, [policyId, input.versionLabel.trim()])) throw new HttpError(409, 'That version number has been used. Choose another.');
  if (input.signoffDue && input.signoffDue < londonDate(now())) throw new HttpError(400, 'The sign-off date cannot be in the past.');
  let doc: Buffer | null = null;
  if (input.document) {
    doc = Buffer.from(input.document.contentBase64, 'base64');
    const s = await loadSettings(c);
    if (doc.length > s.maxUploadMb * 1024 * 1024) throw new HttpError(400, `Files can be up to ${s.maxUploadMb} MB.`);
    if (doc.subarray(0, 5).toString('latin1') !== '%PDF-') throw new HttpError(400, 'Attach the policy as a PDF.');
  }
  const v = await one(c, `INSERT INTO policy_version (policy_id, version_label, effective_date, body, document_name, document_mime, document, change_summary, requires_signoff, signoff_due)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [policyId, input.versionLabel.trim(), input.effectiveDate, input.body?.trim() ?? '', input.document?.fileName.trim() ?? null, doc ? 'application/pdf' : null, doc, input.changeSummary?.trim() ?? '', input.requiresSignoff, input.requiresSignoff ? (input.signoffDue || null) : null]);
  await audit(c, u, { action: 'policy.version_added', entityType: 'policy', entityId: policyId, summary: `Version ${input.versionLabel.trim()} of "${p.title}" added${input.publish ? '' : ' as a draft'}` });
  let notified = 0;
  if (input.publish) notified = (await publishVersion(c, u, v!.id)).notified;
  return { id: v!.id as number, notified };
}

export async function publishVersion(c: pg.PoolClient, u: CurrentUser, versionId: number) {
  requirePerm(u, 'policy.manage');
  const v = await one(c, `SELECT v.*, p.title, p.active FROM policy_version v JOIN policy p ON p.id=v.policy_id WHERE v.id=$1 FOR UPDATE OF v`, [versionId]);
  if (!v) throw new HttpError(404, 'Version not found.');
  if (v.published_at) throw new HttpError(409, 'This version has already been published.');
  if (!v.active) throw new HttpError(409, 'This policy has been withdrawn.');
  await c.query(`UPDATE policy_version SET published_at=now(), published_by=$2, published_by_name=$3 WHERE id=$1`, [versionId, u.id, u.displayName]);
  let notified = 0;
  if (v.requires_signoff) {
    const emps = await q(c, `SELECT e.id FROM policy p JOIN employee e ON ${APPLIES} WHERE p.id=$1`, [v.policy_id]);
    for (const e of emps) {
      if (await notifyEmployee(c, e.id, 'policy.to_sign', `Please read: ${v.title}`, `Version ${v.version_label}${v.signoff_due ? `. Please confirm you have read it by ${v.signoff_due}` : ''}. Open Me → Policies.`, { policyVersionId: versionId })) notified++;
    }
  }
  await audit(c, u, { action: 'policy.published', entityType: 'policy', entityId: v.policy_id,
    summary: `Version ${v.version_label} of "${v.title}" published${v.requires_signoff ? `; sign-off requested from ${notified} people${v.signoff_due ? ` by ${v.signoff_due}` : ''}` : ''}` });
  return { ok: true, notified };
}

/** The PDF of a version: for policy.view holders, or for staff it applies to once published. */
export async function openPolicyDocument(db: Db, u: CurrentUser, versionId: number) {
  const v = await one(db, `SELECT v.document, v.document_name, v.document_mime, v.published_at, v.policy_id FROM policy_version v WHERE v.id=$1`, [versionId]);
  if (!v || !v.document) throw new HttpError(404, 'Not found.');
  const viewer = can(u, 'policy.view');
  if (!viewer) {
    if (!u.employeeId || !v.published_at) throw new HttpError(404, 'Not found.');
    if (!await one(db, `SELECT 1 FROM policy p JOIN employee e ON ${APPLIES} WHERE p.id=$1 AND e.id=$2`, [v.policy_id, u.employeeId])) throw new HttpError(404, 'Not found.');
  }
  return { content: v.document as Buffer, fileName: v.document_name as string, mime: v.document_mime as string };
}

// ---------------------------------------------------------------------------------------------- Staff App

export async function myPolicies(db: Db, employeeId: number) {
  const today = londonDate(now());
  const rows = await q(db, `SELECT p.id AS policy_id, p.title, p.category, p.is_example, v.id AS version_id, v.version_label, v.effective_date, v.body, v.document_name, v.change_summary, v.requires_signoff, v.signoff_due, v.published_at, a.acknowledged_at
      FROM policy p JOIN employee e ON e.id=$1 AND ${APPLIES}
      JOIN policy_version v ON v.id = ${CURRENT}
      LEFT JOIN policy_acknowledgement a ON a.version_id=v.id AND a.employee_id=e.id
      WHERE p.active ORDER BY (v.requires_signoff AND a.acknowledged_at IS NULL) DESC, v.signoff_due NULLS LAST, p.title`, [employeeId]);
  const list = rows.map((r) => ({ ...r, toSign: r.requires_signoff && !r.acknowledged_at, overdue: !!(r.requires_signoff && !r.acknowledged_at && r.signoff_due && r.signoff_due < today) }));
  return { policies: list, toSign: list.filter((r) => r.toSign).length };
}

export async function acknowledgePolicy(c: pg.PoolClient, u: CurrentUser & { employeeId: number }, versionId: number) {
  const v = await one(c, `SELECT v.*, p.title FROM policy_version v JOIN policy p ON p.id=v.policy_id AND p.active
      JOIN employee e ON e.id=$2 AND ${APPLIES} WHERE v.id=$1 AND v.id = ${CURRENT}`, [versionId, u.employeeId]);
  if (!v) throw new HttpError(404, 'Not found.');
  if (!v.requires_signoff) throw new HttpError(409, 'This policy does not need signing.');
  const r = await one(c, `INSERT INTO policy_acknowledgement (version_id, employee_id, user_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id`, [versionId, u.employeeId, u.id]);
  if (!r) throw new HttpError(409, 'You have already confirmed this.');
  await audit(c, u, { action: 'policy.acknowledged', entityType: 'employee', entityId: u.employeeId, summary: `${u.displayName} confirmed they have read "${v.title}" version ${v.version_label}` });
  return { ok: true };
}

/** Number of current policies the employee still has to sign (for the new starter checklist). */
export async function policiesOutstanding(db: Db, employeeId: number) {
  return (await myPolicies(db, employeeId)).toSign;
}
