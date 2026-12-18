/**
 * Individual sign-ins. An account is created for one employee and activated by that person with a one-time setup
 * code (valid 7 days, shown once to the person who created it). Nobody else ever knows the password.
 * Management Website roles are given and removed by users with access.manage, and every change is audited.
 */
import crypto from 'node:crypto';
import type pg from 'pg';
import type { Db } from '../db/pool.ts';
import { one, q } from '../db/pool.ts';
import { HttpError, requirePerm, type CurrentUser } from '../auth/permissions.ts';
import { hashPassword, sha256, verifyPassword } from '../auth/password.ts';
import { audit } from '../lib/audit.ts';
import { assertFictionalEmail } from './fictional.ts';
import { requireOnEmployee } from './access.ts';

const CODE_DAYS = 7;
const MAX_CODE_ATTEMPTS = 5;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I

export function newSetupCode() {
  const bytes = crypto.randomBytes(8);
  const chars = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}
export const normaliseCode = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, '');

export function checkPasswordRules(password: string, email: string) {
  const local = email.split('@')[0].toLowerCase();
  if (password.length < 10) return 'Use at least 10 characters.';
  if (password.length > 200) return 'That password is too long.';
  if (local.length >= 3 && password.toLowerCase().includes(local)) return 'Do not use your email address in your password.';
  if (/^(.)\1+$/.test(password) || ['password12', 'password123', '1234567890', 'qwertyuiop', 'ashmere123', 'letmein123'].includes(password.toLowerCase())) return 'That password is too easy to guess.';
  return null;
}

/** Create a Staff App sign-in for an employee, or reset an existing one. Returns the one-time setup code. */
export async function issueSignIn(c: pg.PoolClient, u: CurrentUser, employeeId: number, reason: string) {
  const ref = await requireOnEmployee(c, u, 'access.manage', employeeId, 'any');
  const e = (await one(c, `SELECT id, email, first_name || ' ' || last_name AS name, base_location_id, employment_status FROM employee WHERE id=$1`, [employeeId]))!;
  if (e.employment_status === 'left') throw new HttpError(409, `${e.name} has left, so they cannot have a sign-in.`);
  if (!e.email) throw new HttpError(400, 'Add a work email first; it is their sign-in.');
  assertFictionalEmail(e.email, 'Work email');
  const code = newSetupCode();
  // An unusable random password: the account cannot be used until the person sets their own
  const unusable = hashPassword(crypto.randomBytes(32).toString('base64'));
  const existing = await one(c, `SELECT id FROM user_account WHERE employee_id=$1`, [employeeId]);
  let userId: number;
  if (existing) {
    userId = existing.id;
    if (userId === u.id) throw new HttpError(409, 'You cannot reset your own sign-in here. Use Change password.');
    await c.query(`UPDATE user_account SET password_hash=$2, must_set_password=true, setup_code_hash=$3, setup_code_expires_at=now() + make_interval(days => $4::int),
        is_active=true, failed_attempts=0, locked_until=NULL WHERE id=$1`, [userId, unusable, sha256(normaliseCode(code)), CODE_DAYS]);
    await c.query(`DELETE FROM user_session WHERE user_id=$1`, [userId]);
  } else {
    const r = await one(c, `INSERT INTO user_account (email, display_name, password_hash, employee_id, home_location_id, must_set_password, setup_code_hash, setup_code_expires_at)
        VALUES ($1,$2,$3,$4,$5,true,$6, now() + make_interval(days => $7::int)) RETURNING id`, [e.email, e.name, unusable, employeeId, e.base_location_id, sha256(normaliseCode(code)), CODE_DAYS]);
    userId = r!.id;
    await c.query(`INSERT INTO user_role (user_id, role_code, location_id, granted_by) VALUES ($1,'STAFF',NULL,$2)`, [userId, u.id]);
  }
  await audit(c, u, { action: existing ? 'user.signin_reset' : 'user.signin_created', entityType: 'employee', entityId: employeeId, locationId: ref.baseLocationId,
    summary: `${existing ? 'Sign-in reset' : 'Staff App sign-in created'} for ${e.name}; a one-time setup code was issued (valid ${CODE_DAYS} days)`, reason: reason || null });
  return { userId, email: e.email as string, setupCode: code, expiresInDays: CODE_DAYS };
}

