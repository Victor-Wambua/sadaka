import {
  CATEGORY_LABEL,
  EXPENSE_CATEGORIES,
  PAID_FROM,
  PAID_FROM_ACCOUNT,
  PAID_FROM_LABEL,
  expenseAccount,
  type ExpenseCategory,
  type PaidFrom,
} from '../../shared/accounts.ts';
import { checkApprover, checkExpense, checkTransfer, isRelease } from '../../shared/funds.ts';
import { isDate, nairobiDate, periodOf } from '../../shared/time.ts';
import { all, get, insert, tx } from '../db/core.ts';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { need } from './guard.ts';
import { accountBalance, fundBalance, post } from './journal.ts';
import { assertOpen } from './periods.ts';
import { fundRules } from './setup.ts';

export type ProposalStatus = 'proposed' | 'approved' | 'rejected';

interface ExpenseRow {
  id: number;
  fund_id: number;
  category: string;
  amount_kes: number;
  paid_from: PaidFrom;
  payee: string;
  description: string;
  spent_on: string;
  period: string;
  proposed_by: number;
  proposed_at: number;
}

export interface ExpenseInput {
  fundId: number;
  category: string;
  amountKes: number;
  paidFrom: string;
  payee: string;
  description: string;
  spentOn: string;
}

/**
 * Check an expense against the rules without saving anything, so the form can say "refused" before anyone proposes it
 * and so propose and approve both use the same answer.
 */
function verdictFor(
  ctx: Ctx,
  e: Pick<ExpenseRow, 'fund_id' | 'category' | 'amount_kes' | 'paid_from'>,
) {
  const fund = fundRules(ctx.db, e.fund_id);
  const paidFrom = e.paid_from;
  return checkExpense({
    fund,
    category: e.category as ExpenseCategory,
    amountKes: e.amount_kes,
    fundBalanceKes: fundBalance(ctx.db, e.fund_id),
    paidFromBalanceKes: accountBalance(ctx.db, PAID_FROM_ACCOUNT[paidFrom]),
    paidFromLabel: PAID_FROM_LABEL[paidFrom],
  });
}

