import type pg from 'pg';
import type { Db } from '../db/pool.ts';
import { q, one } from '../db/pool.ts';
import { audit } from '../lib/audit.ts';
import { notifyEmployee, notifyPermissionHolders } from '../lib/notify.ts';
import { now } from '../lib/clock.ts';
import { loadSettings } from '../lib/settings.ts';
import { weekStart } from '../lib/time.ts';
import { can, HttpError, requirePerm, type CurrentUser } from '../auth/permissions.ts';
import { evaluate, payLabel, runChecks, weekPaidMinutes } from './checks.ts';
import { loadEmpCtx, loadTargetShift } from './context.ts';
import { allocate, getShift, unassign } from './service.ts';

/** Record sickness: affected future shifts become vacant automatically. */
export async function recordSickness(c: pg.PoolClient, user: CurrentUser, input: { employeeId: number; startDate: string; endDate: string; notes?: string; confidentialDetail?: string }) {
  const emp = await one(c, `SELECT id, first_name || ' ' || last_name AS name, base_location_id FROM employee WHERE id=$1`, [input.employeeId]);
  if (!emp) throw new HttpError(404, 'Employee not found.');
  requirePerm(user, 'absence.record', emp.base_location_id);
  if (input.endDate < input.startDate) throw new HttpError(400, 'The last day must be on or after the first day.');
  const abs = await one(c, `INSERT INTO absence (employee_id, kind, start_date, end_date, notes, recorded_by) VALUES ($1,'sickness',$2,$3,$4,$5) RETURNING id`,
    [emp.id, input.startDate, input.endDate, input.notes ?? '', user.id]);
  if (input.confidentialDetail?.trim()) await c.query(`INSERT INTO absence_confidential (absence_id, detail) VALUES ($1,$2)`, [abs!.id, input.confidentialDetail.trim()]);
  await audit(c, user, { action: 'absence.recorded', entityType: 'absence', entityId: abs!.id, locationId: emp.base_location_id,
    summary: `Sickness recorded for ${emp.name}: ${input.startDate} to ${input.endDate}`, after: { startDate: input.startDate, endDate: input.endDate } });

  // Shifts that have not started yet, at any home
  const affected = await q(c, `SELECT id FROM shift WHERE employee_id=$1 AND deleted_at IS NULL AND shift_date BETWEEN $2 AND $3 AND start_at > $4 ORDER BY start_at`,
    [emp.id, input.startDate, input.endDate, now()]);
  const vacated = [];
  for (const s of affected) {
    vacated.push(await unassign(c, user, s.id, `Sickness absence recorded`, 'sickness', { skipEditCheck: true, notify: false }));
  }
  if (vacated.length) {
    await notifyEmployee(c, emp.id, 'absence.recorded', 'Sickness recorded',
      `Your sickness absence from ${input.startDate} to ${input.endDate} has been recorded. ${vacated.length} shift${vacated.length === 1 ? ' has' : 's have'} been taken off your rota.`, { absenceId: abs!.id });
  }
  return { absenceId: abs!.id, vacated };
}

