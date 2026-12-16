import pg from 'pg';

// DATE columns come back as plain 'YYYY-MM-DD' strings (no time-zone shifting)
pg.types.setTypeParser(1082, (v) => v);
// NUMERIC as number
pg.types.setTypeParser(1700, (v) => Number(v));
// BIGINT as number (ids and counts stay small)
pg.types.setTypeParser(20, (v) => Number(v));

let pool: pg.Pool | null = null;

export function initPool(url: string) {
  pool = new pg.Pool({ connectionString: url, max: 10 });
  return pool;
}
export function getPool(): pg.Pool {
  if (!pool) throw new Error('Database pool not initialised');
  return pool;
}
export async function closePool() {
  if (pool) await pool.end();
  pool = null;
}

export type Db = pg.PoolClient | pg.Pool;

export async function q<T extends pg.QueryResultRow = any>(db: Db, sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await db.query<T>(sql, params as any[]);
  return r.rows;
}
export async function one<T extends pg.QueryResultRow = any>(db: Db, sql: string, params: unknown[] = []): Promise<T | null> {
  const r = await db.query<T>(sql, params as any[]);
  return r.rows[0] ?? null;
}

/** Run work in one transaction: the change and its audit record are saved together or not at all. */
export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
