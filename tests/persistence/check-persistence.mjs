// Checks that data survives a server restart, and that a reset restores the fictional data.
// Uses its own throwaway database folder and ports, so it never touches your normal test data.
// Run with: npm run test:persistence
import { spawn, execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 4320;
const env = { ...process.env, AW_ENV: 'test', PORT: String(PORT), AW_DATA_DIR: path.join(root, '.data', 'persistence-postgres'), AW_PG_PORT: '54359' };
const base = `http://127.0.0.1:${PORT}`;
const KEY = 'example.max_weekly_hours';
let failures = 0;

function check(ok, label) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
}

function reset() {
  execFileSync(process.execPath, ['--import', 'tsx', 'server/src/scripts/reset.ts'], { cwd: root, env, stdio: 'ignore' });
}

async function start() {
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/src/start.ts'], { cwd: root, env, stdio: 'ignore' });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${base}/api/meta`)).ok) return child; } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  child.kill('SIGKILL');
  throw new Error('Server did not start');
}

async function stop(child) {
  const done = new Promise((r) => child.once('exit', r));
  child.kill('SIGINT');
  await done;
}

async function signIn(email) {
  const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aw-request': '1' }, body: JSON.stringify({ email, password: 'Fictional-Test-2026' }) });
  if (!r.ok) throw new Error(`Sign-in failed for ${email}: ${r.status}`);
  return r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}

async function settingValue(cookie) {
  const r = await fetch(`${base}/api/settings`, { headers: { cookie } });
  if (!r.ok) throw new Error(`Could not read settings: ${r.status}`);
  return (await r.json()).settings.find((s) => s.key === KEY)?.value;
}

async function hrEmail() {
  const meta = await (await fetch(`${base}/api/meta`)).json();
  return meta.testAccounts.find((a) => /HR/.test(a.roles)).email;
}

rmSync(env.AW_DATA_DIR, { recursive: true, force: true });
reset();

let server = await start();
const email = await hrEmail();
let cookie = await signIn(email);
const original = await settingValue(cookie);
const changed = original + 2;
const put = await fetch(`${base}/api/settings/${KEY}`, { method: 'PUT', headers: { cookie, 'content-type': 'application/json', 'x-aw-request': '1' }, body: JSON.stringify({ value: changed, reason: 'Persistence check' }) });
check(put.ok, `Changed "${KEY}" from ${original} to ${changed}`);

// A new fictional employee record, with contact details and an emergency contact
const opts = await (await fetch(`${base}/api/people/form-options`, { headers: { cookie } })).json();
const post = (url, body, method = 'POST') => fetch(`${base}/api${url}`, { method, headers: { cookie, 'content-type': 'application/json', 'x-aw-request': '1' }, body: JSON.stringify(body) });
const created = await post('/people', { firstName: 'Persist', lastName: 'Check', email: 'persist.check@example.test', baseLocationId: opts.homes[0].id, jobRoleId: opts.jobRoles[0].id,
  contractType: 'contracted', contractedMinutesWeek: 1800, startDate: new Date().toISOString().slice(0, 10) });
const newId = created.ok ? (await created.json()).id : null;
const contact = newId && await post(`/people/${newId}/contact`, { town: 'Persistville', postcode: 'ZZ99 9ZZ' }, 'PUT');
const emerg = newId && await post(`/people/${newId}/emergency-contacts`, { contacts: [{ name: 'Rowan Example', relationship: 'Partner', phone: '07700900999' }] }, 'PUT');
check(Boolean(newId && contact.ok && emerg.ok), 'Created a fictional employee record with contact details and an emergency contact');
// HR programme records for the same person: an absence with a confidential reason, a carry-over figure and a verified training record
const today = new Date().toISOString().slice(0, 10);
const yearStart = `${today.slice(0, 4)}-01-01`;
const inDays = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const abs = newId && await post('/absence-records', { employeeId: newId, kind: 'sickness', startDate: inDays(90), endDate: inDays(91), confidentialDetail: 'Persistence check reason (fictional)' });
const absId = abs?.ok ? (await abs.json()).absenceId : null;
const carry = newId && await post(`/people/${newId}/carry-over`, { yearStart, minutes: 450, note: 'Persistence check' }, 'PUT');
const cat = await (await fetch(`${base}/api/training/catalogue`, { headers: { cookie } })).json();
const tr = newId && await post('/training/records', { employeeId: newId, courseId: cat.courses[0].id, completedOn: inDays(-5), verifyNow: true, note: 'Persistence check' });
check(Boolean(absId && carry.ok && tr.ok), 'Recorded an absence (with an HR-only reason), a holiday carry-over and a verified training record for them');
// People management (stage 4): a staff check, a probation and a published policy version
const chk = newId && await post('/compliance/records', { employeeId: newId, typeCode: 'DBS', checkedOn: today, reference: 'FICT-PERSIST-1', outcome: 'satisfactory' });
const prob = newId && await post('/probations', { employeeId: newId, startDate: today, plannedEndDate: inDays(120) });
const pol = await post('/policies', { title: 'Persistence check policy (fictional)', jobRoleIds: [] });
const polId = pol.ok ? (await pol.json()).id : null;
const ver = polId && await post(`/policies/${polId}/versions`, { versionLabel: '1', effectiveDate: today, body: 'Placeholder (fictional)', requiresSignoff: true, publish: true });
check(Boolean(chk?.ok && prob?.ok && ver?.ok), 'Recorded a DBS check and a probation for them, and published a policy version');

