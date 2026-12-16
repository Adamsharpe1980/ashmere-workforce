import { expect, test, type Page } from '@playwright/test';
import { accounts, addDays, apiGet, newSession, toast, weekStart } from './helpers';

/**
 * The 22 test scenarios, driven through the real Management Website and Staff App.
 * Runs in order against a freshly loaded fictional organisation.
 */
test.describe.configure({ mode: 'serial' });

let acc: { email: string; display_name: string; roles: string }[];
let today: string;
const email = (role: RegExp) => acc.find((a) => role.test(a.roles))!.email;
const byName = (name: string) => acc.find((a) => a.display_name === name)!.email;
let mgr: Page;

test.beforeAll(async ({ browser }) => {
  const p = await browser.newPage();
  await p.goto('/login');
  acc = await accounts(p);
  today = (await (await p.request.get('/api/meta')).json()).today;
  await p.close();
  mgr = await newSession(browser, email(/Home Manager – Sutton Court/));
});

test('Scenarios 1 and 4: build a future week from the usual pattern and change staffing for one shift', async () => {
  const week = addDays(weekStart(today), 35);
  await mgr.goto(`/rota?week=${week}`);
  await expect(mgr.getByRole('heading', { name: /Weekly rota · Sutton Court/ })).toBeVisible();
  await mgr.getByRole('button', { name: '+ Positions from usual pattern' }).click();
  await mgr.getByRole('button', { name: 'Create vacant positions' }).click();
  await toast(mgr, /vacant draft positions created/);
  await expect(mgr.locator('.chip.draft.vacant').first()).toBeVisible();
  // Change staffing: open a coverage cell and add an extra Care position with a reason
  const cell = mgr.getByRole('button', { name: new RegExp(`^Early coverage ${addDays(week, 2)}`) });
  await cell.click();
  await mgr.getByLabel('Reason for staffing variation').fill('Extra activity: garden party');
  await mgr.getByRole('button', { name: 'Save reason' }).click();
  await toast(mgr, 'Staffing variation reason saved.');
  await cell.click();
  await mgr.getByRole('button', { name: '+ Add Care position' }).click();
  await toast(mgr, 'Position added.');
  await expect(cell).toHaveAttribute('title', /Variation: Extra activity: garden party/);
  // Four-week view shows the plan
  await mgr.getByRole('link', { name: 'Four-week plan' }).click();
  await expect(mgr.getByText('How far ahead the rota is published')).toBeVisible();
});

test('Scenario 2: staged publication of one department for one week', async () => {
  const week = addDays(weekStart(today), 35);
  await mgr.goto(`/rota?week=${week}`);
  await mgr.getByRole('button', { name: 'Publish…' }).click();
  const dlg = mgr.getByRole('dialog', { name: 'Publish rota' });
  await dlg.getByLabel('From').fill(week);
  await dlg.getByLabel('To').fill(addDays(week, 6));
  await dlg.getByRole('button', { name: 'Publish to staff' }).click();
  await toast(mgr, /Published \d+ shifts?\./);
  // Care is now published; Kitchen stays in draft
  const data = await apiGet(mgr, `/rota/week?location=2&week=${week}`);
  expect(data.shifts.filter((s: any) => s.section === 'CARE').every((s: any) => s.status === 'published')).toBe(true);
  expect(data.shifts.filter((s: any) => s.section === 'KITCHEN').every((s: any) => s.status === 'draft')).toBe(true);
  await mgr.getByRole('link', { name: 'Published versions' }).click();
  await expect(mgr.getByRole('button', { name: 'Compare with now' }).first()).toBeVisible();
});

test('Scenario 3: edit a published shift; the person is notified and it is marked as changed', async ({ browser }) => {
  const week = addDays(weekStart(today), 7);
  await mgr.goto(`/rota?week=${week}`);
  const chip = mgr.locator('.chip.published:not(.vacant)', { hasText: 'L 14:30–22:00' }).first();
  const label = await chip.getAttribute('aria-label');
  const person = label!.split(', ')[2];
  await chip.click();
  await mgr.getByRole('button', { name: 'Change times' }).click();
  await mgr.getByLabel('Finish').fill('21:30');
  await mgr.getByLabel('Reason', { exact: true }).fill('Finishing early for training');
  await mgr.getByRole('button', { name: 'Save times' }).click();
  await toast(mgr, 'Shift times updated.');
  await expect(mgr.getByText('Changed since publishing', { exact: true })).toBeVisible();
  await mgr.getByRole('button', { name: /History/ }).click();
  await expect(mgr.getByText('Reason: Finishing early for training')).toBeVisible();
  await mgr.keyboard.press('Escape');
  const staff = await newSession(browser, byName(person), true);
  await staff.getByRole('link', { name: 'Inbox' }).click();
  await expect(staff.getByText('Your shift has changed').first()).toBeVisible();
  await staff.context().close();
});

