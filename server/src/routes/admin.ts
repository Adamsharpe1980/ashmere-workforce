import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getPool, one, q, tx } from '../db/pool.ts';
import { HttpError, requirePerm } from '../auth/permissions.ts';
import { audit } from '../lib/audit.ts';
import { idParam, userOf, zTime } from './util.ts';

export async function adminRoutes(app: FastifyInstance) {
  const db = getPool;

  app.get('/settings', async (req) => {
    const u = userOf(req);
    if (!['settings.manage', 'rota.view', 'admin.technical'].some((p) => u.grants.some((g) => g.permissions.has(p)))) throw new HttpError(403, 'You do not have permission to do this.');
    return {
      settings: await q(db(), `SELECT s.key, s.value, s.label, s.description, s.is_example, s.status_note, s.updated_at, ua.display_name AS updated_by FROM setting s LEFT JOIN user_account ua ON ua.id=s.updated_by ORDER BY s.key`),
      shiftTypes: await q(db(), `SELECT st.*, l.name AS location_name FROM shift_type st JOIN location l ON l.id=st.location_id ORDER BY l.sort_order, st.sort_order`),
      guides: await q(db(), `SELECT g.*, st.name AS shift_name, l.name AS location_name, rg.name AS role_name FROM staffing_guide g JOIN shift_type st ON st.id=g.shift_type_id JOIN location l ON l.id=g.location_id JOIN role_group rg ON rg.code=g.role_group ORDER BY l.sort_order, st.sort_order, rg.sort_order`),
      bankHolidays: await q(db(), `SELECT holiday_date, name, region FROM bank_holiday ORDER BY holiday_date`),
      canEdit: u.grants.some((g) => g.permissions.has('settings.manage')),
    };
  });

  app.put('/settings/:key', async (req) => {
    const u = requirePerm(userOf(req), 'settings.manage');
    const key = z.string().parse((req.params as any).key);
    const b = z.object({ value: z.any(), reason: z.string().trim().min(3, 'Please give a reason'), approveExample: z.boolean().optional() }).parse(req.body);
    return tx(async (c) => {
      const prev = await one(c, `SELECT * FROM setting WHERE key=$1`, [key]);
      if (!prev) throw new HttpError(404, 'Unknown setting.');
      if (typeof prev.value === 'number' && (typeof b.value !== 'number' || !Number.isFinite(b.value) || b.value < 0 || b.value > 400)) throw new HttpError(400, 'Please enter a sensible number.');
      if (key === 'publication.method' && !['A', 'B'].includes(b.value)) throw new HttpError(400, 'Method must be A or B.');
      if (key === 'rota.cross_home_mode' && !['block', 'block_with_override'].includes(b.value)) throw new HttpError(400, 'Not a valid option.');
      if (key === 'notifications.channels' && !['in_app', 'in_app_and_push'].includes(b.value)) throw new HttpError(400, 'Not a valid option.');
      if (key === 'leave.year_start' && !/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(String(b.value))) throw new HttpError(400, 'Use MM-DD, for example 04-01 for 1 April.');
      if (key === 'leave.overlap_scope' && !['department', 'home'].includes(b.value)) throw new HttpError(400, 'Not a valid option.');
      if ((key === 'training.rota_check' || key === 'compliance.rota_check') && !['off', 'warning', 'block'].includes(b.value)) throw new HttpError(400, 'Not a valid option.');
      if (key.startsWith('attendance.') && (b.value > 240)) throw new HttpError(400, 'Choose up to 240 minutes.');
      if (key === 'documents.max_upload_mb' && (b.value < 1 || b.value > 20)) throw new HttpError(400, 'Choose between 1 and 20 MB.');
      // A changed value stays an example until someone explicitly records that Ashmere has approved it
      await c.query(`UPDATE setting SET value=$2, updated_by=$3, updated_at=now() WHERE key=$1`, [key, JSON.stringify(b.value), u.id]);
      if (prev.is_example && b.approveExample) {
        await c.query(`UPDATE setting SET is_example=false, status_note='Approved by Ashmere', approved_by=$2, approved_at=now() WHERE key=$1`, [key, u.id]);
        await audit(c, u, { action: 'example.approved', entityType: 'setting', entityId: key, summary: `Setting "${prev.label}" marked as approved by Ashmere at ${JSON.stringify(b.value)} (no longer an example)`, reason: b.reason });
      }
      await audit(c, u, { action: 'settings.changed', entityType: 'setting', entityId: key, summary: `Setting "${prev.label}" changed from ${JSON.stringify(prev.value)} to ${JSON.stringify(b.value)}`, before: prev.value, after: b.value, reason: b.reason });
      return { ok: true };
    });
  });

  app.put('/shift-types/:id', async (req) => {
    const u = requirePerm(userOf(req), 'settings.manage');
    const id = idParam(req);
    const b = z.object({ start: zTime, end: zTime, handoverMinutes: z.number().int().min(0).max(60), paidBreakMinutes: z.number().int().min(0).max(120), unpaidBreakMinutes: z.number().int().min(0).max(120), reason: z.string().trim().min(3) }).parse(req.body);
    return tx(async (c) => {
      const prev = await one(c, `SELECT st.*, l.name AS location_name FROM shift_type st JOIN location l ON l.id=st.location_id WHERE st.id=$1`, [id]);
      if (!prev) throw new HttpError(404, 'Not found.');
      await c.query(`UPDATE shift_type SET start_time=$2, end_time=$3, handover_minutes=$4, paid_break_minutes=$5, unpaid_break_minutes=$6 WHERE id=$1`, [id, b.start, b.end, b.handoverMinutes, b.paidBreakMinutes, b.unpaidBreakMinutes]);
      await audit(c, u, { action: 'settings.shift_type_changed', entityType: 'shift_type', entityId: id, locationId: prev.location_id,
        summary: `${prev.location_name} ${prev.name} shift pattern changed (applies to new shifts; existing shifts keep their times)`,
        before: { start: prev.start_time, end: prev.end_time, handover: prev.handover_minutes, paidBreak: prev.paid_break_minutes, unpaidBreak: prev.unpaid_break_minutes },
        after: { start: b.start, end: b.end, handover: b.handoverMinutes, paidBreak: b.paidBreakMinutes, unpaidBreak: b.unpaidBreakMinutes }, reason: b.reason });
      return { ok: true };
    });
  });

  app.put('/staffing-guide/:id', async (req) => {
    const id = idParam(req);
    const b = z.object({ usualCount: z.number().int().min(0).max(20), optionalCount: z.number().int().min(0).max(10), reason: z.string().trim().min(3) }).parse(req.body);
    return tx(async (c) => {
      const prev = await one(c, `SELECT g.*, st.name AS shift_name, l.name AS location_name, rg.name AS role_name FROM staffing_guide g JOIN shift_type st ON st.id=g.shift_type_id JOIN location l ON l.id=g.location_id JOIN role_group rg ON rg.code=g.role_group WHERE g.id=$1`, [id]);
      if (!prev) throw new HttpError(404, 'Not found.');
      const u = requirePerm(userOf(req), 'rota.staffing', prev.location_id);
      await c.query(`UPDATE staffing_guide SET usual_count=$2, optional_count=$3 WHERE id=$1`, [id, b.usualCount, b.optionalCount]);
      await audit(c, u, { action: 'staffing.guide_changed', entityType: 'staffing_guide', entityId: id, locationId: prev.location_id,
        summary: `${prev.location_name} ${prev.shift_name} usual ${prev.role_name} staffing changed from ${prev.usual_count} (+${prev.optional_count} optional) to ${b.usualCount} (+${b.optionalCount} optional)`, reason: b.reason });
      return { ok: true };
    });
  });

  app.get('/permissions-matrix', async (req) => {
    const u = userOf(req);
    if (!u.grants.some((g) => g.permissions.has('settings.manage') || g.permissions.has('admin.technical') || g.permissions.has('rota.view'))) throw new HttpError(403, 'You do not have permission to do this.');
    return {
      roles: await q(db(), `SELECT code, name, description, default_scope FROM app_role ORDER BY sort_order`),
      permissions: await q(db(), `SELECT code, name, description, area FROM permission ORDER BY sort_order`),
      grants: await q(db(), `SELECT role_code, permission_code FROM role_permission`),
      canEdit: u.grants.some((g) => g.permissions.has('settings.manage')),
    };
  });
  app.put('/permissions-matrix', async (req) => {
    const u = requirePerm(userOf(req), 'settings.manage');
    const b = z.object({ role: z.string(), permission: z.string(), granted: z.boolean(), reason: z.string().trim().min(3, 'Please give a reason') }).parse(req.body);
    return tx(async (c) => {
      const r = await one(c, `SELECT name FROM app_role WHERE code=$1`, [b.role]);
      const p = await one(c, `SELECT name FROM permission WHERE code=$1`, [b.permission]);
      if (!r || !p) throw new HttpError(404, 'Unknown role or permission.');
      // Safety: HR must keep the ability to manage settings, so the matrix can't lock everyone out
      if (!b.granted && b.role === 'HR' && b.permission === 'settings.manage') throw new HttpError(409, 'HR must keep "Edit settings and permissions" so the matrix can still be managed.');
      if (b.permission === 'restriction.reasons' && b.role === 'SYSTEM_ADMIN' && b.granted) throw new HttpError(409, 'Technical administrators must not see confidential HR information.');
      if (b.granted) await c.query(`INSERT INTO role_permission VALUES ($1,$2) ON CONFLICT DO NOTHING`, [b.role, b.permission]);
      else await c.query(`DELETE FROM role_permission WHERE role_code=$1 AND permission_code=$2`, [b.role, b.permission]);
      await audit(c, u, { action: 'permissions.changed', entityType: 'app_role', entityId: b.role, summary: `${b.granted ? 'Granted' : 'Removed'} "${p.name}" ${b.granted ? 'to' : 'from'} ${r.name}`, reason: b.reason });
      return { ok: true };
    });
  });

  app.get('/users', async (req) => {
    requirePerm(userOf(req), 'admin.technical');
    return q(db(), `SELECT ua.id, ua.email, ua.display_name, ua.is_active, ua.failed_attempts, ua.locked_until, ua.last_login_at,
        COALESCE(string_agg(DISTINCT r.name || COALESCE(' – ' || l.name, ''), ', '), '') AS roles
        FROM user_account ua LEFT JOIN user_role ur ON ur.user_id=ua.id LEFT JOIN app_role r ON r.code=ur.role_code LEFT JOIN location l ON l.id=ur.location_id
        GROUP BY ua.id ORDER BY ua.display_name`);
  });
  app.post('/users/:id/unlock', async (req) => {
    const u = requirePerm(userOf(req), 'admin.technical');
    const id = idParam(req);
    return tx(async (c) => {
      await c.query(`UPDATE user_account SET failed_attempts=0, locked_until=NULL WHERE id=$1`, [id]);
      await audit(c, u, { action: 'user.unlocked', entityType: 'user_account', entityId: id, summary: `Account #${id} unlocked` });
      return { ok: true };
    });
  });
  app.post('/users/:id/active', async (req) => {
    const u = requirePerm(userOf(req), 'admin.technical');
    const id = idParam(req);
    const b = z.object({ active: z.boolean(), reason: z.string().trim().min(3) }).parse(req.body);
    if (id === u.id) throw new HttpError(409, 'You cannot deactivate your own account.');
    return tx(async (c) => {
      await c.query(`UPDATE user_account SET is_active=$2 WHERE id=$1`, [id, b.active]);
      if (!b.active) await c.query(`DELETE FROM user_session WHERE user_id=$1`, [id]);
      await audit(c, u, { action: b.active ? 'user.activated' : 'user.deactivated', entityType: 'user_account', entityId: id, summary: `Account #${id} ${b.active ? 'activated' : 'deactivated'}`, reason: b.reason });
      return { ok: true };
    });
  });
}
