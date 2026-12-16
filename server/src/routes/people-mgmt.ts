/** Management Website: people management (probation and reviews, staff checks, policies, recruitment and new starters). */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getPool, tx } from '../db/pool.ts';
import { addAction, closeProbation, employeeReviews, extendProbation, recordReview, reviewOverview, setActionStatus, startProbation, updateReview } from '../hr/reviews.ts';
import { complianceCatalogue, complianceMatrix, employeeCompliance, recordCheck, saveComplianceType, withdrawCheck } from '../hr/compliance.ts';
import { addPolicyVersion, openPolicyDocument, policyDetail, policyList, publishVersion, savePolicy } from '../hr/policies.ts';
import { addCandidate, addCandidateNote, candidateDetail, createStarter, listVacancies, moveCandidate, newStarters, onboardingFor, saveVacancy, setOnboardingTask, STAGES, vacancyDetail } from '../hr/recruitment.ts';
import { idParam, userOf, zDate, zId } from './util.ts';

const zReason = z.string().trim().min(3, 'Please give a reason').max(500);
const zFile = z.object({ fileName: z.string().trim().min(1).max(200), contentBase64: z.string().min(1) });
const zText = (max: number) => z.string().max(max);
const zAction = z.object({ description: z.string().trim().max(300), ownerKind: z.enum(['employee', 'manager']), dueDate: zDate.nullable().optional() });