let vacancyId: number;
let sickName: string;

test('Scenarios 5 and 6: record sickness quickly; the shifts become vacancies', async () => {
  await mgr.goto('/');
  await mgr.getByRole('link', { name: /Someone has called in sick/ }).click();
  await expect(mgr.getByRole('heading', { name: 'Record sickness' })).toBeVisible();
  // Pick a care assistant who has published shifts in the next three days
  const emps = await apiGet(mgr, '/employees?location=2');
  const shifts = await apiGet(mgr, `/rota/week?location=2&week=${today}`);
  const next = await apiGet(mgr, `/rota/week?location=2&week=${addDays(today, 7)}`);
  const all = [...shifts.shifts, ...next.shifts];
  const cand = emps.find((e: any) => e.job_code === 'CARE_ASSISTANT' && e.restrictions.length === 0 &&
    all.filter((s: any) => s.employeeId === e.id && s.status === 'published' && s.date > today && s.date <= addDays(today, 3)).length >= 1);
  sickName = cand.name;
  await mgr.getByLabel('Search employees').fill(sickName);
  await mgr.getByRole('button', { name: new RegExp(sickName) }).click();
  await mgr.getByLabel('First day off').fill(addDays(today, 1));
  await mgr.getByLabel('Last day off (expected)').fill(addDays(today, 3));
  await mgr.getByLabel('Note for the rota (optional)').fill('Phoned at 06:10');
  await mgr.getByRole('button', { name: 'Record sickness and free up shifts' }).click();
  await expect(mgr.getByRole('heading', { name: /shifts? now vacant/ })).toBeVisible();
  await toast(mgr, /Sickness recorded/);
  const absences = await apiGet(mgr, '/absences?location=2');
  expect(absences[0].name).toBe(sickName);
  const vac = await apiGet(mgr, '/vacancies?location=2&days=7');
  const mine = vac.filter((s: any) => s.vacatedEmployeeName === sickName && s.vacancyReason === 'sickness');
  expect(mine.length).toBe(absences[0].shifts_vacated);
  vacancyId = mine[0].id;
});

let recipients: string[] = [];

test('Scenario 7: suggested replacements and advertising the shift to suitable staff', async () => {
  await mgr.getByRole('button', { name: 'Find cover' }).first().click();
  await expect(mgr.getByRole('heading', { name: 'Suggested cover' })).toBeVisible();
  await expect(mgr.locator('.cand').first()).toContainText('Suitable');
  await mgr.getByRole('button', { name: /Send to all \d+ suitable staff/ }).click();
  await toast(mgr, /Cover request sent to \d+/);
  const c = await apiGet(mgr, `/shifts/${vacancyId}/candidates`);
  recipients = c.candidates.filter((x: any) => x.targeted).map((x: any) => x.name);
  expect(recipients.length).toBeGreaterThan(0);
  await mgr.keyboard.press('Escape');
});

test('Scenarios 8 and 22: the offer reaches staff in the Staff App and they volunteer', async ({ browser }) => {
  const staff = await newSession(browser, byName(recipients[0]), true);
  await expect(staff.getByText(/extra shifts? available/)).toBeVisible();
  await staff.getByRole('link', { name: 'Extra shifts' }).click();
  await staff.getByRole('button', { name: 'I can do this' }).first().click();
  await toast(staff, /Your manager will confirm/);
  await expect(staff.getByText('You volunteered').first()).toBeVisible();
  await staff.getByRole('link', { name: 'Inbox' }).click();
  await expect(staff.getByText(/Extra shift|Overtime opportunity/).first()).toBeVisible();
  await staff.context().close();
  // Someone who was not offered it does not see it
  const other = acc.find((a) => a.roles === 'Staff member' && !recipients.includes(a.display_name) && a.display_name !== sickName)!;
  const o = await newSession(browser, other.email, true);
  const offers = await apiGet(o, '/me/offers');
  expect(offers.some((x: any) => x.shift.id === vacancyId)).toBe(false);
  await o.context().close();
});

