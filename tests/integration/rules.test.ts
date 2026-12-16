import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { accounts, addDays, auditFor, COURT, freshApp, LODGE, login, MANOR, monday, one, q, today, type Client } from './helpers.ts';
import { getPool } from '../../server/src/db/pool.ts';
import { isoWeekday } from '../../server/src/lib/time.ts';

let app: FastifyInstance;
let acc: Awaited<ReturnType<typeof accounts>>;
const mgrs: Record<number, Client> = {};
const db = () => getPool();
// An empty week beyond the seeded rota, so the checks are not affected by other shifts
const week = () => addDays(monday(), 35);

beforeAll(async () => {
  app = await freshApp();
  acc = await accounts();
  mgrs[COURT] = await login(app, acc.managerCourt);
  mgrs[MANOR] = await login(app, acc.managerManor);
  mgrs[LODGE] = await login(app, acc.managerLodge);
});
afterAll(async () => { await app.close(); });

async function draft(loc: number, date: string, code: string, roleGroup: string) {
  const st = await one(db(), `SELECT id FROM shift_type WHERE location_id=$1 AND code=$2`, [loc, code]);
  const r = await mgrs[loc].post('/shifts', { locationId: loc, date, shiftTypeId: st!.id, roleGroup });
  expect(r.status).toBe(200);
  return r.body.shifts[0].id as number;
}
async function checkCodes(loc: number, shiftId: number, employeeId: number) {
  const r = await mgrs[loc].post(`/shifts/${shiftId}/check`, { employeeId });
  expect(r.status).toBe(200);
  return r.body.checks.map((c: any) => c.code) as string[];
}
async function restricted(kind: string) {
  return (await one(db(), `SELECT r.employee_id, r.params, e.base_location_id FROM restriction r JOIN employee e ON e.id=r.employee_id WHERE r.kind=$1 AND r.ended_at IS NULL ORDER BY r.id LIMIT 1`, [kind]))!;
}

