/**
 * Employee Records: one record per person across the organisation.
 * Every change is audited in the same transaction. Personal values (addresses, contacts) are never copied into the
 * audit history; only which fields changed, so the audit history does not spread personal data.
 */
import type pg from 'pg';
import type { Db } from '../db/pool.ts';
import { one, q } from '../db/pool.ts';
import { HttpError, requirePerm, type CurrentUser } from '../auth/permissions.ts';
import { audit } from '../lib/audit.ts';
import { now } from '../lib/clock.ts';
import { londonDate } from '../lib/time.ts';
import { notifyEmployee, notifyPermissionHolders } from '../lib/notify.ts';
import { unassign } from '../rota/service.ts';
import { assertFictionalEmail, assertFictionalPhone, assertFictionalPostcode } from './fictional.ts';
import { loadEmployeeRef, requireOnEmployee } from './access.ts';

export const STATUS_LABEL: Record<string, string> = { active: 'Active', not_working: 'Temporarily not working', left: 'Left' };

const hours = (m: number) => `${(m / 60).toFixed(m % 60 ? 1 : 0)}h`;

async function history(c: Db, u: CurrentUser, employeeId: number, h: { effectiveDate: string; type: string; summary: string; before?: unknown; after?: unknown; reason?: string | null }) {
  await c.query(`INSERT INTO employment_history (employee_id, effective_date, change_type, summary, before, after, reason, recorded_by, recorded_by_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [employeeId, h.effectiveDate, h.type, h.summary, h.before === undefined ? null : JSON.stringify(h.before), h.after === undefined ? null : JSON.stringify(h.after), h.reason ?? null, u.id, u.displayName]);
}

// ---------------------------------------------------------------------------------------------- create

export interface NewEmployee {
  firstName: string;
  lastName: string;
  preferredName?: string | null;
  email: string;
  phone?: string | null;
  baseLocationId: number;
  jobRoleId: number;
  contractType: 'contracted' | 'bank';
  contractedMinutesWeek: number;
  startDate: string;
}

export async function createEmployee(c: pg.PoolClient, u: CurrentUser, input: NewEmployee) {
  requirePerm(u, 'employee.manage', input.baseLocationId);
  assertFictionalEmail(input.email, 'Work email');
  assertFictionalPhone(input.phone, 'Mobile phone');
  if (input.contractType === 'bank' && input.contractedMinutesWeek !== 0) throw new HttpError(400, 'Bank workers have no contracted hours.');
  const email = input.email.trim().toLowerCase();
  if (await one(c, `SELECT 1 FROM employee WHERE lower(email)=$1 UNION SELECT 1 FROM user_account WHERE lower(email)=$1`, [email])) throw new HttpError(409, 'Someone already uses that email address.');
  const role = await one(c, `SELECT jr.id, jr.name FROM job_role jr WHERE jr.id=$1`, [input.jobRoleId]);
  if (!role) throw new HttpError(400, 'Unknown job role.');
  const home = await one(c, `SELECT id, name FROM location WHERE id=$1 AND kind='home'`, [input.baseLocationId]);
  if (!home) throw new HttpError(400, 'Choose one of the homes.');
  // Next employee number (AW-0001 style)
  const last = await one(c, `SELECT max(substring(employee_no from 4)::int) AS n FROM employee WHERE employee_no ~ '^AW-[0-9]+$'`);
  const employeeNo = `AW-${String((last?.n ?? 0) + 1).padStart(4, '0')}`;
  const r = await one(c, `INSERT INTO employee (employee_no, first_name, last_name, preferred_name, email, phone, base_location_id, job_role_id, contract_type, contracted_minutes_week, start_date)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [employeeNo, input.firstName.trim(), input.lastName.trim(), input.preferredName?.trim() || null, email, input.phone?.trim() || null, home.id, role.id, input.contractType, input.contractedMinutesWeek, input.startDate]);
  const id = r!.id as number;
  await c.query(`INSERT INTO employee_location_authorisation (employee_id, location_id, granted_by, granted_by_name, reason) VALUES ($1,$2,$3,$4,'Base home')`, [id, home.id, u.id, u.displayName]);
  await history(c, u, id, { effectiveDate: input.startDate, type: 'started', summary: `Started as ${role.name} at ${home.name}, ${input.contractType === 'bank' ? 'bank (no contracted hours)' : hours(input.contractedMinutesWeek) + ' a week'}`,
    after: { jobRole: role.name, baseHome: home.name, contractType: input.contractType, contractedMinutesWeek: input.contractedMinutesWeek } });
  await audit(c, u, { action: 'employee.created', entityType: 'employee', entityId: id, locationId: home.id,
    summary: `Employee record created: ${input.firstName} ${input.lastName} (${employeeNo}), ${role.name} at ${home.name}` });
  return { id, employeeNo };
}

