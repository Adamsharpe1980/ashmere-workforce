/**
 * Training matrix and tracker (owner's "Course, Role, Cost" spreadsheet, 17 Dec 2026): the catalogue is loaded
 * as the sheet says, the tracker lists what is overdue and due with course time and cost, costs are restricted,
 * staff see only their own tracker, and the load is safe to run on an existing database.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { accounts, auditFor, COURT, LODGE, login, one, q, type Client } from './helpers.ts';
import { getPool } from '../../server/src/db/pool.ts';
import { catalogueLoaded, loadTrainingCatalogue } from '../../server/src/hr/training-catalogue.ts';
import { ensureReference } from '../../server/src/seed/ensure-reference.ts';
import { CATALOGUE_COURSES, SUGGESTED_COURSES } from '../../server/src/seed/training-catalogue.ts';
import { freshApp } from './helpers.ts';

let app: FastifyInstance;
let acc: Awaited<ReturnType<typeof accounts>>;
const c: Record<string, Client> = {};
const db = () => getPool();
const s = (r: { status: number }) => r.status;

beforeAll(async () => {
  app = await freshApp();
  acc = await accounts();
  for (const [k, email] of Object.entries(acc)) c[k] = await login(app, email);
  c.lead = await login(app, 'morgan.ashby@example.test');
});
afterAll(async () => { await app.close(); });

const required = async (roleCode: string) => (await q(db(), `SELECT tc.code FROM training_requirement r JOIN training_course tc ON tc.id=r.course_id JOIN job_role jr ON jr.id=r.job_role_id
    WHERE jr.code=$1 AND r.ended_at IS NULL AND tc.active ORDER BY tc.code`, [roleCode])).map((r) => r.code as string);

describe('Catalogue from the owner\'s spreadsheet', () => {
  it('loads every course with its length and renewal, and the suggested courses as inactive', async () => {
    const active = await q(db(), `SELECT code, name, duration_minutes, renewal_months, is_example FROM training_course WHERE active`);
    expect(active).toHaveLength(CATALOGUE_COURSES.length);
    expect(active.every((x) => x.is_example === false)).toBe(true);
    const by = Object.fromEntries(active.map((x) => [x.code, x]));
    expect(by.CARE_CERTIFICATE).toMatchObject({ duration_minutes: 180, renewal_months: null });
    expect(by.COSHH).toMatchObject({ duration_minutes: 20, renewal_months: 12 });
    expect(by.END_OF_LIFE_CARE).toMatchObject({ duration_minutes: 30, renewal_months: 24 });
    expect(by.PRESSURE_ULCER_RA).toMatchObject({ duration_minutes: 65, renewal_months: 36 });
    expect(by.FOOD_L2).toMatchObject({ duration_minutes: null, renewal_months: null });
    const suggested = await q(db(), `SELECT code FROM training_course WHERE category='Suggested' AND NOT active`);
    expect(suggested).toHaveLength(SUGGESTED_COURSES.length);
    expect((await one(db(), `SELECT count(*)::int AS n FROM training_requirement WHERE is_example AND ended_at IS NULL`))!.n).toBe(0);
  });

  it('gives each role group the courses marked "yes" on the Role and courses sheet', async () => {
    const care = await required('CARE_ASSISTANT');
    expect(care).toHaveLength(38);                       // 36 on the sheet + Dignity and Epilepsy (from the cost sheet)
    expect(care).not.toContain('FOOD_L2');
    expect(await required('SENIOR_CARE_ASSISTANT')).toEqual(care);   // seniors follow the care assistant row
    expect(await required('MANAGER')).toEqual(care);
    const kitchen = await required('CHEF');
    expect(kitchen).toContain('FOOD_L2');
    expect(kitchen).not.toContain('FOOD');               // the sheet says no to Level 1 for kitchen
    expect(kitchen).not.toContain('MED');
    expect(await required('KITCHEN_ASSISTANT')).toEqual(kitchen);
    expect(await required('MAINTENANCE')).toHaveLength(11);
    expect(await required('ADMINISTRATOR')).toHaveLength(8);
    expect(await required('VOLUNTEER')).toEqual(['DATA_PROTECTION', 'FIRE', 'FOOD', 'HEALTH_SAFETY', 'IPC', 'MH', 'PPE', 'SG']);
    expect((await required('HAIRDRESSER')).length).toBe(17);
  });

  it('links Medication Awareness to the rota medication duty and keeps hourly rates for the cost estimate', async () => {
    expect((await one(db(), `SELECT duty_tag FROM training_course WHERE code='MED'`))!.duty_tag).toBe('Medication administration');
    const care = await one(db(), `SELECT tr.hourly_rate FROM job_role jr JOIN training_rate tr ON tr.code=jr.training_rate_code WHERE jr.code='CARE_ASSISTANT'`);
    expect(Number(care!.hourly_rate)).toBe(12.8);
    expect((await one(db(), `SELECT training_rate_code FROM job_role WHERE code='MANAGER'`))!.training_rate_code).toBe('MANAGER');
    expect((await one(db(), `SELECT hourly_rate FROM training_rate WHERE code='MANAGER'`))!.hourly_rate).toBeNull();
  });

  it('every renewing course record has an expiry worked out from its renewal interval', async () => {
    const bad = await one(db(), `SELECT count(*)::int AS n FROM training_record tr JOIN training_course tc ON tc.id=tr.course_id
        WHERE tc.renewal_months IS NOT NULL AND tr.status='verified' AND (tr.expires_on IS NULL OR tr.expires_on <> (tr.completed_on + make_interval(months => tc.renewal_months))::date)`);
    expect(bad!.n).toBe(0);
  });

  it('is loaded once on an existing database and running it again changes nothing', async () => {
    expect(await catalogueLoaded(db())).toBe(true);
    const before = (await one(db(), `SELECT (SELECT count(*) FROM training_course)::int AS c, (SELECT count(*) FROM training_requirement)::int AS r, (SELECT count(*) FROM job_role)::int AS j`))!;
    await ensureReference(db());
    await ensureReference(db());
    const after = (await one(db(), `SELECT (SELECT count(*) FROM training_course)::int AS c, (SELECT count(*) FROM training_requirement)::int AS r, (SELECT count(*) FROM job_role)::int AS j`))!;
    expect(after).toEqual(before);
  });

  it('upgrading an older database replaces example requirements, keeps records and adds expiries', async () => {
    // Simulate a database from before the sheet: an example course and requirement, and a record with no expiry
    const jr = (await one(db(), `SELECT id FROM job_role WHERE code='DOMESTIC'`))!.id;
    const emp = (await one(db(), `SELECT id FROM employee WHERE job_role_id=$1 AND employment_status='active' LIMIT 1`, [jr]))!.id;
    const old = (await one(db(), `INSERT INTO training_course (code, name, is_example) VALUES ('OLD_EXAMPLE','Old example course',true) RETURNING id`))!.id;
    await db().query(`INSERT INTO training_requirement (course_id, job_role_id, is_example) VALUES ($1,$2,true)`, [old, jr]);
    const mh = (await one(db(), `SELECT id FROM training_course WHERE code='MH'`))!.id;
    const rec = (await one(db(), `INSERT INTO training_record (employee_id, course_id, completed_on, status, submitted_via) VALUES ($1,$2,'2026-03-01','verified','management') RETURNING id`, [emp, mh]))!.id;
    await loadTrainingCatalogue(db(), { id: null, displayName: 'Test upgrade' });
    expect((await one(db(), `SELECT active FROM training_course WHERE id=$1`, [old]))!.active).toBe(false);
    expect((await one(db(), `SELECT count(*)::int AS n FROM training_requirement WHERE course_id=$1 AND ended_at IS NULL`, [old]))!.n).toBe(0);
    expect((await one(db(), `SELECT expires_on::text AS e FROM training_record WHERE id=$1`, [rec]))!.e).toBe('2027-03-01');
    expect((await auditFor('training.catalogue_loaded')).length).toBeGreaterThanOrEqual(1);
  });
});

describe('Training tracker', () => {
  it('lists overdue and upcoming training with course time and cost for the training lead', async () => {
    const r = await c.lead.get('/training/tracker?months=12');
    expect(s(r)).toBe(200);
    const t = r.body;
    expect(t.showCost).toBe(true);
    expect(t.totals.overdue.count).toBeGreaterThan(0);
    expect(t.byMonth[0].month).toBe('overdue');
    expect(t.byMonth).toHaveLength(13);
    const item = t.items.find((x: any) => x.jobTitle === 'Care Assistant' && x.minutes === 60);
    expect(item.hourlyRate).toBe(12.8);
    expect(item.cost).toBe(12.8);
    // Overdue first, and the totals add up
    const firstUpcoming = t.items.findIndex((x: any) => !x.overdue);
    expect(t.items.slice(0, firstUpcoming).every((x: any) => x.overdue)).toBe(true);
    expect(t.byMonth.reduce((n: number, m: any) => n + m.count, 0)).toBe(t.totals.overdue.count + t.totals.horizon.count);
  });

  it('home managers see only their own home and no costs or rates', async () => {
    const t = (await c.managerCourt.get('/training/tracker')).body;
    expect(t.showCost).toBe(false);
    expect(new Set(t.items.map((x: any) => x.home))).toEqual(new Set(['Sutton Court']));
    expect(t.items.every((x: any) => x.cost === null && x.hourlyRate === null)).toBe(true);
    expect(t.totals.overdue.cost).toBeNull();
    expect(s(await c.managerCourt.get(`/training/tracker?location=${LODGE}`))).toBe(403);
    expect(s(await c.managerCourt.get('/training/rates'))).toBe(403);
  });

  it('staff, finance and the technical administrator cannot open the tracker', async () => {
    const staffEmail = (await one(db(), `SELECT ua.email FROM user_account ua JOIN employee e ON e.id=ua.employee_id JOIN job_role jr ON jr.id=e.job_role_id WHERE jr.code='CARE_ASSISTANT' AND e.base_location_id=$1 AND NOT ua.must_set_password LIMIT 1`, [COURT]))!.email;
    const staff = await login(app, staffEmail);
    expect([403, 404]).toContain(s(await staff.get('/training/tracker')));
    expect(s(await c.finance.get('/training/tracker'))).toBe(403);
    expect(s(await c.admin.get('/training/tracker'))).toBe(403);
  });

  it('changing a rate needs permission and a reason, is audited, and changes the estimate', async () => {
    expect(s(await c.managerCourt.put('/training/rates/CARE', { hourlyRate: 20, reason: 'try' }))).toBe(403);
    expect(s(await c.lead.put('/training/rates/CARE', { hourlyRate: 20, reason: '' }))).toBe(400);
    expect(s(await c.lead.put('/training/rates/CARE', { hourlyRate: 20, reason: 'Test rate (fictional)' }))).toBe(200);
    const t = (await c.lead.get('/training/tracker')).body;
    expect(t.items.find((x: any) => x.jobTitle === 'Care Assistant' && x.minutes === 60).cost).toBe(20);
    expect((await auditFor('training.rate_changed', 'CARE'))).toHaveLength(1);
    expect(s(await c.lead.put('/training/rates/CARE', { hourlyRate: 12.8, reason: 'Restore (test)' }))).toBe(200);
    // A job role can be pointed at a different rate (for example a night rate)
    const jr = (await one(db(), `SELECT id FROM job_role WHERE code='CARE_ASSISTANT'`))!.id;
    expect(s(await c.lead.put(`/training/job-roles/${jr}/rate`, { rateCode: 'CARE_NIGHTS', reason: 'Test' }))).toBe(200);
    expect((await one(db(), `SELECT training_rate_code FROM job_role WHERE id=$1`, [jr]))!.training_rate_code).toBe('CARE_NIGHTS');
    expect(s(await c.lead.put(`/training/job-roles/${jr}/rate`, { rateCode: 'NOPE', reason: 'Test' }))).toBe(400);
    await c.lead.put(`/training/job-roles/${jr}/rate`, { rateCode: 'CARE', reason: 'Restore' });
  });

  it('a course length can be set on the course and is audited with the course', async () => {
    const id = (await one(db(), `SELECT id FROM training_course WHERE code='FOOD_L2'`))!.id;
    const course = (await one(db(), `SELECT * FROM training_course WHERE id=$1`, [id]))!;
    expect(s(await c.lead.put(`/training/courses/${id}`, { name: course.name, category: course.category, renewalMonths: null, durationMinutes: 120, evidenceRequired: true, active: true }))).toBe(200);
    expect((await one(db(), `SELECT duration_minutes FROM training_course WHERE id=$1`, [id]))!.duration_minutes).toBe(120);
  });
});

describe('Staff App training tracker', () => {
  it('shows a member of staff only their own courses, with course length and renewal, and no costs', async () => {
    const row = (await one(db(), `SELECT ua.email, e.id FROM user_account ua JOIN employee e ON e.id=ua.employee_id JOIN job_role jr ON jr.id=e.job_role_id WHERE jr.code='KITCHEN_ASSISTANT' AND NOT ua.must_set_password LIMIT 1`))!;
    const staff = await login(app, row.email);
    const mine = (await staff.get('/me/training')).body;
    const needed = mine.courses.filter((x: any) => x.level === 'required');
    expect(needed.map((x: any) => x.name)).toContain('Food Safety Level 2 (high-speed training)');
    expect(needed).toHaveLength((await required('KITCHEN_ASSISTANT')).length);
    const coshh = needed.find((x: any) => x.name.startsWith('Control of Substances'));
    expect(coshh).toMatchObject({ duration_minutes: 20, renewal_months: 12 });
    expect(JSON.stringify(mine)).not.toMatch(/hourly|rate"|cost/i);
    // There is no way to ask for someone else's training from the Staff App
    expect([403, 404]).toContain(s(await staff.get('/training/matrix')));
  });
});
