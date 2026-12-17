/**
 * People management (stage 4): probation, supervision and appraisals with agreed actions; staff checks and the rota
 * compliance check; policies and sign-off; recruitment and the new starter checklist. Permissions, the Staff App's
 * own-records-only rule, private notes, HR-only detail and the audit history are tested alongside each.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { accounts, addDays, auditFor, COURT, emailOfEmployee, freshApp, LODGE, login, MANOR, notificationsFor, one, q, today, type Client } from './helpers.ts';
import { getPool } from '../../server/src/db/pool.ts';
import { simplePdf } from '../../server/src/people/pdf.ts';

let app: FastifyInstance;
let acc: Awaited<ReturnType<typeof accounts>>;
const c: Record<string, Client> = {};
const db = () => getPool();
const s = (r: { status: number }) => r.status;
const used = new Set<number>();

beforeAll(async () => {
  app = await freshApp();
  acc = await accounts();
  for (const [k, email] of Object.entries(acc)) c[k] = await login(app, email);
  c.lead = await login(app, 'morgan.ashby@example.test');
  c.recruiter = await login(app, 'sam.kettering@example.test');
});
afterAll(async () => { await app.close(); });

/** A care assistant at a home with a Staff App sign-in, not used by another test here. */
async function staff(loc = COURT) {
  const rows = await q(db(), `SELECT e.id, ua.email FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN user_account ua ON ua.employee_id=e.id
      WHERE e.base_location_id=$1 AND jr.code='CARE_ASSISTANT' AND e.employment_status='active' AND e.start_date <= $2 AND NOT ua.must_set_password ORDER BY e.id`, [loc, today()]);
  const r = rows.find((x) => !used.has(x.id))!;
  used.add(r.id);
  return { id: r.id as number, client: await login(app, r.email), email: r.email as string };
}