describe('Scenario 12: prevent unauthorised cross-home allocation', () => {
  let manorOnly: number;
  let shiftId: number;
  beforeAll(async () => {
    manorOnly = (await one(db(), `SELECT e.id FROM employee e JOIN job_role jr ON jr.id=e.job_role_id WHERE e.base_location_id=$1 AND jr.code='CARE_ASSISTANT'
        AND NOT EXISTS (SELECT 1 FROM employee_location_authorisation a WHERE a.employee_id=e.id AND a.location_id<>$1)
        AND NOT EXISTS (SELECT 1 FROM restriction r WHERE r.employee_id=e.id) ORDER BY e.id LIMIT 1`, [MANOR]))!.id;
    shiftId = await draft(COURT, addDays(week(), 1), 'E', 'CARE');
  });

  it('a Deputy (no override permission) is blocked outright', async () => {
    const dep = await login(app, acc.deputyCourt);
    const r = await dep.post(`/shifts/${shiftId}/assign`, { employeeId: manorOnly, acks: {} });
    expect(r.status).toBe(409);
    expect(r.body.details.blocks.map((b: any) => b.code)).toContain('HOME_NOT_AUTHORISED');
    expect((await one(db(), `SELECT employee_id FROM shift WHERE id=$1`, [shiftId]))!.employee_id).toBeNull();
  });
  it('a Home Manager must give a reason to override, and the override is recorded', async () => {
    const m = mgrs[COURT];
    const r1 = await m.post(`/shifts/${shiftId}/assign`, { employeeId: manorOnly, acks: {} });
    expect(r1.status).toBe(409);
    expect(r1.body.details.missing.map((b: any) => b.code)).toContain('HOME_NOT_AUTHORISED');
    const r2 = await m.post(`/shifts/${shiftId}/assign`, { employeeId: manorOnly, acks: { HOME_NOT_AUTHORISED: 'Emergency: agreed with Sutton Manor manager' } });
    expect(r2.status).toBe(200);
    const ov = await q(db(), `SELECT * FROM shift_override WHERE shift_id=$1`, [shiftId]);
    expect(ov[0]).toMatchObject({ check_code: 'HOME_NOT_AUTHORISED', reason: 'Emergency: agreed with Sutton Manor manager' });
    expect((await auditFor('rota.override_home', shiftId)).length).toBe(1);
  });
  it('when the setting is "block", nobody can override', async () => {
    const hr = await login(app, acc.hr);
    expect((await hr.put('/settings/rota.cross_home_mode', { value: 'block', reason: 'Test strict mode' })).status).toBe(200);
    const s2 = await draft(COURT, addDays(week(), 2), 'E', 'CARE');
    const r = await mgrs[COURT].post(`/shifts/${s2}/assign`, { employeeId: manorOnly, acks: { HOME_NOT_AUTHORISED: 'Trying anyway' } });
    expect(r.status).toBe(409);
    expect(r.body.details.blocks.map((b: any) => b.code)).toContain('HOME_NOT_AUTHORISED');
    await hr.put('/settings/rota.cross_home_mode', { value: 'block_with_override', reason: 'Restore' });
  });
  it('once HR authorises them for the home, they can be placed with no override (Home Managers cannot authorise)', async () => {
    expect((await mgrs[COURT].post(`/employees/${manorOnly}/location-auth`, { locationId: COURT, reason: 'Trying' })).status).toBe(403);
    const hr = await login(app, acc.hr);
    const r = await hr.post(`/employees/${manorOnly}/location-auth`, { locationId: COURT, reason: 'Agreed by both Home Managers' });
    expect(r.status).toBe(200);
    const s3 = await draft(COURT, addDays(week(), 3), 'E', 'CARE');
    expect(await checkCodes(COURT, s3, manorOnly)).not.toContain('HOME_NOT_AUTHORISED');
    expect((await auditFor('crosshome.authorised', manorOnly)).length).toBe(1);
  });
  it('a withdrawn authorisation no longer counts', async () => {
    const w = await one(db(), `SELECT employee_id, location_id FROM employee_location_authorisation WHERE withdrawn_at IS NOT NULL LIMIT 1`);
    expect(w).toBeTruthy();
    const s4 = await draft(w!.location_id, addDays(week(), 4), w!.location_id === LODGE ? 'D' : 'E', 'CARE');
    expect(await checkCodes(w!.location_id, s4, w!.employee_id)).toContain('HOME_NOT_AUTHORISED');
  });
  it('a Court manager cannot touch the Sutton Manor rota at all', async () => {
    const s = await one(db(), `SELECT id FROM shift WHERE location_id=$1 AND deleted_at IS NULL AND start_at > now() LIMIT 1`, [MANOR]);
    expect((await mgrs[COURT].get(`/rota/week?location=${MANOR}&week=${monday()}`)).status).toBe(403);
    expect((await mgrs[COURT].del(`/shifts/${s!.id}`, { reason: 'x' })).status).toBe(403);
    expect((await mgrs[COURT].post('/rota/publish', { locationId: MANOR, sections: ['CARE'], from: monday(), to: addDays(monday(), 6) })).status).toBe(403);
  });
});

