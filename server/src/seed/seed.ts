/**
 * Fictional test organisation. Every person here is invented; all emails use the reserved example.test domain.
 * Nothing in this file may be replaced with real employee data.
 */
import type pg from 'pg';
import { q, one } from '../db/pool.ts';
import { hashPassword } from '../auth/password.ts';
import { addDays, londonDate, shiftInstants, weekStart, isoWeekday } from '../lib/time.ts';
import { now } from '../lib/clock.ts';
import { loadSettings } from '../lib/settings.ts';
import { runChecks, type EmpCtx, type TargetShift } from '../rota/checks.ts';
import { defaultDuties } from '../rota/service.ts';
import { BANK_HOLIDAYS, DEPARTMENTS, JOB_ROLES, LOCATIONS, NEW_PERMISSION_GRANTS, PERMISSIONS, ROLE_GROUPS, ROLES, SECTIONS, SHIFT_TYPES, TEST_PASSWORD } from './reference.ts';
import { ensureCategoriesAndSettings, grantDefaults } from './ensure-reference.ts';
import { seedPeople } from './people.ts';
import { seedHr } from './hr.ts';
import { seedPeopleMgmt } from './people-mgmt.ts';

const FIRST = ['Abigail', 'Aidan', 'Bethany', 'Callum', 'Chantelle', 'Darren', 'Eleanor', 'Ethan', 'Faye', 'Gareth', 'Gemma', 'Harriet', 'Imran', 'Isla', 'Jade',
  'Jordan', 'Kayleigh', 'Kieran', 'Lydia', 'Marcus', 'Megan', 'Nathan', 'Olivia', 'Owen', 'Priya', 'Rhys', 'Rosie', 'Ryan', 'Sasha', 'Shannon', 'Tariq', 'Tegan',
  'Toby', 'Vanessa', 'Wesley', 'Yasmin', 'Zoe', 'Hannah', 'Joshua', 'Leah', 'Mason', 'Niamh', 'Phoebe', 'Reece'];
const LAST = ['Ashworth', 'Bramley', 'Calder', 'Denby', 'Eastwood', 'Fairbrother', 'Gresley', 'Hallam', 'Ingham', 'Jessop', 'Kirkby', 'Lambert', 'Marsden',
  'Newstead', 'Oakes', 'Pickering', 'Quarmby', 'Radford', 'Selston', 'Thoresby', 'Underwood', 'Varley', 'Walmsley', 'Yeoman', 'Annesley', 'Bestwood', 'Clipstone',
  'Daybrook', 'Farnsfield', 'Gedling', 'Kimberley', 'Linby', 'Ollerton', 'Papplewick', 'Rainworth', 'Skegby', 'Teversal', 'Blidworth', 'Cotgrave', 'Ravenshead', 'Keyworth'];

interface StaffSpec { role: string; minutes: number; bank?: boolean }
const H = (h: number) => Math.round(h * 60);

const CARE_CE: StaffSpec[] = [
  { role: 'SENIOR_CARE_ASSISTANT', minutes: H(37.5) }, { role: 'SENIOR_CARE_ASSISTANT', minutes: H(37.5) }, { role: 'SENIOR_CARE_ASSISTANT', minutes: H(30) },
  { role: 'SECOND_SENIOR', minutes: H(30) }, { role: 'SECOND_SENIOR', minutes: H(30) },
  ...[37.5, 37.5, 37.5, 37.5, 35, 35, 30, 30, 30, 30, 30, 22.5, 22.5, 22.5].map((h) => ({ role: 'CARE_ASSISTANT', minutes: H(h) })),
  { role: 'CARE_ASSISTANT', minutes: 0, bank: true }, { role: 'CARE_ASSISTANT', minutes: 0, bank: true },
];
const CARE_LODGE: StaffSpec[] = [
  { role: 'SENIOR_CARE_ASSISTANT', minutes: H(34.5) }, { role: 'SENIOR_CARE_ASSISTANT', minutes: H(34.5) }, { role: 'SENIOR_CARE_ASSISTANT', minutes: H(34.5) },
  { role: 'SECOND_SENIOR', minutes: H(34.5) }, { role: 'SECOND_SENIOR', minutes: H(23) },
  ...[34.5, 34.5, 34.5, 34.5, 34.5, 34.5, 34.5, 34.5, 34.5, 34.5, 23, 23, 23, 23].map((h) => ({ role: 'CARE_ASSISTANT', minutes: H(h) })),
  { role: 'CARE_ASSISTANT', minutes: 0, bank: true }, { role: 'CARE_ASSISTANT', minutes: 0, bank: true },
];
const KITCHEN: StaffSpec[] = [{ role: 'CHEF', minutes: H(32) }, { role: 'CHEF', minutes: H(24) }, { role: 'KITCHEN_ASSISTANT', minutes: H(37.5) }, { role: 'KITCHEN_ASSISTANT', minutes: H(30) }, { role: 'KITCHEN_ASSISTANT', minutes: H(30) }];
const HSK: StaffSpec[] = [{ role: 'HOUSEKEEPER', minutes: H(32.5) }, { role: 'HOUSEKEEPER', minutes: H(26) }, { role: 'HOUSEKEEPER', minutes: H(26) },
  { role: 'DOMESTIC', minutes: H(32.5) }, { role: 'DOMESTIC', minutes: H(26) }, { role: 'DOMESTIC', minutes: H(24) }];