describe('Probation, supervision and appraisals', () => {
  it('a manager records a supervision with private notes and actions; the employee sees the summary but never the private notes', async () => {
    const e = await staff();
    const r = await c.managerCourt.post('/reviews', { employeeId: e.id, kind: 'supervision', meetingDate: today(), summary: 'Talked about shifts (fictional).', privateNotes: 'SECRET-NOTE (fictional)',
      nextDue: addDays(today(), 40), share: true, actions: [{ description: 'Book safeguarding refresher', ownerKind: 'employee', dueDate: addDays(today(), 14) }] });
    expect(s(r)).toBe(200);
    const mine = await e.client.get('/me/reviews');
    const rev = mine.body.reviews.find((x: any) => x.id === r.body.id);
    expect(rev.summary).toContain('Talked about shifts');
    expect(JSON.stringify(mine.body)).not.toContain('SECRET-NOTE');
    expect(rev.actions).toHaveLength(1);
    const mgr = await c.managerCourt.get(`/people/${e.id}/reviews`);
    expect(mgr.body.reviews.find((x: any) => x.id === r.body.id).private_notes).toContain('SECRET-NOTE');
    expect(mgr.body.nextSupervision.due).toBe(addDays(today(), 40));
    expect((await notificationsFor(e.email)).some((n) => n.kind === 'review.shared')).toBe(true);
    expect((await auditFor('review.recorded', e.id)).length).toBeGreaterThan(0);
    expect(JSON.stringify(await auditFor('review.recorded', e.id))).not.toContain('SECRET-NOTE');
  });

  it('the employee acknowledges with a comment and marks their own action done, but not someone else\'s', async () => {
    const e = await staff(), other = await staff();
    const r = await c.managerCourt.post('/reviews', { employeeId: e.id, kind: 'supervision', meetingDate: today(), summary: 'Summary (fictional)', share: true,
      actions: [{ description: 'Mine', ownerKind: 'employee' }, { description: 'Manager to do', ownerKind: 'manager' }] });
    const act = await q(db(), `SELECT id, owner_kind FROM agreed_action WHERE review_id=$1`, [r.body.id]);
    const mine = act.find((a) => a.owner_kind === 'employee')!, theirs = act.find((a) => a.owner_kind === 'manager')!;
    expect(s(await e.client.post(`/me/reviews/${r.body.id}/acknowledge`, { comment: 'Thanks (fictional)' }))).toBe(200);
    expect(s(await e.client.post(`/me/reviews/${r.body.id}/acknowledge`, {}))).toBe(409);
    expect(s(await other.client.post(`/me/reviews/${r.body.id}/acknowledge`, {}))).toBe(404);
    expect(s(await other.client.post(`/me/agreed-actions/${mine.id}/done`))).toBe(404);
    expect(s(await e.client.post(`/me/agreed-actions/${theirs.id}/done`))).toBe(404);
    expect(s(await e.client.post(`/me/agreed-actions/${mine.id}/done`))).toBe(200);
    const row = await one(db(), `SELECT acknowledged_at, employee_comment FROM people_review WHERE id=$1`, [r.body.id]);
    expect(row!.acknowledged_at).not.toBeNull();
    expect(row!.employee_comment).toBe('Thanks (fictional)');
    // Once acknowledged the shared summary is fixed
    expect(s(await c.managerCourt.post(`/reviews/${r.body.id}`, { summary: 'Changed', reason: 'typo fix' }))).toBe(409);
    expect(s(await c.managerCourt.post(`/reviews/${r.body.id}`, { privateNotes: 'Later note (fictional)' }))).toBe(200);
  });

  it('an unshared meeting is invisible to the employee until it is shared', async () => {
    const e = await staff();
    const r = await c.managerCourt.post('/reviews', { employeeId: e.id, kind: 'appraisal', meetingDate: today(), summary: 'Draft (fictional)', share: false });
    expect((await e.client.get('/me/reviews')).body.reviews.some((x: any) => x.id === r.body.id)).toBe(false);
    expect(s(await e.client.post(`/me/reviews/${r.body.id}/acknowledge`, {}))).toBe(404);
    expect(s(await c.managerCourt.post(`/reviews/${r.body.id}`, { share: true }))).toBe(200);
    expect((await e.client.get('/me/reviews')).body.reviews.some((x: any) => x.id === r.body.id)).toBe(true);
  });

  it('probation: recorded with an entered end date, extended with a reason, closed with an outcome; nobody manages their own', async () => {
    const e = await staff(MANOR);
    expect(s(await c.managerManor.post('/probations', { employeeId: e.id, startDate: addDays(today(), -30), plannedEndDate: addDays(today(), -40) }))).toBe(400);
    const p = await c.managerManor.post('/probations', { employeeId: e.id, startDate: addDays(today(), -30), plannedEndDate: addDays(today(), 60) });
    expect(s(p)).toBe(200);
    expect(s(await c.managerManor.post('/probations', { employeeId: e.id, startDate: today(), plannedEndDate: addDays(today(), 90) }))).toBe(409);
    expect(s(await c.managerManor.post(`/probations/${p.body.id}/extend`, { extendTo: addDays(today(), 30), reason: 'Not later than the current end' }))).toBe(400);
    expect(s(await c.managerManor.post(`/probations/${p.body.id}/extend`, { extendTo: addDays(today(), 120), reason: 'More time for training (fictional)' }))).toBe(200);
    expect(s(await c.managerCourt.post(`/probations/${p.body.id}/close`, { outcome: 'passed', outcomeDate: today(), note: 'Not my home' }))).toBe(404);
    expect(s(await c.managerManor.post(`/probations/${p.body.id}/close`, { outcome: 'passed', outcomeDate: today(), note: 'Completed well (fictional)' }))).toBe(200);
    expect((await e.client.get('/me/reviews')).body.probation.status).toBe('passed');
    expect((await auditFor('probation.extended', e.id))).toHaveLength(1);
    // A manager's own probation cannot be managed by themselves
    const mgrEmp = (await one(db(), `SELECT employee_id FROM user_account WHERE email=$1`, [acc.managerCourt]))!.employee_id;
    expect(s(await c.managerCourt.post('/probations', { employeeId: mgrEmp, startDate: today(), plannedEndDate: addDays(today(), 90) }))).toBe(403);
    expect(s(await c.managerCourt.post('/reviews', { employeeId: mgrEmp, kind: 'supervision', meetingDate: today(), summary: 'x', share: false }))).toBe(403);
  });

  it('managers only see their own home; HR sees everyone; staff cannot use management routes', async () => {
    const e = await staff(MANOR);
    expect(s(await c.managerCourt.get(`/people/${e.id}/reviews`))).toBe(404);
    expect(s(await c.hr.get(`/people/${e.id}/reviews`))).toBe(200);
    const court = await c.managerCourt.get('/reviews');
    expect(court.body.rows.length).toBeGreaterThan(0);
    const homes = await q(db(), `SELECT DISTINCT l.name FROM employee e JOIN location l ON l.id=e.base_location_id WHERE e.id = ANY($1)`, [court.body.rows.map((r: any) => r.id)]);
    expect(homes.map((h) => h.name)).toEqual(['Sutton Court']);
    expect(s(await c.managerCourt.get(`/reviews?location=${MANOR}`))).toBe(403);
    expect((await c.hr.get('/reviews')).body.summary.people).toBeGreaterThan(court.body.summary.people);
    const st = await staff();
    expect(s(await st.client.get('/reviews'))).toBe(403);
    expect(s(await st.client.get(`/people/${e.id}/reviews`))).toBe(404);
    expect(s(await c.finance.get('/reviews'))).toBe(403);
  });

  it('the overview flags overdue, due-soon and not-set dates from what was entered', async () => {
    const e = await staff(LODGE);
    await c.managerLodge.post('/reviews', { employeeId: e.id, kind: 'supervision', meetingDate: addDays(today(), -60), summary: 'Old (fictional)', nextDue: addDays(today(), -2), share: false });
    let row = (await c.managerLodge.get('/reviews')).body.rows.find((r: any) => r.id === e.id);
    expect(row.supervision.state).toBe('overdue');
    await c.managerLodge.post('/reviews', { employeeId: e.id, kind: 'supervision', meetingDate: today(), summary: 'New (fictional)', nextDue: addDays(today(), 5), share: false });
    row = (await c.managerLodge.get('/reviews')).body.rows.find((r: any) => r.id === e.id);
    expect(row.supervision.state).toBe('due_soon');
  });
});

