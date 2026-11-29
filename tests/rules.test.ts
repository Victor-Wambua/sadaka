import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import fc from 'fast-check';
import { EXPENSE_CATEGORIES, type ExpenseCategory } from '../shared/accounts.ts';
import {
  canSign,
  canSubmit,
  compareCounts,
  countState,
  MAX_ROUNDS,
  visibleEntries,
  type CountEntry,
  type CountLine,
} from '../shared/counts.ts';
import {
  checkApprover,
  checkExpense,
  checkTransfer,
  isRelease,
  runningBalances,
  type FundRules,
} from '../shared/funds.ts';
import { BANDS, bandCounts, bandOf, MIN_CELL, suppress } from '../shared/privacy.ts';

const building: FundRules = {
  id: 3,
  name: 'Building fund',
  restricted: true,
  allowedCategories: ['construction', 'professional'],
};
const general: FundRules = {
  id: 1,
  name: 'General fund',
  restricted: false,
  allowedCategories: [],
};

const expense = (over: Partial<Parameters<typeof checkExpense>[0]> = {}) =>
  checkExpense({
    fund: building,
    category: 'construction',
    amountKes: 5_000,
    fundBalanceKes: 10_000,
    paidFromBalanceKes: 50_000,
    paidFromLabel: 'M-Pesa (paybill)',
    ...over,
  });

describe('restricted funds: expenses', () => {
  test('an on-purpose expense within the balance is allowed', () => {
    assert.deepEqual(expense(), { ok: true });
  });

  test('an off-purpose expense is refused, and the message names the fund and what it may pay for', () => {
    const v = expense({ category: 'utilities' });
    assert.equal(v.ok, false);
    if (!v.ok) {
      assert.equal(v.code, 'off_purpose');
      assert.match(v.message, /Building fund is a restricted fund/);
      assert.match(v.message, /construction and materials, professional fees/);
      assert.match(v.message, /transfer with a reason/);
    }
  });

  test('an unrestricted fund may pay for any category', () => {
    for (const category of EXPENSE_CATEGORIES)
      assert.deepEqual(expense({ fund: general, category }), { ok: true });
  });

  test('a fund never goes below zero, even when the account has the cash', () => {
    const v = expense({ amountKes: 10_001 });
    assert.equal(v.ok === false && v.code, 'insufficient_fund');
    assert.deepEqual(expense({ amountKes: 10_000 }), { ok: true });
  });

  test('the account it is paid from must hold enough across all funds', () => {
    const v = expense({ paidFromBalanceKes: 4_999 });
    assert.equal(v.ok === false && v.code, 'insufficient_account');
  });

  test('amounts are whole positive shillings', () => {
    for (const amountKes of [0, -5, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER])
      assert.equal(expense({ amountKes }).ok, false, String(amountKes));
  });

  test('property: an expense passes only if it is on-purpose AND within both balances', () => {
    const fund = fc.constantFrom(building, general);
    const category = fc.constantFrom<ExpenseCategory>(...EXPENSE_CATEGORIES);
    fc.assert(
      fc.property(
        fund,
        category,
        fc.integer({ min: 1, max: 200_000 }),
        fc.integer({ min: 0, max: 200_000 }),
        fc.integer({ min: 0, max: 200_000 }),
        (f, c, amountKes, fundBalanceKes, paidFromBalanceKes) => {
          const v = expense({
            fund: f,
            category: c,
            amountKes,
            fundBalanceKes,
            paidFromBalanceKes,
          });
          const onPurpose = !f.restricted || f.allowedCategories.includes(c);
          const covered = amountKes <= fundBalanceKes && amountKes <= paidFromBalanceKes;
          return v.ok === (onPurpose && covered);
        },
      ),
      { numRuns: 3000 },
    );
  });

  test('property: paying only allowed expenses never takes a restricted fund below zero', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100_000 }),
        fc.array(
          fc.tuple(
            fc.constantFrom<ExpenseCategory>(...EXPENSE_CATEGORIES),
            fc.integer({ min: 1, max: 30_000 }),
          ),
          { maxLength: 30 },
        ),
        (opening, attempts) => {
          let balance = opening;
          for (const [category, amountKes] of attempts) {
            const v = expense({
              category,
              amountKes,
              fundBalanceKes: balance,
              paidFromBalanceKes: 1_000_000,
            });
            if (v.ok) balance -= amountKes;
            if (balance < 0) return false;
          }
          return true;
        },
      ),
      { numRuns: 1000 },
    );
  });
});

