import type pg from 'pg';
import type { Db } from '../db/pool.ts';
import { q, one } from '../db/pool.ts';
import { audit } from '../lib/audit.ts';
import { bankHolidays, loadSettings } from '../lib/settings.ts';
import { payPeriodContaining, periodForCutOff } from '../lib/payroll.ts';
import { londonDate, addDays, shiftInstants } from '../lib/time.ts';
import { now } from '../lib/clock.ts';
import { HttpError, requirePerm, type CurrentUser } from '../auth/permissions.ts';
import { getShift } from './service.ts';
import { assertPeriodOpen } from '../payroll/service.ts';

/**
 * Hours summary for one home over a date range. Planned (published rota) and actual (test actuals) are kept separate;
 * rota hours never become payroll hours automatically.
 */
export async function hoursSummary(db: Db, locationId: number, from: string, to: string) {
  const weeks = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 86400000 + 1) / 7);
  const rows = await q(db, `
    WITH s AS (
      SELECT s.*, (EXTRACT(EPOCH FROM (s.end_at - s.start_at))/60)::int AS sched FROM shift s
      WHERE s.deleted_at IS NULL AND s.employee_id IS NOT NULL AND s.shift_date BETWEEN $2 AND $3
    )
    SELECT e.id, e.first_name || ' ' || e.last_name AS name, jr.name AS job_title, e.contract_type, e.contracted_minutes_week, bl.name AS base_home,
      count(s.id)::int AS shifts,
      count(s.id) FILTER (WHERE s.status='draft')::int AS draft_shifts,
      COALESCE(sum(s.sched),0)::int AS scheduled,
      COALESCE(sum(s.sched - s.unpaid_break_minutes),0)::int AS paid,
      COALESCE(sum(s.sched - s.unpaid_break_minutes) FILTER (WHERE s.status='published'),0)::int AS published_paid,
      COALESCE(sum(s.unpaid_break_minutes),0)::int AS unpaid_breaks,
      COALESCE(sum(s.paid_break_minutes),0)::int AS paid_breaks,
      COALESCE(sum(s.handover_minutes),0)::int AS handover,
      COALESCE(sum(s.sched - s.unpaid_break_minutes) FILTER (WHERE s.covering_label IS NOT NULL),0)::int AS covering_paid,
      COALESCE(sum(s.sched - s.unpaid_break_minutes) FILTER (WHERE s.location_id <> $1),0)::int AS other_home_paid,
      (SELECT COALESCE(sum(co.duration_minutes),0)::int FROM call_out co WHERE co.employee_id=e.id AND co.call_date BETWEEN $2 AND $3) AS callouts,
      (SELECT COALESCE(sum((EXTRACT(EPOCH FROM (a.actual_end_at - a.actual_start_at))/60)::int - a.unpaid_break_minutes),0)::int
         FROM actual_time a JOIN shift s2 ON s2.id=a.shift_id WHERE a.employee_id=e.id AND s2.shift_date BETWEEN $2 AND $3) AS actual_paid,
      (SELECT count(*)::int FROM actual_time a JOIN shift s2 ON s2.id=a.shift_id WHERE a.employee_id=e.id AND s2.shift_date BETWEEN $2 AND $3 AND a.status='awaiting_approval') AS differences_awaiting
    FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN location bl ON bl.id=e.base_location_id
    LEFT JOIN s ON s.employee_id=e.id
    WHERE e.is_active AND (e.base_location_id=$1 OR EXISTS (SELECT 1 FROM shift x WHERE x.employee_id=e.id AND x.location_id=$1 AND x.deleted_at IS NULL AND x.shift_date BETWEEN $2 AND $3)
      OR (jr.code='MAINTENANCE' AND EXISTS (SELECT 1 FROM call_out co WHERE co.employee_id=e.id AND co.location_id=$1 AND co.call_date BETWEEN $2 AND $3)))
    GROUP BY e.id, jr.name, jr.sort_order, bl.name ORDER BY jr.sort_order, e.last_name`, [locationId, from, to]);
  return rows.map((r) => {
    const contracted = Math.round(r.contracted_minutes_week * weeks);
    return { ...r, contracted, overContract: Math.max(0, r.paid - contracted), underContract: r.contract_type === 'bank' ? 0 : Math.max(0, contracted - r.paid), weeks };
  });
}

export async function payPeriods(db: Db, around: string) {
  const settings = await loadSettings(db);
  const hols = await bankHolidays(db, settings.bankHolidayRegion);
  const cur = payPeriodContaining(around, hols, settings.cutOffDay, settings.payWorkingDaysAfter);
  const [y, m] = cur.cutOff.split('-').map(Number);
  const list = [];
  for (let i = -2; i <= 3; i++) {
    let mm = m + i, yy = y;
    while (mm < 1) { mm += 12; yy--; }
    while (mm > 12) { mm -= 12; yy++; }
    list.push(periodForCutOff(yy, mm, hols, settings.cutOffDay, settings.payWorkingDaysAfter));
  }
  return { current: cur, periods: list, bankHolidayRegion: settings.bankHolidayRegion };
}