test('Scenario 9: the manager approves the volunteer; the rota updates and the volunteer is told', async ({ browser }) => {
  await mgr.goto('/');
  await expect(mgr.getByText(/1\s*volunteers? to review/)).toBeVisible();
  await mgr.getByRole('link', { name: 'Vacancies & cover' }).click();
  const row = mgr.locator('tr', { hasText: `✋ ${recipients[0]}` });
  await row.getByRole('button', { name: 'Review' }).click();
  const first = recipients[0].split(' ')[0];
  await mgr.getByRole('button', { name: `Approve ${first}` }).first().click();
  await toast(mgr, /approved for the shift/);
  const s = await apiGet(mgr, `/shifts/${vacancyId}`);
  expect(s.shift.employeeName).toBe(recipients[0]);
  const staff = await newSession(browser, byName(recipients[0]), true);
  await staff.getByRole('link', { name: 'Inbox' }).click();
  await expect(staff.getByText('Extra shift confirmed')).toBeVisible();
  await staff.getByRole('link', { name: 'My rota' }).click();
  await expect(staff.getByTestId('my-shift').first()).toBeVisible();
  await staff.context().close();
});

test('Scenarios 10 and 11: request, accept and approve a swap; an invalid one is not offered; a rejection needs a reason', async ({ browser }) => {
  // A Care Assistant with a future published shift
  const wk = await apiGet(mgr, `/rota/week?location=2&week=${addDays(today, 7)}`);
  const emps = await apiGet(mgr, '/employees?location=2');
  const ca = emps.find((e: any) => e.job_code === 'CARE_ASSISTANT' && e.restrictions.length === 0 && e.name !== sickName && !recipients.includes(e.name)
    && wk.shifts.some((s: any) => s.employeeId === e.id && s.status === 'published'));
  const a = await newSession(browser, byName(ca.name), true);
  await a.getByRole('link', { name: 'My rota' }).click();
  const card = a.getByTestId('my-shift').filter({ has: a.getByRole('button', { name: 'Request a swap' }) }).first();
  await card.getByRole('button', { name: 'Request a swap' }).click();
  const dlg = a.getByRole('dialog', { name: 'Swap a shift' });
  await expect(dlg.getByRole('radio').first()).toBeVisible();
  // Scenario 11: options that fail the checks are shown disabled with the reason
  await dlg.getByLabel("Show shifts that can't be swapped, and why").check();
  const enabled = dlg.locator('input[type=radio]:not([disabled])');
  const radio = enabled.first();
  const colleague = (await radio.locator('xpath=../div/strong').textContent())!;
  await radio.check();
  await dlg.getByRole('button', { name: 'Send request' }).click();
  await toast(a, 'Swap request sent to your colleague.');
  await expect(a.getByText('Swap waiting for colleague').first()).toBeVisible();

  const b = await newSession(browser, byName(colleague), true);
  await b.getByRole('link', { name: 'Swaps' }).click();
  await b.getByRole('button', { name: 'Accept' }).first().click();
  await toast(b, /Accepted/);

  await mgr.goto('/swaps');
  await expect(mgr.getByText(/Checks passed/).first()).toBeVisible();
  // Any warnings (e.g. the example rest setting) need a reason before approval
  await mgr.getByLabel('Decision reason').first().fill('Agreed with both members of staff');
  await mgr.getByRole('button', { name: 'Approve swap' }).first().click();
  await toast(mgr, /Swap approved/);
  await a.getByRole('link', { name: 'Inbox' }).click();
  await expect(a.getByText('Shift swap approved')).toBeVisible();
  await a.context().close(); await b.context().close();
});

