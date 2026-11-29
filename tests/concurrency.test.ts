import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { scalar } from '../server/db/core.ts';
import { signCount, startCount, submitEntry } from '../server/domain/counts.ts';
import { recordGift } from '../server/domain/gifts.ts';
import { fundBalance, verifyBooks } from '../server/domain/journal.ts';
import {
  decideExpense,
  decideTransfer,
  proposeExpense,
  proposeTransfer,
} from '../server/domain/spending.ts';
import { ref, world } from './helpers.ts';

/**
 * The domain code is synchronous and each action runs in one BEGIN IMMEDIATE transaction, so two actors "at once"
 * are two calls that interleave only at transaction boundaries. These tests run the pairs the threat model names and
 * check that exactly one winner emerges and the books stay valid.
 */
describe('two actors on one resource', () => {
  it('the same gateway success or paybill receipt recorded at once records once', async () => {
    const w = await world();
    const input = {
      memberId: null,
      method: 'paybill' as const,
      sourceRef: 'pb:ABC1234567',
      mpesaReceipt: 'ABC1234567',
      receivedAt: w.clock.now(),
      givenOn: '2026-11-18',
      lines: [{ fundId: w.funds.tithe, amountKes: 1_000 }],
      issueReceipt: true,
      bookForward: true,
    };
    const results = await Promise.all([1, 2, 3].map(async () => recordGift(w.treasurer, input)));
    assert.equal(results.filter((r) => !r.replayed).length, 1);
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM gifts', [], 0), 1);
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM receipts', [], 0), 1);
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM journal_entries', [], 0), 1);
    // and the same M-Pesa receipt under a different source reference is still one gift
    recordGift(w.treasurer, { ...input, sourceRef: 'gw:simulator:other' });
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM gifts', [], 0), 1);
  });

  it('two counters signing at the same moment post the count exactly once', async () => {
    const w = await world();
    const id = startCount(w.counter1, { serviceId: w.serviceId, serviceDate: '2026-11-15' });
    const lines = [{ fundId: w.funds.general, memberId: null, amountKes: 5_000 }];
    submitEntry(w.counter1, id, { lines });
    submitEntry(w.counter2, id, { lines });
    const out = await Promise.all([
      Promise.resolve().then(() => signCount(w.counter1, id)),
      Promise.resolve().then(() => signCount(w.counter2, id)),
    ]);
    assert.equal(out.filter((o) => o.posted).length, 1);
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM cash_entries', [], 0), 1);
    assert.equal(fundBalance(w.db, w.funds.general), 5_000);
    assert.deepEqual(
      verifyBooks(w.db).checks.filter((c) => !c.ok),
      [],
    );
  });

  it('two approvers deciding one expense at once: one decision, one journal entry', async () => {
    const w = await world();
    recordGift(w.treasurer, {
      memberId: null,
      method: 'mpesa_prompt',
      sourceRef: ref(),
      receivedAt: w.clock.now(),
      givenOn: '2026-11-18',
      lines: [{ fundId: w.funds.general, amountKes: 50_000 }],
      issueReceipt: false,
      bookForward: false,
    });
    const id = proposeExpense(w.treasurer, {
      fundId: w.funds.general,
      category: 'supplies',
      amountKes: 4_000,
      paidFrom: 'mpesa',
      payee: 'Shop',
      description: '',
      spentOn: '2026-11-18',
    });
    const results = await Promise.allSettled([
      Promise.resolve().then(() =>
        decideExpense(w.chair, id, { approve: true, reason: 'Routine' }),
      ),
      Promise.resolve().then(() =>
        decideExpense(w.secretary, id, { approve: false, reason: 'Not needed' }),
      ),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(scalar(w.db, `SELECT COUNT(*) FROM approvals WHERE kind = 'expense'`, [], 0), 1);
    assert.ok([50_000, 46_000].includes(fundBalance(w.db, w.funds.general)));
  });

  it('two expenses racing for the last of a restricted fund: only what the fund holds is ever paid', async () => {
    const w = await world();
    recordGift(w.treasurer, {
      memberId: null,
      method: 'mpesa_prompt',
      sourceRef: ref(),
      receivedAt: w.clock.now(),
      givenOn: '2026-11-18',
      lines: [{ fundId: w.funds.build, amountKes: 10_000 }],
      issueReceipt: false,
      bookForward: false,
    });
    const a = proposeExpense(w.treasurer, {
      fundId: w.funds.build,
      category: 'construction',
      amountKes: 7_000,
      paidFrom: 'mpesa',
      payee: 'Builders',
      description: '',
      spentOn: '2026-11-18',
    });
    const b = proposeExpense(w.treasurer, {
      fundId: w.funds.build,
      category: 'professional',
      amountKes: 7_000,
      paidFrom: 'mpesa',
      payee: 'Architect',
      description: '',
      spentOn: '2026-11-18',
    });
    const out = await Promise.allSettled([
      Promise.resolve().then(() =>
        decideExpense(w.chair, a, { approve: true, reason: 'Hall materials' }),
      ),
      Promise.resolve().then(() =>
        decideExpense(w.secretary, b, { approve: true, reason: 'Architect fee' }),
      ),
    ]);
    assert.equal(out.filter((o) => o.status === 'fulfilled').length, 1);
    assert.equal(fundBalance(w.db, w.funds.build), 3_000);
  });

  it('two transfers racing for the same money: one wins, the other is refused, no fund goes below zero', async () => {
    const w = await world();
    recordGift(w.treasurer, {
      memberId: null,
      method: 'mpesa_prompt',
      sourceRef: ref(),
      receivedAt: w.clock.now(),
      givenOn: '2026-11-18',
      lines: [{ fundId: w.funds.general, amountKes: 6_000 }],
      issueReceipt: false,
      bookForward: false,
    });
    const a = proposeTransfer(w.treasurer, {
      fromFundId: w.funds.general,
      toFundId: w.funds.tithe,
      amountKes: 5_000,
      reason: 'Moving to tithe for a reason',
    });
    const b = proposeTransfer(w.treasurer, {
      fromFundId: w.funds.general,
      toFundId: w.funds.benevolence,
      amountKes: 5_000,
      reason: 'Moving to benevolence for a reason',
    });
    const out = await Promise.allSettled([
      Promise.resolve().then(() => decideTransfer(w.chair, a, { approve: true, reason: 'Agreed' })),
      Promise.resolve().then(() =>
        decideTransfer(w.secretary, b, { approve: true, reason: 'Agreed' }),
      ),
    ]);
    assert.equal(out.filter((o) => o.status === 'fulfilled').length, 1);
    assert.equal(fundBalance(w.db, w.funds.general), 1_000);
    assert.deepEqual(
      verifyBooks(w.db).checks.filter((c) => !c.ok),
      [],
    );
  });
});
