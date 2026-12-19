import type pg from 'pg';
import type { Db } from '../db/pool.ts';
import { q, one } from '../db/pool.ts';
import { audit } from '../lib/audit.ts';
import { now } from '../lib/clock.ts';
import { addDays, shiftInstants, weekStart } from '../lib/time.ts';
import { HttpError, requirePerm, type CurrentUser } from '../auth/permissions.ts';
import { allocate } from './service.ts';

/**
 * Saved rota patterns. A manager saves one or more weeks of a home's rota under a name, then applies it to as many
 * later weeks as they like. A pattern of several weeks repeats in turn (week 1, week 2, ... then week 1 again).
 * Applying never touches days that already have shifts, days in the past or published days. Everything it creates is a
 * draft. People are only placed if they pass every rota check without needing a reason, exactly as "Copy a week" does;
 * otherwise the shift is created vacant and reported.
 */

export const MAX_PATTERN_WEEKS = 8;
export const MAX_APPLY_WEEKS = 52;

function assertMonday(d: string, what: string) {
  if (weekStart(d) !== d) throw new HttpError(400, `${what} must be a Monday.`);
}

async function loadPattern(db: Db, id: number) {
  const p = await one(db, `SELECT * FROM rota_pattern WHERE id=$1`, [id]);
  if (!p) throw new HttpError(404, 'Pattern not found.');
  return p;
}

export async function listPatterns(db: Db, user: CurrentUser, locationId: number) {
  requirePerm(user, 'rota.view', locationId);
  const rows = await q(db, `SELECT p.id, p.name, p.description, p.weeks, p.sections, p.with_people, p.source_from, p.created_at, u.display_name AS created_by_name,
      (SELECT count(*) FROM rota_pattern_shift s WHERE s.pattern_id=p.id)::int AS shift_count,
      (SELECT count(*) FROM rota_pattern_shift s WHERE s.pattern_id=p.id AND s.employee_id IS NOT NULL)::int AS people_count
    FROM rota_pattern p JOIN user_account u ON u.id=p.created_by WHERE p.location_id=$1 AND p.archived_at IS NULL ORDER BY lower(p.name)`, [locationId]);
  return rows.map((r) => ({ id: r.id, name: r.name, description: r.description, weeks: r.weeks, sections: r.sections, withPeople: r.with_people,
    savedFrom: r.source_from, createdAt: r.created_at, createdBy: r.created_by_name, shiftCount: r.shift_count, peopleCount: r.people_count }));
}

export async function getPattern(db: Db, user: CurrentUser, id: number) {
  const p = await loadPattern(db, id);
  requirePerm(user, 'rota.view', p.location_id);
  if (p.archived_at) throw new HttpError(404, 'Pattern not found.');
  const shifts = await q(db, `SELECT s.week_index, s.weekday, s.rota_section, s.start_time, s.end_time, s.unpaid_break_minutes, s.role_group, st.name AS shift_name, st.code AS shift_code,
      st.colour, e.first_name || ' ' || e.last_name AS employee_name, s.employee_id
    FROM rota_pattern_shift s LEFT JOIN shift_type st ON st.id=s.shift_type_id LEFT JOIN employee e ON e.id=s.employee_id
    WHERE s.pattern_id=$1 ORDER BY s.week_index, s.weekday, s.rota_section, s.start_time, s.id`, [id]);
  return { id: p.id, locationId: p.location_id, name: p.name, description: p.description, weeks: p.weeks, sections: p.sections, withPeople: p.with_people,
    savedFrom: p.source_from,
    shifts: shifts.map((s) => ({ week: s.week_index + 1, weekday: s.weekday, section: s.rota_section, start: s.start_time, end: s.end_time, unpaidBreakMinutes: s.unpaid_break_minutes,
      roleGroup: s.role_group, shiftName: s.shift_name, shiftCode: s.shift_code, colour: s.colour, employeeId: s.employee_id, employeeName: s.employee_name })) };
}