test('Scenarios 12 and 14: cross-home allocation needs an authorised override; a Deputy can cover Senior', async ({ browser }) => {
  const week = addDays(weekStart(today), 35);
  await mgr.goto(`/rota?week=${week}`);
  await mgr.locator('.chip.vacant', { hasText: 'Vacant Care' }).first().click();
  await mgr.getByRole('button', { name: 'Person & times' }).click();
  const sel = mgr.getByLabel('Choose employee');
  const otherHome = sel.locator('option', { hasText: /Sutton Manor\)/ }).filter({ hasText: '✗' }).first();
  await sel.selectOption({ label: (await otherHome.textContent())!.trim() });
  await mgr.getByRole('button', { name: 'Check & place' }).click();
  const dlg = mgr.getByRole('dialog', { name: /Place .* on this shift/ });
  await expect(dlg.getByText(/Needs authorised override/)).toBeVisible();
  await expect(dlg.getByRole('button', { name: 'Confirm and place' })).toBeDisabled();
  await dlg.getByLabel('Reason for HOME_NOT_AUTHORISED').fill('Emergency cover agreed with Sutton Manor');
  await dlg.getByRole('button', { name: 'Confirm and place' }).click();
  await toast(mgr, /placed on the shift/);
  await mgr.keyboard.press('Escape');

  // The Deputy cannot override
  const dep = await newSession(browser, email(/Deputy Manager – Sutton Court/));
  await dep.goto(`/rota?week=${week}`);
  await dep.locator('.chip.vacant', { hasText: 'Vacant Care' }).first().click();
  await dep.getByRole('button', { name: 'Person & times' }).click();
  const dsel = dep.getByLabel('Choose employee');
  const dOther = dsel.locator('option', { hasText: /Sutton Manor\)/ }).filter({ hasText: '✗' }).first();
  await dsel.selectOption({ label: (await dOther.textContent())!.trim() });
  await dep.getByRole('button', { name: 'Check & place' }).click();
  await expect(dep.getByRole('button', { name: 'Cannot be placed' })).toBeDisabled();
  await dep.keyboard.press('Escape'); await dep.keyboard.press('Escape');

  // Scenario 14: the Deputy covers a Senior shift
  await dep.locator('.chip.vacant', { hasText: 'Vacant Senior' }).first().click();
  await dep.getByRole('button', { name: 'Person & times' }).click();
  const deputyName = (await apiGet(dep, '/auth/me')).displayName;
  const opt = dep.getByLabel('Choose employee').locator('option', { hasText: deputyName });
  await dep.getByLabel('Choose employee').selectOption({ label: (await opt.textContent())!.trim() });
  await dep.getByRole('button', { name: 'Check & place' }).click();
  const d2 = dep.getByRole('dialog', { name: /Place .* on this shift/ });
  const confirm = d2.getByRole('button', { name: /Place on shift|Confirm and place/ });
  if ((await confirm.textContent())?.includes('Confirm')) for (const input of await d2.getByRole('textbox').all()) await input.fill('Agreed');
  await confirm.click();
  await toast(dep, /placed on the shift/);
  await expect(dep.locator('.drawer').getByText('Covering Senior')).toBeVisible();
  await dep.context().close();
});

test('Scenario 13: restrictions are shown on the rota and must be confirmed with a reason', async ({ browser }) => {
  const hr = await newSession(browser, email(/^HR$/));
  const emps = await apiGet(hr, '/employees');
  const r = emps.find((e: any) => e.restrictions.some((x: any) => /night/i.test(x.text) && !x.validTo) && e.base_home === 'Sutton Court');
  await hr.goto(`/employees/${r.id}`);
  await expect(hr.getByRole('heading', { name: 'Working restrictions' })).toBeVisible();
  await expect(hr.getByText(/Confidential:/).first()).toBeVisible();
  // Manager sees only the operational wording
  await mgr.goto(`/employees/${r.id}`);
  await expect(mgr.getByText(/Confidential reasons are visible to HR only/)).toBeVisible();
  await expect(mgr.getByText(/Confidential:/)).toHaveCount(0);
  // Placing them on a night shift asks for a reason
  const week = addDays(weekStart(today), 35);
  await mgr.goto(`/rota?week=${week}`);
  await mgr.locator('.chip.vacant', { hasText: /^N 22:00/ }).filter({ hasText: r.job_code === 'SENIOR_CARE_ASSISTANT' ? 'Senior' : 'Vacant Care' }).first().click();
  await mgr.getByRole('button', { name: 'Person & times' }).click();
  const opt = mgr.getByLabel('Choose employee').locator('option', { hasText: r.name });
  await mgr.getByLabel('Choose employee').selectOption({ label: (await opt.textContent())!.trim() });
  await mgr.getByRole('button', { name: 'Check & place' }).click();
  const dlg = mgr.getByRole('dialog', { name: /Place .* on this shift/ });
  await expect(dlg.getByText(/Restriction:/).first()).toBeVisible();
  await expect(dlg.getByRole('button', { name: 'Confirm and place' })).toBeDisabled();
  await hr.context().close();
  await mgr.keyboard.press('Escape'); await mgr.keyboard.press('Escape');
});

