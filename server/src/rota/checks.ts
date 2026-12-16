/**
 * Allocation checks: run every time someone is placed on a shift (manager edit, cover approval, swap approval,
 * week copy). Pure functions over loaded data so they can be unit-tested.
 *
 * Levels
 *   block    – cannot be allocated (double booking, role not held, off sick, inactive)
 *   override – blocked unless a user with the override permission gives a reason (unauthorised home)
 *   warning  – allowed only once acknowledged with a reason (restrictions, example rest/hours limits)
 *   info     – shown for information (over contracted hours)
 */
import { addDays, isoWeekday, londonTime, weekStart } from '../lib/time.ts';
import type { Settings } from '../lib/settings.ts';

export type CheckLevel = 'block' | 'override' | 'warning' | 'info';
export interface CheckResult {
  code: string;
  level: CheckLevel;
  message: string;
}

export interface EmpCtx {
  id: number;
  name: string;
  isActive: boolean;
  baseLocationId: number;
  substantiveGroup: string | null;
  jobTitle: string;
  authorisedGroups: string[];          // live authorised roles
  authorisedLocationIds: number[];     // live home authorisations
  contractedMinutesWeek: number;
  contractType: 'contracted' | 'bank';
  restrictions: RestrictionCtx[];
  absences: { startDate: string; endDate: string }[];
  /** Employment (stage 2). Optional so older callers and tests keep working. */
  employmentStatus?: 'active' | 'not_working' | 'left';
  startDate?: string | null;
  endDate?: string | null;
  /** Approved holiday */
  leave?: { startDate: string; endDate: string }[];
  /** Weekly availability the person has given (weekday 1 = Monday) */
  availability?: { weekday: number; state: 'available' | 'unavailable' | 'limited'; earliest: string | null; latest: string | null }[];
  /** Other shifts held by the employee (any home), excluding the one being checked */
  shifts: ShiftLite[];
  /** Rota duties the person has no valid training or competency for (courses and competencies linked to a duty) */
  dutyGaps?: { duty: string; what: string }[];
  /** Required staff checks (DBS, right to work...) that are not in place */
  complianceGaps?: string[];
}

export interface RestrictionCtx {
  id: number;
  kind: 'no_nights' | 'no_days' | 'max_hours' | 'time_window' | 'no_role' | 'no_duty';
  params: any;
  operationalText: string;
  validFrom: string | null;
  validTo: string | null;
}

export interface ShiftLite {
  id: number;
  locationId: number;
  locationName?: string;
  shiftDate: string;
  startAt: Date;
  endAt: Date;
  paidMinutes: number;
}

export interface TargetShift {
  id: number | null;
  locationId: number;
  locationName: string;
  shiftDate: string;
  startTime: string;
  endTime: string;
  startAt: Date;
  endAt: Date;
  roleGroup: string;
  roleGroupName: string;
  dutyTags: string[];
  isNight: boolean;
  paidMinutes: number;
}

export const ROLE_LABEL: Record<string, string> = {};

export function employeeGroups(e: EmpCtx): string[] {
  return [...new Set([...(e.substantiveGroup ? [e.substantiveGroup] : []), ...e.authorisedGroups])];
}

export function weekPaidMinutes(e: EmpCtx, weekMonday: string, extra = 0): number {
  const end = addDays(weekMonday, 6);
  return e.shifts.filter((s) => s.shiftDate >= weekMonday && s.shiftDate <= end).reduce((a, s) => a + s.paidMinutes, 0) + extra;
}

function restrictionLive(r: RestrictionCtx, date: string) {
  return (!r.validFrom || r.validFrom <= date) && (!r.validTo || r.validTo >= date);
}