export async function savePattern(c: pg.PoolClient, user: CurrentUser, input: { locationId: number; name: string; description?: string; fromWeek: string; weeks: number;
    sections: string[]; withPeople: boolean }) {
  requirePerm(user, 'rota.edit', input.locationId);
  assertMonday(input.fromWeek, 'The first week');
  if (input.weeks < 1 || input.weeks > MAX_PATTERN_WEEKS) throw new HttpError(400, `A pattern can be 1 to ${MAX_PATTERN_WEEKS} weeks long.`);
  const name = input.name.trim();
  if (!name) throw new HttpError(400, 'Give the pattern a name.');
  if (await one(c, `SELECT 1 FROM rota_pattern WHERE location_id=$1 AND lower(name)=lower($2) AND archived_at IS NULL`, [input.locationId, name]))
    throw new HttpError(409, 'There is already a pattern with that name for this home. Choose another name or remove the old one first.');
  const to = addDays(input.fromWeek, input.weeks * 7 - 1);
  const src = await q(c, `SELECT * FROM shift WHERE location_id=$1 AND deleted_at IS NULL AND rota_section = ANY($2) AND shift_date BETWEEN $3 AND $4 ORDER BY shift_date, start_time, id`,
    [input.locationId, input.sections, input.fromWeek, to]);
  if (!src.length) throw new HttpError(400, 'There are no shifts in those weeks to save. Choose weeks that have shifts on the rota.');
  const p = await one(c, `INSERT INTO rota_pattern (location_id, name, description, weeks, sections, with_people, source_from, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [input.locationId, name, (input.description ?? '').trim(), input.weeks, input.sections, input.withPeople, input.fromWeek, user.id]);
  for (const s of src) {
    const offset = Math.round((Date.parse(s.shift_date instanceof Date ? s.shift_date.toISOString().slice(0, 10) : s.shift_date) - Date.parse(input.fromWeek)) / 86400000);
    await c.query(`INSERT INTO rota_pattern_shift (pattern_id, week_index, weekday, rota_section, shift_type_id, start_time, end_time, handover_minutes, paid_break_minutes,
        unpaid_break_minutes, role_group, duty_tags, employee_id, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [p!.id, Math.floor(offset / 7), (offset % 7) + 1, s.rota_section, s.shift_type_id, s.start_time, s.end_time, s.handover_minutes, s.paid_break_minutes,
        s.unpaid_break_minutes, s.role_group, s.duty_tags, input.withPeople ? s.employee_id : null, s.notes ?? '']);
  }
  await audit(c, user, { action: 'rota.pattern_saved', entityType: 'rota_pattern', entityId: String(p!.id), locationId: input.locationId,
    summary: `Saved rota pattern "${name}" (${input.weeks} week${input.weeks > 1 ? 's' : ''} from ${input.fromWeek}, ${src.length} shifts${input.withPeople ? ', with people' : ', positions only'})` });
  return { id: p!.id, shiftCount: src.length };
}