/** Public: the person sets their own password with the setup code. */
export async function activate(db: Db, input: { email: string; code: string; password: string }) {
  const u = await one(db, `SELECT * FROM user_account WHERE lower(email)=$1`, [input.email.trim().toLowerCase()]);
  const fail = async () => {
    if (u) {
      const n = u.failed_attempts + 1;
      await db.query(`UPDATE user_account SET failed_attempts=$2::int, setup_code_hash = CASE WHEN $2::int >= $3::int THEN NULL ELSE setup_code_hash END WHERE id=$1`, [u.id, n, MAX_CODE_ATTEMPTS]);
      await audit(db, { id: u.id, displayName: u.display_name }, { action: 'auth.setup_failed', entityType: 'user_account', entityId: u.id, summary: n >= MAX_CODE_ATTEMPTS ? 'Setup code cancelled after too many wrong attempts' : 'Wrong setup code' });
    }
    throw new HttpError(400, 'That email and setup code do not match, or the code has expired. Ask HR for a new code.');
  };
  if (!u || !u.is_active || !u.must_set_password || !u.setup_code_hash || !u.setup_code_expires_at || new Date(u.setup_code_expires_at) < new Date()) return fail();
  const given = Buffer.from(sha256(normaliseCode(input.code)));
  const expected = Buffer.from(u.setup_code_hash);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return fail();
  const problem = checkPasswordRules(input.password, u.email);
  if (problem) throw new HttpError(400, problem);
  await db.query(`UPDATE user_account SET password_hash=$2, must_set_password=false, setup_code_hash=NULL, setup_code_expires_at=NULL, failed_attempts=0, locked_until=NULL, password_changed_at=now() WHERE id=$1`,
    [u.id, hashPassword(input.password)]);
  await audit(db, { id: u.id, displayName: u.display_name }, { action: 'auth.activated', entityType: 'user_account', entityId: u.id, summary: 'Set their own password and activated their sign-in' });
  return { ok: true };
}

export async function changePassword(c: pg.PoolClient, u: CurrentUser, input: { current: string; next: string }, keepTokenHash: string) {
  const row = (await one(c, `SELECT password_hash, email FROM user_account WHERE id=$1`, [u.id]))!;
  if (!verifyPassword(input.current, row.password_hash)) throw new HttpError(400, 'Your current password is not right.');
  const problem = checkPasswordRules(input.next, row.email);
  if (problem) throw new HttpError(400, problem);
  if (input.next === input.current) throw new HttpError(400, 'Choose a new password that is different.');
  await c.query(`UPDATE user_account SET password_hash=$2, password_changed_at=now() WHERE id=$1`, [u.id, hashPassword(input.next)]);
  // Sign out everywhere else
  await c.query(`DELETE FROM user_session WHERE user_id=$1 AND token_hash<>$2`, [u.id, keepTokenHash]);
  await audit(c, u, { action: 'auth.password_changed', entityType: 'user_account', entityId: u.id, summary: 'Changed their password (signed out on other devices)' });
  return { ok: true };
}

export async function accountFor(db: Db, employeeId: number) {
  const a = await one(db, `SELECT id, email, is_active, must_set_password, setup_code_expires_at, last_login_at, locked_until, password_changed_at FROM user_account WHERE employee_id=$1`, [employeeId]);
  if (!a) return null;
  const roles = await q(db, `SELECT ur.id, ur.role_code, r.name, ur.location_id, l.name AS location_name, r.default_scope FROM user_role ur JOIN app_role r ON r.code=ur.role_code LEFT JOIN location l ON l.id=ur.location_id WHERE ur.user_id=$1 ORDER BY r.sort_order`, [a.id]);
  return { ...a, roles };
}

