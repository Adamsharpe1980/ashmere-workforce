/**
 * Fictional data for stage 3 (HR programme): a training lead, example courses and competencies, training records,
 * attendance (clocking) for the last week at Sutton Court, a correction request, absence and return-to-work
 * examples, a holiday cancellation request and a carry-over figure.
 *
 * Nothing here is an Ashmere rule. Courses, requirements and competencies are marked as examples, no renewal
 * interval is set, and any expiry date is a fictional "as printed on the certificate" value.
 * The generated rota is not changed: no future shift is vacated by this file.
 */
import crypto from 'node:crypto';
import type pg from 'pg';
import { one, q } from '../db/pool.ts';
import { addDays } from '../lib/time.ts';
import { now } from '../lib/clock.ts';
import { simplePdf } from '../people/pdf.ts';
import { recomputeAttendance } from '../hr/attendance.ts';

type Emp = { id: number; home: string; role: string; name: string; bank?: boolean };

const COURSES: { code: string; name: string; category: string; delivery: string; duty?: string; roles: string[] }[] = [
  { code: 'MH', name: 'Moving and handling', category: 'Care practice', delivery: 'practical', roles: ['MANAGER', 'DEPUTY_MANAGER', 'SENIOR_CARE_ASSISTANT', 'SECOND_SENIOR', 'CARE_ASSISTANT'] },
  { code: 'MED', name: 'Medication administration', category: 'Care practice', delivery: 'mixed', duty: 'Medication administration', roles: ['MANAGER', 'DEPUTY_MANAGER', 'SENIOR_CARE_ASSISTANT', 'SECOND_SENIOR'] },
  { code: 'SG', name: 'Safeguarding adults', category: 'Care practice', delivery: 'online', roles: ['MANAGER', 'DEPUTY_MANAGER', 'SENIOR_CARE_ASSISTANT', 'SECOND_SENIOR', 'CARE_ASSISTANT'] },
  { code: 'IPC', name: 'Infection prevention and control', category: 'Health and safety', delivery: 'online', roles: ['SENIOR_CARE_ASSISTANT', 'SECOND_SENIOR', 'CARE_ASSISTANT', 'HOUSEKEEPER', 'DOMESTIC'] },
  { code: 'FIRE', name: 'Fire safety awareness', category: 'Health and safety', delivery: 'classroom', roles: ['MANAGER', 'DEPUTY_MANAGER', 'SENIOR_CARE_ASSISTANT', 'SECOND_SENIOR', 'CARE_ASSISTANT', 'CHEF', 'KITCHEN_ASSISTANT', 'HOUSEKEEPER', 'DOMESTIC', 'MAINTENANCE'] },
  { code: 'FOOD', name: 'Food hygiene', category: 'Kitchen', delivery: 'online', roles: ['CHEF', 'KITCHEN_ASSISTANT'] },
  { code: 'COSHH', name: 'Hazardous substances awareness', category: 'Health and safety', delivery: 'online', roles: ['HOUSEKEEPER', 'DOMESTIC', 'MAINTENANCE'] },
];
const COMPETENCIES: { code: string; name: string; description: string; roles: string[] }[] = [
  { code: 'MED-OBS', name: 'Medication administration (observed practice)', description: 'Observed by an assessor on shift. Example only.', roles: ['SENIOR_CARE_ASSISTANT', 'SECOND_SENIOR'] },
  { code: 'MH-OBS', name: 'Moving and handling (observed practice)', description: 'Observed use of equipment. Example only.', roles: ['CARE_ASSISTANT'] },
];

