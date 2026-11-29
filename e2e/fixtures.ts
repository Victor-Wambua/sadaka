import { test as base, expect, type Page } from '@playwright/test';

/** Hosts the page may never reach in tests: the live M-Pesa gateways. CI never calls a live gateway. */
export const BLOCKED = ['workers.dev'];

export const PIN = '135790';

/** Wednesday 2 December 2026, 10:00 in Nairobi. The demo is dated relative to "today", so the tests pin it. */
export const TODAY = new Date('2026-12-02T10:00:00+03:00');

export const test = base.extend<{ hosts: Set<string>; errors: string[] }>({
  hosts: async ({ page }, use) => {
    const hosts = new Set<string>();
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      hosts.add(url.host);
      if (BLOCKED.some((b) => url.host.endsWith(b))) return route.abort('blockedbyclient');
      return route.continue();
    });
    await use(hosts);
  },
  errors: async ({ page }, use) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(`console: ${m.text()}`);
    });
    await use(errors);
  },
});

export { expect };

/** A visit that starts from the seeded demo: browser storage cleared, the date pinned, then the page loaded again. */
export async function freshDemo(page: Page, opts: { pinDate?: boolean } = {}): Promise<void> {
  if (opts.pinDate !== false) {
    await page.clock.install({ time: TODAY });
    await page.clock.resume();
  }
  await page.goto('/');
  // Let the first load finish, so clearing storage and loading again never aborts a download in flight.
  await page.waitForFunction(() => document.documentElement.dataset.demoReady === 'true', null, {
    timeout: 60_000,
  });
  await page.evaluate(async () => {
    localStorage.clear();
    sessionStorage.clear();
    await new Promise<void>((resolve) => {
      const r = indexedDB.deleteDatabase('sadaka-demo');
      r.onsuccess = r.onerror = r.onblocked = () => resolve();
    });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: /Give/ })).toBeVisible({
    timeout: 60_000,
  });
}

export async function signInAs(page: Page, username: string): Promise<void> {
  await page.goto('/#/signin');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('PIN').fill(PIN);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#page-title')).toBeVisible();
}

export async function signOut(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Staff sign-in' })).toBeVisible();
}

/** Open a staff screen from its nav link or the More list. */
export async function openScreen(page: Page, name: string): Promise<void> {
  const link = page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name, exact: true });
  if (await link.count()) await link.first().click();
  else {
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'More', exact: true })
      .click();
    await page.getByRole('main').getByRole('link', { name, exact: true }).click();
  }
  await expect(page.locator('#page-title')).toBeVisible();
}
