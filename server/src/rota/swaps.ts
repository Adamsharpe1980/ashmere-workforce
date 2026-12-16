import type pg from 'pg';
import type { Db } from '../db/pool.ts';
import { q, one } from '../db/pool.ts';
import { audit } from '../lib/audit.ts';
import { notifyEmployee, notifyPermissionHolders } from '../lib/notify.ts';
import { now } from '../lib/clock.ts';
import { loadSettings } from '../lib/settings.ts';
import { can, HttpError, requirePerm, type CurrentUser } from '../auth/permissions.ts';
import { runChecks, type CheckResult } from './checks.ts';
import { loadEmpCtx, loadTargetShift } from './context.ts';
import { getShift, type ShiftDto } from './service.ts';

/**
 * Swap rules (owner decision): employees swap only with someone in the same substantive job role.
 * Managers and Deputy Managers who hold the Senior cover authorisation may swap Senior shifts.
 * Every swap needs the colleague's acceptance and management approval; the rota changes only after approval.
 */
export interface SwapEvaluation {
  valid: boolean;
  reasons: string[];          // why it is not valid
  checks: { requesterOnColleagueShift: CheckResult[]; colleagueOnRequesterShift: CheckResult[] };
  warnings: CheckResult[];
}

async function employeeRole(db: Db, id: number) {
  return one(db, `SELECT e.id, e.first_name || ' ' || e.last_name AS name, e.job_role_id, jr.name AS job_title, jr.code AS role_code, jr.is_management,
      EXISTS (SELECT 1 FROM employee_authorised_role a WHERE a.employee_id=e.id AND a.role_group='SENIOR' AND a.withdrawn_at IS NULL) AS senior_cover
      FROM employee e JOIN job_role jr ON jr.id=e.job_role_id WHERE e.id=$1`, [id]);
}

export async function evaluateSwap(db: Db, requesterId: number, requesterShift: ShiftDto, colleagueId: number, colleagueShift: ShiftDto): Promise<SwapEvaluation> {
  const reasons: string[] = [];
  const r = await employeeRole(db, requesterId);
  const col = await employeeRole(db, colleagueId);
  if (!r || !col) throw new HttpError(404, 'Employee not found.');
  if (requesterId === colleagueId) reasons.push('You cannot swap with yourself.');
  if (requesterShift.employeeId !== requesterId) reasons.push('The shift you are giving is not allocated to you.');
  if (colleagueShift.employeeId !== colleagueId) reasons.push(`That shift is not allocated to ${col.name}.`);
  if (requesterShift.status !== 'published' || colleagueShift.status !== 'published') reasons.push('Only published shifts can be swapped.');
  const t = now().getTime();
  if (new Date(requesterShift.startAt).getTime() < t || new Date(colleagueShift.startAt).getTime() < t) reasons.push('Shifts that have started cannot be swapped.');

  const sameRole = r.job_role_id === col.job_role_id;
  const seniorShifts = requesterShift.roleGroup === 'SENIOR' && colleagueShift.roleGroup === 'SENIOR';
  const managementSeniorCover = seniorShifts && ((r.is_management && r.senior_cover) || (col.is_management && col.senior_cover));
  if (!sameRole && !managementSeniorCover) {
    reasons.push(`Swaps are only allowed between people with the same job role. ${r.name} is a ${r.job_title}; ${col.name} is a ${col.job_title}.`);
  }
  // Each person must be able to work the other's shift (role, home authorisation, sickness, double booking, restrictions)
  const settings = await loadSettings(db);
  const exclude = [requesterShift.id, colleagueShift.id];
  const dates = [requesterShift.date, colleagueShift.date].sort();
  const ctx = await loadEmpCtx(db, [requesterId, colleagueId], dates[0], dates[1], exclude);
  const tReq = await loadTargetShift(db, requesterShift.id);
  const tCol = await loadTargetShift(db, colleagueShift.id);
  const a = runChecks(ctx.get(requesterId)!, tCol, settings);
  const b = runChecks(ctx.get(colleagueId)!, tReq, settings);
  for (const x of a) if (x.level === 'block' || x.level === 'override') reasons.push(`${r.name} cannot take ${col.name}'s shift: ${x.message}`);
  for (const x of b) if (x.level === 'block' || x.level === 'override') reasons.push(`${col.name} cannot take ${r.name}'s shift: ${x.message}`);
  const warnings = [...a, ...b].filter((x) => x.level === 'warning');
  return { valid: reasons.length === 0, reasons, checks: { requesterOnColleagueShift: a, colleagueOnRequesterShift: b }, warnings };
}

