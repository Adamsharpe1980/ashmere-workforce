/**
 * HR programme (stage 3): attendance (clocking), absence management, holiday management, training and competency,
 * and how each joins up with the employee record, the rota, the Staff App, permissions and the audit history.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { accounts, addDays, auditFor, COURT, emailOfEmployee, freshApp, login, MANOR, notificationsFor, one, q, today, type Client } from './helpers.ts';
import { getPool } from '../../server/src/db/pool.ts';
import { now, setNowForTests } from '../../server/src/lib/clock.ts';
import { londonToInstant } from '../../server/src/lib/time.ts';
import { simplePdf } from '../../server/src/people/pdf.ts';
import { alertMissingClockOuts } from '../../server/src/hr/attendance.ts';
import { leaveSummary } from '../../server/src/people/leave.ts';

let app: FastifyInstance;
let acc: Awaited<ReturnType<typeof accounts>>;
const c: Record<string, Client> = {};
const db = () => getPool();
const s = (r: { status: number }) => r.status;
const BASE = now();
const baseNow = () => BASE;
const pdf = () => ({ fileName: 'certificate.pdf', contentBase64: simplePdf(['FICTIONAL TEST CERTIFICATE']).toString('base64') });
const used = new Set<number>();

beforeAll(async () => {
  app = await freshApp();
  acc = await accounts();
  for (const [k, email] of Object.entries(acc)) c[k] = await login(app, email);
  c.lead = await login(app, 'morgan.ashby@example.test');
});
afterAll(async () => { setNowForTests(baseNow()); await app.close(); });
afterEach(() => { setNowForTests(baseNow()); });

/** A Court care worker (not used by another test) with a published shift starting tomorrow or later, and their Staff App sign-in. */
async function staffWithShift(where = `true`, loc = COURT) {
  const rows = await q(db(), `SELECT s.id, s.employee_id, s.start_at, s.end_at, s.shift_date, s.unpaid_break_minutes FROM shift s JOIN employee e ON e.id=s.employee_id
      WHERE s.location_id=$1 AND s.status='published' AND s.deleted_at IS NULL AND s.shift_date >= $2 AND ${where} AND e.base_location_id=$1
        AND NOT EXISTS (SELECT 1 FROM attendance_record a WHERE a.employee_id=s.employee_id AND a.clock_out_at IS NULL)
      ORDER BY s.start_at, s.id`, [loc, addDays(today(), 1)]);
  const r = rows.find((x) => !used.has(x.employee_id))!;
  if (!r) throw new Error(`no staff: ${rows.length} rows, now ${now().toISOString()}, used ${[...used]}`);
  used.add(r.employee_id);
  return { shift: r, emp: r.employee_id as number, client: await login(app, await emailOfEmployee(r.employee_id)) };
}
function plusMonths(date: string, months: number) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + months, d)).toISOString().slice(0, 10);
}
const at = (d: Date, mins: number) => setNowForTests(new Date(d.getTime() + mins * 60000));

