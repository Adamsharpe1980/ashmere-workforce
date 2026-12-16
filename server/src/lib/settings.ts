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
  };
}

export async function bankHolidays(db: Db, region: string): Promise<Set<string>> {
  const rows = await q(db, 'SELECT holiday_date FROM bank_holiday WHERE region = $1', [region]);
  return new Set(rows.map((r) => r.holiday_date));
}