describe('Staff checks', () => {
  it('HR records a DBS check; the reference and notes are HR only; managers see the status; staff see their own status only', async () => {
    const e = await staff();
    const doc = { fileName: 'dbs.pdf', contentBase64: simplePdf(['FICTIONAL DBS']).toString('base64') };
    const r = await c.hr.post('/compliance/records', { employeeId: e.id, typeCode: 'DBS', checkedOn: today(), reviewDue: addDays(today(), 300), reference: 'FICT-REF-999', hrNotes: 'HR-ONLY-NOTE', outcome: 'satisfactory', document: doc });
    expect(s(r)).toBe(200);
    const hr = await c.hr.get(`/people/${e.id}/compliance`);
    const dbs = hr.body.checks.find((x: any) => x.code === 'DBS');
    expect(dbs.current.reference).toBe('FICT-REF-999');
    const mgr = await c.managerCourt.get(`/people/${e.id}/compliance`);
    expect(mgr.body.checks.find((x: any) => x.code === 'DBS').state).toBe('in_place');
    expect(JSON.stringify(mgr.body)).not.toContain('FICT-REF-999');
    expect(JSON.stringify(mgr.body)).not.toContain('HR-ONLY-NOTE');
    const docRow = await one(db(), `SELECT access, id FROM employee_document WHERE id=(SELECT document_id FROM compliance_record WHERE id=$1)`, [r.body.id]);
    expect(docRow!.access).toBe('hr');
    expect(s(await c.managerCourt.get(`/documents/${docRow!.id}/file`))).toBe(404);
    expect(s(await c.hr.get(`/documents/${docRow!.id}/file`))).toBe(200);
    const mine = await e.client.get('/me/checks');
    expect(mine.body.find((x: any) => x.name === 'DBS check').state).toBe('in_place');
    expect(JSON.stringify(mine.body)).not.toContain('FICT-REF-999');
    expect(JSON.stringify(await auditFor('compliance.recorded', e.id))).not.toContain('FICT-REF-999');
    // Managers cannot record checks; staff cannot read the management view
    expect(s(await c.managerCourt.post('/compliance/records', { employeeId: e.id, typeCode: 'RTW', checkedOn: today(), outcome: 'satisfactory' }))).toBe(403);
    expect(s(await e.client.get(`/people/${e.id}/compliance`))).toBe(404);
    expect(s(await c.managerManor.get(`/people/${e.id}/compliance`))).toBe(404);
  });

  it('a new record replaces the previous one; withdrawing leaves the check missing', async () => {
    const e = await staff();
    const first = (await one(db(), `SELECT id FROM compliance_record WHERE employee_id=$1 AND type_code='RTW' AND status='current'`, [e.id]))!.id;
    const r = await c.hr.post('/compliance/records', { employeeId: e.id, typeCode: 'RTW', checkedOn: today(), outcome: 'satisfactory' });
    expect((await one(db(), `SELECT status FROM compliance_record WHERE id=$1`, [first]))!.status).toBe('superseded');
    expect(s(await c.hr.post(`/compliance/records/${r.body.id}/withdraw`, { reason: 'Entered on the wrong person (fictional)' }))).toBe(200);
    expect((await c.hr.get(`/people/${e.id}/compliance`)).body.checks.find((x: any) => x.code === 'RTW').state).toBe('missing');
    expect(s(await c.hr.post('/compliance/records', { employeeId: e.id, typeCode: 'RTW', checkedOn: today(), outcome: 'needs_hr_review' }))).toBe(400);
    await c.hr.post('/compliance/records', { employeeId: e.id, typeCode: 'RTW', checkedOn: today(), outcome: 'satisfactory' });
  });

  it('the rota warns (or blocks, by setting) when a required check is not in place', async () => {
    const e = await staff();
    const st = await one(db(), `SELECT id FROM shift_type WHERE location_id=$1 AND code='E'`, [COURT]);
    const sh = await c.managerCourt.post('/shifts', { locationId: COURT, date: addDays(today(), 40), shiftTypeId: st!.id, roleGroup: 'CARE' });
    const codes = async () => ((await c.managerCourt.post(`/shifts/${sh.body.shifts[0].id}/check`, { employeeId: e.id })).body.checks ?? []).map((x: any) => `${x.code}:${x.level}`);
    expect(await codes()).not.toContain('COMPLIANCE_GAP:warning');
    await c.hr.post('/compliance/records', { employeeId: e.id, typeCode: 'DBS', checkedOn: today(), outcome: 'pending' });
    expect(await codes()).toContain('COMPLIANCE_GAP:warning');
    expect(s(await c.hr.put('/settings/compliance.rota_check', { value: 'block', reason: 'test the block (fictional)' }))).toBe(200);
    expect(await codes()).toContain('COMPLIANCE_GAP:block');
    await c.hr.put('/settings/compliance.rota_check', { value: 'off', reason: 'test off (fictional)' });
    expect((await codes()).some((x: string) => x.startsWith('COMPLIANCE_GAP'))).toBe(false);
    expect(s(await c.hr.put('/settings/compliance.rota_check', { value: 'sometimes', reason: 'bad value' }))).toBe(400);
    await c.hr.put('/settings/compliance.rota_check', { value: 'warning', reason: 'back to the example (fictional)' });
    await c.hr.post('/compliance/records', { employeeId: e.id, typeCode: 'DBS', checkedOn: today(), outcome: 'satisfactory' });
    expect(await codes()).not.toContain('COMPLIANCE_GAP:warning');
  });

  it('check types and the roles that need them can only be changed by HR, and are audited', async () => {
    expect(s(await c.managerCourt.post('/compliance/types', { name: 'Nursing registration', hasReference: true, jobRoleIds: [] }))).toBe(403);
    const r = await c.hr.post('/compliance/types', { name: 'Professional registration (fictional)', hasReference: true, jobRoleIds: [] });
    expect(s(r)).toBe(200);
    expect((await auditFor('compliance.type_added', r.body.code))).toHaveLength(1);
    const m = await c.hr.get('/compliance');
    expect(m.body.types.some((t: any) => t.code === r.body.code)).toBe(true);
  });
});

