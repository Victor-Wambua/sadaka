import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { scalar } from '../server/db/core.ts';
import { recordGift } from '../server/domain/gifts.ts';
import { fundBalance, verifyBooks } from '../server/domain/journal.ts';
import {
  checkExpenseDryRun,
  decideExpense,
  decideTransfer,
  listExpenses,
  listTransfers,
  proposeExpense,
  proposeTransfer,
} from '../server/domain/spending.ts';
import { monthlyReport } from '../server/domain/reports.ts';
import { ref, world, type World } from './helpers.ts';

const fund = (
  w: World,
  fundId: number,
  amountKes: number,
  method: 'mpesa_prompt' | 'cash_envelope' = 'mpesa_prompt',
) =>
  recordGift(w.treasurer, {
    memberId: null,
    method,
    sourceRef: ref(),
    receivedAt: w.clock.now(),
    givenOn: '2026-11-18',
    lines: [{ fundId, amountKes }],
    issueReceipt: false,
    bookForward: false,
  });

const spend = (
  w: World,
  fundId: number,
  category: string,
  amountKes: number,
  payee = 'Supplier',
  paidFrom: 'mpesa' | 'cash' = 'mpesa',
) =>
  proposeExpense(w.treasurer, {
    fundId,
    category,
    amountKes,
    paidFrom,
    payee,
    description: '',
    spentOn: '2026-11-18',
  });

const refusedWith = (fn: () => unknown, code: string) =>
  assert.throws(fn, (e: { code?: string }) => e.code === code, code);

