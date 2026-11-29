import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { scalar } from '../server/db/core.ts';
import { verifyBooks } from '../server/domain/journal.ts';
import { verifySecret } from '../server/lib/crypto.ts';
import { DEMO_PIN_HASH } from '../server/seed/demoPinHash.ts';
import { DEMO_FIRST_NAMES, DEMO_PIN, seedDemo, sundaysSince } from '../server/seed/seed.ts';
import { nairobiDate } from '../shared/time.ts';
import { startOfNairobiDay } from '../shared/time.ts';
import { DEMO_PIN as PAGE_PIN } from '../web/src/demoAccounts.ts';
import { openTestDb, TEST_CONFIG } from './helpers.ts';

describe('the demo seed', () => {
  it('the PIN the sign-in page prints is the seed’s PIN', () => {
    assert.equal(PAGE_PIN, DEMO_PIN);
  });

  it('the precomputed PIN hash still matches the public demo PIN', async () => {
    assert.equal(await verifySecret(DEMO_PIN, DEMO_PIN_HASH), true);
    assert.equal(await verifySecret('000000', DEMO_PIN_HASH), false);
  });

  for (const date of ['2026-11-29', '2026-11-18', '2026-12-01', '2026-03-31', '2027-01-02']) {
    it(`builds a consistent set of books for ${date}`, async () => {
      const db = await openTestDb();
      const now = startOfNairobiDay(date) + 9 * 3600_000;
      await seedDemo(db, { now, config: TEST_CONFIG, pinHash: DEMO_PIN_HASH });
      const books = verifyBooks(db);
      assert.deepEqual(
        books.checks.filter((c) => !c.ok),
        [],
      );
      assert.equal(scalar(db, 'SELECT COUNT(*) FROM members', [], 0), DEMO_FIRST_NAMES.length);
      assert.ok(scalar(db, 'SELECT COUNT(*) FROM gifts', [], 0) > 25);
      // every Sunday except the latest was counted, signed and posted
      const sundays = sundaysSince(nairobiDate(now));
      assert.equal(scalar(db, 'SELECT COUNT(*) FROM cash_entries', [], 0), sundays.length - 1);
      assert.equal(scalar(db, 'SELECT COUNT(*) FROM counts', [], 0), sundays.length - 1);
      // one count was recounted, so a difference note exists
      assert.ok(
        scalar(db, `SELECT COUNT(*) FROM count_notes WHERE kind = 'difference'`, [], 0) >= 1,
      );
      // a pending expense and transfer are waiting in the current month, and a release was approved last month
      assert.equal(scalar(db, 'SELECT COUNT(*) FROM transfers WHERE is_release = 1', [], 0), 1);
      assert.equal(scalar(db, 'SELECT COUNT(*) FROM giving_views', [], 0), 2);
      // no month is closed: the demo user closes one
      assert.equal(scalar(db, `SELECT COUNT(*) FROM periods WHERE status = 'closed'`, [], 0), 0);
    });
  }

  it('contains no surnames, no phone but invented ones, and no full real-looking number', async () => {
    const db = await openTestDb();
    await seedDemo(db, {
      now: startOfNairobiDay('2026-11-18') + 9 * 3600_000,
      config: TEST_CONFIG,
      pinHash: DEMO_PIN_HASH,
    });
    for (const name of DEMO_FIRST_NAMES) assert.match(name, /^[A-Z][a-z]+$/);
    assert.equal(
      scalar(
        db,
        `SELECT COUNT(*) FROM members WHERE phone_masked IS NOT NULL AND phone_masked NOT LIKE '2547****%'`,
        [],
        0,
      ),
      0,
    );
  });
});
