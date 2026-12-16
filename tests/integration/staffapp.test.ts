/**
 * Staff App (stage 2): individual sign-in set-up, own rota, own profile, holiday, sickness reports and documents,
 * and attempts to reach another employee's information.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { accounts, addDays, COURT, freshApp, login, MANOR, notificationsFor, one, q, today, type Client } from './helpers.ts';
import { getPool } from '../../server/src/db/pool.ts';

let app: FastifyInstance;
let acc: Awaited<ReturnType<typeof accounts>>;
let hr: Client;
let mgr: Client;
let me: Client;
let other: Client;
let meId: number;
let otherId: number;
const db = () => getPool();
const s = (r: { status: number }) => r.status;
const raw = (url: string, payload: unknown) => app.inject({ method: 'POST', url: `/api${url}`, payload: payload as any, headers: { 'x-aw-request': '1' } });

beforeAll(async () => {
  app = await freshApp();
  acc = await accounts();
  hr = await login(app, acc.hr);
  mgr = await login(app, acc.managerCourt);
  const staff = await q(db(), `SELECT e.id, ua.email FROM employee e JOIN user_account ua ON ua.employee_id=e.id JOIN user_role ur ON ur.user_id=ua.id AND ur.role_code='STAFF'
      WHERE e.base_location_id=$1 AND ua.is_active AND NOT ua.must_set_password AND e.employment_status='active'
      AND NOT EXISTS (SELECT 1 FROM user_role r2 WHERE r2.user_id=ua.id AND r2.role_code<>'STAFF')
      AND EXISTS (SELECT 1 FROM shift s WHERE s.employee_id=e.id AND s.status='published' AND s.start_at > now()) ORDER BY e.id LIMIT 2`, [COURT]);
  meId = staff[0].id; otherId = staff[1].id;
  me = await login(app, staff[0].email);
  other = await login(app, staff[1].email);
});
afterAll(async () => { await app.close(); });

describe('Staff sign-in', () => {
  let email: string;
  let code: string;
  let empId: number;
  beforeAll(async () => {
    const role = (await one(db(), `SELECT id FROM job_role WHERE code='CARE_ASSISTANT'`))!.id;
    const r = await hr.post('/people', { firstName: 'Nova', lastName: 'Signup', email: 'nova.signup@example.test', baseLocationId: COURT, jobRoleId: role, contractType: 'bank', contractedMinutesWeek: 0, startDate: today() });
    empId = r.body.id;
    const sign = await hr.post(`/people/${empId}/sign-in`, {});
    expect(sign.status).toBe(200);
    email = sign.body.email; code = sign.body.setupCode;
    expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  });
  it('only HR can issue a sign-in; the code is stored hashed', async () => {
    expect(s(await mgr.post(`/people/${empId}/sign-in`, {}))).toBe(403);
    const row = (await one(db(), `SELECT setup_code_hash, must_set_password FROM user_account WHERE email=$1`, [email]))!;
    expect(row.must_set_password).toBe(true);
    expect(row.setup_code_hash).not.toContain(code);
  });
  it('a new account cannot sign in until the person sets their own password', async () => {
    const r = await raw('/auth/login', { email, password: 'anything-at-all' });
    expect(r.statusCode).toBe(401);
  });
  it('a weak password or wrong code is refused', async () => {
    expect((await raw('/auth/activate', { email, code, password: 'short' })).statusCode).toBe(400);
    expect((await raw('/auth/activate', { email, code, password: 'nova.signup-is-me' })).statusCode).toBe(400);
    expect((await raw('/auth/activate', { email, code: 'AAAA-AAAA', password: 'Correct-Horse-42' })).statusCode).toBe(400);
  });
  it('with the right code and a good password the person can sign in, and the code cannot be used again', async () => {
    expect((await raw('/auth/activate', { email, code, password: 'Correct-Horse-42' })).statusCode).toBe(200);
    const c = await login(app, email, 'Correct-Horse-42');
    const prof = await c.get('/me/profile');
    expect(prof.status).toBe(200);
    expect(prof.body.employee.firstName).toBe('Nova');
    expect((await raw('/auth/activate', { email, code, password: 'Another-Horse-43' })).statusCode).toBe(400);
  });
  it('five wrong codes cancel the set-up code', async () => {
    const r = await hr.post(`/people/${empId}/sign-in`, { reason: 'Reset (fictional)' });
    for (let i = 0; i < 5; i++) await raw('/auth/activate', { email, code: 'BBBB-BBBB', password: 'Correct-Horse-42' });
    expect((await raw('/auth/activate', { email, code: r.body.setupCode, password: 'Correct-Horse-44' })).statusCode).toBe(400);
  });
  it('changing your password signs you out elsewhere', async () => {
    const r = await hr.post(`/people/${empId}/sign-in`, { reason: 'Reset (fictional)' });
    expect((await raw('/auth/activate', { email, code: r.body.setupCode, password: 'Correct-Horse-45' })).statusCode).toBe(200);
    const a = await login(app, email, 'Correct-Horse-45');
    const b = await login(app, email, 'Correct-Horse-45');
    expect(s(await a.post('/auth/password', { current: 'Correct-Horse-45', next: 'Brand-New-Pass-46' }))).toBe(200);
    expect(s(await a.get('/me/profile'))).toBe(200);
    expect(s(await b.get('/me/profile'))).toBe(401);
  });
});

describe('Staff see their own information only', () => {
  it('My Rota shows only my published shifts', async () => {
    const r = await me.get('/me/shifts');
    expect(r.status).toBe(200);
    expect(r.body.length).toBeGreaterThan(0);
    const ids = r.body.map((x: any) => x.id);
    const rows = await q(db(), `SELECT employee_id, status FROM shift WHERE id = ANY($1)`, [ids]);
    for (const x of rows) expect(x).toMatchObject({ employee_id: meId, status: 'published' });
  });
  it('My Details shows my own record, with operational restriction wording only', async () => {
    const p = (await me.get('/me/profile')).body;
    const e = (await one(db(), `SELECT employee_no FROM employee WHERE id=$1`, [meId]))!;
    expect(p.employee.employeeNo).toBe(e.employee_no);
    for (const r of p.restrictions) expect(Object.keys(r)).toEqual(['operational_text', 'valid_to']);
  });
  it('staff can update their own contact details and emergency contacts', async () => {
    expect(s(await me.put('/me/contact', { town: 'Testville', postcode: 'ZZ99 1ZZ' }))).toBe(200);
    expect(s(await me.put('/me/emergency-contacts', { contacts: [{ name: 'Pat Example', relationship: 'Friend', phone: '07700900321' }] }))).toBe(200);
    expect(s(await me.put('/me/contact', { personalEmail: 'me@hotmail.co.uk' }))).toBe(400);
    const p = (await me.get('/me/profile')).body;
    expect(p.employee.town).toBe('Testville');
    expect(p.emergencyContacts[0].name).toBe('Pat Example');
  });
  it('staff cannot reach the management side or another employee\'s record', async () => {
    expect(s(await me.get(`/people/${otherId}`))).toBe(404);
    expect(s(await me.get(`/people/${meId}`))).toBe(404);
    expect(s(await me.get('/people'))).toBe(403);
    expect(s(await me.get(`/employees/${otherId}`))).toBe(403);
    expect(s(await me.put(`/people/${otherId}/contact`, { town: 'Hacked' }))).toBeGreaterThanOrEqual(403);
    expect(s(await me.post(`/people/${otherId}/leave`, { startDate: addDays(today(), 20), endDate: addDays(today(), 20), minutes: 60 }))).toBeGreaterThanOrEqual(403);
    expect(s(await me.get('/leave'))).toBe(403);
    expect(s(await me.get('/sickness-reports'))).toBe(403);
  });
  it('staff cannot open another person\'s documents, or their own manager-only or HR-only documents', async () => {
    const pdf = Buffer.from('%PDF-1.4\n% fictional\n').toString('base64');
    const theirs = (await hr.post(`/people/${otherId}/documents`, { category: 'CONTRACT', title: 'Their contract', fileName: 'c.pdf', contentBase64: pdf })).body.id;
    const mineHr = (await hr.post(`/people/${meId}/documents`, { category: 'IDENTITY', title: 'ID check', fileName: 'id.pdf', contentBase64: pdf })).body.id;
    const mineMgr = (await hr.post(`/people/${meId}/documents`, { category: 'OTHER', title: 'Manager note', fileName: 'n.pdf', contentBase64: pdf, access: 'managers' })).body.id;
    const mineOwn = (await hr.post(`/people/${meId}/documents`, { category: 'TRAINING', title: 'Certificate', fileName: 't.pdf', contentBase64: pdf })).body.id;
    expect(s(await me.get(`/me/documents/${theirs}/file`))).toBe(404);
    expect(s(await me.get(`/documents/${theirs}/file`))).toBe(404);
    expect(s(await me.get(`/me/documents/${mineHr}/file`))).toBe(404);
    expect(s(await me.get(`/me/documents/${mineMgr}/file`))).toBe(404);
    expect(s(await me.get(`/me/documents/${mineOwn}/file`))).toBe(200);
    const list = (await me.get('/me/documents')).body.map((d: any) => d.id);
    expect(list).toContain(mineOwn);
    expect(list).not.toContain(mineHr);
    expect(list).not.toContain(mineMgr);
  });
  it('staff cannot cancel another person\'s holiday request or withdraw their sickness report', async () => {
    const lr = await other.post('/me/leave', { startDate: addDays(today(), 30), endDate: addDays(today(), 30), minutes: 450 });
    expect(lr.status).toBe(200);
    expect(s(await me.post(`/me/leave/${lr.body.id}/cancel`, {}))).toBe(404);
    const sr = await other.post('/me/sickness', { firstDay: today() });
    expect(sr.status).toBe(200);
    expect(s(await me.post(`/me/sickness/${sr.body.id}/withdraw`, {}))).toBe(404);
    expect(s(await other.post(`/me/sickness/${sr.body.id}/withdraw`, {}))).toBe(200);
  });
});

describe('Staff holiday, availability and sickness', () => {
  it('a holiday request reaches the home\'s managers, not other homes', async () => {
    const r = await me.post('/me/leave', { startDate: addDays(today(), 40), endDate: addDays(today(), 41), minutes: 900, note: 'Family visit (fictional)' });
    expect(r.status).toBe(200);
    expect((await notificationsFor(acc.managerCourt)).some((n) => n.kind === 'leave.requested')).toBe(true);
    expect((await notificationsFor(acc.managerManor)).some((n) => n.kind === 'leave.requested')).toBe(false);
    const mine = (await me.get('/me/leave')).body;
    expect(mine.requests.some((x: any) => x.id === r.body.id && x.status === 'requested')).toBe(true);
    expect(mine.entitlementMinutes === null || typeof mine.entitlementMinutes === 'number').toBe(true);
    expect(s(await me.post(`/me/leave/${r.body.id}/cancel`, {}))).toBe(200);
  });
  it('holiday in the past or overlapping an existing request is refused', async () => {
    expect(s(await me.post('/me/leave', { startDate: addDays(today(), -3), endDate: addDays(today(), -3), minutes: 450 }))).toBe(400);
    await me.post('/me/leave', { startDate: addDays(today(), 50), endDate: addDays(today(), 52), minutes: 1350 });
    expect(s(await me.post('/me/leave', { startDate: addDays(today(), 51), endDate: addDays(today(), 51), minutes: 450 }))).toBe(409);
  });
  it('changing my availability tells my managers', async () => {
    const before = (await notificationsFor(acc.managerCourt)).length;
    expect(s(await me.put('/me/availability', { days: [{ weekday: 6, state: 'unavailable', note: 'Weekend course' }] }))).toBe(200);
    expect((await notificationsFor(acc.managerCourt)).length).toBeGreaterThan(before);
  });
  it('a sickness report goes to the home\'s managers without any health detail being required', async () => {
    const r = await me.post('/me/sickness', { firstDay: today() });
    expect(r.status).toBe(200);
    expect(((await mgr.get('/sickness-reports')).body as any[]).some((x) => x.id === r.body.id)).toBe(true);
    expect(s(await me.post('/me/sickness', { firstDay: today() }))).toBe(409);
    expect(s(await me.post('/me/sickness', { firstDay: addDays(today(), 30) }))).toBe(400);
  });
  it('people who have left cannot sign in, and their old sessions stop working', async () => {
    expect(s(await other.get('/me/profile'))).toBe(200);
    const otherEmail = other.email;
    expect(s(await hr.post(`/people/${otherId}/status`, { status: 'left', effectiveDate: addDays(today(), -1), reason: 'Left (fictional)' }))).toBe(200);
    expect(s(await other.get('/me/profile'))).toBe(401);
    const r = await raw('/auth/login', { email: otherEmail, password: 'whatever-password' });
    expect(r.statusCode).toBe(401);
  });
});

describe('Cross-home staff', () => {
  it('a person authorised at two homes sees shifts from both in one My Rota', async () => {
    const x = (await one(db(), `SELECT e.id, ua.email FROM employee e JOIN user_account ua ON ua.employee_id=e.id
        WHERE e.base_location_id=$1 AND ua.is_active AND NOT ua.must_set_password AND e.employment_status='active'
          AND EXISTS (SELECT 1 FROM employee_location_authorisation a WHERE a.employee_id=e.id AND a.location_id=$2 AND a.withdrawn_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM restriction r WHERE r.employee_id=e.id AND r.ended_at IS NULL) ORDER BY e.id LIMIT 1`, [MANOR, COURT]))!;
    const manorMgr = await login(app, acc.managerManor);
    const wk = addDays(today(), 70 - ((new Date(today() + 'T12:00:00Z').getUTCDay() + 6) % 7));
    const place = async (m: Client, loc: number, date: string) => {
      const st = await one(db(), `SELECT id FROM shift_type WHERE location_id=$1 AND code='E'`, [loc]);
      const r = await m.post('/shifts', { locationId: loc, date, shiftTypeId: st!.id, roleGroup: 'CARE', employeeId: x.id, acks: {} });
      expect(r.status).toBe(200);
      expect(s(await m.post('/rota/publish', { locationId: loc, sections: ['CARE'], from: date, to: date }))).toBe(200);
    };
    await place(manorMgr, MANOR, wk);
    await place(mgr, COURT, addDays(wk, 2));
    const c = await login(app, x.email);
    const mine = (await c.get(`/me/shifts?from=${wk}&to=${addDays(wk, 6)}`)).body as any[];
    expect(new Set(mine.map((s) => s.locationId))).toEqual(new Set([MANOR, COURT]));
    // Both homes' managers can open this one record
    expect(s(await mgr.get(`/people/${x.id}`))).toBe(200);
    expect(s(await manorMgr.get(`/people/${x.id}`))).toBe(200);
  });
});
