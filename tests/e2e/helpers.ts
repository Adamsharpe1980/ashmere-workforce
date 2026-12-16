import { expect, type Browser, type Page } from '@playwright/test';

export const PASSWORD = 'Fictional-Test-2026';

export async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}

export async function newSession(browser: Browser, email: string, mobile = false) {
  const ctx = await browser.newContext(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await signIn(page, email);
  return page;
}

/** Calls the API with the page's own session (same permissions as the signed-in user). */
export async function apiGet(page: Page, path: string) {
  const r = await page.request.get(`/api${path}`);
  expect(r.ok(), `${path} ${r.status()}`).toBeTruthy();
  return r.json();
}

export async function accounts(page: Page) {
  const meta = await (await page.request.get('/api/meta')).json();
  return meta.testAccounts as { email: string; display_name: string; roles: string }[];
}

export function addDays(d: string, n: number) { const [y, m, dd] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10); }
export function weekStart(d: string) { const [y, m, dd] = d.split('-').map(Number); const wd = new Date(Date.UTC(y, m - 1, dd)).getUTCDay() || 7; return addDays(d, 1 - wd); }

export async function toast(page: Page, text: RegExp | string) {
  await expect(page.locator('.toast').filter({ hasText: text }).first()).toBeVisible();
}