describe('Policies and sign-off', () => {
  it('HR publishes a version to chosen roles; only they are asked to sign; progress is counted by home', async () => {
    const roles = await q(db(), `SELECT id, code FROM job_role WHERE code IN ('CHEF','KITCHEN_ASSISTANT')`);
    const p = await c.hr.post('/policies', { title: 'Kitchen test policy (fictional)', category: 'Test', jobRoleIds: roles.map((r) => r.id) });
    expect(s(p)).toBe(200);
    const v = await c.hr.post(`/policies/${p.body.id}/versions`, { versionLabel: '1.0', effectiveDate: today(), body: 'Placeholder (fictional)', requiresSignoff: true, signoffDue: addDays(today(), 10), publish: true });
    expect(s(v)).toBe(200);
    const kitchen = await q(db(), `SELECT e.id FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN user_account ua ON ua.employee_id=e.id AND ua.is_active WHERE jr.code IN ('CHEF','KITCHEN_ASSISTANT') AND e.employment_status <> 'left'`);
    expect(v.body.notified).toBe(kitchen.length);
    const kEmail = await emailOfEmployee(kitchen[0].id);
    const k = await login(app, kEmail);
    const care = await staff();
    expect((await k.get('/me/policies')).body.policies.some((x: any) => x.version_id === v.body.id && x.toSign)).toBe(true);
    expect((await care.client.get('/me/policies')).body.policies.some((x: any) => x.version_id === v.body.id)).toBe(false);
    expect(s(await care.client.post(`/me/policy-versions/${v.body.id}/acknowledge`))).toBe(404);
    expect(s(await k.post(`/me/policy-versions/${v.body.id}/acknowledge`))).toBe(200);
    expect(s(await k.post(`/me/policy-versions/${v.body.id}/acknowledge`))).toBe(409);
    const det = await c.hr.get(`/policies/${p.body.id}`);
    expect(det.body.byHome.reduce((a: number, h: any) => a + h.signed, 0)).toBe(1);
    expect(det.body.people).toHaveLength(kitchen.length);
    // A manager sees their own home only
    const mgr = await c.managerCourt.get(`/policies/${p.body.id}`);
    expect(mgr.body.byHome.every((h: any) => h.locationId === COURT)).toBe(true);
    expect((await auditFor('policy.acknowledged')).length).toBeGreaterThan(0);
  });

  it('a new version needs signing again; old confirmations stay with the old version', async () => {
    const p = await c.hr.post('/policies', { title: 'Versioned test policy (fictional)', jobRoleIds: [] });
    const v1 = await c.hr.post(`/policies/${p.body.id}/versions`, { versionLabel: '1', effectiveDate: today(), body: 'v1 (fictional)', requiresSignoff: true, publish: true });
    const e = await staff();
    expect(s(await e.client.post(`/me/policy-versions/${v1.body.id}/acknowledge`))).toBe(200);
    expect(s(await c.hr.post(`/policies/${p.body.id}/versions`, { versionLabel: '1', effectiveDate: today(), body: 'dup', requiresSignoff: true, publish: true }))).toBe(409);
    const v2 = await c.hr.post(`/policies/${p.body.id}/versions`, { versionLabel: '2', effectiveDate: today(), body: 'v2 (fictional)', requiresSignoff: true, publish: false });
    // Draft: still on v1, nothing to sign
    expect((await e.client.get('/me/policies')).body.policies.find((x: any) => x.policy_id === p.body.id).version_id).toBe(v1.body.id);
    expect(s(await c.hr.post(`/policy-versions/${v2.body.id}/publish`))).toBe(200);
    const mine = (await e.client.get('/me/policies')).body.policies.find((x: any) => x.policy_id === p.body.id);
    expect(mine.version_id).toBe(v2.body.id);
    expect(mine.toSign).toBe(true);
    expect(s(await e.client.post(`/me/policy-versions/${v1.body.id}/acknowledge`))).toBe(404);
    expect((await one(db(), `SELECT count(*)::int AS n FROM policy_acknowledgement WHERE version_id=$1`, [v1.body.id]))!.n).toBeGreaterThan(0);
  });

  it('PDF versions: only PDFs are accepted, and staff can open them only when the policy applies to them', async () => {
    const roles = await q(db(), `SELECT id FROM job_role WHERE code='CHEF'`);
    const p = await c.lead.post('/policies', { title: 'Chef PDF test (fictional)', jobRoleIds: roles.map((r) => r.id) });
    expect(s(p)).toBe(200);
    expect(s(await c.lead.post(`/policies/${p.body.id}/versions`, { versionLabel: '1', effectiveDate: today(), document: { fileName: 'x.pdf', contentBase64: Buffer.from('not a pdf').toString('base64') }, requiresSignoff: true, publish: true }))).toBe(400);
    const v = await c.lead.post(`/policies/${p.body.id}/versions`, { versionLabel: '1', effectiveDate: today(), document: { fileName: 'chef.pdf', contentBase64: simplePdf(['FICTIONAL']).toString('base64') }, requiresSignoff: true, publish: true });
    expect(s(v)).toBe(200);
    const care = await staff();
    expect(s(await care.client.get(`/me/policy-versions/${v.body.id}/document`))).toBe(404);
    const chef = await one(db(), `SELECT ua.email FROM employee e JOIN job_role jr ON jr.id=e.job_role_id JOIN user_account ua ON ua.employee_id=e.id WHERE jr.code='CHEF' AND e.employment_status='active' LIMIT 1`);
    const ch = await login(app, chef!.email);
    expect(s(await ch.get(`/me/policy-versions/${v.body.id}/document`))).toBe(200);
    expect(s(await c.managerCourt.post('/policies', { title: 'Not allowed', jobRoleIds: [] }))).toBe(403);
  });
});