export interface SeedSummary { employees: number; users: number; shifts: number; today: string; monday: string }

/**
 * The organisation itself, with no people: homes and Head Office, rota sections, departments, role groups, job
 * roles, permissions and roles, settings and categories, bank holidays, and each home's shift patterns and staffing
 * guides. Used by the fictional seed and by the empty start (scripts/empty-start.ts).
 */
export async function seedOrganisation(c: pg.PoolClient) {
  for (const s of SECTIONS) await c.query(`INSERT INTO rota_section VALUES ($1,$2,$3)`, [s.code, s.name, s.sort]);
  const loc: Record<string, number> = {};
  for (const l of LOCATIONS) {
    const r = await one(c, `INSERT INTO location (code, name, kind, sort_order) VALUES ($1,$2,$3,$4) RETURNING id`, [l.code, l.name, l.kind, l.sort]);
    loc[l.code] = r!.id;
  }
  await c.query(`UPDATE location SET fire_group_location_id=$1 WHERE code='HO'`, [loc.COURT]);
  const dept: Record<string, number> = {};
  for (const d of DEPARTMENTS) dept[d.code] = (await one(c, `INSERT INTO department (code, name, rota_section, sort_order) VALUES ($1,$2,$3,$4) RETURNING id`, [d.code, d.name, d.section, d.sort]))!.id;
  for (const g of ROLE_GROUPS) await c.query(`INSERT INTO role_group VALUES ($1,$2,$3,$4)`, [g.code, g.name, g.section, g.sort]);
  const role: Record<string, { id: number; group: string | null; mgmt: boolean; name: string }> = {};
  for (const j of JOB_ROLES) {
    const r = await one(c, `INSERT INTO job_role (code, name, department_id, role_group, is_management, sort_order) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [j.code, j.name, dept[j.dept], j.group, j.mgmt, j.sort]);
    role[j.code] = { id: r!.id, group: j.group, mgmt: j.mgmt, name: j.name };
  }
  for (const [i, p] of PERMISSIONS.entries()) await c.query(`INSERT INTO permission VALUES ($1,$2,$3,$4,$5)`, [...p, i]);
  for (const [i, r] of ROLES.entries()) {
    await c.query(`INSERT INTO app_role VALUES ($1,$2,$3,$4,$5)`, [r.code, r.name, r.description, r.scope, i]);
    for (const p of r.perms) await c.query(`INSERT INTO role_permission VALUES ($1,$2)`, [r.code, p]);
  }
  for (const p of Object.keys(NEW_PERMISSION_GRANTS)) await grantDefaults(c, p);
  await ensureCategoriesAndSettings(c);
  for (const [d, n] of BANK_HOLIDAYS) await c.query(`INSERT INTO bank_holiday VALUES ($1,'england-and-wales',$2)`, [d, n]);

  // shift types and staffing guides
  const types: Record<string, any[]> = {};
  for (const home of ['LODGE', 'COURT', 'MANOR']) {
    types[home] = [];
    const defs = [...(home === 'LODGE' ? SHIFT_TYPES.LODGE : SHIFT_TYPES.COURT_MANOR), ...SHIFT_TYPES.ALL];
    for (const t of defs) {
      const r = await one(c, `INSERT INTO shift_type (location_id, rota_section, code, name, start_time, end_time, handover_minutes, paid_break_minutes, unpaid_break_minutes,
          breaks_confirmed, is_night, default_role_groups, colour, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [loc[home], t.section, t.code, t.name, t.start, t.end, t.handover, t.paidBreak, t.unpaidBreak, !t.unconfirmed, t.night, t.guide.map((g: any) => g[0]), t.colour, t.sort]);
      for (const [g, usual, optional] of t.guide) {
        await c.query(`INSERT INTO staffing_guide (location_id, shift_type_id, role_group, usual_count, optional_count, note) VALUES ($1,$2,$3,$4,$5,$6)`,
          [loc[home], r!.id, g, usual, optional, g === 'HSK_DOM' ? 'Combined Housekeeping + Domestic total' : g === 'SENIOR' ? 'Usual one Senior; sometimes a second' : '']);
      }
      types[home].push({ ...t, id: r!.id });
    }
  }
  return { loc, dept, role, types };
}