export async function applyPattern(c: pg.PoolClient, user: CurrentUser, id: number, input: { firstWeek: string; weeks: number; startAtWeek?: number; withPeople?: boolean }) {
  const p = await loadPattern(c, id);
  if (p.archived_at) throw new HttpError(404, 'Pattern not found.');
  requirePerm(user, 'rota.edit', p.location_id);
  assertMonday(input.firstWeek, 'The first week');
  if (input.weeks < 1 || input.weeks > MAX_APPLY_WEEKS) throw new HttpError(400, `Apply a pattern to 1 to ${MAX_APPLY_WEEKS} weeks at a time. You can apply it again for later weeks.`);
  const startAt = (input.startAtWeek ?? 1) - 1;
  if (startAt < 0 || startAt >= p.weeks) throw new HttpError(400, `Start at a week from 1 to ${p.weeks}.`);
  const withPeople = p.with_people && input.withPeople !== false;
  const lastDay = addDays(input.firstWeek, input.weeks * 7 - 1);
  const patShifts = await q(c, `SELECT * FROM rota_pattern_shift WHERE pattern_id=$1 ORDER BY week_index, weekday, start_time, id`, [id]);

  // Decided before anything is added: days that already have shifts in a department are left alone
  const occupied = new Set((await q(c, `SELECT DISTINCT rota_section || '|' || shift_date AS k FROM shift WHERE location_id=$1 AND deleted_at IS NULL AND shift_date BETWEEN $2 AND $3`,
    [p.location_id, input.firstWeek, lastDay])).map((r) => r.k));
  const published = await q(c, `SELECT rota_section, date_from, date_to FROM publication WHERE location_id=$1 AND date_to >= $2 AND date_from <= $3`, [p.location_id, input.firstWeek, lastDay]);
  const isPublished = (sec: string, date: string) => published.some((r) => r.rota_section === sec && fmt(r.date_from) <= date && date <= fmt(r.date_to));
  const names = new Map<number, string>();
  const employees = await q(c, `SELECT id, first_name || ' ' || last_name AS n, employment_status FROM employee WHERE id = ANY($1)`,
    [[...new Set(patShifts.map((s) => s.employee_id).filter(Boolean))]]);
  for (const e of employees) names.set(e.id, e.n);
  const leftStaff = new Set(employees.filter((e) => e.employment_status !== 'active').map((e) => e.id));

  const report = { created: 0, assigned: 0, weeks: input.weeks, leftVacant: [] as { date: string; employee: string; reason: string }[], skippedDays: [] as string[] };
  const skipped = new Set<string>();
  const nowMs = now().getTime();
  for (let w = 0; w < input.weeks; w++) {
    const monday = addDays(input.firstWeek, w * 7);
    const patWeek = (startAt + w) % p.weeks;
    for (const s of patShifts.filter((x) => x.week_index === patWeek)) {
      const date = addDays(monday, s.weekday - 1);
      if (occupied.has(`${s.rota_section}|${date}`)) { skipped.add(`${s.rota_section} ${date}`); continue; }
      const times = shiftInstants(date, s.start_time, s.end_time);
      if (times.startAt.getTime() < nowMs) { skipped.add(`${s.rota_section} ${date} (in the past)`); continue; }
      if (isPublished(s.rota_section, date)) { skipped.add(`${s.rota_section} ${date} (already published)`); continue; }
      const row = await one(c, `INSERT INTO shift (location_id, rota_section, shift_type_id, shift_date, start_time, end_time, start_at, end_at, handover_minutes,
          paid_break_minutes, unpaid_break_minutes, role_group, duty_tags, status, created_by, vacancy_reason, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'draft',$14,'unfilled',$15) RETURNING id`,
        [p.location_id, s.rota_section, s.shift_type_id, date, s.start_time, s.end_time, times.startAt, times.endAt, s.handover_minutes, s.paid_break_minutes,
          s.unpaid_break_minutes, s.role_group, s.duty_tags, user.id, s.notes ?? '']);
      report.created++;
      if (withPeople && s.employee_id) {
        const name = names.get(s.employee_id) ?? 'Unknown';
        if (leftStaff.has(s.employee_id)) { report.leftVacant.push({ date, employee: name, reason: 'No longer working (employment status).' }); continue; }
        const res = await allocate(c, user, row!.id, s.employee_id, {}, { action: 'shift.assigned_by_pattern', silent: true });
        if (res.ok) report.assigned++;
        else report.leftVacant.push({ date, employee: name, reason: [...res.blocks, ...res.missing].map((x) => x.message).join(' ') });
      }
    }
  }
  report.skippedDays = [...skipped];
  await audit(c, user, { action: 'rota.pattern_applied', entityType: 'rota_pattern', entityId: String(id), locationId: p.location_id,
    summary: `Applied rota pattern "${p.name}" to ${input.weeks} week${input.weeks > 1 ? 's' : ''} from ${input.firstWeek}: ${report.created} draft shifts, ${report.assigned} people placed, ${report.leftVacant.length} left vacant`,
    after: { ...report, leftVacant: report.leftVacant.length, skippedDays: report.skippedDays.length } });
  return report;
}

export async function updatePattern(c: pg.PoolClient, user: CurrentUser, id: number, input: { name?: string; description?: string }) {
  const p = await loadPattern(c, id);
  if (p.archived_at) throw new HttpError(404, 'Pattern not found.');
  requirePerm(user, 'rota.edit', p.location_id);
  const name = (input.name ?? p.name).trim();
  if (!name) throw new HttpError(400, 'Give the pattern a name.');
  if (await one(c, `SELECT 1 FROM rota_pattern WHERE location_id=$1 AND lower(name)=lower($2) AND archived_at IS NULL AND id<>$3`, [p.location_id, name, id]))
    throw new HttpError(409, 'There is already a pattern with that name for this home.');
  await c.query(`UPDATE rota_pattern SET name=$2, description=$3 WHERE id=$1`, [id, name, (input.description ?? p.description).trim()]);
  await audit(c, user, { action: 'rota.pattern_renamed', entityType: 'rota_pattern', entityId: String(id), locationId: p.location_id,
    summary: `Rota pattern "${p.name}" renamed to "${name}"`, before: { name: p.name, description: p.description }, after: { name, description: input.description ?? p.description } });
  return { ok: true };
}

/** Removing a pattern keeps it on record (with who removed it) but hides it. Shifts already created from it are not affected. */
export async function archivePattern(c: pg.PoolClient, user: CurrentUser, id: number) {
  const p = await loadPattern(c, id);
  if (p.archived_at) throw new HttpError(404, 'Pattern not found.');
  requirePerm(user, 'rota.edit', p.location_id);
  await c.query(`UPDATE rota_pattern SET archived_at=now(), archived_by=$2 WHERE id=$1`, [id, user.id]);
  await audit(c, user, { action: 'rota.pattern_removed', entityType: 'rota_pattern', entityId: String(id), locationId: p.location_id, summary: `Removed rota pattern "${p.name}"` });
  return { ok: true };
}

function fmt(d: any): string { return d instanceof Date ? d.toISOString().slice(0, 10) : String(d); }
