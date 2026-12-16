import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(here, '..', '..');

export const config = {
  port: Number(process.env.PORT ?? 4300),
  host: process.env.HOST ?? '127.0.0.1',
  /** If set, an external PostgreSQL is used; otherwise an embedded PostgreSQL is started. */
  databaseUrl: process.env.DATABASE_URL ?? '',
  dataDir: process.env.AW_DATA_DIR ?? path.join(ROOT_DIR, '.data', 'postgres'),
  embeddedPort: Number(process.env.AW_PG_PORT ?? 54329),
  /** Test environment marker. Production deployments must never set this. */
  environment: (process.env.AW_ENV ?? 'test') as 'test' | 'production',
  /** Fixed "now" for automated tests (ISO string). Never used in normal running. */
  fixedNow: process.env.AW_FIXED_NOW ?? '',
  sessionHours: 10,
  timeZone: 'Europe/London',
  webDist: path.join(ROOT_DIR, 'dist', 'web'),
};

if (config.environment === 'production') {
  throw new Error('Ashmere Workforce prototype: production use is not approved. Fictional test data only.');
}
