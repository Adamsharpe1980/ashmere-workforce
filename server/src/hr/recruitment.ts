/**
 * Recruitment and new starters.
 *
 * Vacancies belong to a home. Candidates move through stages (applied, shortlisted, interview, offered, accepted),
 * each change kept as an event. An accepted candidate becomes a new employee record through the normal
 * employee-creation path (so the fictional-data guard, employee numbers and history all apply), and a new starter
 * checklist is created from the template. Checklist items for staff checks, Staff App sign-in and policy sign-off
 * are worked out from the records themselves; the others are ticked by hand. The stages and the checklist are
 * examples until Ashmere confirms its recruitment process.
 */
import type pg from 'pg';
import type { Db } from '../db/pool.ts';
import { one, q } from '../db/pool.ts';
import { can, HttpError, requirePerm, scopeFor, type CurrentUser } from '../auth/permissions.ts';
import { audit } from '../lib/audit.ts';
import { now } from '../lib/clock.ts';
import { londonDate } from '../lib/time.ts';
import { notifyPermissionHolders } from '../lib/notify.ts';
import { assertFictionalEmail, assertFictionalPhone } from '../people/fictional.ts';
import { createEmployee } from '../people/records.ts';
import { canOnEmployee, requireOnEmployee } from '../people/access.ts';
import { complianceState, GAP_STATES } from './compliance.ts';
import { policiesOutstanding } from './policies.ts';

export const STAGES = ['applied', 'shortlisted', 'interview', 'offered', 'accepted', 'started', 'rejected', 'withdrawn'] as const;
export type Stage = typeof STAGES[number];
export const STAGE_LABEL: Record<Stage, string> = { applied: 'Applied', shortlisted: 'Shortlisted', interview: 'Interview', offered: 'Offered', accepted: 'Accepted', started: 'New starter record created', rejected: 'Not progressed', withdrawn: 'Withdrawn' };
/** Stages that can be moved to by hand from each stage. "started" is reached only by creating the employee record. */
const NEXT: Record<Stage, Stage[]> = {
  applied: ['shortlisted', 'interview', 'rejected', 'withdrawn'],
  shortlisted: ['interview', 'offered', 'rejected', 'withdrawn', 'applied'],
  interview: ['offered', 'rejected', 'withdrawn', 'shortlisted'],
  offered: ['accepted', 'rejected', 'withdrawn', 'interview'],
  accepted: ['withdrawn', 'offered'],
  started: [],
  rejected: ['applied', 'shortlisted'],
  withdrawn: ['applied'],
};
export function allowedNext(stage: Stage) { return NEXT[stage]; }

function scopeOf(u: CurrentUser, perm: string) {
  const s = scopeFor(u, perm);
  if (s !== 'all' && !s.length) throw new HttpError(403, 'You do not have permission to do this.');
  return s === 'all' ? null : s;
}

// ---------------------------------------------------------------------------------------------- vacancies

export async function listVacancies(db: Db, u: CurrentUser, input: { locationId?: number | null; status?: string | null }) {
  const scope = scopeOf(u, 'recruitment.view');
  if (input.locationId && !can(u, 'recruitment.view', input.locationId)) throw new HttpError(403, 'You do not have permission to do this.');
  const rows = await q(db, `SELECT v.*, jr.name AS job_role, l.name AS home,
      (SELECT json_object_agg(stage, n) FROM (SELECT stage, count(*)::int AS n FROM candidate c WHERE c.vacancy_id=v.id GROUP BY stage) x) AS stages
      FROM vacancy v JOIN job_role jr ON jr.id=v.job_role_id JOIN location l ON l.id=v.location_id
      WHERE ($1::int[] IS NULL OR v.location_id = ANY($1)) AND ($2::int IS NULL OR v.location_id=$2) AND ($3::text IS NULL OR v.status=$3)
      ORDER BY (v.status IN ('open','draft','on_hold')) DESC, l.sort_order, v.created_at DESC`, [scope, input.locationId ?? null, input.status ?? null]);
  return { vacancies: rows.map((r) => ({ ...r, stages: r.stages ?? {} })), canManage: scope === null ? can(u, 'recruitment.manage') : (scope.some((l) => can(u, 'recruitment.manage', l))) };
}