describe('Recruitment and new starters', () => {
  it('the fictional-data guard applies to candidates; stages follow the allowed path and are recorded', async () => {
    const v = await c.managerCourt.post('/recruitment/vacancies', { title: 'Test care assistant (fictional)', jobRoleId: (await one(db(), `SELECT id FROM job_role WHERE code='CARE_ASSISTANT'`))!.id, locationId: COURT, contractType: 'contracted', minutesWeek: 1800, positions: 1, status: 'open' });
    expect(s(v)).toBe(200);
    expect(s(await c.managerCourt.post(`/recruitment/vacancies/${v.body.id}/candidates`, { firstName: 'Real', lastName: 'Person', email: 'someone@gmail.com' }))).toBe(400);
    expect(s(await c.managerCourt.post(`/recruitment/vacancies/${v.body.id}/candidates`, { firstName: 'Real', lastName: 'Person', email: 'real.person@example.test', phone: '07123 456789' }))).toBe(400);
    const cand = await c.managerCourt.post(`/recruitment/vacancies/${v.body.id}/candidates`, { firstName: 'Tess', lastName: 'Candidate', email: 'tess.candidate@example.test', phone: '07700 900990', source: 'Test' });
    expect(s(cand)).toBe(200);
    expect(s(await c.managerCourt.post(`/recruitment/candidates/${cand.body.id}/stage`, { stage: 'accepted' }))).toBe(409);
    expect(s(await c.managerCourt.post(`/recruitment/candidates/${cand.body.id}/stage`, { stage: 'interview' }))).toBe(400);
    expect(s(await c.managerCourt.post(`/recruitment/candidates/${cand.body.id}/stage`, { stage: 'interview', interviewAt: new Date(Date.parse(addDays(today(), 2)) + 36e6).toISOString() }))).toBe(200);
    expect(s(await c.managerCourt.post(`/recruitment/candidates/${cand.body.id}/stage`, { stage: 'rejected' }))).toBe(400);
    expect(s(await c.managerCourt.post(`/recruitment/candidates/${cand.body.id}/stage`, { stage: 'offered' }))).toBe(200);
    const d = await c.managerCourt.get(`/recruitment/candidates/${cand.body.id}`);
    expect(d.body.events.map((e: any) => e.to_stage).filter(Boolean)).toEqual(['offered', 'interview', 'applied']);
    // Other homes cannot see it; the deputy (recruitment.view, no manage) can see but not change
    expect(s(await c.managerManor.get(`/recruitment/candidates/${cand.body.id}`))).toBe(404);
    expect(s(await c.deputyCourt.get(`/recruitment/candidates/${cand.body.id}`))).toBe(200);
    expect(s(await c.deputyCourt.post(`/recruitment/candidates/${cand.body.id}/stage`, { stage: 'accepted' }))).toBe(403);
    expect((await auditFor('candidate.stage', v.body.id)).length).toBe(2);
  });

  it('an accepted candidate becomes an employee record with a new starter checklist that ticks itself from the record', async () => {
    const cand = await one(db(), `SELECT c.id, c.vacancy_id FROM candidate c JOIN vacancy v ON v.id=c.vacancy_id WHERE c.stage='accepted' AND v.location_id=$1`, [COURT]);
    // The recruiter can manage recruitment but has no employee.manage, so cannot create the record
    expect(s(await c.recruiter.post(`/recruitment/candidates/${cand!.id}/start`, { startDate: addDays(today(), 21) }))).toBe(403);
    const r = await c.hr.post(`/recruitment/candidates/${cand!.id}/start`, { startDate: addDays(today(), 21) });
    expect(s(r)).toBe(200);
    expect(r.body.employeeNo).toMatch(/^AW-\d{4}$/);
    expect(s(await c.hr.post(`/recruitment/candidates/${cand!.id}/start`, { startDate: addDays(today(), 21) }))).toBe(409);
    const ob = await c.managerCourt.get(`/people/${r.body.employeeId}/onboarding`);
    expect(ob.body.tasks.length).toBeGreaterThan(3);
    const rtw = ob.body.tasks.find((t: any) => t.kind === 'compliance' && t.label.includes('Right to work'));
    expect(rtw.status).toBe('open');
    expect(ob.body.outstandingBeforeFirstShift).toBeGreaterThan(0);
    expect(s(await c.hr.post(`/onboarding-tasks/${rtw.id}`, { status: 'done' }))).toBe(409);
    await c.hr.post('/compliance/records', { employeeId: r.body.employeeId, typeCode: 'RTW', checkedOn: today(), outcome: 'satisfactory' });
    const ob2 = await c.managerCourt.get(`/people/${r.body.employeeId}/onboarding`);
    expect(ob2.body.tasks.find((t: any) => t.id === rtw.id).status).toBe('done');
    const manual = ob2.body.tasks.find((t: any) => !t.automatic);
    expect(s(await c.managerCourt.post(`/onboarding-tasks/${manual.id}`, { status: 'done' }))).toBe(200);
    expect(s(await c.managerManor.post(`/onboarding-tasks/${manual.id}`, { status: 'open' }))).toBe(404);
    expect(s(await c.managerCourt.post(`/onboarding-tasks/${manual.id}`, { status: 'not_needed' }))).toBe(400);
    expect((await c.hr.get('/recruitment/new-starters')).body.some((x: any) => x.id === r.body.employeeId)).toBe(true);
    // The rota warns about the missing DBS for the new starter
    const st = await one(db(), `SELECT id FROM shift_type WHERE location_id=$1 AND code='E'`, [COURT]);
    const sh = await c.managerCourt.post('/shifts', { locationId: COURT, date: addDays(today(), 30), shiftTypeId: st!.id, roleGroup: 'CARE' });
    const chk = await c.managerCourt.post(`/shifts/${sh.body.shifts[0].id}/check`, { employeeId: r.body.employeeId });
    expect(chk.body.checks.find((x: any) => x.code === 'COMPLIANCE_GAP').message).toContain('DBS');
  });

  it('the recruiter sees only the homes they are granted (Court and Lodge), and no staff checks; staff and finance see nothing', async () => {
    const all = await c.recruiter.get('/recruitment/vacancies');
    expect([...new Set(all.body.vacancies.map((v: any) => v.location_id))].sort()).toEqual([LODGE, COURT]);
    const manorVac = await one(db(), `SELECT id FROM vacancy WHERE location_id=$1 LIMIT 1`, [MANOR]);
    expect(s(await c.recruiter.get(`/recruitment/vacancies/${manorVac!.id}`))).toBe(404);
    expect(s(await c.recruiter.get(`/recruitment/vacancies?location=${MANOR}`))).toBe(403);
    expect(s(await c.recruiter.get('/compliance'))).toBe(403);
    expect(s(await c.recruiter.get('/reviews'))).toBe(403);
    expect(s(await c.recruiter.get('/people'))).toBe(403);
    const court = await c.managerCourt.get('/recruitment/vacancies');
    expect(court.body.vacancies.every((v: any) => v.location_id === COURT)).toBe(true);
    const st = await staff();
    expect(s(await st.client.get('/recruitment/vacancies'))).toBe(403);
    expect(s(await c.finance.get('/recruitment/vacancies'))).toBe(403);
  });

  it('people who can only view recruitment see names and stages, not candidates\' contact details', async () => {
    const v = await one(db(), `SELECT id FROM vacancy WHERE location_id=$1 AND title='Care assistant (nights)'`, [COURT]);
    const dep = await c.deputyCourt.get(`/recruitment/vacancies/${v!.id}`);
    expect(dep.body.candidates.length).toBeGreaterThan(0);
    expect(dep.body.candidates.every((x: any) => x.email === '' && x.phone === '' && x.contactHidden)).toBe(true);
    const one1 = await c.deputyCourt.get(`/recruitment/candidates/${dep.body.candidates[0].id}`);
    expect(one1.body.candidate.email).toBe('');
    const mgr = await c.managerCourt.get(`/recruitment/vacancies/${v!.id}`);
    expect(mgr.body.candidates.some((x: any) => x.email.endsWith('@example.test'))).toBe(true);
  });

  it('new starter readiness: awaiting checks until the required checks are in place, then ready for the first shift', async () => {
    const v = await c.hr.post('/recruitment/vacancies', { title: 'Readiness test (fictional)', jobRoleId: (await one(db(), `SELECT id FROM job_role WHERE code='CARE_ASSISTANT'`))!.id, locationId: LODGE, contractType: 'contracted', minutesWeek: 1200, positions: 1, status: 'open' });
    const cand = await c.hr.post(`/recruitment/vacancies/${v.body.id}/candidates`, { firstName: 'Rhea', lastName: 'Readiness', email: 'rhea.readiness@example.test' });
    for (const stage of ['shortlisted', 'offered', 'accepted']) expect(s(await c.hr.post(`/recruitment/candidates/${cand.body.id}/stage`, { stage }))).toBe(200);
    const st = await c.hr.post(`/recruitment/candidates/${cand.body.id}/start`, { startDate: addDays(today(), 14) });
    const r1 = (await c.managerLodge.get(`/people/${st.body.employeeId}/onboarding`)).body.readiness;
    expect(r1.status).toBe('awaiting_checks');
    expect(r1.missingChecks).toEqual(expect.arrayContaining(['DBS check', 'Right to work']));
    await c.hr.post('/compliance/records', { employeeId: st.body.employeeId, typeCode: 'RTW', checkedOn: today(), outcome: 'satisfactory' });
    await c.hr.post('/compliance/records', { employeeId: st.body.employeeId, typeCode: 'DBS', checkedOn: today(), outcome: 'pending' });
    expect((await c.managerLodge.get(`/people/${st.body.employeeId}/onboarding`)).body.readiness.missingChecks).toEqual(['DBS check']);
    await c.hr.post('/compliance/records', { employeeId: st.body.employeeId, typeCode: 'DBS', checkedOn: today(), outcome: 'satisfactory' });
    const r3 = (await c.managerLodge.get(`/people/${st.body.employeeId}/onboarding`)).body.readiness;
    expect(r3.status).toBe('ready');
    expect(r3.otherOpen).toBeGreaterThan(0);
    const list = (await c.hr.get('/recruitment/new-starters')).body.find((x: any) => x.id === st.body.employeeId);
    expect(list.readiness.status).toBe('ready');
  });
});

