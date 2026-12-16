import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { accounts, addDays, auditFor, COURT, emailOfEmployee, freshApp, LODGE, login, MANOR, monday, notificationsFor, one, q, today, type Client } from './helpers.ts';
import { getPool } from '../../server/src/db/pool.ts';

let app: FastifyInstance;
let acc: Awaited<ReturnType<typeof accounts>>;
const c: Record<string, Client> = {};
const db = () => getPool();
let staffEmail: string;

beforeAll(async () => {
  app = await freshApp();
  acc = await accounts();
  for (const [k, email] of Object.entries(acc)) c[k] = await login(app, email);
  const e = await one(db(), `SELECT e.id FROM employee e JOIN job_role jr ON jr.id=e.job_role_id WHERE e.base_location_id=$1 AND jr.code='CARE_ASSISTANT' LIMIT 1`, [COURT]);
  staffEmail = await emailOfEmployee(e!.id);
  c.staff = await login(app, staffEmail);
});
afterAll(async () => { await app.close(); });

const s = (r: { status: number }) => r.status;

describe('Scenario 20: permissions for every role', () => {
  it('Home Manager: own home only; no settings, accounts or HR-only actions', async () => {
    const m = c.managerCourt;
    expect(s(await m.get(`/rota/week?location=${COURT}&week=${monday()}`))).toBe(200);
    expect(s(await m.get(`/rota/week?location=${MANOR}&week=${monday()}`))).toBe(403);
    expect(s(await m.get(`/rota/week?location=${LODGE}&week=${monday()}`))).toBe(403);
    expect(s(await m.get(`/hours?location=${COURT}&from=${monday()}&to=${addDays(monday(), 6)}`))).toBe(200);
    expect(s(await m.get(`/hours?location=${MANOR}&from=${monday()}&to=${addDays(monday(), 6)}`))).toBe(403);
    expect(s(await m.put('/settings/example.min_rest_hours', { value: 10, reason: 'try it' }))).toBe(403);
    expect(s(await m.get('/users'))).toBe(403);
    const dash = await m.get('/dashboard');
    expect(dash.body.homes.map((h: any) => h.id)).toEqual([COURT]);
  });
  it('Home Manager: can open every employee in their list, including staff from other homes authorised to work there, and no one else', async () => {
    const m = c.managerCourt;
    const list = (await m.get(`/employees?location=${COURT}`)).body as { id: number; base_location_id: number }[];
    const visiting = list.filter((e) => e.base_location_id !== COURT);
    expect(visiting.length).toBeGreaterThan(0);
    for (const e of list) expect(s(await m.get(`/employees/${e.id}`))).toBe(200);
    const outsider = await one(db(), `SELECT e.id FROM employee e WHERE e.base_location_id=$1 AND NOT EXISTS (SELECT 1 FROM employee_location_authorisation a WHERE a.employee_id=e.id AND a.location_id=$2 AND a.withdrawn_at IS NULL) LIMIT 1`, [MANOR, COURT]);
    expect(s(await m.get(`/employees/${outsider!.id}`))).toBe(403);
  });
  it('Deputy Manager: own home only; cannot override home authorisation', async () => {
    const d = c.deputyCourt;
    expect(s(await d.get(`/rota/week?location=${COURT}&week=${monday()}`))).toBe(200);
    expect(s(await d.get(`/rota/week?location=${MANOR}&week=${monday()}`))).toBe(403);
    const me = await d.get('/auth/me');
    expect(me.body.permissions['rota.override_home']).toBeUndefined();
  });
  it('Finance: all homes, can edit and publish rotas and review payroll; no employee records, restrictions or sickness', async () => {
    const f = c.finance;
    for (const l of [LODGE, COURT, MANOR]) expect(s(await f.get(`/rota/week?location=${l}&week=${monday()}`))).toBe(200);
    expect(s(await f.get('/employees'))).toBe(403);
    const emp = await one(db(), `SELECT id FROM employee LIMIT 1`);
    expect(s(await f.post('/absences', { employeeId: emp!.id, startDate: today(), endDate: today() }))).toBe(403);
    expect(s(await f.post(`/employees/${emp!.id}/restrictions`, { kind: 'no_nights', operationalText: 'No nights' }))).toBe(403);
    expect(s(await f.get('/pay-periods'))).toBe(200);
    const pub = await f.post('/rota/publish', { locationId: LODGE, sections: ['CARE'], from: addDays(monday(), 35), to: addDays(monday(), 35) });
    expect(s(pub)).toBe(200);
  });
  it('HR: all homes, authorisations, restrictions and settings; not technical account administration', async () => {
    const h = c.hr;
    for (const l of [LODGE, COURT, MANOR]) expect(s(await h.get(`/rota/week?location=${l}&week=${monday()}`))).toBe(200);
    expect(s(await h.get('/employees'))).toBe(200);
    expect(s(await h.get('/users'))).toBe(403);
    expect(s(await h.put('/settings/example.min_rest_hours', { value: 11, reason: 'No change' }))).toBe(200);
  });
  it('Technical administrator: user accounts only; no rota and no confidential HR information', async () => {
    const a = c.admin;
    expect(s(await a.get('/users'))).toBe(200);
    expect(s(await a.get(`/rota/week?location=${COURT}&week=${monday()}`))).toBe(403);
    expect(s(await a.get('/employees'))).toBe(403);
    expect(s(await a.get('/audit'))).toBe(403);
    const emp = await one(db(), `SELECT employee_id FROM restriction LIMIT 1`);
    expect(s(await a.get(`/employees/${emp!.employee_id}`))).toBe(403);
  });
  it('Staff: Staff App only', async () => {
    const st = c.staff;
    expect(s(await st.get('/me/shifts'))).toBe(200);
    expect(s(await st.get('/dashboard'))).toBe(403);
    expect(s(await st.get(`/rota/week?location=${COURT}&week=${monday()}`))).toBe(403);
    expect(s(await st.get('/employees'))).toBe(403);
    expect(s(await st.get('/audit'))).toBe(403);
    const sh = await one(db(), `SELECT id FROM shift WHERE location_id=$1 AND start_at > now() LIMIT 1`, [COURT]);
    expect(s(await st.del(`/shifts/${sh!.id}`, { reason: 'x' }))).toBe(403);
  });
  it('managers without an employee link cannot use Staff App endpoints', async () => {
    expect(s(await c.finance.get('/me/shifts'))).toBe(403);
  });
  it('permissions are data: HR changes the matrix, it takes effect at once, and is audited', async () => {
    expect(s(await c.hr.put('/permissions-matrix', { role: 'FINANCE', permission: 'rota.publish', granted: false, reason: 'Owner review' }))).toBe(200);
    const f = await login(app, acc.finance);
    expect(s(await f.post('/rota/publish', { locationId: LODGE, sections: ['CARE'], from: addDays(monday(), 35), to: addDays(monday(), 35) }))).toBe(403);
    expect(s(await c.hr.put('/permissions-matrix', { role: 'FINANCE', permission: 'rota.publish', granted: true, reason: 'Restore' }))).toBe(200);
    expect((await auditFor('permissions.changed', 'FINANCE')).length).toBe(2);
  });
  it('safety rules on the matrix: HR keeps settings, admins never get confidential reasons', async () => {
    expect(s(await c.hr.put('/permissions-matrix', { role: 'HR', permission: 'settings.manage', granted: false, reason: 'Lock out' }))).toBe(409);
    expect(s(await c.hr.put('/permissions-matrix', { role: 'SYSTEM_ADMIN', permission: 'restriction.reasons', granted: true, reason: 'Should be refused' }))).toBe(409);
    expect(s(await c.managerCourt.put('/permissions-matrix', { role: 'HOME_MANAGER', permission: 'settings.manage', granted: true, reason: 'Self-promotion' }))).toBe(403);
  });
});