export async function grantRole(c: pg.PoolClient, u: CurrentUser, userId: number, input: { role: string; locationId: number | null; reason: string }) {
  requirePerm(u, 'access.manage');
  if (userId === u.id) throw new HttpError(409, 'You cannot change your own roles.');
  const target = await one(c, `SELECT id, display_name, employee_id, is_active FROM user_account WHERE id=$1`, [userId]);
  if (!target) throw new HttpError(404, 'Account not found.');
  const role = await one(c, `SELECT code, name, default_scope FROM app_role WHERE code=$1`, [input.role]);
  if (!role) throw new HttpError(400, 'Unknown role.');
  if (role.code === 'SYSTEM_ADMIN') throw new HttpError(409, 'Technical administrator access is given outside the app, not from here.');
  if (role.code === 'STAFF' && !target.employee_id) throw new HttpError(409, 'Only accounts linked to an employee can use the Staff App.');
  if (role.default_scope === 'home' && !input.locationId) throw new HttpError(400, `${role.name} is given for one home. Choose the home.`);
  if (role.default_scope !== 'home' && input.locationId) throw new HttpError(400, `${role.name} applies to every home.`);
  // A home-scoped role can only be given by someone who can manage access there (organisation-wide in the defaults)
  requirePerm(u, 'access.manage', input.locationId);
  if (await one(c, `SELECT 1 FROM user_role WHERE user_id=$1 AND role_code=$2 AND location_id IS NOT DISTINCT FROM $3`, [userId, role.code, input.locationId])) throw new HttpError(409, 'They already have that role.');
  const loc = input.locationId ? await one(c, `SELECT name FROM location WHERE id=$1`, [input.locationId]) : null;
  const r = await one(c, `INSERT INTO user_role (user_id, role_code, location_id, granted_by) VALUES ($1,$2,$3,$4) RETURNING id`, [userId, role.code, input.locationId, u.id]);
  await audit(c, u, { action: 'access.role_granted', entityType: target.employee_id ? 'employee' : 'user_account', entityId: target.employee_id ?? userId, locationId: input.locationId,
    summary: `${target.display_name} given the role ${role.name}${loc ? ` at ${loc.name}` : ''}`, reason: input.reason });
  return { id: r!.id as number };
}

export async function removeRole(c: pg.PoolClient, u: CurrentUser, userRoleId: number, reason: string) {
  requirePerm(u, 'access.manage');
  const ur = await one(c, `SELECT ur.*, r.name, ua.display_name, ua.employee_id, l.name AS location_name FROM user_role ur JOIN app_role r ON r.code=ur.role_code JOIN user_account ua ON ua.id=ur.user_id LEFT JOIN location l ON l.id=ur.location_id WHERE ur.id=$1`, [userRoleId]);
  if (!ur) throw new HttpError(404, 'Role not found.');
  if (ur.user_id === u.id) throw new HttpError(409, 'You cannot change your own roles.');
  if (ur.role_code === 'SYSTEM_ADMIN') throw new HttpError(409, 'Technical administrator access is managed outside the app.');
  requirePerm(u, 'access.manage', ur.location_id);
  if (ur.role_code === 'HR') {
    const others = await one(c, `SELECT count(*)::int AS n FROM user_role ur JOIN user_account ua ON ua.id=ur.user_id WHERE ur.role_code='HR' AND ua.is_active AND ur.id<>$1`, [userRoleId]);
    if (!others || others.n === 0) throw new HttpError(409, 'At least one active HR account must remain.');
  }
  await c.query(`DELETE FROM user_role WHERE id=$1`, [userRoleId]);
  await audit(c, u, { action: 'access.role_removed', entityType: ur.employee_id ? 'employee' : 'user_account', entityId: ur.employee_id ?? ur.user_id, locationId: ur.location_id,
    summary: `${ur.display_name}'s role ${ur.name}${ur.location_name ? ` at ${ur.location_name}` : ''} removed`, reason });
  return { ok: true };
}
