import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { accounts, addDays, auditFor, COURT, freshApp, LODGE, login, monday, one, q, type Client } from './helpers.ts';
import { getPool } from '../../server/src/db/pool.ts';

/** Saved shift patterns: save weeks of a home's rota by name and apply them to later weeks, as drafts, with every check re-run. */
let app: FastifyInstance;
let mgr: Client;
let lodgeMgr: Client;
let acc: Awaited<ReturnType<typeof accounts>>;
const db = () => getPool();
const countIn = async (loc: number, from: string, days: number, extra = '') =>
  (await one(db(), `SELECT count(*)::int AS n FROM shift WHERE location_id=$1 AND shift_date BETWEEN $2 AND $3 AND deleted_at IS NULL ${extra}`, [loc, from, addDays(from, days - 1)]))!.n;

beforeAll(async () => {
  app = await freshApp();
  acc = await accounts();
  mgr = await login(app, acc.managerCourt);
  lodgeMgr = await login(app, acc.managerLodge);
});
afterAll(async () => { await app.close(); });

describe('Saved shift patterns', () => {
  const src = () => addDays(monday(), 7);       // next week has seeded shifts
  let one1 = 0, two = 0;

  it('saves a week of the rota as a named pattern, with the people', async () => {
    const n = await countIn(COURT, src(), 7, `AND rota_section='KITCHEN'`);
    expect(n).toBeGreaterThan(0);
    const r = await mgr.post('/rota/patterns', { locationId: COURT, name: 'Kitchen standard week', fromWeek: src(), weeks: 1, sections: ['KITCHEN'], withPeople: true });
    expect(r.status).toBe(200);
    expect(r.body.shiftCount).toBe(n);
    one1 = r.body.id;
    const d = await mgr.get(`/rota/patterns/${one1}`);
    expect(d.body.shifts.length).toBe(n);
    expect(d.body.shifts.some((s: any) => s.employeeId)).toBe(true);
    expect((await auditFor('rota.pattern_saved', one1)).length).toBe(1);
  });

  it('refuses a duplicate name, a non-Monday start and empty weeks', async () => {
    expect((await mgr.post('/rota/patterns', { locationId: COURT, name: 'kitchen STANDARD week', fromWeek: src(), weeks: 1, sections: ['KITCHEN'], withPeople: true })).status).toBe(409);
    expect((await mgr.post('/rota/patterns', { locationId: COURT, name: 'X', fromWeek: addDays(src(), 1), weeks: 1, sections: ['KITCHEN'], withPeople: true })).status).toBe(400);
    expect((await mgr.post('/rota/patterns', { locationId: COURT, name: 'Empty', fromWeek: addDays(monday(), 7 * 60), weeks: 1, sections: ['KITCHEN'], withPeople: true })).status).toBe(400);
  });

  it('applies a pattern to many weeks far ahead as drafts, placing people only where checks pass', async () => {
    const first = addDays(monday(), 7 * 40);
    expect(await countIn(COURT, first, 7 * 12, `AND rota_section='KITCHEN'`)).toBe(0);
    const r = await mgr.post(`/rota/patterns/${one1}/apply`, { firstWeek: first, weeks: 12 });
    expect(r.status).toBe(200);
    const perWeek = (await mgr.get(`/rota/patterns/${one1}`)).body.shifts.length;
    expect(r.body.created).toBe(perWeek * 12);
    const rows = await q(db(), `SELECT status, employee_id FROM shift WHERE location_id=$1 AND rota_section='KITCHEN' AND shift_date BETWEEN $2 AND $3 AND deleted_at IS NULL`,
      [COURT, first, addDays(first, 7 * 12 - 1)]);
    expect(rows.length).toBe(perWeek * 12);
    expect(rows.every((x) => x.status === 'draft')).toBe(true);
    expect(rows.filter((x) => x.employee_id).length).toBe(r.body.assigned);
    expect(r.body.assigned + r.body.leftVacant.length).toBeGreaterThan(0);
    expect((await auditFor('rota.pattern_applied', one1)).length).toBe(1);
  });

  it('leaves days that already have shifts alone when applied again', async () => {
    const first = addDays(monday(), 7 * 40);
    const before = await countIn(COURT, first, 7, `AND rota_section='KITCHEN'`);
    const r = await mgr.post(`/rota/patterns/${one1}/apply`, { firstWeek: first, weeks: 1 });
    expect(r.status).toBe(200);
    expect(r.body.created).toBe(0);
    expect(r.body.skippedDays.length).toBeGreaterThan(0);
    expect(await countIn(COURT, first, 7, `AND rota_section='KITCHEN'`)).toBe(before);
  });

  it('can add positions only, without the people', async () => {
    const first = addDays(monday(), 7 * 55);
    const r = await mgr.post(`/rota/patterns/${one1}/apply`, { firstWeek: first, weeks: 1, withPeople: false });
    expect(r.status).toBe(200);
    expect(r.body.assigned).toBe(0);
    expect(await countIn(COURT, first, 7, `AND rota_section='KITCHEN' AND employee_id IS NOT NULL`)).toBe(0);
    expect(await countIn(COURT, first, 7, `AND rota_section='KITCHEN'`)).toBe(r.body.created);
  });

  it('repeats a two-week pattern in turn, and can start on week 2', async () => {
    // Build a distinctive two-week Housekeeping pattern far ahead: one shift in week 1 (Monday), two in week 2 (Tuesday)
    const base = addDays(monday(), 7 * 70);
    const st = await one(db(), `SELECT id FROM shift_type WHERE location_id=$1 AND rota_section='HSK_DOM' ORDER BY sort_order LIMIT 1`, [COURT]);
    const rg = await one(db(), `SELECT role_group FROM shift WHERE location_id=$1 AND rota_section='HSK_DOM' LIMIT 1`, [COURT]);
    expect((await mgr.post('/shifts', { locationId: COURT, date: base, shiftTypeId: st!.id, roleGroup: rg!.role_group })).status).toBe(200);
    expect((await mgr.post('/shifts', { locationId: COURT, date: addDays(base, 8), shiftTypeId: st!.id, roleGroup: rg!.role_group, count: 2 })).status).toBe(200);
    const s = await mgr.post('/rota/patterns', { locationId: COURT, name: 'Housekeeping rolling 2 weeks', fromWeek: base, weeks: 2, sections: ['HSK_DOM'], withPeople: false });
    expect(s.status).toBe(200);
    two = s.body.id;
    const first = addDays(monday(), 7 * 80);
    const r = await mgr.post(`/rota/patterns/${two}/apply`, { firstWeek: first, weeks: 4, startAtWeek: 2 });
    expect(r.status).toBe(200);
    expect(r.body.created).toBe(2 + 1 + 2 + 1);
    // Starting on pattern week 2: weeks 1 and 3 get the Tuesday pair, weeks 2 and 4 get the Monday single
    expect(await countIn(COURT, addDays(first, 1), 1, `AND rota_section='HSK_DOM'`)).toBe(2);
    expect(await countIn(COURT, addDays(first, 7), 1, `AND rota_section='HSK_DOM'`)).toBe(1);
    expect(await countIn(COURT, addDays(first, 15), 1, `AND rota_section='HSK_DOM'`)).toBe(2);
    expect(await countIn(COURT, addDays(first, 21), 1, `AND rota_section='HSK_DOM'`)).toBe(1);
  });

  it('never adds shifts to past or published days', async () => {
    const pubs = await q(db(), `SELECT date_from, date_to FROM publication WHERE location_id=$1 AND rota_section='KITCHEN' ORDER BY date_from LIMIT 1`, [COURT]);
    expect(pubs.length).toBe(1);
    const r = await mgr.post(`/rota/patterns/${one1}/apply`, { firstWeek: addDays(monday(), -7), weeks: 1, withPeople: false });
    expect(r.status).toBe(200);
    expect(r.body.created).toBe(0);
  });

  it('keeps patterns to the home: another home manager cannot see, apply or remove them', async () => {
    expect((await lodgeMgr.get(`/rota/patterns?location=${COURT}`)).status).toBe(403);
    expect([403, 404]).toContain((await lodgeMgr.get(`/rota/patterns/${one1}`)).status);
    expect([403, 404]).toContain((await lodgeMgr.post(`/rota/patterns/${one1}/apply`, { firstWeek: addDays(monday(), 7 * 90), weeks: 1 })).status);
    expect([403, 404]).toContain((await lodgeMgr.post(`/rota/patterns/${one1}/remove`)).status);
    const own = await lodgeMgr.get(`/rota/patterns?location=${LODGE}`);
    expect(own.status).toBe(200);
    expect(own.body.length).toBe(0);
  });

  it('renames and removes a pattern, keeping it on record and leaving shifts in place', async () => {
    expect((await mgr.patch(`/rota/patterns/${two}`, { name: 'Housekeeping fortnight' })).status).toBe(200);
    const shiftsBefore = await countIn(COURT, addDays(monday(), 7 * 80), 28);
    expect((await mgr.post(`/rota/patterns/${two}/remove`)).status).toBe(200);
    const list = await mgr.get(`/rota/patterns?location=${COURT}`);
    expect(list.body.map((p: any) => p.id)).not.toContain(two);
    expect((await one(db(), `SELECT archived_at FROM rota_pattern WHERE id=$1`, [two]))!.archived_at).not.toBeNull();
    expect(await countIn(COURT, addDays(monday(), 7 * 80), 28)).toBe(shiftsBefore);
    expect((await mgr.post(`/rota/patterns/${two}/apply`, { firstWeek: addDays(monday(), 7 * 90), weeks: 1 })).status).toBe(404);
    expect((await auditFor('rota.pattern_removed', two)).length).toBe(1);
  });
});
