import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { accounts, addDays, auditFor, COURT, emailOfEmployee, freshApp, login, notificationsFor, one, q, today, type Client } from './helpers.ts';
import { getPool } from '../../server/src/db/pool.ts';
import { now } from '../../server/src/lib/clock.ts';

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

async function staffShift(jobCode: string, roleGroup: string, minDaysAhead = 2, excludeEmp: number[] = []) {
  return one(db(), `SELECT s.id, s.employee_id, s.shift_date FROM shift s JOIN employee e ON e.id=s.employee_id JOIN job_role jr ON jr.id=e.job_role_id
      WHERE s.location_id=$1 AND s.status='published' AND s.deleted_at IS NULL AND s.start_at > $2 AND s.shift_date >= $3 AND jr.code=$4 AND s.role_group=$5
        AND NOT (e.id = ANY($6)) AND NOT EXISTS (SELECT 1 FROM restriction r WHERE r.employee_id=e.id) ORDER BY s.start_at LIMIT 1`,
    [COURT, now(), addDays(today(), minDaysAhead), jobCode, roleGroup, excludeEmp]);
}

describe('Scenario 10: request and approve a swap', () => {
  let swapId: number;
  let mine: any, theirs: any;
  let requester: Client, colleague: Client;

  it('the Staff App offers only valid same-role swaps, and the request goes to the colleague', async () => {
    const s = await staffShift('CARE_ASSISTANT', 'CARE');
    requester = await login(app, await emailOfEmployee(s!.employee_id));
    const opts = await requester.get(`/me/shifts/${s!.id}/swap-options`);
    expect(opts.status).toBe(200);
    const valid = opts.body.filter((o: any) => o.valid && o.warnings.length === 0);
    expect(valid.length).toBeGreaterThan(0);
    for (const o of opts.body.filter((x: any) => x.valid)) expect(o.shift.employeeJobTitle).toBe('Care Assistant');
    mine = s; theirs = valid[0].shift;
    const r = await requester.post('/me/swaps', { myShiftId: s!.id, colleagueShiftId: theirs.id, note: 'Family wedding' });
    expect(r.status).toBe(200);
    swapId = r.body.id;
    colleague = await login(app, await emailOfEmployee(theirs.employeeId));
    expect((await notificationsFor(colleague.email)).some((n) => n.kind === 'swap.request')).toBe(true);
  });

  it('a manager cannot approve before the colleague accepts', async () => {
    expect((await mgr.post(`/swaps/${swapId}/decide`, { approve: true })).status).toBe(409);
  });

  it('the colleague accepts; the rota does not change yet; managers are asked to approve', async () => {
    const r = await colleague.post(`/me/swaps/${swapId}/respond`, { accept: true });
    expect(r.status).toBe(200);
    expect((await one(db(), `SELECT employee_id FROM shift WHERE id=$1`, [mine.id]))!.employee_id).toBe(mine.employee_id);
    expect((await notificationsFor(acc.managerCourt)).some((n) => n.kind === 'swap.awaiting')).toBe(true);
    expect((await notificationsFor(requester.email)).some((n) => n.kind === 'swap.accepted')).toBe(true);
  });

  it('the manager sees the checks and approves; both shifts change and both people are told', async () => {
    const list = await mgr.get('/swaps?status=awaiting_manager');
    const item = list.body.find((x: any) => x.id === swapId);
    expect(item.evaluation.valid).toBe(true);
    expect(item.canDecide).toBe(true);
    const r = await mgr.post(`/swaps/${swapId}/decide`, { approve: true, reason: '' });
    expect(r.status).toBe(200);
    expect((await one(db(), `SELECT employee_id FROM shift WHERE id=$1`, [mine.id]))!.employee_id).toBe(theirs.employeeId);
    expect((await one(db(), `SELECT employee_id FROM shift WHERE id=$1`, [theirs.id]))!.employee_id).toBe(mine.employee_id);
    expect((await notificationsFor(requester.email)).some((n) => n.kind === 'swap.approved')).toBe(true);
    expect((await notificationsFor(colleague.email)).some((n) => n.kind === 'swap.approved')).toBe(true);
    const trail = (await q(db(), `SELECT action FROM audit_event WHERE entity_type='swap_request' AND entity_id=$1 ORDER BY id`, [String(swapId)])).map((a) => a.action);
    expect(trail).toEqual(['swap.requested', 'swap.colleague_accepted', 'swap.approved']);
  });

  it('a manager can reject a swap, but must say why', async () => {
    const s = await staffShift('CARE_ASSISTANT', 'CARE', 3, [mine.employee_id, theirs.employeeId]);
    const req = await login(app, await emailOfEmployee(s!.employee_id));
    const opts = (await req.get(`/me/shifts/${s!.id}/swap-options`)).body.filter((o: any) => o.valid);
    const target = opts[0].shift;
    const id = (await req.post('/me/swaps', { myShiftId: s!.id, colleagueShiftId: target.id })).body.id;
    const col = await login(app, await emailOfEmployee(target.employeeId));
    await col.post(`/me/swaps/${id}/respond`, { accept: true });
    expect((await mgr.post(`/swaps/${id}/decide`, { approve: false, reason: '' })).status).toBe(400);
    const r = await mgr.post(`/swaps/${id}/decide`, { approve: false, reason: 'Training day clashes' });
    expect(r.status).toBe(200);
    expect((await one(db(), `SELECT employee_id FROM shift WHERE id=$1`, [s!.id]))!.employee_id).toBe(s!.employee_id);
    expect((await notificationsFor(req.email)).at(-1)!.kind).toBe('swap.rejected');
    expect((await auditFor('swap.rejected', id))[0].reason).toBe('Training day clashes');
  });
});

