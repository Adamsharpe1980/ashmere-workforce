import { expect, test, type Page } from '@playwright/test';
import { accounts, apiGet, newSession, toast } from './helpers';

/**
 * HR programme (stage 3) through the real screens: clocking in and out, attendance review, sickness reported
 * in the Staff App reaching HR with the confidential part restricted, holiday cancellation with manager agreement,
 * certificate upload and verification, and the training matrix and holiday calendar.
 * Uses its own fictional Sutton Court care assistants; it does not depend on the order of the other test files.
 */
test.describe.configure({ mode: 'serial' });

let acc: { email: string; display_name: string; roles: string }[];
const email = (role: RegExp) => acc.find((a) => role.test(a.roles))!.email;
const people: { id: number; name: string; email: string }[] = [];

test.beforeAll(async ({ browser }) => {
  const p = await newSession(browser, 'riley.pemberton@example.test');
  acc = await accounts(p);
  // Court care assistants with an active sign-in, not already clocked in
  const list = await apiGet(p, '/people?location=2&status=active');
  for (const e of list.filter((x: any) => x.job_title === 'Care Assistant' && x.sign_in === 'active' && x.base_location_id === 2).slice(0, 6)) {
    const pr = await apiGet(p, `/people/${e.id}`);
    people.push({ id: e.id, name: e.name, email: pr.employee.workEmail });
  }
  await p.context().close();
});

async function staffSession(browser: any, i: number): Promise<Page> { return newSession(browser, people[i].email, true); }

test('A member of staff clocks in and out in the Staff App and their Home Manager reviews it', async ({ browser }) => {
  const st = await staffSession(browser, 0);
  await st.goto('/staff');
  const card = st.getByTestId('clock-card');
  await expect(card).toBeVisible();
  // During the day the fictional data may already have this person clocked in for today's shift: clock out first
  if (await card.getByRole('button', { name: 'Clock out' }).isVisible()) {
    await card.getByRole('button', { name: 'Clock out' }).click();
    await toast(st, /Clocked out/);
    await st.reload();
    await expect(card).toBeVisible();
  }
  if (await card.getByRole('button', { name: 'Clock in without a shift' }).isVisible()) {
    await card.getByRole('button', { name: 'Clock in without a shift' }).click();
    await card.getByLabel(/Why are you working/).fill('Asked to help with an activity (fictional)');
  }
  await card.getByRole('button', { name: 'Clock in' }).click();
  await toast(st, /Clocked in/);
  await expect(card.getByRole('button', { name: 'Clock out' })).toBeVisible();
  await st.waitForTimeout(1100);
  await card.getByRole('button', { name: 'Clock out' }).click();
  await toast(st, /Clocked out/);
  await st.goto('/staff/clock');
  await expect(st.getByTestId('my-attendance').first()).toBeVisible();

  const mgr = await newSession(browser, email(/Home Manager – Sutton Court/));
  await mgr.goto('/attendance');
  await mgr.getByLabel('Home').selectOption({ label: 'Sutton Court' });
  const row = mgr.getByTestId('attendance-row').filter({ hasText: people[0].name }).first();
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Review' }).click();
  const dlg = mgr.locator('.modal');
  const extra = dlg.getByLabel(/Extra time/);
  if (await extra.isVisible()) await extra.selectOption('accepted');
  await dlg.getByLabel(/Note/).fill('Checked with the nurse in charge (fictional)');
  await dlg.getByRole('button', { name: 'Save review' }).click();
  await toast(mgr, /approved/i);
  await mgr.context().close();
  await st.context().close();
});

test('Sickness reported in the Staff App is recorded, and only HR sees the confidential part', async ({ browser }) => {
  const st = await staffSession(browser, 1);
  await st.goto('/staff/me/sickness');
  await st.getByRole('button', { name: 'Tell my manager' }).click();
  await toast(st, /manager has been told/i);
  await expect(st.getByText(/It has been recorded/)).toBeVisible();
  await expect(st.getByTestId('my-absence').first()).toBeVisible();
  await st.context().close();

  const hr = await newSession(browser, email(/\bHR\b/));
  await hr.goto('/absence');
  const row = hr.getByTestId('absence-row').filter({ hasText: people[1].name }).first();
  await expect(row.getByText('Reported in the Staff App')).toBeVisible();
  await row.getByRole('link', { name: 'Open' }).click();
  await expect(hr.getByTestId('confidential')).toBeVisible();
  const url = hr.url();
  await hr.context().close();

  const mgr = await newSession(browser, email(/Home Manager – Sutton Court/));
  await mgr.goto(new URL(url).pathname);
  await expect(mgr.getByTestId('no-confidential')).toBeVisible();
  await expect(mgr.getByTestId('confidential')).toHaveCount(0);
  await mgr.context().close();
});

