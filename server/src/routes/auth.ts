import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.ts';
import { getPool, one, q, tx } from '../db/pool.ts';
import { activate, changePassword } from '../people/accounts.ts';
import { newToken, sha256, verifyPassword } from '../auth/password.ts';
import { allPermissions, HttpError } from '../auth/permissions.ts';
import { audit } from '../lib/audit.ts';
import { now } from '../lib/clock.ts';
import { londonDate } from '../lib/time.ts';
import { SESSION_COOKIE } from '../app.ts';
import { userOf } from './util.ts';
import { TEST_PASSWORD } from '../seed/reference.ts';

const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;

export async function authRoutes(app: FastifyInstance) {
  app.post('/auth/login', async (req, reply) => {
    const body = z.object({ email: z.string().trim().toLowerCase().min(3), password: z.string().min(1) }).parse(req.body);
    const db = getPool();
    const u = await one(db, `SELECT * FROM user_account WHERE lower(email)=$1`, [body.email]);
    const fail = async (msg = 'Email or password not recognised.') => {
      if (u) {
        const failures = u.failed_attempts + 1;
        await db.query(`UPDATE user_account SET failed_attempts=$2::int, locked_until = CASE WHEN $2::int >= $3::int THEN now() + make_interval(mins => $4::int) ELSE locked_until END WHERE id=$1`, [u.id, failures, MAX_FAILURES, LOCK_MINUTES]);
        await audit(db, { id: u.id, displayName: u.display_name }, { action: failures >= MAX_FAILURES ? 'auth.locked' : 'auth.failed', entityType: 'user_account', entityId: u.id, summary: failures >= MAX_FAILURES ? `Account locked after ${failures} failed sign-ins` : 'Failed sign-in' });
      }
      throw new HttpError(401, msg);
    };
    if (!u || !u.is_active) return fail();
    // Not yet activated: the person must set their own password with their setup code first
    if (u.must_set_password) throw new HttpError(401, 'Email or password not recognised. New to the app? Use "Set up your sign-in" with the code HR gave you.');
    if (u.locked_until && new Date(u.locked_until) > new Date()) throw new HttpError(423, `This account is locked after too many attempts. Try again after ${LOCK_MINUTES} minutes or ask an administrator.`);
    if (!verifyPassword(body.password, u.password_hash)) return fail();
    const token = newToken();
    await db.query(`INSERT INTO user_session (token_hash, user_id, expires_at) VALUES ($1,$2, now() + make_interval(hours => $3::int))`, [sha256(token), u.id, config.sessionHours]);
    await db.query(`UPDATE user_account SET failed_attempts=0, locked_until=NULL, last_login_at=now() WHERE id=$1`, [u.id]);
    await audit(db, { id: u.id, displayName: u.display_name }, { action: 'auth.login', entityType: 'user_account', entityId: u.id, summary: 'Signed in' });
    reply.setCookie(SESSION_COOKIE, token, { path: '/', httpOnly: true, sameSite: 'strict', secure: false, maxAge: config.sessionHours * 3600 });
    return { ok: true };
  });

  app.post('/auth/activate', async (req) => {
    const b = z.object({ email: z.string().trim().min(3).max(200), code: z.string().trim().min(4).max(20), password: z.string().min(1).max(200) }).parse(req.body);
    return activate(getPool(), b);
  });

  app.post('/auth/password', async (req) => {
    const u = userOf(req);
    const b = z.object({ current: z.string().min(1), next: z.string().min(1) }).parse(req.body);
    return tx((c) => changePassword(c, u, b, sha256(req.cookies[SESSION_COOKIE] ?? '')));
  });

  app.post('/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await getPool().query(`DELETE FROM user_session WHERE token_hash=$1`, [sha256(token)]);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/auth/me', async (req) => {
    const u = userOf(req);
    const emp = u.employeeId ? await one(getPool(), `SELECT e.id, e.first_name, e.last_name, jr.name AS job_title, l.name AS base_home, e.base_location_id FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN location l ON l.id=e.base_location_id WHERE e.id=$1`, [u.employeeId]) : null;
    const roles = await q(getPool(), `SELECT ur.role_code, r.name, ur.location_id, l.name AS location_name FROM user_role ur JOIN app_role r ON r.code=ur.role_code LEFT JOIN location l ON l.id=ur.location_id WHERE ur.user_id=$1 ORDER BY r.sort_order`, [u.id]);
    const unread = await one(getPool(), `SELECT count(*)::int AS n FROM notification WHERE user_id=$1 AND read_at IS NULL`, [u.id]);
    return { id: u.id, email: u.email, displayName: u.displayName, employee: emp, homeLocationId: u.homeLocationId, roles, permissions: allPermissions(u), unread: unread!.n };
  });

  // Public reference data: names of homes, sections and roles (no personal data)
  app.get('/meta', async () => {
    const db = getPool();
    const meta: any = {
      environment: config.environment,
      today: londonDate(now()),
      now: now().toISOString(),
      locations: await q(db, `SELECT id, code, name, kind, fire_group_location_id FROM location ORDER BY sort_order`),
      sections: await q(db, `SELECT code, name FROM rota_section ORDER BY sort_order`),
      roleGroups: await q(db, `SELECT code, name, rota_section FROM role_group ORDER BY sort_order`),
      jobRoles: await q(db, `SELECT jr.id, jr.code, jr.name, jr.role_group, d.name AS department FROM job_role jr JOIN department d ON d.id=jr.department_id ORDER BY jr.sort_order`),
      shiftTypes: await q(db, `SELECT id, location_id, rota_section, code, name, start_time, end_time, handover_minutes, paid_break_minutes, unpaid_break_minutes, breaks_confirmed, is_night, default_role_groups, colour FROM shift_type WHERE is_active ORDER BY location_id, sort_order`),
    };
    // Test environment only: list the fictional test accounts (emails and roles) so each role can be tried. Passwords are still required.
    if (config.environment === 'test') {
      meta.testAccounts = await q(db, `SELECT ua.email, ua.display_name, string_agg(DISTINCT r.name || COALESCE(' – ' || l.name, ''), ', ') AS roles, min(r.sort_order) AS o
          FROM user_account ua JOIN user_role ur ON ur.user_id=ua.id JOIN app_role r ON r.code=ur.role_code LEFT JOIN location l ON l.id=ur.location_id
          WHERE ua.email LIKE '%@example.test' AND ua.is_active AND NOT ua.must_set_password GROUP BY ua.id ORDER BY o, ua.display_name`);
      meta.testPasswordHint = TEST_PASSWORD;
    }
    return meta;
  });
}
