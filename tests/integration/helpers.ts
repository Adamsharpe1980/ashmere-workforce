import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../server/src/app.ts';
import { getPool, one, q, tx } from '../../server/src/db/pool.ts';
import { resetSchema } from '../../server/src/db/migrate.ts';
import { seed } from '../../server/src/seed/seed.ts';
import { TEST_PASSWORD } from '../../server/src/seed/reference.ts';
import { now } from '../../server/src/lib/clock.ts';
import { addDays, londonDate, weekStart } from '../../server/src/lib/time.ts';

export const COURT = 2, LODGE = 1, MANOR = 3;
export const today = () => londonDate(now());
export const monday = () => weekStart(today());
export { addDays, q, one };

/** Fresh fictional organisation and a fresh app for each test file. */
export async function freshApp() {
  await resetSchema(getPool());
  await tx((c) => seed(c));
  const app = await buildApp();
  await app.ready();
  return app;
}

export interface Client {
  email: string;
  get: (url: string) => Promise<{ status: number; body: any }>;
  post: (url: string, body?: unknown) => Promise<{ status: number; body: any }>;
  put: (url: string, body?: unknown) => Promise<{ status: number; body: any }>;
  patch: (url: string, body?: unknown) => Promise<{ status: number; body: any }>;
  del: (url: string, body?: unknown) => Promise<{ status: number; body: any }>;
}

export async function login(app: FastifyInstance, email: string, password = TEST_PASSWORD): Promise<Client> {
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password }, headers: { 'x-aw-request': '1' } });
  if (r.statusCode !== 200) throw new Error(`login ${email} failed: ${r.statusCode} ${r.body}`);
  const cookie = r.cookies.find((c) => c.name === 'aw_session')!;
  const call = async (method: any, url: string, payload?: unknown) => {
    const res = await app.inject({ method, url: `/api${url}`, payload: payload as any, headers: { cookie: `aw_session=${cookie.value}`, 'x-aw-request': '1' } });
    let body: any = res.body;
    try { body = res.json(); } catch { /* not json */ }
    return { status: res.statusCode, body };
  };
  return { email, get: (u) => call('GET', u), post: (u, b = {}) => call('POST', u, b), put: (u, b = {}) => call('PUT', u, b), patch: (u, b = {}) => call('PATCH', u, b), del: (u, b = {}) => call('DELETE', u, b) };
}

/** Accounts for named roles, looked up from the fictional data rather than hard-coded names. */
export async function accounts() {
  const rows = await q(getPool(), `SELECT ua.email, ur.role_code, ur.location_id FROM user_account ua JOIN user_role ur ON ur.user_id=ua.id WHERE ur.role_code <> 'STAFF'`);
  const find = (role: string, loc: number | null) => rows.find((r) => r.role_code === role && (loc === null || r.location_id === loc))!.email as string;
  return {
    managerCourt: find('HOME_MANAGER', COURT), managerManor: find('HOME_MANAGER', MANOR), managerLodge: find('HOME_MANAGER', LODGE),
    deputyCourt: find('DEPUTY_MANAGER', COURT), deputyManor: find('DEPUTY_MANAGER', MANOR),
    hr: find('HR', null), finance: find('FINANCE', null), admin: find('SYSTEM_ADMIN', null),
  };
}

export async function emailOfEmployee(employeeId: number) {
  return (await one(getPool(), `SELECT email FROM user_account WHERE employee_id=$1`, [employeeId]))!.email as string;
}

/** A published, future, assigned shift at a home matching a filter. */
export async function findShift(where: string, params: unknown[] = []) {
  return one(getPool(), `SELECT s.*, e.job_role_id FROM shift s LEFT JOIN employee e ON e.id=s.employee_id WHERE s.deleted_at IS NULL AND s.start_at > $1 AND ${where} ORDER BY s.start_at, s.id LIMIT 1`, [now(), ...params]);
}

export async function auditFor(action: string, entityId?: string | number) {
  return q(getPool(), `SELECT * FROM audit_event WHERE action=$1 ${entityId != null ? 'AND entity_id=$2' : ''} ORDER BY id`, entityId != null ? [action, String(entityId)] : [action]);
}

export async function notificationsFor(email: string) {
  return q(getPool(), `SELECT n.* FROM notification n JOIN user_account ua ON ua.id=n.user_id WHERE ua.email=$1 ORDER BY n.id`, [email]);
}
