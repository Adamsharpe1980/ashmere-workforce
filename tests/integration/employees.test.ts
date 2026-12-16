/**
 * Employee Records (stage 2): creating and editing records, status changes, roles, home authorisations,
 * restricted information, management permissions, cross-home records and the rota checks that use the record.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { accounts, addDays, auditFor, COURT, freshApp, LODGE, login, MANOR, monday, notificationsFor, one, q, today, type Client } from './helpers.ts';
import { getPool } from '../../server/src/db/pool.ts';
import { ensureReference } from '../../server/src/seed/ensure-reference.ts';
import { dispatchPending } from '../../server/src/notify/channels.ts';
import { notifyUser } from '../../server/src/lib/notify.ts';
import { isoWeekday } from '../../server/src/lib/time.ts';

let app: FastifyInstance;
let acc: Awaited<ReturnType<typeof accounts>>;
const c: Record<string, Client> = {};
const db = () => getPool();
const s = (r: { status: number }) => r.status;
// An empty week beyond the seeded rota
const week = () => addDays(monday(), 42);
let careRole: number;

beforeAll(async () => {
  app = await freshApp();
  acc = await accounts();
  for (const [k, email] of Object.entries(acc)) c[k] = await login(app, email);
  careRole = (await one(db(), `SELECT id FROM job_role WHERE code='CARE_ASSISTANT'`))!.id;
});
afterAll(async () => { await app.close(); });

let seq = 0;
async function newStarter(by: Client = c.hr, extra: Record<string, unknown> = {}) {
  seq++;
  const r = await by.post('/people', { firstName: 'Testa', lastName: `Person${seq}`, email: `testa.person${seq}@example.test`, phone: `07700900${String(800 + seq).padStart(3, '0')}`,
    baseLocationId: COURT, jobRoleId: careRole, contractType: 'contracted', contractedMinutesWeek: 30 * 60, startDate: today(), ...extra });
  return r;
}
/** Record the staff checks the job role needs, as HR would before a first shift (stage 4 compliance check on the rota). */
async function withChecks(id: number) {
  for (const typeCode of ['DBS', 'RTW']) expect(s(await c.hr.post('/compliance/records', { employeeId: id, typeCode, checkedOn: today(), outcome: 'satisfactory' }))).toBe(200);
  return id;
}
async function draft(by: Client, date: string, loc = COURT, code = 'E', roleGroup = 'CARE') {
  const st = await one(db(), `SELECT id FROM shift_type WHERE location_id=$1 AND code=$2`, [loc, code]);
  const r = await by.post('/shifts', { locationId: loc, date, shiftTypeId: st!.id, roleGroup });
  expect(r.status).toBe(200);
  return r.body.shifts[0].id as number;
}
const codes = async (by: Client, shiftId: number, employeeId: number) => ((await by.post(`/shifts/${shiftId}/check`, { employeeId })).body.checks as any[]).map((x) => x.code as string);

