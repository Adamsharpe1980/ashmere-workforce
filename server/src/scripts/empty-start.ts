/**
 * Empty start: deletes everything and sets up the organisation with no people.
 * Usage: npm run db:empty -- --email admin@example.test --name "Administrator"
 */
import { startDatabase } from '../start.ts';
import { getPool, closePool, tx } from '../db/pool.ts';
import { resetSchema } from '../db/migrate.ts';
import { emptyStart } from '../seed/empty.ts';

const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const email = arg('email', 'admin@example.test');
const name = arg('name', 'Administrator');
const db = await startDatabase();
await resetSchema(getPool());
const r = await tx((c) => emptyStart(c, { email, name }));
const homes = (await getPool().query(`SELECT name FROM location ORDER BY sort_order`)).rows.map((x) => x.name).join(', ');
console.log(`
Empty start done. Everything was deleted and the organisation was set up with no people:
  ${homes}; settings, shift patterns, staffing guides, permissions and the training catalogue.

First sign-in:
  1. Start Ashmere Workforce and open  /activate
  2. Email:       ${r.email}
  3. Setup code:  ${r.setupCode}   (shown once only, valid for 7 days)
  4. Choose a password, then sign in. This account has the HR and Technical administrator roles.

This is still the TEST build: only fictional names, emails (@example.test), phone numbers (07700 900xxx)
and postcodes (ZZ99) are accepted. Do not enter real staff information until the steps in docs/GO-LIVE.md are done.
`);
await closePool();
await db.stop?.();