describe('Scenario 11: reject an invalid swap', () => {
  it('a Care Assistant cannot swap with a Senior Care Assistant, and the refusal is audited', async () => {
    const ca = await staffShift('CARE_ASSISTANT', 'CARE', 5);
    const sca = await staffShift('SENIOR_CARE_ASSISTANT', 'SENIOR', 5);
    const c = await login(app, await emailOfEmployee(ca!.employee_id));
    const r = await c.post('/me/swaps', { myShiftId: ca!.id, colleagueShiftId: sca!.id });
    expect(r.status).toBe(422);
    expect(r.body.details.reasons.join(' ')).toMatch(/same job role/);
    expect((await auditFor('swap.refused_invalid', ca!.id)).length).toBe(1);
    expect((await one(db(), `SELECT count(*)::int AS n FROM swap_request WHERE requester_shift_id=$1`, [ca!.id]))!.n).toBe(0);
  });
  it('someone cannot swap a shift that is not theirs', async () => {
    const a = await staffShift('CARE_ASSISTANT', 'CARE', 6);
    const b = await staffShift('CARE_ASSISTANT', 'CARE', 6, [a!.employee_id]);
    const c = await login(app, await emailOfEmployee(a!.employee_id));
    const r = await c.post('/me/swaps', { myShiftId: b!.id, colleagueShiftId: a!.id });
    expect(r.status).toBe(422);
  });
  it('the swap is re-checked at approval: if the colleague falls sick it cannot be approved', async () => {
    const s = await staffShift('CARE_ASSISTANT', 'CARE', 8);
    const req = await login(app, await emailOfEmployee(s!.employee_id));
    const opt = (await req.get(`/me/shifts/${s!.id}/swap-options`)).body.find((o: any) => o.valid && o.warnings.length === 0);
    const id = (await req.post('/me/swaps', { myShiftId: s!.id, colleagueShiftId: opt.shift.id })).body.id;
    const col = await login(app, await emailOfEmployee(opt.shift.employeeId));
    await col.post(`/me/swaps/${id}/respond`, { accept: true });
    // Colleague becomes sick on the day they would take over
    await mgr.post('/absences', { employeeId: opt.shift.employeeId, startDate: s!.shift_date, endDate: s!.shift_date });
    const r = await mgr.post(`/swaps/${id}/decide`, { approve: true, reason: 'ok' });
    expect(r.status).toBe(422);
  });
});

