import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getPool, one, q, tx } from '../db/pool.ts';
import { can, HttpError, requirePerm, scopeFor } from '../auth/permissions.ts';
import { audit } from '../lib/audit.ts';
import { now } from '../lib/clock.ts';
import { addDays, londonDate, weekStart } from '../lib/time.ts';
import { loadSettings } from '../lib/settings.ts';
import { allocate, copyWeek, coverage, createShift, deleteShift, fillFromGuide, getShift, horizon, publish, recordVariation, SHIFT_SELECT, shiftDto, unassign, updateShiftTimes, weekDays } from '../rota/service.ts';
import { approveCover, cancelCover, candidates, decideHelpRequest, listCoverRequests, recordSickness, sendCoverRequest } from '../rota/cover.ts';
import { evaluateSwap, listSwaps, managerDecide } from '../rota/swaps.ts';
import { listCallOuts, maintenanceStaff, recordCallOut, reviewCallOut } from '../rota/maintenance.ts';
import { decideActual, enterActual, hoursSummary, payPeriods, plannedVsActual } from '../rota/hours.ts';
import { runChecks } from '../rota/checks.ts';
import { applyPattern, archivePattern, getPattern, listPatterns, MAX_APPLY_WEEKS, MAX_PATTERN_WEEKS, savePattern, updatePattern } from '../rota/patterns.ts';
import { loadEmpCtx, loadTargetShift } from '../rota/context.ts';
import { idParam, userOf, zAcks, zDate, zId, zTime } from './util.ts';

const scopeSql = (s: 'all' | number[]) => (s === 'all' ? null : s);

