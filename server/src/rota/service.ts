import type pg from 'pg';
import type { Db } from '../db/pool.ts';
import { q, one } from '../db/pool.ts';
import { audit } from '../lib/audit.ts';
import { notifyEmployee } from '../lib/notify.ts';
import { now } from '../lib/clock.ts';
import { loadSettings } from '../lib/settings.ts';
import { addDays, daysBetween, londonDate, shiftInstants, weekStart, fmtMinutes } from '../lib/time.ts';
import { can, HttpError, requirePerm, type CurrentUser } from '../auth/permissions.ts';
import { evaluate, runChecks, type CheckResult } from './checks.ts';
import { loadEmpCtx, loadTargetShift } from './context.ts';
import { assertPeriodOpen } from '../payroll/service.ts';

export const SHIFT_SELECT = `
  SELECT s.id, s.location_id, l.name AS location_name, s.rota_section, s.shift_type_id, st.code AS shift_code, st.name AS shift_name, st.colour,
         s.shift_date, s.start_time, s.end_time, s.start_at, s.end_at, s.handover_minutes, s.paid_break_minutes, s.unpaid_break_minutes,
         s.role_group, rg.name AS role_group_name, s.duty_tags, s.employee_id, e.first_name || ' ' || e.last_name AS employee_name,
         jr.name AS employee_job_title, s.covering_label, s.status, s.publication_id, s.changed_after_publish, s.vacancy_reason,
         s.vacated_employee_id, ve.first_name || ' ' || ve.last_name AS vacated_employee_name, s.notes, s.updated_at,
         COALESCE(st.is_night, s.end_time <= s.start_time) AS is_night, COALESCE(st.breaks_confirmed, true) AS breaks_confirmed,
         (SELECT count(*) FROM cover_request cr WHERE cr.shift_id = s.id AND cr.status = 'open')::int AS open_cover_requests,
         (SELECT count(*) FROM shift_override so WHERE so.shift_id = s.id AND so.employee_id = s.employee_id)::int AS override_count
  FROM shift s JOIN location l ON l.id = s.location_id JOIN role_group rg ON rg.code = s.role_group
  LEFT JOIN shift_type st ON st.id = s.shift_type_id
  LEFT JOIN employee e ON e.id = s.employee_id LEFT JOIN job_role jr ON jr.id = e.job_role_id
  LEFT JOIN employee ve ON ve.id = s.vacated_employee_id`;

export function shiftDto(r: any) {
  const scheduled = Math.round((r.end_at.getTime() - r.start_at.getTime()) / 60000);
  return {
    id: r.id, locationId: r.location_id, locationName: r.location_name, section: r.rota_section, shiftTypeId: r.shift_type_id,
    shiftCode: r.shift_code, shiftName: r.shift_name ?? 'Custom', colour: r.colour ?? '#4A5568',
    date: r.shift_date, start: r.start_time, end: r.end_time, startAt: r.start_at, endAt: r.end_at,
    scheduledMinutes: scheduled, unpaidBreakMinutes: r.unpaid_break_minutes, paidBreakMinutes: r.paid_break_minutes,
    paidMinutes: scheduled - r.unpaid_break_minutes, handoverMinutes: r.handover_minutes, breaksConfirmed: r.breaks_confirmed,
    isNight: r.is_night, roleGroup: r.role_group, roleGroupName: r.role_group_name, dutyTags: r.duty_tags,
    employeeId: r.employee_id, employeeName: r.employee_name, employeeJobTitle: r.employee_job_title, coveringLabel: r.covering_label,
    status: r.status, changedAfterPublish: r.changed_after_publish, vacancyReason: r.vacancy_reason,
    vacatedEmployeeName: r.vacated_employee_name, notes: r.notes, openCoverRequests: r.open_cover_requests, overrideCount: r.override_count,
  };
}
export type ShiftDto = ReturnType<typeof shiftDto>;

export async function getShift(db: Db, id: number): Promise<ShiftDto> {
  const r = await one(db, `${SHIFT_SELECT} WHERE s.id = $1 AND s.deleted_at IS NULL`, [id]);
  if (!r) throw new HttpError(404, 'Shift not found.');
  return shiftDto(r);
}

