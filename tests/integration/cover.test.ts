import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { accounts, addDays, auditFor, COURT, emailOfEmployee, freshApp, login, notificationsFor, one, q, today, type Client } from './helpers.ts';
import { getPool } from '../../server/src/db/pool.ts';
import { now } from '../../server/src/lib/clock.ts';

let app: FastifyInstance;
let mgr: Client;
let acc: Awaited<ReturnType<typeof accounts>>;
const db = () => getPool();
let sick: { id: number; email: string };
let vacatedIds: number[] = [];
let coverId: number;
let recipients: { employeeId: number; name: string; payLabel: string }[] = [];
let volunteer: Client & { employeeId: number };

beforeAll(async () => {
  app = await freshApp();
  acc = await accounts();
  mgr = await login(app, acc.managerCourt);
  // A Court care assistant with published shifts in the next three days
  const e = await one(db(), `SELECT e.id FROM employee e JOIN job_role jr ON jr.id=e.job_role_id
      WHERE e.base_location_id=$1 AND jr.code='CARE_ASSISTANT' AND e.contract_type='contracted'
        AND (SELECT count(*) FROM shift s WHERE s.employee_id=e.id AND s.status='published' AND s.start_at > $2 AND s.shift_date BETWEEN $3 AND $4 AND s.deleted_at IS NULL) >= 2
        AND NOT EXISTS (SELECT 1 FROM restriction r WHERE r.employee_id=e.id) ORDER BY e.id LIMIT 1`, [COURT, now(), today(), addDays(today(), 3)]);
  sick = { id: e!.id, email: await emailOfEmployee(e!.id) };
});
afterAll(async () => { await app.close(); });

describe('Scenarios 5 and 6: record sickness and create vacancies automatically', () => {
  it('records the absence and vacates every shift not yet started', async () => {
    const shifts = await q(db(), `SELECT id FROM shift WHERE employee_id=$1 AND deleted_at IS NULL AND shift_date BETWEEN $2 AND $3 AND start_at > $4`, [sick.id, today(), addDays(today(), 3), now()]);
    const r = await mgr.post('/absences', { employeeId: sick.id, startDate: today(), endDate: addDays(today(), 3), notes: 'Phoned in at 06:10' });
    expect(r.status).toBe(200);
    vacatedIds = r.body.vacated.map((s: any) => s.id);
    expect(vacatedIds.sort()).toEqual(shifts.map((s) => s.id).sort());
    for (const v of r.body.vacated) {
      expect(v.employeeId).toBeNull();
      expect(v.vacancyReason).toBe('sickness');
      expect(v.vacatedEmployeeName).toBeTruthy();
    }
    const vac = await mgr.get(`/vacancies?location=${COURT}&days=7`);
    for (const id of vacatedIds) expect(vac.body.some((s: any) => s.id === id)).toBe(true);
    expect((await auditFor('absence.recorded', r.body.absenceId)).length).toBe(1);
    expect((await auditFor('shift.vacated')).filter((a) => vacatedIds.includes(Number(a.entity_id))).length).toBe(vacatedIds.length);
    const n = await notificationsFor(sick.email);
    expect(n.at(-1)!.kind).toBe('absence.recorded');
  });

  it('the sick person cannot be put back on a shift during the absence', async () => {
    const r = await mgr.post(`/shifts/${vacatedIds[0]}/assign`, { employeeId: sick.id, acks: {} });
    expect(r.status).toBe(409);
    expect(r.body.details.blocks.map((b: any) => b.code)).toContain('ON_ABSENCE');
  });

  it('suggests suitable replacements, best first, and explains who is not suitable', async () => {
    const r = await mgr.get(`/shifts/${vacatedIds[0]}/candidates`);
    expect(r.status).toBe(200);
    const list = r.body.candidates as any[];
    const order = { suitable: 0, with_warnings: 1, other_home: 2, ineligible: 3 } as Record<string, number>;
    for (let i = 1; i < list.length; i++) expect(order[list[i].category]).toBeGreaterThanOrEqual(order[list[i - 1].category]);
    expect(list.filter((c) => c.category === 'suitable').length).toBeGreaterThan(0);
    const me = list.find((c) => c.employeeId === sick.id);
    expect(me.category).toBe('ineligible');
    // People who would need a cross-home override are shown separately
    expect(list.some((c) => c.category === 'other_home')).toBe(true);
  });
});

describe('Scenario 7: advertise the extra shift through the Staff App', () => {
  it('refuses to send to someone who is not eligible', async () => {
    const r = await mgr.post(`/shifts/${vacatedIds[0]}/cover-requests`, { audience: 'selected', employeeIds: [sick.id] });
    expect(r.status).toBe(422);
    expect(r.body.details.notEligible.length).toBe(1);
  });
  it('sends to the suitable group with an additional-hours or overtime label', async () => {
    const r = await mgr.post(`/shifts/${vacatedIds[0]}/cover-requests`, { audience: 'suitable_group', message: 'Short notice, thank you!' });
    expect(r.status).toBe(200);
    coverId = r.body.coverRequestId;
    recipients = r.body.recipients;
    expect(recipients.length).toBeGreaterThan(0);
    expect(recipients.every((x) => ['additional', 'overtime'].includes(x.payLabel))).toBe(true);
    expect(recipients.some((x) => x.employeeId === sick.id)).toBe(false);
    expect((await auditFor('cover.requested', coverId)).length).toBe(1);
  });
});

describe('Scenario 22 (part): notifications reach the correct users', () => {
  it('every recipient, and only recipients, get the offer', async () => {
    const offers = await q(db(), `SELECT ua.employee_id FROM notification n JOIN user_account ua ON ua.id=n.user_id WHERE n.kind='cover.offer' AND (n.payload->>'coverRequestId')::int=$1`, [coverId]);
    expect(offers.map((o) => o.employee_id).sort()).toEqual(recipients.map((r) => r.employeeId).sort());
  });
});

