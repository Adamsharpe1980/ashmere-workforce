/**
 * Probation, supervision and appraisals, with agreed actions.
 *
 * No Ashmere policy is assumed: the probation end date and the date the next supervision or appraisal is due are
 * entered by the person recording them. "Due soon" uses the example setting reviews.due_soon_days.
 * The summary of a meeting is shared with the employee once it is marked as shared; private notes are only ever
 * returned to people with review.view on that employee, never to the Staff App.
 */
import type pg from 'pg';
import type { Db } from '../db/pool.ts';
import { one, q } from '../db/pool.ts';
import { can, HttpError, scopeFor, type CurrentUser } from '../auth/permissions.ts';
import { audit } from '../lib/audit.ts';
import { now } from '../lib/clock.ts';
import { loadSettings } from '../lib/settings.ts';
import { addDays, londonDate } from '../lib/time.ts';
import { notifyEmployee, notifyUser } from '../lib/notify.ts';
import { canOnEmployee, requireOnEmployee } from '../people/access.ts';

export type ReviewKind = 'supervision' | 'appraisal' | 'probation_review';
export const KIND_LABEL: Record<ReviewKind, string> = { supervision: 'Supervision', appraisal: 'Appraisal', probation_review: 'Probation review' };
export type DueState = 'overdue' | 'due_soon' | 'scheduled' | 'not_set';

/** Pure: how a "next due" date compares with today. */
export function dueState(nextDue: string | null | undefined, today: string, soonDays: number): DueState {
  if (!nextDue) return 'not_set';
  if (nextDue < today) return 'overdue';
  if (nextDue <= addDays(today, soonDays)) return 'due_soon';
  return 'scheduled';
}

/** Pure: the effective end of a probation, taking an extension into account. */
export function probationEnd(p: { planned_end_date: string; extended_to: string | null }) {
  return p.extended_to ?? p.planned_end_date;
}

function scopeOf(u: CurrentUser, perm: string) {
  const s = scopeFor(u, perm);
  if (s !== 'all' && !s.length) throw new HttpError(403, 'You do not have permission to do this.');
  return s === 'all' ? null : s;
}

// ---------------------------------------------------------------------------------------------- overview

export async function reviewOverview(db: Db, u: CurrentUser, input: { locationId?: number | null }) {
  const scope = scopeOf(u, 'review.view');
  if (input.locationId && !can(u, 'review.view', input.locationId)) throw new HttpError(403, 'You do not have permission to do this.');
  const s = await loadSettings(db);
  const today = londonDate(now());
  const rows = await q(db, `SELECT e.id, e.first_name || ' ' || e.last_name AS name, jr.name AS job_title, bl.name AS base_home, e.base_location_id, e.start_date,
      (SELECT row_to_json(x) FROM (SELECT meeting_date, next_due FROM people_review WHERE employee_id=e.id AND kind='supervision' ORDER BY meeting_date DESC, id DESC LIMIT 1) x) AS supervision,
      (SELECT row_to_json(x) FROM (SELECT meeting_date, next_due FROM people_review WHERE employee_id=e.id AND kind='appraisal' ORDER BY meeting_date DESC, id DESC LIMIT 1) x) AS appraisal,
      (SELECT row_to_json(x) FROM (SELECT id, start_date, planned_end_date, extended_to FROM probation WHERE employee_id=e.id AND status='in_progress') x) AS probation,
      (SELECT count(*)::int FROM agreed_action a WHERE a.employee_id=e.id AND a.status='open') AS open_actions,
      (SELECT count(*)::int FROM agreed_action a WHERE a.employee_id=e.id AND a.status='open' AND a.due_date < $3) AS overdue_actions
    FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN location bl ON bl.id=e.base_location_id
    WHERE e.employment_status='active' AND ($1::int[] IS NULL OR e.base_location_id = ANY($1)) AND ($2::int IS NULL OR e.base_location_id=$2)
    ORDER BY bl.sort_order, e.last_name, e.first_name`, [scope, input.locationId ?? null, today]);
  const out = rows.map((r) => {
    const probEnd = r.probation ? probationEnd(r.probation) : null;
    return {
      id: r.id, name: r.name, jobTitle: r.job_title, baseHome: r.base_home, startDate: r.start_date,
      supervision: { last: r.supervision?.meeting_date ?? null, nextDue: r.supervision?.next_due ?? null, state: dueState(r.supervision?.next_due, today, s.reviewsDueSoonDays) },
      appraisal: { last: r.appraisal?.meeting_date ?? null, nextDue: r.appraisal?.next_due ?? null, state: dueState(r.appraisal?.next_due, today, s.reviewsDueSoonDays) },
      probation: r.probation ? { id: r.probation.id, startDate: r.probation.start_date, endDate: probEnd, extended: !!r.probation.extended_to, state: dueState(probEnd, today, s.reviewsDueSoonDays) } : null,
      openActions: r.open_actions, overdueActions: r.overdue_actions,
    };
  });
  const count = (k: 'supervision' | 'appraisal', st: DueState) => out.filter((r) => r[k].state === st).length;
  return {
    today, dueSoonDays: s.reviewsDueSoonDays,
    summary: {
      people: out.length,
      supervisionOverdue: count('supervision', 'overdue'), supervisionDueSoon: count('supervision', 'due_soon'), supervisionNotSet: count('supervision', 'not_set'),
      appraisalOverdue: count('appraisal', 'overdue'), appraisalDueSoon: count('appraisal', 'due_soon'), appraisalNotSet: count('appraisal', 'not_set'),
      onProbation: out.filter((r) => r.probation).length, probationEndingOrPast: out.filter((r) => r.probation && r.probation.state !== 'scheduled').length,
      overdueActions: out.reduce((a, r) => a + r.overdueActions, 0),
    },
    rows: out,
  };
}