export async function manageRoutes(app: FastifyInstance) {
  const db = getPool;

  // ------------------------------------------------------------------ dashboard
  app.get('/dashboard', async (req) => {
    const u = requirePerm(userOf(req), 'rota.view');
    const scope = scopeFor(u, 'rota.view');
    const homes = await q(db(), `SELECT id, code, name FROM location WHERE kind='home' AND ($1::int[] IS NULL OR id = ANY($1)) ORDER BY sort_order`, [scopeSql(scope)]);
    const today = londonDate(now());
    const out = [];
    for (const h of homes) {
      const hz = await horizon(db(), h.id);
      const vac = await one(db(), `SELECT count(*) FILTER (WHERE shift_date <= $2::date + 6)::int AS next7, count(*)::int AS next28,
          count(*) FILTER (WHERE vacancy_reason='sickness')::int AS sickness FROM shift WHERE location_id=$1 AND deleted_at IS NULL AND employee_id IS NULL AND start_at > $3 AND shift_date <= $2::date + 27`, [h.id, today, now()]);
      const cov = await coverage(db(), h.id, today, addDays(today, 6));
      const gaps = cov.cells.filter((c: any) => c.state === 'below_usual' || c.state === 'no_senior');
      const cover = await one(db(), `SELECT count(*)::int AS n FROM cover_request cr JOIN shift s ON s.id=cr.shift_id WHERE cr.status='open' AND s.location_id=$1`, [h.id]);
      const volunteers = await one(db(), `SELECT count(DISTINCT r.id)::int AS n FROM cover_request cr JOIN shift s ON s.id=cr.shift_id JOIN cover_response r ON r.cover_request_id=cr.id AND r.response='volunteered' WHERE cr.status='open' AND s.location_id=$1`, [h.id]);
      const swaps = await one(db(), `SELECT count(*)::int AS n FROM swap_request sw JOIN shift s ON s.id=sw.requester_shift_id WHERE sw.status='awaiting_manager' AND s.location_id=$1`, [h.id]);
      const help = await one(db(), `SELECT count(*)::int AS n FROM help_request hr JOIN shift s ON s.id=hr.shift_id WHERE hr.status='open' AND s.location_id=$1`, [h.id]);
      const sick = await q(db(), `SELECT a.id, e.first_name || ' ' || e.last_name AS name, a.start_date, a.end_date FROM absence a JOIN employee e ON e.id=a.employee_id WHERE a.status <> 'cancelled' AND e.base_location_id=$1 AND a.end_date >= $2::date - 7 ORDER BY a.start_date DESC LIMIT 5`, [h.id, today]);
      out.push({ ...h, horizon: hz, vacancies: vac, gapsNext7: gaps.length, gapDetails: gaps.slice(0, 8).map((g: any) => ({ date: g.date, shift: g.shiftName, state: g.state, filled: g.totalFilled, usual: g.totalUsual })),
        openCoverRequests: cover!.n, volunteersWaiting: volunteers!.n, swapsAwaiting: swaps!.n, helpRequests: help!.n, recentSickness: sick });
    }
    return { today, homes: out };
  });

  // ------------------------------------------------------------------ rota week
  app.get('/rota/week', async (req) => {
    const qy = z.object({ location: zId, week: zDate }).parse(req.query);
    const u = requirePerm(userOf(req), 'rota.view', qy.location);
    const monday = weekStart(qy.week);
    const sunday = addDays(monday, 6);
    const shifts = (await q(db(), `${SHIFT_SELECT} WHERE s.location_id=$1 AND s.deleted_at IS NULL AND s.shift_date BETWEEN $2 AND $3 ORDER BY s.shift_date, s.start_time, s.role_group, s.id`, [qy.location, monday, sunday])).map(shiftDto);
    // Shifts the home's own staff are working at other homes this week (shown greyed)
    const elsewhere = (await q(db(), `${SHIFT_SELECT} WHERE s.location_id <> $1 AND s.deleted_at IS NULL AND s.shift_date BETWEEN $2 AND $3 AND e.base_location_id = $1 ORDER BY s.shift_date`, [qy.location, monday, sunday])).map(shiftDto);
    const assignedIds = [...new Set(shifts.map((s) => s.employeeId).filter(Boolean))] as number[];
    const employees = await q(db(), `SELECT e.id, e.first_name || ' ' || e.last_name AS name, e.first_name, e.last_name, jr.name AS job_title, jr.code AS job_code, jr.role_group, jr.sort_order AS role_sort,
        d.rota_section AS section, e.base_location_id, bl.name AS base_home, e.contract_type, e.contracted_minutes_week,
        COALESCE((SELECT array_agg(a.label) FROM employee_authorised_role a WHERE a.employee_id=e.id AND a.withdrawn_at IS NULL), '{}') AS authorised_roles,
        COALESCE((SELECT array_agg(a.role_group) FROM employee_authorised_role a WHERE a.employee_id=e.id AND a.withdrawn_at IS NULL), '{}') AS authorised_groups,
        COALESCE((SELECT json_agg(json_build_object('text', r.operational_text, 'kind', r.kind, 'validTo', r.valid_to)) FROM restriction r WHERE r.employee_id=e.id AND r.ended_at IS NULL AND (r.valid_to IS NULL OR r.valid_to >= $3)), '[]') AS restrictions,
        COALESCE((SELECT json_agg(json_build_object('start', a.start_date, 'end', a.end_date, 'sickness', at.is_sickness, 'type', at.name)) FROM absence a JOIN absence_type at ON at.code=a.kind WHERE a.status <> 'cancelled' AND a.employee_id=e.id AND a.end_date >= $3 AND a.start_date <= $4), '[]') AS absences,
        COALESCE((SELECT json_agg(json_build_object('start', lr.start_date, 'end', lr.end_date, 'status', lr.status)) FROM leave_request lr WHERE lr.employee_id=e.id AND lr.status IN ('approved','cancellation_requested','requested') AND lr.end_date >= $3 AND lr.start_date <= $4), '[]') AS leave
        FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN department d ON d.id=jr.department_id JOIN location bl ON bl.id=e.base_location_id
        WHERE e.is_active AND jr.code <> 'MAINTENANCE' AND (e.base_location_id=$1 OR e.id = ANY($2)) ORDER BY jr.sort_order, e.last_name, e.first_name`, [qy.location, assignedIds, monday, sunday]);
    const cov = await coverage(db(), qy.location, monday, sunday);
    const hz = await horizon(db(), qy.location);
    const pubs = await q(db(), `SELECT p.id, p.rota_section, p.date_from, p.date_to, p.published_at, ua.display_name AS published_by, p.shift_count FROM publication p JOIN user_account ua ON ua.id=p.published_by
        WHERE p.location_id=$1 AND p.date_to >= $2 AND p.date_from <= $3 ORDER BY p.published_at DESC`, [qy.location, monday, sunday]);
    const settings = await loadSettings(db());
    return { location: qy.location, monday, days: weekDays(monday), shifts, elsewhere, employees, coverage: cov, horizon: hz, publications: pubs,
      settings: { minRestHours: settings.minRestHours, maxWeeklyHours: settings.maxWeeklyHours, overtimeThresholdHours: settings.overtimeThresholdHours },
      can: { edit: can(u, 'rota.edit', qy.location), publish: can(u, 'rota.publish', qy.location), editPublished: can(u, 'rota.edit_published', qy.location),
        staffing: can(u, 'rota.staffing', qy.location), absence: can(u, 'absence.record', qy.location), cover: can(u, 'cover.send', qy.location), approve: can(u, 'cover.approve', qy.location),
        actuals: can(u, 'actuals.enter', qy.location) } };
  });

  app.get('/rota/overview', async (req) => {
    const qy = z.object({ location: zId, from: zDate, weeks: z.coerce.number().int().min(1).max(8).default(4) }).parse(req.query);
    requirePerm(userOf(req), 'rota.view', qy.location);
    const from = weekStart(qy.from);
    const to = addDays(from, qy.weeks * 7 - 1);
    const cov = await coverage(db(), qy.location, from, to);
    const status = await q(db(), `SELECT shift_date, rota_section, count(*)::int AS total, count(*) FILTER (WHERE status='draft')::int AS drafts, count(*) FILTER (WHERE employee_id IS NULL)::int AS vacant,
        count(*) FILTER (WHERE changed_after_publish)::int AS changed FROM shift WHERE location_id=$1 AND deleted_at IS NULL AND shift_date BETWEEN $2 AND $3 GROUP BY 1,2`, [qy.location, from, to]);
    return { from, to, coverage: cov, status, horizon: await horizon(db(), qy.location) };
  });

  app.get('/rota/horizon', async (req) => {
    const u = requirePerm(userOf(req), 'rota.view');
    const scope = scopeFor(u, 'rota.view');
    const homes = await q(db(), `SELECT id, name FROM location WHERE kind='home' AND ($1::int[] IS NULL OR id = ANY($1)) ORDER BY sort_order`, [scopeSql(scope)]);
    return Promise.all(homes.map(async (h) => ({ ...h, ...(await horizon(db(), h.id)) })));
  });

  // ------------------------------------------------------------------ shifts
  app.post('/shifts', async (req) => {
    const b = z.object({ locationId: zId, date: zDate, shiftTypeId: zId.nullable().optional(), start: zTime.optional(), end: zTime.optional(), roleGroup: z.string(),
      employeeId: zId.nullable().optional(), acks: zAcks, notes: z.string().max(500).optional(), count: z.number().int().min(1).max(10).default(1) }).parse(req.body);
    const u = userOf(req);
    return tx(async (c) => {
      const created = [];
      for (let i = 0; i < b.count; i++) {
        const r = await createShift(c, u, { ...b, employeeId: i === 0 ? b.employeeId : null });
        if (r.allocation && !r.allocation.ok) {
          // Roll back: the person could not be placed
          throw new HttpError(409, 'This person cannot be placed on the shift without a decision.', r.allocation);
        }
        created.push(r.shift);
      }
      return { shifts: created };
    });
  });

  app.get('/shifts/:id', async (req) => {
    const id = idParam(req);
    const s = await getShift(db(), id);
    const u = requirePerm(userOf(req), 'rota.view', s.locationId);
    const history = await q(db(), `SELECT occurred_at, actor_name, action, summary, reason FROM audit_event WHERE entity_type='shift' AND entity_id=$1 ORDER BY id DESC`, [String(id)]);
    const overrides = await q(db(), `SELECT so.check_code, so.message, so.reason, ua.display_name AS by, so.created_at FROM shift_override so JOIN user_account ua ON ua.id=so.created_by WHERE so.shift_id=$1 AND so.employee_id IS NOT DISTINCT FROM $2 ORDER BY so.id`, [id, s.employeeId]);
    const cover = await listCoverRequests(db(), u, [s.locationId], 'all');
    const actual = await one(db(), `SELECT a.*, ua.display_name AS entered_by_name FROM actual_time a JOIN user_account ua ON ua.id=a.entered_by WHERE shift_id=$1`, [id]);
    let checks = null;
    if (s.employeeId) {
      const ctx = (await loadEmpCtx(db(), [s.employeeId], s.date, s.date, [id])).get(s.employeeId)!;
      checks = runChecks(ctx, await loadTargetShift(db(), id), await loadSettings(db()));
    }
    return { shift: s, history, overrides, coverRequests: cover.filter((c) => c.shift_id === id), actual, checks };
  });

  app.post('/shifts/:id/check', async (req) => {
    const id = idParam(req);
    const b = z.object({ employeeId: zId }).parse(req.body);
    const s = await getShift(db(), id);
    const u = requirePerm(userOf(req), 'rota.view', s.locationId);
    const ctx = (await loadEmpCtx(db(), [b.employeeId], s.date, s.date, [id])).get(b.employeeId);
    if (!ctx) throw new HttpError(404, 'Employee not found.');
    return { checks: runChecks(ctx, await loadTargetShift(db(), id), await loadSettings(db())), canOverrideHome: can(u, 'rota.override_home', s.locationId) };
  });

  app.post('/shifts/:id/assign', async (req, reply) => {
    const id = idParam(req);
    const b = z.object({ employeeId: zId, acks: zAcks, reason: z.string().max(500).optional() }).parse(req.body);
    const res = await tx((c) => allocate(c, userOf(req), id, b.employeeId, b.acks, { reason: b.reason }));
    if (!res.ok) return reply.status(409).send({ error: res.blocks.length ? 'This person cannot be placed on this shift.' : 'Please confirm the warnings with a reason.', details: res });
    return { ok: true, shift: await getShift(db(), id), checks: res.checks };
  });

  app.post('/shifts/:id/unassign', async (req) => {
    const id = idParam(req);
    const b = z.object({ reason: z.string().trim().min(1, 'Please give a reason') }).parse(req.body);
    return tx((c) => unassign(c, userOf(req), id, b.reason, 'removed'));
  });

  app.patch('/shifts/:id', async (req) => {
    const id = idParam(req);
    const b = z.object({ start: zTime, end: zTime, unpaidBreakMinutes: z.number().int().min(0).max(180).optional(), paidBreakMinutes: z.number().int().min(0).max(180).optional(),
      notes: z.string().max(500).optional(), reason: z.string().max(500).optional(), acks: zAcks }).parse(req.body);
    return tx((c) => updateShiftTimes(c, userOf(req), id, b));
  });

  app.delete('/shifts/:id', async (req) => {
    const id = idParam(req);
    const b = z.object({ reason: z.string().trim().min(1, 'Please give a reason') }).parse(req.body ?? {});
    await tx((c) => deleteShift(c, userOf(req), id, b.reason));
    return { ok: true };
  });

  app.post('/rota/copy-week', async (req) => {
    const b = z.object({ locationId: zId, fromWeek: zDate, toWeek: zDate, sections: z.array(z.string()).min(1) }).parse(req.body);
    return tx((c) => copyWeek(c, userOf(req), b.locationId, b.fromWeek, b.toWeek, b.sections));
  });
  // Saved rota patterns
  app.get('/rota/patterns', async (req) => {
    const qy = z.object({ location: zId }).parse(req.query);
    return listPatterns(db(), userOf(req), qy.location);
  });
  app.get('/rota/patterns/:id', async (req) => getPattern(db(), userOf(req), idParam(req)));
  app.post('/rota/patterns', async (req) => {
    const b = z.object({ locationId: zId, name: z.string().min(1).max(80), description: z.string().max(300).optional(), fromWeek: zDate,
      weeks: z.number().int().min(1).max(MAX_PATTERN_WEEKS), sections: z.array(z.string()).min(1), withPeople: z.boolean() }).parse(req.body);
    return tx((c) => savePattern(c, userOf(req), b));
  });
  app.post('/rota/patterns/:id/apply', async (req) => {
    const b = z.object({ firstWeek: zDate, weeks: z.number().int().min(1).max(MAX_APPLY_WEEKS), startAtWeek: z.number().int().min(1).max(MAX_PATTERN_WEEKS).optional(),
      withPeople: z.boolean().optional() }).parse(req.body);
    return tx((c) => applyPattern(c, userOf(req), idParam(req), b));
  });
  app.patch('/rota/patterns/:id', async (req) => {
    const b = z.object({ name: z.string().min(1).max(80).optional(), description: z.string().max(300).optional() }).parse(req.body);
    return tx((c) => updatePattern(c, userOf(req), idParam(req), b));
  });
  app.post('/rota/patterns/:id/remove', async (req) => tx((c) => archivePattern(c, userOf(req), idParam(req))));
  app.post('/rota/fill-from-guide', async (req) => {
    const b = z.object({ locationId: zId, week: zDate, sections: z.array(z.string()).min(1) }).parse(req.body);
    return tx((c) => fillFromGuide(c, userOf(req), b.locationId, weekStart(b.week), b.sections));
  });
  app.post('/rota/publish', async (req) => {
    const b = z.object({ locationId: zId, sections: z.array(z.string()).min(1), from: zDate, to: zDate }).parse(req.body);
    return tx((c) => publish(c, userOf(req), b.locationId, b.sections, b.from, b.to));
  });
  app.post('/rota/variation', async (req) => {
    const b = z.object({ locationId: zId, date: zDate, shiftTypeId: zId, reason: z.string().trim().min(3, 'Please give a reason') }).parse(req.body);
    await tx((c) => recordVariation(c, userOf(req), b.locationId, b.date, b.shiftTypeId, b.reason));
    return { ok: true };
  });

  app.get('/rota/publications', async (req) => {
    const qy = z.object({ location: zId }).parse(req.query);
    requirePerm(userOf(req), 'rota.view', qy.location);
    return q(db(), `SELECT p.id, p.rota_section, rs.name AS section_name, p.date_from, p.date_to, p.published_at, ua.display_name AS published_by, p.shift_count
        FROM publication p JOIN user_account ua ON ua.id=p.published_by JOIN rota_section rs ON rs.code=p.rota_section WHERE p.location_id=$1 ORDER BY p.published_at DESC, p.id DESC`, [qy.location]);
  });
  app.get('/rota/publications/:id', async (req) => {
    const id = idParam(req);
    const p = await one(db(), `SELECT p.*, ua.display_name AS published_by_name, l.name AS location_name FROM publication p JOIN user_account ua ON ua.id=p.published_by JOIN location l ON l.id=p.location_id WHERE p.id=$1`, [id]);
    if (!p) throw new HttpError(404, 'Not found.');
    requirePerm(userOf(req), 'rota.view', p.location_id);
    const current = (await q(db(), `${SHIFT_SELECT} WHERE s.location_id=$1 AND s.rota_section=$2 AND s.shift_date BETWEEN $3 AND $4 ORDER BY s.shift_date, s.start_time`, [p.location_id, p.rota_section, p.date_from, p.date_to])).map(shiftDto);
    const raw = await q(db(), `SELECT id, deleted_at FROM shift WHERE location_id=$1 AND rota_section=$2 AND shift_date BETWEEN $3 AND $4`, [p.location_id, p.rota_section, p.date_from, p.date_to]);
    const deleted = new Set(raw.filter((r) => r.deleted_at).map((r) => r.id));
    const changes = (p.snapshot as any[]).map((snap) => {
      const cur = current.find((c) => c.id === snap.id);
      if (!cur || deleted.has(snap.id)) return { ...snap, change: 'removed' };
      if ((cur.employeeId ?? null) !== (snap.employeeId ?? snap.employee_id ?? null) || cur.start !== snap.start || cur.end !== snap.end) return { ...snap, change: 'changed', now: { employee: cur.employeeName, start: cur.start, end: cur.end } };
      return { ...snap, change: null };
    });
    const added = current.filter((c) => !(p.snapshot as any[]).some((s) => s.id === c.id) && !deleted.has(c.id)).map((c) => ({ id: c.id, date: c.date, start: c.start, end: c.end, employee: c.employeeName, role: c.roleGroupName, change: 'added' }));
    return { publication: { ...p, snapshot: undefined }, rows: [...changes, ...added] };
  });

  // ------------------------------------------------------------------ employees
  app.get('/employees', async (req) => {
    const qy = z.object({ location: zId.optional() }).parse(req.query);
    const u = requirePerm(userOf(req), 'employee.view', qy.location ?? null);
    const scope = scopeFor(u, 'employee.view');
    return q(db(), `SELECT e.id, e.employee_no, e.first_name || ' ' || e.last_name AS name, jr.name AS job_title, jr.code AS job_code, d.name AS department, bl.name AS base_home, e.base_location_id,
        e.contract_type, e.contracted_minutes_week,
        COALESCE((SELECT json_agg(l.name ORDER BY l.sort_order) FROM employee_location_authorisation a JOIN location l ON l.id=a.location_id WHERE a.employee_id=e.id AND a.withdrawn_at IS NULL), '[]') AS homes,
        COALESCE((SELECT json_agg(a.label) FROM employee_authorised_role a WHERE a.employee_id=e.id AND a.withdrawn_at IS NULL), '[]') AS authorised_roles,
        COALESCE((SELECT json_agg(json_build_object('text', r.operational_text, 'validTo', r.valid_to)) FROM restriction r WHERE r.employee_id=e.id AND r.ended_at IS NULL AND (r.valid_to IS NULL OR r.valid_to >= CURRENT_DATE)), '[]') AS restrictions
        FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN department d ON d.id=jr.department_id JOIN location bl ON bl.id=e.base_location_id
        WHERE e.is_active AND ($1::int IS NULL OR e.base_location_id=$1 OR EXISTS (SELECT 1 FROM employee_location_authorisation a WHERE a.employee_id=e.id AND a.location_id=$1 AND a.withdrawn_at IS NULL))
          AND ($2::int[] IS NULL OR e.base_location_id = ANY($2) OR EXISTS (SELECT 1 FROM employee_location_authorisation a WHERE a.employee_id=e.id AND a.location_id = ANY($2) AND a.withdrawn_at IS NULL))
        ORDER BY bl.sort_order, jr.sort_order, e.last_name`, [qy.location ?? null, scopeSql(scope)]);
  });

  app.get('/employees/:id', async (req) => {
    const id = idParam(req);
    const e = await one(db(), `SELECT e.*, jr.name AS job_title, bl.name AS base_home FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN location bl ON bl.id=e.base_location_id WHERE e.id=$1`, [id]);
    if (!e) throw new HttpError(404, 'Employee not found.');
    // Same rule as the employee list: visible to anyone who may view employees at the base home
    // or at a home the employee is currently authorised to work at.
    const authorisedHomes = (await q(db(), `SELECT location_id FROM employee_location_authorisation WHERE employee_id=$1 AND withdrawn_at IS NULL`, [id])).map((r: any) => Number(r.location_id));
    const viewer = userOf(req);
    const visibleAt = [e.base_location_id, ...authorisedHomes].find((loc) => viewer && can(viewer, 'employee.view', loc));
    const u = requirePerm(viewer, 'employee.view', visibleAt ?? e.base_location_id);
    const seeReasons = can(u, 'restriction.reasons');
    const restrictions = await q(db(), `SELECT r.id, r.kind, r.params, r.operational_text, r.valid_from, r.valid_to, r.ended_at, r.created_at ${seeReasons ? ', rc.reason AS confidential_reason' : ''}
        FROM restriction r ${seeReasons ? 'LEFT JOIN restriction_confidential rc ON rc.restriction_id=r.id' : ''} WHERE r.employee_id=$1 ORDER BY r.ended_at NULLS FIRST, r.id`, [id]);
    if (seeReasons && restrictions.length) {
      await audit(db(), u, { action: 'restricted.viewed', entityType: 'employee', entityId: id, locationId: e.base_location_id, summary: `Viewed confidential restriction reasons for ${e.first_name} ${e.last_name}` });
    }
    const homes = await q(db(), `SELECT a.id, l.name AS location, a.location_id, a.granted_by_name, a.granted_at, a.withdrawn_by_name, a.withdrawn_at, a.reason FROM employee_location_authorisation a JOIN location l ON l.id=a.location_id WHERE a.employee_id=$1 ORDER BY a.granted_at`, [id]);
    const roles = await q(db(), `SELECT a.id, a.role_group, a.label, a.granted_at, a.withdrawn_at, a.note FROM employee_authorised_role a WHERE a.employee_id=$1`, [id]);
    const absences = await q(db(), `SELECT a.id, a.kind, a.start_date, a.end_date, a.notes, ua.display_name AS recorded_by, a.created_at FROM absence a JOIN user_account ua ON ua.id=a.recorded_by WHERE a.employee_id=$1 ORDER BY a.start_date DESC`, [id]);
    const pattern = await q(db(), `SELECT weekday, start_time, end_time, unpaid_break_minutes FROM fixed_working_pattern WHERE employee_id=$1 ORDER BY weekday`, [id]);
    const upcoming = (await q(db(), `${SHIFT_SELECT} WHERE s.employee_id=$1 AND s.deleted_at IS NULL AND s.shift_date >= $2 ORDER BY s.start_at LIMIT 40`, [id, londonDate(now())])).map(shiftDto);
    return { employee: { id: e.id, employeeNo: e.employee_no, name: `${e.first_name} ${e.last_name}`, jobTitle: e.job_title, baseHome: e.base_home, baseLocationId: e.base_location_id,
      contractType: e.contract_type, contractedMinutesWeek: e.contracted_minutes_week, email: e.email, phone: e.phone }, restrictions, homes, roles, absences, pattern, upcoming,
      can: { authorise: can(u, 'crosshome.authorise'), restrictions: can(u, 'restriction.manage'), reasons: seeReasons } };
  });

  app.post('/employees/:id/location-auth', async (req) => {
    const id = idParam(req);
    const b = z.object({ locationId: zId, reason: z.string().trim().min(3, 'Please give a reason') }).parse(req.body);
    const u = requirePerm(userOf(req), 'crosshome.authorise', b.locationId);
    return tx(async (c) => {
      const e = await one(c, `SELECT first_name || ' ' || last_name AS name FROM employee WHERE id=$1`, [id]);
      const l = await one(c, `SELECT name FROM location WHERE id=$1 AND kind='home'`, [b.locationId]);
      if (!e || !l) throw new HttpError(404, 'Not found.');
      const live = await one(c, `SELECT id FROM employee_location_authorisation WHERE employee_id=$1 AND location_id=$2 AND withdrawn_at IS NULL`, [id, b.locationId]);
      if (live) throw new HttpError(409, `${e.name} is already authorised at ${l.name}.`);
      const r = await one(c, `INSERT INTO employee_location_authorisation (employee_id, location_id, granted_by, granted_by_name, reason) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [id, b.locationId, u.id, u.displayName, b.reason]);
      await audit(c, u, { action: 'crosshome.authorised', entityType: 'employee', entityId: id, locationId: b.locationId, summary: `${e.name} authorised to work at ${l.name}`, reason: b.reason });
      return { id: r!.id };
    });
  });
  app.post('/location-auth/:id/withdraw', async (req) => {
    const id = idParam(req);
    const b = z.object({ reason: z.string().trim().min(3, 'Please give a reason') }).parse(req.body);
    return tx(async (c) => {
      const a = await one(c, `SELECT a.*, e.first_name || ' ' || e.last_name AS name, l.name AS location, e.base_location_id FROM employee_location_authorisation a JOIN employee e ON e.id=a.employee_id JOIN location l ON l.id=a.location_id WHERE a.id=$1`, [id]);
      if (!a || a.withdrawn_at) throw new HttpError(404, 'Authorisation not found.');
      const u = requirePerm(userOf(req), 'crosshome.authorise', a.location_id);
      if (a.location_id === a.base_location_id) throw new HttpError(409, 'The base home authorisation cannot be withdrawn here.');
      await c.query(`UPDATE employee_location_authorisation SET withdrawn_at=now(), withdrawn_by=$2, withdrawn_by_name=$3 WHERE id=$1`, [id, u.id, u.displayName]);
      await audit(c, u, { action: 'crosshome.withdrawn', entityType: 'employee', entityId: a.employee_id, locationId: a.location_id, summary: `${a.name}'s authorisation to work at ${a.location} withdrawn`, reason: b.reason });
      return { ok: true };
    });
  });

  app.post('/employees/:id/restrictions', async (req) => {
    const id = idParam(req);
    const b = z.object({ kind: z.enum(['no_nights', 'no_days', 'max_hours', 'time_window', 'no_role', 'no_duty']), params: z.record(z.string(), z.any()).default({}),
      operationalText: z.string().trim().min(3), confidentialReason: z.string().trim().optional(), validFrom: zDate.nullable().optional(), validTo: zDate.nullable().optional() }).parse(req.body);
    const u = requirePerm(userOf(req), 'restriction.manage');
    return tx(async (c) => {
      const e = await one(c, `SELECT first_name || ' ' || last_name AS name, base_location_id FROM employee WHERE id=$1`, [id]);
      if (!e) throw new HttpError(404, 'Employee not found.');
      const r = await one(c, `INSERT INTO restriction (employee_id, kind, params, operational_text, valid_from, valid_to, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [id, b.kind, JSON.stringify(b.params), b.operationalText, b.validFrom ?? null, b.validTo ?? null, u.id]);
      if (b.confidentialReason) await c.query(`INSERT INTO restriction_confidential VALUES ($1,$2)`, [r!.id, b.confidentialReason]);
      await audit(c, u, { action: 'restriction.added', entityType: 'employee', entityId: id, locationId: e.base_location_id, summary: `Working restriction added for ${e.name}: ${b.operationalText}`, after: { kind: b.kind, params: b.params, validTo: b.validTo } });
      return { id: r!.id };
    });
  });
  app.post('/restrictions/:id/end', async (req) => {
    const id = idParam(req);
    const u = requirePerm(userOf(req), 'restriction.manage');
    return tx(async (c) => {
      const r = await one(c, `SELECT r.*, e.first_name || ' ' || e.last_name AS name, e.base_location_id FROM restriction r JOIN employee e ON e.id=r.employee_id WHERE r.id=$1`, [id]);
      if (!r || r.ended_at) throw new HttpError(404, 'Restriction not found.');
      await c.query(`UPDATE restriction SET ended_at=now(), ended_by=$2 WHERE id=$1`, [id, u.id]);
      await audit(c, u, { action: 'restriction.ended', entityType: 'employee', entityId: r.employee_id, locationId: r.base_location_id, summary: `Working restriction ended for ${r.name}: ${r.operational_text}` });
      return { ok: true };
    });
  });

  // ------------------------------------------------------------------ sickness and cover
  app.post('/absences', async (req) => {
    const b = z.object({ employeeId: zId, startDate: zDate, endDate: zDate, notes: z.string().max(500).optional(), confidentialDetail: z.string().max(500).optional() }).parse(req.body);
    return tx((c) => recordSickness(c, userOf(req), b));
  });
  app.get('/absences', async (req) => {
    const qy = z.object({ location: zId }).parse(req.query);
    requirePerm(userOf(req), 'absence.record', qy.location);
    return q(db(), `SELECT a.id, a.employee_id, e.first_name || ' ' || e.last_name AS name, jr.name AS job_title, a.start_date, a.end_date, a.notes, ua.display_name AS recorded_by, a.created_at,
        (SELECT count(*)::int FROM shift s WHERE s.vacated_employee_id=a.employee_id AND s.vacancy_reason='sickness' AND s.shift_date BETWEEN a.start_date AND a.end_date AND s.deleted_at IS NULL) AS shifts_vacated
        FROM absence a JOIN employee e ON e.id=a.employee_id JOIN job_role jr ON jr.id=e.job_role_id JOIN user_account ua ON ua.id=a.recorded_by WHERE e.base_location_id=$1 ORDER BY a.created_at DESC LIMIT 50`, [qy.location]);
  });
  app.get('/vacancies', async (req) => {
    const qy = z.object({ location: zId.optional(), days: z.coerce.number().int().min(1).max(90).default(28) }).parse(req.query);
    const u = requirePerm(userOf(req), 'rota.view', qy.location ?? null);
    const scope = qy.location ? [qy.location] : scopeFor(u, 'rota.view');
    const today = londonDate(now());
    return (await q(db(), `${SHIFT_SELECT} WHERE s.deleted_at IS NULL AND s.employee_id IS NULL AND s.start_at > $1 AND s.shift_date <= $2 AND ($3::int[] IS NULL OR s.location_id = ANY($3)) ORDER BY s.start_at`,
      [now(), addDays(today, qy.days - 1), scopeSql(scope)])).map(shiftDto);
  });
  app.get('/shifts/:id/candidates', async (req) => candidates(db(), userOf(req), idParam(req)));
  app.post('/shifts/:id/cover-requests', async (req) => {
    const id = idParam(req);
    const b = z.object({ audience: z.enum(['selected', 'suitable_group']), employeeIds: z.array(zId).optional(), message: z.string().max(300).optional(), helpRequestId: zId.optional() }).parse(req.body);
    return tx((c) => sendCoverRequest(c, userOf(req), id, b));
  });
  app.get('/cover-requests', async (req) => {
    const qy = z.object({ status: z.enum(['open', 'filled', 'cancelled', 'all']).default('open'), location: zId.optional() }).parse(req.query);
    const u = requirePerm(userOf(req), 'rota.view', qy.location ?? null);
    return listCoverRequests(db(), u, qy.location ? [qy.location] : scopeFor(u, 'rota.view'), qy.status);
  });
  app.post('/cover-requests/:id/approve', async (req, reply) => {
    const id = idParam(req);
    const b = z.object({ employeeId: zId, acks: zAcks }).parse(req.body);
    const res: any = await tx((c) => approveCover(c, userOf(req), id, b.employeeId, b.acks));
    if (!res.ok) return reply.status(409).send({ error: res.blocks.length ? 'This person cannot be given the shift.' : 'Please confirm the warnings with a reason.', details: res });
    return res;
  });
  app.post('/cover-requests/:id/cancel', async (req) => { await tx((c) => cancelCover(c, userOf(req), idParam(req))); return { ok: true }; });

  app.get('/help-requests', async (req) => {
    const u = requirePerm(userOf(req), 'rota.view');
    const scope = scopeFor(u, 'rota.view');
    const rows = await q(db(), `SELECT h.id, h.shift_id, h.message, h.status, h.created_at, h.resolution, e.first_name || ' ' || e.last_name AS employee_name, s.location_id
        FROM help_request h JOIN employee e ON e.id=h.employee_id JOIN shift s ON s.id=h.shift_id WHERE ($1::int[] IS NULL OR s.location_id = ANY($1)) ORDER BY (h.status='open') DESC, h.created_at DESC LIMIT 100`, [scopeSql(scope)]);
    return Promise.all(rows.map(async (r) => ({ ...r, shift: await getShift(db(), r.shift_id).catch(() => null) })));
  });
  app.post('/help-requests/:id/decide', async (req) => {
    const b = z.object({ decision: z.enum(['declined', 'resolved']), note: z.string().max(300).default('') }).parse(req.body);
    await tx((c) => decideHelpRequest(c, userOf(req), idParam(req), b.decision, b.note));
    return { ok: true };
  });

  // ------------------------------------------------------------------ swaps (management)
  app.get('/swaps', async (req) => {
    const qy = z.object({ status: z.string().default('awaiting_manager') }).parse(req.query);
    const u = requirePerm(userOf(req), 'rota.view');
    const scope = scopeFor(u, 'rota.view');
    const list = await listSwaps(db(), `($1 = 'all' OR sw.status = $1) AND ($2::int[] IS NULL OR EXISTS (SELECT 1 FROM shift s WHERE s.id IN (sw.requester_shift_id, sw.colleague_shift_id) AND s.location_id = ANY($2)))`, [qy.status, scopeSql(scope)]);
    return Promise.all(list.map(async (s) => {
      if (s.status !== 'awaiting_manager' || !s.requesterShift || !s.colleagueShift) return s;
      const ev = await evaluateSwap(db(), s.requester.id, s.requesterShift, s.colleague.id, s.colleagueShift);
      return { ...s, evaluation: { valid: ev.valid, reasons: ev.reasons, warnings: ev.warnings.map((w) => w.message) }, canDecide: can(u, 'cover.approve', s.requesterShift.locationId) };
    }));
  });
  app.post('/swaps/:id/decide', async (req) => {
    const b = z.object({ approve: z.boolean(), reason: z.string().max(500).default('') }).parse(req.body);
    return tx((c) => managerDecide(c, userOf(req), idParam(req), b.approve, b.reason));
  });

  // ------------------------------------------------------------------ maintenance
  app.get('/maintenance', async (req) => {
    const u = requirePerm(userOf(req), 'callout.manage');
    const qy = z.object({ from: zDate.optional(), to: zDate.optional() }).parse(req.query);
    const today = londonDate(now());
    const recorders = await q(db(), `SELECT DISTINCT ua.id, ua.display_name FROM user_account ua JOIN user_role ur ON ur.user_id=ua.id JOIN role_permission rp ON rp.role_code=ur.role_code AND rp.permission_code='callout.manage' WHERE ua.is_active ORDER BY ua.display_name`);
    return { staff: await maintenanceStaff(db()), callOuts: await listCallOuts(db(), scopeFor(u, 'callout.manage'), qy.from ?? addDays(today, -62), qy.to ?? addDays(today, 31)), authorisers: recorders, canReview: can(u, 'payroll.review') };
  });
  app.post('/callouts', async (req) => {
    const b = z.object({ employeeId: zId, locationId: zId, date: zDate, start: zTime, end: zTime, reason: z.string().trim().min(3, 'Please give the reason'), authorisedByName: z.string().trim().min(2, 'Who authorised it?'), authorisedByUserId: zId.nullable().optional() }).parse(req.body);
    return tx((c) => recordCallOut(c, userOf(req), b));
  });
  app.post('/callouts/:id/review', async (req) => {
    const b = z.object({ status: z.enum(['reviewed', 'queried']), note: z.string().max(300).default('') }).parse(req.body);
    await tx((c) => reviewCallOut(c, userOf(req), idParam(req), b.status, b.note));
    return { ok: true };
  });

  // ------------------------------------------------------------------ hours and payroll preparation
  app.get('/hours', async (req) => {
    const qy = z.object({ location: zId, from: zDate, to: zDate }).parse(req.query);
    const u = requirePerm(userOf(req), 'payroll.view', qy.location);
    return { rows: await hoursSummary(db(), qy.location, qy.from, qy.to), plannedVsActual: await plannedVsActual(db(), qy.location, qy.from, qy.to), canReview: can(u, 'payroll.review', qy.location), canEnter: can(u, 'actuals.enter', qy.location) };
  });
  app.get('/pay-periods', async (req) => {
    requirePerm(userOf(req), 'payroll.view');
    const qy = z.object({ date: zDate.optional() }).parse(req.query);
    return payPeriods(db(), qy.date ?? londonDate(now()));
  });
  app.post('/shifts/:id/actual', async (req) => {
    const b = z.object({ start: zTime, end: zTime, unpaidBreakMinutes: z.number().int().min(0).max(180) }).parse(req.body);
    return tx((c) => enterActual(c, userOf(req), idParam(req), b));
  });
  app.post('/shifts/:id/actual/decide', async (req) => {
    const b = z.object({ decision: z.enum(['approved', 'queried']), note: z.string().max(300) }).parse(req.body);
    await tx((c) => decideActual(c, userOf(req), idParam(req), b.decision, b.note));
    return { ok: true };
  });

  // ------------------------------------------------------------------ audit
  app.get('/audit', async (req) => {
    const qy = z.object({ location: zId.optional(), action: z.string().optional(), entity: z.string().optional(), entityId: z.string().optional(), q: z.string().optional(),
      from: zDate.optional(), to: zDate.optional(), limit: z.coerce.number().int().min(1).max(500).default(200) }).parse(req.query);
    const u = requirePerm(userOf(req), 'audit.view', qy.location ?? null);
    const scope = scopeFor(u, 'audit.view');
    // Home-scoped users see their homes' events only (organisation-wide events need organisation scope)
    return q(db(), `SELECT a.id, a.occurred_at, a.actor_name, a.action, a.entity_type, a.entity_id, l.name AS location, a.summary, a.before, a.after, a.reason
        FROM audit_event a LEFT JOIN location l ON l.id=a.location_id
        WHERE ($1::int IS NULL OR a.location_id=$1) AND ($2::int[] IS NULL OR a.location_id = ANY($2))
          AND ($3::text IS NULL OR a.action LIKE $3 || '%') AND ($4::text IS NULL OR a.entity_type=$4) AND ($5::text IS NULL OR a.entity_id=$5)
          AND ($6::text IS NULL OR a.summary ILIKE '%' || $6 || '%' OR a.actor_name ILIKE '%' || $6 || '%' OR a.reason ILIKE '%' || $6 || '%')
          AND ($7::date IS NULL OR a.occurred_at >= $7::date) AND ($8::date IS NULL OR a.occurred_at < $8::date + 1)
        ORDER BY a.id DESC LIMIT $9`, [qy.location ?? null, scopeSql(scope), qy.action || null, qy.entity || null, qy.entityId || null, qy.q || null, qy.from ?? null, qy.to ?? null, qy.limit]);
  });

  // ------------------------------------------------------------------ notifications (any signed-in user)
  app.get('/notifications', async (req) => {
    const u = userOf(req);
    return q(db(), `SELECT id, kind, title, body, payload, created_at, read_at FROM notification WHERE user_id=$1 ORDER BY id DESC LIMIT 100`, [u.id]);
  });
  app.post('/notifications/:id/read', async (req) => {
    const u = userOf(req);
    await db().query(`UPDATE notification SET read_at=now() WHERE id=$1 AND user_id=$2 AND read_at IS NULL`, [idParam(req), u.id]);
    return { ok: true };
  });
  app.post('/notifications/read-all', async (req) => {
    const u = userOf(req);
    await db().query(`UPDATE notification SET read_at=now() WHERE user_id=$1 AND read_at IS NULL`, [u.id]);
    return { ok: true };
  });
}