async function loadVacancy(db: Db, u: CurrentUser, id: number, perm: 'recruitment.view' | 'recruitment.manage') {
  const v = await one(db, `SELECT v.*, jr.name AS job_role, l.name AS home FROM vacancy v JOIN job_role jr ON jr.id=v.job_role_id JOIN location l ON l.id=v.location_id WHERE v.id=$1`, [id]);
  if (!v || !can(u, 'recruitment.view', v.location_id)) throw new HttpError(404, 'Vacancy not found.');
  if (perm === 'recruitment.manage') requirePerm(u, 'recruitment.manage', v.location_id);
  return v;
}

/** Candidates' contact details are only for people who manage recruitment at that home; viewers see names and stages. */
function maskCandidate(c: any, manage: boolean) {
  return manage ? { ...c, contactHidden: false } : { ...c, email: '', phone: '', contactHidden: true };
}

export async function vacancyDetail(db: Db, u: CurrentUser, id: number) {
  const v = await loadVacancy(db, u, id, 'recruitment.view');
  const manage = can(u, 'recruitment.manage', v.location_id);
  const candidates = await q(db, `SELECT c.*, e.employee_no FROM candidate c LEFT JOIN employee e ON e.id=c.employee_id WHERE c.vacancy_id=$1
      ORDER BY array_position(ARRAY['offered','accepted','interview','shortlisted','applied','started','rejected','withdrawn'], c.stage), c.created_at`, [id]);
  return { vacancy: v, candidates: candidates.map((c) => ({ ...maskCandidate(c, manage), next: allowedNext(c.stage) })), canManage: manage,
    canCreateEmployee: can(u, 'employee.manage', v.location_id) && can(u, 'recruitment.manage', v.location_id) };
}