describe('HR confidential meeting notes (stage 4 review)', () => {
  it('three levels: the summary is shared, private notes are for managers and HR, HR confidential notes need review.confidential', async () => {
    const e = await staff(LODGE);
    expect(s(await c.managerLodge.post('/reviews', { employeeId: e.id, kind: 'supervision', meetingDate: today(), summary: 'x', hrConfidentialNotes: 'not allowed', share: false }))).toBe(403);
    const r = await c.hr.post('/reviews', { employeeId: e.id, kind: 'supervision', meetingDate: today(), summary: 'Shared summary (fictional)', privateNotes: 'MANAGER-PRIVATE', hrConfidentialNotes: 'HR-CONFIDENTIAL-XYZ', share: true });
    expect(s(r)).toBe(200);
    const hr = await c.hr.get(`/people/${e.id}/reviews`);
    expect(hr.body.reviews.find((x: any) => x.id === r.body.id).hr_confidential_notes).toBe('HR-CONFIDENTIAL-XYZ');
    expect((await auditFor('review.confidential_viewed', e.id)).length).toBeGreaterThan(0);
    const mgr = await c.managerLodge.get(`/people/${e.id}/reviews`);
    const mr = mgr.body.reviews.find((x: any) => x.id === r.body.id);
    expect(mr.private_notes).toBe('MANAGER-PRIVATE');
    expect('hr_confidential_notes' in mr).toBe(false);
    expect(JSON.stringify(mgr.body)).not.toContain('HR-CONFIDENTIAL-XYZ');
    expect(s(await c.managerLodge.post(`/reviews/${r.body.id}`, { hrConfidentialNotes: 'overwrite' }))).toBe(403);
    const mine = JSON.stringify((await e.client.get('/me/reviews')).body);
    expect(mine).toContain('Shared summary');
    expect(mine).not.toContain('MANAGER-PRIVATE');
    expect(mine).not.toContain('HR-CONFIDENTIAL-XYZ');
    expect(JSON.stringify(await auditFor('review.recorded', e.id))).not.toContain('HR-CONFIDENTIAL-XYZ');
    // A manager editing private notes leaves the HR confidential part untouched
    expect(s(await c.managerLodge.post(`/reviews/${r.body.id}`, { privateNotes: 'MANAGER-PRIVATE 2' }))).toBe(200);
    expect((await one(db(), `SELECT hr_confidential_notes FROM people_review WHERE id=$1`, [r.body.id]))!.hr_confidential_notes).toBe('HR-CONFIDENTIAL-XYZ');
  });
});