function auditShape(s: ShiftDto) {
  return { date: s.date, start: s.start, end: s.end, role: s.roleGroupName, employee: s.employeeName, status: s.status, location: s.locationName };
}

/** Editing rules: drafts need rota.edit; published shifts need rota.edit_published and must not have started. */
function assertEditable(user: CurrentUser, s: { locationId: number; status: string; startAt: Date }) {
  requirePerm(user, 'rota.edit', s.locationId);
  if (s.status === 'published') {
    requirePerm(user, 'rota.edit_published', s.locationId);
    if (s.startAt.getTime() < now().getTime()) throw new HttpError(409, 'This shift has already started, so it can no longer be changed on the rota.');
  }
}

function describe(s: { date: string; start: string; end: string; locationName: string; roleGroupName: string }) {
  return `${s.locationName}, ${s.date} ${s.start}–${s.end} (${s.roleGroupName})`;
}

function coveringLabel(substantiveGroup: string | null, shiftGroup: string, shiftGroupName: string) {
  return substantiveGroup === shiftGroup ? null : `Covering ${shiftGroupName}`;
}

export interface AllocationResult {
  ok: boolean;
  checks: CheckResult[];
  blocks: CheckResult[];
  missing: CheckResult[];
}

/** Run checks for placing an employee on a shift and, if allowed, save it with overrides and audit. */
export async function allocate(c: pg.PoolClient, user: CurrentUser, shiftId: number, employeeId: number, acks: Record<string, string>,
  opts: { action?: string; reason?: string; excludeShiftIds?: number[]; skipEditCheck?: boolean; silent?: boolean } = {}): Promise<AllocationResult> {
  const target = await loadTargetShift(c, shiftId);
  if (target.deleted) throw new HttpError(404, 'Shift not found.');
  if (!opts.skipEditCheck) assertEditable(user, target);
  await assertPeriodOpen(c, target.shiftDate, 'This shift');
  const settings = await loadSettings(c);
  const ctx = (await loadEmpCtx(c, [employeeId], target.shiftDate, target.shiftDate, [shiftId, ...(opts.excludeShiftIds ?? [])])).get(employeeId);
  if (!ctx) throw new HttpError(404, 'Employee not found.');
  const checks = runChecks(ctx, target, settings);
  const ev = evaluate(checks, acks, can(user, 'rota.override_home', target.locationId));
  if (!ev.ok) return { ok: false, checks, blocks: ev.blocks, missing: ev.missing };

  const before = await getShift(c, shiftId);
  const label = coveringLabel(ctx.substantiveGroup, target.roleGroup, target.roleGroupName);
  await c.query(`UPDATE shift SET employee_id = $2, covering_label = $3, vacancy_reason = NULL,
      changed_after_publish = (status = 'published'), updated_at = now() WHERE id = $1`, [shiftId, employeeId, label]);
  await c.query(`DELETE FROM shift_override WHERE shift_id = $1 AND employee_id <> $2`, [shiftId, employeeId]);
  for (const a of ev.acknowledged) {
    await c.query(`INSERT INTO shift_override (shift_id, employee_id, check_code, message, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6)`,
      [shiftId, employeeId, a.code, a.message, acks[a.code].trim(), user.id]);
    await audit(c, user, { action: a.level === 'override' ? 'rota.override_home' : 'rota.warning_acknowledged', entityType: 'shift', entityId: shiftId, locationId: target.locationId,
      summary: `${a.level === 'override' ? 'Overrode' : 'Acknowledged'}: ${a.message}`, reason: acks[a.code].trim() });
  }
  const after = await getShift(c, shiftId);
  await audit(c, user, { action: opts.action ?? 'shift.assigned', entityType: 'shift', entityId: shiftId, locationId: target.locationId,
    summary: `${after.employeeName} assigned to ${describe(after)}${label ? ` (${label})` : ''}`, before: auditShape(before), after: auditShape(after), reason: opts.reason });
  if (after.status === 'published' && !opts.silent) {
    await notifyEmployee(c, employeeId, 'shift.assigned', 'New shift on your rota', `${describe(after)} has been added to your rota.`, { shiftId });
    if (before.employeeId && before.employeeId !== employeeId) {
      await notifyEmployee(c, before.employeeId, 'shift.removed', 'Shift removed from your rota', `${describe(before)} has been removed from your rota.`, { shiftId });
    }
  }
  return { ok: true, checks, blocks: [], missing: [] };
}