export function proposeExpense(ctx: Ctx, input: ExpenseInput): number {
  need(ctx, 'expense.propose');
  if (!(EXPENSE_CATEGORIES as readonly string[]).includes(input.category))
    throw unprocessable('Choose a purpose from the list.', 'category');
  if (!(PAID_FROM as readonly string[]).includes(input.paidFrom))
    throw unprocessable('Choose how it is paid.', 'paidFrom');
  if (!isDate(input.spentOn)) throw unprocessable('Use a date like 2026-11-28.', 'spentOn');
  if (input.spentOn > nairobiDate(ctx.now()))
    throw unprocessable('The date cannot be in the future.', 'spentOn');
  if (input.payee.trim().length < 2) throw unprocessable('Say who is paid.', 'payee');
  // Help given to a person is recorded against a case reference, never a name: the committee and the pastor read this list.
  if (input.category === 'assistance' && !/^[A-Z]{2,5}-\d{2,5}$/.test(input.payee.trim()))
    throw unprocessable(
      'For help given to a person, use a case reference such as CASE-014, not a name.',
      'payee',
    );
  return tx(ctx.db, () => {
    const period = periodOf(input.spentOn);
    assertOpen(ctx.db, period);
    const row = {
      fund_id: input.fundId,
      category: input.category,
      amount_kes: input.amountKes,
      paid_from: input.paidFrom as PaidFrom,
    };
    const v = verdictFor(ctx, row);
    if (!v.ok) throw unprocessable(v.message, v.field, v.code);
    const id = insert(
      ctx.db,
      `INSERT INTO expenses (fund_id, category, amount_kes, paid_from, payee, description, spent_on, period, proposed_by, proposed_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      input.fundId,
      input.category,
      input.amountKes,
      input.paidFrom,
      input.payee.trim(),
      input.description.trim().slice(0, 200),
      input.spentOn,
      period,
      ctx.actor.id as number,
      ctx.now(),
    );
    audit(ctx, 'expense.propose', 'expense', id, {
      fundId: input.fundId,
      category: input.category,
      amount: input.amountKes,
    });
    return id;
  });
}

/** The same check the proposal form runs, as a dry run for the "refused" message. */
export function checkExpenseDryRun(
  ctx: Ctx,
  input: Pick<ExpenseInput, 'fundId' | 'category' | 'amountKes' | 'paidFrom'>,
) {
  need(ctx, 'expense.propose');
  if (
    !(EXPENSE_CATEGORIES as readonly string[]).includes(input.category) ||
    !(PAID_FROM as readonly string[]).includes(input.paidFrom)
  )
    throw unprocessable('Choose a purpose and how it is paid.', 'category');
  return verdictFor(ctx, {
    fund_id: input.fundId,
    category: input.category,
    amount_kes: input.amountKes,
    paid_from: input.paidFrom as PaidFrom,
  });
}

export interface Decision {
  approve: boolean;
  reason: string;
}

export function decideExpense(ctx: Ctx, id: number, d: Decision): void {
  need(ctx, 'expense.decide');
  if (d.reason.trim().length < 3) throw unprocessable('Give a reason, in a few words.', 'reason');
  tx(ctx.db, () => {
    const e = get<ExpenseRow>(ctx.db, 'SELECT * FROM expenses WHERE id = ?', id);
    if (!e) throw notFound('We could not find that expense.');
    if (get(ctx.db, `SELECT id FROM approvals WHERE kind = 'expense' AND ref_id = ?`, id))
      throw conflict('That has already been decided.', 'already_decided');
    const same = checkApprover(e.proposed_by, ctx.actor.id);
    if (!same.ok) throw forbidden(same.message);
    if (d.approve) {
      assertOpen(ctx.db, e.period);
      // Balances may have moved since the proposal: the same rules run again at approval.
      const v = verdictFor(ctx, e);
      if (!v.ok) throw unprocessable(v.message, v.field, v.code);
    }
    insert(
      ctx.db,
      `INSERT INTO approvals (kind, ref_id, decision, decided_by, decided_at, reason) VALUES ('expense',?,?,?,?,?)`,
      id,
      d.approve ? 'approved' : 'rejected',
      ctx.actor.id as number,
      ctx.now(),
      d.reason.trim().slice(0, 300),
    );
    if (d.approve)
      post(ctx, {
        kind: 'expense',
        refType: 'expense',
        refId: id,
        period: e.period,
        memo: e.category,
        lines: [
          {
            fundId: e.fund_id,
            account: expenseAccount(e.category as ExpenseCategory),
            side: 'D',
            amount: e.amount_kes,
          },
          {
            fundId: e.fund_id,
            account: PAID_FROM_ACCOUNT[e.paid_from],
            side: 'C',
            amount: e.amount_kes,
          },
        ],
      });
    audit(ctx, d.approve ? 'expense.approve' : 'expense.reject', 'expense', id, {
      amount: e.amount_kes,
    });
  });
}

export interface ExpenseView {
  id: number;
  fundId: number;
  fundName: string;
  category: string;
  categoryLabel: string;
  amountKes: number;
  paidFrom: string;
  payee: string;
  description: string;
  spentOn: string;
  proposedByName: string;
  proposedById: number;
  status: ProposalStatus;
  decidedByName: string | null;
  decisionReason: string | null;
  decidedAt: number | null;
  /** The viewer is allowed to decide it: right role and not the proposer. */
  youCanDecide: boolean;
}

export function listExpenses(ctx: Ctx): ExpenseView[] {
  need(ctx, 'expense.view');
  const rows = all<
    ExpenseRow & {
      fund_name: string;
      proposer: string;
      decision: string | null;
      reason: string | null;
      decider: string | null;
      decided_at: number | null;
    }
  >(
    ctx.db,
    `SELECT e.*, f.name AS fund_name, u.name AS proposer, a.decision, a.reason, d.name AS decider, a.decided_at
       FROM expenses e JOIN funds f ON f.id = e.fund_id JOIN users u ON u.id = e.proposed_by
       LEFT JOIN approvals a ON a.kind = 'expense' AND a.ref_id = e.id LEFT JOIN users d ON d.id = a.decided_by
      ORDER BY e.id DESC LIMIT 100`,
  );
  const can = ctx.actor.role === 'treasurer' || ctx.actor.role === 'committee';
  return rows.map((r) => ({
    id: r.id,
    fundId: r.fund_id,
    fundName: r.fund_name,
    category: r.category,
    categoryLabel: CATEGORY_LABEL[r.category as ExpenseCategory] ?? r.category,
    amountKes: r.amount_kes,
    paidFrom: r.paid_from,
    payee: r.payee,
    description: r.description,
    spentOn: r.spent_on,
    proposedByName: r.proposer,
    proposedById: r.proposed_by,
    status: (r.decision as ProposalStatus | null) ?? 'proposed',
    decidedByName: r.decider,
    decisionReason: r.reason,
    decidedAt: r.decided_at,
    youCanDecide: can && r.decision === null && r.proposed_by !== ctx.actor.id,
  }));
}

// ---- transfers ----------------------------------------------------------------------------------------------------

export interface TransferInput {
  fromFundId: number;
  toFundId: number;
  amountKes: number;
  reason: string;
}

export function proposeTransfer(ctx: Ctx, input: TransferInput): number {
  need(ctx, 'transfer.propose');
  return tx(ctx.db, () => {
    const from = fundRules(ctx.db, input.fromFundId);
    const to = fundRules(ctx.db, input.toFundId);
    const v = checkTransfer({
      from,
      to,
      amountKes: input.amountKes,
      fromBalanceKes: fundBalance(ctx.db, from.id),
      reason: input.reason,
    });
    if (!v.ok) throw unprocessable(v.message, v.field, v.code);
    const now = ctx.now();
    const period = periodOf(nairobiDate(now));
    assertOpen(ctx.db, period);
    const id = insert(
      ctx.db,
      `INSERT INTO transfers (from_fund_id, to_fund_id, amount_kes, reason, is_release, proposed_by, proposed_at, period) VALUES (?,?,?,?,?,?,?,?)`,
      from.id,
      to.id,
      input.amountKes,
      input.reason.trim(),
      isRelease(from) ? 1 : 0,
      ctx.actor.id as number,
      now,
      period,
    );
    audit(ctx, 'transfer.propose', 'transfer', id, {
      from: from.id,
      to: to.id,
      amount: input.amountKes,
      release: isRelease(from),
    });
    return id;
  });
}

export function decideTransfer(ctx: Ctx, id: number, d: Decision): void {
  need(ctx, 'transfer.decide');
  if (d.reason.trim().length < 3) throw unprocessable('Give a reason, in a few words.', 'reason');
  tx(ctx.db, () => {
    const t = get<{
      id: number;
      from_fund_id: number;
      to_fund_id: number;
      amount_kes: number;
      reason: string;
      is_release: number;
      proposed_by: number;
      period: string;
    }>(ctx.db, 'SELECT * FROM transfers WHERE id = ?', id);
    if (!t) throw notFound('We could not find that transfer.');
    if (get(ctx.db, `SELECT id FROM approvals WHERE kind = 'transfer' AND ref_id = ?`, id))
      throw conflict('That has already been decided.', 'already_decided');
    const same = checkApprover(t.proposed_by, ctx.actor.id);
    if (!same.ok) throw forbidden(same.message);
    const now = ctx.now();
    const period = periodOf(nairobiDate(now));
    if (d.approve) {
      assertOpen(ctx.db, period);
      const from = fundRules(ctx.db, t.from_fund_id);
      const to = fundRules(ctx.db, t.to_fund_id);
      const v = checkTransfer({
        from,
        to,
        amountKes: t.amount_kes,
        fromBalanceKes: fundBalance(ctx.db, from.id),
        reason: t.reason,
      });
      if (!v.ok) throw unprocessable(v.message, v.field, v.code);
    }
    insert(
      ctx.db,
      `INSERT INTO approvals (kind, ref_id, decision, decided_by, decided_at, reason) VALUES ('transfer',?,?,?,?,?)`,
      id,
      d.approve ? 'approved' : 'rejected',
      ctx.actor.id as number,
      now,
      d.reason.trim().slice(0, 300),
    );
    if (d.approve)
      post(ctx, {
        kind: t.is_release === 1 ? 'release' : 'transfer',
        refType: 'transfer',
        refId: id,
        period,
        memo: t.reason.slice(0, 120),
        lines: [
          { fundId: t.from_fund_id, account: 'TRANSFER_OUT', side: 'D', amount: t.amount_kes },
          { fundId: t.from_fund_id, account: 'INTERFUND', side: 'C', amount: t.amount_kes },
          { fundId: t.to_fund_id, account: 'INTERFUND', side: 'D', amount: t.amount_kes },
          { fundId: t.to_fund_id, account: 'TRANSFER_IN', side: 'C', amount: t.amount_kes },
        ],
      });
    audit(
      ctx,
      d.approve
        ? t.is_release === 1
          ? 'transfer.release'
          : 'transfer.approve'
        : 'transfer.reject',
      'transfer',
      id,
      { amount: t.amount_kes, release: t.is_release === 1 },
    );
  });
}

export interface TransferView {
  id: number;
  fromFundId: number;
  fromFundName: string;
  toFundId: number;
  toFundName: string;
  amountKes: number;
  reason: string;
  isRelease: boolean;
  proposedByName: string;
  proposedAt: number;
  status: ProposalStatus;
  decidedByName: string | null;
  decisionReason: string | null;
  youCanDecide: boolean;
}

export function listTransfers(ctx: Ctx): TransferView[] {
  need(ctx, 'expense.view');
  const rows = all<{
    id: number;
    from_fund_id: number;
    to_fund_id: number;
    amount_kes: number;
    reason: string;
    is_release: number;
    proposed_by: number;
    proposed_at: number;
    ff: string;
    tf: string;
    proposer: string;
    decision: string | null;
    areason: string | null;
    decider: string | null;
  }>(
    ctx.db,
    `SELECT t.*, ff.name AS ff, tf.name AS tf, u.name AS proposer, a.decision, a.reason AS areason, d.name AS decider
       FROM transfers t JOIN funds ff ON ff.id = t.from_fund_id JOIN funds tf ON tf.id = t.to_fund_id JOIN users u ON u.id = t.proposed_by
       LEFT JOIN approvals a ON a.kind = 'transfer' AND a.ref_id = t.id LEFT JOIN users d ON d.id = a.decided_by
      ORDER BY t.id DESC LIMIT 100`,
  );
  return rows.map((r) => ({
    id: r.id,
    fromFundId: r.from_fund_id,
    fromFundName: r.ff,
    toFundId: r.to_fund_id,
    toFundName: r.tf,
    amountKes: r.amount_kes,
    reason: r.reason,
    isRelease: r.is_release === 1,
    proposedByName: r.proposer,
    proposedAt: r.proposed_at,
    status: (r.decision as ProposalStatus | null) ?? 'proposed',
    decidedByName: r.decider,
    decisionReason: r.areason,
    youCanDecide:
      ctx.actor.role === 'committee' && r.decision === null && r.proposed_by !== ctx.actor.id,
  }));
}
