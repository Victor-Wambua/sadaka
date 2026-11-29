import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { EXPENSE_CATEGORIES, type ExpenseCategory } from '../shared/accounts.ts';
import { get, insert, run, scalar } from '../server/db/core.ts';
import { recordGift } from '../server/domain/gifts.ts';
import { accountBalance, fundBalance, post, verifyBooks } from '../server/domain/journal.ts';
import { createMember } from '../server/domain/members.ts';
import {
  decideExpense,
  decideTransfer,
  proposeExpense,
  proposeTransfer,
} from '../server/domain/spending.ts';
import { PHONE_KEY, ref, world } from './helpers.ts';

const give = (
  w: Awaited<ReturnType<typeof world>>,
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

const throwsRule = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: Error) => re.test(e.message));

describe('the journal: a fund balance is the sum of its entries', () => {
  it('every gift, expense and transfer keeps the books valid, and each fund equals income less spending', async () => {
    const w = await world();
    give(w, w.funds.general, 50_000);
    give(w, w.funds.build, 30_000, 'cash_envelope');
    give(w, w.funds.mission, 10_000);
    const e = proposeExpense(w.treasurer, {
      fundId: w.funds.build,
      category: 'construction',
      amountKes: 12_000,
      paidFrom: 'cash',
      payee: 'Builders',
      description: '',
      spentOn: '2026-11-18',
    });
    decideExpense(w.chair, e, { approve: true, reason: 'Agreed at the meeting' });
    const t = proposeTransfer(w.treasurer, {
      fromFundId: w.funds.general,
      toFundId: w.funds.benevolence,
      amountKes: 5_000,
      reason: 'Top up benevolence for school fees',
    });
    decideTransfer(w.chair, t, { approve: true, reason: 'Agreed' });
    assert.deepEqual(
      verifyBooks(w.db).checks.filter((c) => !c.ok),
      [],
    );
    assert.equal(fundBalance(w.db, w.funds.general), 45_000);
    assert.equal(fundBalance(w.db, w.funds.benevolence), 5_000);
    assert.equal(fundBalance(w.db, w.funds.build), 18_000);
    // the same figure from the other side: credits less debits over income and expense accounts
    const viaIncome = scalar<number>(
      w.db,
      `SELECT COALESCE(SUM(CASE WHEN side='C' THEN amount_kes ELSE -amount_kes END),0) FROM journal_lines WHERE fund_id = ? AND account NOT IN ('MPESA','CASH','INTERFUND')`,
      [w.funds.build],
      0,
    );
    assert.equal(viaIncome, 18_000);
  });

  it('property: any sequence of gifts, expenses and transfers leaves every fund equal to its journal, never negative', async () => {
    const op = fc.oneof(
      fc.record({
        k: fc.constant('gift' as const),
        fund: fc.integer({ min: 0, max: 4 }),
        amount: fc.integer({ min: 1, max: 30_000 }),
        cash: fc.boolean(),
      }),
      fc.record({
        k: fc.constant('spend' as const),
        fund: fc.integer({ min: 0, max: 4 }),
        cat: fc.constantFrom<ExpenseCategory>(...EXPENSE_CATEGORIES),
        amount: fc.integer({ min: 1, max: 30_000 }),
        cash: fc.boolean(),
      }),
      fc.record({
        k: fc.constant('move' as const),
        from: fc.integer({ min: 0, max: 4 }),
        to: fc.integer({ min: 0, max: 4 }),
        amount: fc.integer({ min: 1, max: 20_000 }),
      }),
    );
    await fc.assert(
      fc.asyncProperty(fc.array(op, { minLength: 1, maxLength: 25 }), async (ops) => {
        const w = await world();
        const ids = [
          w.funds.general,
          w.funds.tithe,
          w.funds.build,
          w.funds.mission,
          w.funds.benevolence,
        ];
        for (const o of ops) {
          try {
            if (o.k === 'gift')
              give(w, ids[o.fund] as number, o.amount, o.cash ? 'cash_envelope' : 'mpesa_prompt');
            else if (o.k === 'spend') {
              const id = proposeExpense(w.treasurer, {
                fundId: ids[o.fund] as number,
                category: o.cat,
                amountKes: o.amount,
                paidFrom: o.cash ? 'cash' : 'mpesa',
                payee: o.cat === 'assistance' ? 'CASE-001' : 'Someone',
                description: '',
                spentOn: '2026-11-18',
              });
              decideExpense(w.chair, id, { approve: true, reason: 'ok then' });
            } else {
              const id = proposeTransfer(w.treasurer, {
                fromFundId: ids[o.from] as number,
                toFundId: ids[o.to] as number,
                amountKes: o.amount,
                reason: 'moving money for a reason',
              });
              decideTransfer(w.chair, id, { approve: true, reason: 'ok then' });
            }
          } catch (e) {
            // A refusal is fine; an unexpected crash is not.
            if (!(e as { status?: number }).status) throw e;
          }
        }
        const books = verifyBooks(w.db);
        const balances = ids.map((id) => fundBalance(w.db, id));
        return (
          books.ok &&
          balances.every((b) => b >= 0) &&
          accountBalance(w.db, 'MPESA') >= 0 &&
          accountBalance(w.db, 'CASH') >= 0
        );
      }),
      { numRuns: 60 },
    );
  });

  it('an unbalanced entry is refused before it is written', async () => {
    const w = await world();
    assert.throws(
      () =>
        post(w.treasurer, {
          kind: 't',
          refType: 't',
          refId: 1,
          period: '2026-11',
          lines: [
            { fundId: w.funds.general, account: 'MPESA', side: 'D', amount: 100 },
            { fundId: w.funds.general, account: 'GIVING', side: 'C', amount: 99 },
          ],
        }),
      /Unbalanced/,
    );
    assert.throws(
      () =>
        post(w.treasurer, {
          kind: 't',
          refType: 't',
          refId: 1,
          period: '2026-11',
          lines: [
            { fundId: w.funds.general, account: 'MPESA', side: 'D', amount: 100 },
            { fundId: w.funds.tithe, account: 'GIVING', side: 'C', amount: 100 },
          ],
        }),
      /Unbalanced/,
    );
    assert.throws(
      () =>
        post(w.treasurer, {
          kind: 't',
          refType: 't',
          refId: 1,
          period: '2026-11',
          lines: [
            { fundId: 1, account: 'MPESA', side: 'D', amount: 1.5 },
            { fundId: 1, account: 'GIVING', side: 'C', amount: 1.5 },
          ],
        }),
      /positive whole/,
    );
    assert.throws(
      () =>
        post(w.treasurer, {
          kind: 't',
          refType: 't',
          refId: 1,
          period: '2026-11',
          lines: [
            { fundId: 1, account: 'NOPE', side: 'D', amount: 1 },
            { fundId: 1, account: 'GIVING', side: 'C', amount: 1 },
          ],
        }),
      /Unknown account/,
    );
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM journal_entries', [], 0), 0);
  });
});

