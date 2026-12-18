import { test, expect } from '@playwright/test';
import { mockAll, watchErrors, loaded, idle, calls } from './mocks.js';

let errors;
test.beforeEach(async ({ page }) => { errors = watchErrors(page); });
test.afterEach(async () => { expect(errors, 'no page errors or CSP violations').toEqual([]); });

test('landing page shows the demo city and opens a repo', async ({ page }) => {
  await mockAll(page);
  await page.goto('/');
  await expect(page.locator('#demo canvas')).toBeVisible();
  await expect(page.locator('#demo-legend span').first()).toBeVisible();
  await page.fill('#repo-input', 'https://github.com/acme/storefront');
  await page.click('#repo-form button[type=submit]');
  await loaded(page);
  await expect(page).toHaveURL(/repo=acme\/storefront/);
  await expect(page.locator('#stats')).toContainText('files');
});

test('overview: start here, packages, risky files, tour', async ({ page }) => {
  await mockAll(page);
  await page.goto('/?repo=acme/storefront');
  await loaded(page);
  const panel = page.locator('#panel-body');
  await expect(panel).toContainText('Read the README');
  await expect(panel).toContainText('Entry point');
  await expect(panel).toContainText('This is a monorepo');
  await expect(panel).toContainText('Environment file with possible secrets');
  await page.click('#start-btn');
  await expect(page.locator('#tour-bar')).toBeVisible();
  await expect(page.locator('#tour-step')).toContainText('Step 1');
  await page.click('#tour-next');
  await expect(page.locator('#tour-step')).toContainText('Step 2');
  await page.keyboard.press('Escape');
  await expect(page.locator('#tour-bar')).toBeHidden();
});

test('search, imports, pins, notes and deep links', async ({ page }) => {
  await mockAll(page);
  await page.goto('/?repo=acme/storefront');
  await loaded(page);
  await page.fill('#search', 'view2');
  await page.keyboard.press('Enter');
  const panel = page.locator('#panel-body');
  await expect(panel).toContainText('view2.tsx');
  await expect(panel).toContainText('files in this repo, shown as arcs');
  await expect(panel).toContainText('react');
  await page.click('#panel-body button:has-text("Pin")');
  await page.fill('.note-input', 'Look at the props here');
  await expect(page).toHaveURL(/file=src\/app\/view2\.tsx/);
  await page.waitForFunction(() => (localStorage.getItem('rc-pins:acme/storefront') || '').includes('Look at the props here'));
  await page.reload();
  await loaded(page);
  await expect(panel).toContainText('view2.tsx');
  await expect(page.locator('.note-input')).toHaveValue('Look at the props here');
});

test('colour modes, filters and remembered settings', async ({ page }) => {
  await mockAll(page);
  await page.goto('/?repo=acme/storefront');
  await loaded(page);
  await page.selectOption('#color-mode', 'kind');
  await expect(page.locator('#panel-body')).toContainText('File kinds');
  await page.click('#filter-btn');
  await page.uncheck('input[data-kind=tests]');
  await expect(page.locator('#filter-count')).toHaveText('1');
  await page.goto('/?repo=acme/storefront');
  await loaded(page);
  await expect(page.locator('#color-mode')).toHaveValue('kind');
  await expect(page.locator('#filter-count')).toHaveText('1');
});

test('hotspots, risk and activity colours', async ({ page }) => {
  await mockAll(page);
  await page.goto('/?repo=acme/storefront');
  await loaded(page);
  await page.click('#panel-body button:has-text("Find hotspots")');
  await idle(page);
  await expect(page.locator('#panel-body')).toContainText('Most edited files');
  await expect(page.locator('#panel-body')).toContainText('Refactoring candidates');
  await expect(page.locator('#color-mode')).toHaveValue('activity');
});

test('import scan, unused files, cycles and dependency health', async ({ page }) => {
  await mockAll(page);
  await page.goto('/?repo=acme/storefront');
  await loaded(page);
  await page.selectOption('#color-mode', 'cycles');
  await idle(page);
  await expect(page.locator('#color-mode')).toHaveValue('cycles');
  const panel = page.locator('#panel-body');
  await expect(panel).toContainText('Possibly unused files');
  await expect(panel).toContainText('src/lib/util4.ts');
  await expect(panel).toContainText('Import cycles');
  await expect(panel.locator('.cycle-list')).toContainText('util1.ts');
  await page.click('#panel-body button:has-text("Check dependencies")');
  await idle(page);
  await expect(panel).toContainText('lodash');
  await expect(panel).toContainText('known vulnerabilities');
});

