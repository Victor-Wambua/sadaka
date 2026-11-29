import { mkdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, freshDemo, openScreen, signInAs, signOut, test } from './fixtures.ts';

/**
 * Rebuilt with `npm run screenshots`. Evidence for docs/ACCEPTANCE.md and docs/UX-REVIEW.md: the main screens at every
 * width of the device matrix, in light and dark, and the other states (confirming, failed, difference, refusal) at a
 * phone and a desktop width.
 */
const ALL = [320, 360, 390, 412, 768, 1024, 1280, 1440, 1920];
const TWO = [390, 1440];
const dir = 'docs/screenshots';

async function capture(page: Page, name: string, widths: number[] = ALL): Promise<void> {
  mkdirSync(dir, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    for (const width of widths) {
      await page.setViewportSize({ width, height: width < 500 ? 780 : 900 });
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${dir}/${name}-${width}-${scheme}.png`, fullPage: true });
    }
  }
}

async function give(page: Page, scenario: string): Promise<void> {
  // A gift in progress is remembered for the tab; clear it and reload so the form is shown again.
  await page.evaluate(() => sessionStorage.clear());
  await page.goto('/#/');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Send the M-Pesa prompt' })).toBeVisible();
  await page.getByLabel('Fund 1', { exact: true }).selectOption({ label: 'Tithe' });
  await page.getByLabel('Amount for fund 1').fill('800');
  await page.getByRole('button', { name: 'Add another fund' }).click();
  await page
    .getByLabel('Fund 2', { exact: true })
    .selectOption({ label: 'Building fund (restricted)' });
  await page.getByLabel('Amount for fund 2').fill('200');
  await page.getByLabel('M-Pesa number').fill('0712 345 678');
  await page.getByLabel('Pretend the giver…').selectOption({ label: scenario });
  await page.getByRole('button', { name: 'Send the M-Pesa prompt' }).click();
}

test('screenshots of every core flow, every width, light and dark', async ({ page }) => {
  test.setTimeout(2_400_000);
  await freshDemo(page);

  // ---- the giver ---------------------------------------------------------------------------------------------------
  await page.goto('/#/');
  await expect(page.getByRole('heading', { level: 1, name: /Give/ })).toBeVisible();
  await capture(page, 'give');
  await page.getByRole('button', { name: 'Details' }).click();
  await capture(page, 'give-details', TWO);
  await page.getByRole('button', { name: 'Details' }).click();
  await page.getByLabel('Amount for fund 1').fill('12.50');
  await page.getByRole('button', { name: 'Send the M-Pesa prompt' }).click();
  await capture(page, 'give-error', TWO);
  await give(page, 'does not answer in time');
  await expect(page.getByRole('heading', { name: 'Confirming with M-Pesa' })).toBeVisible();
  await capture(page, 'give-confirming', TWO);
  await give(page, 'enters the wrong PIN');
  await expect(page.getByRole('heading', { name: 'Not completed' })).toBeVisible({
    timeout: 30_000,
  });
  await capture(page, 'give-failed', TWO);
  await give(page, 'approves the prompt');
  await expect(page.getByRole('heading', { name: 'Thank you, your gift is recorded' })).toBeVisible(
    { timeout: 30_000 },
  );
  await capture(page, 'give-success', TWO);
  await page.getByRole('link', { name: 'Open the receipt' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Receipt' })).toBeVisible();
  await capture(page, 'receipt', TWO);
  await page.emulateMedia({ media: 'print' });
  await page.screenshot({ path: `${dir}/receipt-print.png`, fullPage: true });
  await page.emulateMedia({ media: 'screen' });
  await page.evaluate(() => sessionStorage.clear());

  await page.goto('/#/statement');
  await expect(page.getByRole('heading', { level: 1, name: 'My giving statement' })).toBeVisible();
  await capture(page, 'statement-form', TWO);
  await page.getByLabel('Member number').fill('M-0003-4');
  await page.getByLabel('Phone number on file').fill('0700 100 999');
  await page.getByRole('button', { name: 'Show my statement' }).click();
  await expect(page.getByText(/do not match what the church has/)).toBeVisible();
  await capture(page, 'statement-error', TWO);
  await page.getByLabel('Phone number on file').fill('0700 100 003');
  await page.getByRole('button', { name: 'Show my statement' }).click();
  await expect(page.getByRole('heading', { name: /Giving statement, 2026/ })).toBeVisible();
  await capture(page, 'statement', TWO);
  await page.emulateMedia({ media: 'print' });
  await page.screenshot({ path: `${dir}/statement-print.png`, fullPage: true });
  await page.emulateMedia({ media: 'screen' });
  await page.goto('/#/signin');
  await capture(page, 'signin', TWO);

  // ---- the two counters --------------------------------------------------------------------------------------------
  const fillCount = async (envelope: string) => {
    await page.getByLabel('Loose offering: General fund').fill('4000');
    await page.getByLabel('Loose offering: Tithe').fill('2500');
    await page.getByRole('button', { name: 'Add an envelope' }).click();
    await page.getByLabel('Envelope 1: Member number').fill('M-0003-4');
    await page.getByLabel('Envelope 1: Amount').fill(envelope);
  };
  await signInAs(page, 'counter1');
  await capture(page, 'counts-list', ALL);
  await page.getByRole('button', { name: /Start the count for Sunday service/ }).click();
  await expect(page.getByRole('heading', { name: 'Your count' })).toBeVisible();
  await capture(page, 'count-entry', ALL);
  await fillCount('1500');
  await page.getByRole('button', { name: 'Submit my count' }).click();
  await expect(page.getByText(/One count is in/)).toBeVisible();
  await capture(page, 'count-waiting', TWO);
  await signOut(page);
  await signInAs(page, 'counter2');
  await page.getByRole('link', { name: 'Open' }).first().click();
  await fillCount('1000');
  await page.getByRole('button', { name: 'Submit my count' }).click();
  await expect(page.getByRole('heading', { name: 'Where the counts differ' })).toBeVisible();
  await capture(page, 'count-difference', ALL);
  await fillCount('1500');
  await page.getByRole('button', { name: 'Submit my count' }).click();
  await signOut(page);
  await signInAs(page, 'counter1');
  await page.getByRole('link', { name: 'Open' }).first().click();
  await fillCount('1500');
  await page.getByRole('button', { name: 'Submit my count' }).click();
  await expect(page.getByText(/The two counts agree/)).toBeVisible();
  await capture(page, 'count-agreed', TWO);
  await page.getByRole('button', { name: 'Sign this count' }).click();
  await signOut(page);
  await signInAs(page, 'counter2');
  await page.getByRole('link', { name: 'Open' }).first().click();
  await page.getByRole('button', { name: 'Sign this count' }).click();
  await expect(page.getByRole('heading', { name: 'Posted as one cash entry' })).toBeVisible();
  await capture(page, 'count-posted', TWO);
  await signOut(page);

  // ---- the treasurer -----------------------------------------------------------------------------------------------
  await signInAs(page, 'treasurer');
  await capture(page, 'overview', ALL);
  await openScreen(page, 'Paybill');
  await expect(page.getByText('No exceptions.')).toBeVisible();
  await capture(page, 'paybill-empty', TWO);
  await page.getByRole('button', { name: 'Load the sample statement' }).click();
  await page.getByRole('button', { name: 'Import the statement' }).click();
  await expect(page.getByText(/3 placed, 3 to check/).first()).toBeVisible();
  await page.waitForTimeout(1200);
  await capture(page, 'paybill', ALL);
  await openScreen(page, 'Funds');
  await capture(page, 'funds', ALL);
  await page.getByRole('link', { name: 'General fund' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /General fund: ledger/ })).toBeVisible();
  await capture(page, 'fund-ledger', ALL);
  await page.goto('/#/funds');
  await page.getByRole('button', { name: 'Propose an expense' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Fund').selectOption({ label: 'Building fund' });
  await dlg.getByLabel('Purpose').selectOption({ label: 'Electricity, water and rent' });
  await dlg.getByLabel('Amount').fill('8000');
  await expect(dlg.getByText('This would be refused')).toBeVisible();
  await capture(page, 'expense-refused', ALL);
  await page.keyboard.press('Escape');
  await page.goto('/#/members');
  await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeVisible();
  await capture(page, 'members', TWO);
  await page.goto('/#/member/3');
  await page.getByRole('button', { name: 'Open giving' }).click();
  await expect(page.getByRole('heading', { name: /Giving statement/ })).toBeVisible();
  await capture(page, 'member-giving', TWO);
  await page.goto('/#/reports');
  await expect(page.getByRole('heading', { level: 1, name: /Monthly report/ })).toBeVisible();
  await capture(page, 'report', ALL);
  await page.goto('/#/months');
  await expect(page.getByRole('heading', { level: 1, name: 'Months' })).toBeVisible();
  await capture(page, 'months', ALL);
  await page.goto('/#/records?tab=access');
  await capture(page, 'records-access', TWO);
  await page.goto('/#/records?tab=books');
  await capture(page, 'records-books', TWO);
  await page.goto('/#/setup');
  await capture(page, 'setup', TWO);
  await page.goto('/#/more');
  await capture(page, 'more', TWO);
  await signOut(page);

  // ---- approvals, the pastor and the auditor -------------------------------------------------------------------------
  await signInAs(page, 'chair');
  await openScreen(page, 'Approvals');
  await expect(page.getByRole('heading', { level: 1, name: 'Approvals' })).toBeVisible();
  await capture(page, 'approvals', ALL);
  await signOut(page);
  await signInAs(page, 'pastor');
  await capture(page, 'pastor-overview', TWO);
  await page.goto('/#/fund/1');
  await expect(page.getByText(/no single gift or giver can be picked out/)).toBeVisible();
  await capture(page, 'pastor-ledger', TWO);
  await page.goto('/#/members');
  await capture(page, 'pastor-denied', TWO);
  await signOut(page);
  await signInAs(page, 'auditor');
  await page.goto('/#/fund/1');
  await expect(page.getByText(/masked identifiers/)).toBeVisible();
  await capture(page, 'auditor-ledger', TWO);
});
