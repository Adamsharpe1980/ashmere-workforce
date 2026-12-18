/**
 * Empty start: the organisation is set up with no people, ready for Ashmere's own records once the production
 * steps are done. The fictional-data guard stays on in this build.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../server/src/app.ts';
import { getPool, one, q, tx } from '../../server/src/db/pool.ts';
import { resetSchema } from '../../server/src/db/migrate.ts';
import { emptyStart } from '../../server/src/seed/empty.ts';
import { CATALOGUE_COURSES } from '../../server/src/seed/training-catalogue.ts';
import { login, today } from './helpers.ts';

let app: FastifyInstance;
let setup: { email: string; setupCode: string };
const db = () => getPool();
const PW = 'Bluebell-Garden-77';
const count = async (t: string) => (await one(db(), `SELECT count(*)::int AS n FROM ${t}`))!.n as number;

beforeAll(async () => {
  await resetSchema(db());
  setup = await tx((c) => emptyStart(c, { email: 'First.Admin@example.test', name: 'First Administrator' }));
  app = await buildApp();
  await app.ready();
});
afterAll(async () => { await app.close(); });

describe('Empty start', () => {
  it('sets up the homes, settings, patterns, permissions and training catalogue', async () => {
    expect((await q(db(), `SELECT name FROM location ORDER BY sort_order`)).map((l) => l.name)).toEqual(['Sutton Lodge', 'Sutton Court', 'Sutton Manor', 'Head Office']);
    expect(await count('shift_type')).toBeGreaterThan(0);
    expect(await count('staffing_guide')).toBeGreaterThan(0);
    expect(await count('setting')).toBeGreaterThan(10);
    expect(await count('role_permission')).toBeGreaterThan(20);
    expect(await count('bank_holiday')).toBeGreaterThan(0);
    expect(await count('payroll_pay_category')).toBe(5);
    expect((await one(db(), `SELECT count(*)::int AS n FROM training_course WHERE active`))!.n).toBe(CATALOGUE_COURSES.length);
    // Example settings stay marked as examples
    expect((await one(db(), `SELECT is_example FROM setting WHERE key='example.min_rest_hours'`))!.is_example).toBe(true);
  });
  it('holds no people, shifts or records', async () => {
    for (const t of ['employee', 'shift', 'publication', 'absence', 'leave_request', 'attendance_record', 'call_out', 'training_record', 'policy', 'vacancy', 'candidate', 'notification', 'payroll_period']) {
      expect(await count(t), t).toBe(0);
    }
    expect(await count('user_account')).toBe(1);
  });
  it('creates one administrator whose password nobody knows until they set it with the one-time code', async () => {
    const u = (await one(db(), `SELECT * FROM user_account`))!;
    expect(u).toMatchObject({ email: 'first.admin@example.test', must_set_password: true, employee_id: null });
    expect(u.setup_code_hash).not.toContain(setup.setupCode.replace('-', ''));
    expect((await q(db(), `SELECT role_code FROM user_role WHERE user_id=$1 ORDER BY role_code`, [u.id])).map((r) => r.role_code)).toEqual(['HR', 'SYSTEM_ADMIN']);
    const before = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: setup.email, password: PW }, headers: { 'x-aw-request': '1' } });
    expect(before.statusCode).toBe(401);
    const wrong = await app.inject({ method: 'POST', url: '/api/auth/activate', payload: { email: setup.email, code: 'AAAA-BBBB', password: PW }, headers: { 'x-aw-request': '1' } });
    expect(wrong.statusCode).toBe(400);
    const ok = await app.inject({ method: 'POST', url: '/api/auth/activate', payload: { email: setup.email, code: setup.setupCode, password: PW }, headers: { 'x-aw-request': '1' } });
    expect(ok.statusCode).toBe(200);
    expect((await one(db(), `SELECT count(*)::int AS n FROM audit_event WHERE action IN ('setup.empty_start','auth.activated')`))!.n).toBe(2);
  });
  it('the administrator can add the first employee, still fictional only in this build', async () => {
    const admin = await login(app, setup.email, PW);
    const loc = (await one(db(), `SELECT id FROM location WHERE code='COURT'`))!.id;
    const jr = (await one(db(), `SELECT id FROM job_role WHERE code='CARE_ASSISTANT'`))!.id;
    const body = { firstName: 'Alex', lastName: 'Example', email: 'alex.example@example.test', phone: '07700 900123', baseLocationId: loc, jobRoleId: jr, contractType: 'contracted', contractedMinutesWeek: 2250, startDate: today() };
    const r = await admin.post('/people', body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const real = await admin.post('/people', { ...body, email: 'someone@gmail.com' });
    expect(real.status).toBe(400);
    expect((await admin.get('/payroll/periods')).status).toBe(200);
    expect((await admin.get('/rota?location=' + loc + '&week=' + today())).status).toBeLessThan(500);
  });
  it('refuses a real administrator email in the test build', async () => {
    await expect(tx((c) => emptyStart(c, { email: 'boss@ashmere.co.uk', name: 'X' }))).rejects.toThrow();
  });
});
