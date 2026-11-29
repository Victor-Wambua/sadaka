import { type ExpenseCategory, CATEGORY_LABEL, EXPENSE_CATEGORIES } from './accounts.ts';
import { formatKes, isPositiveKes } from './money.ts';

/**
 * The fund rules, as pure functions with no I/O. The server calls them; the database refuses independently what
 * it can (a fund going below zero, an entry in a closed month), so a route that forgot to call a rule still
 * cannot break it.
 */
export interface FundRules {
  id: number;
  name: string;
  restricted: boolean;
  /** For a restricted fund, the only categories it may pay for. An unrestricted fund may pay for any. */
  allowedCategories: readonly ExpenseCategory[];
}

export type Verdict = { ok: true } | { ok: false; code: string; message: string; field?: string };
const ok: Verdict = { ok: true };
const no = (code: string, message: string, field?: string): Verdict => ({
  ok: false,
  code,
  message,
  ...(field ? { field } : {}),
});

export const categoriesAllowed = (fund: FundRules): readonly ExpenseCategory[] =>
  fund.restricted ? fund.allowedCategories : EXPENSE_CATEGORIES;

export interface ExpenseCheck {
  fund: FundRules;
  category: ExpenseCategory;
  amountKes: number;
  /** The fund's balance now: the sum of its journal entries. */
  fundBalanceKes: number;
  /** What the account the money is paid from holds, across all funds. */
  paidFromBalanceKes: number;
  paidFromLabel: string;
}

/**
 * May this expense be paid? Three questions, in this order: is the amount a whole positive number of shillings,
 * is the purpose one this fund may pay for, and is there enough in the fund and in the account it is paid from.
 */
export function checkExpense(e: ExpenseCheck): Verdict {
  if (!isPositiveKes(e.amountKes))
    return no('amount', 'Enter a whole number of shillings, more than zero.', 'amountKes');
  if (e.fund.restricted && !e.fund.allowedCategories.includes(e.category)) {
    const allowed = e.fund.allowedCategories.map((c) => CATEGORY_LABEL[c].toLowerCase()).join(', ');
    return no(
      'off_purpose',
      `${e.fund.name} is a restricted fund. It can only pay for: ${allowed}. ${CATEGORY_LABEL[e.category]} is not one of them. Pay it from a fund that allows it, or ask the committee to approve a transfer with a reason.`,
      'category',
    );
  }
  if (e.amountKes > e.fundBalanceKes)
    return no(
      'insufficient_fund',
      `${e.fund.name} holds ${formatKes(Math.max(0, e.fundBalanceKes))}, which is less than ${formatKes(e.amountKes)}. A fund never goes below zero.`,
      'amountKes',
    );
  if (e.amountKes > e.paidFromBalanceKes)
    return no(
      'insufficient_account',
      `${e.paidFromLabel} holds ${formatKes(Math.max(0, e.paidFromBalanceKes))} across all funds, which is less than ${formatKes(e.amountKes)}.`,
      'paidFrom',
    );
  return ok;
}

export interface TransferCheck {
  from: FundRules;
  to: FundRules;
  amountKes: number;
  fromBalanceKes: number;
  reason: string;
}

export const MIN_REASON = 10;

export function checkTransfer(t: TransferCheck): Verdict {
  if (t.from.id === t.to.id) return no('same_fund', 'Choose two different funds.', 'toFundId');
  if (!isPositiveKes(t.amountKes))
    return no('amount', 'Enter a whole number of shillings, more than zero.', 'amountKes');
  if (t.reason.trim().length < MIN_REASON)
    return no('reason', `Give a reason of at least ${MIN_REASON} characters.`, 'reason');
  if (t.amountKes > t.fromBalanceKes)
    return no(
      'insufficient_fund',
      `${t.from.name} holds ${formatKes(Math.max(0, t.fromBalanceKes))}, which is less than ${formatKes(t.amountKes)}.`,
      'amountKes',
    );
  return ok;
}

/** A transfer out of a restricted fund releases donors' money from its purpose. It is allowed only with approval, and is labelled. */
export const isRelease = (from: FundRules): boolean => from.restricted;

/** The proposer of an expense or a transfer may never be the one who approves it. */
export function checkApprover(proposerId: number | null, approverId: number | null): Verdict {
  if (proposerId !== null && approverId !== null && proposerId === approverId)
    return no(
      'same_person',
      'A different person must approve this. The person who proposed it cannot also approve it.',
    );
  return ok;
}

/** Running balance of a fund: opening plus the signed amounts, in order. */
export function runningBalances(openingKes: number, signedAmounts: readonly number[]): number[] {
  let b = openingKes;
  return signedAmounts.map((a) => (b += a));
}