describe('transfers and approvers', () => {
  const t = (over: Partial<Parameters<typeof checkTransfer>[0]> = {}) =>
    checkTransfer({
      from: general,
      to: building,
      amountKes: 1_000,
      fromBalanceKes: 5_000,
      reason: 'Roof repair shortfall agreed at the meeting',
      ...over,
    });

  test('a normal transfer is allowed', () => assert.deepEqual(t(), { ok: true }));
  test('the same fund twice is refused', () =>
    assert.equal(
      t({ to: general }).ok === false && (t({ to: general }) as { code: string }).code,
      'same_fund',
    ));
  test('a short reason is refused', () => {
    const v = t({ reason: 'because' });
    assert.equal(v.ok === false && v.code, 'reason');
  });
  test('more than the fund holds is refused', () => {
    const v = t({ amountKes: 5_001 });
    assert.equal(v.ok === false && v.code, 'insufficient_fund');
  });
  test('a transfer out of a restricted fund is a release; out of an unrestricted one is not', () => {
    assert.equal(isRelease(building), true);
    assert.equal(isRelease(general), false);
  });

  test('the proposer can never approve', () => {
    assert.equal(checkApprover(4, 4).ok, false);
    assert.equal(checkApprover(4, 5).ok, true);
    assert.equal(checkApprover(null, 5).ok, true);
  });

  test('property: running balances end at opening plus the sum', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1e6 }),
        fc.array(fc.integer({ min: -1e5, max: 1e5 }), { maxLength: 40 }),
        (open, xs) => {
          const r = runningBalances(open, xs);
          return (
            r.length === xs.length && (r.at(-1) ?? open) === open + xs.reduce((a, b) => a + b, 0)
          );
        },
      ),
    );
  });
});

const line = (fundId: number, amountKes: number, memberId: number | null = null): CountLine => ({
  fundId,
  memberId,
  amountKes,
});
const entry = (round: number, counterId: number, ...lines: CountLine[]): CountEntry => ({
  round,
  counterId,
  lines,
});

