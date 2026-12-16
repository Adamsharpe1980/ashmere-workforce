import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import EmbeddedPostgres from 'embedded-postgres';
import { config } from '../config.ts';

/**
 * Starts a private PostgreSQL server for this project alone (no install needed on the PC).
 * Data lives in .data/postgres inside the project folder. Used only when DATABASE_URL is not set.
 */
export async function startEmbeddedPostgres(opts: { dataDir?: string; port?: number } = {}) {
  const dataDir = opts.dataDir ?? config.dataDir;
  const port = opts.port ?? config.embeddedPort;
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: 'ashmere',
    password: 'local-only-embedded',
    port,
    persistent: true,
    createPostgresUser: isRoot,
    onLog: () => {},
    onError: (e) => { if (process.env.AW_DEBUG) console.error(String(e)); },
  });
  const fresh = !fs.existsSync(`${dataDir}/PG_VERSION`);
  if (fresh) {
    fs.mkdirSync(dataDir, { recursive: true });
    await pg.initialise();
  }
  await stopLeftoverServer(dataDir);
  await pg.start();
  const dbName = 'ashmere_workforce';
  const client = pg.getPgClient();
  await client.connect();
  const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
  if (exists.rowCount === 0) await client.query(`CREATE DATABASE ${dbName}`);
  await client.end();
  const url = `postgres://ashmere:local-only-embedded@127.0.0.1:${port}/${dbName}`;
  return { url, stop: () => pg.stop(), host: os.hostname() };
}

/**
 * If the app was closed without shutting down cleanly (for example the window was closed),
 * the private database server can be left running and block the next start. Stop it first.
 */
async function stopLeftoverServer(dataDir: string) {
  const pidFile = path.join(dataDir, 'postmaster.pid');
  if (!fs.existsSync(pidFile)) return;
  const pid = Number(fs.readFileSync(pidFile, 'utf8').split(/\r?\n/)[0]);
  if (!Number.isInteger(pid) || pid <= 0 || !isAlive(pid)) return; // stale lock file only: PostgreSQL clears it
  try {
    if (process.platform === 'win32') {
      const bins = (await import(`@embedded-postgres/windows-${process.arch}`)) as { pg_ctl: string };
      execFileSync(bins.pg_ctl, ['stop', '-D', dataDir, '-m', 'fast', '-w'], { stdio: 'ignore', timeout: 30_000 });
    } else {
      process.kill(pid, 'SIGINT'); // PostgreSQL "fast" shutdown
    }
  } catch {
    return;
  }
  for (let i = 0; i < 60 && isAlive(pid); i++) await new Promise((r) => setTimeout(r, 500));
}

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}