describe('the database refuses what the rules refuse, whatever the code does', () => {
  it('no UPDATE and no DELETE on the journal, receipts, counts, gifts, approvals, views or the audit log', async () => {
    const w = await world();
    const m = await createMember(w.treasurer, PHONE_KEY, {
      firstName: 'Zawadi',
      phone: '0700 100 001',
      consentNoted: true,
    });
    recordGift(w.treasurer, {
      memberId: m.id,
      method: 'mpesa_prompt',
      sourceRef: ref(),
      receivedAt: w.clock.now(),
      givenOn: '2026-11-18',
      lines: [{ fundId: w.funds.tithe, amountKes: 1_000 }],
      issueReceipt: true,
      bookForward: false,
    });
    give(w, w.funds.general, 50_000);
    const e = proposeExpense(w.treasurer, {
      fundId: w.funds.general,
      category: 'utilities',
      amountKes: 1_000,
      paidFrom: 'mpesa',
      payee: 'Power company',
      description: '',
      spentOn: '2026-11-18',
    });
    decideExpense(w.chair, e, { approve: true, reason: 'Routine bill' });
    const tables = [
      'gifts',
      'gift_lines',
      'receipts',
      'journal_entries',
      'journal_lines',
      'expenses',
      'approvals',
      'audit_log',
    ];
    for (const t of tables) {
      assert.ok(
        scalar(w.db, `SELECT COUNT(*) FROM ${t}`, [], 0) > 0,
        `${t} has rows to test against`,
      );
      throwsRule(() => run(w.db, `DELETE FROM ${t}`), /append-only/);
      throwsRule(() => run(w.db, `UPDATE ${t} SET id = id + 1000`), /append-only/);
    }
    // the tables that exist only once something has happened to them
    for (const t of [
      'counts',
      'count_entries',
      'count_lines',
      'count_signoffs',
      'cash_entries',
      'giving_views',
      'transfers',
      'statements_issued',
      'period_events',
      'count_notes',
    ])
      for (const kind of ['no_update', 'no_delete'])
        assert.ok(
          get(
            w.db,
            `SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = '${t}_${kind}'`,
          ),
          `${t} has ${kind}`,
        );
  });

  it('a restricted fund cannot pay an off-purpose expense, even through raw SQL', async () => {
    const w = await world();
    give(w, w.funds.build, 40_000);
    const entry = insert(
      w.db,
      `INSERT INTO journal_entries (at, period, kind, ref_type, ref_id, total_kes) VALUES (?,?,?,?,?,?)`,
      w.clock.now(),
      '2026-11',
      'expense',
      'expense',
      99,
      5_000,
    );
    throwsRule(
      () =>
        insert(
          w.db,
          `INSERT INTO journal_lines (entry_id, fund_id, account, side, amount_kes) VALUES (?,?,?,?,?)`,
          entry,
          w.funds.build,
          'EXP:utilities',
          'D',
          5_000,
        ),
      /cannot pay for that purpose/,
    );
    // the same fund may pay for what it names
    insert(
      w.db,
      `INSERT INTO journal_lines (entry_id, fund_id, account, side, amount_kes) VALUES (?,?,?,?,?)`,
      entry,
      w.funds.build,
      'EXP:construction',
      'D',
      5_000,
    );
  });

  it('a fund cannot go below zero, nor can M-Pesa or cash, through raw SQL', async () => {
    const w = await world();
    give(w, w.funds.build, 1_000);
    give(w, w.funds.general, 100_000);
    const entry = insert(
      w.db,
      `INSERT INTO journal_entries (at, period, kind, ref_type, ref_id, total_kes) VALUES (?,?,?,?,?,?)`,
      w.clock.now(),
      '2026-11',
      'expense',
      'expense',
      98,
      2_000,
    );
    insert(
      w.db,
      `INSERT INTO journal_lines (entry_id, fund_id, account, side, amount_kes) VALUES (?,?,?,?,?)`,
      entry,
      w.funds.build,
      'EXP:construction',
      'D',
      2_000,
    );
    throwsRule(
      () =>
        insert(
          w.db,
          `INSERT INTO journal_lines (entry_id, fund_id, account, side, amount_kes) VALUES (?,?,?,?,?)`,
          entry,
          w.funds.build,
          'MPESA',
          'C',
          2_000,
        ),
      /fund cannot go below zero/,
    );
    // the general fund has the money, but the cash account does not: no cash has been counted
    const e2 = insert(
      w.db,
      `INSERT INTO journal_entries (at, period, kind, ref_type, ref_id, total_kes) VALUES (?,?,?,?,?,?)`,
      w.clock.now(),
      '2026-11',
      'expense',
      'expense',
      97,
      2_000,
    );
    insert(
      w.db,
      `INSERT INTO journal_lines (entry_id, fund_id, account, side, amount_kes) VALUES (?,?,?,?,?)`,
      e2,
      w.funds.general,
      'EXP:utilities',
      'D',
      2_000,
    );
    // CASH holds nothing, so a credit to it is refused (the fund test passes first: the general fund holds plenty on M-Pesa)
    throwsRule(
      () =>
        insert(
          w.db,
          `INSERT INTO journal_lines (entry_id, fund_id, account, side, amount_kes) VALUES (?,?,?,?,?)`,
          e2,
          w.funds.general,
          'CASH',
          'C',
          2_000,
        ),
      /go below zero/,
    );
  });

  it('a closed month takes no new journal entry or gift, even through raw SQL', async () => {
    const w = await world();
    run(
      w.db,
      `INSERT INTO periods (period, status, changed_at) VALUES ('2026-10','closed',?)`,
      w.clock.now(),
    );
    throwsRule(
      () =>
        insert(
          w.db,
          `INSERT INTO journal_entries (at, period, kind, ref_type, ref_id, total_kes) VALUES (?,?,?,?,?,?)`,
          w.clock.now(),
          '2026-10',
          'gift',
          'gift',
          1,
          100,
        ),
      /month is closed/,
    );
    throwsRule(
      () =>
        insert(
          w.db,
          `INSERT INTO gifts (method, total_kes, source_ref, received_at, given_on, period) VALUES ('cash_loose',100,'raw:1',?,?,?)`,
          w.clock.now(),
          '2026-10-25',
          '2026-10',
        ),
      /month is closed/,
    );
    // an open month is unaffected
    insert(
      w.db,
      `INSERT INTO gifts (method, total_kes, source_ref, received_at, given_on, period) VALUES ('cash_loose',100,'raw:2',?,?,?)`,
      w.clock.now(),
      '2026-11-15',
      '2026-11',
    );
  });

  it('a sandbox test gift can never touch a balance, through raw SQL', async () => {
    const w = await world();
    const g = insert(
      w.db,
      `INSERT INTO gifts (method, is_test, total_kes, source_ref, received_at, given_on, period) VALUES ('sandbox_test',1,1,'raw:t',?,?,?)`,
      w.clock.now(),
      '2026-11-18',
      '2026-11',
    );
    throwsRule(
      () =>
        insert(
          w.db,
          `INSERT INTO journal_entries (at, period, kind, ref_type, ref_id, total_kes) VALUES (?,?,?,?,?,?)`,
          w.clock.now(),
          '2026-11',
          'gift',
          'gift',
          g,
          1,
        ),
      /test gift never touches a balance/,
    );
    assert.throws(
      () =>
        run(
          w.db,
          `INSERT INTO gifts (method, is_test, total_kes, source_ref, received_at, given_on, period) VALUES ('mpesa_prompt',1,1,'raw:x',?,?,?)`,
          w.clock.now(),
          '2026-11-18',
          '2026-11',
        ),
      /CHECK/,
    );
  });

  it('receipt numbers cannot skip, per series', async () => {
    const w = await world();
    const mk = (n: number) =>
      insert(
        w.db,
        `INSERT INTO gifts (method, total_kes, source_ref, received_at, given_on, period) VALUES ('cash_loose',100,?,?,?,?)`,
        `raw:g${n}`,
        w.clock.now(),
        '2026-11-18',
        '2026-11',
      );
    const g1 = mk(1);
    const g2 = mk(2);
    const g3 = mk(3);
    throwsRule(
      () =>
        insert(
          w.db,
          `INSERT INTO receipts (series, no, gift_id, total_kes, issued_at) VALUES ('R',2,?,100,?)`,
          g1,
          w.clock.now(),
        ),
      /gapless/,
    );
    insert(
      w.db,
      `INSERT INTO receipts (series, no, gift_id, total_kes, issued_at) VALUES ('R',1,?,100,?)`,
      g1,
      w.clock.now(),
    );
    throwsRule(
      () =>
        insert(
          w.db,
          `INSERT INTO receipts (series, no, gift_id, total_kes, issued_at) VALUES ('R',3,?,100,?)`,
          g2,
          w.clock.now(),
        ),
      /gapless/,
    );
    insert(
      w.db,
      `INSERT INTO receipts (series, no, gift_id, total_kes, issued_at) VALUES ('R',2,?,100,?)`,
      g2,
      w.clock.now(),
    );
    // a different series starts again at 1
    insert(
      w.db,
      `INSERT INTO receipts (series, no, gift_id, total_kes, issued_at) VALUES ('T',1,?,100,?)`,
      g3,
      w.clock.now(),
    );
    // the same gift cannot be receipted twice
    throwsRule(
      () =>
        insert(
          w.db,
          `INSERT INTO receipts (series, no, gift_id, total_kes, issued_at) VALUES ('R',3,?,100,?)`,
          g1,
          w.clock.now(),
        ),
      /UNIQUE/,
    );
  });

  it('a gift’s lines cannot add up to more than the gift', async () => {
    const w = await world();
    const g = insert(
      w.db,
      `INSERT INTO gifts (method, total_kes, source_ref, received_at, given_on, period) VALUES ('cash_loose',100,'raw:l',?,?,?)`,
      w.clock.now(),
      '2026-11-18',
      '2026-11',
    );
    insert(
      w.db,
      `INSERT INTO gift_lines (gift_id, fund_id, amount_kes) VALUES (?,?,60)`,
      g,
      w.funds.general,
    );
    throwsRule(
      () =>
        insert(
          w.db,
          `INSERT INTO gift_lines (gift_id, fund_id, amount_kes) VALUES (?,?,60)`,
          g,
          w.funds.tithe,
        ),
      /exceed the gift total/,
    );
  });

  it('a fund’s restriction cannot be loosened once it holds money', async () => {
    const w = await world();
    run(w.db, `UPDATE funds SET description = 'edited' WHERE id = ?`, w.funds.build);
    run(
      w.db,
      `UPDATE funds SET restricted = 0, allowed_categories = '[]' WHERE id = ?`,
      w.funds.mission,
    ); // empty: allowed
    give(w, w.funds.build, 1_000);
    throwsRule(
      () => run(w.db, `UPDATE funds SET restricted = 0 WHERE id = ?`, w.funds.build),
      /restriction cannot change/,
    );
    throwsRule(
      () =>
        run(
          w.db,
          `UPDATE funds SET allowed_categories = '["utilities"]' WHERE id = ?`,
          w.funds.build,
        ),
      /restriction cannot change/,
    );
    throwsRule(() => run(w.db, `DELETE FROM funds WHERE id = ?`, w.funds.build), /never deleted/);
    assert.throws(
      () =>
        run(
          w.db,
          `UPDATE funds SET restricted = 1, allowed_categories = '[]' WHERE id = ?`,
          w.funds.general,
        ),
      /CHECK/,
    );
  });

  it('a transfer needs a different approver, and only the committee; an expense cannot be approved by its proposer', async () => {
    const w = await world();
    give(w, w.funds.general, 50_000);
    const t = insert(
      w.db,
      `INSERT INTO transfers (from_fund_id, to_fund_id, amount_kes, reason, is_release, proposed_by, proposed_at, period) VALUES (?,?,1000,'a proper reason here',0,?,?,'2026-11')`,
      w.funds.general,
      w.funds.tithe,
      w.treasurer.actor.id as number,
      w.clock.now(),
    );
    throwsRule(
      () =>
        insert(
          w.db,
          `INSERT INTO approvals (kind, ref_id, decision, decided_by, decided_at, reason) VALUES ('transfer',?, 'approved',?,?,'fine')`,
          t,
          w.treasurer.actor.id as number,
          w.clock.now(),
        ),
      /proposed it cannot decide/,
    );
    throwsRule(
      () =>
        insert(
          w.db,
          `INSERT INTO approvals (kind, ref_id, decision, decided_by, decided_at, reason) VALUES ('transfer',?, 'approved',?,?,'fine')`,
          t,
          w.pastor.actor.id as number,
          w.clock.now(),
        ),
      /only the finance committee/,
    );
    insert(
      w.db,
      `INSERT INTO approvals (kind, ref_id, decision, decided_by, decided_at, reason) VALUES ('transfer',?, 'approved',?,?,'fine')`,
      t,
      w.chair.actor.id as number,
      w.clock.now(),
    );
    throwsRule(
      () =>
        insert(
          w.db,
          `INSERT INTO approvals (kind, ref_id, decision, decided_by, decided_at, reason) VALUES ('transfer',?, 'rejected',?,?,'fine')`,
          t,
          w.secretary.actor.id as number,
          w.clock.now(),
        ),
      /UNIQUE/,
    );
    throwsRule(
      () =>
        insert(
          w.db,
          `INSERT INTO approvals (kind, ref_id, decision, decided_by, decided_at, reason) VALUES ('expense',999,'approved',?,?,'fine')`,
          w.chair.actor.id as number,
          w.clock.now(),
        ),
      /does not exist/,
    );
  });

  it('verifyBooks catches what it should: a doctored journal (triggers removed) is reported', async () => {
    const w = await world();
    give(w, w.funds.general, 10_000);
    run(w.db, 'DROP TRIGGER journal_lines_no_update');
    run(w.db, 'DROP TRIGGER journal_lines_within_total');
    run(w.db, `UPDATE journal_lines SET amount_kes = amount_kes + 1 WHERE account = 'MPESA'`);
    const r = verifyBooks(w.db);
    assert.equal(r.ok, false);
    assert.ok(r.checks.find((c) => c.name.startsWith('Every entry balances'))?.ok === false);
    run(w.db, `UPDATE journal_lines SET amount_kes = amount_kes + 1 WHERE account = 'GIVING'`);
    assert.ok(
      verifyBooks(w.db).checks.find((c) => c.name.startsWith('Every real gift is in the journal'))
        ?.ok === false,
    );
  });
});