describe('Employee creation and editing', () => {
  it('HR creates an employee with a number, a base home authorisation, a history line and an audit entry', async () => {
    const r = await newStarter();
    expect(r.status).toBe(200);
    expect(r.body.employeeNo).toMatch(/^AW-\d{4}$/);
    const p = (await c.hr.get(`/people/${r.body.id}`)).body;
    expect(p.employee.baseHome).toBe('Sutton Court');
    expect(p.employee.status).toBe('active');
    expect(p.homes.filter((h: any) => !h.withdrawn_at).map((h: any) => h.location_id)).toEqual([COURT]);
    expect(p.employmentHistory.map((h: any) => h.change_type)).toContain('started');
    expect((await auditFor('employee.created', r.body.id)).length).toBe(1);
  });
  it('refuses real-looking contact details in the test environment', async () => {
    expect(s(await newStarter(c.hr, { email: 'someone@gmail.com' }))).toBe(400);
    expect(s(await newStarter(c.hr, { phone: '07911123456' }))).toBe(400);
    const id = (await newStarter()).body.id;
    expect(s(await c.hr.put(`/people/${id}/contact`, { postcode: 'NG1 1AA' }))).toBe(400);
    expect(s(await c.hr.put(`/people/${id}/contact`, { postcode: 'ZZ99 3AB', town: 'Testville' }))).toBe(200);
  });
  it('Home Managers and Deputies cannot create employees; only HR (employee.manage) can', async () => {
    expect(s(await newStarter(c.managerCourt))).toBe(403);
    expect(s(await newStarter(c.deputyCourt))).toBe(403);
    expect(s(await newStarter(c.finance))).toBe(403);
  });
  it('HR changes job, hours and contract; each change is in the employment history with the reason', async () => {
    const id = (await newStarter()).body.id;
    const senior = (await one(db(), `SELECT id FROM job_role WHERE code <> 'CARE_ASSISTANT' AND id IN (SELECT id FROM job_role) ORDER BY sort_order LIMIT 1`))!.id;
    const r = await c.hr.put(`/people/${id}/employment`, { jobRoleId: senior, contractedMinutesWeek: 36 * 60, effectiveDate: today(), reason: 'Promotion (fictional)' });
    expect(r.status).toBe(200);
    expect(r.body.changed.length).toBeGreaterThanOrEqual(2);
    const p = (await c.hr.get(`/people/${id}`)).body;
    expect(p.employee.contractedMinutesWeek).toBe(36 * 60);
    expect(p.employmentHistory.some((h: any) => h.reason === 'Promotion (fictional)')).toBe(true);
  });
  it('Home Manager can edit contact details at their own home, but not at another home', async () => {
    const id = (await newStarter()).body.id;
    expect(s(await c.managerCourt.put(`/people/${id}/contact`, { town: 'Testville' }))).toBe(200);
    expect(s(await c.managerManor.put(`/people/${id}/contact`, { town: 'Testville' }))).toBe(404);
  });
  it('change history records which fields changed but not the personal values', async () => {
    const id = (await newStarter()).body.id;
    await c.hr.put(`/people/${id}/contact`, { addressLine1: '1 Fictional Road' });
    const rows = await q(db(), `SELECT summary, before, after FROM audit_event WHERE entity_type='employee' AND entity_id=$1`, [String(id)]);
    expect(JSON.stringify(rows)).not.toContain('Fictional Road');
  });
  it('working pattern and availability are saved and shown on the profile', async () => {
    const id = (await newStarter()).body.id;
    expect(s(await c.hr.put(`/people/${id}/working-pattern`, { days: [{ weekday: 1, start: '08:00', end: '16:00', unpaidBreakMinutes: 30 }], reason: 'Agreed pattern (fictional)' }))).toBe(200);
    expect(s(await c.managerCourt.put(`/people/${id}/availability`, { days: [{ weekday: 3, state: 'unavailable', note: 'College' }] }))).toBe(200);
    const p = (await c.hr.get(`/people/${id}`)).body;
    expect(p.pattern).toHaveLength(1);
    expect(p.availability[0]).toMatchObject({ weekday: 3, state: 'unavailable' });
  });
});