test('files list, report and time-lapse', async ({ page }) => {
  await mockAll(page);
  await page.goto('/?repo=acme/storefront');
  await loaded(page);
  await page.click('#tab-files');
  await expect(page.locator('.file-table tbody tr').first()).toBeVisible();
  await page.fill('.list-filter', 'packages/api');
  await expect(page.locator('.file-table tbody tr')).toHaveCount(5);
  await page.click('#tab-details');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#panel-body button:has-text("Markdown")')]);
  expect(dl.suggestedFilename()).toBe('acme-storefront-report.md');
  await page.click('#tl-btn');
  await expect(page.locator('#tl-bar')).toBeVisible({ timeout: 30_000 });
  await page.click('#tl-close');
  await expect(page.locator('#tl-bar')).toBeHidden();
});

test('keyboard navigation moves between buildings and announces them', async ({ page }) => {
  await mockAll(page);
  await page.goto('/?repo=acme/storefront');
  await loaded(page);
  await page.focus('#city canvas');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#panel-body')).toContainText('Selected file');
  await expect(page.locator('#sr-status')).toContainText('by size');
});

test('error states: rate limit with countdown, empty repo', async ({ page }) => {
  await mockAll(page);
  await page.goto('/?repo=acme/limited');
  await expect(page.locator('#error-title')).toHaveText('GitHub rate limit reached');
  await expect(page.locator('#error-reset')).toContainText('Resets in');
  await expect(page.locator('#error-retry')).toBeVisible();
  await page.goto('/?repo=acme/empty');
  await expect(page.locator('#error-title')).toHaveText('Nothing to draw');
});

test.describe('with the backend', () => {
  test('sign in, proxy, pin sync, short links, shared views, watch', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await mockAll(page, { backend: true });
    await page.goto('/?repo=acme/storefront');
    await loaded(page);
    expect(calls.proxy).toBeGreaterThan(0);
    await expect(page.locator('.app-bar .account-btn')).toHaveText(/Sign in/);
    await page.fill('.watch-row input', 'me@example.com');
    await page.click('.watch-row button');
    await expect(page.locator('#panel-body')).toContainText('Check your inbox');
    expect(calls.watch[0]).toEqual({ repo: 'acme/storefront', email: 'me@example.com' });
    await page.goto('/?repo=acme/storefront#rc_token=tok123');
    await loaded(page);
    await expect(page.locator('.app-bar .account-btn')).toHaveText(/devuser/);
    expect(page.url()).not.toContain('rc_token');
    await page.fill('#search', 'util3'); await page.keyboard.press('Enter');
    await page.click('#panel-body button:has-text("Pin")');
    await expect.poll(() => calls.pins.length).toBeGreaterThan(0);
    await page.click('#share-btn');
    await expect.poll(() => calls.links.length).toBe(1);
    expect(calls.links[0].image).toMatch(/^data:image\/png;base64,/);
    expect(calls.links[0].file).toBe('src/lib/util3.ts');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('/s/abc12345');
    await page.goto('/?repo=acme/storefront&view=shared01');
    await loaded(page);
    await expect(page.locator('#color-mode')).toHaveValue('kind');
    await page.click('#panel-body .icon-btn');
    await expect(page.locator('#panel-body')).toContainText('Start reading here');
    await page.click('.app-bar .account-btn');
    await page.click('#account-signout');
    await expect(page.locator('.app-bar .account-btn')).toHaveText(/Sign in/);
  });
});

test('phone layout', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  errors = watchErrors(page);
  await mockAll(page);
  await page.goto('/?repo=acme/storefront');
  await loaded(page);
  await expect(page.locator('#panel')).toBeVisible();
  const box = await page.locator('#toolbar').boundingBox();
  expect(box.height).toBeLessThan(80);
  await ctx.close();
});

