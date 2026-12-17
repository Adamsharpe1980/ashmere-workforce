/** Management Website: HR programme (attendance, absence management, holiday management, training and competency). */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getPool, tx } from '../db/pool.ts';
import { HttpError, requirePerm } from '../auth/permissions.ts';
import { decideCorrection, listAttendance, reviewAttendance, setTimes } from '../hr/attendance.ts';
import { absenceReport, absenceTypes, addAbsenceDocument, cancelAbsence, changeAbsenceDates, getAbsence, listAbsences, recordAbsence, recordReturn, saveReturnToWork } from '../hr/absence.ts';
import { entitlementList, holidayCalendar, leaveChecks } from '../hr/holiday.ts';
import { decideLeaveCancellation, setCarryOver } from '../people/leave.ts';
import { addTrainingRecord, assessCompetency, catalogue, employeeTraining, saveCompetency, saveCourse, saveTrainingRate, setJobRoleRate, setRequirement, trainingMatrix, trainingRates, trainingTracker, trainingReport, verificationQueue, verifyTrainingRecord } from '../hr/training.ts';
import { loadEmployeeRef, canOnEmployee } from '../people/access.ts';
import { idParam, userOf, zDate, zId } from './util.ts';

const zReason = z.string().trim().min(3, 'Please give a reason').max(500);
const zInstant = z.string().datetime({ offset: true });
const zFile = z.object({ fileName: z.string().trim().min(1).max(200), contentBase64: z.string().min(1) });

