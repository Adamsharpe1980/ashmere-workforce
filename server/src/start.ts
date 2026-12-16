import { config } from './config.ts';
import { initPool, getPool, tx, one } from './db/pool.ts';
import { migrate } from './db/migrate.ts';
import { startEmbeddedPostgres } from './db/embedded.ts';
import { seed } from './seed/seed.ts';
import { buildApp } from './app.ts';

export async function startDatabase() {
  let stop: (() => Promise<void>) | undefined;
  let url = config.databaseUrl;
  if (!url) {
    const e = await startEmbeddedPostgres();
    url = e.url;
    stop = e.stop;
  }
  initPool(url);
  await migrate(getPool());
  return { url, stop };
}

async function main() {
  const db = await startDatabase();
  const seeded = await one(getPool(), `SELECT count(*)::int AS n FROM location`);
  if (!seeded || seeded.n === 0) {
    const s = await tx((c) => seed(c));
    console.log(`Loaded fictional test organisation: ${s.employees} employees, ${s.shifts} shifts.`);
  }
  const app = await buildApp();
  await app.listen({ port: config.port, host: config.host });
  console.log(`\n  Ashmere Workforce (TEST - fictional data only) is running at http://localhost:${config.port}\n  Staff App: http://localhost:${config.port}/staff\n  Press Ctrl+C to stop.\n`);
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    await app.close();
    await getPool().end().catch(() => {});
    await db.stop?.();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  // Closing the window on Windows sends SIGHUP; shut the database down cleanly then too.
  process.on('SIGHUP', shutdown);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('start.ts')) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