export async function unassign(c: pg.PoolClient, user: CurrentUser, shiftId: number, reason: string, vacancyReason = 'removed', opts: { skipEditCheck?: boolean; notify?: boolean } = {}) {
  const before = await getShift(c, shiftId);
  if (!opts.skipEditCheck) assertEditable(user, { ...before, startAt: new Date(before.startAt) });
  if (!before.employeeId) return before;
  await assertPeriodOpen(c, before.date, 'This shift');
  await c.query(`UPDATE shift SET employee_id = NULL, covering_label = NULL, vacancy_reason = $2, vacated_employee_id = $3,
      changed_after_publish = (status = 'published'), updated_at = now() WHERE id = $1`, [shiftId, vacancyReason, before.employeeId]);
  const after = await getShift(c, shiftId);
  await audit(c, user, { action: 'shift.vacated', entityType: 'shift', entityId: shiftId, locationId: before.locationId,
    summary: `${before.employeeName} removed from ${describe(before)}; shift is now vacant`, before: auditShape(before), after: auditShape(after), reason });
  if (before.status === 'published' && opts.notify !== false) {
    await notifyEmployee(c, before.employeeId, 'shift.removed', 'Shift removed from your rota', `${describe(before)} has been removed from your rota.`, { shiftId });
  }
  return after;
}

export interface CreateShiftInput {
  locationId: number;
  date: string;
  shiftTypeId?: number | null;
  start?: string;
  end?: string;
  roleGroup: string;
  employeeId?: number | null;
  acks?: Record<string, string>;
  notes?: string;
}

export async function createShift(c: pg.PoolClient, user: CurrentUser, input: CreateShiftInput) {
  requirePerm(user, 'rota.edit', input.locationId);
  await assertPeriodOpen(c, input.date, 'This shift');
  let section: string, start: string, end: string, handover = 0, paidBreak = 0, unpaidBreak = 0, typeId: number | null = null;
  const rg = await one(c, `SELECT code, name, rota_section FROM role_group WHERE code = $1`, [input.roleGroup]);
  if (!rg || !rg.rota_section) throw new HttpError(400, 'Unknown role for a rota shift.');
  if (input.shiftTypeId) {
    const st = await one(c, `SELECT * FROM shift_type WHERE id = $1 AND location_id = $2`, [input.shiftTypeId, input.locationId]);
    if (!st) throw new HttpError(400, 'That shift type does not belong to this home.');
    if (st.rota_section !== rg.rota_section) throw new HttpError(400, `${rg.name} positions cannot be added to a ${st.name} shift.`);
    section = st.rota_section; typeId = st.id;
    start = input.start ?? st.start_time; end = input.end ?? st.end_time;
    handover = st.handover_minutes; paidBreak = st.paid_break_minutes; unpaidBreak = st.unpaid_break_minutes;
  } else {
    if (!input.start || !input.end) throw new HttpError(400, 'Start and finish times are required.');
    section = rg.rota_section; start = input.start; end = input.end;
  }
  const times = shiftInstants(input.date, start, end);
  if (times.startAt.getTime() < now().getTime()) throw new HttpError(409, 'Shifts cannot be added in the past.');
  const duties = defaultDuties(input.roleGroup);
  // A new shift in a range that is already published goes live straight away (changes are allowed up to shift start)
  const pub = await one(c, `SELECT id FROM publication WHERE location_id = $1 AND rota_section = $2 AND $3 BETWEEN date_from AND date_to ORDER BY id DESC LIMIT 1`, [input.locationId, section, input.date]);
  if (pub) requirePerm(user, 'rota.edit_published', input.locationId);
  const row = await one(c, `INSERT INTO shift (location_id, rota_section, shift_type_id, shift_date, start_time, end_time, start_at, end_at,
      handover_minutes, paid_break_minutes, unpaid_break_minutes, role_group, duty_tags, status, publication_id, changed_after_publish, notes, created_by, vacancy_reason)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING id`,
    [input.locationId, section, typeId, input.date, start, end, times.startAt, times.endAt, handover, paidBreak, unpaidBreak, input.roleGroup, duties,
      pub ? 'published' : 'draft', pub?.id ?? null, !!pub, input.notes ?? '', user.id, input.employeeId ? null : 'unfilled']);
  const created = await getShift(c, row!.id);
  await audit(c, user, { action: 'shift.created', entityType: 'shift', entityId: created.id, locationId: input.locationId,
    summary: `${created.status === 'published' ? 'Published' : 'Draft'} ${created.roleGroupName} shift added: ${describe(created)}`, after: auditShape(created) });
  if (input.employeeId) {
    const res = await allocate(c, user, created.id, input.employeeId, input.acks ?? {});
    if (!res.ok) return { shift: created, allocation: res };
  }
  return { shift: await getShift(c, created.id), allocation: null };
}

