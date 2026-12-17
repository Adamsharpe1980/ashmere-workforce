/**
 * Payroll through the real interface: a Home Manager reviews and approves their home's hours, and HR or Finance
 * see the consolidated position and generate a provisional export. The period is not locked here, so the later
 * rota scenarios are unaffected (locking is covered by the integration tests).
 */
import { expect, test } from '@playwright/test';
import { accounts, newSession, toast } from './helpers';

test('A Home Manager deals with exceptions and approves their home; HR exports with a recorded override', async ({ browser }) => {
  const hr = await newSession(browser, 'riley.pemberton@example.test');
  const acc = await accounts(hr);
  const court = acc.find((a) => /Home Manager – Sutton Court/.test(a.roles))!.email;
  const manor = acc.find((a) => /Home Manager – Sutton Manor/.test(a.roles))!.email;

  const m = await newSession(browser, court);
  await m.getByRole('link', { name: 'Payroll' }).click();
  await expect(m.getByText('Payroll period being processed')).toBeVisible();
  await expect(m.getByRole('heading', { name: /\d{4}: .* to / })).toBeVisible();
  await expect(m.getByRole('tab', { name: 'Sutton Manor' })).toHaveCount(0);
  await expect(m.getByRole('heading', { name: 'Hours by person' })).toBeVisible();
  const approve = m.getByRole('button', { name: 'Approve payroll hours' });

  // Deal with exceptions through the interface: one at a time, or a whole group with one note
  const periods = await (await m.request.get('/api/payroll/periods')).json();
  const cut = periods.processing.cutOff;
  const load = async () => (await (await m.request.get(`/api/payroll/${cut}/homes/2`)).json());
  let h = await load();
  if (h.openBlocking > 0) await expect(approve).toBeDisabled();
  const first = h.exceptions.find((e: any) => e.blocking && !e.resolution && e.outcomes.some((o: string) => o !== 'adjustment_added'));
  if (first) {
    await m.getByRole('button', { name: 'Record decision' }).first().click();
    await m.getByLabel('How was this checked? (required)').fill('Checked with the nurse in charge (fictional)');
    await m.getByRole('button', { name: 'Save decision' }).click();
    await expect(m.getByRole('button', { name: /Show \d+ dealt with/ })).toBeVisible();
  }
  for (;;) {
    const btn = m.getByRole('button', { name: /^Deal with all \d+$/ }).first();
    if (!(await btn.count())) break;
    await btn.click();
    await m.getByLabel('How was this checked? (required)').fill('Checked against the signing-in book (fictional)');
    await m.getByRole('button', { name: 'Save decision' }).click();
    await m.waitForTimeout(600);
  }
  // Anything left (single items that need an adjustment, or a correction to decide) is settled through the API
  h = await load();
  for (const e of h.exceptions.filter((x: any) => x.blocking && !x.resolution)) {
    if (e.outcomes.includes('adjustment_added') && !e.outcomes.some((o: string) => o !== 'adjustment_added')) {
      await m.request.post(`/api/payroll/${cut}/homes/2/adjustments`, { data: { employeeId: e.employeeId, category: 'ADDITIONAL', minutes: 15, reason: 'Agreed (fictional)', sourceKey: e.key }, headers: { 'x-aw-request': '1' } });
    } else if (e.outcomes.length) {
      await m.request.post(`/api/payroll/${cut}/homes/2/exceptions`, { data: { keys: [e.key], outcome: e.outcomes.find((o: string) => o !== 'adjustment_added'), note: 'Checked (fictional)' }, headers: { 'x-aw-request': '1' } });
    } else if (e.type === 'correction') {
      await m.request.post(`/api/attendance-corrections/${e.key.split(':')[1]}/decide`, { data: { approve: true, note: 'Checked' }, headers: { 'x-aw-request': '1' } });
    }
  }
  await m.reload();
  await expect(m.getByText('All dealt with')).toBeVisible();
  await m.getByLabel('Comments or exceptions to note (optional)').fill('Checked against the published rota (fictional)');
  await approve.click();
  await toast(m, 'Payroll hours approved.');
  await expect(m.getByText(/Approved by .* Rota version [0-9a-f]{16}/)).toBeVisible();

  // Another home's manager cannot open Sutton Court's payroll
  const mm = await newSession(browser, manor);
  expect((await mm.request.get(`/api/payroll/${cut}/homes/2`)).status()).toBe(404);
  await mm.context().close();

  // HR: consolidated view, blocked export, then an override with a reason
  await hr.getByRole('link', { name: 'Payroll' }).click();
  await expect(hr.getByRole('tab', { name: 'All homes and export' })).toHaveAttribute('aria-selected', 'true');
  const approvals = hr.locator('.card').filter({ has: hr.getByRole('heading', { name: 'Home approvals' }) });
  await expect(approvals.getByRole('row', { name: /Sutton Court/ })).toContainText('Approved');
  await expect(approvals.getByRole('row', { name: /Sutton Lodge/ })).toContainText('Not approved');
  await expect(hr.getByText('Sutton Lodge has not approved its hours.')).toBeVisible();
  await expect(hr.getByRole('button', { name: 'Generate Sage 50 Payroll Export' })).toBeDisabled();
  await hr.getByRole('button', { name: 'Generate with override…' }).click();
  await hr.getByRole('dialog').locator('textarea').fill('Test of the export file only (fictional)');
  await hr.getByRole('button', { name: 'Generate export' }).click();
  await toast(hr, /Export revision \d+ generated/);
  const exportsCard = hr.locator('.card').filter({ has: hr.getByRole('heading', { name: 'Exports' }) });
  await expect(exportsCard).toContainText('Override');
  await expect(exportsCard).toContainText('Not yet confirmed');
  const download = hr.waitForEvent('download');
  await exportsCard.getByRole('link', { name: 'Export file' }).first().click();
  expect((await download).suggestedFilename()).toMatch(/^ashmere-payroll-\d{4}-\d{2}-19-r\d+-PROVISIONAL\.csv$/);
  await expect(hr.getByText('Provisional export layout.')).toBeVisible();
  await m.context().close();
  await hr.context().close();
});
