import type { Db } from '../db/pool.ts';
import { q } from '../db/pool.ts';

export interface Settings {
  minDaysAhead: number;
  publicationMethod: 'A' | 'B';
  minRestHours: number;
  maxWeeklyHours: number;
  overtimeThresholdHours: number;
  cutOffDay: number;
  payWorkingDaysAfter: number;
  bankHolidayRegion: string;
  crossHomeMode: 'block_with_override' | 'block';
  leaveYearStart: string;            // MM-DD
  notificationChannels: 'in_app' | 'in_app_and_push';
  maxUploadMb: number;
  clockInWindowMinutes: number;
  lateAfterMinutes: number;
  earlyLeaveAfterMinutes: number;
  extraTimeAfterMinutes: number;
  missingClockOutAfterMinutes: number;
  longAbsenceDays: number;
  leaveOverlapScope: 'department' | 'home';
  trainingExpiryWarningDays: number;
  trainingRotaCheck: 'off' | 'warning' | 'block';
  complianceRotaCheck: 'off' | 'warning' | 'block';
  reviewsDueSoonDays: number;
  payrollSplitByHome: boolean;
  payrollIncludeHoliday: boolean;
  payrollFlagMissingClockIn: boolean;
}

export async function loadSettings(db: Db): Promise<Settings> {
  const rows = await q(db, 'SELECT key, value FROM setting');
  const m = new Map(rows.map((r) => [r.key, r.value]));
  const g = <T>(k: string, d: T): T => (m.has(k) ? (m.get(k) as T) : d);
  return {
    minDaysAhead: g('publication.min_days_ahead', 28),
    publicationMethod: g('publication.method', 'A'),
    minRestHours: g('example.min_rest_hours', 11),
    maxWeeklyHours: g('example.max_weekly_hours', 48),
    overtimeThresholdHours: g('example.overtime_threshold_hours', 40),
    cutOffDay: g('payroll.cut_off_day', 19),
    payWorkingDaysAfter: g('payroll.pay_working_days_after', 5),
    bankHolidayRegion: g('payroll.bank_holiday_region', 'england-and-wales'),
    crossHomeMode: g('rota.cross_home_mode', 'block_with_override'),
    leaveYearStart: g('leave.year_start', '01-01'),
    notificationChannels: g('notifications.channels', 'in_app'),
    maxUploadMb: g('documents.max_upload_mb', 5),
    clockInWindowMinutes: g('attendance.clock_in_window_minutes', 30),
    lateAfterMinutes: g('attendance.late_after_minutes', 5),
    earlyLeaveAfterMinutes: g('attendance.early_leave_after_minutes', 5),
    extraTimeAfterMinutes: g('attendance.extra_time_after_minutes', 15),
    missingClockOutAfterMinutes: g('attendance.missing_clock_out_after_minutes', 60),
    longAbsenceDays: g('absence.long_term_after_days', 28),
    leaveOverlapScope: g('leave.overlap_scope', 'department'),
    trainingExpiryWarningDays: g('training.expiry_warning_days', 60),
    trainingRotaCheck: g('training.rota_check', 'warning'),
    complianceRotaCheck: g('compliance.rota_check', 'warning'),
    reviewsDueSoonDays: g('reviews.due_soon_days', 14),
    payrollSplitByHome: g('payroll.export_split_by_home', true),
    payrollIncludeHoliday: g('payroll.include_holiday_hours', true),
    payrollFlagMissingClockIn: g('payroll.flag_missing_clock_in', true),
  };
}

export async function bankHolidays(db: Db, region: string): Promise<Set<string>> {
  const rows = await q(db, 'SELECT holiday_date FROM bank_holiday WHERE region = $1', [region]);
  return new Set(rows.map((r) => r.holiday_date));
}