describe('restricted funds in the app', () => {
  it('the building fund refuses an off-purpose expense, with a message that says what to do', async () => {
    const w = await world();
    fund(w, w.funds.build, 80_000);
    assert.throws(
      () => spend(w, w.funds.build, 'utilities', 8_000),
      (e: Error & { code?: string }) => {
        assert.equal(e.code, 'off_purpose');
        assert.match(e.message, /Building fund is a restricted fund/);
        assert.match(e.message, /transfer with a reason/);
        return true;
      },
    );
    assert.equal(
      scalar(w.db, 'SELECT COUNT(*) FROM expenses', [], 0),
      0,
      'a refused expense is not even proposed',
    );
    // on purpose is fine
    const id = spend(w, w.funds.build, 'construction', 20_000);
    decideExpense(w.chair, id, { approve: true, reason: 'Cement for the hall, agreed' });
    assert.equal(fundBalance(w.db, w.funds.build), 60_000);
  });

  it('the dry run gives the same answer as proposing, so the form can say refused before anyone submits', async () => {
    const w = await world();
    fund(w, w.funds.mission, 10_000);
    const bad = checkExpenseDryRun(w.treasurer, {
      fundId: w.funds.mission,
      category: 'stipend',
      amountKes: 500,
      paidFrom: 'mpesa',
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.ok === false && bad.code, 'off_purpose');
    assert.deepEqual(
      checkExpenseDryRun(w.treasurer, {
        fundId: w.funds.mission,
        category: 'travel',
        amountKes: 500,
        paidFrom: 'mpesa',
      }),
      { ok: true },
    );
  });

  it('a restricted fund cannot be overspent, and neither can an account', async () => {
    const w = await world();
    fund(w, w.funds.build, 5_000);
    fund(w, w.funds.general, 100_000, 'cash_envelope');
    refusedWith(() => spend(w, w.funds.build, 'construction', 5_001), 'insufficient_fund');
    // the general fund has KES 100,000 but all of it is cash: M-Pesa holds only the building fund's 5,000
    refusedWith(
      () => spend(w, w.funds.general, 'utilities', 6_000, 'Power company', 'mpesa'),
      'insufficient_account',
    );
  });

  it('help for a person is recorded against a case reference, never a name', async () => {
    const w = await world();
    fund(w, w.funds.benevolence, 10_000);
    assert.throws(
      () => spend(w, w.funds.benevolence, 'assistance', 2_000, 'Grace Wanjiku'),
      /case reference/,
    );
    const id = spend(w, w.funds.benevolence, 'assistance', 2_000, 'CASE-014');
    decideExpense(w.secretary, id, { approve: true, reason: 'Verified by the pastor' });
    assert.equal(fundBalance(w.db, w.funds.benevolence), 8_000);
  });
});

describe('proposer and a different approver', () => {
  it('the proposer cannot approve or reject their own expense; another committee member can', async () => {
    const w = await world();
    fund(w, w.funds.general, 50_000);
    const id = proposeExpense(w.chair, {
      fundId: w.funds.general,
      category: 'supplies',
      amountKes: 1_000,
      paidFrom: 'mpesa',
      payee: 'Stationery',
      description: '',
      spentOn: '2026-11-18',
    });
    assert.throws(
      () => decideExpense(w.chair, id, { approve: true, reason: 'I approve my own' }),
      /different person/,
    );
    assert.throws(
      () => decideExpense(w.chair, id, { approve: false, reason: 'I reject my own' }),
      /different person/,
    );
    decideExpense(w.treasurer, id, { approve: true, reason: 'Small and routine' });
    assert.equal(fundBalance(w.db, w.funds.general), 49_000);
  });

  it('the pastor, the counter and the auditor cannot propose or decide', async () => {
    const w = await world();
    fund(w, w.funds.general, 50_000);
    const id = spend(w, w.funds.general, 'supplies', 1_000);
    for (const c of [w.pastor, w.counter1, w.auditor, w.pub]) {
      assert.throws(
        () => decideExpense(c, id, { approve: true, reason: 'sure thing' }),
        /Your role cannot see that/,
      );
      assert.throws(
        () =>
          proposeExpense(c, {
            fundId: w.funds.general,
            category: 'supplies',
            amountKes: 1,
            paidFrom: 'mpesa',
            payee: 'X Y',
            description: '',
            spentOn: '2026-11-18',
          }),
        /Your role cannot see that/,
      );
    }
  });

  it('a decision is final, needs a reason, and a rejection posts nothing', async () => {
    const w = await world();
    fund(w, w.funds.general, 50_000);
    const id = spend(w, w.funds.general, 'supplies', 1_000);
    assert.throws(() => decideExpense(w.chair, id, { approve: false, reason: 'no' }), /reason/);
    decideExpense(w.chair, id, { approve: false, reason: 'Not in the budget' });
    refusedWith(
      () => decideExpense(w.secretary, id, { approve: true, reason: 'Changed my mind' }),
      'already_decided',
    );
    assert.equal(fundBalance(w.db, w.funds.general), 50_000);
    assert.equal(listExpenses(w.chair)[0]?.status, 'rejected');
  });

  it('the rules run again at approval: the money may have gone since the proposal', async () => {
    const w = await world();
    fund(w, w.funds.build, 10_000);
    const a = spend(w, w.funds.build, 'construction', 8_000);
    const b = spend(w, w.funds.build, 'professional', 8_000);
    decideExpense(w.chair, a, { approve: true, reason: 'Hall materials' });
    refusedWith(
      () => decideExpense(w.chair, b, { approve: true, reason: 'Architect fee' }),
      'insufficient_fund',
    );
    assert.equal(listExpenses(w.chair).find((e) => e.id === b)?.status, 'proposed');
  });
});

describe('moving money between funds', () => {
  it('a transfer needs the committee, a reason, and a different person from the proposer', async () => {
    const w = await world();
    fund(w, w.funds.general, 30_000);
    const id = proposeTransfer(w.treasurer, {
      fromFundId: w.funds.general,
      toFundId: w.funds.benevolence,
      amountKes: 5_000,
      reason: 'Top up for school fees season',
    });
    assert.equal(fundBalance(w.db, w.funds.benevolence), 0, 'nothing moves at proposal');
    assert.throws(
      () => decideTransfer(w.treasurer, id, { approve: true, reason: 'self approve' }),
      /Your role cannot see that/,
    );
    assert.throws(
      () => decideTransfer(w.pastor, id, { approve: true, reason: 'pastor approve' }),
      /Your role cannot see that/,
    );
    decideTransfer(w.chair, id, { approve: true, reason: 'Agreed at the committee meeting' });
    assert.deepEqual(
      [fundBalance(w.db, w.funds.general), fundBalance(w.db, w.funds.benevolence)],
      [25_000, 5_000],
    );
    assert.deepEqual(
      verifyBooks(w.db).checks.filter((c) => !c.ok),
      [],
    );
    refusedWith(
      () => decideTransfer(w.secretary, id, { approve: true, reason: 'again please' }),
      'already_decided',
    );
  });

  it('only the treasurer can propose a transfer; the committee decides', async () => {
    const w = await world();
    fund(w, w.funds.general, 30_000);
    // only the treasurer may propose; the test of "same person" for transfers is the database trigger, covered in invariants.test.ts
    assert.throws(
      () =>
        proposeTransfer(w.chair, {
          fromFundId: w.funds.general,
          toFundId: w.funds.tithe,
          amountKes: 1,
          reason: 'a perfectly good reason',
        }),
      /Your role cannot see that/,
    );
  });

  it('a transfer out of a restricted fund is a release: labelled, and visible in the report', async () => {
    const w = await world();
    fund(w, w.funds.mission, 12_000);
    const id = proposeTransfer(w.treasurer, {
      fromFundId: w.funds.mission,
      toFundId: w.funds.general,
      amountKes: 4_000,
      reason: 'The trip was cancelled and the youth leaders agreed',
    });
    assert.equal(listTransfers(w.chair)[0]?.isRelease, true);
    decideTransfer(w.chair, id, { approve: true, reason: 'Youth leaders confirmed in writing' });
    const report = monthlyReport(w.pastor, '2026-11');
    assert.deepEqual(
      report.releases.map((r) => [r.fromFund, r.toFund, r.amountKes]),
      [['Mission trip', 'General fund', 4_000]],
    );
    assert.equal(
      scalar(w.db, `SELECT COUNT(*) FROM audit_log WHERE action = 'transfer.release'`, [], 0),
      1,
    );
  });

  it('refuses the same fund, no reason, more than the fund holds, and fractions of a shilling', async () => {
    const w = await world();
    fund(w, w.funds.general, 3_000);
    const t = (over: object) =>
      proposeTransfer(w.treasurer, {
        fromFundId: w.funds.general,
        toFundId: w.funds.tithe,
        amountKes: 1_000,
        reason: 'A perfectly good reason',
        ...over,
      });
    refusedWith(() => t({ toFundId: w.funds.general }), 'same_fund');
    refusedWith(() => t({ reason: 'short' }), 'reason');
    refusedWith(() => t({ amountKes: 3_001 }), 'insufficient_fund');
    refusedWith(() => t({ amountKes: 10.5 }), 'amount');
  });
});