export async function hrRoutes(app: FastifyInstance) {
  const db = getPool;

  // ------------------------------------------------------------------ attendance
  app.get('/attendance', async (req) => {
    const qy = z.object({ location: zId, from: zDate, to: zDate }).parse(req.query);
    return listAttendance(db(), userOf(req), { locationId: qy.location, from: qy.from, to: qy.to });
  });
  app.post('/attendance/times', async (req) => {
    const b = z.object({ attendanceId: zId.nullable().optional(), shiftId: zId.nullable().optional(), clockIn: zInstant, clockOut: zInstant.nullable().optional(), reason: zReason }).parse(req.body);
    return tx((c) => setTimes(c, userOf(req), b));
  });
  app.post('/attendance/:id/review', async (req) => {
    const b = z.object({ decision: z.enum(['approved', 'queried']), extraDecision: z.enum(['accepted', 'not_accepted']).nullable().optional(), note: z.string().trim().max(500).optional() }).parse(req.body);
    return tx((c) => reviewAttendance(c, userOf(req), idParam(req), b));
  });
  app.post('/attendance-corrections/:id/decide', async (req) => {
    const b = z.object({ approve: z.boolean(), note: z.string().trim().max(500).optional() }).parse(req.body);
    return tx((c) => decideCorrection(c, userOf(req), idParam(req), b));
  });

  // ------------------------------------------------------------------ absence
  app.get('/absence-types', async (req) => { userOf(req); return absenceTypes(db()); });
  app.get('/absence-records', async (req) => {
    const qy = z.object({ location: zId.optional(), status: z.enum(['open', 'closed', 'cancelled']).optional(), kind: z.string().optional(), employee: zId.optional(), from: zDate.optional(), to: zDate.optional() }).parse(req.query);
    return listAbsences(db(), userOf(req), { locationId: qy.location, status: qy.status, kind: qy.kind, employeeId: qy.employee, from: qy.from, to: qy.to });
  });
  app.get('/absence-records/:id', async (req) => getAbsence(db(), userOf(req), idParam(req)));
  app.post('/absence-records', async (req) => {
    const b = z.object({ employeeId: zId, kind: z.string().min(1), startDate: zDate, endDate: zDate, notes: z.string().max(300).optional(), confidentialDetail: z.string().max(1000).optional() }).parse(req.body);
    return tx((c) => recordAbsence(c, userOf(req), b));
  });
  app.post('/absence-records/:id/dates', async (req) => {
    const b = z.object({ endDate: zDate, reason: zReason }).parse(req.body);
    return tx((c) => changeAbsenceDates(c, userOf(req), idParam(req), b));
  });
  app.post('/absence-records/:id/return', async (req) => {
    const b = z.object({ returnDate: zDate, note: z.string().max(300).optional() }).parse(req.body);
    return tx((c) => recordReturn(c, userOf(req), idParam(req), b));
  });
  app.post('/absence-records/:id/cancel', async (req) => {
    const b = z.object({ reason: zReason }).parse(req.body);
    return tx((c) => cancelAbsence(c, userOf(req), idParam(req), b.reason));
  });
  app.put('/absence-records/:id/return-to-work', async (req) => {
    const b = z.object({ meetingDate: zDate, fitToReturn: z.enum(['yes', 'yes_with_adjustments', 'not_yet']), adjustments: z.string().max(1000).optional(), notes: z.string().max(2000).optional(), confidentialDetail: z.string().max(2000).optional() }).parse(req.body);
    return tx((c) => saveReturnToWork(c, userOf(req), idParam(req), b));
  });
  app.post('/absence-records/:id/documents', { bodyLimit: 30_000_000 }, async (req) => {
    const b = zFile.extend({ title: z.string().trim().max(120).default('') }).parse(req.body);
    return tx((c) => addAbsenceDocument(c, userOf(req), idParam(req), b));
  });
  app.get('/absence-report', async (req) => {
    const qy = z.object({ location: zId.optional(), from: zDate, to: zDate }).parse(req.query);
    if (qy.to < qy.from) throw new HttpError(400, 'The end of the period must be after the start.');
    return absenceReport(db(), userOf(req), { locationId: qy.location, from: qy.from, to: qy.to });
  });

  // ------------------------------------------------------------------ holiday
  app.get('/holiday/calendar', async (req) => {
    const qy = z.object({ location: zId.optional(), department: zId.optional(), employee: zId.optional(), search: z.string().max(60).optional(), from: zDate, to: zDate }).parse(req.query);
    return holidayCalendar(db(), userOf(req), { locationId: qy.location, departmentId: qy.department, employeeId: qy.employee, search: qy.search, from: qy.from, to: qy.to });
  });
  app.get('/leave/:id/checks', async (req) => leaveChecks(db(), userOf(req), idParam(req)));
  app.post('/leave/:id/cancellation', async (req) => {
    const b = z.object({ approve: z.boolean(), note: z.string().trim().max(300).optional() }).parse(req.body);
    return tx((c) => decideLeaveCancellation(c, userOf(req), idParam(req), b));
  });
  app.get('/holiday/entitlements', async (req) => {
    const qy = z.object({ location: zId.optional(), at: zDate.optional() }).parse(req.query);
    return entitlementList(db(), userOf(req), { locationId: qy.location, at: qy.at });
  });
  app.put('/people/:id/carry-over', async (req) => {
    const b = z.object({ yearStart: zDate, minutes: z.number().int().min(-60 * 24 * 30).max(60 * 24 * 60).nullable(), note: z.string().trim().max(200).optional() }).parse(req.body);
    return tx((c) => setCarryOver(c, userOf(req), idParam(req), b));
  });

  // ------------------------------------------------------------------ training
  app.get('/training/catalogue', async (req) => { requirePerm(userOf(req), 'training.view'); return catalogue(db()); });
  app.get('/training/matrix', async (req) => {
    const qy = z.object({ location: zId.optional(), jobRole: zId.optional(), department: zId.optional() }).parse(req.query);
    return trainingMatrix(db(), userOf(req), { locationId: qy.location, jobRoleId: qy.jobRole, departmentId: qy.department });
  });
  app.get('/training/report', async (req) => {
    const qy = z.object({ location: zId.optional() }).parse(req.query);
    return trainingReport(db(), userOf(req), { locationId: qy.location });
  });
  app.get('/training/tracker', async (req) => {
    const qy = z.object({ location: zId.optional(), jobRole: zId.optional(), months: z.coerce.number().int().min(1).max(36).optional() }).parse(req.query);
    return trainingTracker(db(), userOf(req), { locationId: qy.location, jobRoleId: qy.jobRole, months: qy.months });
  });
  app.get('/training/rates', async (req) => trainingRates(db(), userOf(req)));
  app.put('/training/rates/:code', async (req) => {
    const code = z.string().regex(/^[A-Z0-9_]{1,40}$/).parse((req.params as any).code);
    const b = z.object({ hourlyRate: z.number().min(0).max(500).nullable(), reason: z.string().trim().max(300) }).parse(req.body);
    return tx((c) => saveTrainingRate(c, userOf(req), code, b));
  });
  app.put('/training/job-roles/:id/rate', async (req) => {
    const b = z.object({ rateCode: z.string().max(40).nullable(), reason: z.string().trim().max(300).default('') }).parse(req.body);
    return tx((c) => setJobRoleRate(c, userOf(req), idParam(req), b));
  });
  app.get('/training/verification', async (req) => verificationQueue(db(), userOf(req)));
  const zCourse = z.object({ name: z.string().trim().min(2).max(120), code: z.string().trim().max(30).optional(), description: z.string().max(500).optional(), category: z.string().max(60).optional(),
    delivery: z.enum(['not_set', 'classroom', 'online', 'practical', 'mixed']).optional(), renewalMonths: z.number().int().min(1).max(120).nullable(), durationMinutes: z.number().int().min(1).max(6000).nullable().optional(), evidenceRequired: z.boolean(), dutyTag: z.string().max(60).nullable().optional(),
    active: z.boolean().optional(), reason: z.string().max(300).optional(), approveExample: z.boolean().optional() });
  app.post('/training/courses', async (req) => tx((c) => saveCourse(c, userOf(req), null, zCourse.parse(req.body))));
  app.put('/training/courses/:id', async (req) => tx((c) => saveCourse(c, userOf(req), idParam(req), zCourse.parse(req.body))));
  app.put('/training/requirements', async (req) => {
    const b = z.object({ courseId: zId, jobRoleId: zId, level: z.enum(['required', 'recommended', 'none']), reason: z.string().trim().max(300).default('') }).parse(req.body);
    return tx((c) => setRequirement(c, userOf(req), b));
  });
  const zComp = z.object({ name: z.string().trim().min(2).max(120), description: z.string().max(500).optional(), dutyTag: z.string().max(60).nullable().optional(), active: z.boolean().optional(), jobRoleIds: z.array(zId).max(30), approveExample: z.boolean().optional() });
  app.post('/training/competencies', async (req) => tx((c) => saveCompetency(c, userOf(req), null, zComp.parse(req.body))));
  app.put('/training/competencies/:id', async (req) => tx((c) => saveCompetency(c, userOf(req), idParam(req), zComp.parse(req.body))));
  app.post('/training/records', { bodyLimit: 30_000_000 }, async (req) => {
    const b = z.object({ employeeId: zId, courseId: zId, completedOn: zDate, expiresOn: zDate.nullable().optional(), provider: z.string().max(120).optional(), certificate: zFile.nullable().optional(), verifyNow: z.boolean().optional(), note: z.string().max(300).optional() }).parse(req.body);
    return tx((c) => addTrainingRecord(c, userOf(req), b));
  });
  app.post('/training/records/:id/verify', async (req) => {
    const b = z.object({ verified: z.boolean(), note: z.string().trim().max(300).optional(), expiresOn: zDate.nullable().optional() }).parse(req.body);
    return tx((c) => verifyTrainingRecord(c, userOf(req), idParam(req), b));
  });
  app.post('/training/assessments', async (req) => {
    const b = z.object({ employeeId: zId, competencyId: zId, assessedOn: zDate, outcome: z.enum(['competent', 'not_yet_competent']), reviewDue: zDate.nullable().optional(), notes: z.string().max(1000).optional() }).parse(req.body);
    return tx((c) => assessCompetency(c, userOf(req), b));
  });
  app.get('/people/:id/training', async (req) => {
    const u = userOf(req);
    const ref = await loadEmployeeRef(db(), idParam(req));
    if (!canOnEmployee(u, 'training.view', ref)) throw new HttpError(404, 'Employee not found.');
    return { ...(await employeeTraining(db(), ref.id)), can: { manage: canOnEmployee(u, 'training.manage', ref), verify: canOnEmployee(u, 'training.verify', ref), assess: canOnEmployee(u, 'competency.assess', ref) } };
  });
}