describe('Employee status changes', () => {
  it('a past leaving date: status left, shifts after it vacated, sign-in closed, LEFT blocks new shifts', async () => {
    const emp = (await one(db(), `SELECT e.id, e.start_date FROM employee e JOIN user_account ua ON ua.employee_id=e.id WHERE e.base_location_id=$1 AND e.employment_status='active' AND ua.is_active AND NOT ua.must_set_password
        AND EXISTS (SELECT 1 FROM shift s WHERE s.employee_id=e.id AND s.start_at > now() AND s.deleted_at IS NULL) ORDER BY e.id DESC LIMIT 1`, [COURT]))!;
    const r = await c.hr.post(`/people/${emp.id}/status`, { status: 'left', effectiveDate: addDays(today(), -1), reason: 'Resigned (fictional)' });
    expect(r.status).toBe(200);
    expect(r.body.vacated).toBeGreaterThan(0);
    const e = (await one(db(), `SELECT employment_status, is_active FROM employee WHERE id=$1`, [emp.id]))!;
    expect(e).toMatchObject({ employment_status: 'left', is_active: false });
    expect((await one(db(), `SELECT count(*)::int n FROM shift WHERE employee_id=$1 AND start_at > now() AND deleted_at IS NULL`, [emp.id]))!.n).toBe(0);
    expect((await one(db(), `SELECT is_active FROM user_account WHERE employee_id=$1`, [emp.id]))!.is_active).toBe(false);
    const sh = await draft(c.managerCourt, addDays(week(), 1));
    expect(await codes(c.managerCourt, sh, emp.id)).toContain('LEFT');
    // Not in the current directory, but in the "left" list
    expect(((await c.hr.get('/people')).body as any[]).some((x) => x.id === emp.id)).toBe(false);
    expect(((await c.hr.get('/people?status=left')).body as any[]).some((x) => x.id === emp.id)).toBe(true);
  });
  it('a future leaving date keeps the person active until then; shifts after it are vacated', async () => {
    const id = await withChecks((await newStarter()).body.id);
    const mid = await draft(c.managerCourt, addDays(week(), 2));
    const late = await draft(c.managerCourt, addDays(week(), 4));
    for (const sh of [mid, late]) expect(s(await c.managerCourt.post(`/shifts/${sh}/assign`, { employeeId: id, acks: {} }))).toBe(200);
    await c.hr.post(`/people/${id}/status`, { status: 'left', effectiveDate: addDays(week(), 2), reason: 'Moving away (fictional)' });
    const rows = await q(db(), `SELECT id, employee_id FROM shift WHERE id = ANY($1) ORDER BY id`, [[mid, late]]);
    expect(rows.map((x) => x.employee_id)).toEqual([id, null]);
    expect((await one(db(), `SELECT employment_status FROM employee WHERE id=$1`, [id]))!.employment_status).toBe('active');
  });
  it('temporarily not working blocks allocation; returning to active lifts the block', async () => {
    const id = (await newStarter()).body.id;
    const sh = await draft(c.managerCourt, addDays(week(), 3));
    await c.hr.post(`/people/${id}/status`, { status: 'not_working', effectiveDate: today(), reason: 'Career break (fictional)' });
    expect(await codes(c.managerCourt, sh, id)).toContain('NOT_WORKING');
    expect(s(await c.managerCourt.post(`/shifts/${sh}/assign`, { employeeId: id, acks: {} }))).toBe(409);
    await c.hr.post(`/people/${id}/status`, { status: 'active', effectiveDate: today(), reason: 'Back (fictional)' });
    expect(await codes(c.managerCourt, sh, id)).not.toContain('NOT_WORKING');
  });
  it('a shift before the start date is blocked (NOT_STARTED)', async () => {
    const id = (await newStarter(c.hr, { startDate: addDays(week(), 5) })).body.id;
    const sh = await draft(c.managerCourt, addDays(week(), 1));
    expect(await codes(c.managerCourt, sh, id)).toContain('NOT_STARTED');
  });
  it('Home Managers cannot change employment status', async () => {
    const id = (await newStarter()).body.id;
    expect(s(await c.managerCourt.post(`/people/${id}/status`, { status: 'not_working', effectiveDate: today(), reason: 'test it' }))).toBe(403);
  });
});

describe('Role assignments and permissions', () => {
  it('HR gives and removes an extra role; it is audited', async () => {
    const id = (await newStarter()).body.id;
    const sign = await c.hr.post(`/people/${id}/sign-in`, {});
    const userId = sign.body.userId;
    const r = await c.hr.post(`/users/${userId}/roles`, { role: 'DEPUTY_MANAGER', locationId: COURT, reason: 'Acting deputy (fictional)' });
    expect(r.status).toBe(200);
    expect((await one(db(), `SELECT count(*)::int n FROM user_role WHERE user_id=$1 AND role_code='DEPUTY_MANAGER'`, [userId]))!.n).toBe(1);
    expect(s(await c.hr.post(`/user-roles/${r.body.id}/remove`, { reason: 'Acting period over' }))).toBe(200);
    expect((await one(db(), `SELECT count(*)::int n FROM user_role WHERE user_id=$1 AND role_code='DEPUTY_MANAGER'`, [userId]))!.n).toBe(0);
  });
  it('nobody can give the System Administrator role or change their own roles; managers cannot give roles', async () => {
    const id = (await newStarter()).body.id;
    const userId = (await c.hr.post(`/people/${id}/sign-in`, {})).body.userId;
    expect(s(await c.hr.post(`/users/${userId}/roles`, { role: 'SYSTEM_ADMIN', locationId: null, reason: 'try it' }))).toBeGreaterThanOrEqual(400);
    const hrId = (await one(db(), `SELECT id FROM user_account WHERE email=$1`, [acc.hr]))!.id;
    expect(s(await c.hr.post(`/users/${hrId}/roles`, { role: 'FINANCE', locationId: null, reason: 'try it' }))).toBe(409);
    expect(s(await c.managerCourt.post(`/users/${userId}/roles`, { role: 'DEPUTY_MANAGER', locationId: COURT, reason: 'try it' }))).toBe(403);
  });
  it('authorised extra roles (e.g. senior cover) are given by HR, not by Home Managers', async () => {
    const id = (await newStarter()).body.id;
    const g = (await one(db(), `SELECT code FROM role_group WHERE code <> 'CARE' ORDER BY code LIMIT 1`))!.code;
    expect(s(await c.managerCourt.post(`/people/${id}/authorised-roles`, { roleGroup: g, label: 'Cover', reason: 'try it' }))).toBe(403);
    expect(s(await c.hr.post(`/people/${id}/authorised-roles`, { roleGroup: g, label: 'Cover', reason: 'Trained (fictional)' }))).toBe(200);
  });
});

