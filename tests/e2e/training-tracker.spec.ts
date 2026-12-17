/**
 * Training matrix and tracker through the real interface: the training lead sees the tracker with costs and
 * the rates, a home manager sees their own home without costs, and a member of staff sees their own tracker.
 */
import { expect, test } from '@playwright/test';
import { accounts, apiGet, newSession } from './helpers';

test('The training lead uses the matrix filters and the tracker, with costs', async ({ browser }) => {
  const tl = await newSession(browser, 'morgan.ashby@example.test');
  await tl.goto('/training');
  const matrix = tl.getByTestId('training-matrix');
  await expect(matrix).toBeVisible();
  await expect(matrix.locator('thead')).toContainText('Care Certificate');
  await tl.getByLabel('Course group').selectOption('Health and safety');
  await expect(matrix.locator('thead')).not.toContainText('Care Certificate');
  await expect(matrix.locator('thead')).toContainText('Fire Awareness');
  await tl.getByLabel('Role group').selectOption('Kitchen');
  await expect(matrix.locator('tbody tr').first()).toContainText(/Chef|Kitchen Assistant/);

  await tl.getByRole('tab', { name: 'Training tracker' }).click();
  await expect(tl.getByTestId('tracker-kpis')).toContainText('Overdue now');
  await expect(tl.getByTestId('tracker-months')).toContainText('Overdue now');
  await expect(tl.getByTestId('tracker-months')).toContainText('Estimated cost');
  await expect(tl.getByTestId('tracker-items')).toContainText('£');
  await tl.getByRole('button', { name: /Due in the next 30 days/ }).click();
  await expect(tl.getByRole('heading', { name: /Due in the next 30 days \(\d+\)/ })).toBeVisible();
  const download = tl.waitForEvent('download');
  await tl.getByRole('button', { name: 'Download CSV' }).click();
  expect((await download).suggestedFilename()).toMatch(/^training-tracker-\d{4}-\d{2}-\d{2}\.csv$/);

  await tl.getByRole('tab', { name: 'Courses & competencies' }).click();
  await expect(tl.getByTestId('training-rates')).toContainText('£12.80');
  await expect(tl.getByTestId('requirements')).toContainText('Food Safety Level 2');
  await tl.context().close();
});

test('A home manager sees the tracker for their home without costs', async ({ browser }) => {
  const p = await newSession(browser, 'riley.pemberton@example.test');
  const acc = await accounts(p);
  await p.context().close();
  const mgr = await newSession(browser, acc.find((a) => /Home Manager – Sutton Court/.test(a.roles))!.email);
  await mgr.goto('/training');
  await mgr.getByRole('tab', { name: 'Training tracker' }).click();
  await expect(mgr.getByTestId('tracker-items')).toBeVisible();
  await expect(mgr.getByTestId('tracker-items')).not.toContainText('£');
  await expect(mgr.getByTestId('tracker-months')).not.toContainText('Estimated cost');
  await mgr.getByRole('tab', { name: 'Courses & competencies' }).click();
  await expect(mgr.getByTestId('requirements')).toBeVisible();
  await expect(mgr.getByTestId('training-rates')).toHaveCount(0);
  await mgr.context().close();
});

test('A member of staff sees their own training tracker in the Staff App', async ({ browser }) => {
  const p = await newSession(browser, 'riley.pemberton@example.test');
  const list = await apiGet(p, '/people?location=1&status=active');
  const e = list.find((x: any) => x.job_title === 'Care Assistant' && x.sign_in === 'active');
  const email = (await apiGet(p, `/people/${e.id}`)).employee.workEmail;
  await p.context().close();
  const st = await newSession(browser, email, true);
  await st.goto('/staff');
  await expect(st.getByTestId('training-card')).toContainText('% in date');
  await st.getByTestId('training-card').click();
  await expect(st).toHaveURL(/\/staff\/me\/training$/);
  await expect(st.getByTestId('my-training-summary')).toContainText(/of 38 courses your role needs are in date/);
  await expect(st.getByRole('progressbar', { name: 'Training in date' })).toBeVisible();
  await expect(st.getByTestId('my-course').first()).toContainText(/min · (renew every|once only)/);
  await expect(st.locator('body')).not.toContainText('£');
  await st.context().close();
});