const DAY = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export function runChecks(e: EmpCtx, s: TargetShift, settings: Settings): CheckResult[] {
  const out: CheckResult[] = [];
  const add = (code: string, level: CheckLevel, message: string) => out.push({ code, level, message });

  if (!e.isActive) add('INACTIVE', 'block', `${e.name} is not an active employee.`);
  else if (e.employmentStatus === 'not_working') add('NOT_WORKING', 'block', `${e.name} is recorded as temporarily not working.`);
  if (e.startDate && s.shiftDate < e.startDate) add('NOT_STARTED', 'block', `${e.name} does not start until ${e.startDate}.`);
  if (e.endDate && s.shiftDate > e.endDate) add('LEFT', 'block', `${e.name}'s last working day is ${e.endDate}.`);
  if ((e.leave ?? []).some((l) => l.startDate <= s.shiftDate && l.endDate >= s.shiftDate)) {
    add('ON_LEAVE', 'block', `${e.name} has approved holiday on this date.`);
  }

  // Role held (substantive or authorised)
  if (!employeeGroups(e).includes(s.roleGroup)) {
    add('ROLE_NOT_HELD', 'block', `${e.name} (${e.jobTitle}) is not authorised for ${s.roleGroupName} shifts.`);
  }

  // Home authorisation
  if (!e.authorisedLocationIds.includes(s.locationId)) {
    add('HOME_NOT_AUTHORISED', settings.crossHomeMode === 'block' ? 'block' : 'override',
      `${e.name} is not authorised to work at ${s.locationName}.`);
  }

  // Sickness absence
  if (e.absences.some((a) => a.startDate <= s.shiftDate && a.endDate >= s.shiftDate)) {
    add('ON_ABSENCE', 'block', `${e.name} is recorded as off sick on this date.`);
  }

  // Double booking (any home)
  for (const o of e.shifts) {
    if (o.startAt < s.endAt && s.startAt < o.endAt) {
      add('DOUBLE_BOOKED', 'block', `${e.name} is already working ${londonTime(o.startAt)}–${londonTime(o.endAt)}${o.locationName ? ' at ' + o.locationName : ''} on ${o.shiftDate}.`);
    }
  }

  // Individual restrictions (operational wording only)
  for (const r of e.restrictions) {
    if (!restrictionLive(r, s.shiftDate)) continue;
    const temp = r.validTo ? ` (temporary, until ${r.validTo})` : '';
    switch (r.kind) {
      case 'no_nights':
        if (s.isNight) add('RESTRICTION_NIGHTS', 'warning', `Restriction: ${r.operationalText}${temp}.`);
        break;
      case 'no_days':
        if ((r.params.days ?? []).includes(isoWeekday(s.shiftDate))) add('RESTRICTION_DAYS', 'warning', `Restriction: ${r.operationalText}${temp} (${DAY[isoWeekday(s.shiftDate)]}).`);
        break;
      case 'max_hours': {
        const total = weekPaidMinutes(e, weekStart(s.shiftDate), s.paidMinutes);
        if (total > Number(r.params.max_minutes_week)) add('RESTRICTION_HOURS', 'warning', `Restriction: ${r.operationalText}${temp}. This shift takes the week to ${(total / 60).toFixed(1)} hours.`);
        break;
      }
      case 'time_window': {
        const crosses = s.endTime <= s.startTime;
        if (crosses || s.startTime < r.params.earliest || s.endTime > r.params.latest) add('RESTRICTION_TIMES', 'warning', `Restriction: ${r.operationalText}${temp}.`);
        break;
      }
      case 'no_role':
        if (r.params.role_group === s.roleGroup) add('RESTRICTION_ROLE', 'warning', `Restriction: ${r.operationalText}${temp}.`);
        break;
      case 'no_duty':
        if (s.dutyTags.includes(r.params.duty)) add('RESTRICTION_DUTY', 'warning', `Restriction: ${r.operationalText}${temp}.`);
        break;
    }
  }

  // Training and competency linked to a rota duty (setting: off, warning or block)
  if (settings.trainingRotaCheck !== 'off') {
    for (const g of (e.dutyGaps ?? []).filter((x) => s.dutyTags.includes(x.duty))) {
      add('TRAINING_GAP', settings.trainingRotaCheck === 'block' ? 'block' : 'warning', `${g.duty}: ${e.name} has no valid ${g.what}.`);
    }
  }

  // Staff checks required for the job role (setting: off, warning or block)
  if (settings.complianceRotaCheck && settings.complianceRotaCheck !== 'off' && e.complianceGaps?.length) {
    add('COMPLIANCE_GAP', settings.complianceRotaCheck === 'block' ? 'block' : 'warning', `${e.name}: ${e.complianceGaps.join(', ')} not in place.`);
  }

  // Availability the person has given: a warning, never a block
  const av = (e.availability ?? []).find((a) => a.weekday === isoWeekday(s.shiftDate));
  if (av?.state === 'unavailable') {
    add('UNAVAILABLE', 'warning', `${e.name} has said they are not available on ${DAY[av.weekday]}s.`);
  } else if (av?.state === 'limited' && av.earliest && av.latest) {
    const crosses = s.endTime <= s.startTime;
    if (crosses || s.startTime < av.earliest || s.endTime > av.latest) {
      add('UNAVAILABLE', 'warning', `${e.name} has said they are only available ${av.earliest}–${av.latest} on ${DAY[av.weekday]}s.`);
    }
  }

  // Example rest and weekly-hours limits (not Ashmere rules until confirmed, R7)
  const minRest = settings.minRestHours * 60;
  for (const o of e.shifts) {
    const gapAfter = (s.startAt.getTime() - o.endAt.getTime()) / 60000;
    const gapBefore = (o.startAt.getTime() - s.endAt.getTime()) / 60000;
    const gap = gapAfter >= 0 ? gapAfter : gapBefore >= 0 ? gapBefore : -1;
    if (gap >= 0 && gap < minRest) {
      add('REST_EXAMPLE', 'warning', `Only ${(gap / 60).toFixed(1)} hours' rest next to the shift on ${o.shiftDate} (example limit ${settings.minRestHours} hours, not an Ashmere rule).`);
      break;
    }
  }
  const weekTotal = weekPaidMinutes(e, weekStart(s.shiftDate), s.paidMinutes);
  if (weekTotal > settings.maxWeeklyHours * 60) {
    add('WEEKLY_HOURS_EXAMPLE', 'warning', `This takes ${e.name} to ${(weekTotal / 60).toFixed(1)} paid hours this week (example limit ${settings.maxWeeklyHours}, not an Ashmere rule).`);
  }
  if (weekTotal > e.contractedMinutesWeek) {
    const over = weekTotal - e.contractedMinutesWeek;
    add('OVER_CONTRACT', 'info', e.contractType === 'bank'
      ? `Bank worker: ${(weekTotal / 60).toFixed(1)} hours this week (no contracted hours).`
      : `${(over / 60).toFixed(1)} hours over contracted ${(e.contractedMinutesWeek / 60).toFixed(1)} hours this week.`);
  }
  return out;
}