describe('Home authorisations and cross-home records', () => {
  it('one record per person: an employee authorised at a second home appears in both homes\' lists with the same id', async () => {
    const id = (await newStarter()).body.id;
    expect(s(await c.hr.post(`/employees/${id}/location-auth`, { locationId: MANOR, reason: 'Cross-home cover (fictional)' }))).toBe(200);
    const court = (await c.hr.get(`/people?location=${COURT}`)).body as any[];
    const manor = (await c.hr.get(`/people?location=${MANOR}`)).body as any[];
    expect(court.filter((x) => x.id === id)).toHaveLength(1);
    expect(manor.filter((x) => x.id === id)).toHaveLength(1);
    expect((await one(db(), `SELECT count(*)::int n FROM employee WHERE email=$1`, [`testa.person${seq}@example.test`]))!.n).toBe(1);
    // Manor's manager can now see the record but cannot edit it (base home is Court)
    const p = await c.managerManor.get(`/people/${id}`);
    expect(p.status).toBe(200);
    expect(p.body.can.edit).toBe(false);
    expect(s(await c.managerManor.put(`/people/${id}/contact`, { town: 'Testville' }))).toBe(403);
    // Lodge's manager cannot see the record at all
    expect(s(await c.managerLodge.get(`/people/${id}`))).toBe(404);
  });
  it('withdrawing the authorisation removes the record from the other home\'s list and blocks new shifts there', async () => {
    const id = (await newStarter()).body.id;
    const a = await c.hr.post(`/employees/${id}/location-auth`, { locationId: MANOR, reason: 'Cross-home cover (fictional)' });
    expect(s(await c.hr.post(`/location-auth/${a.body.id}/withdraw`, { reason: 'No longer needed' }))).toBe(200);
    expect(((await c.managerManor.get(`/people?location=${MANOR}`)).body as any[]).some((x) => x.id === id)).toBe(false);
    const sh = await draft(c.managerManor, addDays(week(), 2), MANOR);
    expect(await codes(c.managerManor, sh, id)).toContain('HOME_NOT_AUTHORISED');
  });
});

