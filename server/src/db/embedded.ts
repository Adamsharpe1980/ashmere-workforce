import fs from 'node:fs';
import os from 'node:os';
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