// ---------------------------------------------------------------- new features
test('local folder: opens without uploading, skips dependencies, shows changes on the next visit, searches code', async ({ page }) => {
  await mockAll(page);
  await page.goto('/');
  await page.setInputFiles('#local-input', new URL('./fixtures/v1/shop', import.meta.url).pathname);
  await loaded(page);
  await expect(page).toHaveURL(/local=shop/);
  await expect(page.locator('#repo-ref')).toHaveText('local folder');
  const panel = page.locator('#panel-body');
  await expect(panel).toContainText('Local folder');
  await expect(page.locator('#stats')).toContainText('5 files'); // node_modules skipped
  await expect(page.locator('#tl-btn')).toBeHidden();
  await expect(page.locator('#weather-btn')).toBeHidden();
  // Code search inside the folder
  await page.fill('#search', 'useAuth');
  await page.keyboard.press('Shift+Enter');
  await expect(panel).toContainText('Code search');
  await expect(panel).toContainText('in 2 files');
  await expect(page.locator('#color-mode')).toHaveValue('search');
  // Open the newer copy of the same folder: changes since the last visit
  await page.setInputFiles('#local-input', new URL('./fixtures/v2/shop', import.meta.url).pathname);
  await loaded(page);
  await expect(page.locator('#color-mode')).toHaveValue('changes');
  await expect(panel).toContainText('Since your last visit');
  await expect(panel.locator('.stat', { hasText: 'New' })).toContainText('1');
  await expect(panel.locator('.stat', { hasText: 'Grew' })).toContainText('1');
  await expect(panel.locator('.stat', { hasText: 'Deleted' })).toContainText('1');
  // Reloading a local link does not reopen the folder
  await page.reload();
  await expect(page.locator('#landing')).toBeVisible();
});

test('pull request mode: changed files light up, removed files are ghosts, review tour', async ({ page }) => {
  await mockAll(page);
  await page.goto('/');
  await page.fill('#repo-input', 'https://github.com/acme/storefront/pull/7');
  await page.click('#repo-form button[type=submit]');
  await loaded(page);
  await expect(page).toHaveURL(/pr=7/);
  await expect(page.locator('#repo-ref')).toHaveText('PR #7');
  await expect(page.locator('#color-mode')).toHaveValue('pr');
  const panel = page.locator('#panel-body');
  await expect(panel).toContainText('Pull request #7');
  await expect(panel).toContainText('Add checkout feature');
  await expect(page.locator('#start-btn')).toContainText('Review tour');
  await page.click('#start-btn');
  await expect(page.locator('#tour-title')).toHaveText('Main change');
  await expect(page.locator('#tour-path')).toHaveText('src/new/checkout.ts');
  await page.click('#tour-next'); await page.click('#tour-next');
  await expect(page.locator('#tour-title')).toHaveText('Removed file');
  await expect(panel).toContainText('This pull request deletes this file');
  await page.keyboard.press('Escape');
});

test('ownership map and bus-factor folders', async ({ page }) => {
  await mockAll(page);
  await page.goto('/?repo=acme/storefront');
  await loaded(page);
  await page.selectOption('#color-mode', 'owners');
  await idle(page);
  const panel = page.locator('#panel-body');
  await expect(panel).toContainText('Ownership');
  await expect(panel).toContainText('alice');
  await expect(panel).toContainText('Bus-factor risk');
  await expect(panel).toContainText('% alice');
});

test('repo weather: CI status and issues over districts', async ({ page }) => {
  await mockAll(page);
  await page.goto('/?repo=acme/storefront');
  await loaded(page);
  await page.click('#weather-btn');
  await expect(page.locator('#weather-banner')).toContainText('CI failing: test');
  await expect(page.locator('#weather-banner')).toContainText('3 open issues');
  await expect(page.locator('#weather-layer .wx').first()).toBeAttached();
  await expect(page.locator('#panel-body')).toContainText('Repo weather');
  await page.click('#weather-btn');
  await expect(page.locator('#weather-banner')).toBeHidden();
});

test('first-visit hints show once', async ({ page }) => {
  await mockAll(page, { hints: true });
  await page.goto('/?repo=acme/storefront');
  await loaded(page);
  await expect(page.locator('#coach')).toBeVisible();
  await expect(page.locator('#coach-step')).toHaveText('1 of 3');
  await page.click('#coach-next'); await page.click('#coach-next');
  await expect(page.locator('#coach-next')).toHaveText('Got it');
  await page.click('#coach-next');
  await expect(page.locator('#coach')).toBeHidden();
  await page.reload();
  await loaded(page);
  await page.waitForTimeout(1500);
  await expect(page.locator('#coach')).toBeHidden();
});