/** Colleagues and shifts the employee could swap with (same job role, plus the management Senior cover rule). */
export async function swapOptions(db: Db, user: CurrentUser, shiftId: number) {
  if (!user.employeeId) throw new HttpError(403, 'Staff only.');
  const mine = await getShift(db, shiftId);
  if (mine.employeeId !== user.employeeId) throw new HttpError(403, 'That is not your shift.');
  const me = await employeeRole(db, user.employeeId);
  const from = mine.date;
  const rows = await q(db, `SELECT s.id FROM shift s JOIN employee e ON e.id=s.employee_id JOIN job_role jr ON jr.id=e.job_role_id
      WHERE s.deleted_at IS NULL AND s.status='published' AND s.employee_id <> $1 AND s.start_at > $2 AND s.shift_date BETWEEN ($3::date - 14) AND ($3::date + 14)
        AND (e.job_role_id = $4 OR ($5 AND s.role_group='SENIOR' AND (jr.is_management OR $6)))
      ORDER BY s.start_at LIMIT 300`, [user.employeeId, now(), from, me!.job_role_id, mine.roleGroup === 'SENIOR', me!.is_management && me!.senior_cover]);
  const out = [];
  for (const r of rows) {
    const theirs = await getShift(db, r.id);
    const ev = await evaluateSwap(db, user.employeeId, mine, theirs.employeeId!, theirs);
    out.push({ shift: theirs, valid: ev.valid, reasons: ev.reasons, warnings: ev.warnings.map((w) => w.message) });
  }
  return out;
}

export async function requestSwap(c: pg.PoolClient, user: CurrentUser, input: { myShiftId: number; colleagueShiftId: number; note?: string }) {
  if (!user.employeeId) throw new HttpError(403, 'Only staff can request swaps.');
  const mine = await getShift(c, input.myShiftId);
  const theirs = await getShift(c, input.colleagueShiftId);
  if (!theirs.employeeId) throw new HttpError(422, 'That shift has nobody on it to swap with.');
  const ev = await evaluateSwap(c, user.employeeId, mine, theirs.employeeId, theirs);
  if (!ev.valid) {
    await audit(c, user, { action: 'swap.refused_invalid', entityType: 'shift', entityId: mine.id, locationId: mine.locationId,
      summary: `Swap request refused by the system: ${user.displayName} with ${theirs.employeeName}`, after: { reasons: ev.reasons } });
    // Returned rather than thrown so the refusal's audit record is committed
    return { refused: true as const, reasons: ev.reasons };
  }
  const dup = await one(c, `SELECT id FROM swap_request WHERE requester_shift_id=$1 AND status IN ('awaiting_colleague','awaiting_manager')`, [mine.id]);
  if (dup) throw new HttpError(409, 'You already have a swap request open for this shift.');
  const sw = await one(c, `INSERT INTO swap_request (requester_id, requester_shift_id, colleague_id, colleague_shift_id, note, status, checks) VALUES ($1,$2,$3,$4,$5,'awaiting_colleague',$6) RETURNING id`,
    [user.employeeId, mine.id, theirs.employeeId, theirs.id, input.note ?? '', JSON.stringify(ev.checks)]);
  await audit(c, user, { action: 'swap.requested', entityType: 'swap_request', entityId: sw!.id, locationId: mine.locationId,
    summary: `${user.displayName} asked ${theirs.employeeName} to swap ${mine.date} ${mine.start}–${mine.end} for ${theirs.date} ${theirs.start}–${theirs.end}`, reason: input.note });
  await notifyEmployee(c, theirs.employeeId, 'swap.request', 'Shift swap request',
    `${user.displayName} would like to swap their ${mine.locationName} shift on ${mine.date} ${mine.start}–${mine.end} for your shift on ${theirs.date} ${theirs.start}–${theirs.end}. Accept or decline in Swaps.`, { swapId: sw!.id });
  return { id: sw!.id, refused: false as const };
}

