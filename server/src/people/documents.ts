/**
 * Employee documents, stored in the database (prototype). Access levels:
 *   employee – the person, managers with documents.view, and HR (documents.manage)
 *   managers – managers with documents.view and HR, not the person
 *   hr       – HR (documents.manage) only
 * Every opening is recorded in the audit history. No retention period is assumed (owner decision).
 */
import crypto from 'node:crypto';
import type pg from 'pg';
import type { Db } from '../db/pool.ts';
import { one, q } from '../db/pool.ts';
import { HttpError, type CurrentUser } from '../auth/permissions.ts';
import { audit } from '../lib/audit.ts';
import { loadSettings } from '../lib/settings.ts';
import { notifyEmployee } from '../lib/notify.ts';
import { canOnEmployee, loadEmployeeRef, requireOnEmployee, type EmployeeRef } from './access.ts';

export type DocAccess = 'employee' | 'managers' | 'hr';
const ACCESS_LABEL: Record<DocAccess, string> = { employee: 'Employee, managers and HR', managers: 'Managers and HR', hr: 'HR only' };

function sniff(buf: Buffer): string | null {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  return null;
}

/** Which access levels this user may see for this employee. */
export function visibleLevels(u: CurrentUser, e: EmployeeRef, self: boolean): DocAccess[] {
  if (canOnEmployee(u, 'documents.manage', e)) return ['employee', 'managers', 'hr'];
  if (canOnEmployee(u, 'documents.view', e)) return ['employee', 'managers'];
  if (self) return ['employee'];
  return [];
}

export async function listDocuments(db: Db, employeeId: number, levels: DocAccess[]) {
  if (!levels.length) return [];
  return q(db, `SELECT d.id, d.category, dc.name AS category_name, d.title, d.file_name, d.mime_type, d.size_bytes, d.access, d.expires_on, d.uploaded_by_name, d.uploaded_at
      FROM employee_document d JOIN document_category dc ON dc.code=d.category
      WHERE d.employee_id=$1 AND d.removed_at IS NULL AND d.access = ANY($2) ORDER BY dc.sort_order, d.uploaded_at DESC`, [employeeId, levels]);
}

export async function uploadDocument(c: pg.PoolClient, u: CurrentUser, employeeId: number, input: { category: string; title: string; fileName: string; contentBase64: string; access?: DocAccess; expiresOn?: string | null; absenceId?: number | null }) {
  await requireOnEmployee(c, u, 'documents.manage', employeeId, 'any');
  return storeDocument(c, u, employeeId, input);
}

/**
 * Store a document without a permission check. Callers check first: HR uploads (above), or a person sending
 * their own fit note or training certificate from the Staff App.
 */
export async function storeDocument(c: pg.PoolClient, u: CurrentUser, employeeId: number, input: { category: string; title: string; fileName: string; contentBase64: string; access?: DocAccess; expiresOn?: string | null; absenceId?: number | null }, opts: { notify?: boolean } = {}) {
  const ref = await loadEmployeeRef(c, employeeId);
  const cat = await one(c, `SELECT code, name, default_access FROM document_category WHERE code=$1`, [input.category]);
  if (!cat) throw new HttpError(400, 'Choose a document type.');
  const buf = Buffer.from(input.contentBase64, 'base64');
  const settings = await loadSettings(c);
  if (!buf.length) throw new HttpError(400, 'The file is empty.');
  if (buf.length > settings.maxUploadMb * 1024 * 1024) throw new HttpError(413, `Files can be up to ${settings.maxUploadMb} MB.`);
  const mime = sniff(buf);
  if (!mime) throw new HttpError(415, 'Only PDF, PNG or JPEG files can be uploaded.');
  const access: DocAccess = input.access ?? cat.default_access;
  const fileName = input.fileName.replace(/[^\w .()-]/g, '_').slice(0, 120) || 'document';
  const r = await one(c, `INSERT INTO employee_document (employee_id, category, title, file_name, mime_type, size_bytes, sha256, content, access, expires_on, uploaded_by, uploaded_by_name, absence_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [employeeId, cat.code, input.title.trim() || cat.name, fileName, mime, buf.length, crypto.createHash('sha256').update(buf).digest('hex'), buf, access, input.expiresOn || null, u.id, u.displayName, input.absenceId ?? null]);
  await audit(c, u, { action: 'document.uploaded', entityType: 'employee', entityId: employeeId, locationId: ref.baseLocationId,
    summary: `Document added for ${ref.name}: "${input.title.trim() || cat.name}" (${cat.name}; visible to ${ACCESS_LABEL[access]})${u.employeeId === employeeId ? ', sent by them' : ''}` });
  if (access === 'employee' && opts.notify !== false && u.employeeId !== employeeId) await notifyEmployee(c, employeeId, 'document.added', 'A document was added to your record', `"${input.title.trim() || cat.name}" is in Me → Documents.`, { documentId: r!.id });
  return { id: r!.id as number };
}

export async function removeDocument(c: pg.PoolClient, u: CurrentUser, id: number, reason: string) {
  const d = await one(c, `SELECT id, employee_id, title FROM employee_document WHERE id=$1 AND removed_at IS NULL`, [id]);
  if (!d) throw new HttpError(404, 'Document not found.');
  const ref = await requireOnEmployee(c, u, 'documents.manage', d.employee_id, 'any');
  if (!reason.trim()) throw new HttpError(400, 'Please give a reason.');
  // The file content is cleared; the record of what was held and who removed it is kept
  await c.query(`UPDATE employee_document SET removed_at=now(), removed_by=$2, removed_reason=$3, content='\\x00'::bytea WHERE id=$1`, [id, u.id, reason.trim()]);
  await audit(c, u, { action: 'document.removed', entityType: 'employee', entityId: d.employee_id, locationId: ref.baseLocationId, summary: `Document removed from ${ref.name}'s record: "${d.title}"`, reason: reason.trim() });
  return { ok: true };
}

/** Fetch a document's file if the user may open it, and record the opening. Unknown and forbidden both answer "not found". */
export async function openDocument(c: Db, u: CurrentUser, id: number) {
  const d = await one(c, `SELECT * FROM employee_document WHERE id=$1 AND removed_at IS NULL`, [id]);
  if (!d) throw new HttpError(404, 'Document not found.');
  const ref = await loadEmployeeRef(c, d.employee_id);
  const self = u.employeeId === d.employee_id && u.grants.some((g) => g.permissions.has('staff.self'));
  // Training evidence can also be opened by people who verify training (never HR-only files)
  const trainingVerifier = d.category === 'TRAINING' && d.access !== 'hr' && canOnEmployee(u, 'training.verify', ref);
  if (!visibleLevels(u, ref, self).includes(d.access) && !trainingVerifier) throw new HttpError(404, 'Document not found.');
  await audit(c, u, { action: 'document.opened', entityType: 'employee', entityId: d.employee_id, locationId: ref.baseLocationId, summary: `Opened "${d.title}" on ${self ? 'their own record' : `${ref.name}'s record`}` });
  return { fileName: d.file_name as string, mimeType: d.mime_type as string, content: d.content as Buffer };
}
