import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import fstatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { ZodError } from 'zod';
import { config } from './config.ts';
import { getPool, one } from './db/pool.ts';
import { sha256 } from './auth/password.ts';
import { HttpError, loadGrants, type CurrentUser } from './auth/permissions.ts';
import { authRoutes } from './routes/auth.ts';
import { manageRoutes } from './routes/manage.ts';
import { staffRoutes } from './routes/staff.ts';
import { adminRoutes } from './routes/admin.ts';
import { hrRoutes } from './routes/hr.ts';
import { peopleMgmtRoutes } from './routes/people-mgmt.ts';
import { peopleRoutes } from './routes/people.ts';
import { payrollRoutes } from './routes/payroll.ts';

declare module 'fastify' {
  interface FastifyRequest { user: CurrentUser | null }
}

export const SESSION_COOKIE = 'aw_session';

export async function buildApp(opts: { logger?: boolean } = {}) {
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: false, bodyLimit: 1_000_000 });
  await app.register(cookie);
  app.decorateRequest('user', null);

  // Security headers for every response
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; script-src 'self'; connect-src 'self'; frame-ancestors 'none'");
    if (String(_req.url).startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    return payload;
  });

  // Load the signed-in user from the session cookie
  app.addHook('preHandler', async (req: FastifyRequest) => {
    if (!req.url.startsWith('/api/')) return;
    // Cross-site request protection: state-changing requests must carry the app's header (browsers cannot add it cross-site)
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-aw-request'] !== '1') {
      throw new HttpError(403, 'Request blocked.');
    }
    const token = req.cookies[SESSION_COOKIE];
    if (!token) return;
    const s = await one(getPool(), `SELECT us.user_id, ua.email, ua.display_name, ua.employee_id, ua.home_location_id FROM user_session us
        JOIN user_account ua ON ua.id=us.user_id WHERE us.token_hash=$1 AND us.expires_at > now() AND ua.is_active`, [sha256(token)]);
    if (!s) return;
    await getPool().query(`UPDATE user_session SET last_seen_at=now() WHERE token_hash=$1`, [sha256(token)]);
    req.user = { id: s.user_id, email: s.email, displayName: s.display_name, employeeId: s.employee_id, homeLocationId: s.home_location_id, grants: await loadGrants(getPool(), s.user_id) };
  });

  app.setErrorHandler((err: any, _req, reply: FastifyReply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message, details: err.details ?? null });
    if (err instanceof ZodError) return reply.status(400).send({ error: 'Some details are missing or not valid.', details: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`) });
    if (err?.status && err.status < 500) return reply.status(err.status).send({ error: err.message });
    if (err?.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: err.message });
    if (err?.code === '23505') return reply.status(409).send({ error: 'That already exists.' });
    console.error(err);
    return reply.status(500).send({ error: 'Something went wrong. Nothing was saved. Please try again.' });
  });

  await app.register(authRoutes, { prefix: '/api' });
  await app.register(manageRoutes, { prefix: '/api' });
  await app.register(staffRoutes, { prefix: '/api/me' });
  await app.register(adminRoutes, { prefix: '/api' });
  await app.register(peopleRoutes, { prefix: '/api' });
  await app.register(hrRoutes, { prefix: '/api' });
  await app.register(peopleMgmtRoutes, { prefix: '/api' });
  await app.register(payrollRoutes, { prefix: '/api' });
  app.get('/api/health', async () => ({ ok: true, environment: config.environment }));

  // Serve the built web app (Management Website and Staff App)
  if (fs.existsSync(path.join(config.webDist, 'index.html'))) {
    await app.register(fstatic, { root: config.webDist, prefix: '/', wildcard: true });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.status(404).send({ error: 'Not found' });
      return reply.type('text/html').send(fs.readFileSync(path.join(config.webDist, 'index.html')));
    });
  }
  return app;
}