export async function colleagueRespond(c: pg.PoolClient, user: CurrentUser, swapId: number, accept: boolean) {
  const sw = await one(c, `SELECT * FROM swap_request WHERE id=$1 FOR UPDATE`, [swapId]);
  if (!sw || sw.colleague_id !== user.employeeId) throw new HttpError(404, 'Swap request not found.');
  if (sw.status !== 'awaiting_colleague') throw new HttpError(409, 'This swap request is no longer waiting for you.');
  const mine = await getShift(c, sw.requester_shift_id);
  await c.query(`UPDATE swap_request SET status=$2, colleague_responded_at=now() WHERE id=$1`, [swapId, accept ? 'awaiting_manager' : 'colleague_declined']);
  await audit(c, user, { action: accept ? 'swap.colleague_accepted' : 'swap.colleague_declined', entityType: 'swap_request', entityId: swapId, locationId: mine.locationId,
    summary: `${user.displayName} ${accept ? 'accepted' : 'declined'} swap request #${swapId}` });
  const requester = await one(c, `SELECT first_name || ' ' || last_name AS n FROM employee WHERE id=$1`, [sw.requester_id]);
  await notifyEmployee(c, sw.requester_id, accept ? 'swap.accepted' : 'swap.declined', accept ? 'Swap accepted by colleague' : 'Swap declined',
    accept ? `${user.displayName} accepted your swap. It now needs management approval; your rota has not changed yet.` : `${user.displayName} declined your swap request. Your rota is unchanged.`, { swapId });
  if (accept) {
    const theirs = await getShift(c, sw.colleague_shift_id);
    const locs = [...new Set([mine.locationId, theirs.locationId])];
    for (const l of locs) {
      await notifyPermissionHolders(c, 'cover.approve', l, 'swap.awaiting', 'Shift swap awaiting approval',
        `${requester!.n} and ${user.displayName} have agreed a swap (${mine.date} and ${theirs.date}). Approve or reject in Swap requests.`, { swapId }, { homeScopedOnly: true });
    }
  }
}

export async function managerDecide(c: pg.PoolClient, user: CurrentUser, swapId: number, approve: boolean, reason: string) {
  const sw = await one(c, `SELECT * FROM swap_request WHERE id=$1 FOR UPDATE`, [swapId]);
  if (!sw) throw new HttpError(404, 'Swap request not found.');
  const a = await getShift(c, sw.requester_shift_id);
  const b = await getShift(c, sw.colleague_shift_id);
  requirePerm(user, 'cover.approve', a.locationId);
  requirePerm(user, 'cover.approve', b.locationId);
  if (sw.status !== 'awaiting_manager') throw new HttpError(409, sw.status === 'awaiting_colleague' ? 'The colleague has not accepted this swap yet.' : 'This swap request is already closed.');
  if (!approve) {
    if (!reason.trim()) throw new HttpError(400, 'Please give a reason for rejecting the swap.');
    await c.query(`UPDATE swap_request SET status='rejected', manager_id=$2, decided_at=now(), decision_reason=$3 WHERE id=$1`, [swapId, user.id, reason]);
    await audit(c, user, { action: 'swap.rejected', entityType: 'swap_request', entityId: swapId, locationId: a.locationId, summary: `Swap #${swapId} rejected: ${a.employeeName} and ${b.employeeName}`, reason });
    for (const e of [sw.requester_id, sw.colleague_id]) await notifyEmployee(c, e, 'swap.rejected', 'Shift swap not approved', `The swap between ${a.date} and ${b.date} was not approved: ${reason}. Your rota is unchanged.`, { swapId });
    return { ok: true, status: 'rejected' };
  }
  // Re-check everything at the moment of approval
  const ev = await evaluateSwap(c, sw.requester_id, a, sw.colleague_id, b);
  if (!ev.valid) {
    throw new HttpError(422, 'This swap can no longer be approved.', { reasons: ev.reasons });
  }
  if (ev.warnings.length && !reason.trim()) {
    throw new HttpError(409, 'This swap has warnings. Give a reason to approve it anyway.', { warnings: ev.warnings });
  }
  const setLabel = async (shift: ShiftDto, employeeId: number) => {
    const e = await one(c, `SELECT jr.role_group FROM employee e JOIN job_role jr ON jr.id=e.job_role_id WHERE e.id=$1`, [employeeId]);
    return e!.role_group === shift.roleGroup ? null : `Covering ${shift.roleGroupName}`;
  };
  await c.query(`UPDATE shift SET employee_id=$2, covering_label=$3, changed_after_publish=true, updated_at=now() WHERE id=$1`, [a.id, sw.colleague_id, await setLabel(a, sw.colleague_id)]);
  await c.query(`UPDATE shift SET employee_id=$2, covering_label=$3, changed_after_publish=true, updated_at=now() WHERE id=$1`, [b.id, sw.requester_id, await setLabel(b, sw.requester_id)]);
  for (const w of ev.warnings) {
    const shiftId = ev.checks.requesterOnColleagueShift.includes(w) ? b.id : a.id;
    const emp = shiftId === b.id ? sw.requester_id : sw.colleague_id;
    await c.query(`INSERT INTO shift_override (shift_id, employee_id, check_code, message, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6)`, [shiftId, emp, w.code, w.message, reason, user.id]);
  }
  await c.query(`UPDATE swap_request SET status='approved', manager_id=$2, decided_at=now(), decision_reason=$3 WHERE id=$1`, [swapId, user.id, reason || null]);
  await audit(c, user, { action: 'swap.approved', entityType: 'swap_request', entityId: swapId, locationId: a.locationId,
    summary: `Swap #${swapId} approved: ${a.employeeName} now works ${b.date} ${b.start}–${b.end}; ${b.employeeName} now works ${a.date} ${a.start}–${a.end}`,
    before: { [a.id]: a.employeeName, [b.id]: b.employeeName }, after: { [a.id]: b.employeeName, [b.id]: a.employeeName }, reason: reason || null });
  await notifyEmployee(c, sw.requester_id, 'swap.approved', 'Shift swap approved', `Your swap is approved. You now work ${b.locationName}, ${b.date} ${b.start}–${b.end} instead of ${a.date}.`, { swapId });
  await notifyEmployee(c, sw.colleague_id, 'swap.approved', 'Shift swap approved', `The swap is approved. You now work ${a.locationName}, ${a.date} ${a.start}–${a.end} instead of ${b.date}.`, { swapId });
  return { ok: true, status: 'approved' };
}