export async function seedHr(c: pg.PoolClient, o: {
  today: string; hrUser: number; hrName: string; managers: Record<string, { id: number; userId: number }>; loc: Record<string, number>; emps: Emp[];
  mkUser: (email: string, name: string, employeeId: number | null, home: number | null, roles: [string, number | null][]) => Promise<number>;
}) {
  const { today, hrUser, hrName, managers, loc, emps, mkUser } = o;
  const leadName = 'Morgan Ashby (Training and quality lead, fictional)';
  const lead = await mkUser('morgan.ashby@example.test', leadName, null, loc.HO, [['TRAINING_LEAD', null]]);

  // ---------------------------------------------------------------- training catalogue (examples, no renewal intervals)
  const role: Record<string, number> = {};
  for (const r of await q(c, `SELECT id, code FROM job_role`)) role[r.code] = r.id;
  const course: Record<string, number> = {};
  for (const [i, k] of COURSES.entries()) {
    course[k.code] = (await one(c, `INSERT INTO training_course (code, name, category, delivery, duty_tag, renewal_months, evidence_required, is_example, sort_order, updated_by)
        VALUES ($1,$2,$3,$4,$5,NULL,true,true,$6,$7) RETURNING id`, [k.code, k.name, k.category, k.delivery, k.duty ?? null, i + 1, lead]))!.id;
    for (const r of k.roles) if (role[r]) {
      await c.query(`INSERT INTO training_requirement (course_id, job_role_id, level, is_example, note, created_by) VALUES ($1,$2,'required',true,'Example requirement: owner to confirm',$3)`, [course[k.code], role[r], lead]);
    }
  }
  const comp: Record<string, number> = {};
  for (const [i, k] of COMPETENCIES.entries()) {
    comp[k.code] = (await one(c, `INSERT INTO competency (code, name, description, is_example, sort_order) VALUES ($1,$2,$3,true,$4) RETURNING id`, [k.code, k.name, k.description, i + 1]))!.id;
    for (const r of k.roles) await c.query(`INSERT INTO competency_requirement (competency_id, job_role_id, is_example) VALUES ($1,$2,true)`, [comp[k.code], role[r]]);
  }

  // ---------------------------------------------------------------- training records
  const pdfDoc = async (empId: number, title: string, by: number, byName: string) => {
    const pdf = simplePdf(['FICTIONAL TEST CERTIFICATE - not a real record', '', title]);
    return (await one(c, `INSERT INTO employee_document (employee_id, category, title, file_name, mime_type, size_bytes, sha256, content, access, uploaded_by, uploaded_by_name)
        VALUES ($1,'TRAINING',$2,$3,'application/pdf',$4,$5,$6,'employee',$7,$8) RETURNING id`,
      [empId, title, title.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.pdf', pdf.length, crypto.createHash('sha256').update(pdf).digest('hex'), pdf, by, byName]))!.id as number;
  };
  // People who can be put on Senior shifts (and so on the medication duty) all get a verified medication record,
  // so the existing rota keeps working without training warnings. Gaps are shown elsewhere in the matrix.
  const seniorCapable = new Set((await q(c, `SELECT DISTINCT employee_id FROM employee_authorised_role WHERE role_group='SENIOR' AND withdrawn_at IS NULL`)).map((r) => r.employee_id));
  const userOf = new Map((await q(c, `SELECT id, employee_id FROM user_account WHERE employee_id IS NOT NULL`)).map((r) => [r.employee_id, r.id]));
  let k = 0;
  for (const e of emps) {
    for (const crs of COURSES) {
      // Anyone who can cover a Senior shift holds the medication course, whatever their job role
      if (!crs.roles.includes(e.role) && !(crs.code === 'MED' && seniorCapable.has(e.id))) continue;
      k++;
      const mustBeValid = crs.code === 'MED';
      // Mix of states for the matrix: mostly verified, some missing, a few expired or due soon (dates as if printed on a certificate)
      const pattern = mustBeValid ? 0 : k % 23 === 0 ? 1 : k % 17 === 0 ? 2 : k % 19 === 0 ? 3 : k % 29 === 0 ? 4 : 0;
      if (pattern === 1) continue; // missing
      const completed = addDays(today, -(60 + (k * 13) % 500));
      let expires: string | null = null;
      if (pattern === 2) expires = addDays(today, -(5 + k % 40));          // expired
      if (pattern === 3) expires = addDays(today, 10 + k % 40);           // due soon
      const awaiting = pattern === 4;
      const certificate = await pdfDoc(e.id, `${crs.name} certificate`, awaiting ? userOf.get(e.id) ?? hrUser : hrUser, awaiting ? e.name : hrName);
      await c.query(`INSERT INTO training_record (employee_id, course_id, completed_on, expires_on, provider, certificate_document_id, status, submitted_via, submitted_by, submitted_at, verified_by, verified_by_name, verified_at, verification_note)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [e.id, course[crs.code], completed, expires && expires > completed ? expires : null, 'Example Training Ltd (fictional)', certificate,
          awaiting ? 'awaiting_verification' : 'verified', awaiting ? 'staff_app' : 'management', awaiting ? userOf.get(e.id) ?? null : hrUser,
          new Date(Date.parse(addDays(today, awaiting ? -2 : -50))), awaiting ? null : lead, awaiting ? null : leadName,
          awaiting ? null : new Date(Date.parse(addDays(today, -49))), awaiting ? null : 'Certificate checked (fictional)']);
    }
  }
  // One rejected submission
  const ca = emps.filter((e) => e.home === 'LODGE' && e.role === 'CARE_ASSISTANT');
  if (ca[3]) {
    const d = await pdfDoc(ca[3].id, 'Safeguarding adults certificate (unreadable)', userOf.get(ca[3].id) ?? hrUser, ca[3].name);
    await c.query(`INSERT INTO training_record (employee_id, course_id, completed_on, provider, certificate_document_id, status, submitted_via, submitted_by, verified_by, verified_by_name, verified_at, verification_note)
        VALUES ($1,$2,$3,'',$4,'rejected','staff_app',$5,$6,$7,now() - interval '1 day','The photo of the certificate cannot be read. Please upload a clearer copy (fictional).')`,
      [ca[3].id, course.SG, addDays(today, -20), d, userOf.get(ca[3].id) ?? null, lead, leadName]);
  }
  // Competency assessments: seniors observed as competent; one care assistant not yet competent
  let a = 0;
  for (const e of emps) {
    for (const cp of COMPETENCIES) {
      if (!cp.roles.includes(e.role)) continue;
      a++;
      if (cp.code === 'MH-OBS' && a % 4 === 0) continue; // not yet assessed
      const assessor = managers[e.home] ?? managers.COURT;
      const name = (await one(c, `SELECT display_name FROM user_account WHERE id=$1`, [assessor.userId]))!.display_name;
      const outcome = cp.code === 'MH-OBS' && a % 9 === 0 ? 'not_yet_competent' : 'competent';
      await c.query(`INSERT INTO competency_assessment (employee_id, competency_id, assessed_on, assessor_id, assessor_name, outcome, review_due, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [e.id, comp[cp.code], addDays(today, -(30 + a % 200)), assessor.userId, name, outcome, null,
          outcome === 'competent' ? 'Observed on shift (fictional)' : 'Needs another observed session using the standing hoist (fictional)']);
    }
  }

  // ---------------------------------------------------------------- attendance at all three homes for the last seven days
  const nowD = now();
  const shifts = await q(c, `SELECT id, employee_id, location_id, shift_date, start_at, end_at, unpaid_break_minutes, paid_break_minutes FROM shift
      WHERE location_id = ANY($1::int[]) AND employee_id IS NOT NULL AND status='published' AND deleted_at IS NULL AND shift_date BETWEEN $2 AND $3 ORDER BY start_at, id`,
    [[loc.LODGE, loc.COURT, loc.MANOR], addDays(today, -7), today]);
  const mgrOf = new Map(Object.entries(managers).map(([h, m]) => [loc[h], m.userId]));
  let i = 0;
  const openEmp = new Set<number>();
  let missingDone = false, correctionFor: { id: number; emp: number; shift: any } | null = null;
  for (const s of shifts) {
    if (s.start_at.getTime() > nowD.getTime()) continue;
    i++;
    if (i % 31 === 0) continue; // not clocked at all (shows in "not clocked in")
    const inProgress = s.end_at.getTime() > nowD.getTime();
    const late = i % 11 === 0 ? 12 + i % 20 : 0;
    const early = i % 23 === 0 ? 40 : 0;
    const extra = i % 13 === 0 ? 45 : 0;
    const clockIn = new Date(s.start_at.getTime() + (late ? late : -(3 + i % 6)) * 60000);
    let clockOut: Date | null = inProgress ? null : new Date(s.end_at.getTime() + (extra - early + (i % 4)) * 60000);
    // One forgotten clock-out yesterday, with a correction request from the person
    const forgot = !inProgress && !missingDone && s.shift_date === addDays(today, -1) && i % 5 === 0;
    if (forgot) { clockOut = null; missingDone = true; }
    if (!clockOut && !forgot && openEmp.has(s.employee_id)) continue;
    if (!clockOut && !forgot) openEmp.add(s.employee_id);
    const planned = Math.round((s.end_at - s.start_at) / 60000) - s.unpaid_break_minutes;
    const user = userOf.get(s.employee_id) ?? null;
    const r = await one(c, `INSERT INTO attendance_record (employee_id, shift_id, location_id, work_date, clock_in_at, clock_out_at, clock_in_by, clock_out_by, source,
          planned_start_at, planned_end_at, planned_paid_minutes, unpaid_break_minutes, exceptions, missing_alert_sent_at, left_open_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'staff_app',$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
      [s.employee_id, s.id, s.location_id, s.shift_date, clockIn, clockOut, user, clockOut ? user : null, s.start_at, s.end_at, planned, s.unpaid_break_minutes,
        forgot ? ['missing_clock_out'] : [], forgot ? new Date(s.end_at.getTime() + 3600000) : null, forgot ? new Date(s.end_at.getTime() + 10 * 3600000) : null]);
    await recomputeAttendance(c, r!.id);
    if (forgot) correctionFor = { id: r!.id, emp: s.employee_id, shift: s };
    // Older, tidy records have been reviewed by the manager
    if (!inProgress && !forgot && s.shift_date <= addDays(today, -4)) {
      const cur = (await one(c, `SELECT exceptions, worked_minutes, planned_paid_minutes FROM attendance_record WHERE id=$1`, [r!.id]))!;
      const hasExtra = cur.exceptions.includes('extra_time');
      await c.query(`UPDATE attendance_record SET status='approved', reviewed_by=$2, reviewed_at=$3, extra_decision=$4, approved_paid_minutes=$5, review_note=$6 WHERE id=$1`,
        [r!.id, mgrOf.get(s.location_id) ?? managers.COURT.userId, new Date(Date.parse(addDays(today, -2))), hasExtra ? 'accepted' : null, hasExtra ? cur.worked_minutes : Math.min(cur.worked_minutes, cur.planned_paid_minutes),
          cur.exceptions.length ? 'Checked with the person (fictional)' : '']);
    }
  }
  // The forgotten clock-out was set aside when the person next clocked in; they have asked for a correction
  if (correctionFor) {
    const out = new Date(correctionFor.shift.end_at.getTime() + 5 * 60000);
    await c.query(`INSERT INTO attendance_correction (employee_id, attendance_id, requested_out_at, reason, requested_by, requested_at) VALUES ($1,$2,$3,$4,$5,$6)`,
      [correctionFor.emp, correctionFor.id, out, 'I forgot to clock out when I left. I finished at the end of my shift (fictional).', userOf.get(correctionFor.emp) ?? null,
        new Date(correctionFor.shift.end_at.getTime() + 10 * 3600000)]);
  }

  // ---------------------------------------------------------------- absence: return-to-work examples (past dates only)
  const court = emps.filter((e) => e.home === 'COURT' && e.role === 'CARE_ASSISTANT');
  const closedWithRtw = emps.filter((e) => e.home === 'LODGE' && e.role === 'KITCHEN_ASSISTANT')[0];
  if (closedWithRtw) {
    const ab = await one(c, `INSERT INTO absence (employee_id, kind, start_date, end_date, notes, recorded_by, status, expected_return_date, actual_return_date, source, closed_by, closed_at)
        VALUES ($1,'sickness',$2,$3,'Phoned in (fictional)',$4,'closed',$5,$5,'manager',$4,$6) RETURNING id`,
      [closedWithRtw.id, addDays(today, -45), addDays(today, -41), managers.LODGE.userId, addDays(today, -40), new Date(Date.parse(addDays(today, -40)))]);
    await c.query(`INSERT INTO return_to_work (absence_id, meeting_date, conducted_by, conducted_by_name, fit_to_return, adjustments, notes) VALUES ($1,$2,$3,$4,'yes','','Feeling better, no support needed (fictional)')`,
      [ab!.id, addDays(today, -40), managers.LODGE.userId, (await one(c, `SELECT display_name FROM user_account WHERE id=$1`, [managers.LODGE.userId]))!.display_name]);
    await c.query(`INSERT INTO return_to_work_confidential (absence_id, detail) VALUES ($1,'Fictional confidential note: stomach virus, fully recovered.')`, [ab!.id]);
  }
  // Mark the existing sickness record from last week as closed, with the confidential reason, and no return-to-work yet
  await c.query(`UPDATE absence SET status='closed', expected_return_date=end_date + 1, actual_return_date=end_date + 1 WHERE status <> 'cancelled' AND end_date < $1`, [today]);
  for (const r of await q(c, `SELECT a.id FROM absence a WHERE a.end_date < $1 AND NOT EXISTS (SELECT 1 FROM absence_confidential x WHERE x.absence_id=a.id) AND NOT EXISTS (SELECT 1 FROM return_to_work w WHERE w.absence_id=a.id)`, [today])) {
    await c.query(`INSERT INTO absence_confidential (absence_id, detail) VALUES ($1,'Fictional confidential reason: migraine.')`, [r.id]);
  }
  // A long-term absence for someone with no shifts in the generated rota (so no shift is vacated)
  const longTerm = (await q(c, `SELECT e.id FROM employee e JOIN job_role jr ON jr.id=e.job_role_id WHERE e.base_location_id=$1 AND e.is_active AND jr.code NOT IN ('MANAGER','DEPUTY_MANAGER')
        AND NOT EXISTS (SELECT 1 FROM shift s WHERE s.employee_id=e.id AND s.shift_date >= $2 AND s.deleted_at IS NULL) ORDER BY e.id LIMIT 1`, [loc.MANOR, addDays(today, -35)]))[0];
  if (longTerm) {
    await c.query(`INSERT INTO absence (employee_id, kind, start_date, end_date, notes, recorded_by, status, expected_return_date, source)
        VALUES ($1,'sickness',$2,$3,'Fit note received (fictional)',$4,'open',$5,'manager')`,
      [longTerm.id, addDays(today, -35), addDays(today, 13), managers.MANOR.userId, addDays(today, 14)]);
  }

  // ---------------------------------------------------------------- holiday: carry-over, a cancellation request and some approved leave to fill the calendar
  const yearStart = `${today.slice(0, 4)}-01-01`;
  if (court[9]) await c.query(`INSERT INTO leave_carry_over (employee_id, year_start, minutes, note, set_by) VALUES ($1,$2,$3,'Fictional example figure for testing',$4)`, [court[9].id, yearStart, 7.5 * 60, hrUser]);
  if (court[10]) {
    await c.query(`INSERT INTO leave_request (employee_id, start_date, end_date, minutes, note, status, requested_by, requested_at, decided_by, decided_at, decision_note, cancel_reason, cancel_requested_at)
        VALUES ($1,$2,$3,$4,'','cancellation_requested',$5,now() - interval '30 days',$6,now() - interval '25 days','Approved (fictional)','Our trip has been called off (fictional)',now() - interval '1 day')`,
      [court[10].id, addDays(today, 60), addDays(today, 61), 15 * 60, userOf.get(court[10].id) ?? null, managers.COURT.userId]);
  }
  for (const [home, r, idx, from, days] of [['MANOR', 'CARE_ASSISTANT', 2, 45, 5], ['MANOR', 'CARE_ASSISTANT', 4, 47, 3], ['LODGE', 'HOUSEKEEPER', 0, 42, 4], ['COURT', 'CHEF', 0, 48, 2]] as const) {
    const e = emps.filter((x) => x.home === home && x.role === r)[idx];
    if (!e) continue;
    await c.query(`INSERT INTO leave_request (employee_id, start_date, end_date, minutes, note, status, requested_by, requested_at, decided_by, decided_at, decision_note)
        VALUES ($1,$2,$3,$4,'','approved',$5,now() - interval '20 days',$6,now() - interval '18 days','Approved (fictional)')`,
      [e.id, addDays(today, from), addDays(today, from + days - 1), days * 7.5 * 60, userOf.get(e.id) ?? null, managers[home].userId]);
  }
  // An overlapping request waiting at Manor, so the overlap warning can be seen
  const m3 = emps.filter((x) => x.home === 'MANOR' && x.role === 'CARE_ASSISTANT')[5];
  if (m3) await c.query(`INSERT INTO leave_request (employee_id, start_date, end_date, minutes, note, status, requested_by, requested_at) VALUES ($1,$2,$3,$4,'Family wedding (fictional)','requested',$5,now() - interval '2 days')`,
    [m3.id, addDays(today, 46), addDays(today, 48), 3 * 7.5 * 60, userOf.get(m3.id) ?? null]);
  void hrName;
}