// ---------------------------------------------------------------------------------------------- employment changes

export interface EmploymentChange {
  jobRoleId?: number;
  baseLocationId?: number;
  contractType?: 'contracted' | 'bank';
  contractedMinutesWeek?: number;
  startDate?: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  effectiveDate: string;
  reason: string;
}

export async function changeEmployment(c: pg.PoolClient, u: CurrentUser, id: number, ch: EmploymentChange) {
  const ref = await requireOnEmployee(c, u, 'employee.manage', id, 'base');
  const e = (await one(c, `SELECT e.*, jr.name AS job_name, l.name AS home_name FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN location l ON l.id=e.base_location_id WHERE e.id=$1`, [id]))!;
  const changes: string[] = [];
  const contractType = ch.contractType ?? e.contract_type;
  const minutes = ch.contractedMinutesWeek ?? (contractType === 'bank' ? 0 : e.contracted_minutes_week);
  if (contractType === 'bank' && minutes !== 0) throw new HttpError(400, 'Bank workers have no contracted hours.');

  if (ch.firstName !== undefined || ch.lastName !== undefined) {
    const f = (ch.firstName ?? e.first_name).trim(), l = (ch.lastName ?? e.last_name).trim();
    if (!f || !l) throw new HttpError(400, 'First and last name are needed.');
    if (f !== e.first_name || l !== e.last_name) {
      await c.query(`UPDATE employee SET first_name=$2, last_name=$3, updated_at=now() WHERE id=$1`, [id, f, l]);
      await c.query(`UPDATE user_account SET display_name=$2 WHERE employee_id=$1`, [id, `${f} ${l}`]);
      changes.push('name');
    }
  }
  if (ch.email !== undefined && ch.email.trim().toLowerCase() !== (e.email ?? '')) {
    const email = ch.email.trim().toLowerCase();
    assertFictionalEmail(email, 'Work email');
    if (await one(c, `SELECT 1 FROM employee WHERE lower(email)=$1 AND id<>$2 UNION SELECT 1 FROM user_account WHERE lower(email)=$1 AND employee_id IS DISTINCT FROM $2`, [email, id])) throw new HttpError(409, 'Someone already uses that email address.');
    await c.query(`UPDATE employee SET email=$2, updated_at=now() WHERE id=$1`, [id, email]);
    await c.query(`UPDATE user_account SET email=$2 WHERE employee_id=$1`, [id, email]);
    changes.push('work email (also their sign-in)');
  }
  if (ch.jobRoleId && ch.jobRoleId !== e.job_role_id) {
    const r = await one(c, `SELECT id, name FROM job_role WHERE id=$1`, [ch.jobRoleId]);
    if (!r) throw new HttpError(400, 'Unknown job role.');
    await c.query(`UPDATE employee SET job_role_id=$2, updated_at=now() WHERE id=$1`, [id, r.id]);
    await history(c, u, id, { effectiveDate: ch.effectiveDate, type: 'job', summary: `Job role changed from ${e.job_name} to ${r.name}`, before: { jobRole: e.job_name }, after: { jobRole: r.name }, reason: ch.reason });
    changes.push(`job role to ${r.name}`);
  }
  if (ch.baseLocationId && ch.baseLocationId !== e.base_location_id) {
    requirePerm(u, 'employee.manage', ch.baseLocationId);
    const h = await one(c, `SELECT id, name FROM location WHERE id=$1 AND kind='home'`, [ch.baseLocationId]);
    if (!h) throw new HttpError(400, 'Choose one of the homes.');
    await c.query(`UPDATE employee SET base_location_id=$2, updated_at=now() WHERE id=$1`, [id, h.id]);
    await c.query(`UPDATE user_account SET home_location_id=$2 WHERE employee_id=$1`, [id, h.id]);
    if (!ref.homes.includes(h.id)) {
      await c.query(`INSERT INTO employee_location_authorisation (employee_id, location_id, granted_by, granted_by_name, reason) VALUES ($1,$2,$3,$4,'Base home')`, [id, h.id, u.id, u.displayName]);
    }
    await history(c, u, id, { effectiveDate: ch.effectiveDate, type: 'base_home', summary: `Base home changed from ${e.home_name} to ${h.name}. Still authorised at ${e.home_name} until HR withdraws it.`, before: { baseHome: e.home_name }, after: { baseHome: h.name }, reason: ch.reason });
    changes.push(`base home to ${h.name}`);
  }
  if (contractType !== e.contract_type) {
    await c.query(`UPDATE employee SET contract_type=$2, contracted_minutes_week=$3, updated_at=now() WHERE id=$1`, [id, contractType, minutes]);
    await history(c, u, id, { effectiveDate: ch.effectiveDate, type: 'contract', summary: `Contract changed from ${e.contract_type} to ${contractType}${contractType === 'contracted' ? ` (${hours(minutes)} a week)` : ''}`,
      before: { contractType: e.contract_type, contractedMinutesWeek: e.contracted_minutes_week }, after: { contractType, contractedMinutesWeek: minutes }, reason: ch.reason });
    changes.push(`contract to ${contractType}`);
  } else if (minutes !== e.contracted_minutes_week) {
    await c.query(`UPDATE employee SET contracted_minutes_week=$2, updated_at=now() WHERE id=$1`, [id, minutes]);
    await history(c, u, id, { effectiveDate: ch.effectiveDate, type: 'hours', summary: `Contracted hours changed from ${hours(e.contracted_minutes_week)} to ${hours(minutes)} a week`,
      before: { contractedMinutesWeek: e.contracted_minutes_week }, after: { contractedMinutesWeek: minutes }, reason: ch.reason });
    changes.push(`contracted hours to ${hours(minutes)}`);
  }
  if (ch.startDate && ch.startDate !== e.start_date) {
    if (e.end_date && ch.startDate > e.end_date) throw new HttpError(400, 'The start date must be before the leaving date.');
    await c.query(`UPDATE employee SET start_date=$2, updated_at=now() WHERE id=$1`, [id, ch.startDate]);
    changes.push(`start date to ${ch.startDate}`);
  }
  if (!changes.length) return { changed: [] };
  await audit(c, u, { action: 'employee.employment_changed', entityType: 'employee', entityId: id, locationId: e.base_location_id, summary: `${ref.name}: changed ${changes.join(', ')}`, reason: ch.reason });
  if (ch.jobRoleId && ch.jobRoleId !== e.job_role_id) {
    await notifyEmployee(c, id, 'employee.changed', 'Your job details have changed', 'Your job role has been updated. You can see your details under Me in the Staff App.', {});
  }
  return { changed: changes };
}