// Payroll: a Sage pay element setting and a Head Office payroll approval for the current period
const metaP = await (await fetch(`${base}/api/meta`)).json();
const hoId = metaP.locations.find((l) => l.kind === 'head_office').id;
const periodsP = await (await fetch(`${base}/api/payroll/periods`, { headers: { cookie } })).json();
const cutP = periodsP.current.cutOff;
const sageP = await fetch(`${base}/api/payroll/categories/ROTA/sage`, { method: 'PUT', headers: { cookie, 'content-type': 'application/json', 'x-aw-request': '1' }, body: JSON.stringify({ sageReference: 'PERSIST-ROTA', reason: 'Persistence check' }) });
const apprP = await post(`/payroll/${cutP}/homes/${hoId}/approve`, { comments: 'Persistence check approval (fictional)' });
check(Boolean(sageP.ok && apprP.ok), 'Set a Sage pay element and approved Head Office payroll hours for the current period');
async function payrollLooksRight() {
  const h = await (await fetch(`${base}/api/payroll/${cutP}/homes/${hoId}`, { headers: { cookie } })).json();
  return h.approval?.comments === 'Persistence check approval (fictional)' && h.categories?.find((c) => c.code === 'ROTA')?.sage_reference === 'PERSIST-ROTA';
}
async function peopleMgmtLooksRight() {
  const c = await (await fetch(`${base}/api/people/${newId}/compliance`, { headers: { cookie } })).json();
  const r = await (await fetch(`${base}/api/people/${newId}/reviews`, { headers: { cookie } })).json();
  const p = await (await fetch(`${base}/api/policies/${polId}`, { headers: { cookie } })).json();
  return c.checks?.find((x) => x.code === 'DBS')?.current?.reference === 'FICT-PERSIST-1' && r.probations?.[0]?.status === 'in_progress' && p.current?.version_label === '1';
}
async function hrRecordsLookRight() {
  const a = await (await fetch(`${base}/api/absence-records/${absId}`, { headers: { cookie } })).json();
  const t = await (await fetch(`${base}/api/people/${newId}/training`, { headers: { cookie } })).json();
  const e = await (await fetch(`${base}/api/holiday/entitlements`, { headers: { cookie } })).json();
  return a.confidential?.reason === 'Persistence check reason (fictional)' && t.records?.some((r) => r.status === 'verified')
    && e.rows?.find((r) => r.id === newId)?.carry_over_minutes === 450;
}
async function employeeLooksRight() {
  const r = await fetch(`${base}/api/people/${newId}`, { headers: { cookie } });
  if (!r.ok) return false;
  const p = await r.json();
  return p.employee.name === 'Persist Check' && p.personal?.town === 'Persistville' && p.personal?.emergencyContacts?.[0]?.name === 'Rowan Example'
    && p.employmentHistory?.some((h) => h.change_type === 'started');
}
await stop(server);

server = await start();
check((await settingValue(cookie)) === changed, 'After a restart the change is still there');
check((await settingValue(cookie)) !== undefined, 'After a restart the existing sign-in session still works');
const audit = await (await fetch(`${base}/api/audit?q=Persistence%20check`, { headers: { cookie } })).json();
check(JSON.stringify(audit).includes('Persistence check'), 'After a restart the audit history still holds the change');
check(await employeeLooksRight(), 'After a restart the new employee record, contact details, emergency contact and history are still there');
check(await hrRecordsLookRight(), 'After a restart the absence, its confidential reason, the carry-over and the training record are still there');
check(await peopleMgmtLooksRight(), 'After a restart the staff check, probation and policy version are still there');
check(await payrollLooksRight(), 'After a restart the payroll approval and Sage set-up are still there');

// Simulate the window being closed or the PC losing power: no clean shutdown.
const exited = new Promise((r) => server.once('exit', r));
server.kill('SIGKILL');
await exited;
server = await start();
check((await settingValue(cookie)) === changed, 'After the app is killed without shutting down, it restarts and the change is still there');
check(await employeeLooksRight(), 'After the app is killed without shutting down, the new employee record is still there');
check(await hrRecordsLookRight(), 'After the app is killed without shutting down, the HR records are still there');
check(await peopleMgmtLooksRight(), 'After the app is killed without shutting down, the people management records are still there');
check(await payrollLooksRight(), 'After the app is killed without shutting down, the payroll approval is still there');
await stop(server);

reset();
server = await start();
cookie = await signIn(email);
check((await settingValue(cookie)) === original, `After a reset the setting is back to ${original}`);
const after = await (await fetch(`${base}/api/people?status=all`, { headers: { cookie } })).json();
check(!after.some((e) => e.name === 'Persist Check'), 'After a reset the added employee is gone and only the fictional data remains');
await stop(server);

rmSync(env.AW_DATA_DIR, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nAll persistence checks passed');
process.exit(failures ? 1 : 0);