describe('Scenario 8: a staff member volunteers', () => {
  it('a recipient sees the offer in the Staff App and volunteers', async () => {
    const r0 = recipients[0];
    volunteer = Object.assign(await login(app, await emailOfEmployee(r0.employeeId)), { employeeId: r0.employeeId });
    const offers = await volunteer.get('/me/offers');
    expect(offers.body.some((o: any) => o.id === coverId)).toBe(true);
    const r = await volunteer.post(`/me/offers/${coverId}/respond`, { response: 'volunteered' });
    expect(r.status).toBe(200);
    expect((await auditFor('cover.volunteered', coverId)).length).toBe(1);
  });
  it('Court managers are told; Manor managers are not', async () => {
    const court = await notificationsFor(acc.managerCourt);
    expect(court.some((n) => n.kind === 'cover.volunteer' && n.payload.coverRequestId === coverId)).toBe(true);
    const deputy = await notificationsFor(acc.deputyCourt);
    expect(deputy.some((n) => n.kind === 'cover.volunteer')).toBe(true);
    const manor = await notificationsFor(acc.managerManor);
    expect(manor.some((n) => n.kind === 'cover.volunteer')).toBe(false);
  });
  it('someone who was not offered the shift cannot volunteer', async () => {
    const other = await one(db(), `SELECT e.id FROM employee e WHERE e.base_location_id=$1 AND NOT (e.id = ANY($2)) AND EXISTS (SELECT 1 FROM user_account u WHERE u.employee_id=e.id) LIMIT 1`, [COURT, recipients.map((r) => r.employeeId)]);
    const c = await login(app, await emailOfEmployee(other!.id));
    expect((await c.post(`/me/offers/${coverId}/respond`, { response: 'volunteered' })).status).toBe(404);
  });
  it('a second recipient also volunteers', async () => {
    if (recipients.length < 2) return;
    const c = await login(app, await emailOfEmployee(recipients[1].employeeId));
    expect((await c.post(`/me/offers/${coverId}/respond`, { response: 'volunteered' })).status).toBe(200);
  });
});

describe('Scenario 9: the manager approves', () => {
  it('Finance cannot approve cover', async () => {
    const fin = await login(app, acc.finance);
    expect((await fin.post(`/cover-requests/${coverId}/approve`, { employeeId: volunteer.employeeId, acks: {} })).status).toBe(403);
  });
  it('approval re-runs the checks, fills the shift and tells everyone', async () => {
    const r = await mgr.post(`/cover-requests/${coverId}/approve`, { employeeId: volunteer.employeeId, acks: {} });
    expect(r.status).toBe(200);
    expect(r.body.shift.employeeId).toBe(volunteer.employeeId);
    const cr = await one(db(), `SELECT status, filled_employee_id FROM cover_request WHERE id=$1`, [coverId]);
    expect(cr).toMatchObject({ status: 'filled', filled_employee_id: volunteer.employeeId });
    const mine = await volunteer.get('/me/shifts');
    expect(mine.body.some((s: any) => s.id === vacatedIds[0])).toBe(true);
    expect((await notificationsFor(volunteer.email)).some((n) => n.kind === 'cover.approved')).toBe(true);
    if (recipients.length >= 2) expect((await notificationsFor(await emailOfEmployee(recipients[1].employeeId))).some((n) => n.kind === 'cover.filled')).toBe(true);
    expect((await auditFor('cover.approved', vacatedIds[0])).length).toBe(1);
  });
  it('a filled request cannot be approved twice', async () => {
    expect((await mgr.post(`/cover-requests/${coverId}/approve`, { employeeId: volunteer.employeeId, acks: {} })).status).toBe(409);
  });
});

describe('Staff ask for help with a shift', () => {
  it('stays on the shift until the manager acts, then cover replaces them', async () => {
    const s = await one(db(), `SELECT s.id, s.employee_id FROM shift s JOIN employee e ON e.id=s.employee_id JOIN job_role jr ON jr.id=e.job_role_id
        WHERE s.location_id=$1 AND s.status='published' AND s.start_at > $2 AND s.shift_date > $3 AND jr.code='CARE_ASSISTANT' AND s.role_group='CARE' AND s.deleted_at IS NULL ORDER BY s.start_at LIMIT 1`, [COURT, now(), addDays(today(), 4)]);
    const staff = await login(app, await emailOfEmployee(s!.employee_id));
    const h = await staff.post('/me/help', { shiftId: s!.id, message: 'Childcare has fallen through' });
    expect(h.status).toBe(200);
    expect((await one(db(), `SELECT employee_id FROM shift WHERE id=$1`, [s!.id]))!.employee_id).toBe(s!.employee_id);
    expect((await notificationsFor(acc.managerCourt)).some((n) => n.kind === 'help.requested')).toBe(true);
    const cr = await mgr.post(`/shifts/${s!.id}/cover-requests`, { audience: 'suitable_group', helpRequestId: h.body.id });
    expect(cr.status).toBe(200);
    const pick = cr.body.recipients[0];
    const ap = await mgr.post(`/cover-requests/${cr.body.coverRequestId}/approve`, { employeeId: pick.employeeId, acks: {} });
    expect(ap.status).toBe(200);
    expect((await one(db(), `SELECT status FROM help_request WHERE id=$1`, [h.body.id]))!.status).toBe('resolved');
    expect((await notificationsFor(staff.email)).some((n) => n.kind === 'shift.removed')).toBe(true);
  });
});
