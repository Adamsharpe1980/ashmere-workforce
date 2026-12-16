import { afterAll, inject } from 'vitest';
import { closePool, initPool } from '../../server/src/db/pool.ts';
import { setNowForTests } from '../../server/src/lib/clock.ts';
import { londonDate, londonToInstant } from '../../server/src/lib/time.ts';

initPool(inject('dbUrl'));
// Pin the clock to 10:00 London time today so results do not depend on the time of day the tests run.
setNowForTests(londonToInstant(londonDate(new Date()), '10:00'));
afterAll(async () => { await closePool(); });
