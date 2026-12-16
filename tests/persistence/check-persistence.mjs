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

// Simulate the window being closed or the PC losing power: no clean shutdown.
const exited = new Promise((r) => server.once('exit', r));
server.kill('SIGKILL');
await exited;
server = await start();
check((await settingValue(cookie)) === changed, 'After the app is killed without shutting down, it restarts and the change is still there');
check(await employeeLooksRight(), 'After the app is killed without shutting down, the new employee record is still there');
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