export async function seed(c: pg.PoolClient): Promise<SeedSummary> {
  const today = londonDate(now());
  const monday = weekStart(today);
  const pwHash = hashPassword(TEST_PASSWORD); // one hash for the fictional test accounts (test environment only)
  const { loc, dept, role, types } = await seedOrganisation(c);

  // ---------------------------------------------------------------- users without employee records (Head Office, fictional)
  const system = { id: null as number | null, displayName: 'System (fictional seed)' };
  const mkUser = async (email: string, name: string, employeeId: number | null, home: number | null, roles: [string, number | null][]) => {
    const u = await one(c, `INSERT INTO user_account (email, display_name, password_hash, employee_id, home_location_id) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [email, name, pwHash, employeeId, home]);
    for (const [r, l] of roles) await c.query(`INSERT INTO user_role (user_id, role_code, location_id) VALUES ($1,$2,$3)`, [u!.id, r, l]);
    return u!.id as number;
  };
  const hrUser = await mkUser('riley.pemberton@example.test', 'Riley Pemberton (HR, fictional)', null, loc.HO, [['HR', null]]);
  await mkUser('jo.whitlock@example.test', 'Jo Whitlock (Finance, fictional)', null, loc.HO, [['FINANCE', null]]);
  await mkUser('casey.holt@example.test', 'Casey Holt (IT admin, fictional)', null, loc.HO, [['SYSTEM_ADMIN', null]]);

  // ---------------------------------------------------------------- employees
  let n = 0;
  const used = new Set<string>();
  const nextName = () => {
    for (;;) {
      const f = FIRST[(n * 7) % FIRST.length];
      const l = LAST[(n * 11 + Math.floor(n / LAST.length)) % LAST.length];
      n++;
      if (!used.has(f + l)) { used.add(f + l); return [f, l]; }
    }
  };
  const emps: { id: number; home: string; role: string; minutes: number; bank: boolean; name: string }[] = [];
  const startDate = addDays(today, -400);
  const addEmp = async (home: string, s: StaffSpec, homes: string[] = [home]) => {
    const [f, l] = nextName();
    const no = `AW-${String(emps.length + 1).padStart(4, '0')}`;
    const email = `${f}.${l}@example.test`.toLowerCase();
    // payroll_reference: a fictional reference; the real Sage 50 format is not yet confirmed
    const r = await one(c, `INSERT INTO employee (employee_no, first_name, last_name, email, phone, base_location_id, job_role_id, contract_type, contracted_minutes_week, start_date, payroll_reference)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [no, f, l, email, `07700 900${String(emps.length).padStart(3, '0')}`, loc[home], role[s.role].id, s.bank ? 'bank' : 'contracted', s.minutes, startDate, `TEST-${no.replace(/\D/g, '')}`]);
    const id = r!.id as number;
    for (const h of homes) {
      await c.query(`INSERT INTO employee_location_authorisation (employee_id, location_id, granted_by, granted_by_name, granted_at, reason) VALUES ($1,$2,$3,$4,$5,$6)`,
        [id, loc[h], hrUser, 'Riley Pemberton (HR, fictional)', new Date(Date.parse(startDate)), h === home ? 'Base home' : 'Authorised to support another home']);
    }
    emps.push({ id, home, role: s.role, minutes: s.minutes, bank: !!s.bank, name: `${f} ${l}` });
    return { id, email, name: `${f} ${l}` };
  };

  const managers: Record<string, { id: number; userId: number }> = {};
  for (const home of ['LODGE', 'COURT', 'MANOR']) {
    const m = await addEmp(home, { role: 'MANAGER', minutes: H(37.5) });
    const mu = await mkUser(m.email, m.name, m.id, loc[home], [['HOME_MANAGER', loc[home]], ['STAFF', null]]);
    const d = await addEmp(home, { role: 'DEPUTY_MANAGER', minutes: H(37.5) });
    const du = await mkUser(d.email, d.name, d.id, loc[home], [['DEPUTY_MANAGER', loc[home]], ['STAFF', null]]);
    for (const e of [m, d]) {
      await c.query(`INSERT INTO employee_authorised_role (employee_id, role_group, label, granted_by, note) VALUES ($1,'SENIOR','Senior cover',$2,'Managers and Deputy Managers can cover Senior shifts')`, [e.id, hrUser]);
    }
    managers[home] = { id: m.id, userId: mu };
    void du;
    for (const s of home === 'LODGE' ? CARE_LODGE : CARE_CE) await addEmp(home, s);
    for (const s of KITCHEN) await addEmp(home, s);
    for (const s of HSK) await addEmp(home, s);
  }
  // Maintenance: four people with individual fixed hours, authorised at all three homes
  const maintPatterns = [
    { home: 'COURT', days: [1, 2, 3, 4, 5].map((d) => [d, '08:00', '16:30', 30]) },
    { home: 'MANOR', days: [1, 2, 3, 4, 5].map((d) => [d, '07:30', '16:00', 30]) },
    { home: 'LODGE', days: [1, 2, 3, 4, 5].map((d) => [d, '09:00', '17:30', 30]) },
    { home: 'COURT', days: [[1, '08:00', '17:00', 30], [2, '08:00', '17:00', 30], [3, '08:00', '17:00', 30], [4, '08:00', '17:00', 30], [5, '08:00', '12:00', 0]] },
  ];
  const maint: number[] = [];
  for (const p of maintPatterns) {
    const minutes = p.days.reduce((a, d) => a + shiftInstants('2026-01-05', d[1] as string, d[2] as string).scheduledMinutes - (d[3] as number), 0);
    const e = await addEmp(p.home, { role: 'MAINTENANCE', minutes }, ['LODGE', 'COURT', 'MANOR']);
    for (const [wd, s, en, br] of p.days) await c.query(`INSERT INTO fixed_working_pattern (employee_id, weekday, start_time, end_time, unpaid_break_minutes) VALUES ($1,$2,$3,$4,$5)`, [e.id, wd, s, en, br]);
    maint.push(e.id);
  }

  // Staff App accounts for every employee (fictional)
  for (const e of emps) {
    const exists = await one(c, `SELECT 1 FROM user_account WHERE employee_id=$1`, [e.id]);
    if (exists) continue;
    const em = (await one(c, `SELECT email FROM employee WHERE id=$1`, [e.id]))!.email;
    await mkUser(em, e.name, e.id, loc[e.home], [['STAFF', null]]);
  }

  // ---------------------------------------------------------------- cross-home authorisations, authorised roles and restrictions
  const pick = (home: string, r: string, i = 0, bank?: boolean) => emps.filter((e) => e.home === home && e.role === r && (bank === undefined || e.bank === bank))[i];
  const authorise = async (empId: number, home: string, reason: string, withdrawnDaysAgo?: number) => {
    await c.query(`INSERT INTO employee_location_authorisation (employee_id, location_id, granted_by, granted_by_name, granted_at, reason, withdrawn_by, withdrawn_by_name, withdrawn_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [empId, loc[home], hrUser, 'Riley Pemberton (HR, fictional)', new Date(Date.parse(addDays(today, -120))), reason,
      withdrawnDaysAgo ? hrUser : null, withdrawnDaysAgo ? 'Riley Pemberton (HR, fictional)' : null, withdrawnDaysAgo ? new Date(Date.parse(addDays(today, -withdrawnDaysAgo))) : null]);
  };
  await authorise(pick('COURT', 'CARE_ASSISTANT', 0, true).id, 'MANOR', 'Bank worker for Court and Manor');
  await authorise(pick('COURT', 'CARE_ASSISTANT', 1, true).id, 'MANOR', 'Bank worker for Court and Manor');
  await authorise(pick('MANOR', 'CARE_ASSISTANT', 0, true).id, 'COURT', 'Bank worker for Court and Manor');
  await authorise(pick('MANOR', 'CARE_ASSISTANT', 3).id, 'COURT', 'Lives nearer Sutton Court; helps both homes');
  await authorise(pick('LODGE', 'SENIOR_CARE_ASSISTANT', 2).id, 'COURT', 'Senior support across homes');
  await authorise(pick('LODGE', 'CARE_ASSISTANT', 2).id, 'MANOR', 'Temporary support during refurbishment', 30); // withdrawn: shows history

  // A Care Assistant at Court authorised to act up as Senior
  await c.query(`INSERT INTO employee_authorised_role (employee_id, role_group, label, granted_by, note) VALUES ($1,'SENIOR','Acting Senior',$2,'Completed senior induction (fictional)')`, [pick('COURT', 'CARE_ASSISTANT', 0).id, hrUser]);
  // A Second Senior at Manor also authorised for Care positions
  await c.query(`INSERT INTO employee_authorised_role (employee_id, role_group, label, granted_by, note) VALUES ($1,'CARE','Care shifts',$2,'Can work Care positions')`, [pick('MANOR', 'SECOND_SENIOR', 1).id, hrUser]);
  // A Kitchen Assistant at Manor authorised as Chef cover
  await c.query(`INSERT INTO employee_authorised_role (employee_id, role_group, label, granted_by, note) VALUES ($1,'CHEF','Chef cover',$2,'Can cover the Chef shift')`, [pick('MANOR', 'KITCHEN_ASSISTANT', 0).id, hrUser]);

  const restrict = async (empId: number, kind: string, params: any, text: string, reason: string, validTo?: string, validFrom?: string) => {
    const r = await one(c, `INSERT INTO restriction (employee_id, kind, params, operational_text, valid_from, valid_to, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [empId, kind, JSON.stringify(params), text, validFrom ?? null, validTo ?? null, hrUser]);
    await c.query(`INSERT INTO restriction_confidential VALUES ($1,$2)`, [r!.id, reason]);
  };
  await restrict(pick('COURT', 'CARE_ASSISTANT', 2).id, 'no_nights', {}, 'Cannot work nights', 'Occupational health recommendation (fictional example)');
  await restrict(pick('MANOR', 'CARE_ASSISTANT', 4).id, 'no_days', { days: [6, 7] }, 'Cannot work Saturdays or Sundays', 'Caring responsibilities agreed with HR (fictional example)');
  await restrict(pick('LODGE', 'CARE_ASSISTANT', 3).id, 'max_hours', { max_minutes_week: H(24) }, 'No more than 24 paid hours a week', 'Phased return agreement (fictional example)');
  await restrict(pick('COURT', 'SENIOR_CARE_ASSISTANT', 1).id, 'no_nights', {}, 'No night shifts', 'Temporary medical advice (fictional example)', addDays(today, 10));
  await restrict(pick('COURT', 'CARE_ASSISTANT', 5).id, 'time_window', { earliest: '07:00', latest: '15:00' }, 'Only between 07:00 and 15:00', 'Flexible working agreement (fictional example)');
  await restrict(pick('MANOR', 'KITCHEN_ASSISTANT', 0).id, 'no_role', { role_group: 'CHEF' }, 'Not to cover Chef shifts', 'Awaiting refresher training (fictional example)', addDays(today, 21));
  await restrict(pick('MANOR', 'SECOND_SENIOR', 1).id, 'no_duty', { duty: 'Medication administration' }, 'No medication administration', 'Competency reassessment due (fictional example)', addDays(today, 14));

  // ---------------------------------------------------------------- rota: last week, this week and four weeks ahead (6 weeks)
  const settings = await loadSettings(c);
  const firstMonday = addDays(monday, -7);
  const weeks = 6;
  const homeName: Record<string, string> = { LODGE: 'Sutton Lodge', COURT: 'Sutton Court', MANOR: 'Sutton Manor' };
  const roleGroupName = Object.fromEntries(ROLE_GROUPS.map((g) => [g.code, g.name]));
  // In-memory context so the generator uses the same checks as the application
  const ctx = new Map<number, EmpCtx>();
  const authRows = await q(c, `SELECT employee_id, location_id FROM employee_location_authorisation WHERE withdrawn_at IS NULL`);
  const authGroups = await q(c, `SELECT employee_id, role_group FROM employee_authorised_role WHERE withdrawn_at IS NULL`);
  const restr = await q(c, `SELECT * FROM restriction`);
  for (const e of emps) {
    ctx.set(e.id, { id: e.id, name: e.name, isActive: true, baseLocationId: loc[e.home], substantiveGroup: role[e.role].group, jobTitle: role[e.role].name,
      authorisedGroups: authGroups.filter((a) => a.employee_id === e.id).map((a) => a.role_group), authorisedLocationIds: authRows.filter((a) => a.employee_id === e.id).map((a) => a.location_id),
      contractedMinutesWeek: e.minutes, contractType: e.bank ? 'bank' : 'contracted',
      restrictions: restr.filter((r) => r.employee_id === e.id).map((r) => ({ id: r.id, kind: r.kind, params: r.params, operationalText: r.operational_text, validFrom: r.valid_from, validTo: r.valid_to })),
      absences: [], shifts: [] });
  }
  let shiftCount = 0;
  let rot = 0;
  for (let w = 0; w < weeks; w++) {
    const wk = addDays(firstMonday, w * 7);
    for (let d = 0; d < 7; d++) {
      const date = addDays(wk, d);
      for (const home of ['LODGE', 'COURT', 'MANOR']) {
        for (const t of types[home]) {
          for (const [g, usual] of t.guide as [string, number, number][]) {
            for (let k = 0; k < usual; k++) {
              const ti = shiftInstants(date, t.start, t.end);
              const paid = ti.scheduledMinutes - t.unpaidBreak;
              const target: TargetShift = { id: null, locationId: loc[home], locationName: homeName[home], shiftDate: date, startTime: t.start, endTime: t.end,
                startAt: ti.startAt, endAt: ti.endAt, roleGroup: g, roleGroupName: roleGroupName[g], dutyTags: defaultDuties(g), isNight: t.night, paidMinutes: paid };
              const pool = emps.filter((e) => e.home === home && role[e.role].group === g && !role[e.role].mgmt);
              rot++;
              const scored = pool.map((e, i) => {
                const cx = ctx.get(e.id)!;
                const wkMins = cx.shifts.filter((s) => s.shiftDate >= wk && s.shiftDate <= addDays(wk, 6)).reduce((a, s) => a + s.paidMinutes, 0);
                const cap = e.bank ? H(22.5) : e.minutes;
                return { e, cx, wkMins, room: cap - wkMins - paid, tie: (i + rot) % pool.length };
              }).filter((x) => x.room >= -30 && !x.cx.shifts.some((s) => s.shiftDate === date))
                .sort((a, b) => Number(a.e.bank) - Number(b.e.bank) || b.room - a.room || a.tie - b.tie);
              let chosen: number | null = null;
              for (const s of scored) {
                const res = runChecks(s.cx, target, settings);
                if (res.every((r) => r.level === 'info')) { chosen = s.e.id; break; }
              }
              const r = await one(c, `INSERT INTO shift (location_id, rota_section, shift_type_id, shift_date, start_time, end_time, start_at, end_at, handover_minutes, paid_break_minutes,
                  unpaid_break_minutes, role_group, duty_tags, employee_id, status, vacancy_reason, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'draft',$15,$16) RETURNING id`,
                [loc[home], t.section, t.id, date, t.start, t.end, ti.startAt, ti.endAt, t.handover, t.paidBreak, t.unpaidBreak, g, defaultDuties(g), chosen, chosen ? null : 'unfilled', managers[home].userId]);
              shiftCount++;
              if (chosen) ctx.get(chosen)!.shifts.push({ id: r!.id, locationId: loc[home], shiftDate: date, startAt: ti.startAt, endAt: ti.endAt, paidMinutes: paid });
            }
          }
        }
      }
    }
  }

  // A Deputy covering a Senior shift next week (so "Covering Senior" is visible straight away)
  const deputyCourt = emps.find((e) => e.home === 'COURT' && e.role === 'DEPUTY_MANAGER')!;
  const vacantSenior = await one(c, `SELECT id FROM shift WHERE location_id=$1 AND role_group='SENIOR' AND employee_id IS NULL AND shift_date >= $2 AND start_time='07:00' ORDER BY shift_date LIMIT 1`, [loc.COURT, addDays(monday, 7)]);
  const seniorShift = vacantSenior ?? await one(c, `SELECT id FROM shift WHERE location_id=$1 AND role_group='SENIOR' AND shift_date = $2 AND start_time='07:00' LIMIT 1`, [loc.COURT, addDays(monday, 8)]);
  if (seniorShift) await c.query(`UPDATE shift SET employee_id=$2, covering_label='Covering Senior', vacancy_reason=NULL WHERE id=$1`, [seniorShift.id, deputyCourt.id]);

  // ---------------------------------------------------------------- publication (staged)
  const sectionsList = ['CARE', 'KITCHEN', 'HSK_DOM'];
  const pubRanges: Record<string, Record<string, string>> = {
    LODGE: { CARE: addDays(monday, 34), KITCHEN: addDays(monday, 13), HSK_DOM: addDays(monday, 20) },
    COURT: { CARE: addDays(monday, 20), KITCHEN: addDays(monday, 13), HSK_DOM: addDays(monday, 13) },
    MANOR: { CARE: addDays(monday, 16), KITCHEN: addDays(monday, 13), HSK_DOM: addDays(monday, 6) },
  };
  for (const home of ['LODGE', 'COURT', 'MANOR']) {
    for (const sec of sectionsList) {
      const to = pubRanges[home][sec];
      const all = await q(c, `SELECT s.id, s.shift_date AS date, s.start_time AS start, s.end_time AS end, s.employee_id, e.first_name || ' ' || e.last_name AS employee
          FROM shift s LEFT JOIN employee e ON e.id=s.employee_id WHERE s.location_id=$1 AND s.rota_section=$2 AND s.shift_date BETWEEN $3 AND $4`, [loc[home], sec, firstMonday, to]);
      const p = await one(c, `INSERT INTO publication (location_id, rota_section, date_from, date_to, published_by, published_at, shift_count, snapshot) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [loc[home], sec, firstMonday, to, managers[home].userId, new Date(Date.parse(addDays(firstMonday, -3))), all.length, JSON.stringify(all)]);
      await c.query(`UPDATE shift SET status='published', publication_id=$5 WHERE location_id=$1 AND rota_section=$2 AND shift_date BETWEEN $3 AND $4`, [loc[home], sec, firstMonday, to, p!.id]);
    }
  }

  // Some extra vacancies in the coming weeks so cover can be exercised
  const vac = await q(c, `SELECT id FROM shift WHERE employee_id IS NOT NULL AND shift_date BETWEEN $1 AND $2 AND role_group IN ('CARE','HSK_DOM') AND id % 37 = 0`, [addDays(monday, 9), addDays(monday, 27)]);
  for (const v of vac) await c.query(`UPDATE shift SET employee_id=NULL, vacancy_reason='unfilled', covering_label=NULL WHERE id=$1`, [v.id]);

  // ---------------------------------------------------------------- history: last week's sickness, test actuals and call-outs
  const sick = pick('COURT', 'CARE_ASSISTANT', 6);
  await c.query(`INSERT INTO absence (employee_id, kind, start_date, end_date, notes, recorded_by) VALUES ($1,'sickness',$2,$3,'Phoned in (fictional)',$4)`, [sick.id, addDays(firstMonday, 2), addDays(firstMonday, 3), managers.COURT.userId]);
  await c.query(`UPDATE shift SET employee_id=NULL, vacancy_reason='sickness', vacated_employee_id=$1 WHERE employee_id=$1 AND shift_date BETWEEN $2 AND $3`, [sick.id, addDays(firstMonday, 2), addDays(firstMonday, 3)]);

  const past = await q(c, `SELECT id, employee_id, start_at, end_at, unpaid_break_minutes FROM shift WHERE location_id=$1 AND employee_id IS NOT NULL AND shift_date BETWEEN $2 AND $3 AND rota_section='CARE' ORDER BY id LIMIT 24`,
    [loc.COURT, firstMonday, addDays(firstMonday, 4)]);
  for (const [i, s] of past.entries()) {
    const lateFinish = i % 6 === 0 ? 45 : i % 6 === 3 ? -20 : 0;
    const st = new Date(s.start_at.getTime());
    const en = new Date(s.end_at.getTime() + lateFinish * 60000);
    await c.query(`INSERT INTO actual_time (shift_id, employee_id, actual_start_at, actual_end_at, unpaid_break_minutes, entered_by, status) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [s.id, s.employee_id, st, en, s.unpaid_break_minutes, managers.COURT.userId, lateFinish === 0 ? 'matches' : 'awaiting_approval']);
  }
  const co = async (empId: number, home: string, date: string, start: string, end: string, reason: string, authName: string, reviewed: boolean) => {
    const t = shiftInstants(date, start, end);
    await c.query(`INSERT INTO call_out (employee_id, location_id, call_date, start_time, end_time, start_at, end_at, duration_minutes, reason, authorised_by_name, authorised_by_user, recorded_by, payroll_status, reviewed_by, reviewed_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [empId, loc[home], date, start, end, t.startAt, t.endAt, t.scheduledMinutes, reason, authName, managers[home].userId, managers[home].userId,
        reviewed ? 'reviewed' : 'awaiting_review', reviewed ? hrUser : null, reviewed ? new Date(Date.parse(addDays(today, -1))) : null]);
  };
  const mgrName = async (home: string) => (await one(c, `SELECT display_name FROM user_account WHERE id=$1`, [managers[home].userId]))!.display_name;
  await co(maint[0], 'COURT', addDays(firstMonday, 1), '21:30', '23:15', 'Boiler pressure loss, heating off on first floor (fictional)', await mgrName('COURT'), true);
  await co(maint[1], 'MANOR', addDays(firstMonday, 5), '07:15', '09:00', 'Front door access control fault (fictional)', 'Night Senior on duty (fictional)', false);
  await co(maint[2], 'LODGE', addDays(today, -2), '19:00', '20:30', 'Lift stuck between floors, engineer attended (fictional)', await mgrName('LODGE'), false);

  // ---------------------------------------------------------------- employee records (stage 2): fictional personal details, holiday, documents
  await seedPeople(c, { today, hrUser, hrName: 'Riley Pemberton (HR, fictional)', managers, loc, emps });
  // ---------------------------------------------------------------- HR programme (stage 3): training, attendance, absence and holiday examples
  await seedHr(c, { today, hrUser, hrName: 'Riley Pemberton (HR, fictional)', managers, loc, emps, mkUser });
  await seedPeopleMgmt(c, { today, hrUser, hrName: 'Riley Pemberton (HR, fictional)', managers, loc, emps, mkUser });

  // Use the shift id sequence so ids are not guessable from counts
  const summary = { employees: emps.length, users: (await one(c, `SELECT count(*)::int AS n FROM user_account`))!.n, shifts: shiftCount, today, monday };
  await c.query(`INSERT INTO audit_event (user_id, actor_name, action, entity_type, summary, after) VALUES (NULL,$1,'seed.loaded','system',$2,$3)`,
    [system.displayName, `Fictional test organisation loaded: ${summary.employees} fictional employees, ${summary.shifts} shifts`, JSON.stringify(summary)]);
  void isoWeekday;
  return summary;
}
