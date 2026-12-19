import { expect, test, type Page } from '@playwright/test';
import { accounts, addDays, newSession, toast, weekStart } from './helpers';

/** Saved shift patterns and dragging a name onto a vacant shift, through the real rota screen. */
test.describe.configure({ mode: 'serial' });

let mgr: Page;
let today: string;

test.beforeAll(async ({ browser }) => {
  const p = await browser.newPage();
  await p.goto('/login');
  const acc = await accounts(p);
  today = (await (await p.request.get('/api/meta')).json()).today;
  await p.close();
  mgr = await newSession(browser, acc.find((a) => /Home Manager – Sutton Court/.test(a.roles))!.email);
});

test('A manager saves next week as a pattern and applies it to weeks far ahead', async () => {
  const next = addDays(weekStart(today), 7);
  await mgr.goto(`/rota?week=${next}`);
  await mgr.getByRole('button', { name: '★ Save as pattern' }).click();
  const dlg = mgr.locator('.modal');
  await dlg.getByLabel('Pattern name').fill('E2E kitchen week');
  for (const s of ['Care', 'Housekeeping & Domestic']) await dlg.getByLabel(s).uncheck();
  await dlg.getByRole('button', { name: 'Save pattern' }).click();
  await toast(mgr, /Pattern "E2E kitchen week" saved/);

  const far = addDays(weekStart(today), 7 * 30);
  await mgr.goto(`/rota?week=${far}`);
  await mgr.getByRole('button', { name: '↻ Apply a saved pattern' }).click();
  await dlg.getByTestId('pattern-list').getByText('E2E kitchen week').click();
  await dlg.getByLabel('Number of weeks').fill('3');
  await dlg.getByRole('button', { name: 'Add as drafts' }).click();
  await expect(dlg.locator('.alert.ok')).toContainText('over 3 weeks');
  await dlg.getByRole('button', { name: 'Done' }).click();
  await expect(mgr.locator('.chip.draft').first()).toBeVisible();
});

test('A manager drags a name onto a vacant shift to fill it', async () => {
  const week = addDays(weekStart(today), 7 * 33);
  await mgr.goto(`/rota?week=${week}`);
  await mgr.getByRole('button', { name: '+ Positions from usual pattern' }).click();
  const dlg = mgr.locator('.modal');
  for (const s of ['Care', 'Housekeeping & Domestic']) await dlg.getByLabel(s).uncheck();
  await dlg.getByRole('button', { name: 'Create vacant positions' }).click();
  await toast(mgr, /vacant draft positions created/);
  await mgr.getByLabel('Department').selectOption('KITCHEN');
  const vacant = mgr.locator('tr.vacant-row .chip.vacant').first();
  await expect(vacant).toBeVisible();
  const before = await mgr.locator('tr.vacant-row .chip.vacant').count();
  const name = mgr.getByTestId('drag-name').first();
  const who = (await name.innerText()).replace('⠿', '').trim();
  await name.dragTo(vacant);
  await expect(dlg).toContainText(`Place ${who} on this shift`);
  const go = dlg.getByRole('button', { name: /Place on shift|Confirm and place/ });
  if (await dlg.getByRole('button', { name: 'Confirm and place' }).isVisible()) {
    for (const t of await dlg.locator('textarea, input[type=text]').all()) await t.fill('Fictional test');
  }
  await go.click();
  await expect(mgr.locator('tr.vacant-row .chip.vacant')).toHaveCount(before - 1);
});