// ---------------------------------------------------------------------------------------------- one employee

export async function employeeReviews(db: Db, u: CurrentUser, employeeId: number) {
  const ref = await requireOnEmployee(db, u, 'review.view', employeeId, 'any');
  const s = await loadSettings(db);
  const today = londonDate(now());
  const probations = await q(db, `SELECT * FROM probation WHERE employee_id=$1 ORDER BY start_date DESC, id DESC`, [employeeId]);
  const reviews = await q(db, `SELECT r.*, l.name AS home FROM people_review r JOIN location l ON l.id=r.location_id WHERE r.employee_id=$1 ORDER BY r.meeting_date DESC, r.id DESC`, [employeeId]);
  const confidential = canOnEmployee(u, 'review.confidential', ref);
  if (confidential && reviews.some((r) => r.hr_confidential_notes)) {
    await audit(db, u, { action: 'review.confidential_viewed', entityType: 'employee', entityId: employeeId, locationId: ref.baseLocationId, summary: `HR confidential meeting notes for ${ref.name} viewed` });
  }
  const actions = await q(db, `SELECT a.*, ua.display_name AS done_by_name FROM agreed_action a LEFT JOIN user_account ua ON ua.id=a.done_by WHERE a.employee_id=$1 ORDER BY (a.status='open') DESC, a.due_date NULLS LAST, a.id`, [employeeId]);
  const latest = (k: ReviewKind) => reviews.find((r) => r.kind === k);
  return {
    today, dueSoonDays: s.reviewsDueSoonDays,
    canManage: ref.homes.some((h) => can(u, 'review.manage', h)) && u.employeeId !== employeeId,
    canManageProbation: can(u, 'review.manage', ref.baseLocationId) && u.employeeId !== employeeId,
    isSelf: u.employeeId === employeeId,
    nextSupervision: { due: latest('supervision')?.next_due ?? null, state: dueState(latest('supervision')?.next_due, today, s.reviewsDueSoonDays) },
    nextAppraisal: { due: latest('appraisal')?.next_due ?? null, state: dueState(latest('appraisal')?.next_due, today, s.reviewsDueSoonDays) },
    probations: probations.map((p) => ({ ...p, end_date: probationEnd(p), state: p.status === 'in_progress' ? dueState(probationEnd(p), today, s.reviewsDueSoonDays) : null })),
    canConfidential: confidential,
    // HR confidential notes are removed for anyone without review.confidential, so their existence is not shown either
    reviews: reviews.map(({ hr_confidential_notes, ...r }) => ({ ...r, ...(confidential ? { hr_confidential_notes } : {}), actions: actions.filter((a) => a.review_id === r.id) })),
    actions,
  };
}

