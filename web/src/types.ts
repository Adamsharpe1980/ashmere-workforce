export interface Shift {
  id: number; locationId: number; locationName: string; section: string; shiftTypeId: number | null; shiftCode: string | null; shiftName: string; colour: string;
  date: string; start: string; end: string; startAt: string; endAt: string; scheduledMinutes: number; unpaidBreakMinutes: number; paidBreakMinutes: number;
  paidMinutes: number; handoverMinutes: number; breaksConfirmed: boolean; isNight: boolean; roleGroup: string; roleGroupName: string; dutyTags: string[];
  employeeId: number | null; employeeName: string | null; employeeJobTitle: string | null; coveringLabel: string | null; status: 'draft' | 'published';
  changedAfterPublish: boolean; vacancyReason: string | null; vacatedEmployeeName: string | null; notes: string; openCoverRequests: number; overrideCount: number;
}
export interface Check { code: string; level: 'block' | 'override' | 'warning' | 'info'; message: string }
export interface Me {
  id: number; email: string; displayName: string; homeLocationId: number | null; unread: number;
  employee: { id: number; first_name: string; last_name: string; job_title: string; base_home: string; base_location_id: number } | null;
  roles: { role_code: string; name: string; location_id: number | null; location_name: string | null }[];
  permissions: Record<string, 'all' | number[]>;
}
export interface Meta {
  environment: string; today: string; now: string;
  locations: { id: number; code: string; name: string; kind: string }[];
  sections: { code: string; name: string }[];
  roleGroups: { code: string; name: string; rota_section: string }[];
  jobRoles: { id: number; code: string; name: string; role_group: string | null; department: string }[];
  shiftTypes: { id: number; location_id: number; rota_section: string; code: string; name: string; start_time: string; end_time: string; handover_minutes: number; paid_break_minutes: number; unpaid_break_minutes: number; breaks_confirmed: boolean; is_night: boolean; default_role_groups: string[]; colour: string }[];
  testAccounts?: { email: string; display_name: string; roles: string }[];
  testPasswordHint?: string;
}
