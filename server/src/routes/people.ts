/** Management Website: Employee Records (directory, profile, changes, documents, holiday, sickness reports, sign-ins). */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getPool, one, q, tx } from '../db/pool.ts';
import { can, HttpError, requirePerm, scopeFor } from '../auth/permissions.ts';
import { audit } from '../lib/audit.ts';
import { now } from '../lib/clock.ts';
import { londonDate } from '../lib/time.ts';
import { SHIFT_SELECT, shiftDto } from '../rota/service.ts';
import { canOnEmployee, loadEmployeeRef, requireOnEmployee } from '../people/access.ts';
import { changeEmployment, changeStatus, createEmployee, setAvailability, setEmergencyContacts, setWorkingPattern, updateContact } from '../people/records.ts';
import { decideLeave, leaveSummary, listLeave, requestLeave, setEntitlement } from '../people/leave.ts';
import { closeReport, listSicknessReports, recordFromReport } from '../people/sickness.ts';
import { listDocuments, openDocument, removeDocument, uploadDocument, visibleLevels } from '../people/documents.ts';
import { accountFor, grantRole, issueSignIn, removeRole } from '../people/accounts.ts';
import { FICTIONAL_RULES } from '../people/fictional.ts';
import { idParam, userOf, zDate, zId, zTime } from './util.ts';

const zReason = z.string().trim().min(3, 'Please give a reason').max(500);
const zName = z.string().trim().min(1).max(80);
const zOptText = (max: number) => z.string().trim().max(max).nullable().optional();
export const zContact = z.object({
  preferredName: zOptText(60), phone: zOptText(30), personalEmail: zOptText(200),
  addressLine1: zOptText(120), addressLine2: zOptText(120), town: zOptText(80), postcode: zOptText(12),
});
export const zEmergency = z.array(z.object({ name: z.string().trim().min(1).max(100), relationship: z.string().trim().max(60).optional(), phone: z.string().trim().min(1).max(30), altPhone: zOptText(30) })).max(3);
export const zAvailability = z.array(z.object({ weekday: z.number().int().min(1).max(7), state: z.enum(['available', 'unavailable', 'limited']), earliest: zTime.nullable().optional(), latest: zTime.nullable().optional(), note: z.string().trim().max(200).optional() })).max(7);

