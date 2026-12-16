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
import { one } from '../db/pool.ts';
import { setAvailability, setEmergencyContacts, updateContact } from '../people/records.ts';
import { cancelLeave, leaveSummary, requestLeave } from '../people/leave.ts';
import { reportSickness, withdrawSicknessReport } from '../people/sickness.ts';
import { listDocuments, openDocument } from '../people/documents.ts';
import { FICTIONAL_RULES } from '../people/fictional.ts';
import { zAvailability, zContact, zEmergency } from './people.ts';
import { clockIn, clockOut, myAttendance, requestCorrection, withdrawCorrection } from '../hr/attendance.ts';
import { addAbsenceDocument, myAbsences } from '../hr/absence.ts';
import { requestLeaveCancellation } from '../people/leave.ts';
import { addTrainingRecord, employeeTraining } from '../hr/training.ts';
import { acknowledgeReview, myReviews, setActionStatus } from '../hr/reviews.ts';
import { myCompliance } from '../hr/compliance.ts';
import { acknowledgePolicy, myPolicies, openPolicyDocument } from '../hr/policies.ts';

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

  // ---------------------------------------------------------------- Me: the person's own record only
  app.get('/profile', async (req) => {
    const u = staffOf(req);
    const id = u.employeeId;
    const e = (await one(db(), `SELECT e.*, jr.name AS job_title, d.name AS department, bl.name AS base_home FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN department d ON d.id=jr.department_id JOIN location bl ON bl.id=e.base_location_id WHERE e.id=$1`, [id]))!;
    return {
      employee: {
        employeeNo: e.employee_no, firstName: e.first_name, lastName: e.last_name, preferredName: e.preferred_name, jobTitle: e.job_title, department: e.department,
        baseHome: e.base_home, contractType: e.contract_type, contractedMinutesWeek: e.contracted_minutes_week, startDate: e.start_date, endDate: e.end_date, status: e.employment_status,
        workEmail: e.email, phone: e.phone, personalEmail: e.personal_email, addressLine1: e.address_line1, addressLine2: e.address_line2, town: e.town, postcode: e.postcode,
      },
      emergencyContacts: await q(db(), `SELECT name, relationship, phone, alt_phone AS "altPhone" FROM emergency_contact WHERE employee_id=$1 AND removed_at IS NULL ORDER BY priority`, [id]),
      homes: await q(db(), `SELECT l.name FROM employee_location_authorisation a JOIN location l ON l.id=a.location_id WHERE a.employee_id=$1 AND a.withdrawn_at IS NULL ORDER BY l.sort_order`, [id]),
      authorisedRoles: await q(db(), `SELECT label FROM employee_authorised_role WHERE employee_id=$1 AND withdrawn_at IS NULL`, [id]),
      // Operational wording only: confidential reasons are never shown in the Staff App
      restrictions: await q(db(), `SELECT operational_text, valid_to FROM restriction WHERE employee_id=$1 AND ended_at IS NULL AND (valid_to IS NULL OR valid_to >= $2)`, [id, londonDate(now())]),
      pattern: await q(db(), `SELECT weekday, start_time, end_time, unpaid_break_minutes FROM fixed_working_pattern WHERE employee_id=$1 ORDER BY weekday`, [id]),
      availability: await q(db(), `SELECT weekday, state, earliest, latest, note FROM availability WHERE employee_id=$1 ORDER BY weekday`, [id]),
      fictionalRules: FICTIONAL_RULES,
    };
  });
  app.put('/contact', async (req) => {
    const u = staffOf(req);
    // Staff can change their own contact details, not their name, job or work email
    const b = zContact.parse(req.body);
    return tx((c) => updateContact(c, u, u.employeeId, b, true));
  });
  app.put('/emergency-contacts', async (req) => {
    const u = staffOf(req);
    const b = z.object({ contacts: zEmergency }).parse(req.body);
    return tx((c) => setEmergencyContacts(c, u, u.employeeId, b.contacts, true));
  });
  app.put('/availability', async (req) => {
    const u = staffOf(req);
    const b = z.object({ days: zAvailability }).parse(req.body);
    return tx((c) => setAvailability(c, u, u.employeeId, b.days, true));
  });

  app.get('/leave', async (req) => leaveSummary(db(), staffOf(req).employeeId));
  app.post('/leave', async (req) => {
    const u = staffOf(req);
    const b = z.object({ startDate: zDate, endDate: zDate, minutes: z.number().int().min(1).max(60 * 24 * 60), note: z.string().trim().max(300).optional() }).parse(req.body);
    return tx((c) => requestLeave(c, u, u.employeeId, b, true));
  });
  app.post('/leave/:id/cancel', async (req) => tx((c) => cancelLeave(c, staffOf(req), idParam(req))));

  app.get('/sickness', async (req) => {
    const u = staffOf(req);
    return q(db(), `SELECT r.id, r.first_day, r.expected_return, r.message, r.status, r.created_at, r.handled_at, r.handled_note, r.absence_id,
        a.status AS absence_status, a.end_date AS absence_end, a.expected_return_date,
        (r.status = 'reported' OR (r.status = 'recorded' AND a.status = 'open' AND a.source = 'staff_app' AND a.updated_at = a.created_at)) AS can_withdraw
      FROM sickness_report r LEFT JOIN absence a ON a.id=r.absence_id WHERE r.employee_id=$1 ORDER BY r.created_at DESC LIMIT 10`, [u.employeeId]);
  });
  app.post('/sickness', async (req) => {
    const u = staffOf(req);
    const b = z.object({ firstDay: zDate, expectedReturn: zDate.nullable().optional(), message: z.string().trim().max(300).optional() }).parse(req.body);
    return tx((c) => reportSickness(c, u, b));
  });
  app.post('/sickness/:id/withdraw', async (req) => tx((c) => withdrawSicknessReport(c, staffOf(req), idParam(req))));

  app.get('/documents', async (req) => listDocuments(db(), staffOf(req).employeeId, ['employee']));
  app.get('/documents/:id/file', async (req, reply) => {
    const u = staffOf(req);
    const f = await openDocument(getPool(), u, idParam(req));
    reply.header('Content-Type', f.mimeType);
    reply.header('Content-Disposition', `attachment; filename="${f.fileName.replace(/"/g, '')}"`);
    return reply.send(f.content);
  });

  // ---------------------------------------------------------------- stage 3: clocking, absence, holiday cancellation, training
  app.get('/attendance', async (req) => myAttendance(db(), staffOf(req).employeeId));
  app.post('/clock-in', async (req) => {
    const b = z.object({ note: z.string().trim().max(300).optional() }).parse(req.body ?? {});
    return tx((c) => clockIn(c, staffOf(req), b));
  });
  app.post('/clock-out', async (req) => {
    const b = z.object({ note: z.string().trim().max(300).optional() }).parse(req.body ?? {});
    return tx((c) => clockOut(c, staffOf(req), b));
  });
  app.post('/attendance-corrections', async (req) => {
    const b = z.object({ attendanceId: zId.nullable().optional(), shiftId: zId.nullable().optional(), clockIn: z.string().datetime({ offset: true }).nullable().optional(),
      clockOut: z.string().datetime({ offset: true }).nullable().optional(), reason: z.string().trim().min(3, 'Please say what happened').max(500) }).parse(req.body);
    return tx((c) => requestCorrection(c, staffOf(req), b));
  });
  app.post('/attendance-corrections/:id/withdraw', async (req) => tx((c) => withdrawCorrection(c, staffOf(req), idParam(req))));
  app.post('/leave/:id/cancellation', async (req) => {
    const b = z.object({ reason: z.string().trim().min(3, 'Please say why').max(300) }).parse(req.body);
    return tx((c) => requestLeaveCancellation(c, staffOf(req), idParam(req), b.reason));
  });
  app.get('/absences', async (req) => myAbsences(db(), staffOf(req).employeeId));
  app.post('/absences/:id/documents', { bodyLimit: 30_000_000 }, async (req) => {
    const b = z.object({ title: z.string().trim().max(120).default('Fit note'), fileName: z.string().trim().min(1).max(200), contentBase64: z.string().min(1) }).parse(req.body);
    return tx((c) => addAbsenceDocument(c, staffOf(req), idParam(req), b, true));
  });
  app.get('/training', async (req) => employeeTraining(db(), staffOf(req).employeeId));
  app.post('/training', { bodyLimit: 30_000_000 }, async (req) => {
    const u = staffOf(req);
    const b = z.object({ courseId: zId, completedOn: zDate, expiresOn: zDate.nullable().optional(), provider: z.string().max(120).optional(),
      certificate: z.object({ fileName: z.string().trim().min(1).max(200), contentBase64: z.string().min(1) }).nullable().optional() }).parse(req.body);
    return tx((c) => addTrainingRecord(c, u, { ...b, employeeId: u.employeeId }, true));
  });

  // ------------------------------------------------------------------ people management (own records only)
  app.get('/reviews', async (req) => myReviews(db(), staffOf(req).employeeId));
  app.post('/reviews/:id/acknowledge', async (req) => {
    const b = z.object({ comment: z.string().max(1000).optional() }).parse(req.body ?? {});
    return tx((c) => acknowledgeReview(c, staffOf(req), idParam(req), b.comment));
  });
  app.post('/agreed-actions/:id/done', async (req) => tx((c) => setActionStatus(c, staffOf(req), idParam(req), { status: 'done' }, true)));
  app.get('/checks', async (req) => myCompliance(db(), staffOf(req).employeeId));
  app.get('/policies', async (req) => myPolicies(db(), staffOf(req).employeeId));
  app.post('/policy-versions/:id/acknowledge', async (req) => tx((c) => acknowledgePolicy(c, staffOf(req), idParam(req))));
  app.get('/policy-versions/:id/document', async (req, reply) => {
    const u = staffOf(req);
    const f = await openPolicyDocument(db(), { ...u, grants: [] }, idParam(req));
    reply.header('Content-Type', f.mime);
    reply.header('Content-Disposition', `inline; filename="${f.fileName.replace(/"/g, '')}"`);
    return reply.send(f.content);
  });
}
