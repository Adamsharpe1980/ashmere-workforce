import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getPool, tx } from '../db/pool.ts';
import { can, requirePerm } from '../auth/permissions.ts';
import {
  addAdjustment, addCorrection, approveHome, confirmExport, confirmReady, consolidated, exportFile, generateExport, homeReview, payrollPeriods,
  resolveExceptions, setPayrollReference, setSageReference, voidAdjustment, withdrawApproval,
} from '../payroll/service.ts';
import { idParam, userOf, zDate, zId } from './util.ts';

/** Payroll: rota approval and export preparation. Every permission check is made on the server, in the service. */
export async function payrollRoutes(app: FastifyInstance) {
  const db = getPool;
  const zMinutes = z.number().int().min(-6000).max(6000);
  const cut = (req: any) => zDate.parse(req.params.cutOff);

  app.get('/payroll/periods', async (req) => {
    const u = userOf(req);
    if (!['payroll.view', 'payroll.approve_home', 'payroll.consolidate', 'payroll.export'].some((p) => can(u, p))) requirePerm(u, 'payroll.view');
    return payrollPeriods(db());
  });
  app.get('/payroll/:cutOff/homes/:location', async (req) => homeReview(db(), userOf(req), cut(req), zId.parse((req.params as any).location)));
  app.post('/payroll/:cutOff/homes/:location/exceptions', async (req) => {
    const b = z.object({ keys: z.array(z.string().max(80)).min(1).max(500), outcome: z.enum(['rota_hours_stand', 'not_paid', 'acknowledged', 'adjustment_added']), note: z.string().max(500) }).parse(req.body);
    return tx((c) => resolveExceptions(c, userOf(req), cut(req), zId.parse((req.params as any).location), b));
  });
  app.post('/payroll/:cutOff/homes/:location/adjustments', async (req) => {
    const b = z.object({ employeeId: zId, category: z.string().max(30), minutes: zMinutes, reason: z.string().max(500), sourceKey: z.string().max(80).nullish() }).parse(req.body);
    return tx((c) => addAdjustment(c, userOf(req), cut(req), zId.parse((req.params as any).location), b));
  });
  app.post('/payroll/adjustments/:id/void', async (req) => {
    const b = z.object({ reason: z.string().max(500) }).parse(req.body);
    await tx((c) => voidAdjustment(c, userOf(req), idParam(req), b.reason));
    return { ok: true };
  });
  app.post('/payroll/:cutOff/homes/:location/approve', async (req) => {
    const b = z.object({ comments: z.string().max(2000).default('') }).parse(req.body);
    return tx((c) => approveHome(c, userOf(req), cut(req), zId.parse((req.params as any).location), b.comments));
  });
  app.post('/payroll/:cutOff/homes/:location/withdraw', async (req) => {
    const b = z.object({ reason: z.string().max(500) }).parse(req.body);
    await tx((c) => withdrawApproval(c, userOf(req), cut(req), zId.parse((req.params as any).location), b.reason));
    return { ok: true };
  });
  app.get('/payroll/:cutOff/consolidated', async (req) => consolidated(db(), userOf(req), cut(req)));
  app.post('/payroll/:cutOff/ready', async (req) => {
    const b = z.object({ note: z.string().max(500).default('') }).parse(req.body);
    await tx((c) => confirmReady(c, userOf(req), cut(req), b.note));
    return { ok: true };
  });
  app.post('/payroll/:cutOff/exports', async (req) => {
    const b = z.object({ overrideReason: z.string().max(1000).nullish() }).parse(req.body);
    return tx((c) => generateExport(c, userOf(req), cut(req), b));
  });
  app.post('/payroll/exports/:id/confirm', async (req) => {
    const b = z.object({ note: z.string().max(500).default('') }).parse(req.body);
    await tx((c) => confirmExport(c, userOf(req), idParam(req), b.note));
    return { ok: true };
  });
  app.get('/payroll/exports/:id/:kind', async (req, reply) => {
    const kind = z.enum(['file', 'report']).parse((req.params as any).kind);
    const f = await exportFile(db(), userOf(req), idParam(req), kind);
    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="${f.name.replace(/"/g, '')}"`);
    reply.header('Cache-Control', 'no-store');
    return reply.send(f.content);
  });
  app.post('/payroll/:cutOff/corrections', async (req) => {
    const b = z.object({ locationId: zId, employeeId: zId, category: z.string().max(30), minutes: zMinutes, reason: z.string().max(500) }).parse(req.body);
    return tx((c) => addCorrection(c, userOf(req), cut(req), b));
  });
  app.put('/payroll/employees/:id/reference', async (req) => {
    const b = z.object({ reference: z.string().max(30), reason: z.string().max(300) }).parse(req.body);
    await tx((c) => setPayrollReference(c, userOf(req), idParam(req), b.reference, b.reason));
    return { ok: true };
  });
  app.put('/payroll/categories/:code/sage', async (req) => {
    const b = z.object({ sageReference: z.string().max(40).nullable(), reason: z.string().max(300) }).parse(req.body);
    await tx((c) => setSageReference(c, userOf(req), z.string().max(30).parse((req.params as any).code), b.sageReference, b.reason));
    return { ok: true };
  });
}
