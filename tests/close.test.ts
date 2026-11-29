import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { scalar } from '../server/db/core.ts';
import { closeBlockers, closePeriod, listPeriods, reopenPeriod } from '../server/domain/close.ts';
import { signCount, startCount, submitEntry } from '../server/domain/counts.ts';
import { recordGift } from '../server/domain/gifts.ts';
import { monthlyReport } from '../server/domain/reports.ts';
import {
  decideExpense,
  proposeExpense,
  proposeTransfer,
  decideTransfer,
} from '../server/domain/spending.ts';
import { ref, world, type World } from './helpers.ts';

const gift = (w: World, date: string, amountKes = 10_000) =>
  recordGift(w.treasurer, {
    memberId: null,
    method: 'mpesa_prompt',
    sourceRef: ref(),
    receivedAt: w.clock.now(),
    givenOn: date,
    lines: [{ fundId: w.funds.general, amountKes }],
    issueReceipt: false,
    bookForward: false,
  });
const codeOf = (fn: () => unknown, code: string) =>
  assert.throws(fn, (e: { code?: string }) => e.code === code, code);

describe('month close', () => {
  it('a service day with no count at all is a warning, not a blocker, and goes away once it is counted', async () => {
    const w = await world('2026-10-20');
    w.clock.set('2026-11-03');
    const b = closeBlockers(w.treasurer, '2026-10');
    assert.deepEqual(b.blockers, []);
    assert.equal(
      b.warnings.filter((x) => /No count was recorded for Sunday service/.test(x)).length,
      4,
    );
    w.clock.set('2026-10-26');
    startCount(w.counter1, { serviceId: w.serviceId, serviceDate: '2026-10-25' });
    w.clock.set('2026-11-03');
    assert.equal(
      closeBlockers(w.treasurer, '2026-10').warnings.filter((x) => /No count was recorded/.test(x))
        .length,
      3,
    );
  });

  it('a month cannot be closed before it has ended', async () => {
    const w = await world('2026-11-18');
    assert.match(
      closeBlockers(w.treasurer, '2026-11').blockers[0]?.text ?? '',
      /has not ended yet/,
    );
    codeOf(() => closePeriod(w.treasurer, '2026-11'), 'close_blocked');
  });

  it('what is open blocks the close, and each blocker says where to go', async () => {
    const w = await world('2026-10-20');
    gift(w, '2026-10-20');
    startCount(w.counter1, { serviceId: w.serviceId, serviceDate: '2026-10-18' });
    const e = proposeExpense(w.treasurer, {
      fundId: w.funds.general,
      category: 'supplies',
      amountKes: 500,
      paidFrom: 'mpesa',
      payee: 'Shop',
      description: '',
      spentOn: '2026-10-20',
    });
    const t = proposeTransfer(w.treasurer, {
      fromFundId: w.funds.general,
      toFundId: w.funds.tithe,
      amountKes: 500,
      reason: 'Moving money for a reason',
    });
    w.clock.set('2026-11-03');
    const kinds = closeBlockers(w.treasurer, '2026-10')
      .blockers.map((b) => b.kind)
      .sort();
    assert.deepEqual(kinds, ['count', 'expense', 'transfer']);
    decideExpense(w.chair, e, { approve: true, reason: 'Routine small purchase' });
    decideTransfer(w.chair, t, { approve: false, reason: 'Not needed after all' });
    assert.deepEqual(
      closeBlockers(w.treasurer, '2026-10').blockers.map((b) => b.kind),
      ['count'],
    );
  });

  it('closing freezes the month: nothing can be recorded in it, and its report does not change', async () => {
    const w = await world('2026-10-20');
    gift(w, '2026-10-20', 12_000);
    w.clock.set('2026-11-03');
    const before = JSON.stringify(monthlyReport(w.pastor, '2026-10'));
    closePeriod(w.treasurer, '2026-10');
    assert.equal(monthlyReport(w.pastor, '2026-10').status, 'closed');
    codeOf(() => gift(w, '2026-10-25'), 'period_closed');
    codeOf(
      () =>
        proposeExpense(w.treasurer, {
          fundId: w.funds.general,
          category: 'supplies',
          amountKes: 500,
          paidFrom: 'mpesa',
          payee: 'Shop',
          description: '',
          spentOn: '2026-10-25',
        }),
      'period_closed',
    );
    gift(w, '2026-11-03', 3_000);
    assert.equal(
      JSON.stringify(monthlyReport(w.pastor, '2026-10')).replace(
        '"status":"closed"',
        '"status":"closed"',
      ),
      before.replace('"status":"open"', '"status":"closed"'),
    );
    // closing twice is refused
    codeOf(() => closePeriod(w.treasurer, '2026-10'), 'already_closed');
  });

  it('only the treasurer closes and only the committee reopens, with a reason, and only the latest closed month', async () => {
    const w = await world('2026-09-20');
    gift(w, '2026-09-20');
    w.clock.set('2026-10-20');
    gift(w, '2026-10-20');
    w.clock.set('2026-11-03');
    for (const c of [w.chair, w.pastor, w.counter1, w.auditor])
      assert.throws(() => closePeriod(c, '2026-09'), /Your role cannot see that/);
    closePeriod(w.treasurer, '2026-09');
    closePeriod(w.treasurer, '2026-10');
    assert.throws(
      () => reopenPeriod(w.treasurer, '2026-10', 'a long enough reason'),
      /Your role cannot see that/,
    );
    assert.throws(() => reopenPeriod(w.chair, '2026-10', 'short'), /at least 10 characters/);
    codeOf(
      () => reopenPeriod(w.chair, '2026-09', 'we need to fix a September entry'),
      'not_latest',
    );
    reopenPeriod(w.chair, '2026-10', 'A late gift was found in the safe');
    codeOf(() => reopenPeriod(w.chair, '2026-10', 'a long enough reason again'), 'not_closed');
    gift(w, '2026-10-30', 100);
    const events = listPeriods(w.treasurer)
      .find((p) => p.period === '2026-10')
      ?.events.map((e) => e.action);
    assert.deepEqual(events, ['reopen', 'close']);
    assert.equal(
      scalar(w.db, `SELECT COUNT(*) FROM audit_log WHERE action = 'period.reopen'`, [], 0),
      1,
    );
    assert.equal(
      listPeriods(w.treasurer).find((p) => p.period === '2026-09')?.canReopen,
      true,
      'once October is open again September is the latest closed month',
    );
  });

  it('a signed count lets the month close; a count that never agreed warns but does not block', async () => {
    const w = await world('2026-10-20');
    const id = startCount(w.counter1, { serviceId: w.serviceId, serviceDate: '2026-10-18' });
    const lines = [{ fundId: w.funds.general, memberId: null, amountKes: 5_000 }];
    submitEntry(w.counter1, id, { lines });
    submitEntry(w.counter2, id, { lines });
    signCount(w.counter1, id);
    signCount(w.counter2, id);
    const stuck = startCount(w.counter1, { serviceId: w.serviceId, serviceDate: '2026-10-11' });
    for (let r = 1; r <= 5; r += 1) {
      submitEntry(w.counter1, stuck, { lines });
      submitEntry(w.counter2, stuck, { lines: [{ ...lines[0]!, amountKes: 5_000 + r }] });
    }
    w.clock.set('2026-11-03');
    const b = closeBlockers(w.treasurer, '2026-10');
    assert.deepEqual(b.blockers, []);
    assert.match(b.warnings[0] ?? '', /never agreed/);
    closePeriod(w.treasurer, '2026-10');
  });
});