export function defaultDuties(roleGroup: string): string[] {
  if (roleGroup === 'SENIOR') return ['Medication administration', 'Shift lead'];
  if (roleGroup === 'CARE') return ['Personal care', 'Moving and handling'];
  if (roleGroup === 'CHEF') return ['Food preparation'];
  if (roleGroup === 'KITCHEN_ASSISTANT') return ['Food preparation'];
  if (roleGroup === 'HSK_DOM') return ['Cleaning'];
  return [];
}

export async function updateShiftTimes(c: pg.PoolClient, user: CurrentUser, id: number, input: { start: string; end: string; unpaidBreakMinutes?: number; paidBreakMinutes?: number; notes?: string; reason?: string; acks?: Record<string, string> }) {
  const before = await getShift(c, id);
  assertEditable(user, { ...before, startAt: new Date(before.startAt) });
  await assertPeriodOpen(c, before.date, 'This shift');
  const times = shiftInstants(before.date, input.start, input.end);
  if (times.startAt.getTime() < now().getTime()) throw new HttpError(409, 'A shift cannot be moved into the past.');
  await c.query(`UPDATE shift SET start_time=$2, end_time=$3, start_at=$4, end_at=$5, unpaid_break_minutes=COALESCE($6, unpaid_break_minutes),
      paid_break_minutes=COALESCE($7, paid_break_minutes), notes=COALESCE($8, notes), changed_after_publish = (status='published'), updated_at=now() WHERE id=$1`,
    [id, input.start, input.end, times.startAt, times.endAt, input.unpaidBreakMinutes ?? null, input.paidBreakMinutes ?? null, input.notes ?? null]);
  // Re-check the person already on the shift against the new times
  if (before.employeeId) {
    const target = await loadTargetShift(c, id);
    const settings = await loadSettings(c);
    const ctx = (await loadEmpCtx(c, [before.employeeId], before.date, before.date, [id])).get(before.employeeId)!;
    const ev = evaluate(runChecks(ctx, target, settings), input.acks ?? {}, can(user, 'rota.override_home', before.locationId));
    if (!ev.ok) throw new HttpError(409, 'The new times conflict with checks for the person on this shift.', { blocks: ev.blocks, missing: ev.missing });
    for (const a of ev.acknowledged) {
      await c.query(`INSERT INTO shift_override (shift_id, employee_id, check_code, message, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6)`,
        [id, before.employeeId, a.code, a.message, input.acks![a.code], user.id]);
    }
  }
  const after = await getShift(c, id);
  await audit(c, user, { action: 'shift.edited', entityType: 'shift', entityId: id, locationId: before.locationId,
    summary: `Shift times changed: ${before.start}–${before.end} → ${after.start}–${after.end} (${describe(after)})`, before: auditShape(before), after: auditShape(after), reason: input.reason });
  if (after.status === 'published' && after.employeeId) {
    await notifyEmployee(c, after.employeeId, 'shift.changed', 'Your shift has changed', `${after.locationName} on ${after.date}: now ${after.start}–${after.end} (was ${before.start}–${before.end}).`, { shiftId: id });
  }
  return after;
}