/** Rank everyone who could cover a vacancy. Suggestions only: nobody is allocated automatically. */
export async function candidates(db: Db, user: CurrentUser, shiftId: number) {
  const target = await loadTargetShift(db, shiftId);
  requirePerm(user, 'rota.view', target.locationId);
  const settings = await loadSettings(db);
  const ids = (await q(db, `SELECT e.id FROM employee e JOIN job_role jr ON jr.id=e.job_role_id WHERE e.is_active AND
      (jr.role_group IS NOT NULL OR EXISTS (SELECT 1 FROM employee_authorised_role a WHERE a.employee_id=e.id AND a.withdrawn_at IS NULL))`)).map((r) => r.id);
  const ctx = await loadEmpCtx(db, ids, target.shiftDate, target.shiftDate, [shiftId]);
  const responses = await q(db, `SELECT r.employee_id, r.response FROM cover_response r JOIN cover_request cr ON cr.id=r.cover_request_id WHERE cr.shift_id=$1 AND cr.status='open' ORDER BY r.responded_at`, [shiftId]);
  const respMap = new Map(responses.map((r) => [r.employee_id, r.response]));
  const targeted = new Set((await q(db, `SELECT t.employee_id FROM cover_target t JOIN cover_request cr ON cr.id=t.cover_request_id WHERE cr.shift_id=$1 AND cr.status='open'`, [shiftId])).map((r) => r.employee_id));
  const homes = new Map((await q(db, `SELECT id, name FROM location`)).map((l) => [l.id, l.name]));
  const monday = weekStart(target.shiftDate);
  const list = [...ctx.values()].filter((e) => e.id !== target.employeeId).map((e) => {
    const checks = runChecks(e, target, settings);
    const blocks = checks.filter((x) => x.level === 'block');
    const overrides = checks.filter((x) => x.level === 'override');
    const warnings = checks.filter((x) => x.level === 'warning');
    const weekMins = weekPaidMinutes(e, monday);
    const category = blocks.length ? 'ineligible' : overrides.length ? 'other_home' : warnings.length ? 'with_warnings' : 'suitable';
    return {
      employeeId: e.id, name: e.name, jobTitle: e.jobTitle, baseHome: homes.get(e.baseLocationId), contractType: e.contractType,
      contractedHours: e.contractedMinutesWeek / 60, scheduledHoursThisWeek: weekMins / 60,
      remainingContractHours: Math.max(0, (e.contractedMinutesWeek - weekMins) / 60),
      payLabel: payLabel(e, target, settings), category, checks, response: respMap.get(e.id) ?? null, targeted: targeted.has(e.id),
      covering: e.substantiveGroup !== target.roleGroup ? `Covering ${target.roleGroupName}` : null,
    };
  });
  // Prefer people under their contracted hours, then people based at this home, then fewest hours (a reviewable setting)
  const order = { suitable: 0, with_warnings: 1, other_home: 2, ineligible: 3 } as const;
  list.sort((a, b) => order[a.category as keyof typeof order] - order[b.category as keyof typeof order]
    || b.remainingContractHours - a.remainingContractHours
    || Number(b.baseHome === target.locationName) - Number(a.baseHome === target.locationName)
    || a.scheduledHoursThisWeek - b.scheduledHoursThisWeek || a.name.localeCompare(b.name));
  const relevant = list.filter((x) => x.category !== 'ineligible' || x.checks.every((c) => c.code !== 'ROLE_NOT_HELD'));
  return { shift: await getShift(db, shiftId), candidates: relevant };
}