describe('Restricted information', () => {
  let id: number;
  beforeAll(async () => {
    id = (await one(db(), `SELECT e.id FROM employee e WHERE e.base_location_id=$1 AND EXISTS (SELECT 1 FROM employee_document d WHERE d.employee_id=e.id AND d.access='hr') LIMIT 1`, [COURT]))!.id;
  });
  it('Finance cannot open employee records', async () => {
    expect(s(await c.finance.get('/people'))).toBe(403);
    expect(s(await c.finance.get(`/people/${id}`))).toBe(404);
  });
  it('Deputy sees the record and contact details (for emergencies), but not documents or sign-in details', async () => {
    const p = (await c.deputyCourt.get(`/people/${id}`)).body;
    expect(p.employee.name).toBeTruthy();
    expect(p.personal).not.toBeNull();
    expect(p.documents).toBeNull();
    expect(p.account).toBeNull();
  });
  it('Home Manager sees personal details and employee/manager documents, but not HR-only documents', async () => {
    const p = (await c.managerCourt.get(`/people/${id}`)).body;
    expect(p.personal).not.toBeNull();
    expect(p.documents.every((d: any) => d.access !== 'hr')).toBe(true);
    const hrDoc = (await one(db(), `SELECT id FROM employee_document WHERE employee_id=$1 AND access='hr' LIMIT 1`, [id]))!.id;
    expect(s(await c.managerCourt.get(`/documents/${hrDoc}/file`))).toBe(404);
    const hrOpen = await c.hr.get(`/documents/${hrDoc}/file`);
    expect(hrOpen.status).toBe(200);
    expect((await auditFor('document.opened', id)).length).toBeGreaterThan(0);
  });
  it('HR uploads a document; non-PDF/image content is refused; a removed document cannot be opened', async () => {
    const pdf = Buffer.from('%PDF-1.4\n% fictional\n').toString('base64');
    expect(s(await c.hr.post(`/people/${id}/documents`, { category: 'OTHER', title: 'Bad', fileName: 'x.exe', contentBase64: Buffer.from('MZ....').toString('base64') }))).toBe(415);
    expect(s(await c.managerCourt.post(`/people/${id}/documents`, { category: 'OTHER', title: 'Note', fileName: 'n.pdf', contentBase64: pdf }))).toBe(403);
    const up = await c.hr.post(`/people/${id}/documents`, { category: 'TRAINING', title: 'Fictional certificate', fileName: 'cert.pdf', contentBase64: pdf });
    expect(up.status).toBe(200);
    expect(s(await c.hr.post(`/documents/${up.body.id}/remove`, { reason: 'Uploaded in error' }))).toBe(200);
    expect(s(await c.hr.get(`/documents/${up.body.id}/file`))).toBe(404);
  });
  it('confidential sickness detail and restriction reasons stay with HR', async () => {
    const deputy = (await c.deputyCourt.get(`/people/${id}`)).body;
    expect(deputy.can.reasons).toBe(false);
    for (const r of deputy.restrictions) expect(r.confidential_reason).toBeUndefined();
  });
});

describe('Holiday and sickness reports, linked to the rota', () => {
  it('approving holiday vacates shifts in those dates and ON_LEAVE blocks new ones; declining needs a note', async () => {
    const id = await withChecks((await newStarter()).body.id);
    const d = addDays(week(), 1);
    const sh = await draft(c.managerCourt, d);
    expect(s(await c.managerCourt.post(`/shifts/${sh}/assign`, { employeeId: id, acks: {} }))).toBe(200);
    const lr = await c.managerCourt.post(`/people/${id}/leave`, { startDate: d, endDate: d, minutes: 450 });
    expect(lr.status).toBe(200);
    expect(s(await c.managerManor.post(`/leave/${lr.body.id}/decide`, { approve: true }))).toBe(404);
    const dec = await c.managerCourt.post(`/leave/${lr.body.id}/decide`, { approve: true });
    expect(dec.status).toBe(200);
    expect((await one(db(), `SELECT employee_id FROM shift WHERE id=$1`, [sh]))!.employee_id).toBeNull();
    expect(await codes(c.managerCourt, sh, id)).toContain('ON_LEAVE');
    const lr2 = await c.managerCourt.post(`/people/${id}/leave`, { startDate: addDays(d, 3), endDate: addDays(d, 3), minutes: 450 });
    expect(s(await c.managerCourt.post(`/leave/${lr2.body.id}/decide`, { approve: false }))).toBe(400);
    expect(s(await c.managerCourt.post(`/leave/${lr2.body.id}/decide`, { approve: false, note: 'Short-staffed that day' }))).toBe(200);
  });
  it('entitlements are not assumed: none is set until HR enters one', async () => {
    const id = (await newStarter()).body.id;
    const p = (await c.hr.get(`/people/${id}`)).body;
    expect(p.leave.entitlementMinutes).toBeNull();
    expect(p.leave.remainingMinutes).toBeNull();
    expect(s(await c.managerCourt.put(`/people/${id}/entitlement`, { yearStart: `${today().slice(0, 4)}-01-01`, minutes: 1000 }))).toBe(403);
    expect(s(await c.hr.put(`/people/${id}/entitlement`, { yearStart: `${today().slice(0, 4)}-01-01`, minutes: 1000, note: 'Fictional' }))).toBe(200);
  });
  it('an unavailable day is a warning, not a block', async () => {
    const id = (await newStarter()).body.id;
    const d = addDays(week(), 2);
    await c.hr.put(`/people/${id}/availability`, { days: [{ weekday: isoWeekday(d), state: 'unavailable' }] });
    const sh = await draft(c.managerCourt, d);
    const r = await c.managerCourt.post(`/shifts/${sh}/check`, { employeeId: id });
    const un = r.body.checks.find((x: any) => x.code === 'UNAVAILABLE');
    expect(un.level).toBe('warning');
  });
  it('a sickness report from the Staff App is recorded as an absence by the manager', async () => {
    const rep = (await one(db(), `SELECT sr.id, sr.first_day, sr.employee_id FROM sickness_report sr JOIN employee e ON e.id=sr.employee_id WHERE sr.status='reported' AND e.base_location_id=$1 LIMIT 1`, [COURT]))!;
    expect(((await c.managerCourt.get('/sickness-reports')).body as any[]).some((x) => x.id === rep.id)).toBe(true);
    expect(((await c.managerManor.get('/sickness-reports')).body as any[]).some((x) => x.id === rep.id)).toBe(false);
    const fd = typeof rep.first_day === 'string' ? rep.first_day : today();
    const r = await c.managerCourt.post(`/sickness-reports/${rep.id}/record`, { startDate: fd, endDate: fd });
    expect(r.status).toBe(200);
    expect((await one(db(), `SELECT status, absence_id FROM sickness_report WHERE id=$1`, [rep.id]))).toMatchObject({ status: 'recorded' });
  });
});