describe('Authentication and request safety', () => {
  it('rejects requests without a session', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/dashboard' });
    expect(r.statusCode).toBe(401);
  });
  it('rejects changes that do not carry the request header (cross-site request protection)', async () => {
    const login1 = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: acc.managerCourt, password: 'Fictional-Test-2026' } });
    expect(login1.statusCode).toBe(403);
  });
  it('locks an account after five failed sign-ins and records it', async () => {
    const email = staffEmail;
    for (let i = 0; i < 5; i++) {
      const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'wrong-password' }, headers: { 'x-aw-request': '1' } });
      expect(r.statusCode).toBe(401);
    }
    const locked = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'Fictional-Test-2026' }, headers: { 'x-aw-request': '1' } });
    expect(locked.statusCode).toBe(423);
    expect((await auditFor('auth.locked')).length).toBe(1);
    const u = await one(db(), `SELECT id FROM user_account WHERE email=$1`, [email]);
    expect(s(await c.admin.post(`/users/${u!.id}/unlock`))).toBe(200);
    await login(app, email);
  });
  it('a deactivated account loses its sessions immediately', async () => {
    const u = await one(db(), `SELECT ua.id, ua.email FROM user_account ua JOIN user_role ur ON ur.user_id=ua.id WHERE ur.role_code='STAFF' AND ua.is_active AND NOT ua.must_set_password AND ua.email <> $1 ORDER BY ua.id DESC LIMIT 1`, [staffEmail]);
    const victim = await login(app, u!.email);
    expect(s(await victim.get('/me/shifts'))).toBe(200);
    expect(s(await c.admin.post(`/users/${u!.id}/active`, { active: false, reason: 'Left the organisation (fictional)' }))).toBe(200);
    expect(s(await victim.get('/me/shifts'))).toBe(401);
  });
  it('signing out ends the session', async () => {
    const x = await login(app, acc.managerLodge);
    expect(s(await x.post('/auth/logout'))).toBe(200);
    expect(s(await x.get('/dashboard'))).toBe(401);
  });
  it('sends security headers', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/meta' });
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['content-security-policy']).toBeTruthy();
  });
});