// ---------------------------------------------------------------------------------------------- probation

export async function startProbation(c: pg.PoolClient, u: CurrentUser, input: { employeeId: number; startDate: string; plannedEndDate: string; note?: string }) {
  const ref = await requireOnEmployee(c, u, 'review.manage', input.employeeId, 'base');
  if (input.employeeId === u.employeeId) throw new HttpError(403, 'Someone else must manage your own probation.');
  if (input.plannedEndDate <= input.startDate) throw new HttpError(400, 'The end date must be after the start date.');
  if (await one(c, `SELECT 1 FROM probation WHERE employee_id=$1 AND status='in_progress'`, [input.employeeId])) throw new HttpError(409, `${ref.name} already has a probation in progress.`);
  const r = await one(c, `INSERT INTO probation (employee_id, start_date, planned_end_date, created_by, outcome_note) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [input.employeeId, input.startDate, input.plannedEndDate, u.id, input.note?.trim() || null]);
  await audit(c, u, { action: 'probation.started', entityType: 'employee', entityId: input.employeeId, locationId: ref.baseLocationId, summary: `Probation recorded for ${ref.name}: ${input.startDate} to ${input.plannedEndDate}` });
  await notifyEmployee(c, input.employeeId, 'probation.started', 'Your probation', `Your probation runs from ${input.startDate} to ${input.plannedEndDate}.`, { probationId: r!.id });
  return { id: r!.id as number };
}

async function loadProbation(c: pg.PoolClient, u: CurrentUser, id: number) {
  const p = await one(c, `SELECT * FROM probation WHERE id=$1 FOR UPDATE`, [id]);
  if (!p) throw new HttpError(404, 'Probation not found.');
  const ref = await requireOnEmployee(c, u, 'review.manage', p.employee_id, 'base');
  if (p.employee_id === u.employeeId) throw new HttpError(403, 'Someone else must manage your own probation.');
  if (p.status !== 'in_progress') throw new HttpError(409, 'This probation has already been closed.');
  return { p, ref };
}

export async function extendProbation(c: pg.PoolClient, u: CurrentUser, id: number, input: { extendTo: string; reason: string }) {
  const { p, ref } = await loadProbation(c, u, id);
  if (input.extendTo <= probationEnd(p)) throw new HttpError(400, `The new end date must be after ${probationEnd(p)}.`);
  await c.query(`UPDATE probation SET extended_to=$2 WHERE id=$1`, [id, input.extendTo]);
  await audit(c, u, { action: 'probation.extended', entityType: 'employee', entityId: p.employee_id, locationId: ref.baseLocationId,
    summary: `Probation for ${ref.name} extended from ${probationEnd(p)} to ${input.extendTo}`, before: { end: probationEnd(p) }, after: { end: input.extendTo }, reason: input.reason });
  await notifyEmployee(c, p.employee_id, 'probation.extended', 'Your probation has been extended', `Your probation now ends on ${input.extendTo}.`, { probationId: id });
  return { ok: true };
}

export async function closeProbation(c: pg.PoolClient, u: CurrentUser, id: number, input: { outcome: 'passed' | 'not_passed' | 'cancelled'; outcomeDate: string; note: string }) {
  const { p, ref } = await loadProbation(c, u, id);
  if (input.outcomeDate < p.start_date) throw new HttpError(400, 'The outcome date cannot be before the probation started.');
  if (input.outcomeDate > londonDate(now())) throw new HttpError(400, 'The outcome date cannot be in the future.');
  await c.query(`UPDATE probation SET status=$2, outcome_date=$3, outcome_by=$4, outcome_by_name=$5, outcome_note=$6 WHERE id=$1`, [id, input.outcome, input.outcomeDate, u.id, u.displayName, input.note.trim()]);
  const label = { passed: 'completed successfully', not_passed: 'not passed', cancelled: 'cancelled' }[input.outcome];
  await audit(c, u, { action: `probation.${input.outcome}`, entityType: 'employee', entityId: p.employee_id, locationId: ref.baseLocationId, summary: `Probation for ${ref.name} ${label} on ${input.outcomeDate}`, reason: input.note.trim() });
  if (input.outcome !== 'cancelled') await notifyEmployee(c, p.employee_id, 'probation.closed', `Your probation: ${label}`, '', { probationId: id });
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------- meetings

export interface ActionInput { description: string; ownerKind: 'employee' | 'manager'; dueDate?: string | null }

export async function recordReview(c: pg.PoolClient, u: CurrentUser, input: { employeeId: number; kind: ReviewKind; meetingDate: string; summary: string; privateNotes?: string; hrConfidentialNotes?: string; nextDue?: string | null; share: boolean; actions?: ActionInput[] }) {
  const ref = await requireOnEmployee(c, u, 'review.manage', input.employeeId, 'any');
  if (input.employeeId === u.employeeId) throw new HttpError(403, 'Someone else must record your own meetings.');
  if (ref.status === 'left') throw new HttpError(409, `${ref.name} has left.`);
  if (input.meetingDate > londonDate(now())) throw new HttpError(400, 'The meeting date cannot be in the future.');
  if (input.nextDue && input.nextDue <= input.meetingDate) throw new HttpError(400, 'The next due date must be after the meeting.');
  if (input.share && !input.summary.trim()) throw new HttpError(400, 'Write a summary before sharing it.');
  if (input.hrConfidentialNotes?.trim() && !canOnEmployee(u, 'review.confidential', ref)) throw new HttpError(403, 'Only people with access to HR confidential notes can add them.');
  let probationId: number | null = null;
  if (input.kind === 'probation_review') {
    const p = await one(c, `SELECT id FROM probation WHERE employee_id=$1 AND status='in_progress'`, [input.employeeId]);
    if (!p) throw new HttpError(409, `${ref.name} has no probation in progress. Record the probation first.`);
    probationId = p.id;
  }
  // Recorded against the home where the manager holds the permission (the base home if they can)
  const loc = can(u, 'review.manage', ref.baseLocationId) ? ref.baseLocationId : ref.homes.find((h) => can(u, 'review.manage', h))!;
  const r = await one(c, `INSERT INTO people_review (employee_id, kind, probation_id, location_id, meeting_date, conducted_by, conducted_by_name, summary, private_notes, hr_confidential_notes, next_due, shared_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [input.employeeId, input.kind, probationId, loc, input.meetingDate, u.id, u.displayName, input.summary.trim(), input.privateNotes?.trim() ?? '', input.hrConfidentialNotes?.trim() ?? '', input.nextDue || null, input.share ? now() : null]);
  for (const a of input.actions ?? []) {
    if (!a.description.trim()) continue;
    await c.query(`INSERT INTO agreed_action (employee_id, review_id, description, owner_kind, due_date, created_by) VALUES ($1,$2,$3,$4,$5,$6)`, [input.employeeId, r!.id, a.description.trim(), a.ownerKind, a.dueDate || null, u.id]);
  }
  await audit(c, u, { action: 'review.recorded', entityType: 'employee', entityId: input.employeeId, locationId: loc,
    summary: `${KIND_LABEL[input.kind]} recorded for ${ref.name} on ${input.meetingDate}${input.nextDue ? `; next due ${input.nextDue}` : ''}${(input.actions ?? []).length ? `; ${(input.actions ?? []).filter((a) => a.description.trim()).length} agreed action(s)` : ''}${input.share ? '; shared with the employee' : ''}` });
  if (input.share) await notifyEmployee(c, input.employeeId, 'review.shared', `${KIND_LABEL[input.kind]} notes to read`, `From your meeting on ${input.meetingDate} with ${u.displayName}. Please read and acknowledge them.`, { reviewId: r!.id });
  return { id: r!.id as number };
}

async function loadReview(c: pg.PoolClient | Db, u: CurrentUser, id: number) {
  const r = await one(c, `SELECT * FROM people_review WHERE id=$1`, [id]);
  if (!r) throw new HttpError(404, 'Not found.');
  const ref = await requireOnEmployee(c, u, 'review.manage', r.employee_id, 'any');
  if (r.employee_id === u.employeeId) throw new HttpError(403, 'Someone else must record your own meetings.');
  return { r, ref };
}

/** Edit a meeting record. Once the employee has acknowledged it, the shared summary is fixed; private notes and the next date can still change. */
export async function updateReview(c: pg.PoolClient, u: CurrentUser, id: number, input: { summary?: string; privateNotes?: string; hrConfidentialNotes?: string; nextDue?: string | null; share?: boolean; reason?: string }) {
  const { r, ref } = await loadReview(c, u, id);
  if (input.summary !== undefined && input.summary.trim() !== r.summary && r.acknowledged_at) throw new HttpError(409, `${ref.name} has acknowledged this summary, so it cannot be changed. Add a note to the private notes or record a new meeting.`);
  if (input.summary !== undefined && input.summary.trim() !== r.summary && r.shared_at && !input.reason?.trim()) throw new HttpError(400, 'Changing a shared summary needs a reason.');
  if (input.nextDue && input.nextDue <= r.meeting_date) throw new HttpError(400, 'The next due date must be after the meeting.');
  if (input.hrConfidentialNotes !== undefined && !canOnEmployee(u, 'review.confidential', ref)) throw new HttpError(403, 'Only people with access to HR confidential notes can change them.');
  const summary = input.summary?.trim() ?? r.summary;
  if (input.share && !summary) throw new HttpError(400, 'Write a summary before sharing it.');
  const share = input.share && !r.shared_at;
  await c.query(`UPDATE people_review SET summary=$2, private_notes=$3, next_due=$4, shared_at=COALESCE(shared_at, $5), hr_confidential_notes=$6, updated_at=now() WHERE id=$1`,
    [id, summary, input.privateNotes?.trim() ?? r.private_notes, input.nextDue !== undefined ? (input.nextDue || null) : r.next_due, share ? now() : null, input.hrConfidentialNotes?.trim() ?? r.hr_confidential_notes]);
  await audit(c, u, { action: 'review.changed', entityType: 'employee', entityId: r.employee_id, locationId: r.location_id,
    summary: `${KIND_LABEL[r.kind as ReviewKind]} of ${r.meeting_date} for ${ref.name} updated${share ? ' and shared with the employee' : ''}`, before: { nextDue: r.next_due }, after: { nextDue: input.nextDue !== undefined ? input.nextDue : r.next_due }, reason: input.reason?.trim() || null });
  if (share) await notifyEmployee(c, r.employee_id, 'review.shared', `${KIND_LABEL[r.kind as ReviewKind]} notes to read`, `From your meeting on ${r.meeting_date} with ${r.conducted_by_name}. Please read and acknowledge them.`, { reviewId: id });
  return { ok: true };
}

export async function addAction(c: pg.PoolClient, u: CurrentUser, input: { employeeId: number; reviewId?: number | null } & ActionInput) {
  const ref = await requireOnEmployee(c, u, 'review.manage', input.employeeId, 'any');
  if (input.employeeId === u.employeeId) throw new HttpError(403, 'Someone else must agree your actions.');
  if (input.reviewId && !await one(c, `SELECT 1 FROM people_review WHERE id=$1 AND employee_id=$2`, [input.reviewId, input.employeeId])) throw new HttpError(404, 'Not found.');
  const r = await one(c, `INSERT INTO agreed_action (employee_id, review_id, description, owner_kind, due_date, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [input.employeeId, input.reviewId ?? null, input.description.trim(), input.ownerKind, input.dueDate || null, u.id]);
  await audit(c, u, { action: 'review.action_added', entityType: 'employee', entityId: input.employeeId, locationId: ref.baseLocationId, summary: `Action agreed with ${ref.name}: ${input.description.trim()}${input.dueDate ? ` (by ${input.dueDate})` : ''}` });
  if (input.ownerKind === 'employee') await notifyEmployee(c, input.employeeId, 'review.action', 'New agreed action', input.description.trim(), { actionId: r!.id });
  return { id: r!.id as number };
}

/** Close an action. Staff may mark their own employee-owned actions done; managers can mark any done or cancel it. */
export async function setActionStatus(c: pg.PoolClient, u: CurrentUser, id: number, input: { status: 'done' | 'cancelled' | 'open'; note?: string }, self = false) {
  const a = await one(c, `SELECT * FROM agreed_action WHERE id=$1 FOR UPDATE`, [id]);
  if (!a) throw new HttpError(404, 'Not found.');
  if (self) {
    if (a.employee_id !== u.employeeId || a.owner_kind !== 'employee') throw new HttpError(404, 'Not found.');
    if (input.status !== 'done' || a.status !== 'open') throw new HttpError(409, 'This action is not open.');
  } else {
    await requireOnEmployee(c, u, 'review.manage', a.employee_id, 'any');
    if (a.employee_id === u.employeeId) throw new HttpError(403, 'Someone else must manage your actions.');
    if (input.status === 'cancelled' && !input.note?.trim()) throw new HttpError(400, 'Say why the action is cancelled.');
  }
  await c.query(`UPDATE agreed_action SET status=$2, done_at=CASE WHEN $2='open' THEN NULL ELSE now() END, done_by=CASE WHEN $2='open' THEN NULL ELSE $3::int END WHERE id=$1`, [id, input.status, u.id]);
  await audit(c, u, { action: `review.action_${input.status}`, entityType: 'employee', entityId: a.employee_id, summary: `Agreed action "${a.description}" marked ${input.status}${self ? ' by the employee' : ''}`, reason: input.note?.trim() || null });
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------- Staff App

/** The employee's own view: shared meetings only, never private notes. */
export async function myReviews(db: Db, employeeId: number) {
  const reviews = await q(db, `SELECT r.id, r.kind, r.meeting_date, r.conducted_by_name, r.summary, r.next_due, r.shared_at, r.acknowledged_at, r.employee_comment
      FROM people_review r WHERE r.employee_id=$1 AND r.shared_at IS NOT NULL ORDER BY r.meeting_date DESC, r.id DESC`, [employeeId]);
  const actions = await q(db, `SELECT a.id, a.review_id, a.description, a.owner_kind, a.due_date, a.status, a.done_at FROM agreed_action a
      LEFT JOIN people_review r ON r.id=a.review_id WHERE a.employee_id=$1 AND a.status <> 'cancelled' AND (a.review_id IS NULL OR r.shared_at IS NOT NULL) ORDER BY (a.status='open') DESC, a.due_date NULLS LAST, a.id`, [employeeId]);
  const probation = await one(db, `SELECT start_date, planned_end_date, extended_to, status, outcome_date FROM probation WHERE employee_id=$1 ORDER BY start_date DESC, id DESC LIMIT 1`, [employeeId]);
  return {
    probation: probation ? { startDate: probation.start_date, endDate: probationEnd(probation), extended: !!probation.extended_to, status: probation.status, outcomeDate: probation.outcome_date } : null,
    reviews: reviews.map((r) => ({ ...r, actions: actions.filter((a) => a.review_id === r.id) })),
    actions,
    toAcknowledge: reviews.filter((r) => !r.acknowledged_at).length,
  };
}

export async function acknowledgeReview(c: pg.PoolClient, u: CurrentUser & { employeeId: number }, id: number, comment?: string) {
  const r = await one(c, `SELECT * FROM people_review WHERE id=$1 AND employee_id=$2 AND shared_at IS NOT NULL FOR UPDATE`, [id, u.employeeId]);
  if (!r) throw new HttpError(404, 'Not found.');
  if (r.acknowledged_at) throw new HttpError(409, 'You have already acknowledged this.');
  await c.query(`UPDATE people_review SET acknowledged_at=now(), employee_comment=$2 WHERE id=$1`, [id, comment?.trim() || null]);
  await audit(c, u, { action: 'review.acknowledged', entityType: 'employee', entityId: u.employeeId, locationId: r.location_id, summary: `${KIND_LABEL[r.kind as ReviewKind]} of ${r.meeting_date} acknowledged by the employee${comment?.trim() ? ' with a comment' : ''}` });
  await notifyUser(c, r.conducted_by, 'review.acknowledged', `${u.displayName} acknowledged their ${KIND_LABEL[r.kind as ReviewKind].toLowerCase()} notes`, comment?.trim() ?? '', { reviewId: id, employeeId: u.employeeId });
  return { ok: true };
}
