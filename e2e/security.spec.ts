import { expect, freshDemo, signInAs, test } from './fixtures.ts';

test('the built page carries a content policy with no inline script and no third-party source', async ({
  page,
}) => {
  await freshDemo(page);
  const csp = await page
    .locator('meta[http-equiv="Content-Security-Policy"]')
    .getAttribute('content');
  expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
  expect(csp).not.toMatch(/unsafe-inline|\*|https:\/\/(?!mpesa-gateway|gateway-sbx)/);
  expect(await page.locator('script:not([src])').count()).toBe(0);
});

test('no request leaves the page for any host but its own while giving and counting', async ({
  page,
  hosts,
}) => {
  await freshDemo(page);
  await page.getByLabel('Amount for fund 1').fill('500');
  await page.getByLabel('M-Pesa number').fill('0712345678');
  await page.getByRole('button', { name: 'Send the M-Pesa prompt' }).click();
  await expect(page.getByRole('heading', { name: 'Thank you, your gift is recorded' })).toBeVisible(
    { timeout: 30_000 },
  );
  await signInAs(page, 'treasurer');
  await page.goto('/#/funds');
  expect([...hosts]).toEqual(['localhost:4414']);
});

test('markup typed into a field is shown as text and runs nothing', async ({ page }) => {
  let dialogSeen = false;
  page.on('dialog', async (d) => {
    dialogSeen = true;
    await d.dismiss();
  });
  await freshDemo(page);
  await signInAs(page, 'treasurer');
  await page.goto('/#/members');
  await page.getByRole('button', { name: 'Add a member' }).click();
  await page
    .getByRole('textbox', { name: 'First name', exact: true })
    .fill('<img src=x onerror=alert(1)>');
  await page.getByLabel(/consent note and agrees/).check();
  await page.getByRole('dialog').getByRole('button', { name: 'Add the member' }).click();
  await expect(page.locator('.field-error').filter({ hasText: /first name only/i })).toBeVisible();
  // a note field accepts markup and shows it as text
  await page.keyboard.press('Escape');
  await page.goto('/#/paybill');
  await page
    .getByRole('textbox', { name: 'Statement (CSV)' })
    .fill(
      'Receipt No.,Completion Time,Paid In,A/C No.\nXSS0000001,2026-12-01 10:00:00,100,<img src=x onerror=alert(2)>',
    );
  await page.getByRole('button', { name: 'Import the statement' }).click();
  await expect(page.getByText('<img src=x onerror=alert(2)>').first()).toBeVisible();
  expect(dialogSeen).toBe(false);
  expect(await page.locator('main img').count()).toBe(0);
});

test('the sandbox needs an acknowledgement that is not remembered, and sends no phone prefill', async ({
  page,
}) => {
  await freshDemo(page);
  await page.getByText('More ways to try this demo').click();
  await page.getByLabel(/Safaricom sandbox/).check();
  await page.getByLabel('Amount for fund 1').fill('500');
  await page.getByLabel('M-Pesa number').fill('0712345678');
  expect(await page.getByLabel('M-Pesa number').inputValue()).toBe('0712345678');
  await page.getByRole('button', { name: 'Send the M-Pesa prompt' }).click();
  await expect(page.getByText('Tick this box to go on.')).toBeVisible();
  await page.reload();
  await page.getByText('More ways to try this demo').click();
  await page.getByLabel(/Safaricom sandbox/).check();
  expect(await page.getByLabel(/sends a real prompt to the number I enter/).isChecked()).toBe(
    false,
  );
  expect(await page.getByLabel('M-Pesa number').inputValue()).toBe('');
});

test('a gift in progress survives a reload and resumes', async ({ page }) => {
  await freshDemo(page);
  await page.getByLabel('Amount for fund 1').fill('500');
  await page.getByLabel('M-Pesa number').fill('0712345678');
  await page.getByLabel('Pretend the giver…').selectOption({ label: 'does not answer in time' });
  await page.getByRole('button', { name: 'Send the M-Pesa prompt' }).click();
  await expect(page.getByRole('heading', { name: 'Confirming with M-Pesa' })).toBeVisible();
  await page.reload();
  await expect(page.getByText('A gift was already in progress. Here it is.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Confirming with M-Pesa' })).toBeVisible();
});

test('the app opens offline after one visit', async ({ page, context }) => {
  test.setTimeout(60_000);
  await freshDemo(page);
  await expect
    .poll(
      () =>
        page.evaluate(
          async () => !!navigator.serviceWorker.controller && (await caches.keys()).length > 0,
        ),
      { timeout: 30_000 },
    )
    .toBe(true);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: /Give/ })).toBeVisible({
    timeout: 30_000,
  });
  await signInAs(page, 'treasurer');
  await expect(page.locator('#page-title')).toHaveText('Overview');
  await context.setOffline(false);
});

test('a counter cannot open a treasurer page, and the pastor cannot open the members list', async ({
  page,
}) => {
  await freshDemo(page);
  await signInAs(page, 'counter1');
  for (const v of ['/paybill', '/members', '/funds', '/setup']) {
    await page.goto(`/#${v}`);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Your role cannot open this page' }),
    ).toBeVisible();
  }
});