describe('Leavers keep their records (stage 4 review)', () => {
  it('when someone leaves, their meetings, checks, probation, policy confirmations and actions are kept and HR can still read them', async () => {
    const e = await staff(MANOR);
    await c.managerManor.post('/reviews', { employeeId: e.id, kind: 'supervision', meetingDate: today(), summary: 'Before leaving (fictional)', share: true, actions: [{ description: 'An action', ownerKind: 'employee' }] });
    const count = async (t: string) => (await one(db(), `SELECT count(*)::int AS n FROM ${t} WHERE employee_id=$1`, [e.id]))!.n;
    const tables = ['people_review', 'agreed_action', 'compliance_record', 'policy_acknowledgement', 'employment_history', 'employee_document'];
    const before: Record<string, number> = {};
    for (const t of tables) before[t] = await count(t);
    expect(s(await c.hr.post(`/people/${e.id}/status`, { status: 'left', effectiveDate: addDays(today(), -1), reason: 'Resigned (fictional)' }))).toBe(200);
    for (const t of tables) expect(await count(t), t).toBeGreaterThanOrEqual(before[t]);
    expect((await one(db(), `SELECT employment_status FROM employee WHERE id=$1`, [e.id]))!.employment_status).toBe('left');
    const rv = await c.hr.get(`/people/${e.id}/reviews`);
    expect(rv.body.reviews.some((x: any) => x.summary === 'Before leaving (fictional)')).toBe(true);
    expect(s(await c.hr.get(`/people/${e.id}/compliance`))).toBe(200);
    expect(s(await c.hr.get(`/people/${e.id}/training`))).toBe(200);
    // No new meetings for someone who has left, and their sign-in no longer works
    expect(s(await c.managerManor.post('/reviews', { employeeId: e.id, kind: 'supervision', meetingDate: today(), summary: 'x', share: false }))).toBe(409);
    expect(s(await e.client.get('/me/reviews'))).toBe(401);
  });
});