export async function peopleRoutes(app: FastifyInstance) {
  const db = getPool;

  // ------------------------------------------------------------------ directory
  app.get('/people', async (req) => {
    const qy = z.object({ location: zId.optional(), status: z.enum(['current', 'active', 'not_working', 'left', 'all']).default('current') }).parse(req.query);
    const u = requirePerm(userOf(req), 'employee.view', qy.location ?? null);
    const scope = scopeFor(u, 'employee.view');
    const scopeArr = scope === 'all' ? null : scope;
    const statusSql = qy.status === 'current' ? `e.employment_status <> 'left'` : qy.status === 'all' ? 'true' : `e.employment_status = '${qy.status}'`;
    return q(db(), `SELECT e.id, e.employee_no, e.first_name || ' ' || e.last_name AS name, e.preferred_name, jr.name AS job_title, d.name AS department, bl.name AS base_home, e.base_location_id,
        e.contract_type, e.contracted_minutes_week, e.employment_status, e.start_date, e.end_date,
        COALESCE((SELECT json_agg(l.name ORDER BY l.sort_order) FROM employee_location_authorisation a JOIN location l ON l.id=a.location_id WHERE a.employee_id=e.id AND a.withdrawn_at IS NULL), '[]') AS homes,
        COALESCE((SELECT json_agg(a.label) FROM employee_authorised_role a WHERE a.employee_id=e.id AND a.withdrawn_at IS NULL), '[]') AS authorised_roles,
        COALESCE((SELECT json_agg(json_build_object('text', r.operational_text, 'validTo', r.valid_to)) FROM restriction r WHERE r.employee_id=e.id AND r.ended_at IS NULL AND (r.valid_to IS NULL OR r.valid_to >= CURRENT_DATE)), '[]') AS restrictions,
        (SELECT CASE WHEN ua.id IS NULL THEN 'none' WHEN NOT ua.is_active THEN 'closed' WHEN ua.must_set_password THEN 'pending' ELSE 'active' END FROM user_account ua WHERE ua.employee_id=e.id) AS sign_in
        FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN department d ON d.id=jr.department_id JOIN location bl ON bl.id=e.base_location_id
        WHERE ${statusSql}
          AND ($1::int IS NULL OR e.base_location_id=$1 OR EXISTS (SELECT 1 FROM employee_location_authorisation a WHERE a.employee_id=e.id AND a.location_id=$1 AND a.withdrawn_at IS NULL))
          AND ($2::int[] IS NULL OR e.base_location_id = ANY($2) OR EXISTS (SELECT 1 FROM employee_location_authorisation a WHERE a.employee_id=e.id AND a.location_id = ANY($2) AND a.withdrawn_at IS NULL))
        ORDER BY bl.sort_order, jr.sort_order, e.last_name, e.first_name`, [qy.location ?? null, scopeArr]);
  });

  app.get('/people/form-options', async (req) => {
    userOf(req);
    return {
      jobRoles: await q(db(), `SELECT jr.id, jr.name, d.name AS department FROM job_role jr JOIN department d ON d.id=jr.department_id ORDER BY jr.sort_order`),
      homes: await q(db(), `SELECT id, name FROM location WHERE kind='home' ORDER BY sort_order`),
      roles: await q(db(), `SELECT code, name, description, default_scope FROM app_role WHERE code <> 'SYSTEM_ADMIN' ORDER BY sort_order`),
      documentCategories: await q(db(), `SELECT code, name, default_access FROM document_category ORDER BY sort_order`),
      fictionalRules: FICTIONAL_RULES,
    };
  });

  // ------------------------------------------------------------------ profile
  app.get('/people/:id', async (req) => {
    const u = userOf(req);
    const id = idParam(req);
    const ref = await loadEmployeeRef(db(), id);
    if (!canOnEmployee(u, 'employee.view', ref)) throw new HttpError(404, 'Employee not found.');
    const e = (await one(db(), `SELECT e.*, jr.name AS job_title, d.name AS department, bl.name AS base_home FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN department d ON d.id=jr.department_id JOIN location bl ON bl.id=e.base_location_id WHERE e.id=$1`, [id]))!;
    const seePersonal = canOnEmployee(u, 'employee.personal', ref);
    const seeReasons = canOnEmployee(u, 'restriction.reasons', ref);
    const restrictions = await q(db(), `SELECT r.id, r.kind, r.params, r.operational_text, r.valid_from, r.valid_to, r.ended_at, r.created_at ${seeReasons ? ', rc.reason AS confidential_reason' : ''}
        FROM restriction r ${seeReasons ? 'LEFT JOIN restriction_confidential rc ON rc.restriction_id=r.id' : ''} WHERE r.employee_id=$1 ORDER BY r.ended_at NULLS FIRST, r.id`, [id]);
    if (seeReasons && restrictions.length) {
      await audit(db(), u, { action: 'restricted.viewed', entityType: 'employee', entityId: id, locationId: e.base_location_id, summary: `Viewed confidential restriction reasons for ${ref.name}` });
    }
    const docLevels = visibleLevels(u, ref, false);
    const canLeave = canOnEmployee(u, 'leave.approve', ref) || canOnEmployee(u, 'leave.entitlement', ref);
    return {
      employee: {
        id: e.id, employeeNo: e.employee_no, firstName: e.first_name, lastName: e.last_name, name: `${e.first_name} ${e.last_name}`, preferredName: e.preferred_name,
        jobRoleId: e.job_role_id, jobTitle: e.job_title, department: e.department, baseLocationId: e.base_location_id, baseHome: e.base_home,
        contractType: e.contract_type, contractedMinutesWeek: e.contracted_minutes_week, startDate: e.start_date, endDate: e.end_date, status: e.employment_status,
        workEmail: e.email, phone: e.phone,
      },
      personal: seePersonal ? {
        personalEmail: e.personal_email, addressLine1: e.address_line1, addressLine2: e.address_line2, town: e.town, postcode: e.postcode,
        emergencyContacts: await q(db(), `SELECT name, relationship, phone, alt_phone AS "altPhone" FROM emergency_contact WHERE employee_id=$1 AND removed_at IS NULL ORDER BY priority`, [id]),
      } : null,
      homes: await q(db(), `SELECT a.id, l.name AS location, a.location_id, a.granted_by_name, a.granted_at, a.withdrawn_by_name, a.withdrawn_at, a.reason FROM employee_location_authorisation a JOIN location l ON l.id=a.location_id WHERE a.employee_id=$1 ORDER BY a.granted_at`, [id]),
      roles: await q(db(), `SELECT a.id, a.role_group, a.label, a.granted_at, a.withdrawn_at, a.note FROM employee_authorised_role a WHERE a.employee_id=$1`, [id]),
      restrictions,
      pattern: await q(db(), `SELECT weekday, start_time, end_time, unpaid_break_minutes FROM fixed_working_pattern WHERE employee_id=$1 ORDER BY weekday`, [id]),
      availability: await q(db(), `SELECT weekday, state, earliest, latest, note, updated_at FROM availability WHERE employee_id=$1 ORDER BY weekday`, [id]),
      upcoming: (await q(db(), `${SHIFT_SELECT} WHERE s.employee_id=$1 AND s.deleted_at IS NULL AND s.shift_date >= $2 ORDER BY s.start_at LIMIT 40`, [id, londonDate(now())])).map(shiftDto),
      absences: canOnEmployee(u, 'absence.record', ref) || seeReasons
        ? await q(db(), `SELECT a.id, a.kind, a.start_date, a.end_date, a.notes, ua.display_name AS recorded_by, a.created_at FROM absence a JOIN user_account ua ON ua.id=a.recorded_by WHERE a.employee_id=$1 ORDER BY a.start_date DESC LIMIT 20`, [id]) : null,
      employmentHistory: seePersonal || canOnEmployee(u, 'employee.manage', ref)
        ? await q(db(), `SELECT id, effective_date, change_type, summary, reason, recorded_by_name, recorded_at FROM employment_history WHERE employee_id=$1 ORDER BY effective_date DESC, id DESC`, [id]) : null,
      changeHistory: seePersonal
        ? await q(db(), `SELECT id, occurred_at, actor_name, action, summary, reason FROM audit_event WHERE entity_type='employee' AND entity_id=$1 AND action NOT IN ('document.opened','restricted.viewed') ORDER BY id DESC LIMIT 100`, [String(id)]) : null,
      documents: docLevels.length ? await listDocuments(db(), id, docLevels) : null,
      leave: canLeave ? await leaveSummary(db(), id) : null,
      account: canOnEmployee(u, 'access.manage', ref) ? await accountFor(db(), id) : null,
      can: {
        manage: canOnEmployee(u, 'employee.manage', ref, 'base'),
        edit: canOnEmployee(u, 'employee.edit', ref, 'base'),
        authorise: can(u, 'crosshome.authorise'),
        restrictions: canOnEmployee(u, 'restriction.manage', ref),
        reasons: seeReasons,
        personal: seePersonal,
        documents: docLevels.length > 0,
        manageDocuments: canOnEmployee(u, 'documents.manage', ref),
        approveLeave: canOnEmployee(u, 'leave.approve', ref, 'base'),
        setEntitlement: canOnEmployee(u, 'leave.entitlement', ref, 'base'),
        access: canOnEmployee(u, 'access.manage', ref),
      },
    };
  });

  // ------------------------------------------------------------------ changes
  app.post('/people', async (req) => {
    const b = z.object({
      firstName: zName, lastName: zName, preferredName: zOptText(60), email: z.string().trim().min(3).max(200), phone: zOptText(30),
      baseLocationId: zId, jobRoleId: zId, contractType: z.enum(['contracted', 'bank']), contractedMinutesWeek: z.number().int().min(0).max(60 * 60), startDate: zDate,
    }).parse(req.body);
    return tx((c) => createEmployee(c, userOf(req), b));
  });

  app.put('/people/:id/employment', async (req) => {
    const b = z.object({
      firstName: zName.optional(), lastName: zName.optional(), email: z.string().trim().min(3).max(200).optional(),
      jobRoleId: zId.optional(), baseLocationId: zId.optional(), contractType: z.enum(['contracted', 'bank']).optional(),
      contractedMinutesWeek: z.number().int().min(0).max(60 * 60).optional(), startDate: zDate.optional(), effectiveDate: zDate, reason: zReason,
    }).parse(req.body);
    return tx((c) => changeEmployment(c, userOf(req), idParam(req), b));
  });

  app.post('/people/:id/status', async (req) => {
    const b = z.object({ status: z.enum(['active', 'not_working', 'left']), effectiveDate: zDate, reason: zReason }).parse(req.body);
    return tx((c) => changeStatus(c, userOf(req), idParam(req), b));
  });

  app.put('/people/:id/contact', async (req) => {
    const b = zContact.parse(req.body);
    return tx((c) => updateContact(c, userOf(req), idParam(req), b, false));
  });
  app.put('/people/:id/emergency-contacts', async (req) => {
    const b = z.object({ contacts: zEmergency }).parse(req.body);
    return tx((c) => setEmergencyContacts(c, userOf(req), idParam(req), b.contacts, false));
  });
  app.put('/people/:id/availability', async (req) => {
    const b = z.object({ days: zAvailability }).parse(req.body);
    return tx((c) => setAvailability(c, userOf(req), idParam(req), b.days, false));
  });
  app.put('/people/:id/working-pattern', async (req) => {
    const b = z.object({ days: z.array(z.object({ weekday: z.number().int().min(1).max(7), start: zTime, end: zTime, unpaidBreakMinutes: z.number().int().min(0).max(120) })).max(7), reason: zReason }).parse(req.body);
    return tx((c) => setWorkingPattern(c, userOf(req), idParam(req), b.days, b.reason));
  });

  // Authorised extra roles (e.g. Senior cover): given and withdrawn by people who manage employment
  app.post('/people/:id/authorised-roles', async (req) => {
    const b = z.object({ roleGroup: z.string().min(1), label: z.string().trim().min(2).max(60), reason: zReason }).parse(req.body);
    const u = userOf(req);
    const id = idParam(req);
    return tx(async (c) => {
      const ref = await requireOnEmployee(c, u, 'employee.manage', id, 'base');
      const g = await one(c, `SELECT code, name FROM role_group WHERE code=$1`, [b.roleGroup]);
      if (!g) throw new HttpError(400, 'Unknown role.');
      if (await one(c, `SELECT 1 FROM employee_authorised_role WHERE employee_id=$1 AND role_group=$2 AND withdrawn_at IS NULL`, [id, g.code])) throw new HttpError(409, `${ref.name} can already cover ${g.name} shifts.`);
      const r = await one(c, `INSERT INTO employee_authorised_role (employee_id, role_group, label, granted_by, note) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [id, g.code, b.label, u.id, b.reason]);
      await audit(c, u, { action: 'employee.role_authorised', entityType: 'employee', entityId: id, locationId: ref.baseLocationId, summary: `${ref.name} authorised to cover ${g.name} shifts ("${b.label}")`, reason: b.reason });
      return { id: r!.id };
    });
  });
  app.post('/authorised-roles/:id/withdraw', async (req) => {
    const b = z.object({ reason: zReason }).parse(req.body);
    const u = userOf(req);
    return tx(async (c) => {
      const a = await one(c, `SELECT a.*, rg.name AS group_name FROM employee_authorised_role a JOIN role_group rg ON rg.code=a.role_group WHERE a.id=$1 AND a.withdrawn_at IS NULL`, [idParam(req)]);
      if (!a) throw new HttpError(404, 'Not found.');
      const ref = await requireOnEmployee(c, u, 'employee.manage', a.employee_id, 'base');
      await c.query(`UPDATE employee_authorised_role SET withdrawn_at=now(), withdrawn_by=$2 WHERE id=$1`, [a.id, u.id]);
      await audit(c, u, { action: 'employee.role_withdrawn', entityType: 'employee', entityId: a.employee_id, locationId: ref.baseLocationId, summary: `${ref.name} no longer authorised to cover ${a.group_name} shifts ("${a.label}"). Existing shifts are not changed.`, reason: b.reason });
      return { ok: true };
    });
  });

  // ------------------------------------------------------------------ documents
  app.post('/people/:id/documents', { bodyLimit: 30_000_000 }, async (req) => {
    const b = z.object({ category: z.string().min(1), title: z.string().trim().max(120), fileName: z.string().trim().min(1).max(200), contentBase64: z.string().min(1),
      access: z.enum(['employee', 'managers', 'hr']).optional(), expiresOn: zDate.nullable().optional() }).parse(req.body);
    return tx((c) => uploadDocument(c, userOf(req), idParam(req), b));
  });
  app.post('/documents/:id/remove', async (req) => {
    const b = z.object({ reason: zReason }).parse(req.body);
    return tx((c) => removeDocument(c, userOf(req), idParam(req), b.reason));
  });
  app.get('/documents/:id/file', async (req, reply) => {
    const f = await openDocument(getPool(), userOf(req), idParam(req));
    reply.header('Content-Type', f.mimeType);
    reply.header('Content-Disposition', `attachment; filename="${f.fileName.replace(/"/g, '')}"`);
    return reply.send(f.content);
  });

  // ------------------------------------------------------------------ holiday
  app.get('/leave', async (req) => {
    const qy = z.object({ location: zId.optional(), status: z.enum(['requested', 'approved', 'declined', 'cancelled', 'cancellation_requested', 'waiting']).optional() }).parse(req.query);
    const u = requirePerm(userOf(req), 'leave.approve', qy.location ?? null);
    return listLeave(db(), scopeFor(u, 'leave.approve'), qy.status ?? null, qy.location ?? null);
  });
  app.post('/people/:id/leave', async (req) => {
    const b = z.object({ startDate: zDate, endDate: zDate, minutes: z.number().int().min(1).max(60 * 24 * 60), note: z.string().trim().max(300).optional() }).parse(req.body);
    return tx((c) => requestLeave(c, userOf(req), idParam(req), b, false));
  });
  app.post('/leave/:id/decide', async (req) => {
    const b = z.object({ approve: z.boolean(), note: z.string().trim().max(300).optional() }).parse(req.body);
    return tx((c) => decideLeave(c, userOf(req), idParam(req), b));
  });
  app.put('/people/:id/entitlement', async (req) => {
    const b = z.object({ yearStart: zDate, minutes: z.number().int().min(0).max(60 * 24 * 100).nullable(), note: z.string().trim().max(200).optional() }).parse(req.body);
    return tx((c) => setEntitlement(c, userOf(req), idParam(req), b));
  });

  // ------------------------------------------------------------------ sickness reported in the Staff App
  app.get('/sickness-reports', async (req) => {
    const qy = z.object({ location: zId.optional() }).parse(req.query);
    return listSicknessReports(db(), userOf(req), qy.location ?? null);
  });
  app.post('/sickness-reports/:id/record', async (req) => {
    const b = z.object({ startDate: zDate, endDate: zDate, notes: z.string().max(300).optional(), confidentialDetail: z.string().max(500).optional() }).parse(req.body);
    return tx((c) => recordFromReport(c, userOf(req), idParam(req), b));
  });
  app.post('/sickness-reports/:id/close', async (req) => {
    const b = z.object({ note: zReason }).parse(req.body);
    return tx((c) => closeReport(c, userOf(req), idParam(req), b.note));
  });

  // ------------------------------------------------------------------ sign-ins and roles
  app.post('/people/:id/sign-in', async (req) => {
    const b = z.object({ reason: z.string().trim().max(300).default('') }).parse(req.body ?? {});
    return tx((c) => issueSignIn(c, userOf(req), idParam(req), b.reason));
  });
  app.post('/users/:id/roles', async (req) => {
    const b = z.object({ role: z.string().min(1), locationId: zId.nullable(), reason: zReason }).parse(req.body);
    return tx((c) => grantRole(c, userOf(req), idParam(req), b));
  });
  app.post('/user-roles/:id/remove', async (req) => {
    const b = z.object({ reason: zReason }).parse(req.body);
    return tx((c) => removeRole(c, userOf(req), idParam(req), b.reason));
  });
}