export function payLabel(e: EmpCtx, s: TargetShift, settings: Settings): 'additional' | 'overtime' {
  const total = weekPaidMinutes(e, weekStart(s.shiftDate), s.paidMinutes);
  return total > settings.overtimeThresholdHours * 60 ? 'overtime' : 'additional';
}

export function blocking(results: CheckResult[]) {
  return results.filter((r) => r.level === 'block');
}

/**
 * Decide whether an allocation may proceed.
 * acks: reasons the user typed, by check code. canOverrideHome: user holds rota.override_home here.
 */
export function evaluate(results: CheckResult[], acks: Record<string, string>, canOverrideHome: boolean) {
  const blocks = results.filter((r) => r.level === 'block');
  const overrides = results.filter((r) => r.level === 'override');
  const warnings = results.filter((r) => r.level === 'warning');
  const missing: CheckResult[] = [];
  for (const o of overrides) {
    if (!canOverrideHome) blocks.push({ ...o, level: 'block', message: o.message + ' Only someone allowed to override home authorisation can do this.' });
    else if (!acks[o.code]?.trim()) missing.push(o);
  }
  for (const w of warnings) if (!acks[w.code]?.trim()) missing.push(w);
  return { ok: blocks.length === 0 && missing.length === 0, blocks, missing, acknowledged: [...overrides, ...warnings].filter((r) => acks[r.code]?.trim()) };
}