describe('Example values stay marked until Ashmere approves them (stage 4 review)', () => {
  it('editing an example policy, check type, course or setting keeps the Example mark; only an explicit approval removes it, and that is audited', async () => {
    const pol = await one(db(), `SELECT id, title FROM policy WHERE code='EXAMPLE_UNIFORM'`);
    expect(s(await c.hr.post('/policies', { id: pol!.id, title: pol!.title, category: 'Workplace (example)', jobRoleIds: [] }))).toBe(200);
    expect((await one(db(), `SELECT is_example FROM policy WHERE id=$1`, [pol!.id]))!.is_example).toBe(true);
    const dbs = await one(db(), `SELECT name, description, has_reference FROM compliance_type WHERE code='DBS'`);
    const roles = (await q(db(), `SELECT job_role_id FROM compliance_requirement WHERE type_code='DBS' AND ended_at IS NULL`)).map((r) => r.job_role_id);
    expect(s(await c.hr.post('/compliance/types', { code: 'DBS', name: dbs!.name, description: 'edited', hasReference: true, jobRoleIds: roles }))).toBe(200);
    expect((await one(db(), `SELECT is_example FROM compliance_type WHERE code='DBS'`))!.is_example).toBe(true);
    // Courses now come from the owner's sheet (not examples); an example course is made here to test the rule
    await db().query(`UPDATE training_course SET is_example=true WHERE code='AUTISM_AWARENESS'`);
    const course = await one(db(), `SELECT * FROM training_course WHERE code='AUTISM_AWARENESS'`);
    expect(s(await c.hr.put(`/training/courses/${course!.id}`, { name: course!.name, category: course!.category, renewalMonths: null, evidenceRequired: true, active: false }))).toBe(200);
    expect((await one(db(), `SELECT is_example FROM training_course WHERE id=$1`, [course!.id]))!.is_example).toBe(true);
    expect(s(await c.hr.put('/settings/reviews.due_soon_days', { value: 21, reason: 'trying a value (fictional)' }))).toBe(200);
    expect((await one(db(), `SELECT is_example FROM setting WHERE key='reviews.due_soon_days'`))!.is_example).toBe(true);
    // Explicit approvals
    expect(s(await c.hr.post('/compliance/types', { code: 'DBS', name: dbs!.name, description: 'edited', hasReference: true, jobRoleIds: roles, approveExample: true }))).toBe(200);
    expect((await one(db(), `SELECT is_example FROM compliance_type WHERE code='DBS'`))!.is_example).toBe(false);
    expect((await one(db(), `SELECT bool_or(is_example) AS any FROM compliance_requirement WHERE type_code='DBS' AND ended_at IS NULL`))!.any).toBe(false);
    expect(s(await c.hr.put('/settings/reviews.due_soon_days', { value: 14, reason: 'approved (fictional test)', approveExample: true }))).toBe(200);
    expect((await one(db(), `SELECT is_example FROM setting WHERE key='reviews.due_soon_days'`))!.is_example).toBe(false);
    expect((await auditFor('example.approved', 'DBS'))).toHaveLength(1);
    expect((await auditFor('example.approved', 'reviews.due_soon_days'))).toHaveLength(1);
    // Managers cannot approve examples
    expect(s(await c.managerCourt.put('/settings/compliance.rota_check', { value: 'warning', reason: 'try', approveExample: true }))).toBe(403);
  });
});

describe('Persistence of people management data', () => {
  it('records live in the database tables, not in memory', async () => {
    for (const t of ['probation', 'people_review', 'agreed_action', 'compliance_record', 'policy_version', 'policy_acknowledgement', 'vacancy', 'candidate', 'onboarding_task']) {
      expect((await one(db(), `SELECT count(*)::int AS n FROM ${t}`))!.n, t).toBeGreaterThan(0);
    }
  });
});