export async function peopleMgmtRoutes(app: FastifyInstance) {
  const db = getPool;

  // ------------------------------------------------------------------ probation, supervision and appraisals
  app.get('/reviews', async (req) => {
    const qy = z.object({ location: zId.optional() }).parse(req.query);
    return reviewOverview(db(), userOf(req), { locationId: qy.location });
  });
  app.get('/people/:id/reviews', async (req) => employeeReviews(db(), userOf(req), idParam(req)));
  app.post('/reviews', async (req) => {
    const b = z.object({ employeeId: zId, kind: z.enum(['supervision', 'appraisal', 'probation_review']), meetingDate: zDate, summary: zText(5000), privateNotes: zText(5000).optional(), hrConfidentialNotes: zText(5000).optional(),
      nextDue: zDate.nullable().optional(), share: z.boolean(), actions: z.array(zAction).max(20).optional() }).parse(req.body);
    return tx((c) => recordReview(c, userOf(req), b));
  });
  app.post('/reviews/:id', async (req) => {
    const b = z.object({ summary: zText(5000).optional(), privateNotes: zText(5000).optional(), hrConfidentialNotes: zText(5000).optional(), nextDue: zDate.nullable().optional(), share: z.boolean().optional(), reason: z.string().max(500).optional() }).parse(req.body);
    return tx((c) => updateReview(c, userOf(req), idParam(req), b));
  });
  app.post('/agreed-actions', async (req) => {
    const b = zAction.extend({ employeeId: zId, reviewId: zId.nullable().optional(), description: z.string().trim().min(3).max(300) }).parse(req.body);
    return tx((c) => addAction(c, userOf(req), b));
  });
  app.post('/agreed-actions/:id/status', async (req) => {
    const b = z.object({ status: z.enum(['done', 'cancelled', 'open']), note: z.string().max(500).optional() }).parse(req.body);
    return tx((c) => setActionStatus(c, userOf(req), idParam(req), b));
  });
  app.post('/probations', async (req) => {
    const b = z.object({ employeeId: zId, startDate: zDate, plannedEndDate: zDate, note: z.string().max(500).optional() }).parse(req.body);
    return tx((c) => startProbation(c, userOf(req), b));
  });
  app.post('/probations/:id/extend', async (req) => {
    const b = z.object({ extendTo: zDate, reason: zReason }).parse(req.body);
    return tx((c) => extendProbation(c, userOf(req), idParam(req), b));
  });
  app.post('/probations/:id/close', async (req) => {
    const b = z.object({ outcome: z.enum(['passed', 'not_passed', 'cancelled']), outcomeDate: zDate, note: zReason }).parse(req.body);
    return tx((c) => closeProbation(c, userOf(req), idParam(req), b));
  });

  // ------------------------------------------------------------------ staff checks
  app.get('/compliance', async (req) => {
    const qy = z.object({ location: zId.optional(), jobRole: zId.optional() }).parse(req.query);
    return complianceMatrix(db(), userOf(req), { locationId: qy.location, jobRoleId: qy.jobRole });
  });
  app.get('/compliance/setup', async (req) => { userOf(req); return complianceCatalogue(db()); });
  app.post('/compliance/types', async (req) => {
    const b = z.object({ code: z.string().nullable().optional(), name: z.string().trim().min(2).max(80), description: z.string().max(300).optional(), hasReference: z.boolean(), active: z.boolean().optional(),
      jobRoleIds: z.array(zId).max(100), reason: z.string().max(500).optional(), approveExample: z.boolean().optional() }).parse(req.body);
    return tx((c) => saveComplianceType(c, userOf(req), b.code ?? null, b));
  });
  app.get('/people/:id/compliance', async (req) => employeeCompliance(db(), userOf(req), idParam(req)));
  app.post('/compliance/records', async (req) => {
    const b = z.object({ employeeId: zId, typeCode: z.string().min(1), checkedOn: zDate, expiresOn: zDate.nullable().optional(), reviewDue: zDate.nullable().optional(),
      reference: z.string().max(100).optional(), hrNotes: z.string().max(1000).optional(), outcome: z.enum(['satisfactory', 'pending', 'needs_hr_review']), document: zFile.nullable().optional() }).parse(req.body);
    return tx((c) => recordCheck(c, userOf(req), b));
  });
  app.post('/compliance/records/:id/withdraw', async (req) => {
    const b = z.object({ reason: zReason }).parse(req.body);
    return tx((c) => withdrawCheck(c, userOf(req), idParam(req), b.reason));
  });

  // ------------------------------------------------------------------ policies
  app.get('/policies', async (req) => policyList(db(), userOf(req)));
  app.get('/policies/:id', async (req) => {
    const qy = z.object({ location: zId.optional() }).parse(req.query);
    return policyDetail(db(), userOf(req), idParam(req), { locationId: qy.location });
  });
  app.post('/policies', async (req) => {
    const b = z.object({ id: zId.nullable().optional(), title: z.string().trim().min(3).max(120), category: z.string().max(60).optional(), jobRoleIds: z.array(zId).max(100), active: z.boolean().optional(), approveExample: z.boolean().optional() }).parse(req.body);
    return tx((c) => savePolicy(c, userOf(req), b.id ?? null, b));
  });
  app.post('/policies/:id/versions', async (req) => {
    const b = z.object({ versionLabel: z.string().trim().min(1).max(20), effectiveDate: zDate, body: z.string().max(50000).optional(), document: zFile.nullable().optional(),
      changeSummary: z.string().max(500).optional(), requiresSignoff: z.boolean(), signoffDue: zDate.nullable().optional(), publish: z.boolean() }).parse(req.body);
    return tx((c) => addPolicyVersion(c, userOf(req), idParam(req), b));
  });
  app.post('/policy-versions/:id/publish', async (req) => tx((c) => publishVersion(c, userOf(req), idParam(req))));
  app.get('/policy-versions/:id/document', async (req, reply) => {
    const f = await openPolicyDocument(db(), userOf(req), idParam(req));
    reply.header('Content-Type', f.mime);
    reply.header('Content-Disposition', `inline; filename="${f.fileName.replace(/"/g, '')}"`);
    return reply.send(f.content);
  });

  // ------------------------------------------------------------------ recruitment and new starters
  app.get('/recruitment/vacancies', async (req) => {
    const qy = z.object({ location: zId.optional(), status: z.enum(['draft', 'open', 'on_hold', 'closed', 'filled']).optional() }).parse(req.query);
    return listVacancies(db(), userOf(req), { locationId: qy.location, status: qy.status });
  });
  app.get('/recruitment/vacancies/:id', async (req) => vacancyDetail(db(), userOf(req), idParam(req)));
  app.post('/recruitment/vacancies', async (req) => {
    const b = z.object({ id: zId.nullable().optional(), title: z.string().trim().min(3).max(120), jobRoleId: zId, locationId: zId, contractType: z.enum(['contracted', 'bank']), minutesWeek: z.number().int().min(0).max(4800).nullable().optional(),
      positions: z.number().int().min(1).max(50), status: z.enum(['draft', 'open', 'on_hold', 'closed', 'filled']), closesOn: zDate.nullable().optional(), notes: z.string().max(1000).optional() }).parse(req.body);
    return tx((c) => saveVacancy(c, userOf(req), b.id ?? null, b));
  });
  app.post('/recruitment/vacancies/:id/candidates', async (req) => {
    const b = z.object({ firstName: z.string().trim().min(1).max(80), lastName: z.string().trim().min(1).max(80), email: z.string().trim().email().max(200), phone: z.string().max(30).optional(), source: z.string().max(100).optional() }).parse(req.body);
    return tx((c) => addCandidate(c, userOf(req), idParam(req), b));
  });
  app.get('/recruitment/candidates/:id', async (req) => candidateDetail(db(), userOf(req), idParam(req)));
  app.post('/recruitment/candidates/:id/stage', async (req) => {
    const b = z.object({ stage: z.enum(STAGES), note: z.string().max(500).optional(), interviewAt: z.string().datetime({ offset: true }).nullable().optional() }).parse(req.body);
    return tx((c) => moveCandidate(c, userOf(req), idParam(req), b));
  });
  app.post('/recruitment/candidates/:id/notes', async (req) => {
    const b = z.object({ note: z.string().trim().min(1).max(1000) }).parse(req.body);
    return tx((c) => addCandidateNote(c, userOf(req), idParam(req), b.note));
  });
  app.post('/recruitment/candidates/:id/start', async (req) => {
    const b = z.object({ startDate: zDate, contractedMinutesWeek: z.number().int().min(0).max(4800).optional(), phone: z.string().max(30).nullable().optional() }).parse(req.body);
    return tx((c) => createStarter(c, userOf(req), idParam(req), b));
  });
  app.get('/recruitment/new-starters', async (req) => newStarters(db(), userOf(req)));
  app.get('/people/:id/onboarding', async (req) => onboardingFor(db(), userOf(req), idParam(req)));
  app.post('/onboarding-tasks/:id', async (req) => {
    const b = z.object({ status: z.enum(['open', 'done', 'not_needed']), note: z.string().max(500).optional() }).parse(req.body);
    return tx((c) => setOnboardingTask(c, userOf(req), idParam(req), b));
  });
}