describe('Scenario 14: Manager or Deputy covers a Senior shift', () => {
  it('a Deputy with Senior cover can be put on a Senior shift and is labelled as covering', async () => {
    const dep = await one(db(), `SELECT e.id FROM employee e JOIN user_account u ON u.employee_id=e.id WHERE u.email=$1`, [acc.deputyCourt]);
    const st = await one(db(), `SELECT id FROM shift_type WHERE location_id=$1 AND code='E'`, [COURT]);
    const date = addDays(today(), 40);
    const add = await mgr.post('/shifts', { locationId: COURT, date, shiftTypeId: st!.id, roleGroup: 'SENIOR', employeeId: dep!.id });
    expect(add.status).toBe(200);
    expect(add.body.shifts[0].coveringLabel).toBe('Covering Senior');
  });
  it('a Care Assistant without Senior authorisation is blocked from a Senior shift', async () => {
    const ca = await one(db(), `SELECT e.id FROM employee e JOIN job_role jr ON jr.id=e.job_role_id WHERE e.base_location_id=$1 AND jr.code='CARE_ASSISTANT'
        AND NOT EXISTS (SELECT 1 FROM employee_authorised_role a WHERE a.employee_id=e.id) LIMIT 1`, [COURT]);
    const st = await one(db(), `SELECT id FROM shift_type WHERE location_id=$1 AND code='L'`, [COURT]);
    const r = await mgr.post('/shifts', { locationId: COURT, date: addDays(today(), 41), shiftTypeId: st!.id, roleGroup: 'SENIOR', employeeId: ca!.id });
    expect(r.status).toBe(409);
    expect(r.body.details.blocks.map((b: any) => b.code)).toContain('ROLE_NOT_HELD');
  });
  it('a Deputy may swap a Senior shift with a Senior Care Assistant (management Senior cover rule)', async () => {
    const depEmp = await one(db(), `SELECT e.id FROM employee e JOIN user_account u ON u.employee_id=e.id WHERE u.email=$1`, [acc.deputyCourt]);
    // Give the Deputy a published Senior shift: take an SCA's published Senior shift
    const s = await staffShift('SENIOR_CARE_ASSISTANT', 'SENIOR', 9);
    const assign = await mgr.post(`/shifts/${s!.id}/assign`, { employeeId: depEmp!.id, acks: {}, reason: 'Deputy covering Senior' });
    if (assign.status === 409) {
      const acks = Object.fromEntries(assign.body.details.missing.map((m: any) => [m.code, 'Agreed for test']));
      expect((await mgr.post(`/shifts/${s!.id}/assign`, { employeeId: depEmp!.id, acks, reason: 'Deputy covering Senior' })).status).toBe(200);
    } else expect(assign.status).toBe(200);
    const deputy = await login(app, acc.deputyCourt);
    const opts = await deputy.get(`/me/shifts/${s!.id}/swap-options`);
    expect(opts.status).toBe(200);
    const pick = opts.body.find((o: any) => o.valid && o.shift.roleGroup === 'SENIOR' && o.shift.employeeJobTitle !== 'Deputy Manager');
    expect(pick).toBeTruthy();
    const r = await deputy.post('/me/swaps', { myShiftId: s!.id, colleagueShiftId: pick.shift.id });
    expect(r.status).toBe(200);
    // The SCA could not take a Care shift through a swap with the Deputy (role check still applies to them)
    const careOpt = opts.body.find((o: any) => o.shift.roleGroup === 'CARE');
    expect(careOpt).toBeUndefined();
  });
});
