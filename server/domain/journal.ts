import { ASSET_ACCOUNTS } from '../../shared/accounts.ts';
import { isPositiveKes } from '../../shared/money.ts';
import { all, insert, scalar } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import type { Ctx } from './context.ts';

export interface JournalLine {
  fundId: number;
  account: string;
  side: 'D' | 'C';
  amount: number;
}

export interface JournalInput {
  kind: string;
  refType: string;
  refId: number;
  period: string;
  memo?: string;
  lines: JournalLine[];
}

const VALID_ACCOUNT = /^(MPESA|CASH|INTERFUND|GIVING|TRANSFER_IN|TRANSFER_OUT|EXP:[a-z]+)$/;

/**
 * Post one balanced entry. Within every fund the entry touches, debits equal credits; every amount is a positive
 * whole shilling. The database independently refuses UPDATE and DELETE, a side above the entry total, a fund or an
 * account going below zero, an off-purpose expense, and an entry in a closed month.
 */
export function post(ctx: Ctx, input: JournalInput): number {
  if (input.lines.length < 2) throw new Error('A journal entry needs at least two lines');
  const perFund = new Map<number, number>();
  let debit = 0;
  for (const l of input.lines) {
    if (!isPositiveKes(l.amount))
      throw new Error('Journal amounts must be positive whole shillings');
    if (!VALID_ACCOUNT.test(l.account)) throw new Error(`Unknown account ${l.account}`);
    perFund.set(l.fundId, (perFund.get(l.fundId) ?? 0) + (l.side === 'D' ? l.amount : -l.amount));
    if (l.side === 'D') debit += l.amount;
  }
  for (const [fund, net] of perFund)
    if (net !== 0) throw new Error(`Unbalanced journal entry for fund ${fund}: off by ${net}`);
  const entryId = insert(
    ctx.db,
    `INSERT INTO journal_entries (at, period, kind, ref_type, ref_id, memo, total_kes, created_by) VALUES (?,?,?,?,?,?,?,?)`,
    ctx.now(),
    input.period,
    input.kind,
    input.refType,
    input.refId,
    input.memo ?? '',
    debit,
    ctx.actor.id,
  );
  for (const l of input.lines)
    insert(
      ctx.db,
      `INSERT INTO journal_lines (entry_id, fund_id, account, side, amount_kes) VALUES (?,?,?,?,?)`,
      entryId,
      l.fundId,
      l.account,
      l.side,
      l.amount,
    );
  return entryId;
}

const ASSETS_SQL = ASSET_ACCOUNTS.map((a) => `'${a}'`).join(',');

/** A fund's balance: the net of its asset lines (money received and not yet spent). */
export const fundBalance = (db: Db, fundId: number, upToPeriod?: string): number =>
  scalar<number>(
    db,
    `SELECT COALESCE(SUM(CASE WHEN l.side='D' THEN l.amount_kes ELSE -l.amount_kes END),0)
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE l.fund_id = ? AND l.account IN (${ASSETS_SQL}) ${upToPeriod ? 'AND e.period <= ?' : ''}`,
    upToPeriod ? [fundId, upToPeriod] : [fundId],
    0,
  );

export const accountBalance = (db: Db, account: string): number =>
  scalar<number>(
    db,
    `SELECT COALESCE(SUM(CASE WHEN side='D' THEN amount_kes ELSE -amount_kes END),0) FROM journal_lines WHERE account = ?`,
    [account],
    0,
  );

export interface BookCheck {
  name: string;
  ok: boolean;
  detail: string;
}

/**
 * Re-checks the books against their own rules, from the rows. This is what an auditor runs: it does not trust
 * the code that wrote them.
 */