export async function enterActual(c: pg.PoolClient, user: CurrentUser, shiftId: number, input: { start: string; end: string; unpaidBreakMinutes: number }) {
  const s = await getShift(c, shiftId);
  requirePerm(user, 'actuals.enter', s.locationId);
  await assertPeriodOpen(c, s.date, 'This shift');
  if (!s.employeeId) throw new HttpError(400, 'Nobody is on this shift.');
  if (new Date(s.startAt).getTime() > now().getTime()) throw new HttpError(409, 'Actual times can only be entered once the shift has started.');
  const t = shiftInstants(s.date, input.start, input.end);
  const plannedPaid = s.paidMinutes;
  const actualPaid = t.scheduledMinutes - input.unpaidBreakMinutes;
  const matches = t.startAt.getTime() === new Date(s.startAt).getTime() && t.endAt.getTime() === new Date(s.endAt).getTime() && input.unpaidBreakMinutes === s.unpaidBreakMinutes;
  await c.query(`INSERT INTO actual_time (shift_id, employee_id, actual_start_at, actual_end_at, unpaid_break_minutes, entered_by, status)
      VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (shift_id) DO UPDATE SET actual_start_at=EXCLUDED.actual_start_at, actual_end_at=EXCLUDED.actual_end_at,
      unpaid_break_minutes=EXCLUDED.unpaid_break_minutes, entered_by=EXCLUDED.entered_by, entered_at=now(), status=EXCLUDED.status, decided_by=NULL, decided_at=NULL, decision_note=NULL`,
    [shiftId, s.employeeId, t.startAt, t.endAt, input.unpaidBreakMinutes, user.id, matches ? 'matches' : 'awaiting_approval']);
  await audit(c, user, { action: 'actual.entered', entityType: 'shift', entityId: shiftId, locationId: s.locationId,
    summary: `Test actual times entered for ${s.employeeName}, ${s.date}: ${input.start}–${input.end} (planned ${s.start}–${s.end}); difference ${actualPaid - plannedPaid} minutes`,
    after: { start: input.start, end: input.end, unpaidBreakMinutes: input.unpaidBreakMinutes, plannedPaid, actualPaid } });
  return { plannedPaid, actualPaid, differenceMinutes: actualPaid - plannedPaid, status: matches ? 'matches' : 'awaiting_approval' };
}

export async function decideActual(c: pg.PoolClient, user: CurrentUser, shiftId: number, decision: 'approved' | 'queried', note: string) {
  const s = await getShift(c, shiftId);
  requirePerm(user, 'payroll.review', s.locationId);
  await assertPeriodOpen(c, s.date, 'This shift');
  const a = await one(c, `SELECT * FROM actual_time WHERE shift_id=$1`, [shiftId]);
  if (!a) throw new HttpError(404, 'No actual times recorded.');
  if (!note.trim()) throw new HttpError(400, 'Please add a note explaining the decision.');
  await c.query(`UPDATE actual_time SET status=$2, decided_by=$3, decided_at=now(), decision_note=$4 WHERE shift_id=$1`, [shiftId, decision, user.id, note]);
  await audit(c, user, { action: `actual.${decision}`, entityType: 'shift', entityId: shiftId, locationId: s.locationId, summary: `Planned v actual difference ${decision} for ${s.employeeName}, ${s.date}`, reason: note });
}

export async function plannedVsActual(db: Db, locationId: number, from: string, to: string) {
  return q(db, `SELECT s.id AS shift_id, s.shift_date, s.start_time, s.end_time, e.first_name || ' ' || e.last_name AS employee_name, rg.name AS role,
      (EXTRACT(EPOCH FROM (s.end_at - s.start_at))/60)::int - s.unpaid_break_minutes AS planned_paid,
      a.actual_start_at, a.actual_end_at, a.unpaid_break_minutes AS actual_unpaid,
      CASE WHEN a.shift_id IS NULL THEN NULL ELSE (EXTRACT(EPOCH FROM (a.actual_end_at - a.actual_start_at))/60)::int - a.unpaid_break_minutes END AS actual_paid,
      a.status, a.decision_note, du.display_name AS decided_by
      FROM shift s JOIN employee e ON e.id=s.employee_id JOIN role_group rg ON rg.code=s.role_group
      LEFT JOIN actual_time a ON a.shift_id=s.id LEFT JOIN user_account du ON du.id=a.decided_by
      WHERE s.location_id=$1 AND s.deleted_at IS NULL AND s.status='published' AND s.shift_date BETWEEN $2 AND $3 AND s.start_at <= $4
      ORDER BY (a.status='awaiting_approval') DESC NULLS LAST, s.shift_date DESC, s.start_time`, [locationId, from, to, now()]);
}

export { londonDate, addDays };
