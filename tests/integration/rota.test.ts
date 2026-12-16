import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { accounts, addDays, auditFor, COURT, emailOfEmployee, findShift, freshApp, login, monday, notificationsFor, one, q, today, type Client } from './helpers.ts';
import { getPool } from '../../server/src/db/pool.ts';

let app: FastifyInstance;
let mgr: Client;
let acc: Awaited<ReturnType<typeof accounts>>;
const db = () => getPool();

beforeAll(async () => {
  app = await freshApp();
  acc = await accounts();
  mgr = await login(app, acc.managerCourt);
});
afterAll(async () => { await app.close(); });

describe('Scenario 1: plan a four-week rota', () => {
  it('shows the four-week overview and horizon for the home', async () => {
    const r = await mgr.get(`/rota/overview?location=${COURT}&from=${monday()}&weeks=4`);
    expect(r.status).toBe(200);
    expect(r.body.from).toBe(monday());
    expect(r.body.to).toBe(addDays(monday(), 27));
    expect(r.body.coverage.cells.length).toBeGreaterThan(28 * 3);
    expect(r.body.horizon.sections.map((s: any) => s.section).sort()).toEqual(['CARE', 'HSK_DOM', 'KITCHEN']);
  });

  it('fills a new week from the usual staffing pattern as draft vacancies', async () => {
    const week = addDays(monday(), 35);
    const before = await one(db(), `SELECT count(*)::int AS n FROM shift WHERE location_id=$1 AND shift_date BETWEEN $2 AND $3 AND deleted_at IS NULL`, [COURT, week, addDays(week, 6)]);
    expect(before!.n).toBe(0);
    const r = await mgr.post('/rota/fill-from-guide', { locationId: COURT, week, sections: ['CARE'] });
    expect(r.status).toBe(200);
    // Court: E, L, N each 1 Senior + 3 Care = 12 positions a day
    expect(r.body.created).toBe(7 * 12);
    const rows = await q(db(), `SELECT status, employee_id FROM shift WHERE location_id=$1 AND shift_date BETWEEN $2 AND $3 AND deleted_at IS NULL`, [COURT, week, addDays(week, 6)]);
    expect(rows.every((x) => x.status === 'draft' && x.employee_id === null)).toBe(true);
  });

  it('copies the previous week for another department, keeping people only where checks pass', async () => {
    const from = addDays(monday(), 28), to = addDays(monday(), 35);
    const r = await mgr.post('/rota/copy-week', { locationId: COURT, fromWeek: from, toWeek: to, sections: ['KITCHEN'] });
    expect(r.status).toBe(200);
    const src = await one(db(), `SELECT count(*)::int AS n FROM shift WHERE location_id=$1 AND rota_section='KITCHEN' AND shift_date BETWEEN $2 AND $3 AND deleted_at IS NULL`, [COURT, from, addDays(from, 6)]);
    const dst = await q(db(), `SELECT status, employee_id FROM shift WHERE location_id=$1 AND rota_section='KITCHEN' AND shift_date BETWEEN $2 AND $3 AND deleted_at IS NULL`, [COURT, to, addDays(to, 6)]);
    expect(dst.length).toBe(src!.n);
    expect(dst.every((x) => x.status === 'draft')).toBe(true);
    expect(dst.filter((x) => x.employee_id).length).toBeGreaterThan(0);
  });

  it('adds, edits and removes a draft shift, with each step audited', async () => {
    const date = addDays(monday(), 36);
    const st = await one(db(), `SELECT id FROM shift_type WHERE location_id=$1 AND code='E'`, [COURT]);
    const add = await mgr.post('/shifts', { locationId: COURT, date, shiftTypeId: st!.id, roleGroup: 'CARE' });
    expect(add.status).toBe(200);
    const id = add.body.shifts[0].id;
    expect(add.body.shifts[0].status).toBe('draft');
    const ed = await mgr.patch(`/shifts/${id}`, { start: '08:00', end: '14:00', reason: 'Later start' });
    expect(ed.status).toBe(200);
    expect(ed.body.start).toBe('08:00');
    const del = await mgr.del(`/shifts/${id}`, { reason: 'Not needed' });
    expect(del.status).toBe(200);
    expect((await auditFor('shift.created', id)).length).toBe(1);
    expect((await auditFor('shift.edited', id)).length).toBe(1);
    expect((await auditFor('shift.deleted', id)).length).toBe(1);
  });

  it('refuses a shift in the past', async () => {
    const st = await one(db(), `SELECT id FROM shift_type WHERE location_id=$1 AND code='E'`, [COURT]);
    const r = await mgr.post('/shifts', { locationId: COURT, date: addDays(today(), -1), shiftTypeId: st!.id, roleGroup: 'CARE' });
    expect(r.status).toBe(409);
  });
});

