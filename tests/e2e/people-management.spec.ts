import { expect, test } from '@playwright/test';
import { accounts, apiGet, newSession, toast } from './helpers';

/**
 * People management (stage 4) through the real screens: a supervision recorded by a Home Manager and acknowledged
 * in the Staff App (private notes never shown to staff), a policy read and signed in the Staff App, a staff check
 * recorded by HR, and an accepted candidate set up as a new starter with a checklist.
 * Uses Sutton Lodge staff and the fictional recent starter Harriet Bulwell, so it does not depend on other files.
 */
test.describe.configure({ mode: 'serial' });

let acc: { email: string; display_name: string; roles: string }[];
const email = (role: RegExp) => acc.find((a) => role.test(a.roles))!.email;
const lodge: { id: number; name: string; email: string }[] = [];

test.beforeAll(async ({ browser }) => {
  const p = await newSession(browser, 'riley.pemberton@example.test');
  acc = await accounts(p);
  const list = await apiGet(p, '/people?location=1&status=active');
  for (const e of list.filter((x: any) => x.job_title === 'Care Assistant' && x.sign_in === 'active' && x.base_location_id === 1).slice(-3)) {
    const pr = await apiGet(p, `/people/${e.id}`);
    lodge.push({ id: e.id, name: e.name, email: pr.employee.workEmail });
  }
  await p.context().close();
});

test('A Home Manager records a supervision; the employee reads and acknowledges it in the Staff App', async ({ browser }) => {
  const who = lodge[0];
  const mgr = await newSession(browser, email(/Home Manager – Sutton Lodge/));
  await mgr.goto(`/employees/${who.id}?tab=reviews`);
  await mgr.getByRole('button', { name: 'Record a supervision' }).click();
  const dlg = mgr.getByRole('dialog');
  await dlg.getByLabel(/^Summary/).fill('Talked about the new rota pattern (fictional E2E).');
  await dlg.getByLabel(/^Private manager notes/).fill('E2E-PRIVATE manager-only note');
  await dlg.getByRole('button', { name: 'Add an action' }).click();
  await dlg.getByLabel('Action').fill('Read the updated handover guide (fictional)');
  await dlg.getByRole('button', { name: 'Save' }).click();
  await toast(mgr, /shared with the employee/);
  await expect(mgr.getByTestId('review-item').first()).toContainText('E2E-PRIVATE');

  const st = await newSession(browser, who.email, true);
  await st.goto('/staff');
  await st.getByTestId('todo-reviews').click();
  const card = st.getByTestId('my-review').filter({ hasText: 'new rota pattern' });
  await expect(card).toBeVisible();
  await expect(st.locator('body')).not.toContainText('E2E-PRIVATE');
  await card.getByRole('button', { name: 'I have read this' }).click();
  await st.getByRole('dialog').getByLabel(/Comment/).fill('Thanks (fictional)');
  await st.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click();
  await toast(st, /manager has been told/);
  const action = st.getByTestId('my-action').filter({ hasText: 'handover guide' });
  await action.getByRole('button', { name: 'Mark as done' }).click();
  await expect(action).toHaveCount(0);

  await mgr.reload();
  await expect(mgr.getByTestId('review-item').first()).toContainText('Acknowledged');
  await expect(mgr.getByTestId('review-item').first()).toContainText('Thanks (fictional)');
});

test('A member of staff reads and signs a policy; HR sees the sign-off count go up', async ({ browser }) => {
  const hr = await newSession(browser, 'riley.pemberton@example.test');
  const before = (await apiGet(hr, '/policies')).policies.find((p: any) => p.code === 'EXAMPLE_LONE_WORKING');
  const st = await newSession(browser, 'harriet.bulwell@example.test', true);
  await st.goto('/staff/me/policies');
  const pol = st.getByTestId('my-policy').filter({ hasText: 'Lone working' });
  await expect(pol).toContainText('To sign');
  await pol.click();
  const dlg = st.getByRole('dialog');
  await expect(dlg).toContainText('not an Ashmere policy');
  await expect(dlg.getByRole('button', { name: 'Confirm I have read it' })).toBeDisabled();
  await dlg.getByLabel('I have read and understood this policy').check();
  await dlg.getByRole('button', { name: 'Confirm I have read it' }).click();
  await toast(st, /Recorded/);
  await expect(st.getByTestId('my-policy').filter({ hasText: 'Lone working' })).toContainText('Signed');
  await hr.goto(`/policies/${before.id}`);
  await expect(hr.getByRole('heading', { name: /Lone working/ })).toBeVisible();
  const after = (await apiGet(hr, '/policies')).policies.find((p: any) => p.code === 'EXAMPLE_LONE_WORKING');
  expect(after.signed).toBe(before.signed + 1);
});

test('HR records a DBS check; the Home Manager sees it is in place but not the reference', async ({ browser }) => {
  const who = lodge[1];
  const hr = await newSession(browser, 'riley.pemberton@example.test');
  await hr.goto(`/employees/${who.id}?tab=checks`);
  const row = hr.getByTestId('checks-table').locator('tr').filter({ hasText: 'DBS check' });
  await row.getByRole('button', { name: 'Record a check' }).click();
  const dlg = hr.getByRole('dialog');
  await dlg.getByLabel(/^Reference/).fill('FICT-E2E-12345');
  await dlg.getByLabel(/^Recheck by/).fill('2027-12-01');
  await dlg.getByRole('button', { name: 'Save' }).click();
  await toast(hr, /Check recorded/);
  await expect(row).toContainText('FICT-E2E-12345');
  const mgr = await newSession(browser, email(/Home Manager – Sutton Lodge/));
  await mgr.goto(`/employees/${who.id}?tab=checks`);
  const mrow = mgr.getByTestId('checks-table').locator('tr').filter({ hasText: 'DBS check' });
  await expect(mrow).toContainText('In place');
  await expect(mgr.locator('body')).not.toContainText('FICT-E2E-12345');
  await expect(mgr.getByText('visible to HR only')).toBeVisible();
});

test('HR sets up an accepted candidate as a new starter with a checklist', async ({ browser }) => {
  const hr = await newSession(browser, 'riley.pemberton@example.test');
  const vac = (await apiGet(hr, '/recruitment/vacancies')).vacancies.find((v: any) => v.title === 'Care assistant (nights)');
  await hr.goto(`/recruitment/${vac.id}`);
  await hr.getByTestId('pipeline').getByRole('button', { name: /Dylan Kimberley/ }).click();
  const drawer = hr.getByRole('dialog');
  const meta = await (await hr.request.get('/api/meta')).json();
  const [y, m, d] = meta.today.split('-').map(Number);
  await drawer.getByLabel('Start date').fill(new Date(Date.UTC(y, m - 1, d + 21)).toISOString().slice(0, 10));
  await drawer.getByRole('button', { name: 'Create employee record' }).click();
  await toast(hr, /created with a new starter checklist/);
  await expect(hr).toHaveURL(/tab=checks/);
  const ob = hr.getByTestId('onboarding');
  await expect(ob).toContainText('Right to work checked');
  await expect(hr.getByTestId('readiness')).toContainText('Awaiting checks');
  await expect(hr.getByTestId('readiness')).toContainText('DBS check');
  await expect(hr.getByRole('heading', { name: 'Dylan Kimberley' })).toBeVisible();
});
