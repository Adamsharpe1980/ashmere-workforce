import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { accounts, addDays, auditFor, COURT, emailOfEmployee, freshApp, login, monday, notificationsFor, one, q, today, type Client } from './helpers.ts';
import { getPool } from '../../server/src/db/pool.ts';
import { now } from '../../server/src/lib/clock.ts';

let app: FastifyInstance;
let acc: Awaited<ReturnType<typeof accounts>>;
let mgr: Client, fin: Client;
const db = () => getPool();

beforeAll(async () => {
  app = await freshApp();
  acc = await accounts();
  mgr = await login(app, acc.managerCourt);
  fin = await login(app, acc.finance);
});
afterAll(async () => { await app.close(); });

describe('Scenario 15: maintenance call-outs', () => {
  let maint: { id: number };
  let calloutId: number;
  beforeAll(async () => { maint = (await one(db(), `SELECT e.id FROM employee e JOIN job_role jr ON jr.id=e.job_role_id WHERE jr.code='MAINTENANCE' ORDER BY e.id LIMIT 1`))!; });

  it('maintenance staff have fixed patterns rather than rota shifts', async () => {
    const r = await mgr.get('/maintenance');
    expect(r.status).toBe(200);
    expect(r.body.staff.length).toBe(4);
    expect(r.body.staff.every((s: any) => s.pattern.length > 0)).toBe(true);
    expect((await one(db(), `SELECT count(*)::int AS n FROM shift WHERE employee_id=$1`, [maint.id]))!.n).toBe(0);
  });
  it('records an overnight call-out with who authorised it, and sends it for payroll review', async () => {
    const date = addDays(today(), -2);
    const r = await mgr.post('/callouts', { employeeId: maint.id, locationId: COURT, date, start: '23:00', end: '01:30', reason: 'Boiler failure, no heating', authorisedByName: 'Fictional On-call Manager' });
    expect(r.status).toBe(200);
    expect(r.body.durationMinutes).toBe(150);
    calloutId = r.body.id;
    const row = await one(db(), `SELECT * FROM call_out WHERE id=$1`, [calloutId]);
    expect(row).toMatchObject({ payroll_status: 'awaiting_review', authorised_by_name: 'Fictional On-call Manager' });
    expect((await auditFor('callout.recorded', calloutId)).length).toBe(1);
    expect((await notificationsFor(await emailOfEmployee(maint.id))).some((n) => n.kind === 'callout.recorded')).toBe(true);
  });
  it('flags a call-out that overlaps normal hours', async () => {
    const pat = await one(db(), `SELECT weekday, start_time FROM fixed_working_pattern WHERE employee_id=$1 ORDER BY weekday LIMIT 1`, [maint.id]);
    let d = addDays(today(), -14);
    while (new Date(d + 'T12:00:00Z').getUTCDay() !== pat!.weekday % 7) d = addDays(d, 1);
    const r = await mgr.post('/callouts', { employeeId: maint.id, locationId: COURT, date: d, start: pat!.start_time, end: '23:00', reason: 'Overlap test', authorisedByName: 'Test' });
    expect(r.body.overlapsNormalHours).toBe(true);
  });
  it('requires a reason and an authoriser, and only maintenance staff', async () => {
    expect((await mgr.post('/callouts', { employeeId: maint.id, locationId: COURT, date: today(), start: '20:00', end: '21:00', reason: '', authorisedByName: 'x' })).status).toBe(400);
    const ca = await one(db(), `SELECT e.id FROM employee e JOIN job_role jr ON jr.id=e.job_role_id WHERE jr.code='CARE_ASSISTANT' LIMIT 1`);
    expect((await mgr.post('/callouts', { employeeId: ca!.id, locationId: COURT, date: today(), start: '20:00', end: '21:00', reason: 'x y z', authorisedByName: 'x y' })).status).toBe(400);
  });
  it('a Home Manager cannot mark payroll review; Finance can', async () => {
    expect((await mgr.post(`/callouts/${calloutId}/review`, { status: 'reviewed' })).status).toBe(403);
    const r = await fin.post(`/callouts/${calloutId}/review`, { status: 'reviewed', note: 'Checked against invoice' });
    expect(r.status).toBe(200);
    expect((await one(db(), `SELECT payroll_status FROM call_out WHERE id=$1`, [calloutId]))!.payroll_status).toBe('reviewed');
  });
  it('call-out hours appear in the hours summary', async () => {
    const r = await fin.get(`/hours?location=${COURT}&from=${addDays(today(), -7)}&to=${today()}`);
    const row = r.body.rows.find((x: any) => x.id === maint.id);
    expect(row.callouts).toBeGreaterThanOrEqual(150);
  });
});

