import crypto from 'node:crypto';
import type pg from 'pg';
import { one } from '../db/pool.ts';
import { hashPassword, sha256 } from '../auth/password.ts';
import { audit } from '../lib/audit.ts';
import { assertFictionalEmail } from '../people/fictional.ts';
import { newSetupCode, normaliseCode } from '../people/accounts.ts';
import { loadTrainingCatalogue } from '../hr/training-catalogue.ts';
import { seedOrganisation } from './seed.ts';

/**
 * Empty start: the organisation with no people, shifts or records. Homes, Head Office, departments, job roles,
 * permissions, settings (examples still marked as examples), bank holidays, shift patterns, staffing guides and the
 * training catalogue from Ashmere's spreadsheet are loaded. One administrator account is created with a one-time
 * setup code; nobody knows its password until that person sets it.
 *
 * The fictional-data guard stays on: this is still the test build. Real staff information needs the production
 * steps in docs/GO-LIVE.md first.
 */
export async function emptyStart(c: pg.PoolClient, admin: { email: string; name: string }) {
  const email = admin.email.trim().toLowerCase();
  assertFictionalEmail(email, 'Administrator email');
  if (!admin.name.trim()) throw new Error('Give the administrator a name.');
  await seedOrganisation(c);
  const system = { id: null as number | null, displayName: 'System (empty start)' };
  await loadTrainingCatalogue(c, system);
  const code = newSetupCode();
  const unusable = hashPassword(crypto.randomBytes(32).toString('base64'));
  const ho = (await one(c, `SELECT id FROM location WHERE kind='head_office' LIMIT 1`))!.id;
  const u = await one(c, `INSERT INTO user_account (email, display_name, password_hash, home_location_id, must_set_password, setup_code_hash, setup_code_expires_at)
      VALUES ($1,$2,$3,$4,true,$5, now() + interval '7 days') RETURNING id`, [email, admin.name.trim(), unusable, ho, sha256(normaliseCode(code))]);
  // HR (add employees, give sign-ins and roles, settings) and technical administration (accounts)
  for (const r of ['HR', 'SYSTEM_ADMIN']) await c.query(`INSERT INTO user_role (user_id, role_code, location_id) VALUES ($1,$2,NULL)`, [u!.id, r]);
  await audit(c, system, { action: 'setup.empty_start', entityType: 'system', summary: `Empty start: organisation set up with no people. Administrator account created for ${email} with a one-time setup code (valid 7 days).` });
  return { userId: u!.id as number, email, setupCode: code };
}