export function verifyBooks(db: Db): { ok: boolean; checks: BookCheck[] } {
  const checks: BookCheck[] = [];
  const add = (name: string, bad: unknown[], okText: string, badText: (n: number) => string) =>
    checks.push({
      name,
      ok: bad.length === 0,
      detail: bad.length === 0 ? okText : badText(bad.length),
    });

  add(
    'Every entry balances within each fund',
    all(
      db,
      `SELECT entry_id, fund_id FROM journal_lines GROUP BY entry_id, fund_id
        HAVING SUM(CASE WHEN side='D' THEN amount_kes ELSE -amount_kes END) <> 0`,
    ),
    'Debits equal credits in every fund of every entry.',
    (n) => `${n} entry and fund pairs do not balance.`,
  );
  add(
    'Entry totals match their lines',
    all(
      db,
      `SELECT e.id FROM journal_entries e
        WHERE e.total_kes <> (SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE entry_id = e.id AND side = 'D')
           OR e.total_kes <> (SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE entry_id = e.id AND side = 'C')`,
    ),
    'Each entry total equals its debit side and its credit side.',
    (n) => `${n} entries have a total that does not match.`,
  );
  add(
    'Fund balance equals the sum of its journal entries',
    all(
      db,
      `SELECT f.id FROM funds f
        WHERE (SELECT COALESCE(SUM(CASE WHEN account IN (${ASSETS_SQL}) THEN (CASE WHEN side='D' THEN amount_kes ELSE -amount_kes END) END),0) FROM journal_lines WHERE fund_id = f.id)
           <> (SELECT COALESCE(SUM(CASE WHEN account NOT IN (${ASSETS_SQL}) THEN (CASE WHEN side='C' THEN amount_kes ELSE -amount_kes END) END),0) FROM journal_lines WHERE fund_id = f.id)`,
    ),
    'Each fund’s assets equal its income less its spending and transfers out.',
    (n) => `${n} funds have assets that differ from income less spending.`,
  );
  add(
    'No fund is below zero',
    all(
      db,
      `SELECT fund_id FROM journal_lines WHERE account IN (${ASSETS_SQL}) GROUP BY fund_id HAVING SUM(CASE WHEN side='D' THEN amount_kes ELSE -amount_kes END) < 0`,
    ),
    'Every fund holds zero or more.',
    (n) => `${n} funds are below zero.`,
  );
  add(
    'Money moved between funds nets to zero',
    scalar<number>(
      db,
      `SELECT COALESCE(SUM(CASE WHEN side='D' THEN amount_kes ELSE -amount_kes END),0) FROM journal_lines WHERE account = 'INTERFUND'`,
      [],
      0,
    ) === 0
      ? []
      : [1],
    'Interfund balances cancel out.',
    () => 'Interfund balances do not cancel out.',
  );
  add(
    'Every gift equals the sum of its lines',
    all(
      db,
      `SELECT g.id FROM gifts g WHERE g.total_kes <> (SELECT COALESCE(SUM(amount_kes),0) FROM gift_lines WHERE gift_id = g.id)`,
    ),
    'Gift totals match their fund lines.',
    (n) => `${n} gifts do not match their lines.`,
  );
  add(
    'Every real gift is in the journal, fund by fund, and no test gift is',
    all(
      db,
      `SELECT g.id FROM gifts g JOIN gift_lines gl ON gl.gift_id = g.id
        WHERE (g.is_test = 0 AND gl.amount_kes <> COALESCE((
                SELECT SUM(l.amount_kes) FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
                 WHERE e.ref_type = 'gift' AND e.ref_id = g.id AND l.fund_id = gl.fund_id AND l.account = 'GIVING' AND l.side = 'C'),0))
           OR (g.is_test = 1 AND EXISTS (SELECT 1 FROM journal_entries WHERE ref_type = 'gift' AND ref_id = g.id))`,
    ),
    'Gifts and the journal agree.',
    (n) => `${n} gift lines differ from the journal.`,
  );
  add(
    'Receipt numbers have no gaps',
    all(
      db,
      `SELECT series FROM receipts GROUP BY series HAVING MAX(no) <> COUNT(*) OR MIN(no) <> 1`,
    ),
    'Receipts R and T are numbered 1, 2, 3 with nothing missing.',
    (n) => `${n} receipt series have gaps.`,
  );
  add(
    'Every cash entry has two different counters who both signed',
    all(
      db,
      `SELECT c.id FROM cash_entries c
        WHERE c.counter_a = c.counter_b
           OR (SELECT COUNT(*) FROM count_signoffs s WHERE s.count_id = c.count_id AND s.round = c.round AND s.counter_id IN (c.counter_a, c.counter_b)) <> 2`,
    ),
    'Two signatures from two people on every cash entry.',
    (n) => `${n} cash entries lack two signatures.`,
  );
  add(
    'No expense or transfer was approved by its proposer',
    all(
      db,
      `SELECT a.id FROM approvals a
        WHERE a.decided_by = CASE a.kind WHEN 'expense' THEN (SELECT proposed_by FROM expenses WHERE id = a.ref_id) ELSE (SELECT proposed_by FROM transfers WHERE id = a.ref_id) END`,
    ),
    'Every decision was made by someone other than the proposer.',
    (n) => `${n} decisions were made by the proposer.`,
  );
  return { ok: checks.every((c) => c.ok), checks };
}