export async function saveVacancy(c: pg.PoolClient, u: CurrentUser, id: number | null, input: { title: string; jobRoleId: number; locationId: number; contractType: 'contracted' | 'bank'; minutesWeek?: number | null;
  positions: number; status: 'draft' | 'open' | 'on_hold' | 'closed' | 'filled'; closesOn?: string | null; notes?: string }) {
  requirePerm(u, 'recruitment.manage', input.locationId);
  if (!await one(c, `SELECT 1 FROM location WHERE id=$1 AND kind='home'`, [input.locationId])) throw new HttpError(400, 'Choose one of the homes.');
  if (!await one(c, `SELECT 1 FROM job_role WHERE id=$1`, [input.jobRoleId])) throw new HttpError(400, 'Choose a job role.');
  if (input.contractType === 'bank' && input.minutesWeek) throw new HttpError(400, 'Bank posts have no contracted hours.');
  let vid = id;
  let before: any = null;
  if (id) {
    before = await loadVacancy(c, u, id, 'recruitment.manage');
    await c.query(`UPDATE vacancy SET title=$2, job_role_id=$3, location_id=$4, contract_type=$5, minutes_week=$6, positions=$7, status=$8, closes_on=$9, notes=$10, updated_at=now() WHERE id=$1`,
      [id, input.title.trim(), input.jobRoleId, input.locationId, input.contractType, input.minutesWeek ?? null, input.positions, input.status, input.closesOn || null, input.notes?.trim() ?? '']);
  } else {
    vid = (await one(c, `INSERT INTO vacancy (title, job_role_id, location_id, contract_type, minutes_week, positions, status, closes_on, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [input.title.trim(), input.jobRoleId, input.locationId, input.contractType, input.minutesWeek ?? null, input.positions, input.status, input.closesOn || null, input.notes?.trim() ?? '', u.id]))!.id;
  }
  await audit(c, u, { action: id ? 'vacancy.changed' : 'vacancy.added', entityType: 'vacancy', entityId: vid, locationId: input.locationId,
    summary: `Vacancy "${input.title.trim()}" ${id ? 'changed' : 'added'} (${input.status.replace('_', ' ')})`, before: before ? { status: before.status, positions: before.positions } : null, after: { status: input.status, positions: input.positions } });
  return { id: vid as number };
}

// ---------------------------------------------------------------------------------------------- candidates

async function loadCandidate(c: pg.PoolClient | Db, u: CurrentUser, id: number, lock = false) {
  const cand = await one(c, `SELECT * FROM candidate WHERE id=$1 ${lock ? 'FOR UPDATE' : ''}`, [id]);
  if (!cand) throw new HttpError(404, 'Candidate not found.');
  const v = await loadVacancy(c, u, cand.vacancy_id, 'recruitment.manage');
  return { cand, v };
}

export async function addCandidate(c: pg.PoolClient, u: CurrentUser, vacancyId: number, input: { firstName: string; lastName: string; email: string; phone?: string; source?: string }) {
  const v = await loadVacancy(c, u, vacancyId, 'recruitment.manage');
  if (!['open', 'draft', 'on_hold'].includes(v.status)) throw new HttpError(409, 'This vacancy is closed.');
  assertFictionalEmail(input.email, 'Email');
  assertFictionalPhone(input.phone, 'Phone');
  const email = input.email.trim().toLowerCase();
  if (await one(c, `SELECT 1 FROM candidate WHERE vacancy_id=$1 AND lower(email)=$2`, [vacancyId, email])) throw new HttpError(409, 'This person has already applied for this vacancy.');
  const r = await one(c, `INSERT INTO candidate (vacancy_id, first_name, last_name, email, phone, source, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [vacancyId, input.firstName.trim(), input.lastName.trim(), email, input.phone?.trim() ?? '', input.source?.trim() ?? '', u.id]);
  await c.query(`INSERT INTO candidate_event (candidate_id, kind, to_stage, detail, by_user, by_name) VALUES ($1,'stage','applied',$2,$3,$4)`, [r!.id, input.source?.trim() ? `Source: ${input.source.trim()}` : '', u.id, u.displayName]);
  await audit(c, u, { action: 'candidate.added', entityType: 'vacancy', entityId: vacancyId, locationId: v.location_id, summary: `Candidate ${input.firstName.trim()} ${input.lastName.trim()} added to "${v.title}"` });
  return { id: r!.id as number };
}

export async function candidateDetail(db: Db, u: CurrentUser, id: number) {
  const cand = await one(db, `SELECT c.*, e.employee_no FROM candidate c LEFT JOIN employee e ON e.id=c.employee_id WHERE c.id=$1`, [id]);
  if (!cand) throw new HttpError(404, 'Candidate not found.');
  const v = await loadVacancy(db, u, cand.vacancy_id, 'recruitment.view');
  const events = await q(db, `SELECT * FROM candidate_event WHERE candidate_id=$1 ORDER BY at DESC, id DESC`, [id]);
  return { candidate: { ...maskCandidate(cand, can(u, 'recruitment.manage', v.location_id)), next: allowedNext(cand.stage) }, vacancy: v, events, canManage: can(u, 'recruitment.manage', v.location_id),
    canCreateEmployee: cand.stage === 'accepted' && !cand.employee_id && can(u, 'employee.manage', v.location_id) && can(u, 'recruitment.manage', v.location_id) };
}

export async function moveCandidate(c: pg.PoolClient, u: CurrentUser, id: number, input: { stage: Stage; note?: string; interviewAt?: string | null }) {
  const { cand, v } = await loadCandidate(c, u, id, true);
  if (!allowedNext(cand.stage).includes(input.stage)) throw new HttpError(409, `A candidate at "${STAGE_LABEL[cand.stage as Stage]}" cannot move to "${STAGE_LABEL[input.stage]}".`);
  if (['rejected', 'withdrawn'].includes(input.stage) && !input.note?.trim()) throw new HttpError(400, 'Add a short note on why.');
  if (input.stage === 'interview' && !input.interviewAt && !cand.interview_at) throw new HttpError(400, 'Enter the interview date and time.');
  await c.query(`UPDATE candidate SET stage=$2, interview_at=COALESCE($3, interview_at), updated_at=now() WHERE id=$1`, [id, input.stage, input.interviewAt ?? null]);
  await c.query(`INSERT INTO candidate_event (candidate_id, kind, from_stage, to_stage, detail, by_user, by_name) VALUES ($1,'stage',$2,$3,$4,$5,$6)`,
    [id, cand.stage, input.stage, [input.interviewAt ? `Interview ${input.interviewAt}` : '', input.note?.trim() ?? ''].filter(Boolean).join('. '), u.id, u.displayName]);
  await audit(c, u, { action: 'candidate.stage', entityType: 'vacancy', entityId: v.id, locationId: v.location_id,
    summary: `${cand.first_name} ${cand.last_name} (${v.title}): ${STAGE_LABEL[cand.stage as Stage]} → ${STAGE_LABEL[input.stage]}`, reason: input.note?.trim() || null });
  return { ok: true };
}

export async function addCandidateNote(c: pg.PoolClient, u: CurrentUser, id: number, note: string) {
  await loadCandidate(c, u, id);
  await c.query(`INSERT INTO candidate_event (candidate_id, kind, detail, by_user, by_name) VALUES ($1,'note',$2,$3,$4)`, [id, note.trim(), u.id, u.displayName]);
  return { ok: true };
}

/** Accepted candidate → employee record (normal creation rules) + new starter checklist. */
export async function createStarter(c: pg.PoolClient, u: CurrentUser, candidateId: number, input: { startDate: string; contractedMinutesWeek?: number; phone?: string | null }) {
  const { cand, v } = await loadCandidate(c, u, candidateId, true);
  if (cand.stage !== 'accepted') throw new HttpError(409, 'Only a candidate who has accepted an offer can be set up as a new starter.');
  if (cand.employee_id) throw new HttpError(409, 'A record has already been created.');
  if (input.startDate < londonDate(now())) throw new HttpError(400, 'The start date cannot be in the past.');
  const minutes = v.contract_type === 'bank' ? 0 : (input.contractedMinutesWeek ?? v.minutes_week ?? 0);
  const e = await createEmployee(c, u, { firstName: cand.first_name, lastName: cand.last_name, email: cand.email, phone: input.phone ?? (cand.phone || null), baseLocationId: v.location_id, jobRoleId: v.job_role_id,
    contractType: v.contract_type, contractedMinutesWeek: minutes, startDate: input.startDate });
  await c.query(`UPDATE candidate SET stage='started', employee_id=$2, updated_at=now() WHERE id=$1`, [candidateId, e.id]);
  await c.query(`INSERT INTO candidate_event (candidate_id, kind, from_stage, to_stage, detail, by_user, by_name) VALUES ($1,'stage','accepted','started',$2,$3,$4)`, [candidateId, `Employee record ${e.employeeNo} created, starting ${input.startDate}`, u.id, u.displayName]);
  await createOnboarding(c, e.id);
  const filled = await one(c, `SELECT count(*)::int AS n FROM candidate WHERE vacancy_id=$1 AND stage='started'`, [v.id]);
  if (filled!.n >= v.positions && v.status === 'open') await c.query(`UPDATE vacancy SET status='filled', updated_at=now() WHERE id=$1`, [v.id]);
  await audit(c, u, { action: 'candidate.started', entityType: 'employee', entityId: e.id, locationId: v.location_id, summary: `New starter record created for ${cand.first_name} ${cand.last_name} from vacancy "${v.title}", starting ${input.startDate}` });
  await notifyPermissionHolders(c, 'employee.manage', v.location_id, 'onboarding.new', `New starter: ${cand.first_name} ${cand.last_name}`, `${v.job_role}, starting ${input.startDate}. The new starter checklist is on their record.`, { employeeId: e.id }, { homeScopedOnly: true });
  return { employeeId: e.id, employeeNo: e.employeeNo };
}

// ---------------------------------------------------------------------------------------------- new starter checklist

export async function createOnboarding(c: pg.PoolClient | Db, employeeId: number) {
  if (await one(c, `SELECT 1 FROM onboarding_task WHERE employee_id=$1`, [employeeId])) return;
  await c.query(`INSERT INTO onboarding_task (employee_id, template_id, label, kind, ref, before_first_shift)
      SELECT $1, id, label, kind, ref, before_first_shift FROM onboarding_template_item WHERE active ORDER BY sort_order`, [employeeId]);
}

/** Pure: is a derived checklist item satisfied? */
export function derivedDone(kind: string, facts: { complianceState?: string | null; hasSignIn?: boolean; policiesToSign?: number }) {
  if (kind === 'compliance') return facts.complianceState != null && !GAP_STATES.includes(facts.complianceState as any);
  if (kind === 'sign_in') return !!facts.hasSignIn;
  if (kind === 'policies') return facts.policiesToSign === 0;
  return null;
}

export type Readiness = 'ready' | 'awaiting_checks' | 'onboarding_outstanding';
export const READINESS_LABEL: Record<Readiness, string> = { ready: 'Ready for first shift', awaiting_checks: 'Awaiting checks', onboarding_outstanding: 'Onboarding outstanding' };

/**
 * Pure: is a new starter ready for their first shift? Uses only what Ashmere has set up: the staff checks their role
 * needs, and checklist items marked "before the first shift". Awaiting checks wins over other outstanding items.
 */
export function readiness(input: { missingChecks: string[]; openBeforeFirstShift: { kind: string; label: string }[] }): Readiness {
  if (input.missingChecks.length || input.openBeforeFirstShift.some((t) => t.kind === 'compliance')) return 'awaiting_checks';
  if (input.openBeforeFirstShift.length) return 'onboarding_outstanding';
  return 'ready';
}

export async function onboardingFor(db: Db, u: CurrentUser, employeeId: number) {
  const ref = await requireOnEmployee(db, u, 'employee.view', employeeId, 'any');
  const tasks = await q(db, `SELECT * FROM onboarding_task WHERE employee_id=$1 ORDER BY before_first_shift DESC, id`, [employeeId]);
  if (!tasks.length) return { tasks: [], canEdit: false, outstandingBeforeFirstShift: 0, readiness: null };
  const today = londonDate(now());
  const recs = await q(db, `SELECT type_code, outcome, expires_on, review_due, checked_on FROM compliance_record WHERE employee_id=$1 AND status='current'`, [employeeId]);
  const acct = await one(db, `SELECT is_active, must_set_password, last_login_at FROM user_account WHERE employee_id=$1`, [employeeId]);
  const toSign = await policiesOutstanding(db, employeeId);
  const out = tasks.map((t) => {
    const derived = derivedDone(t.kind, {
      complianceState: t.kind === 'compliance' ? complianceState(recs.find((r) => r.type_code === t.ref), today, 0) : null,
      hasSignIn: !!(acct?.is_active && !acct.must_set_password),
      policiesToSign: toSign,
    });
    const status = t.status === 'not_needed' ? 'not_needed' : derived === null ? t.status : derived ? 'done' : 'open';
    return { id: t.id, label: t.label, kind: t.kind, beforeFirstShift: t.before_first_shift, status, automatic: derived !== null, doneBy: derived === null ? t.done_by_name : null, doneAt: derived === null ? t.done_at : null, note: t.note };
  });
  const reqd = await q(db, `SELECT t.code, t.name FROM compliance_requirement r JOIN compliance_type t ON t.code=r.type_code AND t.active JOIN employee e ON e.job_role_id=r.job_role_id
      WHERE e.id=$1 AND r.ended_at IS NULL ORDER BY t.sort_order`, [employeeId]);
  const missingChecks = reqd.filter((t) => GAP_STATES.includes(complianceState(recs.find((r) => r.type_code === t.code), today, 0))).map((t) => t.name as string);
  const openBefore = out.filter((t) => t.beforeFirstShift && t.status === 'open');
  const status = readiness({ missingChecks, openBeforeFirstShift: openBefore });
  const emp = await one(db, `SELECT start_date FROM employee WHERE id=$1`, [employeeId]);
  return {
    tasks: out, canEdit: (canOnEmployee(u, 'employee.manage', ref, 'base') || canOnEmployee(u, 'recruitment.manage', ref, 'base')) && u.employeeId !== employeeId,
    outstandingBeforeFirstShift: openBefore.length,
    readiness: { status, label: READINESS_LABEL[status], startDate: emp?.start_date ?? null, missingChecks, outstandingItems: openBefore.filter((t) => t.kind !== 'compliance').map((t) => t.label),
      otherOpen: out.filter((t) => !t.beforeFirstShift && t.status === 'open').length },
  };
}

export async function setOnboardingTask(c: pg.PoolClient, u: CurrentUser, id: number, input: { status: 'open' | 'done' | 'not_needed'; note?: string }) {
  const t = await one(c, `SELECT * FROM onboarding_task WHERE id=$1 FOR UPDATE`, [id]);
  if (!t) throw new HttpError(404, 'Not found.');
  // HR (employee.manage) or the home's recruiting manager (recruitment.manage) at the base home
  const ref = await requireOnEmployee(c, u, 'employee.view', t.employee_id, 'any');
  if (!canOnEmployee(u, 'employee.manage', ref, 'base') && !canOnEmployee(u, 'recruitment.manage', ref, 'base')) throw new HttpError(403, 'You do not have permission to do this.');
  if (t.employee_id === u.employeeId) throw new HttpError(403, 'Someone else must complete your new starter checklist.');
  if (input.status === 'done' && ['compliance', 'sign_in', 'policies'].includes(t.kind)) throw new HttpError(409, 'This item ticks itself when the record is complete.');
  if (input.status === 'not_needed' && !input.note?.trim()) throw new HttpError(400, 'Say why it is not needed.');
  await c.query(`UPDATE onboarding_task SET status=$2, note=$3, done_by=$4, done_by_name=$5, done_at=$6 WHERE id=$1`,
    [id, input.status, input.note?.trim() ?? '', input.status === 'open' ? null : u.id, input.status === 'open' ? null : u.displayName, input.status === 'open' ? null : now()]);
  await audit(c, u, { action: 'onboarding.task', entityType: 'employee', entityId: t.employee_id, locationId: ref.baseLocationId, summary: `New starter checklist for ${ref.name}: "${t.label}" marked ${input.status.replace('_', ' ')}`, reason: input.note?.trim() || null });
  return { ok: true };
}

/** All new starters with open checklist items, for the recruitment page. */
export async function newStarters(db: Db, u: CurrentUser) {
  const scope = scopeOf(u, 'employee.view');
  const emps = await q(db, `SELECT DISTINCT e.id, e.first_name || ' ' || e.last_name AS name, e.employee_no, e.start_date, jr.name AS job_title, l.name AS home
      FROM onboarding_task t JOIN employee e ON e.id=t.employee_id JOIN job_role jr ON jr.id=e.job_role_id JOIN location l ON l.id=e.base_location_id
      WHERE e.employment_status <> 'left' AND ($1::int[] IS NULL OR e.base_location_id = ANY($1)) ORDER BY e.start_date`, [scope]);
  const out = [];
  for (const e of emps) {
    const o = await onboardingFor(db, u, e.id);
    const open = o.tasks.filter((t) => t.status === 'open').length;
    if (open || o.readiness?.status !== 'ready') out.push({ ...e, open, total: o.tasks.length, outstandingBeforeFirstShift: o.outstandingBeforeFirstShift, readiness: o.readiness });
  }
  return out;
}