describe('Scenario 13: detect restrictions', () => {
  it('no nights', async () => {
    const r = await restricted('no_nights');
    const s = await draft(r.base_location_id, addDays(week(), 1), r.base_location_id === LODGE ? 'N' : 'N', 'CARE');
    const role = (await one(db(), `SELECT jr.role_group FROM employee e JOIN job_role jr ON jr.id=e.job_role_id WHERE e.id=$1`, [r.employee_id]))!.role_group;
    const s2 = role === 'CARE' ? s : await draft(r.base_location_id, addDays(week(), 1), 'N', role);
    expect(await checkCodes(r.base_location_id, s2, r.employee_id)).toContain('RESTRICTION_NIGHTS');
  });
  it('days of the week', async () => {
    const r = await restricted('no_days');
    let d = week();
    while (!r.params.days.includes(isoWeekday(d))) d = addDays(d, 1);
    const s = await draft(r.base_location_id, d, r.base_location_id === LODGE ? 'D' : 'E', 'CARE');
    expect(await checkCodes(r.base_location_id, s, r.employee_id)).toContain('RESTRICTION_DAYS');
  });
  it('maximum hours: warns once the week goes over', async () => {
    const r = await restricted('max_hours');
    const loc = r.base_location_id;
    const code = loc === LODGE ? 'D' : 'E';
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push(await draft(loc, addDays(week(), i), code, 'CARE'));
    // Two shifts are fine; adding a third goes over the limit
    for (const id of ids.slice(0, 2)) {
      const a = await mgrs[loc].post(`/shifts/${id}/assign`, { employeeId: r.employee_id, acks: {} });
      expect(a.status).toBe(200);
    }
    expect(await checkCodes(loc, ids[2], r.employee_id)).toContain('RESTRICTION_HOURS');
  });
  it('time window', async () => {
    const r = await restricted('time_window');
    const s = await draft(r.base_location_id, addDays(week(), 5), 'L', 'CARE');
    expect(await checkCodes(r.base_location_id, s, r.employee_id)).toContain('RESTRICTION_TIMES');
  });
  it('role (e.g. not to work as Chef)', async () => {
    const r = await restricted('no_role');
    // Temporary restriction: test a date inside its validity
    const s = await draft(r.base_location_id, addDays(today(), 3), 'CH', r.params.role_group);
    expect(await checkCodes(r.base_location_id, s, r.employee_id)).toContain('RESTRICTION_ROLE');
  });
  it('duty (e.g. no medication administration)', async () => {
    const r = await restricted('no_duty');
    const s = await draft(r.base_location_id, addDays(today(), 4), 'E', 'SENIOR');
    expect(await checkCodes(r.base_location_id, s, r.employee_id)).toContain('RESTRICTION_DUTY');
  });
  it('a restriction warning can be accepted only with a reason, and the reason is kept', async () => {
    const r = await restricted('no_nights');
    const loc = r.base_location_id;
    const role = (await one(db(), `SELECT jr.role_group FROM employee e JOIN job_role jr ON jr.id=e.job_role_id WHERE e.id=$1`, [r.employee_id]))!.role_group;
    const s = await draft(loc, addDays(week(), 6), 'N', role);
    const a = await mgrs[loc].post(`/shifts/${s}/assign`, { employeeId: r.employee_id, acks: {} });
    expect(a.status).toBe(409);
    const b = await mgrs[loc].post(`/shifts/${s}/assign`, { employeeId: r.employee_id, acks: { RESTRICTION_NIGHTS: 'Employee asked to do this one night' } });
    expect(b.status).toBe(200);
    expect((await auditFor('rota.warning_acknowledged', s))[0].reason).toBe('Employee asked to do this one night');
  });
  it('managers see the operational wording only; HR can see the confidential reason, and that viewing is audited', async () => {
    const r = await restricted('no_nights');
    const m = await mgrs[r.base_location_id].get(`/employees/${r.employee_id}`);
    expect(m.status).toBe(200);
    expect(m.body.restrictions[0].confidential_reason).toBeUndefined();
    const hr = await login(app, acc.hr);
    const h = await hr.get(`/employees/${r.employee_id}`);
    expect(h.body.can.reasons).toBe(true);
    expect('confidential_reason' in h.body.restrictions[0]).toBe(true);
    expect((await auditFor('restricted.viewed', r.employee_id)).length).toBe(1);
  });
  it('only HR can add or end restrictions', async () => {
    const r = await restricted('no_days');
    expect((await mgrs[r.base_location_id].post(`/employees/${r.employee_id}/restrictions`, { kind: 'no_nights', operationalText: 'No nights' })).status).toBe(403);
    const hr = await login(app, acc.hr);
    const add = await hr.post(`/employees/${r.employee_id}/restrictions`, { kind: 'no_nights', operationalText: 'No nights for now', confidentialReason: 'Fictional reason', validTo: addDays(monday(), 60) });
    expect(add.status).toBe(200);
    expect((await hr.post(`/restrictions/${add.body.id}/end`)).status).toBe(200);
  });
});
