// Accessibility checks with axe-core. Fails on serious or critical problems.
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mockAll, loaded } from './mocks.js';

const check = async (page, label) => {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).exclude('canvas').analyze();
  const bad = r.violations.filter((v) => ['serious', 'critical'].includes(v.impact));
  expect(bad.map((v) => `${label}: ${v.id} (${v.impact}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
};

for (const theme of ['dark', 'light']) {
  test(`landing page is accessible (${theme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await mockAll(page);
    await page.goto('/');
    await expect(page.locator('#demo canvas')).toBeVisible();
    await check(page, 'landing');
  });
  test(`city view is accessible (${theme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await mockAll(page);
    await page.goto('/?repo=acme/storefront');
    await loaded(page);
    await check(page, 'city');
  });
}
for (const p of ['about.html', 'faq.html', 'privacy.html', 'terms.html']) {
  test(`${p} is accessible`, async ({ page }) => {
    await mockAll(page);
    await page.goto('/' + p);
    await check(page, p);
  });
}
