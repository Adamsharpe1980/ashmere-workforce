/**
 * Fictional employee-record data for stage 2 (addresses, emergency contacts, availability, holiday, documents,
 * a sickness report, a leaver and a new starter). Every value is invented. Phones use the Ofcom drama range
 * (07700 900xxx), emails the reserved example domains and postcodes the ZZ99 pseudo area.
 * Runs after the rota is generated and never changes who is on which shift.
 */
import crypto from 'node:crypto';
import type pg from 'pg';
import { one, q } from '../db/pool.ts';
import { addDays, isoWeekday } from '../lib/time.ts';
import { simplePdf } from '../people/pdf.ts';

const RELATIONSHIPS = ['Partner', 'Parent', 'Sister', 'Brother', 'Friend', 'Son', 'Daughter'];
const CONTACT_FIRST = ['Alex', 'Sam', 'Jamie', 'Chris', 'Robin', 'Morgan', 'Charlie', 'Taylor', 'Jordan', 'Casey'];
const STREETS = ['Example Road', 'Sample Street', 'Fictional Avenue', 'Test Lane', 'Placeholder Close', 'Demo Crescent'];

export async function seedPeople(c: pg.PoolClient, o: {
  today: string; hrUser: number; hrName: string; managers: Record<string, { id: number; userId: number }>; loc: Record<string, number>;
  emps: { id: number; home: string; role: string; name: string }[];
}) {
  const { today, hrUser, hrName, managers, loc, emps } = o;

  // Personal details, emergency contacts and the "started" history line for everyone
  let phone = 500;
  for (const [i, e] of emps.entries()) {
    const [first, last] = e.name.split(' ');
    await c.query(`UPDATE employee SET personal_email=$2, address_line1=$3, town=$4, postcode=$5 WHERE id=$1`,
      [e.id, `${first}.${last}.home@example.com`.toLowerCase(), `${(i % 90) + 1} ${STREETS[i % STREETS.length]}`, 'Testby (fictional)', `ZZ99 ${(i % 9) + 1}${'ABDEFGHJLNPQRSTUWXYZ'[i % 20]}${'ABDEFGHJLNPQRSTUWXYZ'[(i * 7) % 20]}`]);
    await c.query(`INSERT INTO emergency_contact (employee_id, name, relationship, phone, priority, updated_by) VALUES ($1,$2,$3,$4,1,$5)`,
      [e.id, `${CONTACT_FIRST[i % CONTACT_FIRST.length]} ${last}`, RELATIONSHIPS[i % RELATIONSHIPS.length], `07700 900${String(phone++).padStart(3, '0')}`, hrUser]);
    const r = await one(c, `SELECT e.start_date, e.contract_type, e.contracted_minutes_week, jr.name AS job, l.name AS home FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN location l ON l.id=e.base_location_id WHERE e.id=$1`, [e.id]);
    await c.query(`INSERT INTO employment_history (employee_id, effective_date, change_type, summary, after, recorded_by, recorded_by_name) VALUES ($1,$2,'started',$3,$4,$5,$6)`,
      [e.id, r!.start_date, `Started as ${r!.job} at ${r!.home}`, JSON.stringify({ jobRole: r!.job, baseHome: r!.home }), hrUser, hrName]);
  }

  // Availability: a few people have told us about days they cannot work. Chosen days have no rota shifts,
  // so the generated rota stays consistent; the rota will warn if someone is later put on those days.
  const pickFrom = (home: string, role: string, i: number) => emps.filter((e) => e.home === home && e.role === role)[i];
  const availFor = async (e: { id: number } | undefined, kind: 'unavailable' | 'limited', note: string) => {
    if (!e) return;
    const used = new Set((await q(c, `SELECT DISTINCT shift_date FROM shift WHERE employee_id=$1`, [e.id])).map((r) => isoWeekday(r.shift_date)));
    const free = [1, 2, 3, 4, 5, 6, 7].find((d) => !used.has(d));
    if (!free) return;
    await c.query(`INSERT INTO availability (employee_id, weekday, state, earliest, latest, note, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [e.id, free, kind, kind === 'limited' ? '09:00' : null, kind === 'limited' ? '15:00' : null, note, hrUser]);
  };
  await availFor(pickFrom('COURT', 'CARE_ASSISTANT', 7), 'unavailable', 'College course (fictional)');
  await availFor(pickFrom('COURT', 'CARE_ASSISTANT', 8), 'limited', 'School run (fictional)');
  await availFor(pickFrom('COURT', 'KITCHEN_ASSISTANT', 1), 'unavailable', 'Second job (fictional)');
  await availFor(pickFrom('MANOR', 'CARE_ASSISTANT', 6), 'unavailable', 'Caring for a relative (fictional)');
  await availFor(pickFrom('LODGE', 'HOUSEKEEPER', 1), 'unavailable', '');

  // Holiday: entitlements are NOT assumed. Three people have a fictional HR-entered figure so balances can be seen.
  const yearStart = `${today.slice(0, 4)}-01-01`;
  const court = (r: string, i: number) => pickFrom('COURT', r, i);
  for (const [e, hours] of [[court('CARE_ASSISTANT', 9), 150], [court('CARE_ASSISTANT', 10), 120], [court('SENIOR_CARE_ASSISTANT', 0), 168]] as const) {
    if (!e) continue;
    await c.query(`INSERT INTO leave_entitlement (employee_id, year_start, entitlement_minutes, note, set_by) VALUES ($1,$2,$3,'Fictional example figure for testing, not an Ashmere entitlement',$4)`, [e.id, yearStart, hours * 60, hrUser]);
  }
  const past = addDays(today, -25);
  const reqs: [any, string, string, number, string, string | null][] = [
    [court('CARE_ASSISTANT', 9), addDays(today, 40), addDays(today, 44), 30 * 60, 'requested', null],
    [court('CARE_ASSISTANT', 10), addDays(today, 50), addDays(today, 51), 15 * 60, 'requested', null],
    [court('CARE_ASSISTANT', 9), addDays(past, -10), addDays(past, -8), 22.5 * 60, 'approved', 'Enjoy the break'],
    [court('SENIOR_CARE_ASSISTANT', 0), addDays(past, -5), addDays(past, -5), 7.5 * 60, 'declined', 'Two Seniors already off that day (fictional)'],
  ];
  for (const [e, s, en, m, st, note] of reqs) {
    if (!e) continue;
    await c.query(`INSERT INTO leave_request (employee_id, start_date, end_date, minutes, note, status, requested_by, requested_at, decided_by, decided_at, decision_note)
        VALUES ($1,$2,$3,$4,'',$5,(SELECT id FROM user_account WHERE employee_id=$1),now() - interval '20 days',$6,$7,$8)`,
      [e.id, s, en, m, st, st === 'requested' ? null : managers.COURT.userId, st === 'requested' ? null : new Date(Date.now() - 15 * 86400000), note]);
  }

  // A sickness report waiting for the Sutton Court manager
  const reporter = court('CARE_ASSISTANT', 11);
  if (reporter) await c.query(`INSERT INTO sickness_report (employee_id, first_day, expected_return, message) VALUES ($1,$2,$3,'Woke up with a temperature (fictional)')`, [reporter.id, addDays(today, 1), addDays(today, 3)]);

  // Documents (tiny generated PDFs)
  const doc = async (empId: number, category: string, title: string, access: string, lines: string[], expires?: string) => {
    const pdf = simplePdf(['FICTIONAL TEST DOCUMENT - not a real record', '', ...lines]);
    await c.query(`INSERT INTO employee_document (employee_id, category, title, file_name, mime_type, size_bytes, sha256, content, access, expires_on, uploaded_by, uploaded_by_name)
        VALUES ($1,$2,$3,$4,'application/pdf',$5,$6,$7,$8,$9,$10,$11)`,
      [empId, category, title, title.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.pdf', pdf.length, crypto.createHash('sha256').update(pdf).digest('hex'), pdf, access, expires ?? null, hrUser, hrName]);
  };
  for (const e of [court('CARE_ASSISTANT', 0), court('CARE_ASSISTANT', 9), court('SENIOR_CARE_ASSISTANT', 0), pickFrom('MANOR', 'CHEF', 0)]) {
    if (!e) continue;
    await doc(e.id, 'CONTRACT', 'Statement of main terms', 'employee', [`Employee: ${e.name}`, 'Example contract summary for testing.']);
    await doc(e.id, 'TRAINING', 'Moving and handling certificate', 'employee', [`Awarded to ${e.name}`, 'Example certificate for testing.'], addDays(today, 200));
    await doc(e.id, 'IDENTITY', 'Right to work check', 'hr', [`Employee: ${e.name}`, 'Example HR-only record for testing.']);
  }
  const sup = court('CARE_ASSISTANT', 0);
  if (sup) await doc(sup.id, 'OTHER', 'Manager notes', 'managers', ['Example note visible to managers and HR only.']);

  // A leaver (not on the rota) and a new starter whose sign-in has not been set up yet
  const extra = async (first: string, last: string, home: string, role: string, minutes: number, start: string, status: string, end: string | null) => {
    const no = (await one(c, `SELECT 'AW-' || lpad((max(substring(employee_no from 4)::int) + 1)::text, 4, '0') AS no FROM employee`))!.no;
    const jr = (await one(c, `SELECT id, name FROM job_role WHERE code=$1`, [role]))!;
    const r = await one(c, `INSERT INTO employee (employee_no, first_name, last_name, email, phone, base_location_id, job_role_id, contract_type, contracted_minutes_week, start_date, employment_status, end_date, is_active, personal_email, address_line1, town, postcode, payroll_reference)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'contracted',$8,$9,$10,$11,$12,$13,'3 Sample Street','Testby (fictional)','ZZ99 3SS',$14) RETURNING id`,
      [no, first, last, `${first}.${last}@example.test`.toLowerCase(), `07700 900${String(phone++).padStart(3, '0')}`, loc[home], jr.id, minutes, start, status, end, status !== 'left',
        `${first}.${last}.home@example.com`.toLowerCase(), start <= today ? `TEST-${no.replace(/\D/g, '')}` : null]);
    await c.query(`INSERT INTO employee_location_authorisation (employee_id, location_id, granted_by, granted_by_name, reason) VALUES ($1,$2,$3,$4,'Base home')`, [r!.id, loc[home], hrUser, hrName]);
    await c.query(`INSERT INTO employment_history (employee_id, effective_date, change_type, summary, recorded_by, recorded_by_name) VALUES ($1,$2,'started',$3,$4,$5)`, [r!.id, start, `Started as ${jr.name}`, hrUser, hrName]);
    return r!.id as number;
  };
  const leaver = await extra('Tegan', 'Selston', 'COURT', 'CARE_ASSISTANT', 30 * 60, addDays(today, -700), 'left', addDays(today, -40));
  await c.query(`INSERT INTO employment_history (employee_id, effective_date, change_type, summary, reason, recorded_by, recorded_by_name) VALUES ($1,$2,'left',$3,'Resigned (fictional)',$4,$5)`,
    [leaver, addDays(today, -40), `Leaving: last working day ${addDays(today, -40)}`, hrUser, hrName]);
  const starter = await extra('Wesley', 'Oakes', 'COURT', 'CARE_ASSISTANT', 22.5 * 60, addDays(today, 14), 'active', null);
  // Sign-in created but not yet set up (HR issues a setup code from the profile)
  await c.query(`INSERT INTO user_account (email, display_name, password_hash, employee_id, home_location_id, must_set_password) VALUES ($1,'Wesley Oakes',$2,$3,$4,true)`,
    ['wesley.oakes@example.test', 'scrypt$16384$8$1$AAAA$AAAA', starter, loc.COURT]);
  await c.query(`INSERT INTO user_role (user_id, role_code) SELECT id, 'STAFF' FROM user_account WHERE employee_id=$1`, [starter]);

  // Roles from the owner's training sheet that are not on the rota (activities, hairdresser, office, volunteer)
  await extra('Imogen', 'Hucknall', 'COURT', 'ACTIVITIES_COORDINATOR', 30 * 60, addDays(today, -420), 'active', null);
  await extra('Priya', 'Radford', 'COURT', 'HAIRDRESSER', 15 * 60, addDays(today, -260), 'active', null);
  await extra('Callum', 'Bestwood', 'LODGE', 'ACTIVITIES_COORDINATOR', 25 * 60, addDays(today, -610), 'active', null);
  await extra('Nadia', 'Gedling', 'MANOR', 'ADMINISTRATOR', 37.5 * 60, addDays(today, -900), 'active', null);
  await extra('Eli', 'Carlton', 'MANOR', 'VOLUNTEER', 6 * 60, addDays(today, -150), 'active', null);
}