describe('Scenario 2: staged publication', () => {
  it('publishes one department without publishing the others, and staff see only published shifts', async () => {
    const from = addDays(monday(), 28), to = addDays(monday(), 34);
    // Put a person on a Care draft so we can follow the notification
    const draft = await one(db(), `SELECT s.id, s.employee_id FROM shift s WHERE s.location_id=$1 AND s.rota_section='CARE' AND s.status='draft' AND s.employee_id IS NOT NULL AND s.shift_date BETWEEN $2 AND $3 LIMIT 1`, [COURT, from, to]);
    expect(draft).toBeTruthy();
    const staffEmail = await emailOfEmployee(draft!.employee_id);
    const staff = await login(app, staffEmail);
    const mineBefore = await staff.get(`/me/shifts?from=${from}&to=${to}`);
    expect(mineBefore.body.some((s: any) => s.id === draft!.id)).toBe(false);

    const kitchenDraftsBefore = await one(db(), `SELECT count(*)::int AS n FROM shift WHERE location_id=$1 AND rota_section='KITCHEN' AND status='draft' AND shift_date BETWEEN $2 AND $3 AND deleted_at IS NULL`, [COURT, from, to]);
    const r = await mgr.post('/rota/publish', { locationId: COURT, sections: ['CARE'], from, to });
    expect(r.status).toBe(200);
    expect(r.body.results[0].newlyPublished).toBeGreaterThan(0);
    const careDrafts = await one(db(), `SELECT count(*)::int AS n FROM shift WHERE location_id=$1 AND rota_section='CARE' AND status='draft' AND shift_date BETWEEN $2 AND $3 AND deleted_at IS NULL`, [COURT, from, to]);
    expect(careDrafts!.n).toBe(0);
    const kitchenDraftsAfter = await one(db(), `SELECT count(*)::int AS n FROM shift WHERE location_id=$1 AND rota_section='KITCHEN' AND status='draft' AND shift_date BETWEEN $2 AND $3 AND deleted_at IS NULL`, [COURT, from, to]);
    expect(kitchenDraftsAfter!.n).toBe(kitchenDraftsBefore!.n);

    const mineAfter = await staff.get(`/me/shifts?from=${from}&to=${to}`);
    expect(mineAfter.body.some((s: any) => s.id === draft!.id)).toBe(true);
    const n = await notificationsFor(staffEmail);
    expect(n.some((x) => x.kind === 'rota.published')).toBe(true);
    expect((await auditFor('rota.published')).length).toBeGreaterThan(0);
  });

  it('keeps a snapshot so the published version can be compared later', async () => {
    const list = await mgr.get(`/rota/publications?location=${COURT}`);
    expect(list.status).toBe(200);
    const latest = list.body[0];
    const diff = await mgr.get(`/rota/publications/${latest.id}`);
    expect(diff.status).toBe(200);
    expect(diff.body.rows.every((r: any) => r.change === null)).toBe(true);
  });

  it('the horizon only counts days where every shift is published', async () => {
    const hz = await mgr.get(`/rota/horizon`);
    const court = hz.body.find((h: any) => h.id === COURT);
    const care = court.sections.find((s: any) => s.section === 'CARE');
    // Seeded Court Care is published only part way; the horizon stops at the first draft day
    expect(care.publishedThrough < care.firstDraftDate || care.firstDraftDate === null).toBe(true);
  });
});

describe('Scenario 3: edit a published shift', () => {
  it('marks it changed since publication, notifies the person and records history', async () => {
    const s = await findShift(`s.location_id=$2 AND s.status='published' AND s.employee_id IS NOT NULL AND s.shift_date > $3 AND s.role_group='CARE' AND NOT s.changed_after_publish`, [COURT, addDays(today(), 2)]);
    const email = await emailOfEmployee(s!.employee_id);
    const before = (await notificationsFor(email)).length;
    const r = await mgr.patch(`/shifts/${s!.id}`, { start: s!.start_time, end: s!.end_time === '14:30' ? '14:00' : s!.end_time, reason: 'Finishing early for training' });
    expect(r.status).toBe(200);
    expect(r.body.changedAfterPublish).toBe(true);
    const after = await notificationsFor(email);
    expect(after.length).toBe(before + 1);
    expect(after.at(-1)!.kind).toBe('shift.changed');
    const detail = await mgr.get(`/shifts/${s!.id}`);
    expect(detail.body.history[0].action).toBe('shift.edited');
    expect(detail.body.history[0].reason).toBe('Finishing early for training');
  });

  it('a Deputy without the published-edit permission removed cannot change published shifts', async () => {
    const hr = await login(app, acc.hr);
    const off = await hr.put('/permissions-matrix', { role: 'DEPUTY_MANAGER', permission: 'rota.edit_published', granted: false, reason: 'Test of configurable permissions' });
    expect(off.status).toBe(200);
    const dep = await login(app, acc.deputyCourt);
    const s = await findShift(`s.location_id=$2 AND s.status='published' AND s.shift_date > $3`, [COURT, addDays(today(), 2)]);
    const r = await dep.patch(`/shifts/${s!.id}`, { start: s!.start_time, end: s!.end_time, reason: 'x' });
    expect(r.status).toBe(403);
    await hr.put('/permissions-matrix', { role: 'DEPUTY_MANAGER', permission: 'rota.edit_published', granted: true, reason: 'Restore after test' });
    const r2 = await dep.patch(`/shifts/${s!.id}`, { start: s!.start_time, end: s!.end_time, reason: 'No change' });
    expect(r2.status).toBe(200);
  });

  it('a shift that has started can no longer be edited', async () => {
    const started = await one(db(), `SELECT id, start_time, end_time FROM shift WHERE location_id=$1 AND deleted_at IS NULL AND start_at < now() - interval '1 day' AND status='published' LIMIT 1`, [COURT]);
    const r = await mgr.patch(`/shifts/${started!.id}`, { start: started!.start_time, end: started!.end_time, reason: 'x' });
    expect(r.status).toBe(409);
  });
});