test('A member of staff asks to cancel approved holiday and the manager agrees', async ({ browser }) => {
  const st = await staffSession(browser, 2);
  const day = new Date(Date.now() + 70 * 86400000).toISOString().slice(0, 10);
  await st.goto('/staff/me/holiday');
  await st.getByRole('button', { name: 'Request holiday' }).click();
  const d1 = st.locator('.modal');
  await d1.getByLabel('First day', { exact: true }).fill(day);
  await d1.getByLabel('Last day').fill(day);
  await d1.getByLabel('Hours of holiday').fill('7.5');
  await d1.getByRole('button', { name: 'Send request' }).click();

  const mgr = await newSession(browser, email(/Home Manager – Sutton Court/));
  await mgr.goto('/holiday');
  let row = mgr.getByTestId('leave-row').filter({ hasText: people[2].name }).first();
  await row.getByRole('button', { name: 'Checks' }).click();
  await expect(mgr.getByTestId('leave-checks')).toBeVisible();
  await row.getByRole('button', { name: 'Approve' }).click();
  await mgr.locator('.modal').getByRole('button', { name: 'Approve' }).click();
  await toast(mgr, /approved/i);

  await st.reload();
  const card = st.getByTestId('leave-request').filter({ hasText: '7h 30m' }).first();
  await card.getByRole('button', { name: 'Ask to cancel this holiday' }).click();
  await st.locator('.modal').getByLabel(/Why do you want to cancel/).fill('Plans changed (fictional)');
  await st.locator('.modal').getByRole('button', { name: 'Send to my manager' }).click();
  await toast(st, /stays booked/);
  await expect(card.getByText('Cancellation asked')).toBeVisible();

  await mgr.reload();
  row = mgr.getByTestId('leave-row').filter({ hasText: people[2].name }).filter({ hasText: 'cancellation asked' }).first();
  await row.getByRole('button', { name: 'Allow cancellation' }).click();
  await mgr.locator('.modal').getByRole('button', { name: 'Allow cancellation' }).click();
  await toast(mgr, /Decision saved/);
  await mgr.context().close();
  await st.reload();
  await expect(st.getByTestId('leave-history').filter({ hasText: 'Cancelled' }).first()).toBeVisible();
  await st.context().close();
});

test('A member of staff uploads a certificate and the training lead verifies it', async ({ browser }) => {
  const st = await staffSession(browser, 3);
  await st.goto('/staff/me/training');
  await expect(st.getByTestId('my-training-summary')).toContainText('in date');
  // A course this person has to do now (missing or expired), from their own tracker
  const todo = (await apiGet(st, '/me/training')).courses.find((c: any) => c.level === 'required' && ['missing', 'expired'].includes(c.state));
  const name: string = todo.name;
  const course = st.getByTestId('my-course').filter({ hasText: name });
  await course.getByRole('button', { name: 'Upload a certificate' }).click();
  const dlg = st.locator('.modal');
  await dlg.getByLabel('Date completed').fill(new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10));
  await dlg.getByLabel(/Certificate/).setInputFiles({ name: 'certificate.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n') });
  await dlg.getByRole('button', { name: 'Send for checking' }).click();
  await toast(st, /Sent for checking/);
  await expect(course.getByText('Awaiting check')).toBeVisible();

  const tl = await newSession(browser, 'morgan.ashby@example.test');
  await tl.goto('/training');
  await expect(tl.getByTestId('training-matrix')).toBeVisible();
  await tl.getByRole('tab', { name: /Certificates to check/ }).click();
  const row = tl.getByTestId('verify-row').filter({ hasText: people[3].name }).filter({ hasText: name });
  await row.getByRole('button', { name: 'Verify' }).click();
  await tl.locator('.modal').getByRole('button', { name: 'Verify' }).click();
  await toast(tl, /verified/i);
  await tl.context().close();

  await st.reload();
  await expect(st.getByTestId('my-training-summary')).toBeVisible();
  await st.getByText(/^Up to date \(/).click();   // valid courses are folded away under "Up to date"
  await expect(st.getByTestId('my-course').filter({ hasText: name }).getByText('Valid')).toBeVisible();
  await st.context().close();
});

test('HR sees the holiday calendar across homes and the absence report', async ({ browser }) => {
  const hr = await newSession(browser, email(/\bHR\b/));
  await hr.goto('/holiday');
  await hr.getByRole('tab', { name: 'Calendar' }).click();
  await expect(hr.getByTestId('holiday-calendar')).toBeVisible();
  await hr.getByRole('tab', { name: /Entitlements/ }).click();
  await expect(hr.getByTestId('entitlement-row').first()).toBeVisible();
  await hr.goto('/absence');
  await hr.getByRole('tab', { name: 'Reports' }).click();
  await expect(hr.getByText('Return-to-work due').first()).toBeVisible();
  await hr.context().close();
});

test('Staff cannot open the management HR screens or another person\'s records', async ({ browser }) => {
  const st = await staffSession(browser, 4);
  for (const path of ['/attendance?location=2&from=2026-01-01&to=2026-01-02', '/absence-records', '/training/matrix', '/holiday/calendar?from=2026-01-01&to=2026-01-02', `/people/${people[5].id}/training`]) {
    const r = await st.request.get(`/api${path}`);
    expect([403, 404], path).toContain(r.status());
  }
  await st.goto('/attendance');
  await expect(st).toHaveURL(/\/staff/);
  await st.context().close();
});