// ---------------------------------------------------------------------------------------------- status

/** Shifts that have not started and fall in the dates given are taken off the person's rota and left vacant. */
async function vacateFrom(c: pg.PoolClient, u: CurrentUser, employeeId: number, fromDate: string, toDate: string | null, vacancyReason: string, why: string) {
  const rows = await q(c, `SELECT id, location_id FROM shift WHERE employee_id=$1 AND deleted_at IS NULL AND shift_date >= $2 AND ($3::date IS NULL OR shift_date <= $3) AND start_at > $4 ORDER BY start_at`,
    [employeeId, fromDate, toDate, now()]);
  const vacated = [];
  for (const r of rows) vacated.push(await unassign(c, u, r.id, why, vacancyReason, { skipEditCheck: true, notify: false }));
  const homes = [...new Set(rows.map((r) => r.location_id as number))];
  return { vacated, homes };
}

export async function changeStatus(c: pg.PoolClient, u: CurrentUser, id: number, input: { status: 'active' | 'not_working' | 'left'; effectiveDate: string; reason: string }) {
  const ref = await requireOnEmployee(c, u, 'employee.manage', id, 'base');
  const e = (await one(c, `SELECT * FROM employee WHERE id=$1`, [id]))!;
  const today = londonDate(now());
  let vacatedCount = 0;
  if (input.status === 'left') {
    if (input.effectiveDate < e.start_date) throw new HttpError(400, 'The last working day cannot be before the start date.');
    const leavesNow = input.effectiveDate < today;
    await c.query(`UPDATE employee SET end_date=$2, employment_status=$3, is_active=$4, updated_at=now() WHERE id=$1`, [id, input.effectiveDate, leavesNow ? 'left' : e.employment_status, !leavesNow]);
    const v = await vacateFrom(c, u, id, addDay(input.effectiveDate), null, 'leaver', `${ref.name} is leaving (last working day ${input.effectiveDate})`);
    vacatedCount = v.vacated.length;
    if (leavesNow) await closeAccess(c, id);
    await history(c, u, id, { effectiveDate: input.effectiveDate, type: 'left', summary: `Leaving: last working day ${input.effectiveDate}`, before: { status: e.employment_status }, after: { status: 'left', endDate: input.effectiveDate }, reason: input.reason });
    for (const h of v.homes) await notifyPermissionHolders(c, 'rota.edit', h, 'employee.leaving', `${ref.name} is leaving`, `${ref.name}'s last working day is ${input.effectiveDate}. ${v.vacated.filter((s: any) => s.locationId === h).length} shift(s) after that date are now vacant.`, { employeeId: id }, { homeScopedOnly: true });
  } else if (input.status === 'not_working') {
    await c.query(`UPDATE employee SET employment_status='not_working', updated_at=now() WHERE id=$1`, [id]);
    const v = await vacateFrom(c, u, id, input.effectiveDate, null, 'not working', `${ref.name} is temporarily not working`);
    vacatedCount = v.vacated.length;
    await history(c, u, id, { effectiveDate: input.effectiveDate, type: 'status', summary: `Status changed to temporarily not working`, before: { status: e.employment_status }, after: { status: 'not_working' }, reason: input.reason });
    for (const h of v.homes) await notifyPermissionHolders(c, 'rota.edit', h, 'employee.status', `${ref.name} is temporarily not working`, `${v.vacated.filter((s: any) => s.locationId === h).length} shift(s) from ${input.effectiveDate} are now vacant.`, { employeeId: id }, { homeScopedOnly: true });
  } else {
    if (e.employment_status === 'active' && !e.end_date) throw new HttpError(409, `${ref.name} is already active.`);
    await c.query(`UPDATE employee SET employment_status='active', is_active=true, end_date=NULL, updated_at=now() WHERE id=$1`, [id]);
    await history(c, u, id, { effectiveDate: input.effectiveDate, type: 'returned', summary: e.employment_status === 'left' ? 'Re-joined (status set back to active). Their sign-in must be set up again.' : e.employment_status === 'active' ? 'Leaving date cancelled' : 'Returned to work (status set back to active)',
      before: { status: e.employment_status, endDate: e.end_date }, after: { status: 'active' }, reason: input.reason });
  }
  await audit(c, u, { action: 'employee.status_changed', entityType: 'employee', entityId: id, locationId: e.base_location_id,
    summary: `${ref.name}: ${input.status === 'left' ? `leaving, last working day ${input.effectiveDate}` : `status set to ${STATUS_LABEL[input.status]}`}${vacatedCount ? `; ${vacatedCount} future shift(s) now vacant` : ''}`, reason: input.reason });
  return { vacated: vacatedCount };
}

