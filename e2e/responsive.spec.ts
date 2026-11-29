import { expect, freshDemo, signInAs, test } from './fixtures.ts';

const WIDTHS = [320, 360, 390, 412, 768, 1024, 1280, 1440, 1920];
const VIEWS: [string, string, string][] = [
  ['public', '/', 'Give'],
  ['public', '/statement', 'My giving statement'],
  ['counter1', '/counts', 'Counts'],
  ['treasurer', '/paybill', 'Paybill'],
  ['treasurer', '/funds', 'Funds'],
  ['treasurer', '/fund/1', 'General fund: ledger'],
  ['treasurer', '/reports', 'Monthly report'],
  ['chair', '/approvals', 'Approvals'],
  ['pastor', '/reports', 'Monthly report'],
];

test('no horizontal scroll and no clipped controls at any width, in light and dark', async ({
  page,
}) => {
  test.setTimeout(480_000);
  await freshDemo(page);
  let current = 'public';
  for (const [who, path, heading] of VIEWS) {
    if (who !== current) {
      if (current !== 'public') await page.getByRole('button', { name: 'Sign out' }).click();
      if (who !== 'public') await signInAs(page, who);
      current = who;
    }
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`/#${path}`);
        await expect(
          page.getByRole('heading', { level: 1, name: new RegExp(heading) }),
        ).toBeVisible();
        const over = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(over, `${who}${path} at ${width}px ${scheme}`).toBeLessThanOrEqual(0);
      }
    }
  }
});

test('numbers never break: no figure is split across two lines at 320 or 360 px', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await freshDemo(page);
  const broken = async (label: string) => {
    const bad = await page.evaluate(() => {
      const out: string[] = [];
      const walker = document.createTreeWalker(
        document.querySelector('main') as Node,
        NodeFilter.SHOW_TEXT,
      );
      const figure = /(KES[\s ]*)?\d[\d,]*(\.\d+)?/g;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = n.textContent ?? '';
        for (const m of text.matchAll(figure)) {
          if (m[0].replace(/\D/g, '').length < 3) continue;
          const r = document.createRange();
          r.setStart(n, m.index ?? 0);
          r.setEnd(n, (m.index ?? 0) + m[0].length);
          const lines = new Set(
            [...r.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top)),
          );
          if (lines.size > 1) out.push(`${m[0]} in "${text.trim().slice(0, 50)}"`);
        }
      }
      return out;
    });
    expect(bad, label).toEqual([]);
  };
  for (const width of [320, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/#/');
    await expect(page.getByRole('heading', { level: 1, name: /Give/ })).toBeVisible();
    await broken(`give at ${width}`);
    for (const [who, path] of [
      ['treasurer', '/staff'],
      ['treasurer', '/funds'],
      ['treasurer', '/fund/1'],
      ['treasurer', '/reports'],
      ['treasurer', '/months'],
      ['counter1', '/counts'],
    ] as const) {
      if (who !== 'treasurer' || path === '/staff') {
        await page.goto('/#/signin').catch(() => undefined);
        if (await page.getByRole('button', { name: 'Sign out' }).count())
          await page.getByRole('button', { name: 'Sign out' }).click();
        await signInAs(page, who);
      }
      await page.goto(`/#${path}`);
      await expect(page.locator('#page-title')).toBeVisible();
      await page.waitForTimeout(300);
      await broken(`${who}${path} at ${width}`);
    }
    if (await page.getByRole('button', { name: 'Sign out' }).count())
      await page.getByRole('button', { name: 'Sign out' }).click();
  }
});

test('the demo banner is one short line on a phone and the first screen shows the product', async ({
  page,
}) => {
  await freshDemo(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#/');
  const bar = await page.locator('.demo-bar').boundingBox();
  expect(bar?.height ?? 999).toBeLessThanOrEqual(52);
  const fund = await page.getByRole('heading', { level: 1, name: /Give/ }).boundingBox();
  expect(fund?.y ?? 999).toBeLessThan(200);
  await page.getByRole('button', { name: 'Details' }).click();
  await expect(page.getByRole('button', { name: 'Reset demo' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Source' })).toBeVisible();
});

test('200 % text size: nothing is cut off on the giving page and a staff screen', async ({
  page,
}) => {
  await freshDemo(page);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  await page.goto('/#/');
  await expect(page.getByRole('button', { name: 'Send the M-Pesa prompt' })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  await signInAs(page, 'treasurer');
  await page.goto('/#/funds');
  await expect(page.locator('#page-title')).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
});

test('orientation change keeps what was typed on the giving form', async ({ page }) => {
  await freshDemo(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#/');
  await page.getByLabel('Amount for fund 1').fill('1250');
  await page.getByLabel('M-Pesa number').fill('0712 345 678');
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.getByLabel('Amount for fund 1')).toHaveValue('1250');
  await expect(page.getByLabel('M-Pesa number')).toHaveValue('0712 345 678');
  await expect(page.getByRole('button', { name: 'Send the M-Pesa prompt' })).toBeAttached();
});

test('forced colours, reduced motion and print do not break the giving page', async ({ page }) => {
  await freshDemo(page);
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await page.goto('/#/');
  await expect(page.getByRole('button', { name: 'Send the M-Pesa prompt' })).toBeVisible();
  await page.emulateMedia({ forcedColors: 'none', media: 'print' });
  await expect(page.locator('.demo-bar')).toBeHidden();
  await page.emulateMedia({ media: 'screen' });
});
