import { expect, freshDemo, openScreen, signInAs, signOut, test } from './fixtures.ts';

const MEMBER3 = 'M-0003-4';
const MEMBER3_PHONE = '0700 100 003';

test.describe('the core flows, from the seeded demo', () => {
  test('give KES 1,000 split between tithe and the building fund by prompt, and get a receipt', async ({
    page,
    errors,
  }) => {
    await freshDemo(page);
    await page.getByLabel('Fund 1', { exact: true }).selectOption({ label: 'Tithe' });
    await page.getByLabel('Amount for fund 1').fill('800');
    await page.getByRole('button', { name: 'Add another fund' }).click();
    await page
      .getByLabel('Fund 2', { exact: true })
      .selectOption({ label: 'Building fund (restricted)' });
    await page.getByLabel('Amount for fund 2').fill('200');
    await expect(page.getByText('Total KES 1,000')).toBeVisible();
    await page.getByLabel('M-Pesa number').fill('0712 345 678');
    await page.getByRole('button', { name: 'Send the M-Pesa prompt' }).click();
    await expect(page.getByRole('heading', { name: 'Confirming with M-Pesa' })).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Thank you, your gift is recorded' }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/Receipt R-\d{6}/)).toBeVisible();
    await expect(page.getByText('Recorded as an anonymous gift.')).toBeVisible();
    await page.getByRole('link', { name: 'Open the receipt' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Receipt' })).toBeVisible();
    await expect(page.getByRole('row', { name: /Tithe\s+800/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /Building fund\s+200/ })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('a mistyped member number is caught on the device by its check digit', async ({ page }) => {
    await freshDemo(page);
    await page.getByLabel('Amount for fund 1').fill('500');
    await page.getByLabel('M-Pesa number').fill('0712 345 678');
    await page.getByLabel(/Member number/).fill('M-0003-9');
    await page.getByRole('button', { name: 'Send the M-Pesa prompt' }).click();
    await expect(page.locator('.field-error').filter({ hasText: /typing mistake/ })).toBeVisible();
    await expect(page.getByLabel(/Member number/)).toBeFocused();
  });

  test('the two-counter count: a difference, a recount, two signatures, one cash entry', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await freshDemo(page);
    // Baraka enters the first count
    await signInAs(page, 'counter1');
    await page
      .getByRole('button', { name: /Start the count for Sunday service, 29 Nov 2026/ })
      .click();
    await expect(
      page.getByRole('heading', { level: 1, name: /Sunday service, 29 Nov 2026/ }),
    ).toBeVisible();
    await page.getByLabel('Loose offering: General fund').fill('4000');
    await page.getByLabel('Loose offering: Tithe').fill('2500');
    await page.getByRole('button', { name: 'Add an envelope' }).click();
    await page.getByLabel('Envelope 1: Member number').fill(MEMBER3);
    await page.getByLabel('Envelope 1: Amount').fill('1500');
    await page.getByRole('button', { name: 'Submit my count' }).click();
    await expect(page.getByText(/One count is in/)).toBeVisible();
    // the same person cannot enter the second count
    await expect(page.getByRole('heading', { name: 'Your count' })).toHaveCount(0);
    await signOut(page);
    // Halima enters a different figure for the envelope
    await signInAs(page, 'counter2');
    await page
      .getByRole('link', { name: /Sunday service, 29 Nov 2026|Open/ })
      .first()
      .click();
    await expect(
      page.getByText(/Neither sees the other’s figures until both are in/),
    ).toBeVisible();
    await page.getByLabel('Loose offering: General fund').fill('4000');
    await page.getByLabel('Loose offering: Tithe').fill('2500');
    await page.getByRole('button', { name: 'Add an envelope' }).click();
    await page.getByLabel('Envelope 1: Member number').fill(MEMBER3);
    await page.getByLabel('Envelope 1: Amount').fill('1000');
    await page.getByRole('button', { name: 'Submit my count' }).click();
    await expect(page.getByRole('heading', { name: 'Where the counts differ' })).toBeVisible();
    await expect(page.getByText(/-500/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign this count' })).toHaveCount(0);
    // round 2: Halima counts again and agrees
    await page.getByLabel('Loose offering: General fund').fill('4000');
    await page.getByLabel('Loose offering: Tithe').fill('2500');
    await page.getByRole('button', { name: 'Add an envelope' }).click();
    await page.getByLabel('Envelope 1: Member number').fill(MEMBER3);
    await page.getByLabel('Envelope 1: Amount').fill('1500');
    await page.getByRole('button', { name: 'Submit my count' }).click();
    await expect(page.getByText(/One count is in/)).toBeVisible();
    await signOut(page);
    await signInAs(page, 'counter1');
    await page.getByRole('link', { name: 'Open' }).first().click();
    await page.getByLabel('Loose offering: General fund').fill('4000');
    await page.getByLabel('Loose offering: Tithe').fill('2500');
    await page.getByRole('button', { name: 'Add an envelope' }).click();
    await page.getByLabel('Envelope 1: Member number').fill(MEMBER3);
    await page.getByLabel('Envelope 1: Amount').fill('1500');
    await page.getByRole('button', { name: 'Submit my count' }).click();
    await expect(page.getByText(/The two counts agree/)).toBeVisible();
    await page.getByRole('button', { name: 'Sign this count' }).click();
    await expect(page.getByText(/You signed/).or(page.getByText(/Signed by/))).toBeVisible();
    await signOut(page);
    await signInAs(page, 'counter2');
    await page.getByRole('link', { name: 'Open' }).first().click();
    await page.getByRole('button', { name: 'Sign this count' }).click();
    await expect(page.getByRole('heading', { name: 'Posted as one cash entry' })).toBeVisible();
    await expect(page.getByText('Total KES 8,000')).toBeVisible();
  });

  test('paybill: import the sample, place the exception, and a second import records nothing twice', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await freshDemo(page);
    await signInAs(page, 'treasurer');
    await openScreen(page, 'Paybill');
    await page.getByRole('button', { name: 'Load the sample statement' }).click();
    await page.getByRole('button', { name: 'Import the statement' }).click();
    await expect(page.getByText('3 placed, 3 to check, 0 already recorded.').first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Exceptions: money to place' })).toBeVisible();
    await expect(
      page.getByText(/typing mistake|No member has that number|no fund was named/).first(),
    ).toBeVisible();
    // place the BULDING line on the Building fund, as the suggestion says
    const row = page.getByRole('row').filter({ hasText: 'BULDING' });
    await row.getByRole('button', { name: 'Place it' }).click();
    await expect(page.getByRole('dialog').getByLabel('Fund')).toHaveValue(/\d+/);
    await page
      .getByRole('dialog')
      .getByLabel('What you did and why')
      .fill('Typo for Building fund; the payer confirmed');
    await page.getByRole('dialog').getByRole('button', { name: 'Place it' }).click();
    await expect(page.getByRole('row').filter({ hasText: 'BULDING' })).toHaveCount(0, {
      timeout: 10_000,
    });
    // the same file again records nothing
    await page.getByRole('button', { name: 'Load the sample statement' }).click();
    await page.getByRole('button', { name: 'Import the statement' }).click();
    await expect(page.getByText('0 placed, 0 to check, 6 already recorded.').first()).toBeVisible();
  });

  test('an off-purpose expense from the building fund is refused, with the reason', async ({
    page,
  }) => {
    await freshDemo(page);
    await signInAs(page, 'treasurer');
    await openScreen(page, 'Funds');
    await page.getByRole('button', { name: 'Propose an expense' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Fund').selectOption({ label: 'Building fund' });
    await dlg.getByLabel('Purpose').selectOption({ label: 'Electricity, water and rent' });
    await dlg.getByLabel('Amount').fill('8000');
    await expect(dlg.getByText('This would be refused')).toBeVisible();
    await expect(dlg.getByText(/Building fund is a restricted fund/)).toBeVisible();
    await dlg.getByLabel('Who is paid').fill('Power company');
    await dlg.getByRole('button', { name: 'Propose the expense' }).click();
    await expect(dlg.getByText(/restricted fund/).first()).toBeVisible();
    await expect(page.getByRole('dialog')).toBeVisible();
  });

  test('on-purpose spending needs a different person: the treasurer proposes, the chair approves', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await freshDemo(page);
    await signInAs(page, 'treasurer');
    await openScreen(page, 'Funds');
    await page.getByRole('button', { name: 'Propose an expense' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Fund').selectOption({ label: 'Building fund' });
    await dlg.getByLabel('Purpose').selectOption({ label: 'Construction and materials' });
    await dlg.getByLabel('Amount').fill('1000');
    await dlg.getByLabel('Who is paid').fill('Hall builders');
    await expect(dlg.getByText(/The rules allow this/)).toBeVisible();
    await dlg.getByRole('button', { name: 'Propose the expense' }).click();
    await openScreen(page, 'Approvals');
    await expect(page.getByText(/You proposed this/).first()).toBeVisible();
    await signOut(page);
    await signInAs(page, 'chair');
    await openScreen(page, 'Approvals');
    const row = page.getByRole('row').filter({ hasText: 'Hall builders' }).first();
    await row.getByRole('button', { name: 'Approve' }).click();
    await page.getByRole('dialog').getByLabel('Reason').fill('Cement for the hall, agreed');
    await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
    await expect(
      page
        .getByRole('row')
        .filter({ hasText: 'Hall builders' })
        .first()
        .getByText('Approved', { exact: true }),
    ).toBeVisible();
  });

  test('the pastor sees totals and balances, and no route to an individual’s giving', async ({
    page,
  }) => {
    await freshDemo(page);
    await signInAs(page, 'pastor');
    await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
    await expect(page.getByText(/never an individual’s giving/)).toBeVisible();
    await openScreen(page, 'Reports');
    await expect(page.getByRole('heading', { name: /Monthly report/ })).toBeVisible();
    await openScreen(page, 'Funds');
    await page.getByRole('link', { name: 'General fund' }).click();
    await expect(page.getByText(/no single gift or giver can be picked out/)).toBeVisible();
    const names = [
      'Wanjiru',
      'Otieno',
      'Achieng',
      'Kamau',
      'Atieno',
      'Mwende',
      'Njoki',
      'Zawadi',
      'Neema',
      'Juma',
    ];
    const text = await page.locator('main').innerText();
    for (const n of names) expect(text).not.toContain(n);
    for (const hash of ['/members', '/member/3', '/paybill', '/setup', '/records']) {
      await page.goto(`/#${hash}`);
      await expect(
        page.getByRole('heading', { level: 1, name: 'Your role cannot open this page' }),
      ).toBeVisible();
    }
  });

  test('a member asks for their statement with their number and phone, and prints it', async ({
    page,
  }) => {
    await freshDemo(page);
    await page.getByRole('link', { name: 'My statement' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'My giving statement' }),
    ).toBeVisible();
    await page.getByLabel('Member number').fill(MEMBER3);
    await page.getByLabel('Phone number on file').fill(MEMBER3_PHONE);
    await page.getByRole('button', { name: 'Show my statement' }).click();
    await expect(page.getByRole('heading', { name: /Giving statement, 2026/ })).toBeVisible();
    await expect(
      page
        .getByText('Wambui, M-0003-4')
        .or(page.getByText(/Achieng, M-0003-4/))
        .first(),
    ).toBeVisible();
    await expect(page.getByText(/not a tax receipt/)).toBeVisible();
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.sheet')).toBeVisible();
    await expect(page.locator('.demo-bar')).toBeHidden();
    await expect(page.locator('.nav')).toBeHidden();
    await page.emulateMedia({ media: 'screen' });
  });

  test('a wrong phone is refused with one message, and the page locks after repeated mistakes', async ({
    page,
  }) => {
    await freshDemo(page);
    await page.getByRole('link', { name: 'My statement' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'My giving statement' }),
    ).toBeVisible();
    for (let i = 0; i < 5; i += 1) {
      await page.getByLabel('Member number').fill(MEMBER3);
      await page.getByLabel('Phone number on file').fill('0700 100 999');
      await page.getByRole('button', { name: 'Show my statement' }).click();
      await expect(page.getByText(/do not match what the church has/)).toBeVisible();
    }
    await page.getByLabel('Phone number on file').fill(MEMBER3_PHONE);
    await page.getByRole('button', { name: 'Show my statement' }).click();
    await expect(page.getByText(/Too many tries/)).toBeVisible();
  });

  test('month close: the treasurer closes last month, then the committee reopens it with a reason', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await freshDemo(page);
    // November has an uncounted Sunday (29 Nov): the close is blocked, and says where to go
    await signInAs(page, 'treasurer');
    await openScreen(page, 'Months');
    const nov = page.getByRole('region', { name: 'November 2026' });
    await expect(
      nov.getByText(/No count was recorded for Sunday service, 29 Nov 2026/),
    ).toBeVisible();
    await signOut(page);
    // count it: two counters, agreeing
    for (const who of ['counter1', 'counter2']) {
      await signInAs(page, who);
      if (who === 'counter1')
        await page
          .getByRole('button', { name: /Start the count for Sunday service, 29 Nov 2026/ })
          .click();
      else await page.getByRole('link', { name: 'Open' }).first().click();
      await page.getByLabel('Loose offering: General fund').fill('3000');
      await page.getByRole('button', { name: 'Submit my count' }).click();
      await signOut(page);
    }
    for (const who of ['counter1', 'counter2']) {
      await signInAs(page, who);
      await page.getByRole('link', { name: 'Open' }).first().click();
      await page.getByRole('button', { name: 'Sign this count' }).click();
      await signOut(page);
    }
    await signInAs(page, 'treasurer');
    await openScreen(page, 'Months');
    const nov2 = page.getByRole('region', { name: 'November 2026' });
    await expect(nov2.getByText('Ready to close')).toBeVisible();
    await nov2.getByRole('button', { name: 'Close this month' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Close this month' }).click();
    await expect(nov2.locator('.status', { hasText: 'Closed' })).toBeVisible();
    await signOut(page);
    await signInAs(page, 'chair');
    await openScreen(page, 'Months');
    await page
      .getByRole('region', { name: 'November 2026' })
      .getByRole('button', { name: 'Reopen' })
      .click();
    await page
      .getByRole('dialog')
      .getByLabel('Reason')
      .fill('A late envelope was found in the safe');
    await page.getByRole('dialog').getByRole('button', { name: 'Reopen' }).click();
    await expect(
      page.getByRole('region', { name: 'November 2026' }).locator('.status', { hasText: 'Open' }),
    ).toBeVisible();
  });

  test('Reset demo restores the starting data', async ({ page }) => {
    test.setTimeout(90_000);
    await freshDemo(page);
    await signInAs(page, 'treasurer');
    await openScreen(page, 'Paybill');
    await page.getByRole('button', { name: 'Load the sample statement' }).click();
    await page.getByRole('button', { name: 'Import the statement' }).click();
    await expect(page.getByText(/3 placed, 3 to check/).first()).toBeVisible();
    await page.getByRole('button', { name: 'Details' }).click();
    await page.getByRole('button', { name: 'Reset demo' }).click();
    // Reset clears the saved database and reloads the page: wait for that reload, then for the fresh data.
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('dialog').getByRole('button', { name: 'Reset demo' }).click(),
    ]);
    await page.waitForFunction(() => document.documentElement.dataset.demoReady === 'true', null, {
      timeout: 60_000,
    });
    await expect(page.getByRole('heading', { level: 1, name: /Give/ })).toBeVisible({
      timeout: 60_000,
    });
    await signInAs(page, 'treasurer');
    await openScreen(page, 'Paybill');
    await expect(page.getByText('No exceptions.')).toBeVisible();
  });
});