describe('Management permissions and notifications', () => {
  it('Home Managers only list their own home; HR lists every home', async () => {
    const mine = (await c.managerCourt.get('/people')).body as any[];
    expect(mine.length).toBeGreaterThan(0);
    for (const e of mine) {
      const ok = e.base_location_id === COURT || (await one(db(), `SELECT 1 FROM employee_location_authorisation WHERE employee_id=$1 AND location_id=$2 AND withdrawn_at IS NULL`, [e.id, COURT]));
      expect(ok).toBeTruthy();
    }
    expect(s(await c.managerCourt.get(`/people?location=${MANOR}`))).toBe(403);
    const all = (await c.hr.get('/people')).body as any[];
    expect(new Set(all.map((e) => e.base_location_id))).toEqual(new Set([LODGE, COURT, MANOR]));
  });
  it('in-app notifications are delivered; push stays queued until a push service is set up, then is skipped', async () => {
    const userId = (await one(db(), `SELECT id FROM user_account WHERE email=$1`, [acc.managerCourt]))!.id;
    await db().query(`UPDATE setting SET value='"in_app_and_push"'::jsonb WHERE key='notifications.channels'`);
    const nid = await notifyUser(db(), userId, 'test', 'Test', 'Fictional test notification');
    const rows = await q(db(), `SELECT channel, status FROM notification_delivery WHERE notification_id=$1 ORDER BY channel`, [nid]);
    expect(rows).toEqual([{ channel: 'in_app', status: 'delivered' }, { channel: 'push', status: 'pending' }]);
    await dispatchPending(db());
    expect((await one(db(), `SELECT status FROM notification_delivery WHERE notification_id=$1 AND channel='push'`, [nid]))!.status).toBe('skipped');
    await db().query(`UPDATE setting SET value='"in_app"'::jsonb WHERE key='notifications.channels'`);
    expect((await notificationsFor(acc.managerCourt)).some((n) => n.id === nid)).toBe(true);
  });
  it('starting on an existing database adds new permissions without changing grants the owner has edited', async () => {
    await db().query(`DELETE FROM role_permission WHERE role_code='HOME_MANAGER' AND permission_code='documents.view'`);
    await ensureReference(db());
    // documents.view already exists, so the owner's removal is kept
    expect(await one(db(), `SELECT 1 FROM role_permission WHERE role_code='HOME_MANAGER' AND permission_code='documents.view'`)).toBeFalsy();
    await db().query(`INSERT INTO role_permission (role_code, permission_code) VALUES ('HOME_MANAGER','documents.view')`);
  });
});