function addDay(d: string) {
  const t = new Date(d + 'T12:00:00Z');
  t.setUTCDate(t.getUTCDate() + 1);
  return t.toISOString().slice(0, 10);
}

async function closeAccess(c: Db, employeeId: number) {
  await c.query(`DELETE FROM user_session WHERE user_id IN (SELECT id FROM user_account WHERE employee_id=$1)`, [employeeId]);
  await c.query(`UPDATE user_account SET is_active=false WHERE employee_id=$1`, [employeeId]);
}

/** People whose last working day has passed become "Left" and their sign-in closes. Runs at start-up and every minute. */
export async function applyDueLeavers(db: Db) {
  const today = londonDate(now());
  const due = await q(db, `SELECT id, first_name || ' ' || last_name AS name, base_location_id FROM employee WHERE end_date < $1 AND employment_status <> 'left'`, [today]);
  for (const e of due) {
    await db.query(`UPDATE employee SET employment_status='left', is_active=false, updated_at=now() WHERE id=$1`, [e.id]);
    await closeAccess(db, e.id);
    await audit(db, { id: null, displayName: 'System' }, { action: 'employee.left', entityType: 'employee', entityId: e.id, locationId: e.base_location_id, summary: `${e.name} has left (last working day passed); sign-in closed` });
  }
  return due.length;
}