export async function deleteShift(c: pg.PoolClient, user: CurrentUser, id: number, reason: string) {
  const before = await getShift(c, id);
  assertEditable(user, { ...before, startAt: new Date(before.startAt) });
  await assertPeriodOpen(c, before.date, 'This shift');
  await c.query(`UPDATE shift SET deleted_at = now(), deleted_by = $2 WHERE id = $1`, [id, user.id]);
  await c.query(`UPDATE cover_request SET status = 'cancelled', decided_by = $2, decided_at = now() WHERE shift_id = $1 AND status = 'open'`, [id, user.id]);
  await audit(c, user, { action: 'shift.deleted', entityType: 'shift', entityId: id, locationId: before.locationId,
    summary: `Shift removed from the rota: ${describe(before)}${before.employeeName ? ` (was ${before.employeeName})` : ''}`, before: auditShape(before), reason });
  if (before.status === 'published' && before.employeeId) {
    await notifyEmployee(c, before.employeeId, 'shift.removed', 'Shift removed from your rota', `${describe(before)} has been removed from your rota.`, { shiftId: id });
  }
}

/** Copy one week's shifts into another as drafts. Days that already have shifts in a section are left alone. */
export async function copyWeek(c: pg.PoolClient, user: CurrentUser, locationId: number, fromMonday: string, toMonday: string, sections: string[]) {
  requirePerm(user, 'rota.edit', locationId);
  if (weekStart(fromMonday) !== fromMonday || weekStart(toMonday) !== toMonday) throw new HttpError(400, 'Weeks must start on a Monday.');
  const offset = daysBetween(fromMonday, toMonday);
  const src = await q(c, `SELECT * FROM shift WHERE location_id=$1 AND deleted_at IS NULL AND rota_section = ANY($2) AND shift_date BETWEEN $3 AND $4 ORDER BY shift_date, start_time, id`,
    [locationId, sections, fromMonday, addDays(fromMonday, 6)]);
  const occupied = new Set((await q(c, `SELECT DISTINCT rota_section || '|' || shift_date AS k FROM shift WHERE location_id=$1 AND deleted_at IS NULL AND shift_date BETWEEN $2 AND $3`,
    [locationId, toMonday, addDays(toMonday, 6)])).map((r) => r.k));
  const report = { created: 0, assigned: 0, leftVacant: [] as { date: string; employee: string; reason: string }[], skippedDays: [] as string[] };
  const skipped = new Set<string>();
  const nowMs = now().getTime();
  for (const s of src) {
    const date = addDays(s.shift_date, offset);
    if (occupied.has(`${s.rota_section}|${date}`)) { skipped.add(`${s.rota_section} ${date}`); continue; }
    const times = shiftInstants(date, s.start_time, s.end_time);
    if (times.startAt.getTime() < nowMs) { skipped.add(`${s.rota_section} ${date} (in the past)`); continue; }
    const pub = await one(c, `SELECT id FROM publication WHERE location_id=$1 AND rota_section=$2 AND $3 BETWEEN date_from AND date_to LIMIT 1`, [locationId, s.rota_section, date]);
    if (pub) { skipped.add(`${s.rota_section} ${date} (already published)`); continue; }
    const row = await one(c, `INSERT INTO shift (location_id, rota_section, shift_type_id, shift_date, start_time, end_time, start_at, end_at, handover_minutes,
        paid_break_minutes, unpaid_break_minutes, role_group, duty_tags, status, created_by, vacancy_reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'draft',$14,'unfilled') RETURNING id`,
      [locationId, s.rota_section, s.shift_type_id, date, s.start_time, s.end_time, times.startAt, times.endAt, s.handover_minutes, s.paid_break_minutes,
        s.unpaid_break_minutes, s.role_group, s.duty_tags, user.id]);
    report.created++;
    if (s.employee_id) {
      // Copy the person only if they pass every check without needing a reason
      const res = await allocate(c, user, row!.id, s.employee_id, {}, { action: 'shift.assigned_by_copy', silent: true });
      if (res.ok) report.assigned++;
      else {
        const name = (await one(c, `SELECT first_name || ' ' || last_name AS n FROM employee WHERE id=$1`, [s.employee_id]))!.n;
        report.leftVacant.push({ date, employee: name, reason: [...res.blocks, ...res.missing].map((x) => x.message).join(' ') });
      }
    }
  }
  report.skippedDays = [...skipped];
  await audit(c, user, { action: 'rota.week_copied', entityType: 'rota', entityId: `${locationId}:${toMonday}`, locationId,
    summary: `Copied week of ${fromMonday} into week of ${toMonday} (${sections.join(', ')}): ${report.created} shifts, ${report.assigned} people copied, ${report.leftVacant.length} left vacant`, after: report });
  return report;
}

