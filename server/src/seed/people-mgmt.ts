/**
 * Fictional data for stage 4 (people management): staff checks, probation, supervision and appraisal records with
 * agreed actions, example policies awaiting sign-off, vacancies with candidates, a recruitment administrator and the
 * new starter checklist for the fictional new starter.
 *
 * Nothing here is an Ashmere rule. Every date is a fictional value entered "as if by a manager"; no probation length,
 * supervision or appraisal frequency, recheck interval or sign-off deadline is implied. Policy text is placeholder
 * text and says so. References and certificate numbers are obviously fake (FICT-...).
 * No shift is changed. Deliberate gaps in staff checks are only given to people with no future shifts, so the
 * generated rota shows no new warnings.
 */
import type pg from 'pg';
import { one, q } from '../db/pool.ts';
import { addDays } from '../lib/time.ts';
import { simplePdf } from '../people/pdf.ts';
import { createOnboarding } from '../hr/recruitment.ts';

type Emp = { id: number; home: string; role: string; name: string; bank?: boolean };

const PLACEHOLDER = 'PLACEHOLDER TEXT FOR TESTING. This is not an Ashmere policy and must not be relied on. Ashmere will upload its own approved policies.';

export async function seedPeopleMgmt(c: pg.PoolClient, o: {
  today: string; hrUser: number; hrName: string; managers: Record<string, { id: number; userId: number }>; loc: Record<string, number>; emps: Emp[];
  mkUser: (email: string, name: string, employeeId: number | null, home: number | null, roles: [string, number | null][]) => Promise<number>;
}) {
  const { today, hrUser, hrName, managers, loc, emps, mkUser } = o;
  // Recruitment administrator for two homes only (granted per home)
  await mkUser('sam.kettering@example.test', 'Sam Kettering (Recruitment, fictional)', null, loc.HO, [['RECRUITER', loc.COURT], ['RECRUITER', loc.LODGE]]);
  const mgr: Record<string, { userId: number; name: string }> = {};
  for (const h of Object.keys(managers)) mgr[h] = { userId: managers[h].userId, name: (await one(c, `SELECT display_name FROM user_account WHERE id=$1`, [managers[h].userId]))!.display_name };

  // People with no shift from today on: only they get deliberate gaps, so the rota is unchanged
  const withFutureShifts = new Set((await q(c, `SELECT DISTINCT employee_id FROM shift WHERE employee_id IS NOT NULL AND deleted_at IS NULL AND shift_date >= $1`, [today])).map((r) => r.employee_id as number));
  const all = await q(c, `SELECT e.id, e.first_name || ' ' || e.last_name AS name, e.start_date, e.employment_status, jr.code AS role, l.code AS home
      FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN location l ON l.id=e.base_location_id ORDER BY e.id`);
  const current = all.filter((e) => e.employment_status !== 'left');
  const noShift = current.filter((e) => !withFutureShifts.has(e.id) && e.start_date <= today && !['MANAGER', 'DEPUTY_MANAGER'].includes(e.role));
  const starter = current.find((e) => e.start_date > today);

  // ---------------------------------------------------------------- staff checks (DBS, right to work, references)
  const check = async (empId: number, type: string, checkedOn: string, extra: { review?: string | null; expires?: string | null; outcome?: string; notes?: string } = {}) => {
    await c.query(`INSERT INTO compliance_record (employee_id, type_code, checked_on, expires_on, review_due, reference, hr_notes, outcome, checked_by, checked_by_name)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [empId, type, checkedOn, extra.expires ?? null, extra.review ?? null, type === 'REFS' ? '' : `FICT-${type}-${String(empId).padStart(5, '0')}`, extra.notes ?? 'Fictional record for testing.', extra.outcome ?? 'satisfactory', hrUser, hrName]);
  };
  const gapA = noShift[0], gapB = noShift[1];
  for (const [i, e] of current.entries()) {
    if (e.id === starter?.id) continue;
    const checked = e.start_date < addDays(today, -30) ? addDays(e.start_date, -14) : addDays(today, -30);
    // DBS: a fictional recheck date on some records, to show "due soon" and "overdue"
    if (e.id === gapA?.id) await check(e.id, 'DBS', addDays(today, -10), { outcome: 'pending', notes: 'Fictional: application sent, waiting for the certificate.' });
    else await check(e.id, 'DBS', checked, { review: i % 9 === 0 ? addDays(today, 10) : i % 7 === 0 ? addDays(today, 200 + i) : null });
    // Right to work: one fictional time-limited permission
    if (e.id === gapB?.id) await check(e.id, 'RTW', addDays(today, -400), { expires: addDays(today, -5), notes: 'Fictional: permission end date passed; follow-up check needed.' });
    else if (i % 17 === 5) await check(e.id, 'RTW', checked, { expires: addDays(today, 150), review: addDays(today, 120) });
    else await check(e.id, 'RTW', checked);
  }
  if (starter) {
    await check(starter.id, 'RTW', addDays(today, -6));
    await check(starter.id, 'DBS', addDays(today, -6), { outcome: 'pending', notes: 'Fictional: application submitted.' });
    await check(starter.id, 'REFS', addDays(today, -3), { notes: 'Fictional: two references received.' });
  }

  // ---------------------------------------------------------------- probation
  if (starter) {
    await c.query(`INSERT INTO probation (employee_id, start_date, planned_end_date, created_by, outcome_note) VALUES ($1,$2,$3,$4,'Fictional dates for testing; no probation length is assumed')`,
      [starter.id, starter.start_date, addDays(starter.start_date, 180), hrUser]);
  }
  // A recent starter on probation (not on the rota yet, so no shift changes)
  const no = (await one(c, `SELECT 'AW-' || lpad((max(substring(employee_no from 4)::int) + 1)::text, 4, '0') AS no FROM employee`))!.no;
  const ca = (await one(c, `SELECT id FROM job_role WHERE code='CARE_ASSISTANT'`))!.id;
  const hb = (await one(c, `INSERT INTO employee (employee_no, first_name, last_name, email, phone, base_location_id, job_role_id, contract_type, contracted_minutes_week, start_date, personal_email, address_line1, town, postcode)
      VALUES ($1,'Harriet','Bulwell','harriet.bulwell@example.test','07700 900940',$2,$3,'contracted',$4,$5,'harriet.bulwell.home@example.com','5 Sample Street','Testby (fictional)','ZZ99 5SS') RETURNING id`,
    [no, loc.LODGE, ca, 30 * 60, addDays(today, -70)]))!.id as number;
  await c.query(`INSERT INTO employee_location_authorisation (employee_id, location_id, granted_by, granted_by_name, reason) VALUES ($1,$2,$3,$4,'Base home')`, [hb, loc.LODGE, hrUser, hrName]);
  await c.query(`INSERT INTO employment_history (employee_id, effective_date, change_type, summary, recorded_by, recorded_by_name) VALUES ($1,$2,'started','Started as Care Assistant',$3,$4)`, [hb, addDays(today, -70), hrUser, hrName]);
  await mkUser('harriet.bulwell@example.test', 'Harriet Bulwell', hb, loc.LODGE, [['STAFF', null]]);
  await check(hb, 'RTW', addDays(today, -80));
  await check(hb, 'DBS', addDays(today, -78));
  await check(hb, 'REFS', addDays(today, -75), { notes: 'Fictional: two references received.' });
  const recent = [{ id: hb, home: 'LODGE' }];
  const probIds: Record<number, number> = {};
  for (const [i, e] of recent.entries()) {
    probIds[e.id] = (await one(c, `INSERT INTO probation (employee_id, start_date, planned_end_date, created_by, outcome_note) VALUES ($1,$2,$3,$4,'Fictional dates for testing') RETURNING id`,
      [e.id, addDays(today, -70), addDays(today, i === 0 ? 9 : 60), hrUser]))!.id;
  }
  // One completed probation in the past
  const passed = current.find((e) => e.role === 'CARE_ASSISTANT' && e.home === 'LODGE' && e.start_date <= addDays(today, -300));
  if (passed) {
    await c.query(`INSERT INTO probation (employee_id, start_date, planned_end_date, status, outcome_date, outcome_by, outcome_by_name, outcome_note, created_by) VALUES ($1,$2,$3,'passed',$3,$4,$5,'Fictional: completed successfully',$4)`,
      [passed.id, passed.start_date, addDays(passed.start_date, 180), managers.LODGE.userId, mgr.LODGE.name]);
  }

  // ---------------------------------------------------------------- supervision and appraisal records
  const review = async (e: { id: number; home: string }, kind: string, daysAgo: number, nextDue: string | null, summary: string, opts: { privateNotes?: string; shared?: boolean; ack?: boolean; comment?: string; probationId?: number; actions?: [string, 'employee' | 'manager', number | null, boolean?][] } = {}) => {
    const m = mgr[e.home];
    const date = addDays(today, -daysAgo);
    const sharedAt = opts.shared === false ? null : new Date(Date.parse(date) + 17 * 3600e3);
    const r = await one(c, `INSERT INTO people_review (employee_id, kind, probation_id, location_id, meeting_date, conducted_by, conducted_by_name, summary, private_notes, next_due, shared_at, acknowledged_at, employee_comment)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [e.id, kind, opts.probationId ?? null, loc[e.home], date, m.userId, m.name, summary, opts.privateNotes ?? '', nextDue, sharedAt,
        opts.ack && sharedAt ? new Date(sharedAt.getTime() + 20 * 3600e3) : null, opts.comment ?? null]);
    for (const [desc, owner, dueIn, done] of opts.actions ?? []) {
      await c.query(`INSERT INTO agreed_action (employee_id, review_id, description, owner_kind, due_date, status, done_at, done_by, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [e.id, r!.id, desc, owner, dueIn == null ? null : addDays(today, dueIn), done ? 'done' : 'open', done ? new Date(Date.parse(addDays(today, -2))) : null, done ? m.userId : null, m.userId]);
    }
    return r!.id as number;
  };
  const staffOnRota = current.filter((e) => e.id !== starter?.id && !['MANAGER'].includes(e.role) && emps.some((x) => x.id === e.id));
  for (const [i, e] of staffOnRota.entries()) {
    const pattern = i % 6;
    if (pattern === 5) continue; // no supervision recorded yet: shows "not set"
    const daysAgo = 20 + (i * 7) % 70;
    const next = pattern === 0 ? addDays(today, -3 - (i % 10)) : pattern === 1 ? addDays(today, 4 + (i % 8)) : pattern === 4 ? null : addDays(today, 30 + (i % 40));
    const first = i < 12;
    await review(e, 'supervision', daysAgo, next,
      first ? 'Fictional example. Discussed wellbeing, recent shifts and training. No concerns raised.' : 'Fictional example summary for testing.',
      { privateNotes: first ? 'Fictional manager-only note: follow up on rota preferences.' : '', ack: i % 3 !== 0, comment: i % 5 === 1 ? 'Thanks, all fine (fictional).' : undefined,
        actions: first ? [['Complete the online safeguarding refresher', 'employee', i % 2 ? -4 : 14, i % 4 === 3], ['Look at day-shift options for next month', 'manager', 21, false]] : [] });
    if (i % 4 === 0) {
      await review(e, 'appraisal', 150 + (i % 60), i % 8 === 0 ? addDays(today, 200) : addDays(today, -1 - (i % 20)), 'Fictional appraisal summary: objectives for the year agreed.',
        { ack: true, actions: [['Shadow a senior on a medication round', 'employee', 60, false]] });
    }
  }
  for (const e of recent) {
    await review(e, 'probation_review', 25, addDays(today, 5), 'Fictional probation review: settling in well, training on track.', { probationId: probIds[e.id], ack: false,
      privateNotes: 'Fictional: check references file is complete before confirming.', actions: [['Finish the remaining induction workbook', 'employee', 7, false]] });
  }

  // A few HR confidential notes (visible only with review.confidential): three supervisions and the recent starter's probation review
  await c.query(`UPDATE people_review SET hr_confidential_notes='Fictional HR confidential note: occupational health referral discussed with HR.' WHERE id IN (SELECT id FROM people_review WHERE kind='supervision' ORDER BY id LIMIT 3)`);
  await c.query(`UPDATE people_review SET hr_confidential_notes='Fictional HR confidential note: reasonable adjustment agreed with HR.' WHERE kind='probation_review'`);

  // ---------------------------------------------------------------- example policies
  const roleId = async (code: string) => (await one(c, `SELECT id FROM job_role WHERE code=$1`, [code]))!.id as number;
  const policy = async (code: string, title: string, category: string, audience: string[], versions: { label: string; daysAgo: number; due: number | null; signedShare: number; summary: string; pdf?: boolean }[]) => {
    const p = (await one(c, `INSERT INTO policy (code, title, category, is_example, created_by) VALUES ($1,$2,$3,true,$4) RETURNING id`, [code, title, category, hrUser]))!.id;
    for (const r of audience) await c.query(`INSERT INTO policy_audience VALUES ($1,$2)`, [p, await roleId(r)]);
    for (const v of versions) {
      const body = `${title} (version ${v.label})\n\n${PLACEHOLDER}\n\n1. Example section heading\nExample wording used only to test reading and signing in the Staff App.\n\n2. Another example section\nMore placeholder wording.`;
      const pdf = v.pdf ? simplePdf([`${title} (version ${v.label})`, PLACEHOLDER]) : null;
      const pub = new Date(Date.parse(addDays(today, -v.daysAgo)) + 9 * 3600e3);
      const vid = (await one(c, `INSERT INTO policy_version (policy_id, version_label, effective_date, body, document_name, document_mime, document, change_summary, requires_signoff, signoff_due, published_at, published_by, published_by_name)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true,$9,$10,$11,$12) RETURNING id`,
        [p, v.label, addDays(today, -v.daysAgo), body, pdf ? `${code.toLowerCase()}-v${v.label}.pdf` : null, pdf ? 'application/pdf' : null, pdf, v.summary, v.due == null ? null : addDays(today, v.due), pub, hrUser, hrName]))!.id;
      const who = await q(c, `SELECT e.id, e.start_date, ua.id AS user_id FROM employee e JOIN user_account ua ON ua.employee_id=e.id
          WHERE e.employment_status <> 'left' AND e.start_date <= $2 AND ($1::text[] = '{}' OR e.job_role_id IN (SELECT id FROM job_role WHERE code = ANY($1))) ORDER BY e.id`, [audience, today]);
      for (const [i, w] of who.entries()) {
        // Recent starters have not signed the latest versions yet
        if (v.due != null && w.start_date > addDays(today, -100)) continue;
        if ((i * 37) % 100 < v.signedShare * 100) await c.query(`INSERT INTO policy_acknowledgement (version_id, employee_id, user_id, acknowledged_at) VALUES ($1,$2,$3,$4)`, [vid, w.id, w.user_id, new Date(pub.getTime() + (1 + (i % 9)) * 86400e3)]);
      }
    }
  };
  await policy('EXAMPLE_LONE_WORKING', 'Example: Lone working (placeholder)', 'Health and safety (example)', [], [
    { label: '1.0', daysAgo: 200, due: null, signedShare: 0.9, summary: 'First version (fictional).' },
    { label: '1.1', daysAgo: 12, due: 16, signedShare: 0.55, summary: 'Example change: contact numbers section reworded (fictional).' },
  ]);
  await policy('EXAMPLE_MEDICATION', 'Example: Medication handling (placeholder)', 'Care practice (example)', ['MANAGER', 'DEPUTY_MANAGER', 'SENIOR_CARE_ASSISTANT', 'SECOND_SENIOR'], [
    { label: '2.0', daysAgo: 40, due: -5, signedShare: 0.7, summary: 'Example review (fictional).', pdf: true },
  ]);
  await policy('EXAMPLE_UNIFORM', 'Example: Uniform and appearance (placeholder)', 'Workplace (example)', [], [
    { label: '1.0', daysAgo: 300, due: null, signedShare: 1, summary: 'First version (fictional).' },
  ]);

  // ---------------------------------------------------------------- recruitment
  const vacancy = async (home: string, role: string, title: string, status: string, positions: number, minutes: number | null, closesIn: number | null, contract = 'contracted') =>
    (await one(c, `INSERT INTO vacancy (title, job_role_id, location_id, contract_type, minutes_week, positions, status, closes_on, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Fictional vacancy for testing',$9) RETURNING id`,
      [title, await roleId(role), loc[home], contract, minutes, positions, status, closesIn == null ? null : addDays(today, closesIn), hrUser]))!.id as number;
  let phone = 950;
  const cand = async (vacancyId: number, first: string, last: string, stage: string, source: string, events: [string, string, number][], interviewIn?: number) => {
    const id = (await one(c, `INSERT INTO candidate (vacancy_id, first_name, last_name, email, phone, source, stage, interview_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [vacancyId, first, last, `${first}.${last}.cand@example.test`.toLowerCase(), `07700 900${phone++}`, source, stage, interviewIn == null ? null : new Date(Date.parse(addDays(today, interviewIn)) + 10 * 3600e3), hrUser]))!.id;
    let from: string | null = null;
    for (const [to, detail, daysAgo] of events) {
      await c.query(`INSERT INTO candidate_event (candidate_id, kind, from_stage, to_stage, detail, by_user, by_name, at) VALUES ($1,'stage',$2,$3,$4,$5,$6,$7)`, [id, from, to, detail, hrUser, hrName, new Date(Date.parse(addDays(today, -daysAgo)) + 11 * 3600e3)]);
      from = to;
    }
    return id;
  };
  const v1 = await vacancy('COURT', 'CARE_ASSISTANT', 'Care assistant (nights)', 'open', 2, 30 * 60, 21);
  await cand(v1, 'Imogen', 'Farnsfield', 'applied', 'Job board (fictional)', [['applied', 'Source: Job board (fictional)', 3]]);
  await cand(v1, 'Callum', 'Bestwood', 'shortlisted', 'Referral (fictional)', [['applied', '', 9], ['shortlisted', '', 6]]);
  await cand(v1, 'Priya', 'Ravenshead', 'interview', 'Job board (fictional)', [['applied', '', 12], ['shortlisted', '', 9], ['interview', 'Interview booked', 7]], 2);
  await cand(v1, 'Dylan', 'Kimberley', 'accepted', 'Walk-in (fictional)', [['applied', '', 20], ['interview', '', 15], ['offered', 'Offer made subject to checks', 8], ['accepted', 'Offer accepted', 6]]);
  await cand(v1, 'Erin', 'Lowdham', 'rejected', 'Job board (fictional)', [['applied', '', 18], ['rejected', 'Not progressed: availability did not match (fictional)', 14]]);
  const v2 = await vacancy('LODGE', 'KITCHEN_ASSISTANT', 'Kitchen assistant (weekends)', 'open', 1, 15 * 60, 14);
  await cand(v2, 'Owen', 'Calverton', 'interview', 'Job board (fictional)', [['applied', '', 6], ['interview', 'Interview booked', 2]], 5);
  await cand(v2, 'Ruby', 'Epperstone', 'applied', 'Website (fictional)', [['applied', '', 1]]);
  await vacancy('MANOR', 'HOUSEKEEPER', 'Housekeeper', 'draft', 1, 22.5 * 60, null);
  await vacancy('COURT', 'CARE_ASSISTANT', 'Bank care assistant', 'closed', 3, null, -30, 'bank');
  if (starter) {
    const v4 = await vacancy('COURT', 'CARE_ASSISTANT', 'Care assistant (days)', 'filled', 1, 22.5 * 60, -20);
    const sc = await cand(v4, starter.name.split(' ')[0], starter.name.split(' ').slice(1).join(' '), 'started', 'Job board (fictional)', [['applied', '', 45], ['interview', '', 35], ['offered', '', 28], ['accepted', '', 26], ['started', 'Employee record created', 25]]);
    await c.query(`UPDATE candidate SET employee_id=$2, email=(SELECT email FROM employee WHERE id=$2) WHERE id=$1`, [sc, starter.id]);
    await createOnboarding(c, starter.id);
    await c.query(`UPDATE onboarding_task SET status='done', done_by=$2, done_by_name=$3, done_at=$4 WHERE employee_id=$1 AND kind='other'`, [starter.id, hrUser, hrName, new Date(Date.parse(addDays(today, -5)) + 10 * 3600e3)]);
  }
}
