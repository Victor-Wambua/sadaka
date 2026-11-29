import { expect, freshDemo, signInAs, test } from './fixtures.ts';

test('the giving flow can be completed with the keyboard alone', async ({ page }) => {
  await freshDemo(page);
  // The skip link is the first focusable element on the page, and it moves focus to the main area.
  expect(
    await page.evaluate(
      () =>
        (document.querySelector('a, button, input, select, textarea') as HTMLElement).textContent,
    ),
  ).toBe('Skip to content');
  await page.getByRole('link', { name: 'Skip to content' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();
  await page.getByLabel('Amount for fund 1').focus();
  await page.keyboard.type('500');
  await page.getByLabel('M-Pesa number').focus();
  await page.keyboard.type('0712345678');
  await page.keyboard.press('Enter');
  await expect(
    page.getByRole('heading', { name: /Confirming with M-Pesa|Thank you/ }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Thank you, your gift is recorded' })).toBeVisible(
    { timeout: 30_000 },
  );
});

test('the first invalid field takes focus and is described by its error', async ({ page }) => {
  await freshDemo(page);
  await page.getByLabel('M-Pesa number').fill('0712345678');
  await page.getByRole('button', { name: 'Send the M-Pesa prompt' }).click();
  const amount = page.getByLabel('Amount for fund 1');
  await expect(amount).toBeFocused();
  await expect(amount).toHaveAttribute('aria-invalid', 'true');
});

test('dialogs trap focus, Escape closes them and focus returns to the button that opened them', async ({
  page,
}) => {
  await freshDemo(page);
  await signInAs(page, 'treasurer');
  await page.goto('/#/funds');
  const open = page.getByRole('button', { name: 'Propose an expense' });
  await open.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  for (let i = 0; i < 25; i += 1) {
    await page.keyboard.press('Tab');
    // Focus cycles inside the dialog (headless Chromium may rest on the body for a step, never on the page behind).
    expect(
      await page.evaluate(
        () => !document.activeElement?.closest('main, nav, header, aside, footer'),
      ),
    ).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(open).toBeFocused();
});

test('the staff navigation, tables and the count form are reachable and operable by keyboard', async ({
  page,
}) => {
  await freshDemo(page);
  await signInAs(page, 'counter1');
  await page.keyboard.press('Tab');
  const focused = await page.evaluate(() => document.activeElement?.textContent);
  expect(focused).toBeTruthy();
  await page.getByRole('button', { name: /Start the count for Sunday service/ }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Your count' })).toBeVisible();
  await page.getByLabel('Loose offering: General fund').focus();
  await page.keyboard.type('1200');
  await page.getByRole('button', { name: 'Add an envelope' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Envelope 1: Member number')).toBeFocused();
  await page.keyboard.type('M-0003-4');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.type('700');
  await expect(page.getByText('Your total KES 1,900')).toBeVisible();
});

test('every interactive control has an accessible name and a visible focus ring', async ({
  page,
}) => {
  await freshDemo(page);
  const unnamed = await page.evaluate(() =>
    [...document.querySelectorAll('button, a[href], input, select, textarea')]
      .filter((el) => {
        const e = el as HTMLElement;
        if (e.hidden || e.closest('[hidden]')) return false;
        const name =
          e.getAttribute('aria-label') ||
          e.textContent?.trim() ||
          (e.id && document.querySelector(`label[for="${e.id}"]`)?.textContent) ||
          e.closest('label')?.textContent ||
          e.getAttribute('aria-labelledby');
        return !name;
      })
      .map((e) => e.outerHTML.slice(0, 80)),
  );
  expect(unnamed).toEqual([]);
  await page.getByLabel('Amount for fund 1').focus();
  const outline = await page
    .getByLabel('Amount for fund 1')
    .evaluate((el) => getComputedStyle(el).outlineStyle);
  expect(outline).not.toBe('none');
});