/** Create vacant draft positions from the usual staffing guide for days that have no shifts yet. */
export async function fillFromGuide(c: pg.PoolClient, user: CurrentUser, locationId: number, monday: string, sections: string[]) {
  requirePerm(user, 'rota.edit', locationId);
  const guides = await q(c, `SELECT g.*, st.start_time, st.end_time, st.handover_minutes, st.paid_break_minutes, st.unpaid_break_minutes, st.rota_section
      FROM staffing_guide g JOIN shift_type st ON st.id = g.shift_type_id WHERE g.location_id=$1 AND st.is_active AND st.rota_section = ANY($2) ORDER BY st.sort_order`, [locationId, sections]);
  let created = 0;
  // Days that already have shifts in a section are left alone (decided before anything is added)
  const occupied = new Set((await q(c, `SELECT DISTINCT shift_date || ':' || rota_section AS k FROM shift WHERE location_id=$1 AND shift_date BETWEEN $2 AND $3 AND deleted_at IS NULL`,
    [locationId, monday, addDays(monday, 6)])).map((r) => r.k));
  for (let i = 0; i < 7; i++) {
    const date = addDays(monday, i);
    for (const g of guides) {
      if (occupied.has(`${date}:${g.rota_section}`)) continue;
      const times = shiftInstants(date, g.start_time, g.end_time);
      if (times.startAt.getTime() < now().getTime()) continue;
      for (let n = 0; n < g.usual_count; n++) {
        await c.query(`INSERT INTO shift (location_id, rota_section, shift_type_id, shift_date, start_time, end_time, start_at, end_at, handover_minutes, paid_break_minutes,
            unpaid_break_minutes, role_group, duty_tags, status, created_by, vacancy_reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'draft',$14,'unfilled')`,
          [locationId, g.rota_section, g.shift_type_id, date, g.start_time, g.end_time, times.startAt, times.endAt, g.handover_minutes, g.paid_break_minutes, g.unpaid_break_minutes,
            g.role_group, defaultDuties(g.role_group), user.id]);
        created++;
      }
    }
  }
  await audit(c, user, { action: 'rota.positions_from_guide', entityType: 'rota', entityId: `${locationId}:${monday}`, locationId,
    summary: `Created ${created} vacant draft positions from the usual staffing pattern for the week of ${monday}` });
  return { created };
}

/** Staged publication: publish one date range for chosen sections. Everything else stays in draft. */
export async function publish(c: pg.PoolClient, user: CurrentUser, locationId: number, sections: string[], from: string, to: string) {
  requirePerm(user, 'rota.publish', locationId);
  if (to < from) throw new HttpError(400, 'The end date must be on or after the start date.');
  if (daysBetween(from, to) > 62) throw new HttpError(400, 'Publish up to about two months at a time.');
  const loc = await one(c, `SELECT name FROM location WHERE id=$1 AND kind='home'`, [locationId]);
  if (!loc) throw new HttpError(404, 'Home not found.');
  const results: any[] = [];
  const notifyCounts = new Map<number, number>();
  for (const section of sections) {
    const drafts = await q(c, `SELECT id, employee_id FROM shift WHERE location_id=$1 AND rota_section=$2 AND deleted_at IS NULL AND status='draft' AND shift_date BETWEEN $3 AND $4`, [locationId, section, from, to]);
    const all = await q(c, `${SHIFT_SELECT} WHERE s.location_id=$1 AND s.rota_section=$2 AND s.deleted_at IS NULL AND s.shift_date BETWEEN $3 AND $4 ORDER BY s.shift_date, s.start_time`, [locationId, section, from, to]);
    const snapshot = all.map((r) => { const d = shiftDto(r); return { id: d.id, date: d.date, start: d.start, end: d.end, role: d.roleGroupName, shift: d.shiftName, employeeId: d.employeeId, employee: d.employeeName, covering: d.coveringLabel }; });
    const pub = await one(c, `INSERT INTO publication (location_id, rota_section, date_from, date_to, published_by, shift_count, snapshot) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, published_at`,
      [locationId, section, from, to, user.id, all.length, JSON.stringify(snapshot)]);
    await c.query(`UPDATE shift SET status='published', publication_id=$5, changed_after_publish=false, updated_at=now() WHERE location_id=$1 AND rota_section=$2 AND deleted_at IS NULL AND status='draft' AND shift_date BETWEEN $3 AND $4`,
      [locationId, section, from, to, pub!.id]);
    for (const d of drafts) if (d.employee_id) notifyCounts.set(d.employee_id, (notifyCounts.get(d.employee_id) ?? 0) + 1);
    await audit(c, user, { action: 'rota.published', entityType: 'publication', entityId: pub!.id, locationId,
      summary: `Published ${section} rota for ${loc.name}, ${from} to ${to}: ${drafts.length} draft shifts published (${all.length} shifts in range)`, after: { section, from, to, newlyPublished: drafts.length, total: all.length } });
    results.push({ section, publicationId: pub!.id, newlyPublished: drafts.length, totalInRange: all.length });
  }
  for (const [empId, n] of notifyCounts) {
    await notifyEmployee(c, empId, 'rota.published', 'New rota published', `${loc.name}: ${n} shift${n === 1 ? '' : 's'} between ${from} and ${to} ${n === 1 ? 'is' : 'are'} now on your rota.`, { from, to, locationId });
  }
  return { results, notified: notifyCounts.size };
}