// ---------------------------------------------------------------------------------------------- personal details

export interface ContactChange {
  preferredName?: string | null;
  phone?: string | null;
  personalEmail?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  town?: string | null;
  postcode?: string | null;
}
const CONTACT_FIELDS: [keyof ContactChange, string, string][] = [
  ['preferredName', 'preferred_name', 'preferred name'], ['phone', 'phone', 'mobile phone'], ['personalEmail', 'personal_email', 'personal email'],
  ['addressLine1', 'address_line1', 'address'], ['addressLine2', 'address_line2', 'address'], ['town', 'town', 'address'], ['postcode', 'postcode', 'address'],
];

/** Contact details: changed by the person themself in the Staff App, or by someone with employee.edit at their base home. */
export async function updateContact(c: pg.PoolClient, u: CurrentUser, id: number, ch: ContactChange, self: boolean) {
  const ref = self ? await loadEmployeeRef(c, id) : await requireOnEmployee(c, u, 'employee.edit', id, 'base');
  assertFictionalPhone(ch.phone, 'Mobile phone');
  assertFictionalEmail(ch.personalEmail, 'Personal email');
  assertFictionalPostcode(ch.postcode);
  const e = (await one(c, `SELECT * FROM employee WHERE id=$1`, [id]))!;
  const changed = new Set<string>();
  for (const [k, col, label] of CONTACT_FIELDS) {
    if (ch[k] === undefined) continue;
    const v = ch[k]?.trim() || null;
    if (v === (e[col] ?? null)) continue;
    await c.query(`UPDATE employee SET ${col}=$2, updated_at=now() WHERE id=$1`, [id, v]);
    changed.add(label);
  }
  if (!changed.size) return { changed: [] };
  await audit(c, u, { action: 'employee.contact_changed', entityType: 'employee', entityId: id, locationId: ref.baseLocationId,
    summary: `${ref.name}: ${[...changed].join(', ')} updated${self ? ' by themself in the Staff App' : ''}` });
  if (!self) await notifyEmployee(c, id, 'employee.changed', 'Your contact details were updated', `Your ${[...changed].join(', ')} ${changed.size === 1 ? 'was' : 'were'} updated by ${u.displayName}. Check them under Me in the Staff App.`, {});
  return { changed: [...changed] };
}

export interface EmergencyContactInput { name: string; relationship?: string; phone: string; altPhone?: string | null }

