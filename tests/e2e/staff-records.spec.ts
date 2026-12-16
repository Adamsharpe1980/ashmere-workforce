import { expect, test, type Page } from '@playwright/test';
import { accounts, addDays, newSession, toast } from './helpers';

/**
 * Employee Records and the Staff App, through the real screens:
 * HR adds a fictional starter and creates their sign-in; the person sets their own password,
 * sees their own details and asks for holiday; their Home Manager approves it.
 * Runs after the 22 rota scenarios (file order), on the same fictional organisation.
 */
test.describe.configure({ mode: 'serial' });

let acc: { email: string; display_name: string; roles: string }[];
let today: string;
const email = (role: RegExp) => acc.find((a) => role.test(a.roles))!.email;
const STARTER = { first: 'Quinn', last: 'Fictionstarter', email: 'quinn.fictionstarter@example.test' };
const PASSWORD = 'Quinn-Chooses-This-1';
let setupCode = '';
let employeeId = 0;
let staff: Page;

test.beforeAll(async ({ browser }) => {
  const p = await browser.newPage();
  await p.goto('/login');
  acc = await accounts(p);
  today = (await (await p.request.get('/api/meta')).json()).today;
  await p.close();
});

test('HR adds a new starter and creates their individual sign-in', async ({ browser }) => {
  const hr = await newSession(browser, email(/\bHR\b/));
  await hr.goto('/employees');
  await hr.getByRole('button', { name: '+ Add employee' }).click();
  const dlg = hr.locator('.modal');
  await dlg.getByLabel('First name').fill(STARTER.first);
  await dlg.getByLabel('Last name').fill(STARTER.last);
  await dlg.getByLabel('Work email (their sign-in)').fill(STARTER.email);
  await dlg.getByLabel('Mobile phone').fill('07700 900456');
  await dlg.getByLabel('Base home').selectOption({ label: 'Sutton Court' });
  await dlg.getByLabel('Job role').selectOption({ index: 1 });
  await dlg.getByLabel('Contracted hours a week').fill('30');
  await dlg.getByRole('button', { name: 'Add employee' }).click();
  await toast(hr, /Employee AW-\d+ added/);
  await expect(hr.getByRole('heading', { name: new RegExp(`${STARTER.first} ${STARTER.last}`) })).toBeVisible();
  employeeId = Number(hr.url().match(/employees\/(\d+)/)![1]);

  await hr.getByRole('tab', { name: 'Sign-in & access' }).click();
  await hr.getByRole('button', { name: 'Create sign-in' }).click();
  setupCode = (await hr.getByTestId('setup-code').innerText()).trim();
  expect(setupCode).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  await hr.context().close();
});

test('The new starter cannot sign in until they set their own password with the setup code', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  staff = await ctx.newPage();
  await staff.goto('/login');
  await staff.getByLabel('Email').fill(STARTER.email);
  await staff.getByLabel('Password').fill(PASSWORD);
  await staff.getByRole('button', { name: 'Sign in' }).click();
  await expect(staff.locator('.alert, .error, [role=alert]').first()).toBeVisible();

  await staff.getByRole('link', { name: /Set up your sign-in/ }).click();
  await staff.getByLabel('Work email').fill(STARTER.email);
  await staff.getByLabel('Setup code').fill(setupCode);
  await staff.getByLabel('Choose a password').fill(PASSWORD);
  await staff.getByLabel('Type it again').fill(PASSWORD);
  await staff.getByRole('button', { name: 'Save my password' }).click();
  await expect(staff.getByRole('heading', { name: "You're all set" })).toBeVisible();

  await staff.getByRole('link', { name: 'Go to sign in' }).click();
  await staff.getByLabel('Email').fill(STARTER.email);
  await staff.getByLabel('Password').fill(PASSWORD);
  await staff.getByRole('button', { name: 'Sign in' }).click();
  await expect(staff.getByRole('button', { name: 'Sign out' })).toBeVisible();
});

test('The staff member sees their own details and cannot open anyone else\'s', async () => {
  await staff.goto('/staff/me/details');
  await expect(staff.getByText(`${STARTER.first} ${STARTER.last}`).first()).toBeVisible();
  await expect(staff.getByText('07700 900456').first()).toBeVisible();
  await staff.goto('/staff/me/job');
  await expect(staff.getByText('Sutton Court').first()).toBeVisible();
  expect((await staff.request.get(`/api/people/${employeeId}`)).status()).toBe(404);
  expect((await staff.request.get('/api/people')).status()).toBe(403);
  expect((await staff.request.get(`/api/people/${employeeId - 1}`)).status()).toBe(404);
});

test('The staff member asks for holiday and their Home Manager approves it', async ({ browser }) => {
  const day = addDays(today, 45);
  await staff.goto('/staff/me/holiday');
  await staff.getByRole('button', { name: 'Request holiday' }).click();
  const dlg = staff.locator('.modal');
  await dlg.getByLabel('First day', { exact: true }).fill(day);
  await dlg.getByLabel('Last day').fill(day);
  await dlg.getByLabel('Hours of holiday').fill('7.5');
  await dlg.getByRole('button', { name: 'Send request' }).click();
  const card = staff.locator('.scard').filter({ hasText: '7h 30m' });
  await expect(card.getByText('Waiting for your manager')).toBeVisible();

  const mgr = await newSession(browser, email(/Home Manager – Sutton Court/));
  await mgr.goto('/holiday');
  const row = mgr.locator('tr').filter({ hasText: `${STARTER.first} ${STARTER.last}` });
  await row.getByRole('button', { name: 'Approve' }).click();
  await mgr.locator('.modal').getByRole('button', { name: 'Approve' }).click();
  await toast(mgr, /approved/i);
  await mgr.context().close();

  await staff.reload();
  await expect(card.getByText('Approved', { exact: true })).toBeVisible();
  await expect(card.getByText('Waiting for your manager')).toHaveCount(0);
  await staff.context().close();
});
