import path from 'node:path';
import type { TestProject } from 'vitest/node';
import { startEmbeddedPostgres } from '../../server/src/db/embedded.ts';

/** Starts a separate embedded PostgreSQL just for the automated tests (never the app's own database). */
export default async function setup(project: TestProject) {
  if (process.env.AW_TEST_DATABASE_URL) {
    project.provide('dbUrl', process.env.AW_TEST_DATABASE_URL);
    return;
  }
  const pg = await startEmbeddedPostgres({ dataDir: path.resolve('.data/test-postgres'), port: 54339 });
  project.provide('dbUrl', pg.url);
  return async () => { await pg.stop(); };
}

declare module 'vitest' {
  export interface ProvidedContext { dbUrl: string }
}