export async function setEmergencyContacts(c: pg.PoolClient, u: CurrentUser, id: number, contacts: EmergencyContactInput[], self: boolean) {
  const ref = self ? await loadEmployeeRef(c, id) : await requireOnEmployee(c, u, 'employee.edit', id, 'base');
  if (contacts.length > 3) throw new HttpError(400, 'Up to three emergency contacts.');
  for (const [i, k] of contacts.entries()) {
    if (!k.name.trim()) throw new HttpError(400, `Emergency contact ${i + 1}: name is needed.`);
    assertFictionalPhone(k.phone, `Emergency contact ${i + 1} phone`);
    assertFictionalPhone(k.altPhone, `Emergency contact ${i + 1} other phone`);
    if (!k.phone.trim()) throw new HttpError(400, `Emergency contact ${i + 1}: a phone number is needed.`);
  }
  await c.query(`UPDATE emergency_contact SET removed_at=now() WHERE employee_id=$1 AND removed_at IS NULL`, [id]);
  for (const [i, k] of contacts.entries()) {
    await c.query(`INSERT INTO emergency_contact (employee_id, name, relationship, phone, alt_phone, priority, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, k.name.trim(), k.relationship?.trim() ?? '', k.phone.trim(), k.altPhone?.trim() || null, i + 1, u.id]);
  }
  await audit(c, u, { action: 'employee.emergency_contacts_changed', entityType: 'employee', entityId: id, locationId: ref.baseLocationId,
    summary: `${ref.name}: emergency contacts updated (${contacts.length})${self ? ' by themself in the Staff App' : ''}` });
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------- availability and working pattern

export interface AvailabilityDay { weekday: number; state: 'available' | 'unavailable' | 'limited'; earliest?: string | null; latest?: string | null; note?: string }

export async function setAvailability(c: pg.PoolClient, u: CurrentUser, id: number, days: AvailabilityDay[], self: boolean) {
  const ref = self ? await loadEmployeeRef(c, id) : await requireOnEmployee(c, u, 'employee.edit', id, 'base');
  const seen = new Set<number>();
  for (const d of days) {
    if (seen.has(d.weekday)) throw new HttpError(400, 'Each day can only appear once.');
    seen.add(d.weekday);
    if (d.state === 'limited' && (!d.earliest || !d.latest || d.earliest >= d.latest)) throw new HttpError(400, 'For "only some hours", give a start time before the finish time.');
  }
  await c.query(`DELETE FROM availability WHERE employee_id=$1`, [id]);
  for (const d of days) {
    if (d.state === 'available' && !d.note?.trim()) continue; // available is the default
    await c.query(`INSERT INTO availability (employee_id, weekday, state, earliest, latest, note, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, d.weekday, d.state, d.state === 'limited' ? d.earliest : null, d.state === 'limited' ? d.latest : null, d.note?.trim() ?? '', u.id]);
  }
  const limited = days.filter((d) => d.state !== 'available').length;
  await audit(c, u, { action: 'employee.availability_changed', entityType: 'employee', entityId: id, locationId: ref.baseLocationId,
    summary: `${ref.name}: availability updated (${limited ? `${limited} day(s) unavailable or limited` : 'available every day'})${self ? ' by themself in the Staff App' : ''}`, after: days });
  if (self) {
    await notifyPermissionHolders(c, 'rota.edit', ref.baseLocationId, 'employee.availability', `${ref.name} changed their availability`, 'The rota will warn if they are given a shift outside it.', { employeeId: id }, { homeScopedOnly: true });
  }
  return { ok: true };
}

export interface PatternDay { weekday: number; start: string; end: string; unpaidBreakMinutes: number }

export async function setWorkingPattern(c: pg.PoolClient, u: CurrentUser, id: number, days: PatternDay[], reason: string) {
  const ref = await requireOnEmployee(c, u, 'employee.edit', id, 'base');
  const before = await q(c, `SELECT weekday, start_time AS start, end_time AS end, unpaid_break_minutes AS "unpaidBreakMinutes" FROM fixed_working_pattern WHERE employee_id=$1 ORDER BY weekday`, [id]);
  const seen = new Set<number>();
  for (const d of days) {
    if (seen.has(d.weekday)) throw new HttpError(400, 'Each day can only appear once.');
    seen.add(d.weekday);
    if (d.start === d.end) throw new HttpError(400, 'Start and finish cannot be the same.');
  }
  await c.query(`DELETE FROM fixed_working_pattern WHERE employee_id=$1`, [id]);
  for (const d of days) await c.query(`INSERT INTO fixed_working_pattern (employee_id, weekday, start_time, end_time, unpaid_break_minutes) VALUES ($1,$2,$3,$4,$5)`, [id, d.weekday, d.start, d.end, d.unpaidBreakMinutes]);
  await audit(c, u, { action: 'employee.pattern_changed', entityType: 'employee', entityId: id, locationId: ref.baseLocationId,
    summary: `${ref.name}: usual working pattern updated (${days.length} day(s))`, before, after: days, reason });
  return { ok: true };
}