/**
 * Four-week publication horizon (D14, Option A by default): a section meets the standard when every day from today
 * to today + minimum has rota shifts and none of them are still in draft.
 */
export async function horizon(db: Db, locationId: number) {
  const settings = await loadSettings(db);
  const today = londonDate(now());
  const target = addDays(today, settings.minDaysAhead);
  const lookTo = addDays(today, 120);
  const sections = await q(db, `SELECT DISTINCT st.rota_section AS code, rs.name, rs.sort_order FROM shift_type st JOIN rota_section rs ON rs.code = st.rota_section WHERE st.location_id=$1 AND st.is_active ORDER BY rs.sort_order`, [locationId]);
  const out = [];
  for (const sec of sections) {
    const days = await q(db, `SELECT shift_date, bool_and(status='published') AS all_pub, count(*)::int AS n FROM shift
        WHERE location_id=$1 AND rota_section=$2 AND deleted_at IS NULL AND shift_date BETWEEN $3 AND $4 GROUP BY shift_date`, [locationId, sec.code, today, lookTo]);
    const byDate = new Map(days.map((d) => [d.shift_date, d]));
    let d = today;
    let publishedThrough: string | null = null;
    while (d <= lookTo) {
      const row = byDate.get(d);
      if (!row || !row.all_pub) break;
      publishedThrough = d;
      d = addDays(d, 1);
    }
    let meets: boolean;
    if (settings.publicationMethod === 'B') {
      const nextMonday = addDays(weekStart(today), 7);
      const required = addDays(nextMonday, 7 * Math.ceil(settings.minDaysAhead / 7) - 1);
      meets = !!publishedThrough && publishedThrough >= required;
    } else meets = !!publishedThrough && publishedThrough >= target;
    const daysAhead = publishedThrough ? daysBetween(today, publishedThrough) : -1;
    const firstDraft = await one(db, `SELECT min(shift_date) AS d FROM shift WHERE location_id=$1 AND rota_section=$2 AND deleted_at IS NULL AND status='draft' AND shift_date >= $3`, [locationId, sec.code, today]);
    out.push({ section: sec.code, sectionName: sec.name, publishedThrough, daysAhead, required: settings.minDaysAhead, target, meets, firstDraftDate: firstDraft?.d ?? null, method: settings.publicationMethod });
  }
  return { today, target, sections: out, meets: out.every((s) => s.meets) };
}

