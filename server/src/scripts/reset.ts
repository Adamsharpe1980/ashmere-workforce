import { startDatabase } from '../start.ts';
import { getPool, closePool, tx } from '../db/pool.ts';
import { resetSchema } from '../db/migrate.ts';
import { seed } from '../seed/seed.ts';

const db = await startDatabase();
await resetSchema(getPool());
const s = await tx((c) => seed(c));
console.log(`Fictional test data reset: ${s.employees} employees, ${s.users} accounts, ${s.shifts} shifts (week of ${s.monday}).`);
await closePool();
await db.stop?.();