describe('Scenario 4: change staffing levels', () => {
  it('changes a usual staffing guide with a reason, which changes coverage', async () => {
    const g = await one(db(), `SELECT g.id, g.usual_count, g.shift_type_id FROM staffing_guide g JOIN shift_type st ON st.id=g.shift_type_id WHERE g.location_id=$1 AND st.code='E' AND g.role_group='CARE'`, [COURT]);
    const r = await mgr.put(`/staffing-guide/${g!.id}`, { usualCount: g!.usual_count + 1, optionalCount: 0, reason: 'Two residents need two-to-one care' });
    expect(r.status).toBe(200);
    const cov = await mgr.get(`/rota/overview?location=${COURT}&from=${monday()}&weeks=1`);
    const cell = cov.body.coverage.cells.find((c: any) => c.shiftCode === 'E' && c.date === addDays(today(), 1));
    expect(cell.roles.find((x: any) => x.roleGroup === 'CARE').usual).toBe(g!.usual_count + 1);
    expect(['below_usual', 'no_senior']).toContain(cell.state);
    expect((await auditFor('staffing.guide_changed', g!.id))[0].reason).toBe('Two residents need two-to-one care');
  });

  it('adds extra positions for one shift and records a one-off variation', async () => {
    const st = await one(db(), `SELECT id FROM shift_type WHERE location_id=$1 AND code='L'`, [COURT]);
    const date = addDays(today(), 3);
    const add = await mgr.post('/shifts', { locationId: COURT, date, shiftTypeId: st!.id, roleGroup: 'CARE', count: 2 });
    expect(add.status).toBe(200);
    expect(add.body.shifts.length).toBe(2);
    // The range is already published, so the new positions go live straight away as vacancies
    expect(add.body.shifts[0].status).toBe('published');
    const v = await mgr.post('/rota/variation', { locationId: COURT, date, shiftTypeId: st!.id, reason: 'Activity trip needs extra staff' });
    expect(v.status).toBe(200);
    const cov = await mgr.get(`/rota/overview?location=${COURT}&from=${date}&weeks=1`);
    const cell = cov.body.coverage.cells.find((c: any) => c.shiftCode === 'L' && c.date === date);
    expect(cell.variation.reason).toBe('Activity trip needs extra staff');
  });

  it('Finance cannot change staffing levels', async () => {
    const fin = await login(app, acc.finance);
    const g = await one(db(), `SELECT id FROM staffing_guide WHERE location_id=$1 LIMIT 1`, [COURT]);
    expect((await fin.put(`/staffing-guide/${g!.id}`, { usualCount: 9, optionalCount: 0, reason: 'Should fail' })).status).toBe(403);
  });
});

describe('Scenarios 17 and 18: breaks and overnight shifts through the API', () => {
  it('a night shift is stored crossing midnight with correct paid time', async () => {
    const s = await one(db(), `SELECT id FROM shift WHERE location_id=$1 AND start_time='22:00' AND deleted_at IS NULL LIMIT 1`, [COURT]);
    const d = await mgr.get(`/shifts/${s!.id}`);
    const sh = d.body.shift;
    expect(sh.end).toBe('07:00');
    expect(sh.isNight).toBe(true);
    expect(sh.scheduledMinutes).toBe(540);
    expect(sh.paidBreakMinutes).toBe(30);
    expect(sh.unpaidBreakMinutes).toBe(30);
    expect(sh.paidMinutes).toBe(510);
    expect(new Date(sh.endAt).getTime() - new Date(sh.startAt).getTime()).toBe(540 * 60000);
  });
  it('an unpaid break change alters paid hours, a paid break does not', async () => {
    const s = await findShift(`s.location_id=$2 AND s.status='draft' AND s.start_time='07:00'`, [COURT]);
    const a = await mgr.patch(`/shifts/${s!.id}`, { start: '07:00', end: '14:30', unpaidBreakMinutes: 45, paidBreakMinutes: 0, reason: 'Longer break' });
    expect(a.body.paidMinutes).toBe(450 - 45);
    const b = await mgr.patch(`/shifts/${s!.id}`, { start: '07:00', end: '14:30', unpaidBreakMinutes: 45, paidBreakMinutes: 15, reason: 'Paid break added' });
    expect(b.body.paidMinutes).toBe(450 - 45);
  });
});