export async function cancelSwap(c: pg.PoolClient, user: CurrentUser, swapId: number) {
  const sw = await one(c, `SELECT * FROM swap_request WHERE id=$1`, [swapId]);
  if (!sw || sw.requester_id !== user.employeeId) throw new HttpError(404, 'Swap request not found.');
  if (!['awaiting_colleague', 'awaiting_manager'].includes(sw.status)) throw new HttpError(409, 'Already closed.');
  await c.query(`UPDATE swap_request SET status='cancelled' WHERE id=$1`, [swapId]);
  const a = await getShift(c, sw.requester_shift_id);
  await audit(c, user, { action: 'swap.cancelled', entityType: 'swap_request', entityId: swapId, locationId: a.locationId, summary: `${user.displayName} withdrew swap request #${swapId}` });
  await notifyEmployee(c, sw.colleague_id, 'swap.cancelled', 'Swap request withdrawn', `${user.displayName} withdrew their swap request.`, { swapId });
}

export async function listSwaps(db: Db, where: string, params: unknown[]) {
  const rows = await q(db, `SELECT sw.*, re.first_name || ' ' || re.last_name AS requester_name, ce.first_name || ' ' || ce.last_name AS colleague_name,
      rj.name AS requester_job, cj.name AS colleague_job, ua.display_name AS manager_name
      FROM swap_request sw JOIN employee re ON re.id=sw.requester_id JOIN employee ce ON ce.id=sw.colleague_id
      JOIN job_role rj ON rj.id=re.job_role_id JOIN job_role cj ON cj.id=ce.job_role_id LEFT JOIN user_account ua ON ua.id=sw.manager_id
      WHERE ${where} ORDER BY sw.created_at DESC`, params);
  const out = [];
  for (const r of rows) {
    const a = await getShift(db, r.requester_shift_id).catch(() => null);
    const b = await getShift(db, r.colleague_shift_id).catch(() => null);
    out.push({ id: r.id, status: r.status, note: r.note, createdAt: r.created_at, requester: { id: r.requester_id, name: r.requester_name, job: r.requester_job },
      colleague: { id: r.colleague_id, name: r.colleague_name, job: r.colleague_job }, requesterShift: a, colleagueShift: b,
      colleagueRespondedAt: r.colleague_responded_at, managerName: r.manager_name, decidedAt: r.decided_at, decisionReason: r.decision_reason });
  }
  return out;
}

export { can };