/** Send a cover request to selected staff or to the whole suitable group. Only eligible staff can receive it. */
export async function sendCoverRequest(c: pg.PoolClient, user: CurrentUser, shiftId: number, input: { audience: 'selected' | 'suitable_group'; employeeIds?: number[]; message?: string; helpRequestId?: number }) {
  const shift = await getShift(c, shiftId);
  requirePerm(user, 'cover.send', shift.locationId);
  if (new Date(shift.startAt).getTime() < now().getTime()) throw new HttpError(409, 'This shift has already started.');
  if (shift.employeeId && !input.helpRequestId) throw new HttpError(409, 'This shift already has someone on it.');
  const { candidates: all } = await candidates(c, user, shiftId);
  // Never offered to anyone who would be blocked or would need a cross-home override
  const eligible = all.filter((x) => x.category === 'suitable' || x.category === 'with_warnings');
  let targets;
  if (input.audience === 'selected') {
    const want = new Set(input.employeeIds ?? []);
    if (!want.size) throw new HttpError(400, 'Choose at least one person.');
    const notEligible = [...want].filter((id) => !eligible.some((x) => x.employeeId === id));
    if (notEligible.length) {
      const names = all.filter((x) => notEligible.includes(x.employeeId)).map((x) => `${x.name}: ${x.checks.filter((k) => k.level === 'block' || k.level === 'override').map((k) => k.message).join(' ')}`);
      throw new HttpError(422, 'Some people chosen cannot take this shift.', { notEligible: names });
    }
    targets = eligible.filter((x) => want.has(x.employeeId));
  } else {
    targets = eligible.filter((x) => x.category === 'suitable');
    if (!targets.length) throw new HttpError(422, 'Nobody is fully suitable for this shift. Choose people individually from the list.');
  }
  const cr = await one(c, `INSERT INTO cover_request (shift_id, audience, message, sent_by, help_request_id) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [shiftId, input.audience, input.message ?? '', user.id, input.helpRequestId ?? null]);
  for (const t of targets) {
    await c.query(`INSERT INTO cover_target (cover_request_id, employee_id, pay_label) VALUES ($1,$2,$3)`, [cr!.id, t.employeeId, t.payLabel]);
    const label = t.payLabel === 'overtime' ? 'Overtime opportunity' : 'Extra shift (additional hours)';
    await notifyEmployee(c, t.employeeId, 'cover.offer', `${label}: ${shift.locationName}`,
      `${shift.locationName} · ${shift.date} · ${shift.start}–${shift.end} · ${shift.roleGroupName}${t.covering ? ` (${t.covering})` : ''}. ${label}. Tap to volunteer.${input.message ? ' ' + input.message : ''}`,
      { coverRequestId: cr!.id, shiftId, home: shift.locationName, date: shift.date, start: shift.start, end: shift.end, role: shift.roleGroupName, payLabel: t.payLabel });
  }
  await audit(c, user, { action: 'cover.requested', entityType: 'cover_request', entityId: cr!.id, locationId: shift.locationId,
    summary: `Cover request sent to ${targets.length} ${input.audience === 'selected' ? 'selected' : 'suitable'} staff for ${shift.locationName}, ${shift.date} ${shift.start}–${shift.end} (${shift.roleGroupName})`,
    after: { recipients: targets.map((t) => ({ id: t.employeeId, name: t.name, payLabel: t.payLabel })) } });
  return { coverRequestId: cr!.id, recipients: targets.map((t) => ({ employeeId: t.employeeId, name: t.name, payLabel: t.payLabel })) };
}

export async function respondToCover(c: pg.PoolClient, user: CurrentUser, coverRequestId: number, response: 'volunteered' | 'declined' | 'withdrawn') {
  if (!user.employeeId) throw new HttpError(403, 'Only staff can respond to cover requests.');
  const cr = await one(c, `SELECT cr.*, t.pay_label FROM cover_request cr JOIN cover_target t ON t.cover_request_id=cr.id AND t.employee_id=$2 WHERE cr.id=$1`, [coverRequestId, user.employeeId]);
  if (!cr) throw new HttpError(404, 'This extra shift was not offered to you.');
  if (cr.status !== 'open') throw new HttpError(409, 'This extra shift is no longer available.');
  const shift = await getShift(c, cr.shift_id);
  await c.query(`INSERT INTO cover_response (cover_request_id, employee_id, response) VALUES ($1,$2,$3)`, [coverRequestId, user.employeeId, response]);
  await audit(c, user, { action: `cover.${response}`, entityType: 'cover_request', entityId: coverRequestId, locationId: shift.locationId,
    summary: `${user.displayName} ${response === 'volunteered' ? 'volunteered for' : response === 'declined' ? 'declined' : 'withdrew from'} ${shift.locationName}, ${shift.date} ${shift.start}–${shift.end}` });
  if (response === 'volunteered') {
    await notifyPermissionHolders(c, 'cover.approve', shift.locationId, 'cover.volunteer', 'Volunteer for a vacant shift',
      `${user.displayName} has volunteered for ${shift.locationName}, ${shift.date} ${shift.start}–${shift.end} (${shift.roleGroupName}). Approve in Cover requests.`, { coverRequestId, shiftId: shift.id }, { homeScopedOnly: true });
  }
  return { ok: true };
}

/** Manager chooses and approves the replacement. Checks are re-run at this moment. */
export async function approveCover(c: pg.PoolClient, user: CurrentUser, coverRequestId: number, employeeId: number, acks: Record<string, string>) {
  const cr = await one(c, `SELECT * FROM cover_request WHERE id=$1 FOR UPDATE`, [coverRequestId]);
  if (!cr) throw new HttpError(404, 'Cover request not found.');
  const shift = await getShift(c, cr.shift_id);
  requirePerm(user, 'cover.approve', shift.locationId);
  if (cr.status !== 'open') throw new HttpError(409, 'This cover request is already closed.');
  if (new Date(shift.startAt).getTime() < now().getTime()) throw new HttpError(409, 'This shift has already started.');
  const previous = shift.employeeId;
  const res = await allocate(c, user, shift.id, employeeId, acks, { action: 'cover.approved', reason: `Cover request #${coverRequestId}`, skipEditCheck: true, silent: true });
  if (!res.ok) return res;
  await c.query(`UPDATE cover_request SET status='filled', filled_employee_id=$2, decided_by=$3, decided_at=now() WHERE id=$1`, [coverRequestId, employeeId, user.id]);
  if (cr.help_request_id) await c.query(`UPDATE help_request SET status='resolved', resolved_by=$2, resolved_at=now(), resolution='Cover found' WHERE id=$1`, [cr.help_request_id, user.id]);
  const after = await getShift(c, shift.id);
  const where = `${after.locationName}, ${after.date} ${after.start}–${after.end} (${after.roleGroupName})`;
  await notifyEmployee(c, employeeId, 'cover.approved', 'Extra shift confirmed', `You have been given ${where}. It is now on your rota.`, { shiftId: shift.id });
  if (previous && previous !== employeeId) {
    await notifyEmployee(c, previous, 'shift.removed', 'Cover found for your shift', `${where} has been covered by a colleague and removed from your rota.`, { shiftId: shift.id });
  }
  const others = await q(c, `SELECT DISTINCT employee_id FROM cover_response WHERE cover_request_id=$1 AND response='volunteered' AND employee_id <> $2`, [coverRequestId, employeeId]);
  for (const o of others) await notifyEmployee(c, o.employee_id, 'cover.filled', 'Extra shift filled', `Thank you for volunteering. ${where} has now been filled.`, { shiftId: shift.id });
  return { ok: true, checks: res.checks, blocks: [], missing: [], shift: after };
}

export async function cancelCover(c: pg.PoolClient, user: CurrentUser, coverRequestId: number) {
  const cr = await one(c, `SELECT * FROM cover_request WHERE id=$1`, [coverRequestId]);
  if (!cr) throw new HttpError(404, 'Cover request not found.');
  const shift = await getShift(c, cr.shift_id);
  requirePerm(user, 'cover.send', shift.locationId);
  if (cr.status !== 'open') throw new HttpError(409, 'Already closed.');
  await c.query(`UPDATE cover_request SET status='cancelled', decided_by=$2, decided_at=now() WHERE id=$1`, [coverRequestId, user.id]);
  await audit(c, user, { action: 'cover.cancelled', entityType: 'cover_request', entityId: coverRequestId, locationId: shift.locationId, summary: `Cover request withdrawn for ${shift.locationName}, ${shift.date} ${shift.start}–${shift.end}` });
  const targets = await q(c, `SELECT employee_id FROM cover_target WHERE cover_request_id=$1`, [coverRequestId]);
  for (const t of targets) await notifyEmployee(c, t.employee_id, 'cover.cancelled', 'Extra shift withdrawn', `The extra shift at ${shift.locationName} on ${shift.date} ${shift.start}–${shift.end} is no longer needed.`, { shiftId: shift.id });
}

export async function listCoverRequests(db: Db, user: CurrentUser, locationIds: 'all' | number[], status = 'open') {
  const rows = await q(db, `SELECT cr.id, cr.shift_id, cr.audience, cr.status, cr.message, cr.sent_at, ua.display_name AS sent_by, s.location_id,
      (SELECT count(*) FROM cover_target t WHERE t.cover_request_id=cr.id)::int AS recipients,
      COALESCE((SELECT json_agg(json_build_object('employeeId', x.employee_id, 'name', e.first_name || ' ' || e.last_name, 'response', x.response, 'at', x.responded_at, 'payLabel', t.pay_label) ORDER BY x.responded_at)
        FROM (SELECT DISTINCT ON (employee_id) * FROM cover_response WHERE cover_request_id=cr.id ORDER BY employee_id, responded_at DESC) x
        JOIN employee e ON e.id=x.employee_id JOIN cover_target t ON t.cover_request_id=cr.id AND t.employee_id=x.employee_id), '[]') AS responses,
      fe.first_name || ' ' || fe.last_name AS filled_by
      FROM cover_request cr JOIN shift s ON s.id=cr.shift_id JOIN user_account ua ON ua.id=cr.sent_by LEFT JOIN employee fe ON fe.id=cr.filled_employee_id
      WHERE ($1::text = 'all' OR cr.status = $1) AND ($2::int[] IS NULL OR s.location_id = ANY($2)) ORDER BY s.start_at`, [status, locationIds === 'all' ? null : locationIds]);
  const out = [];
  for (const r of rows) out.push({ ...r, shift: await getShift(db, r.shift_id).catch(() => null) });
  return out.filter((r) => r.shift);
}

/** Staff "ask for help": the shift stays theirs until a manager approves a change. */
export async function createHelpRequest(c: pg.PoolClient, user: CurrentUser, shiftId: number, message: string) {
  if (!user.employeeId) throw new HttpError(403, 'Only staff can ask for help with their shifts.');
  const shift = await getShift(c, shiftId);
  if (shift.employeeId !== user.employeeId || shift.status !== 'published') throw new HttpError(403, 'You can only ask for help with your own published shifts.');
  if (new Date(shift.startAt).getTime() < now().getTime()) throw new HttpError(409, 'This shift has already started.');
  const open = await one(c, `SELECT id FROM help_request WHERE shift_id=$1 AND employee_id=$2 AND status='open'`, [shiftId, user.employeeId]);
  if (open) throw new HttpError(409, 'You have already asked for help with this shift.');
  const h = await one(c, `INSERT INTO help_request (employee_id, shift_id, message) VALUES ($1,$2,$3) RETURNING id`, [user.employeeId, shiftId, message]);
  await audit(c, user, { action: 'help.requested', entityType: 'help_request', entityId: h!.id, locationId: shift.locationId,
    summary: `${user.displayName} asked for help with ${shift.locationName}, ${shift.date} ${shift.start}–${shift.end}. The shift stays allocated until a manager approves a change.`, reason: message });
  await notifyPermissionHolders(c, 'cover.approve', shift.locationId, 'help.requested', 'Help requested with a shift',
    `${user.displayName} cannot work ${shift.locationName}, ${shift.date} ${shift.start}–${shift.end}. They remain on the shift until you approve a change.`, { helpRequestId: h!.id, shiftId }, { homeScopedOnly: true });
  return { id: h!.id };
}

export async function decideHelpRequest(c: pg.PoolClient, user: CurrentUser, id: number, decision: 'declined' | 'resolved', note: string) {
  const h = await one(c, `SELECT * FROM help_request WHERE id=$1`, [id]);
  if (!h) throw new HttpError(404, 'Not found.');
  const shift = await getShift(c, h.shift_id);
  requirePerm(user, 'cover.approve', shift.locationId);
  if (h.status !== 'open') throw new HttpError(409, 'Already closed.');
  await c.query(`UPDATE help_request SET status=$2, resolved_by=$3, resolved_at=now(), resolution=$4 WHERE id=$1`, [id, decision, user.id, note]);
  await audit(c, user, { action: `help.${decision}`, entityType: 'help_request', entityId: id, locationId: shift.locationId, summary: `Help request ${decision} for ${shift.locationName}, ${shift.date}`, reason: note });
  await notifyEmployee(c, h.employee_id, `help.${decision}`, decision === 'declined' ? 'Help request declined' : 'Help request closed',
    `Your request about ${shift.locationName}, ${shift.date} ${shift.start}–${shift.end}: ${note || decision}. You remain on this shift unless told otherwise.`, { shiftId: shift.id });
}

export { evaluate };