describe('two-counter rule', () => {
  const sameLines = [line(1, 3_000), line(1, 1_500, 7), line(2, 800)];

  test('identical counts agree', () => {
    const c = compareCounts(sameLines, [...sameLines].reverse());
    assert.equal(c.agree, true);
    assert.equal(c.differences.length, 0);
  });

  test('a difference names the fund, the envelope and the amounts', () => {
    const c = compareCounts(sameLines, [line(1, 3_000), line(1, 150, 7), line(2, 800)]);
    assert.equal(c.agree, false);
    assert.deepEqual(c.differences, [{ fundId: 1, memberId: 7, a: 1_500, b: 150, delta: -1_350 }]);
  });

  test('an envelope one counter missed is a difference, not ignored', () => {
    const c = compareCounts(sameLines, [line(1, 3_000), line(2, 800)]);
    assert.equal(c.agree, false);
    assert.equal(c.differences[0]?.b, 0);
  });

  test('two lines for the same envelope and fund add up before comparing', () => {
    assert.equal(
      compareCounts([line(1, 500, 7), line(1, 500, 7)], [line(1, 1_000, 7)]).agree,
      true,
    );
  });

  test('state: first, second, agreed, signed', () => {
    assert.equal(countState([], []).status, 'awaiting_first');
    const e1 = entry(1, 10, ...sameLines);
    assert.equal(countState([e1], []).status, 'awaiting_second');
    const e2 = entry(1, 11, ...sameLines);
    assert.equal(countState([e1, e2], []).status, 'agreed');
    assert.equal(countState([e1, e2], [{ round: 1, counterId: 10 }]).status, 'agreed');
    assert.equal(
      countState(
        [e1, e2],
        [
          { round: 1, counterId: 10 },
          { round: 1, counterId: 11 },
        ],
      ).status,
      'signed',
    );
  });

  test('one person cannot be both counters', () => {
    const e1 = entry(1, 10, ...sameLines);
    const state = countState([e1], []);
    const v = canSubmit(10, state, [e1]);
    assert.equal(v.ok === false && v.code, 'same_person');
    assert.equal(canSubmit(11, state, [e1]).ok, true);
  });

  test('a disagreement opens the next round, and only an agreeing round can be signed', () => {
    const e1 = entry(1, 10, line(1, 1_000));
    const e2 = entry(1, 11, line(1, 900));
    const s = countState([e1, e2], []);
    assert.equal(s.status, 'disagree');
    assert.equal(s.round, 2);
    assert.equal(canSign(10, s).ok, false);
    const r1 = entry(2, 10, line(1, 900));
    const r2 = entry(2, 11, line(1, 900));
    const s2 = countState([e1, e2, r1, r2], []);
    assert.equal(s2.status, 'agreed');
    assert.equal(canSign(10, s2).ok, true);
    assert.equal(
      canSign(12, s2).ok === false && (canSign(12, s2) as { code: string }).code,
      'not_your_count',
    );
  });

  test('signing twice, or signing a signed count, is refused', () => {
    const e1 = entry(1, 10, line(1, 5));
    const e2 = entry(1, 11, line(1, 5));
    const once = countState([e1, e2], [{ round: 1, counterId: 10 }]);
    assert.equal(
      canSign(10, once).ok === false && (canSign(10, once) as { code: string }).code,
      'already_signed_by_you',
    );
    assert.equal(canSign(11, once).ok, true);
    const done = countState(
      [e1, e2],
      [
        { round: 1, counterId: 10 },
        { round: 1, counterId: 11 },
      ],
    );
    assert.equal(canSign(11, done).ok, false);
    assert.equal(canSubmit(10, done, [e1, e2]).ok, false);
  });

  test('signatures from an earlier round do not count for the agreeing round', () => {
    const e1 = entry(1, 10, line(1, 5));
    const e2 = entry(1, 11, line(1, 6));
    const r1 = entry(2, 10, line(1, 6));
    const r2 = entry(2, 11, line(1, 6));
    const s = countState(
      [e1, e2, r1, r2],
      [
        { round: 1, counterId: 10 },
        { round: 1, counterId: 11 },
      ],
    );
    assert.equal(s.status, 'agreed');
  });

  test(`after ${MAX_ROUNDS} disagreeing rounds nothing can be submitted or signed`, () => {
    const entries: CountEntry[] = [];
    for (let r = 1; r <= MAX_ROUNDS; r += 1)
      entries.push(entry(r, 10, line(1, 100)), entry(r, 11, line(1, 200)));
    const s = countState(entries, []);
    assert.equal(s.status, 'stuck');
    assert.equal(canSubmit(10, s, entries).ok, false);
    assert.equal(canSign(10, s).ok, false);
  });

  test('blind: a counter sees only their own entry until both are in', () => {
    const e1 = entry(1, 10, line(1, 5));
    assert.deepEqual(visibleEntries(11, countState([e1], []), [e1]), []);
    assert.deepEqual(visibleEntries(10, countState([e1], []), [e1]), [e1]);
    const e2 = entry(1, 11, line(1, 6));
    assert.equal(visibleEntries(11, countState([e1, e2], []), [e1, e2]).length, 2);
  });

  test('property: comparison is symmetric, and agreement means equal totals per key', () => {
    const lines = fc.array(
      fc.record({
        fundId: fc.integer({ min: 1, max: 4 }),
        memberId: fc.option(fc.integer({ min: 1, max: 5 }), { nil: null }),
        amountKes: fc.integer({ min: 1, max: 20_000 }),
      }),
      { maxLength: 12 },
    );
    fc.assert(
      fc.property(lines, lines, (a, b) => {
        const ab = compareCounts(a, b);
        const ba = compareCounts(b, a);
        return ab.agree === ba.agree && ab.differences.length === ba.differences.length;
      }),
      { numRuns: 1000 },
    );
    fc.assert(
      fc.property(lines, (a) => compareCounts(a, [...a].reverse()).agree),
      { numRuns: 500 },
    );
  });
});

describe('privacy helpers', () => {
  test('counts under the threshold are suppressed', () => {
    assert.equal(suppress(MIN_CELL - 1), null);
    assert.equal(suppress(MIN_CELL), MIN_CELL);
    assert.equal(suppress(0), null);
  });

  test('every amount falls in exactly one band', () => {
    for (const a of [1, 499, 500, 1_999, 2_000, 4_999, 5_000, 1_000_000]) {
      const hits = BANDS.filter((b) => a >= b.min && a <= b.max);
      assert.equal(hits.length, 1, String(a));
      assert.equal(bandOf(a), hits[0]?.id);
    }
    assert.throws(() => bandOf(0), RangeError);
  });

  test('band counts hide 1 and 2 but show 0 and 3 or more', () => {
    const rows = bandCounts([100, 100, 600, 600, 600, 6_000]);
    assert.deepEqual(
      rows.map((r) => r.gifts),
      [null, 3, 0, null],
    );
  });

  test('property: the bands partition the gifts and suppression never reveals a count under the threshold', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 100_000 }), { maxLength: 60 }), (amounts) => {
        const rows = bandCounts(amounts);
        const shown = rows.every((r) => r.gifts === null || r.gifts === 0 || r.gifts >= MIN_CELL);
        const sum = rows.reduce((s, r) => s + (r.gifts ?? 0), 0);
        return shown && sum <= amounts.length;
      }),
      { numRuns: 500 },
    );
  });
});