// ---------------------------------------------------------------------------------------------- attendance
describe('Attendance: clocking in and out against the published rota', () => {
  it('clocks in on time for a published shift and out again, keeping the planned rota hours unchanged', async () => {
    const { shift, client } = await staffWithShift();
    at(shift.start_at, -10);
    expect((await client.get('/me/attendance')).body.next.id).toBe(shift.id);
    const ci = await client.post('/me/clock-in', {});
    expect(s(ci)).toBe(200);
    expect(ci.body.shift.id).toBe(shift.id);
    expect(ci.body.exceptions).toEqual([]);
    expect(s(await client.post('/me/clock-in', {}))).toBe(409);
    at(shift.end_at, 2);
    const co = await client.post('/me/clock-out', {});
    expect(s(co)).toBe(200);
    expect(co.body.status).toBe('complete');
    const sh = (await one(db(), `SELECT start_at, end_at FROM shift WHERE id=$1`, [shift.id]))!;
    expect(sh.start_at.getTime()).toBe(shift.start_at.getTime());
    expect(sh.end_at.getTime()).toBe(shift.end_at.getTime());
    expect((await auditFor('attendance.clock_in', co.body.id ?? ci.body.id)).length).toBe(1);
  });

  it('flags a late arrival and tells the home managers', async () => {
    const { shift, client } = await staffWithShift();
    at(shift.start_at, 20);
    const ci = await client.post('/me/clock-in', {});
    expect(ci.body.exceptions).toContain('late');
    expect(ci.body.minutesLate).toBe(20);
    const n = await notificationsFor(acc.managerCourt);
    expect(n.some((x) => x.kind === 'attendance.exception' && x.payload.attendanceId === ci.body.id)).toBe(true);
    expect((await notificationsFor(acc.managerManor)).some((x) => x.payload?.attendanceId === ci.body.id)).toBe(false);
    at(shift.end_at, 0);
    await client.post('/me/clock-out', {});
  });

  it('needs a reason to clock in with no shift, and flags it for review', async () => {
    const { client } = await staffWithShift();
    setNowForTests(londonToInstant(addDays(today(), 30), '03:00'));
    const r0 = await client.post('/me/clock-in', {});
    expect(s(r0)).toBe(400);
    const r = await client.post('/me/clock-in', { note: 'Asked to help with an emergency (fictional)' });
    expect(s(r)).toBe(200);
    expect(r.body.exceptions).toContain('no_shift');
    setNowForTests(londonToInstant(addDays(today(), 30), '05:00'));
    await client.post('/me/clock-out', {});
  });

  it('records extra time, which the manager must accept or not accept, and nobody reviews their own attendance', async () => {
    const { shift, client } = await staffWithShift();
    at(shift.start_at, -5);
    const ci = await client.post('/me/clock-in', {});
    at(shift.end_at, 60);
    const co = await client.post('/me/clock-out', {});
    expect(co.body.exceptions).toContain('extra_time');
    expect(co.body.status).toBe('needs_review');
    expect(['additional', 'overtime']).toContain(co.body.extraLabel);
    expect(s(await client.post(`/attendance/${ci.body.id}/review`, { decision: 'approved', extraDecision: 'accepted', note: 'ok' }))).toBe(403);
    expect(s(await c.managerCourt.post(`/attendance/${ci.body.id}/review`, { decision: 'approved', note: 'Stayed for handover' }))).toBe(400);
    expect(s(await c.managerManor.post(`/attendance/${ci.body.id}/review`, { decision: 'approved', extraDecision: 'accepted', note: 'x' }))).toBe(403);
    const ok = await c.managerCourt.post(`/attendance/${ci.body.id}/review`, { decision: 'approved', extraDecision: 'accepted', note: 'Stayed for handover (fictional)' });
    expect(s(ok)).toBe(200);
    const row = (await one(db(), `SELECT status, extra_decision, approved_paid_minutes, worked_minutes FROM attendance_record WHERE id=$1`, [ci.body.id]))!;
    expect(row).toMatchObject({ status: 'approved', extra_decision: 'accepted' });
    expect(row.approved_paid_minutes).toBe(row.worked_minutes);
    // A manager cannot review their own attendance record
    const mgrEmp = (await one(db(), `SELECT employee_id FROM user_account WHERE email=$1`, [acc.managerCourt]))!.employee_id;
    const own = await one(db(), `INSERT INTO attendance_record (employee_id, location_id, work_date, clock_in_at, clock_out_at, status, worked_minutes) VALUES ($1,$2,$3,$4,$5,'complete',60) RETURNING id`,
      [mgrEmp, COURT, addDays(today(), -1), londonToInstant(addDays(today(), -1), '09:00'), londonToInstant(addDays(today(), -1), '10:00')]);
    expect(s(await c.managerCourt.post(`/attendance/${own!.id}/review`, { decision: 'approved', note: 'x' }))).toBe(403);
  });

  it('alerts a missing clock-out, and a forgotten clock-out does not stop the next clock-in', async () => {
    const { shift, emp, client } = await staffWithShift();
    at(shift.start_at, -5);
    const ci = await client.post('/me/clock-in', {});
    at(shift.end_at, 61 + 60);
    expect(await alertMissingClockOuts(db())).toBeGreaterThanOrEqual(1);
    const rec = (await one(db(), `SELECT exceptions, status FROM attendance_record WHERE id=$1`, [ci.body.id]))!;
    expect(rec.exceptions).toContain('missing_clock_out');
    expect((await notificationsFor(await emailOfEmployee(emp))).some((n) => n.kind === 'attendance.missing_clock_out')).toBe(true);
    expect((await notificationsFor(acc.managerCourt)).some((n) => n.kind === 'attendance.missing_clock_out' && n.payload.attendanceId === ci.body.id)).toBe(true);
    // Next shift: clocking in sets the old record aside and flags it; the person can then ask for a correction
    const next = await one(db(), `SELECT id, start_at FROM shift WHERE employee_id=$1 AND status='published' AND start_at > $2 ORDER BY start_at LIMIT 1`, [emp, shift.end_at]);
    at(next!.start_at, -5);
    const ci2 = await client.post('/me/clock-in', {});
    expect(s(ci2)).toBe(200);
    expect(ci2.body.missingClockOut.id).toBe(ci.body.id);
    const corr = await client.post('/me/attendance-corrections', { attendanceId: ci.body.id, clockOut: new Date(shift.end_at.getTime() + 5 * 60000).toISOString(), reason: 'Forgot to clock out (fictional)' });
    expect(s(corr)).toBe(200);
    // Accepted by the manager: the time is set and the original stays in the audit history
    expect(s(await c.managerCourt.post(`/attendance-corrections/${corr.body.id}/decide`, { approve: true }))).toBe(200);
    const fixed = (await one(db(), `SELECT clock_out_at, exceptions FROM attendance_record WHERE id=$1`, [ci.body.id]))!;
    expect(fixed.clock_out_at.getTime()).toBe(shift.end_at.getTime() + 5 * 60000);
    expect((await auditFor('attendance.correction_approved', ci.body.id)).length).toBe(1);
  });

  it('asks for a correction for a shift with no clock-in at all, and the manager can decline it with a reason', async () => {
    const { shift, client } = await staffWithShift();
    at(shift.end_at, 30);
    const missed = (await client.get('/me/attendance')).body.missed;
    expect(missed.some((m: any) => m.id === shift.id)).toBe(true);
    const r = await client.post('/me/attendance-corrections', { shiftId: shift.id, clockIn: shift.start_at.toISOString(), clockOut: shift.end_at.toISOString(), reason: 'Phone was flat (fictional)' });
    expect(s(r)).toBe(200);
    expect(s(await c.managerCourt.post(`/attendance-corrections/${r.body.id}/decide`, { approve: false }))).toBe(400);
    expect(s(await c.managerCourt.post(`/attendance-corrections/${r.body.id}/decide`, { approve: false, note: 'Not on site that day (fictional)' }))).toBe(200);
  });

  it('keeps attendance to managers of the home, HR and finance; staff see only their own', async () => {
    const q1 = `/attendance?location=${COURT}&from=${addDays(today(), -7)}&to=${today()}`;
    expect(s(await c.managerCourt.get(q1))).toBe(200);
    expect(s(await c.hr.get(q1))).toBe(200);
    expect(s(await c.finance.get(q1))).toBe(200);
    expect(s(await c.managerManor.get(q1))).toBe(403);
    const { client } = await staffWithShift();
    expect(s(await client.get(q1))).toBe(403);
    expect(s(await client.post('/attendance/times', { attendanceId: 1, clockIn: now().toISOString(), reason: 'x x x' }))).toBe(403);
    const list = (await c.managerCourt.get(q1)).body;
    expect(list.totals.planned).toBeGreaterThan(0);
    expect(list.records.every((r: any) => r.location_id === COURT)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------- absence
describe('Absence: sickness from the Staff App, cover, return-to-work and confidentiality', () => {
  it('a sickness report records the absence, frees the person\'s shifts for cover and tells the managers', async () => {
    const { shift, emp, client } = await staffWithShift();
    const r = await client.post('/me/sickness', { firstDay: shift.shift_date, expectedReturn: addDays(shift.shift_date, 1), message: 'Feeling unwell (fictional)' });
    expect(r.body.error ?? '').toBe('');
    expect(s(r)).toBe(200);
    expect(r.body.absenceId).toBeTruthy();
    expect(r.body.shiftsAffected).toBeGreaterThanOrEqual(1);
    const sh = (await one(db(), `SELECT employee_id, vacancy_reason, vacated_employee_id FROM shift WHERE id=$1`, [shift.id]))!;
    expect(sh).toMatchObject({ employee_id: null, vacancy_reason: 'sickness', vacated_employee_id: emp });
    const a = (await one(db(), `SELECT status, source, expected_return_date FROM absence WHERE id=$1`, [r.body.absenceId]))!;
    expect(a).toMatchObject({ status: 'open', source: 'staff_app', expected_return_date: addDays(shift.shift_date, 1) });
    expect((await notificationsFor(acc.managerCourt)).some((n) => n.payload?.absenceId === r.body.absenceId || n.payload?.sicknessReportId === r.body.id)).toBe(true);
    // A second report for the same days is refused
    expect(s(await client.post('/me/sickness', { firstDay: shift.shift_date }))).toBe(409);
    // The person can withdraw it while no one has touched it
    const mine = (await client.get('/me/sickness')).body;
    expect(mine[0].can_withdraw).toBe(true);
  });

  it('keeps the sickness reason and medical documents for HR only, and records that HR opened them', async () => {
    const emp = (await one(db(), `SELECT e.id FROM employee e WHERE e.base_location_id=$1 AND e.employment_status='active'
        AND NOT EXISTS (SELECT 1 FROM employee_location_authorisation a WHERE a.employee_id=e.id AND a.location_id<>$1 AND a.withdrawn_at IS NULL) ORDER BY e.id DESC LIMIT 1 OFFSET 3`, [COURT]))!.id;
    const r = await c.managerCourt.post('/absence-records', { employeeId: emp, kind: 'sickness', startDate: addDays(today(), 60), endDate: addDays(today(), 61), notes: 'Phoned in', confidentialDetail: 'Fictional: back injury' });
    expect(s(r)).toBe(200);
    const id = r.body.absenceId;
    const m = (await c.managerCourt.get(`/absence-records/${id}`)).body;
    expect(m.confidential).toBeNull();
    expect(JSON.stringify(m)).not.toContain('back injury');
    const h = (await c.hr.get(`/absence-records/${id}`)).body;
    expect(h.confidential.reason).toBe('Fictional: back injury');
    expect((await auditFor('restricted.viewed', id)).length).toBeGreaterThanOrEqual(1);
    // Fit note: HR-only document; managers see only that one exists
    const up = await c.hr.post(`/absence-records/${id}/documents`, { title: 'Fit note', ...pdf() });
    expect(s(up)).toBe(200);
    const doc = (await one(db(), `SELECT id, access, category FROM employee_document WHERE absence_id=$1`, [id]))!;
    expect(doc).toMatchObject({ access: 'hr', category: 'MEDICAL' });
    expect(s(await c.managerCourt.get(`/documents/${doc.id}/file`))).toBe(404);
    expect(s(await c.hr.get(`/documents/${doc.id}/file`))).toBe(200);
    expect((await c.managerCourt.get(`/absence-records/${id}`)).body.absence.documents).toBe(1);
    // Other homes' managers cannot see it at all
    expect(s(await c.managerManor.get(`/absence-records/${id}`))).toBe(404);
  });

  it('the person sees their own absences without confidential detail, and cannot see anyone else\'s', async () => {
    const { emp, client } = await staffWithShift();
    await c.hr.post('/absence-records', { employeeId: emp, kind: 'sickness', startDate: addDays(today(), 70), endDate: addDays(today(), 70), confidentialDetail: 'Fictional: migraine' });
    const mine = (await client.get('/me/absences')).body;
    expect(mine.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(mine)).not.toContain('migraine');
    expect(s(await client.get('/absence-records'))).toBe(403);
    const other = (await one(db(), `SELECT id FROM absence WHERE employee_id <> $1 LIMIT 1`, [emp]))!.id;
    expect(s(await client.get(`/absence-records/${other}`))).toBe(404);
    expect(s(await client.post(`/me/absences/${other}/documents`, { ...pdf() }))).toBe(404);
  });

  it('extending an absence frees further shifts; recording the return closes it; return-to-work rules apply', async () => {
    const { shift, emp } = await staffWithShift();
    const r = await c.managerCourt.post('/absence-records', { employeeId: emp, kind: 'sickness', startDate: shift.shift_date, endDate: shift.shift_date });
    const id = r.body.absenceId;
    const later = await one(db(), `SELECT id, shift_date FROM shift WHERE employee_id=$1 AND shift_date > $2 AND status='published' ORDER BY shift_date LIMIT 1`, [emp, shift.shift_date]);
    expect(s(await c.managerCourt.post(`/absence-records/${id}/dates`, { endDate: later!.shift_date, reason: 'New fit note (fictional)' }))).toBe(200);
    expect((await one(db(), `SELECT employee_id FROM shift WHERE id=$1`, [later!.id]))!.employee_id).toBeNull();
    setNowForTests(londonToInstant(addDays(later!.shift_date, 1), '10:00'));
    expect(s(await c.managerCourt.post(`/absence-records/${id}/return`, { returnDate: addDays(later!.shift_date, 1) }))).toBe(200);
    expect((await one(db(), `SELECT status FROM absence WHERE id=$1`, [id]))!.status).toBe('closed');
    expect(s(await c.managerCourt.put(`/absence-records/${id}/return-to-work`, { meetingDate: addDays(later!.shift_date, 1), fitToReturn: 'yes_with_adjustments' }))).toBe(400);
    expect(s(await c.managerCourt.put(`/absence-records/${id}/return-to-work`, { meetingDate: addDays(later!.shift_date, 1), fitToReturn: 'yes_with_adjustments', adjustments: 'Lighter duties for a week (fictional)' }))).toBe(200);
    expect((await c.managerCourt.get(`/absence-records/${id}`)).body.returnToWork.adjustments).toContain('Lighter');
  });

  it('nobody records a return-to-work for their own absence', async () => {
    const mgrEmp = (await one(db(), `SELECT employee_id FROM user_account WHERE email=$1`, [acc.managerCourt]))!.employee_id;
    const a = await one(db(), `INSERT INTO absence (employee_id, kind, start_date, end_date, recorded_by, status) VALUES ($1,'sickness',$2,$2,(SELECT id FROM user_account WHERE email=$3),'closed') RETURNING id`,
      [mgrEmp, addDays(today(), -30), acc.hr]);
    expect(s(await c.managerCourt.put(`/absence-records/${a!.id}/return-to-work`, { meetingDate: addDays(today(), -28), fitToReturn: 'yes' }))).toBe(403);
    expect(s(await c.hr.put(`/absence-records/${a!.id}/return-to-work`, { meetingDate: addDays(today(), -28), fitToReturn: 'yes' }))).toBe(200);
  });

  it('absence reports are scoped to the homes a manager can see, and count without applying any trigger points', async () => {
    const all = (await c.hr.get(`/absence-report?from=${addDays(today(), -365)}&to=${addDays(today(), 365)}`)).body;
    const manor = (await c.managerManor.get(`/absence-report?from=${addDays(today(), -365)}&to=${addDays(today(), 365)}`)).body;
    expect(all.totals.episodes).toBeGreaterThan(manor.totals.episodes);
    expect(manor.byHome.every((h: any) => h.home === 'Sutton Manor')).toBe(true);
    expect(manor.long.length).toBeGreaterThanOrEqual(1);
    expect(Object.keys(all)).not.toContain('bradford');
    expect(s(await c.finance.get(`/absence-report?from=${today()}&to=${today()}`))).toBe(403);
  });
});

// ---------------------------------------------------------------------------------------------- holiday
describe('Holiday: requests, cancellations, checks, calendar and entitlements', () => {
  it('approved holiday appears on the rota and blocks ordinary shift allocation', async () => {
    const { shift, emp, client } = await staffWithShift();
    const day = addDays(today(), 50);
    const r = await client.post('/me/leave', { startDate: day, endDate: day, minutes: 450 });
    expect(s(r)).toBe(200);
    expect(s(await c.managerCourt.post(`/leave/${r.body.id}/decide`, { approve: true }))).toBe(200);
    // A draft shift on that day cannot be given to them
    const st = await one(db(), `SELECT id FROM shift_type WHERE location_id=$1 AND code='E'`, [COURT]);
    const d = await c.managerCourt.post('/shifts', { locationId: COURT, date: day, shiftTypeId: st!.id, roleGroup: 'CARE' });
    const codes = ((await c.managerCourt.post(`/shifts/${d.body.shifts[0].id}/check`, { employeeId: emp })).body.checks as any[]).map((x) => `${x.code}:${x.level}`);
    expect(codes).toContain('ON_LEAVE:block');
    const wk = (await c.managerCourt.get(`/rota/week?location=${COURT}&start=${day}`)).body;
    const row = wk.employees?.find((e: any) => e.id === emp) ?? wk.sections?.flatMap((x: any) => x.employees).find((e: any) => e.id === emp);
    if (row) expect(row.leave.some((l: any) => l.start === day && l.status === 'approved')).toBe(true);
    void shift;
  });

  it('approved holiday can only be cancelled with the manager\'s agreement', async () => {
    const { emp, client } = await staffWithShift();
    const day = addDays(today(), 55);
    const r = await client.post('/me/leave', { startDate: day, endDate: addDays(day, 1), minutes: 900 });
    await c.managerCourt.post(`/leave/${r.body.id}/decide`, { approve: true });
    expect(s(await client.post(`/me/leave/${r.body.id}/cancel`, {}))).toBe(409);
    expect(s(await client.post(`/me/leave/${r.body.id}/cancellation`, { reason: 'x' }))).toBe(400);
    expect(s(await client.post(`/me/leave/${r.body.id}/cancellation`, { reason: 'Plans changed (fictional)' }))).toBe(200);
    let mine = (await client.get('/me/leave')).body;
    expect(mine.requests.find((x: any) => x.id === r.body.id).status).toBe('cancellation_requested');
    // Still counted as booked until the manager agrees
    expect((await leaveSummary(db(), emp, day)).approvedMinutes).toBeGreaterThanOrEqual(900);
    // Refused for another home's manager: 404 if they cannot see this person at all, 403 if the person is also authorised at their home
    expect([403, 404]).toContain(s(await c.managerManor.post(`/leave/${r.body.id}/cancellation`, { approve: true })));
    expect(s(await c.managerCourt.post(`/leave/${r.body.id}/cancellation`, { approve: false }))).toBe(400);
    expect(s(await c.managerCourt.post(`/leave/${r.body.id}/cancellation`, { approve: true, note: 'Fine (fictional)' }))).toBe(200);
    mine = (await client.get('/me/leave')).body;
    expect(mine.requests.find((x: any) => x.id === r.body.id).status).toBe('cancelled');
    expect((await notificationsFor(await emailOfEmployee(emp))).some((n) => /cancel/i.test(n.title))).toBe(true);
    expect((await auditFor('leave.cancellation_approved', emp)).length).toBe(1);
  });

  it('warns about overlapping holiday in the same department and staffing below the usual guide', async () => {
    const day = addDays(today(), 20);
    const people = await q(db(), `SELECT DISTINCT s.employee_id FROM shift s JOIN employee e ON e.id=s.employee_id JOIN job_role jr ON jr.id=e.job_role_id
        WHERE s.location_id=$1 AND s.shift_date=$2 AND s.role_group='CARE' AND e.base_location_id=$1 AND jr.code='CARE_ASSISTANT' LIMIT 2`, [COURT, day]);
    const ids: number[] = [];
    for (const p of people) {
      const cl = await login(app, await emailOfEmployee(p.employee_id));
      ids.push((await cl.post('/me/leave', { startDate: day, endDate: day, minutes: 450 })).body.id);
    }
    const chk = (await c.managerCourt.get(`/leave/${ids[1]}/checks`)).body;
    expect(chk.overlaps.some((o: any) => o.id === ids[0])).toBe(true);
    expect(chk.staffing.length).toBeGreaterThanOrEqual(1);
    expect(chk.warnings.length).toBeGreaterThanOrEqual(1);
    expect(s(await c.managerManor.get(`/leave/${ids[1]}/checks`))).toBe(404);
  });

  it('the holiday calendar shows absence only to people allowed to see absence, never the reason', async () => {
    const from = addDays(today(), -40), to = addDays(today(), 40);
    const hr = (await c.hr.get(`/holiday/calendar?from=${from}&to=${to}`)).body;
    expect(hr.absences.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(hr)).not.toMatch(/confidential|migraine|injury/i);
    const mgr = (await c.managerManor.get(`/holiday/calendar?from=${from}&to=${to}`)).body;
    expect(mgr.employees.every((e: any) => e.base_location_id === MANOR)).toBe(true);
    expect(s(await c.finance.get(`/holiday/calendar?from=${from}&to=${to}`))).toBe(403);
    expect(s(await c.hr.get(`/holiday/calendar?from=${from}&to=${addDays(from, 200)}`))).toBe(400);
  });

  it('carry-over is entered by HR, adds to the balance and is audited; managers cannot set it', async () => {
    const { emp, client } = await staffWithShift();
    const yearStart = `${today().slice(0, 4)}-01-01`;
    expect(s(await c.hr.put(`/people/${emp}/entitlement`, { yearStart, minutes: 100 * 60, note: 'Fictional' }))).toBe(200);
    expect(s(await c.managerCourt.put(`/people/${emp}/carry-over`, { yearStart, minutes: 600 }))).toBe(403);
    expect(s(await c.hr.put(`/people/${emp}/carry-over`, { yearStart, minutes: 7.5 * 60, note: 'Fictional carry-over' }))).toBe(200);
    const l = (await client.get('/me/leave')).body;
    expect(l.carryOverMinutes).toBe(450);
    expect(l.remainingMinutes).toBe(100 * 60 + 450 - l.approvedMinutes);
    expect((await auditFor('leave.carry_over_set', emp)).length).toBe(1);
    const ent = (await c.hr.get(`/holiday/entitlements?location=${COURT}`)).body;
    expect(ent.rows.find((r: any) => r.id === emp).carry_over_minutes).toBe(450);
  });
});

// ---------------------------------------------------------------------------------------------- training
describe('Training and competency', () => {
  const courseId = async (code: string) => (await one(db(), `SELECT id FROM training_course WHERE code=$1`, [code]))!.id as number;

  it('shows the matrix to the training lead and HR for every home, to managers for their own home, and not to staff', async () => {
    const lead = (await c.lead.get('/training/matrix')).body;
    expect(new Set(lead.rows.map((r: any) => r.base_location_id)).size).toBe(3);
    const mgr = (await c.managerManor.get('/training/matrix')).body;
    expect(mgr.rows.every((r: any) => r.base_location_id === MANOR)).toBe(true);
    const { client } = await staffWithShift();
    expect(s(await client.get('/training/matrix'))).toBe(403);
    expect(s(await client.get('/training/verification'))).toBe(403);
    expect(s(await c.finance.get('/training/matrix'))).toBe(403);
  });

  it('staff upload a certificate, cannot verify it themselves, and it counts once the training lead verifies it', async () => {
    const { emp, client } = await staffWithShift();
    const fire = await courseId('FIRE');
    expect(s(await client.post('/me/training', { courseId: fire, completedOn: addDays(today(), -3) }))).toBe(400);
    const r = await client.post('/me/training', { courseId: fire, completedOn: addDays(today(), -3), expiresOn: addDays(today(), 300), certificate: pdf() });
    expect(s(r)).toBe(200);
    expect(r.body.status).toBe('awaiting_verification');
    expect(s(await client.post(`/training/records/${r.body.id}/verify`, { verified: true }))).toBe(404);
    expect((await c.lead.get('/training/verification')).body.some((x: any) => x.id === r.body.id)).toBe(true);
    expect(s(await c.lead.post(`/training/records/${r.body.id}/verify`, { verified: true }))).toBe(200);
    const mine = (await client.get('/me/training')).body;
    const cell = mine.courses.find((x: any) => x.id === fire);
    expect(cell.state).toBe('valid');
    // Fire Awareness renews every 12 months (owner's sheet), so the expiry comes from the completion date, not the form
    expect(cell.expiresOn).toBe(plusMonths(addDays(today(), -3), 12));
    const rec = (await one(db(), `SELECT verified_by_name, verified_at FROM training_record WHERE id=$1`, [r.body.id]))!;
    expect(rec.verified_by_name).toMatch(/Morgan Ashby/);
    expect(rec.verified_at).toBeTruthy();
    expect(s(await c.lead.post(`/training/records/${r.body.id}/verify`, { verified: true }))).toBe(409);
    void emp;
  });

  it('a rejected certificate needs a reason and the person is told', async () => {
    const { emp, client } = await staffWithShift();
    const r = await client.post('/me/training', { courseId: await courseId('SG'), completedOn: addDays(today(), -10), certificate: pdf() });
    expect(s(await c.lead.post(`/training/records/${r.body.id}/verify`, { verified: false }))).toBe(400);
    expect(s(await c.lead.post(`/training/records/${r.body.id}/verify`, { verified: false, note: 'Cannot read the date (fictional)' }))).toBe(200);
    expect((await notificationsFor(await emailOfEmployee(emp))).some((n) => n.kind?.startsWith('training'))).toBe(true);
  });

  it('takes renewal intervals from the owner\'s sheet; a course done once has none; changing one needs a reason and then works out the expiry', async () => {
    const cert = await courseId('CARE_CERTIFICATE');
    const cat = (await c.lead.get('/training/catalogue')).body;
    expect(cat.courses.find((x: any) => x.code === 'MH').renewal_months).toBe(12);
    expect(cat.courses.find((x: any) => x.code === 'END_OF_LIFE_CARE').renewal_months).toBe(24);
    expect(cat.courses.find((x: any) => x.code === 'BED_RAILS').renewal_months).toBe(36);
    const course = cat.courses.find((x: any) => x.id === cert);
    expect(course.renewal_months).toBeNull();
    const body = { name: course.name, renewalMonths: 12, evidenceRequired: true };
    expect(s(await c.managerCourt.put(`/training/courses/${cert}`, { ...body, reason: 'x' }))).toBe(403);
    expect(s(await c.lead.put(`/training/courses/${cert}`, body))).toBe(400);
    expect(s(await c.lead.put(`/training/courses/${cert}`, { ...body, reason: 'Test only (fictional)' }))).toBe(200);
    const { emp } = await staffWithShift();
    const r = await c.hr.post('/training/records', { employeeId: emp, courseId: cert, completedOn: '2026-01-15', certificate: pdf(), verifyNow: true });
    expect(s(r)).toBe(200);
    expect(r.body.expiresOn).toBe('2027-01-15');
    expect((await auditFor('training.course_changed', cert)).length).toBeGreaterThanOrEqual(1);
    await c.lead.put(`/training/courses/${cert}`, { ...body, renewalMonths: null, reason: 'Restore (test)' });
  });

  it('warns on the rota when someone without valid medication training is given a medication duty; the setting can block or turn it off', async () => {
    const noMed = (await one(db(), `SELECT e.id FROM employee e JOIN job_role jr ON jr.id=e.job_role_id WHERE e.base_location_id=$1 AND jr.code='CARE_ASSISTANT' AND e.employment_status='active'
        AND NOT EXISTS (SELECT 1 FROM training_record t JOIN training_course c ON c.id=t.course_id WHERE t.employee_id=e.id AND c.code='MED') ORDER BY e.id LIMIT 1`, [COURT]))!.id;
    const withMed = (await one(db(), `SELECT e.id FROM employee e JOIN job_role jr ON jr.id=e.job_role_id WHERE e.base_location_id=$1 AND jr.code='SENIOR_CARE_ASSISTANT' ORDER BY e.id LIMIT 1`, [COURT]))!.id;
    const st = await one(db(), `SELECT id FROM shift_type WHERE location_id=$1 AND code='E'`, [COURT]);
    const d = await c.managerCourt.post('/shifts', { locationId: COURT, date: addDays(today(), 44), shiftTypeId: st!.id, roleGroup: 'SENIOR' });
    const sid = d.body.shifts[0].id;
    const chk = async (e: number) => ((await c.managerCourt.post(`/shifts/${sid}/check`, { employeeId: e })).body.checks as any[]).filter((x) => x.code === 'TRAINING_GAP').map((x) => x.level);
    expect(await chk(noMed)).toEqual(['warning']);
    expect(await chk(withMed)).toEqual([]);
    await c.hr.put('/settings/training.rota_check', { value: 'block', reason: 'Test' });
    expect(await chk(noMed)).toEqual(['block']);
    await c.hr.put('/settings/training.rota_check', { value: 'off', reason: 'Test' });
    expect(await chk(noMed)).toEqual([]);
    await c.hr.put('/settings/training.rota_check', { value: 'warning', reason: 'Restore' });
  });

  it('competency is assessed by someone else, needs notes when not yet competent, and shows in the report', async () => {
    const comp = (await one(db(), `SELECT id FROM competency WHERE code='MH-OBS'`))!.id;
    const { emp } = await staffWithShift();
    expect(s(await c.managerCourt.post('/training/assessments', { employeeId: emp, competencyId: comp, assessedOn: today(), outcome: 'not_yet_competent' }))).toBe(400);
    expect(s(await c.managerCourt.post('/training/assessments', { employeeId: emp, competencyId: comp, assessedOn: today(), outcome: 'not_yet_competent', notes: 'Needs another observed session (fictional)' }))).toBe(200);
    expect(s(await c.managerManor.post('/training/assessments', { employeeId: emp, competencyId: comp, assessedOn: today(), outcome: 'competent' }))).toBe(404);
    const mgrEmp = (await one(db(), `SELECT employee_id FROM user_account WHERE email=$1`, [acc.managerCourt]))!.employee_id;
    expect(s(await c.managerCourt.post('/training/assessments', { employeeId: mgrEmp, competencyId: comp, assessedOn: today(), outcome: 'competent' }))).toBe(403);
    const rep = (await c.lead.get(`/training/report?location=${COURT}`)).body;
    expect(rep.competencyGaps.some((g: any) => g.state === 'not_yet_competent')).toBe(true);
    expect(rep.byCourse.find((x: any) => x.course === 'Moving & Handling').renewal).toBe('12 months');
    expect(rep.byCourse.find((x: any) => x.course === 'Care Certificate').renewal).toBe('Not set');
  });

  it('the profile training tab uses the one employee record across homes', async () => {
    const cross = (await one(db(), `SELECT employee_id FROM employee_location_authorisation WHERE withdrawn_at IS NULL GROUP BY employee_id HAVING count(*) = 3 LIMIT 1`))!.employee_id;
    const a = (await c.managerCourt.get(`/people/${cross}/training`)).body;
    const b = (await c.managerManor.get(`/people/${cross}/training`)).body;
    expect(a.records.map((r: any) => r.id)).toEqual(b.records.map((r: any) => r.id));
  });
});
