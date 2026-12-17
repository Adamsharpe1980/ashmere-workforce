/**
 * Payroll: rota approval and export preparation (owner's payroll specification, 17 Dec 2026).
 * Hours come from the published rota; attendance and other records raise exceptions but never change rota hours;
 * each home is approved by its own manager; HR or Finance confirm and export; the period then locks and later
 * changes are recorded as separate corrections with a revised export.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { accounts, auditFor, COURT, LODGE, MANOR, findShift, freshApp, login, one, q, today, type Client } from './helpers.ts';
import { getPool } from '../../server/src/db/pool.ts';
import { payPeriodContaining } from '../../server/src/lib/payroll.ts';
import { computeHome, ensurePeriod } from '../../server/src/payroll/service.ts';

let app: FastifyInstance;
let acc: Awaited<ReturnType<typeof accounts>>;
const c: Record<string, Client> = {};
const db = () => getPool();
let cut: string;
let period: { start: string; cutOff: string };

beforeAll(async () => {
  app = await freshApp();
  acc = await accounts();
  for (const [k, email] of Object.entries(acc)) c[k] = await login(app, email);
  const p = await c.hr.get('/payroll/periods');
  period = p.body.current;
  cut = period.cutOff;
});
afterAll(async () => { await app.close(); });

const home = (who: Client, loc: number) => who.get(`/payroll/${cut}/homes/${loc}`);

/** Deal with every open exception at a home the way a manager would, so it can be approved. */
async function settleAll(who: Client, loc: number) {
  const r = await home(who, loc);
  const open = r.body.exceptions.filter((e: any) => e.blocking && !e.resolution);
  for (const e of open) {
    if (e.outcomes.length === 0) {
      if (e.type === 'correction') {
        const id = Number(e.key.split(':')[1]);
        expect((await who.post(`/attendance-corrections/${id}/decide`, { approve: false, note: 'Declined for the payroll test (fictional)' })).status).toBe(200);
      } else if (e.type === 'draft') {
        const id = Number(e.key.split(':')[1]);
        expect((await who.del(`/shifts/${id}`, { reason: 'Draft not needed (payroll test)' })).status).toBeLessThan(300);
      }
      continue;
    }
    const outcome = e.outcomes.includes('rota_hours_stand') ? 'rota_hours_stand' : e.outcomes.includes('acknowledged') ? 'acknowledged' : 'not_paid';
    const res = await who.post(`/payroll/${cut}/homes/${loc}/exceptions`, { keys: [e.key], outcome, note: 'Checked with the person (fictional test)' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  }
  const after = await home(who, loc);
  expect(after.body.openBlocking, JSON.stringify(after.body.exceptions.filter((e: any) => e.blocking && !e.resolution).slice(0, 3))).toBe(0);
}

describe('Payroll period', () => {
  it('runs from the 20th to the 19th, with the pay date five working days after the cut-off', async () => {
    const p = await c.hr.get('/payroll/periods');
    expect(p.status).toBe(200);
    expect(p.body.current.start.slice(8)).toBe('20');
    expect(p.body.current.cutOff.slice(8)).toBe('19');
    expect(p.body.current.start <= today() && today() <= p.body.current.cutOff).toBe(true);
    expect(payPeriodContaining('2026-12-17', new Set(['2026-12-25', '2026-12-28'])).payDate).toBe('2026-12-29');
    expect(p.body.processing).toBeTruthy();
  });
  it('staff and the technical administrator cannot open payroll', async () => {
    const staffEmail = (await one(db(), `SELECT ua.email FROM user_account ua WHERE EXISTS (SELECT 1 FROM user_role ur WHERE ur.user_id=ua.id AND ur.role_code='STAFF') AND NOT EXISTS (SELECT 1 FROM user_role ur WHERE ur.user_id=ua.id AND ur.role_code<>'STAFF') LIMIT 1`))!.email;
    const staff = await login(app, staffEmail);
    expect((await staff.get('/payroll/periods')).status).toBe(403);
    expect((await staff.get(`/payroll/${cut}/homes/${COURT}`)).status).toBe(404);
    expect((await c.admin.get(`/payroll/${cut}/homes/${COURT}`)).status).toBe(404);
    expect((await c.admin.get(`/payroll/${cut}/consolidated`)).status).toBe(404);
  });
});

describe('Home Manager review and approval', () => {
  it('shows the home\'s rota hours: paid time is shift length less unpaid breaks, from published shifts only', async () => {
    const r = await home(c.managerCourt, COURT);
    expect(r.status).toBe(200);
    expect(r.body.period).toMatchObject({ cutOff: cut, label: expect.any(String) });
    const pub = await one(db(), `SELECT COALESCE(sum((EXTRACT(EPOCH FROM (end_at - start_at))/60)::int - unpaid_break_minutes),0)::int AS m FROM shift
        WHERE location_id=$1 AND status='published' AND deleted_at IS NULL AND employee_id IS NOT NULL AND shift_date BETWEEN $2 AND $3`, [COURT, period.start, cut]);
    expect(r.body.totals.ROTA).toBe(pub!.m);
    const e = r.body.employees.find((x: any) => x.shifts.length);
    expect(e).toMatchObject({ name: expect.any(String), jobTitle: expect.any(String) });
    expect(e.shifts[0]).toMatchObject({ date: expect.any(String), start: expect.any(String), end: expect.any(String), unpaidBreak: expect.any(Number), paid: expect.any(Number) });
    expect(r.body.rotaVersion.publications.length).toBeGreaterThan(0);
  });
  it('a manager cannot see or approve another home\'s payroll; a Deputy can view but not approve', async () => {
    expect((await home(c.managerManor, COURT)).status).toBe(404);
    expect((await c.managerManor.post(`/payroll/${cut}/homes/${COURT}/approve`, { comments: '' })).status).toBe(404);
    const d = await home(c.deputyCourt, COURT);
    expect(d.status).toBe(200);
    expect(d.body.can.approve).toBe(false);
    expect((await c.deputyCourt.post(`/payroll/${cut}/homes/${COURT}/approve`, { comments: '' })).status).toBe(403);
  });
  it('flags a clock-out before the end of the shift but does not reduce the rota hours', async () => {
    const s = await one(db(), `SELECT s.* FROM shift s JOIN attendance_record a ON a.shift_id=s.id WHERE s.location_id=$1 AND s.status='published' AND s.deleted_at IS NULL
        AND s.shift_date BETWEEN $2 AND $3 AND a.clock_out_at IS NOT NULL AND s.end_at < now() ORDER BY s.shift_date DESC LIMIT 1`, [COURT, period.start, cut]);
    if (!s) return; // early in a period there may be no finished shifts yet
    const before = (await home(c.managerCourt, COURT)).body;
    const att = (await one(db(), `SELECT id FROM attendance_record WHERE shift_id=$1`, [s.id]))!;
    await db().query(`UPDATE attendance_record SET clock_out_at = $2::timestamptz - interval '90 minutes', exceptions = array_append(array_remove(exceptions,'early_leave'),'early_leave'),
        minutes_early_leave=90, status='needs_review' WHERE id=$1`, [att.id, s.end_at]);
    const after = (await home(c.managerCourt, COURT)).body;
    expect(after.totals.ROTA).toBe(before.totals.ROTA);
    const ex = after.exceptions.find((e: any) => e.key === `attendance:${att.id}`);
    expect(ex).toMatchObject({ blocking: true, resolution: null });
    expect(ex.title).toContain('left 90 min early');
  });
  it('flags extra time and never adds it to hours unless an adjustment is authorised', async () => {
    const s = await one(db(), `SELECT s.*, a.id AS att_id FROM shift s JOIN attendance_record a ON a.shift_id=s.id WHERE s.location_id=$1 AND s.status='published' AND s.deleted_at IS NULL
        AND s.shift_date BETWEEN $2 AND $3 AND a.clock_out_at IS NOT NULL ORDER BY s.shift_date DESC LIMIT 1 OFFSET 1`, [COURT, period.start, cut]);
    if (!s) return;
    await db().query(`UPDATE attendance_record SET extra_minutes=60, extra_label='additional', extra_decision='accepted', exceptions=array_append(exceptions,'extra_time') WHERE id=$1`, [s.att_id]);
    const r = (await home(c.managerCourt, COURT)).body;
    const ex = r.exceptions.find((e: any) => e.key === `extra:${s.att_id}`);
    expect(ex).toMatchObject({ blocking: true, outcomes: ['adjustment_added', 'not_paid'] });
    expect(r.totals.ADDITIONAL ?? 0).toBe(0);
    // A note alone cannot add hours
    expect((await c.managerCourt.post(`/payroll/${cut}/homes/${COURT}/exceptions`, { keys: [ex.key], outcome: 'adjustment_added', note: 'x' })).status).toBe(400);
    expect((await c.managerCourt.post(`/payroll/${cut}/homes/${COURT}/exceptions`, { keys: [ex.key], outcome: 'rota_hours_stand', note: 'x' })).status).toBe(400);
    // An adjustment needs a reason, and must be for the same person
    expect((await c.managerCourt.post(`/payroll/${cut}/homes/${COURT}/adjustments`, { employeeId: s.employee_id, category: 'ADDITIONAL', minutes: 60, reason: '', sourceKey: ex.key })).status).toBe(400);
    const other = (await one(db(), `SELECT id FROM employee WHERE id<>$1 AND base_location_id=$2 LIMIT 1`, [s.employee_id, COURT]))!.id;
    expect((await c.managerCourt.post(`/payroll/${cut}/homes/${COURT}/adjustments`, { employeeId: other, category: 'ADDITIONAL', minutes: 60, reason: 'Agreed', sourceKey: ex.key })).status).toBe(400);
    const add = await c.managerCourt.post(`/payroll/${cut}/homes/${COURT}/adjustments`, { employeeId: s.employee_id, category: 'ADDITIONAL', minutes: 60, reason: 'Stayed for a late admission, agreed by the manager (fictional)', sourceKey: ex.key });
    expect(add.status).toBe(200);
    const r2 = (await home(c.managerCourt, COURT)).body;
    expect(r2.totals.ADDITIONAL).toBe(60);
    expect(r2.totals.ROTA).toBe(r.totals.ROTA);
    expect(r2.exceptions.find((e: any) => e.key === ex.key).resolution).toMatchObject({ outcome: 'adjustment_added' });
    expect((await auditFor('payroll.adjustment_added', add.body.id)).length).toBe(1);
    // Rota hours themselves were not changed
    expect((await one(db(), `SELECT changed_after_publish FROM shift WHERE id=$1`, [s.id]))!.changed_after_publish).toBe(s.changed_after_publish);
  });
  it('a shift with no clock-in is flagged; no times are made up', async () => {
    const r = (await home(c.managerCourt, COURT)).body;
    const nc = r.exceptions.find((e: any) => e.type === 'no_clock');
    if (!nc) return;
    expect(nc.outcomes).toEqual(['rota_hours_stand', 'adjustment_added']);
    const shiftId = Number(nc.key.split(':')[1]);
    expect(await one(db(), `SELECT 1 FROM attendance_record WHERE shift_id=$1`, [shiftId])).toBeNull();
  });
  it('sickness in the period is flagged for review without showing the reason', async () => {
    const r = (await home(c.managerCourt, COURT)).body;
    for (const e of r.exceptions.filter((x: any) => x.type === 'sickness')) {
      const ab = await one(db(), `SELECT notes FROM absence WHERE id=$1`, [Number(e.key.split(':')[1])]);
      const conf = await one(db(), `SELECT detail FROM absence_confidential WHERE absence_id=$1`, [Number(e.key.split(':')[1])]);
      if (ab?.notes) expect(JSON.stringify(e)).not.toContain(ab.notes);
      if (conf?.detail) expect(JSON.stringify(e)).not.toContain(conf.detail);
    }
  });
  it('an unpublished rota change blocks approval and cannot be noted away', async () => {
    const draft = await one(db(), `SELECT s.id FROM shift s WHERE s.location_id=$1 AND s.deleted_at IS NULL AND s.shift_date BETWEEN $2 AND $3 AND s.status='published' AND s.employee_id IS NOT NULL ORDER BY s.id LIMIT 1`, [COURT, period.start, cut]);
    await db().query(`UPDATE shift SET status='draft' WHERE id=$1`, [draft!.id]);
    const r = (await home(c.managerCourt, COURT)).body;
    const e = r.exceptions.find((x: any) => x.key === `draft:${draft!.id}`);
    expect(e).toMatchObject({ blocking: true, outcomes: [] });
    expect(r.totals.ROTA).toBeLessThan((await (async () => { await db().query(`UPDATE shift SET status='published' WHERE id=$1`, [draft!.id]); return (await home(c.managerCourt, COURT)).body.totals.ROTA; })()) + 1);
    await db().query(`UPDATE shift SET status='draft' WHERE id=$1`, [draft!.id]);
    expect((await c.managerCourt.post(`/payroll/${cut}/homes/${COURT}/exceptions`, { keys: [e.key], outcome: 'acknowledged', note: 'x' })).status).toBe(400);
    const ap = await c.managerCourt.post(`/payroll/${cut}/homes/${COURT}/approve`, { comments: '' });
    expect(ap.status).toBe(409);
    await db().query(`UPDATE shift SET status='published' WHERE id=$1`, [draft!.id]);
  });
  it('the manager deals with every exception, then approves; the approval records who, when, the home, the period and the rota version', async () => {
    await settleAll(c.managerCourt, COURT);
    const before = (await home(c.managerCourt, COURT)).body;
    const r = await c.managerCourt.post(`/payroll/${cut}/homes/${COURT}/approve`, { comments: 'Checked against the published rota (fictional)' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const a = await one(db(), `SELECT a.*, pp.cut_off FROM payroll_home_approval a JOIN payroll_period pp ON pp.id=a.period_id WHERE a.id=$1`, [r.body.id]);
    const mgrId = (await one(db(), `SELECT id FROM user_account WHERE email=$1`, [acc.managerCourt]))!.id;
    expect(a).toMatchObject({ location_id: COURT, approved_by: mgrId, cut_off: cut, comments: 'Checked against the published rota (fictional)', status: 'approved' });
    expect(a!.approved_at).toBeTruthy();
    expect(a!.rota_version).toEqual(before.rotaVersion);
    expect(a!.exceptions.length).toBe(before.exceptions.length);
    expect((await auditFor('payroll.home_approved', r.body.id)).length).toBe(1);
    const after = (await home(c.managerCourt, COURT)).body;
    expect(after.approval).toMatchObject({ state: 'approved', by: expect.any(String) });
    // No further changes while approved
    expect(after.can).toMatchObject({ adjust: false, resolve: false });
    expect((await c.managerCourt.post(`/payroll/${cut}/homes/${COURT}/approve`, { comments: '' })).status).toBe(409);
  });
  it('the approval goes out of date if the rota changes afterwards', async () => {
    const s = await findShift(`s.location_id=$2 AND s.status='published' AND s.employee_id IS NOT NULL AND s.shift_date <= $3`, [COURT, cut]);
    if (!s) return;
    const r = await c.managerCourt.patch(`/shifts/${s.id}`, { start: s.start_time, end: s.end_time, unpaidBreakMinutes: s.unpaid_break_minutes + 15, reason: 'Longer break (payroll test)' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const h = (await home(c.managerCourt, COURT)).body;
    expect(h.approval.state).toBe('out_of_date');
    expect(h.approval.reasons.join(' ')).toContain('rota has changed');
    // Withdraw and approve again
    expect((await c.managerCourt.post(`/payroll/${cut}/homes/${COURT}/withdraw`, { reason: '' })).status).toBe(400);
    expect((await c.managerCourt.post(`/payroll/${cut}/homes/${COURT}/withdraw`, { reason: 'Rota changed after approval' })).status).toBe(200);
    await settleAll(c.managerCourt, COURT);
    expect((await c.managerCourt.post(`/payroll/${cut}/homes/${COURT}/approve`, { comments: 'Re-approved' })).status).toBe(200);
    const all = await q(db(), `SELECT status FROM payroll_home_approval WHERE location_id=$1 ORDER BY id`, [COURT]);
    expect(all.map((x) => x.status)).toEqual(['withdrawn', 'approved']);
  });
});

describe('Consolidated position, export and lock', () => {
  it('HR and Finance see every home; managers cannot', async () => {
    expect((await c.managerCourt.get(`/payroll/${cut}/consolidated`)).status).toBe(404);
    const r = await c.finance.get(`/payroll/${cut}/consolidated`);
    expect(r.status).toBe(200);
    expect(r.body.homes.filter((h: any) => h.kind === 'home').map((h: any) => h.name).sort()).toEqual(['Sutton Court', 'Sutton Lodge', 'Sutton Manor']);
    expect(r.body.homes.find((h: any) => h.id === COURT).state).toBe('approved');
    expect(r.body.problems.some((p: any) => p.code === `not_approved:${LODGE}`)).toBe(true);
    // Each employee appears once, with hours against each home they worked at
    const ids = r.body.employees.map((e: any) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    const cross = r.body.employees.find((e: any) => Object.keys(e.byHome).length > 1);
    if (cross) expect(Object.values(cross.byHome).reduce((a: number, b: any) => a + b, 0)).toBe(cross.total);
  });
  it('cannot confirm ready or export while homes are not approved, unless an authorised override is recorded', async () => {
    expect((await c.hr.post(`/payroll/${cut}/ready`, {})).status).toBe(409);
    const blocked = await c.finance.post(`/payroll/${cut}/exports`, {});
    expect(blocked.status).toBe(409);
    expect(blocked.body.details.problems.length).toBeGreaterThan(0);
    expect((await c.managerCourt.post(`/payroll/${cut}/exports`, { overrideReason: 'x' })).status).toBe(403);
  });
  it('an override export includes only approved homes, lists the rest, and is audited', async () => {
    const r = await c.finance.post(`/payroll/${cut}/exports`, { overrideReason: 'Test of the override (fictional)' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const x = await one(db(), `SELECT * FROM payroll_export WHERE id=$1`, [r.body.id]);
    expect(x!.override_reason).toBe('Test of the override (fictional)');
    expect(x!.exception_report).toContain('Home not approved');
    expect(x!.file_content).not.toContain('Sutton Lodge');
    expect((await auditFor('payroll.export_generated_override', r.body.id)).length).toBe(1);
  });
  it('after all homes approve, HR confirms ready and Finance generates the export', async () => {
    for (const [who, loc] of [[c.managerLodge, LODGE], [c.managerManor, MANOR]] as const) {
      await settleAll(who, loc);
      expect((await who.post(`/payroll/${cut}/homes/${loc}/approve`, { comments: '' })).status).toBe(200);
    }
    const cons = (await c.hr.get(`/payroll/${cut}/consolidated`)).body;
    expect(cons.problems.map((p: any) => p.code)).toEqual(['not_ready']);
    expect(cons.can.confirmReady).toBe(true);
    expect((await c.hr.post(`/payroll/${cut}/ready`, { note: 'Totals checked (fictional)' })).status).toBe(200);
    expect((await auditFor('payroll.ready_confirmed')).length).toBe(1);
    const r = await c.finance.post(`/payroll/${cut}/exports`, {});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.revision).toBe(2);
    const x = (await one(db(), `SELECT * FROM payroll_export WHERE id=$1`, [r.body.id]))!;
    expect(x.format).toBe('provisional');
    expect(x.file_name).toContain('PROVISIONAL');
    const lines = x.file_content.trim().split('\r\n');
    expect(lines[0]).toContain('PROVISIONAL LAYOUT');
    expect(lines[1]).toBe('Payroll reference,Employee number,Surname,First name,Home,Pay category,Sage pay element,Hours');
    // No duplicate employee, home and category lines
    const keys = lines.slice(2).map((l: string) => l.split(',').slice(0, 1).concat(l.split(',').slice(4, 6)).join('|'));
    expect(new Set(keys).size).toBe(keys.length);
    // Totals match the approvals plus nothing else
    const approved = await q(db(), `SELECT lines FROM payroll_home_approval WHERE period_id=(SELECT id FROM payroll_period WHERE cut_off=$1) AND status='approved'`, [cut]);
    const approvedTotal = approved.flatMap((a) => a.lines).reduce((s: number, l: any) => s + l.minutes, 0);
    const missingRef = x.exception_report.split('\r\n').filter((l: string) => l.startsWith('No payroll reference')).length;
    expect(missingRef).toBe(0);
    expect(x.total_minutes).toBe(approvedTotal);
    expect(x.summary.employees).toBe(x.employee_count);
    // Earlier unconfirmed export was superseded but kept
    expect((await q(db(), `SELECT revision, status FROM payroll_export ORDER BY revision`)).map((e) => e.status)).toEqual(['superseded', 'generated']);
    // The exact file can be downloaded, and the download is audited
    const f = await c.finance.get(`/payroll/exports/${r.body.id}/file`);
    expect(f.status).toBe(200);
    expect(f.body).toBe(x.file_content);
    expect((await c.managerCourt.get(`/payroll/exports/${r.body.id}/file`)).status).toBe(403);
  });
  it('a person with no payroll reference is left out and listed in the exception report', async () => {
    const someone = await one(db(), `SELECT (l->>'employeeId')::int AS employee_id FROM payroll_home_approval a, jsonb_array_elements(a.lines) l WHERE a.status='approved' AND (l->>'minutes')::int > 0 LIMIT 1`);
    const ref = (await one(db(), `SELECT payroll_reference FROM employee WHERE id=$1`, [someone!.employee_id]))!.payroll_reference;
    await db().query(`UPDATE employee SET payroll_reference=NULL WHERE id=$1`, [someone!.employee_id]);
    const blocked = await c.finance.post(`/payroll/${cut}/exports`, {});
    expect(blocked.status).toBe(409);
    const r = await c.finance.post(`/payroll/${cut}/exports`, { overrideReason: 'Reference being set up (fictional)' });
    expect(r.status).toBe(200);
    const x = (await one(db(), `SELECT * FROM payroll_export WHERE id=$1`, [r.body.id]))!;
    expect(x.exception_report).toContain('No payroll reference');
    // Put it back through the audited route and regenerate cleanly
    expect((await c.hr.put(`/payroll/employees/${someone!.employee_id}/reference`, { reference: ref, reason: 'Restored (fictional)' })).status).toBe(200);
    const clash = (await one(db(), `SELECT id FROM employee WHERE payroll_reference IS NOT NULL AND id<>$1 LIMIT 1`, [someone!.employee_id]))!;
    expect((await c.hr.put(`/payroll/employees/${clash.id}/reference`, { reference: ref, reason: 'x' })).status).toBe(409);
  });
  it('confirming the export locks the period against ordinary changes', async () => {
    const gen = await c.finance.post(`/payroll/${cut}/exports`, {});
    expect(gen.status, JSON.stringify(gen.body)).toBe(200);
    const conf = await c.finance.post(`/payroll/exports/${gen.body.id}/confirm`, { note: 'Imported into Sage (fictional test)' });
    expect(conf.status).toBe(200);
    const p = (await one(db(), `SELECT * FROM payroll_period WHERE cut_off=$1`, [cut]))!;
    expect(p.locked_at).toBeTruthy();
    expect((await auditFor('payroll.export_confirmed', gen.body.id)).length).toBe(1);
    // Rota, approval and adjustments are now locked
    const s = await findShift(`s.status='published' AND s.employee_id IS NOT NULL AND s.shift_date <= $2`, [cut]);
    if (s) {
      const r = await c.hr.patch(`/shifts/${s.id}`, { start: s.start_time, end: s.end_time, reason: 'After lock' });
      expect(r.status).toBe(409);
      expect(r.body.error).toMatch(/locked/);
    }
    expect((await c.managerCourt.post(`/payroll/${cut}/homes/${COURT}/withdraw`, { reason: 'x' })).status).toBe(409);
    const emp = (await one(db(), `SELECT id FROM employee WHERE base_location_id=$1 LIMIT 1`, [COURT]))!.id;
    expect((await c.managerCourt.post(`/payroll/${cut}/homes/${COURT}/adjustments`, { employeeId: emp, category: 'ADDITIONAL', minutes: 30, reason: 'x' })).status).toBe(409);
    // Nothing new to revise yet
    expect((await c.finance.post(`/payroll/${cut}/exports`, {})).status).toBe(409);
  });
  it('a correction after lock needs authority and a reason, keeps the original, and produces a revised export', async () => {
    const original = (await one(db(), `SELECT * FROM payroll_export WHERE status='confirmed'`))!;
    const emp = (await one(db(), `SELECT id FROM employee WHERE base_location_id=$1 AND payroll_reference IS NOT NULL ORDER BY id LIMIT 1`, [COURT]))!.id;
    expect((await c.managerCourt.post(`/payroll/${cut}/corrections`, { locationId: COURT, employeeId: emp, category: 'ROTA', minutes: 120, reason: 'x' })).status).toBe(403);
    expect((await c.finance.post(`/payroll/${cut}/corrections`, { locationId: COURT, employeeId: emp, category: 'ROTA', minutes: 120, reason: '' })).status).toBe(400);
    const corr = await c.finance.post(`/payroll/${cut}/corrections`, { locationId: COURT, employeeId: emp, category: 'ROTA', minutes: 120, reason: 'Shift missed off the rota, agreed by the Home Manager (fictional)' });
    expect(corr.status).toBe(200);
    expect((await auditFor('payroll.correction_added', corr.body.id)).length).toBe(1);
    const rev = await c.finance.post(`/payroll/${cut}/exports`, {});
    expect(rev.status, JSON.stringify(rev.body)).toBe(200);
    const x = (await one(db(), `SELECT * FROM payroll_export WHERE id=$1`, [rev.body.id]))!;
    expect(x.total_minutes).toBe(original.total_minutes + 120);
    expect(x.summary.revisedFrom).toBe(original.revision);
    expect(x.summary.changes.length).toBe(1);
    expect(x.summary.changes[0].after - x.summary.changes[0].before).toBe(120);
    // The original confirmed export and its file are untouched
    const again = (await one(db(), `SELECT * FROM payroll_export WHERE id=$1`, [original.id]))!;
    expect(again.file_content).toBe(original.file_content);
    expect(again.status).toBe('confirmed');
    expect((await c.finance.post(`/payroll/exports/${rev.body.id}/confirm`, { note: 'Revised import (fictional)' })).status).toBe(200);
    // The approved figures themselves were not changed
    const approvals = await q(db(), `SELECT lines FROM payroll_home_approval WHERE location_id=$1 AND status='approved'`, [COURT]);
    expect(approvals.length).toBe(1);
    // A confirmed correction cannot be voided
    expect((await c.finance.post(`/payroll/adjustments/${corr.body.id}/void`, { reason: 'mistake' })).status).toBe(409);
  });
});

describe('Calculation details', () => {
  it('counts approved holiday at the base home, spread over the days that fall in the period', async () => {
    const p = await ensurePeriod(db(), cut);
    const emp = (await one(db(), `SELECT id FROM employee WHERE base_location_id=$1 AND contract_type='contracted' ORDER BY id DESC LIMIT 1`, [MANOR]))!.id;
    // A 10-day holiday of 60 hours with 5 days in the period
    const start = (await one(db(), `SELECT ($1::date - 4)::text AS d`, [cut]))!.d;
    const end = (await one(db(), `SELECT ($1::date + 5)::text AS d`, [cut]))!.d;
    await db().query(`INSERT INTO leave_request (employee_id, start_date, end_date, minutes, status) VALUES ($1,$2,$3,3600,'approved')`, [emp, start, end]);
    const r = await computeHome(db(), p, MANOR);
    const e = r.employees.find((x) => x.id === emp)!;
    expect(e.categories.HOLIDAY).toBe(1800);
    expect(e.holidayDays).toBe(5);
  });
});
