import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getPool, q, tx } from '../db/pool.ts';
import { now } from '../lib/clock.ts';
import { addDays, londonDate } from '../lib/time.ts';
import { SHIFT_SELECT, shiftDto } from '../rota/service.ts';
import { createHelpRequest, respondToCover } from '../rota/cover.ts';
import { cancelSwap, colleagueRespond, listSwaps, requestSwap, swapOptions } from '../rota/swaps.ts';
import { idParam, staffOf, zDate, zId } from './util.ts';
import { HttpError } from '../auth/permissions.ts';

/** Staff App: staff see their own PUBLISHED shifts only. */
export async function staffRoutes(app: FastifyInstance) {
  const db = getPool;

  app.get('/shifts', async (req) => {
    const u = staffOf(req);
    const qy = z.object({ from: zDate.optional(), to: zDate.optional() }).parse(req.query);
    const today = londonDate(now());
    const rows = await q(db(), `${SHIFT_SELECT} WHERE s.employee_id=$1 AND s.deleted_at IS NULL AND s.status='published' AND s.shift_date BETWEEN $2 AND $3 ORDER BY s.start_at`,
      [u.employeeId, qy.from ?? addDays(today, -7), qy.to ?? addDays(today, 42)]);
    const help = await q(db(), `SELECT shift_id, status FROM help_request WHERE employee_id=$1 AND status='open'`, [u.employeeId]);
    const swaps = await q(db(), `SELECT requester_shift_id, status FROM swap_request WHERE requester_id=$1 AND status IN ('awaiting_colleague','awaiting_manager')`, [u.employeeId]);
    return rows.map(shiftDto).map((s) => ({ ...s, helpRequested: help.some((h) => h.shift_id === s.id), swapPending: swaps.find((x) => x.requester_shift_id === s.id)?.status ?? null }));
  });

  app.get('/offers', async (req) => {
    const u = staffOf(req);
    const rows = await q(db(), `SELECT cr.id, cr.shift_id, cr.message, cr.sent_at, t.pay_label,
        (SELECT r.response FROM cover_response r WHERE r.cover_request_id=cr.id AND r.employee_id=$1 ORDER BY r.responded_at DESC LIMIT 1) AS my_response
        FROM cover_request cr JOIN cover_target t ON t.cover_request_id=cr.id AND t.employee_id=$1 JOIN shift s ON s.id=cr.shift_id
        WHERE cr.status='open' AND s.start_at > $2 ORDER BY s.start_at`, [u.employeeId, now()]);
    const out = [];
    for (const r of rows) {
      const s = (await q(db(), `${SHIFT_SELECT} WHERE s.id=$1`, [r.shift_id])).map(shiftDto)[0];
      out.push({ id: r.id, payLabel: r.pay_label, message: r.message, sentAt: r.sent_at, myResponse: r.my_response, shift: s });
    }
    return out;
  });
  app.post('/offers/:id/respond', async (req) => {
    const b = z.object({ response: z.enum(['volunteered', 'declined', 'withdrawn']) }).parse(req.body);
    const u = staffOf(req);
    return tx((c) => respondToCover(c, u, idParam(req), b.response));
  });

  app.get('/shifts/:id/swap-options', async (req) => swapOptions(db(), staffOf(req), idParam(req)));
  app.post('/swaps', async (req) => {
    const b = z.object({ myShiftId: zId, colleagueShiftId: zId, note: z.string().max(300).optional() }).parse(req.body);
    const r = await tx((c) => requestSwap(c, staffOf(req), b));
    if (r.refused) throw new HttpError(422, 'This swap is not allowed.', { reasons: r.reasons });
    return { id: r.id };
  });
  app.get('/swaps', async (req) => {
    const u = staffOf(req);
    return listSwaps(db(), `(sw.requester_id=$1 OR sw.colleague_id=$1)`, [u.employeeId]);
  });
  app.post('/swaps/:id/respond', async (req) => {
    const b = z.object({ accept: z.boolean() }).parse(req.body);
    await tx((c) => colleagueRespond(c, staffOf(req), idParam(req), b.accept));
    return { ok: true };
  });
  app.post('/swaps/:id/cancel', async (req) => { await tx((c) => cancelSwap(c, staffOf(req), idParam(req))); return { ok: true }; });

  app.post('/help', async (req) => {
    const b = z.object({ shiftId: zId, message: z.string().trim().min(3, 'Please say briefly why').max(300) }).parse(req.body);
    return tx((c) => createHelpRequest(c, staffOf(req), b.shiftId, b.message));
  });
}
