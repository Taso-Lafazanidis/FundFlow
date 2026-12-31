import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const HEAD = 'fund_id,reference,trade_date,event,currency,amount\n';
const csv = (name: string, text: string) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });
const example = (name: string) => readFileSync(new URL(`../../examples/${name}`, import.meta.url), 'utf8');

const problems: string[] = [];
test.beforeEach(async ({ page }) => {
  problems.length = 0;
  page.on('pageerror', e => problems.push(e.message));
  page.on('console', m => { if (m.type() === 'error') problems.push(m.text()); });
  await page.goto('/');
});
test.afterEach(() => expect(problems).toEqual([]));

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const row = (page: Page, ref: string) => page.locator('.row', { hasText: ref });
const fits = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
const load = async (page: Page) => {
  await page.getByRole('button', { name: 'Try the example' }).click();
  await expect(heading(page)).toHaveText('8 payments need a look', { timeout: 30_000 });
};

test('solve the example from start to finish', async ({ page }, info) => {
  await fits(page);
  await page.screenshot({ path: info.outputPath('start.png'), fullPage: true });
  await load(page);
  await fits(page);
  await page.screenshot({ path: info.outputPath('results.png'), fullPage: true });

  await row(page, 'BW-1002').click();
  await expect(page.getByText('same digits in a different order')).toBeVisible();
  await expect(page.locator('.record .off')).toHaveText(['$45,300.00', '$43,500.00']);
  await expect(row(page, 'BW-1002')).toBeFocused();
  await fits(page);
  await page.screenshot({ path: info.outputPath('detail.png'), fullPage: true });

  await page.getByRole('button', { name: 'Mark resolved' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByLabel('What did you find?').fill('Asked the administrator to fix the typo.');
  await page.getByRole('button', { name: 'Mark resolved' }).click();
  await expect(heading(page)).toHaveText('7 payments need a look');
  await page.getByRole('button', { name: 'Resolved 1' }).click();
  await row(page, 'BW-1002').click();
  await expect(page.getByText('Asked the administrator to fix the typo.')).toBeVisible();
  await page.getByRole('button', { name: 'Reopen' }).click();
  await expect(heading(page)).toHaveText('8 payments need a look');

  await page.getByRole('button', { name: /corrected file/ }).click();
  await expect(heading(page)).toHaveText('5 payments need a look');
  await expect(page.locator('.changes')).toContainText('3 problems closed (BW-1002, LF-3099, SF-2002)');
  await page.screenshot({ path: info.outputPath('corrected.png'), fullPage: true });

  await page.getByRole('button', { name: 'Set aside 2' }).click();
  await expect(page.locator('.aside').first()).toContainText('1,40,000.00');
  await fits(page);
});

test('compare your own files, then replace one', async ({ page }) => {
  await expect(page.getByRole('button', { name: 'Compare', exact: true })).toBeDisabled();
  const inputs = page.locator('input[type=file]');
  await inputs.nth(0).setInputFiles(csv('mine.csv', example('messy-internal.csv')));
  await inputs.nth(1).setInputFiles(csv('theirs.csv', example('messy-administrator.csv')));
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(heading(page)).toHaveText('3 payments need a look', { timeout: 30_000 });

  await inputs.nth(0).setInputFiles(csv('broken.csv', 'a,b\n1,2\n'));
  await expect(page.locator('.error')).toHaveText('Your book: missing column amount, currency, event, fund_id, reference, trade_date');
  await expect(heading(page)).toHaveText('3 payments need a look');
  await expect(page.getByText('mine.csv')).toBeVisible();
});

test('file contents are shown as text, never run', async ({ page }) => {
  const inputs = page.locator('input[type=file]');
  await inputs.nth(0).setInputFiles(csv('<img src=x onerror=alert(1)>.csv', `${HEAD}<img src=x onerror=alert(1)>,A,2026-12-01,CALL,USD,1\n`));
  await inputs.nth(1).setInputFiles(csv('b.csv', example('messy-administrator.csv')));
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await page.locator('.row', { has: page.getByText('A', { exact: true }) }).click();
  await expect(page.locator('.record').first()).toContainText('<img src=x');
  expect(await page.locator('main img').count()).toBe(0);
});

test('download the results', async ({ page }) => {
  await load(page);
  const wait = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download results' }).click();
  const file = readFileSync(await (await wait).path(), 'utf8');
  expect(file.trim().split('\r\n')).toHaveLength(1 + 23 + 2);
});

test('works with the keyboard and at every width', async ({ page }, info) => {
  test.skip(info.project.name !== 'chromium');
  for (let n = 0; n < 3; n++) await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Try the example' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(heading(page)).toBeFocused({ timeout: 30_000 });
  await row(page, 'SF-2002').focus();
  await page.keyboard.press('Enter');
  await expect(row(page, 'SF-2002')).toHaveAttribute('aria-current', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'LF-3006')).toBeFocused();
  await expect(page.locator('.pane')).toContainText('The administrator has no record of this');
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('What did you find?')).toBeFocused();
  for (const width of [320, 390, 700, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await fits(page);
  }
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: info.outputPath('dark.png'), fullPage: true });
});

test('choose a theme and keep it', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.getByRole('button', { name: 'Dark theme' }).click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Light theme' }).click();
  expect(await page.evaluate(() => localStorage.length)).toBe(0);
  // Reloading before the database has arrived cancels its download, which WebKit logs.
  problems.splice(0, problems.length, ...problems.filter(p => !p.includes('Load failed')));
});

test('explain a failed database download', async ({ page }) => {
  await page.route(/\.(wasm|data)$/, route => route.abort());
  await page.reload();
  await page.getByRole('button', { name: 'Try the example' }).click();
  await expect(page.locator('.error')).toContainText(/database (didn’t download|could not start)/, { timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Reload the page' })).toBeVisible();
  problems.length = 0; // the browser logs the blocked download itself
});