export function weekDays(monday: string) {
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

/** Coverage per day and shift type, compared with the usual staffing pattern (a guide, not a minimum). */
export async function coverage(db: Db, locationId: number, from: string, to: string) {
  const guides = await q(db, `SELECT g.shift_type_id, g.role_group, g.usual_count, g.optional_count, rg.name AS role_name FROM staffing_guide g JOIN role_group rg ON rg.code=g.role_group WHERE g.location_id=$1`, [locationId]);
  const types = await q(db, `SELECT id, code, name, rota_section, start_time, end_time, sort_order FROM shift_type WHERE location_id=$1 AND is_active ORDER BY sort_order`, [locationId]);
  const counts = await q(db, `SELECT shift_date, shift_type_id, role_group, count(*)::int AS positions, count(employee_id)::int AS filled,
      count(*) FILTER (WHERE status='draft')::int AS drafts
      FROM shift WHERE location_id=$1 AND deleted_at IS NULL AND shift_date BETWEEN $2 AND $3 GROUP BY 1,2,3`, [locationId, from, to]);
  const variations = await q(db, `SELECT v.shift_date, v.shift_type_id, v.reason, ua.display_name AS recorded_by, v.created_at FROM staffing_variation v JOIN user_account ua ON ua.id=v.recorded_by WHERE v.location_id=$1 AND v.shift_date BETWEEN $2 AND $3`, [locationId, from, to]);
  const cells: any[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    for (const t of types) {
      const tGuides = guides.filter((g) => g.shift_type_id === t.id);
      const roles = tGuides.map((g) => {
        const c = counts.find((x) => x.shift_date === d && x.shift_type_id === t.id && x.role_group === g.role_group);
        const filled = c?.filled ?? 0;
        return { roleGroup: g.role_group, roleName: g.role_name, usual: g.usual_count, optional: g.optional_count, positions: c?.positions ?? 0, filled };
      });
      // Positions for roles with no guide row (e.g. an extra role added by a manager)
      for (const c of counts.filter((x) => x.shift_date === d && x.shift_type_id === t.id && !tGuides.some((g) => g.role_group === x.role_group))) {
        roles.push({ roleGroup: c.role_group, roleName: c.role_group, usual: 0, optional: 0, positions: c.positions, filled: c.filled });
      }
      const anyShifts = counts.some((x) => x.shift_date === d && x.shift_type_id === t.id);
      const totalUsual = roles.reduce((a, r) => a + r.usual, 0);
      const totalFilled = roles.reduce((a, r) => a + r.filled, 0);
      const totalPositions = roles.reduce((a, r) => a + r.positions, 0);
      const seniorRow = roles.find((r) => r.roleGroup === 'SENIOR');
      let state: 'covered' | 'below_usual' | 'no_senior' | 'not_planned' | 'above_usual';
      if (!anyShifts) state = 'not_planned';
      else if (seniorRow && seniorRow.usual > 0 && seniorRow.filled === 0) state = 'no_senior';
      else if (roles.some((r) => r.filled < r.usual)) state = 'below_usual';
      else if (totalFilled > totalUsual) state = 'above_usual';
      else state = 'covered';
      const v = variations.find((x) => x.shift_date === d && x.shift_type_id === t.id);
      cells.push({ date: d, shiftTypeId: t.id, shiftCode: t.code, shiftName: t.name, section: t.rota_section, roles, totalUsual, totalFilled, totalPositions,
        vacancies: totalPositions - totalFilled, state, variation: v ? { reason: v.reason, recordedBy: v.recorded_by, at: v.created_at } : null });
    }
  }
  return { types, cells };
}

export async function recordVariation(c: pg.PoolClient, user: CurrentUser, locationId: number, date: string, shiftTypeId: number, reason: string) {
  requirePerm(user, 'rota.staffing', locationId);
  const st = await one(c, `SELECT name FROM shift_type WHERE id=$1 AND location_id=$2`, [shiftTypeId, locationId]);
  if (!st) throw new HttpError(400, 'Unknown shift type for this home.');
  const prev = await one(c, `SELECT reason FROM staffing_variation WHERE location_id=$1 AND shift_date=$2 AND shift_type_id=$3`, [locationId, date, shiftTypeId]);
  await c.query(`INSERT INTO staffing_variation (location_id, shift_date, shift_type_id, reason, recorded_by) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (location_id, shift_date, shift_type_id) DO UPDATE SET reason=EXCLUDED.reason, recorded_by=EXCLUDED.recorded_by, created_at=now()`, [locationId, date, shiftTypeId, reason, user.id]);
  await audit(c, user, { action: 'staffing.variation_recorded', entityType: 'staffing_variation', entityId: `${locationId}:${date}:${shiftTypeId}`, locationId,
    summary: `Staffing variation recorded for ${st.name} on ${date}`, before: prev ?? undefined, after: { reason }, reason });
}

export { fmtMinutes };