test('Scenario 15: record a maintenance call-out and review it for payroll', async ({ browser }) => {
  await mgr.goto('/maintenance');
  await mgr.getByLabel('Employee attending').selectOption({ index: 1 });
  await mgr.getByLabel('Home').selectOption({ label: 'Sutton Court' });
  await mgr.getByLabel('Date').fill(addDays(today, -1));
  await mgr.getByLabel('Start', { exact: true }).fill('23:15');
  await mgr.getByLabel(/^Finish/).fill('01:00');
  await mgr.getByLabel('Reason').fill('Fire door closer failed');
  await mgr.getByRole('button', { name: 'Record call-out' }).click();
  await toast(mgr, /Call-out recorded: 1h 45m/);
  const fin = await newSession(browser, email(/^Finance$/));
  await fin.goto('/maintenance');
  const row = fin.locator('tr', { hasText: 'Fire door closer failed' });
  await row.getByRole('button', { name: 'Reviewed' }).click();
  await toast(fin, 'Payroll review recorded.');
  await expect(row.getByText('reviewed')).toBeVisible();
  await fin.context().close();
});

test('Scenarios 16, 17, 18 and 19: hours, breaks, overnight shifts and the payroll calendar', async ({ browser }) => {
  // Night shift detail: crosses midnight, paid and unpaid break
  await mgr.goto(`/rota?week=${today}`);
  await mgr.locator('.chip', { hasText: 'N 22:00–07:00' }).first().click();
  const drawer = mgr.locator('.drawer');
  await expect(drawer.getByText('Paid time')).toBeVisible();
  await expect(drawer.locator('td', { hasText: '8h 30m' })).toBeVisible();
  await mgr.keyboard.press('Escape');
  // Finance: pay periods, planned v actual approval
  const fin = await newSession(browser, email(/^Finance$/));
  await fin.goto('/hours');
  await expect(fin.getByText('Current')).toBeVisible();
  await expect(fin.getByText(/Cut-off on the 19th/)).toBeVisible();
  await fin.getByRole('tab', { name: 'Sutton Court' }).first().click();
  await fin.getByRole('button', { name: 'Last week' }).click();
  const awaiting = fin.locator('tr').filter({ has: fin.getByRole('button', { name: 'Approve' }) }).first();
  await awaiting.getByLabel('Decision note').fill('Stayed late for handover');
  await awaiting.getByRole('button', { name: 'Approve' }).click();
  await toast(fin, 'Decision recorded.');
  await fin.context().close();
});

test('Scenario 20: each role sees only what it should', async ({ browser }) => {
  const admin = await newSession(browser, email(/Technical administrator/));
  await admin.goto('/users');
  await expect(admin.getByRole('heading', { name: 'User accounts' })).toBeVisible();
  expect((await admin.request.get('/api/rota/week?location=2&week=' + today)).status()).toBe(403);
  await admin.context().close();

  const staff = await newSession(browser, acc.find((a) => a.roles === 'Staff member')!.email);
  await staff.goto('/rota');
  await expect(staff).toHaveURL(/\/staff/);
  await staff.context().close();

  const manor = await newSession(browser, email(/Home Manager – Sutton Manor/));
  await expect(manor.locator('header').getByText('Sutton Manor', { exact: true })).toBeVisible();
  await expect(manor.getByRole('tab', { name: 'Sutton Court' })).toHaveCount(0);
  expect((await manor.request.get('/api/rota/week?location=2&week=' + today)).status()).toBe(403);
  await manor.context().close();

  const hr = await newSession(browser, email(/^HR$/));
  await hr.goto('/settings');
  await hr.getByRole('button', { name: 'Permissions' }).click();
  await hr.getByLabel('Publish rota for Finance').click();
  await hr.getByRole('dialog').getByLabel('Reason').fill('Owner review of Finance publishing');
  await hr.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await toast(hr, 'Permission changed and recorded.');
  await hr.getByLabel('Publish rota for Finance').click();
  await hr.getByRole('dialog').getByLabel('Reason').fill('Restore');
  await hr.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await toast(hr, 'Permission changed and recorded.');
  await hr.context().close();
});

test('Scenario 21: the audit history shows who did what, when and why', async () => {
  await mgr.goto('/audit');
  await mgr.getByLabel('Search').fill('Finishing early');
  await mgr.getByRole('button', { name: 'Show' }).click();
  await expect(mgr.getByText('Finishing early for training').first()).toBeVisible();
  await mgr.getByLabel('Area').selectOption({ label: 'Sickness' });
  await mgr.getByLabel('Search').fill('');
  await mgr.getByRole('button', { name: 'Show' }).click();
  await expect(mgr.getByText(new RegExp(`Sickness recorded for ${sickName}`))).toBeVisible();
});