describe('Scenario 16: planned versus actual hours', () => {
  let shiftId: number;
  it('a matching actual needs no approval', async () => {
    const s = await one(db(), `SELECT id, start_time, end_time, unpaid_break_minutes FROM shift WHERE location_id=$1 AND employee_id IS NOT NULL AND deleted_at IS NULL AND end_at < $2
        AND NOT EXISTS (SELECT 1 FROM actual_time a WHERE a.shift_id=shift.id) AND start_time='07:00' ORDER BY start_at DESC LIMIT 1`, [COURT, now()]);
    const r = await mgr.post(`/shifts/${s!.id}/actual`, { start: s!.start_time, end: s!.end_time, unpaidBreakMinutes: s!.unpaid_break_minutes });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'matches', differenceMinutes: 0 });
  });
  it('a different actual is flagged for approval and never changes the rota', async () => {
    const s = await one(db(), `SELECT id, start_time, end_time, unpaid_break_minutes, employee_id FROM shift WHERE location_id=$1 AND employee_id IS NOT NULL AND deleted_at IS NULL AND end_at < $2
        AND NOT EXISTS (SELECT 1 FROM actual_time a WHERE a.shift_id=shift.id) AND start_time='14:30' ORDER BY start_at DESC LIMIT 1`, [COURT, now()]);
    shiftId = s!.id;
    const r = await mgr.post(`/shifts/${shiftId}/actual`, { start: '14:30', end: '22:45', unpaidBreakMinutes: 30 });
    expect(r.body).toMatchObject({ status: 'awaiting_approval', differenceMinutes: 45, plannedPaid: 420, actualPaid: 465 });
    const after = await one(db(), `SELECT end_time FROM shift WHERE id=$1`, [shiftId]);
    expect(after!.end_time).toBe('22:00');
    const pva = await fin.get(`/hours?location=${COURT}&from=${addDays(today(), -14)}&to=${today()}`);
    const row = pva.body.plannedVsActual.find((x: any) => x.shift_id === shiftId);
    expect(row.actual_paid - row.planned_paid).toBe(45);
  });
  it('actual times cannot be entered for a shift that has not started', async () => {
    const s = await one(db(), `SELECT id FROM shift WHERE location_id=$1 AND employee_id IS NOT NULL AND start_at > $2 LIMIT 1`, [COURT, now()]);
    expect((await mgr.post(`/shifts/${s!.id}/actual`, { start: '07:00', end: '14:30', unpaidBreakMinutes: 30 })).status).toBe(409);
  });
  it('a Home Manager cannot approve the difference; Finance must, with a note', async () => {
    expect((await mgr.post(`/shifts/${shiftId}/actual/decide`, { decision: 'approved', note: 'ok' })).status).toBe(403);
    expect((await fin.post(`/shifts/${shiftId}/actual/decide`, { decision: 'approved', note: '' })).status).toBe(400);
    expect((await fin.post(`/shifts/${shiftId}/actual/decide`, { decision: 'approved', note: 'Stayed for a late admission' })).status).toBe(200);
    expect((await auditFor('actual.approved', shiftId))[0].reason).toBe('Stayed for a late admission');
  });
});

describe('Scenario 19: payroll cut-off calculation', () => {
  it('shows pay periods with cut-off on the 19th and the pay date five working days later', async () => {
    const r = await fin.get('/pay-periods');
    expect(r.status).toBe(200);
    for (const p of r.body.periods) {
      expect(p.cutOff.slice(8)).toBe('19');
      expect(p.payDate > p.cutOff).toBe(true);
      const wd = new Date(p.payDate + 'T12:00:00Z').getUTCDay();
      expect(wd >= 1 && wd <= 5).toBe(true);
    }
    const dec = await fin.get('/pay-periods?date=2026-12-10');
    expect(dec.body.current).toMatchObject({ start: '2026-11-20', cutOff: '2026-12-19', payDate: '2026-12-29' });
  });
  it('a changed cut-off setting is used straight away and is audited', async () => {
    const hr = await login(app, acc.hr);
    expect((await hr.put('/settings/payroll.cut_off_day', { value: 20, reason: 'Test configurable cut-off' })).status).toBe(200);
    const r = await fin.get('/pay-periods?date=2026-12-10');
    expect(r.body.current.cutOff).toBe('2026-12-20');
    await hr.put('/settings/payroll.cut_off_day', { value: 19, reason: 'Restore' });
    expect((await auditFor('settings.changed', 'payroll.cut_off_day')).length).toBe(2);
  });
  it('contracted, scheduled, paid, overtime and cross-home hours are reported separately for the period', async () => {
    const r = await fin.get(`/hours?location=${COURT}&from=${monday()}&to=${addDays(monday(), 6)}`);
    expect(r.status).toBe(200);
    const row = r.body.rows.find((x: any) => x.shifts > 0 && x.contract_type === 'contracted');
    expect(row).toHaveProperty('contracted');
    expect(row.paid).toBe(row.scheduled - row.unpaid_breaks);
    expect(row).toHaveProperty('overContract');
    expect(row).toHaveProperty('other_home_paid');
  });
});