describe('Scenario 21: audit history', () => {
  it('cannot be edited or deleted, even directly in the database', async () => {
    const a = await one(db(), `SELECT id FROM audit_event ORDER BY id LIMIT 1`);
    await expect(db().query(`UPDATE audit_event SET summary='changed' WHERE id=$1`, [a!.id])).rejects.toThrow();
    await expect(db().query(`DELETE FROM audit_event WHERE id=$1`, [a!.id])).rejects.toThrow();
    await expect(db().query(`TRUNCATE audit_event`)).rejects.toThrow();
  });
  it('records who, when, what and why', async () => {
    const r = await c.hr.get(`/audit?action=permissions.`);
    expect(r.status).toBe(200);
    const e = r.body[0];
    expect(e.actor_name).toBeTruthy();
    expect(e.occurred_at).toBeTruthy();
    expect(e.summary).toBeTruthy();
    expect(e.reason).toBeTruthy();
  });
  it('a Home Manager sees only their own home\'s audit entries', async () => {
    const e = await one(db(), `SELECT id FROM shift_type WHERE location_id=$1 AND code='E'`, [COURT]);
    const m = await one(db(), `SELECT id FROM shift_type WHERE location_id=$1 AND code='E'`, [MANOR]);
    expect(s(await c.managerCourt.post('/rota/variation', { locationId: COURT, date: addDays(today(), 2), shiftTypeId: e!.id, reason: 'Court event' }))).toBe(200);
    expect(s(await c.hr.post('/rota/variation', { locationId: MANOR, date: addDays(today(), 2), shiftTypeId: m!.id, reason: 'Manor event' }))).toBe(200);
    const r = await c.managerCourt.get('/audit?limit=500');
    expect(r.status).toBe(200);
    expect(r.body.length).toBeGreaterThan(0);
    expect(r.body.every((x: any) => x.location === 'Sutton Court')).toBe(true);
    expect(s(await c.managerCourt.get(`/audit?location=${MANOR}`))).toBe(403);
  });
});

describe('Scenario 22: notifications reach the correct users', () => {
  it('publishing notifies only the staff whose shifts were published', async () => {
    const wk = addDays(monday(), 28);
    const affected = await q(db(), `SELECT DISTINCT employee_id FROM shift WHERE location_id=$1 AND rota_section='KITCHEN' AND status='draft' AND employee_id IS NOT NULL AND shift_date BETWEEN $2 AND $3 AND deleted_at IS NULL`, [COURT, wk, addDays(wk, 6)]);
    expect(affected.length).toBeGreaterThan(0);
    const before = await one(db(), `SELECT max(id) AS m FROM notification`);
    const r = await c.managerCourt.post('/rota/publish', { locationId: COURT, sections: ['KITCHEN'], from: wk, to: addDays(wk, 6) });
    expect(r.body.notified).toBe(affected.length);
    const sent = await q(db(), `SELECT ua.employee_id FROM notification n JOIN user_account ua ON ua.id=n.user_id WHERE n.id > $1 AND n.kind='rota.published'`, [before!.m ?? 0]);
    expect(sent.map((x) => x.employee_id).sort()).toEqual(affected.map((x) => x.employee_id).sort());
  });
  it('each user only sees and can mark their own notifications', async () => {
    const theirs = (await notificationsFor(acc.managerCourt))[0];
    const mine = await c.staff.get('/notifications');
    expect(mine.body.every((n: any) => n.id !== theirs?.id)).toBe(true);
    if (theirs) {
      await c.staff.post(`/notifications/${theirs.id}/read`);
      expect((await one(db(), `SELECT read_at FROM notification WHERE id=$1`, [theirs.id]))!.read_at).toBeNull();
    }
    const unread = (await c.managerCourt.get('/auth/me')).body.unread;
    expect(s(await c.managerCourt.post('/notifications/read-all'))).toBe(200);
    expect((await c.managerCourt.get('/auth/me')).body.unread).toBe(0);
    expect(unread).toBeGreaterThanOrEqual(0);
  });
});

describe('Fictional data only', () => {
  it('every employee is marked fictional and every account uses the reserved example.test domain', async () => {
    expect((await one(db(), `SELECT count(*)::int AS n FROM employee WHERE NOT is_fictional`))!.n).toBe(0);
    expect((await one(db(), `SELECT count(*)::int AS n FROM user_account WHERE email NOT LIKE '%@example.test'`))!.n).toBe(0);
    await expect(db().query(`UPDATE employee SET is_fictional=false WHERE id=(SELECT min(id) FROM employee)`)).rejects.toThrow();
  });
  it('the app refuses to start in production mode', async () => {
    const r = await import('node:child_process').then((cp) => cp.spawnSync(process.execPath, ['--import', 'tsx', '-e', "await import('./server/src/config.ts')"], { env: { ...process.env, AW_ENV: 'production' }, encoding: 'utf8' }));
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/production use is not approved/);
  });
});
