import { CATEGORY_LABEL, type ExpenseCategory } from '../../shared/accounts.ts';
import { formatMemberNo, maskMemberNo } from '../../shared/memberNo.ts';
import { bandCounts, suppress, type BandRow } from '../../shared/privacy.ts';
import { addMonths, nairobiDate, periodOf } from '../../shared/time.ts';
import { all, get } from '../db/core.ts';
import { badRequestPeriod } from './helpers.ts';
import type { Ctx } from './context.ts';
import { hasPermission, need } from './guard.ts';
import { fundBalance } from './journal.ts';
import { isClosed } from './periods.ts';
import { getFund, listFunds } from './setup.ts';

/*
 * PRIVACY: everything in this file that the pastor and the committee can reach is built from totals and counts. No
 * query here selects a member's name, number or phone, and the only use of `member_id` is `COUNT(DISTINCT member_id)`.
 * The two functions that return rows with giver identifiers (`ledgerRows`) are guarded by `ledger.rows` and
 * `ledger.masked`, which the treasurer and the auditor hold. tests/privacy.test.ts calls every route as every role.
 */

export interface FundBalanceView {
  id: number;
  code: string;
  name: string;
  restricted: boolean;
  allowedCategories: ExpenseCategory[];
  balanceKes: number;
}

export function fundBalances(ctx: Ctx): FundBalanceView[] {
  need(ctx, 'fund.view');
  return listFunds(ctx.db, true).map((f) => ({
    id: f.id,
    code: f.code,
    name: f.name,
    restricted: f.restricted,
    allowedCategories: f.allowedCategories,
    balanceKes: fundBalance(ctx.db, f.id),
  }));
}

export interface MonthlyFundRow {
  fundId: number;
  name: string;
  restricted: boolean;
  openingKes: number;
  givenKes: number;
  /** Null when fewer than three givers gave to the fund this month. */
  givers: number | null;
  spentKes: number;
  transferredInKes: number;
  transferredOutKes: number;
  closingKes: number;
}

export interface MonthlyReport {
  period: string;
  status: 'open' | 'closed';
  totalGivenKes: number;
  /** Gifts of money by prompt, paybill or envelope; a loose offering is not one person's gift and is not counted. */
  gifts: number | null;
  givers: number | null;
  bands: BandRow[];
  byMethod: { method: string; amountKes: number }[];
  byFund: MonthlyFundRow[];
  expensesByCategory: { category: string; label: string; amountKes: number }[];
  totalSpentKes: number;
  releases: { fromFund: string; toFund: string; amountKes: number; reason: string }[];
  closingTotalKes: number;
  note: string;
}

const METHOD_GROUP: Record<string, string> = {
  mpesa_prompt: 'M-Pesa prompts',
  paybill: 'Paybill',
  cash_envelope: 'Cash in envelopes',
  cash_loose: 'Cash, loose offering',
};

/**
 * The monthly congregation report: aggregates only. Totals by fund and method, how many people gave (hidden when
 * under three), gift bands (counts under three hidden), spending by category and the fund balances. The committee
 * sees the same.
 */
export function monthlyReport(ctx: Ctx, period: string): MonthlyReport {
  need(ctx, 'report.view');
  badRequestPeriod(period);
  const prev = addMonths(period, -1);
  const num = (sql: string, ...p: (string | number)[]) =>
    get<{ n: number | null }>(ctx.db, sql, ...p)?.n ?? 0;
  const funds = listFunds(ctx.db, true);
  const byFund: MonthlyFundRow[] = funds.map((f) => {
    const given = num(
      `SELECT SUM(l.amount_kes) AS n FROM gift_lines l JOIN gifts g ON g.id = l.gift_id JOIN journal_entries e ON e.ref_type = 'gift' AND e.ref_id = g.id WHERE l.fund_id = ? AND e.period = ? AND g.is_test = 0`,
      f.id,
      period,
    );
    const givers = num(
      `SELECT COUNT(DISTINCT g.member_id) AS n FROM gift_lines l JOIN gifts g ON g.id = l.gift_id JOIN journal_entries e ON e.ref_type = 'gift' AND e.ref_id = g.id WHERE l.fund_id = ? AND e.period = ? AND g.is_test = 0 AND g.member_id IS NOT NULL`,
      f.id,
      period,
    );
    const flow = (account: string, side: 'D' | 'C') =>
      num(
        `SELECT SUM(l.amount_kes) AS n FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE l.fund_id = ? AND e.period = ? AND l.account ${account} AND l.side = ?`,
        f.id,
        period,
        side,
      );
    return {
      fundId: f.id,
      name: f.name,
      restricted: f.restricted,
      openingKes: fundBalance(ctx.db, f.id, prev),
      givenKes: given,
      givers: suppress(givers),
      spentKes: flow(`LIKE 'EXP:%'`, 'D'),
      transferredInKes: flow(`= 'TRANSFER_IN'`, 'C'),
      transferredOutKes: flow(`= 'TRANSFER_OUT'`, 'D'),
      closingKes: fundBalance(ctx.db, f.id, period),
    };
  });
  const amounts = all<{ total_kes: number }>(
    ctx.db,
    `SELECT g.total_kes FROM gifts g JOIN journal_entries e ON e.ref_type = 'gift' AND e.ref_id = g.id WHERE e.period = ? AND g.is_test = 0 AND g.method <> 'cash_loose'`,
    period,
  ).map((r) => r.total_kes);
  const givers = num(
    `SELECT COUNT(DISTINCT g.member_id) AS n FROM gifts g JOIN journal_entries e ON e.ref_type = 'gift' AND e.ref_id = g.id WHERE e.period = ? AND g.is_test = 0 AND g.member_id IS NOT NULL`,
    period,
  );
  const byMethod = all<{ method: string; n: number }>(
    ctx.db,
    `SELECT g.method, SUM(g.total_kes) AS n FROM gifts g JOIN journal_entries e ON e.ref_type = 'gift' AND e.ref_id = g.id WHERE e.period = ? AND g.is_test = 0 GROUP BY g.method ORDER BY g.method`,
    period,
  ).map((r) => ({ method: METHOD_GROUP[r.method] ?? r.method, amountKes: r.n }));
  const expenses = all<{ account: string; n: number }>(
    ctx.db,
    `SELECT l.account, SUM(l.amount_kes) AS n FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE e.period = ? AND l.account LIKE 'EXP:%' AND l.side = 'D' GROUP BY l.account ORDER BY n DESC`,
    period,
  ).map((r) => {
    const category = r.account.slice(4);
    return {
      category,
      label: CATEGORY_LABEL[category as ExpenseCategory] ?? category,
      amountKes: r.n,
    };
  });
  const releases = all<{ ff: string; tf: string; amount_kes: number; reason: string }>(
    ctx.db,
    `SELECT ff.name AS ff, tf.name AS tf, t.amount_kes, t.reason FROM transfers t
       JOIN approvals a ON a.kind = 'transfer' AND a.ref_id = t.id AND a.decision = 'approved'
       JOIN journal_entries e ON e.ref_type = 'transfer' AND e.ref_id = t.id
       JOIN funds ff ON ff.id = t.from_fund_id JOIN funds tf ON tf.id = t.to_fund_id
      WHERE e.period = ? AND t.is_release = 1`,
    period,
  ).map((r) => ({ fromFund: r.ff, toFund: r.tf, amountKes: r.amount_kes, reason: r.reason }));
  return {
    period,
    status: isClosed(ctx.db, period) ? 'closed' : 'open',
    totalGivenKes: byFund.reduce((s, f) => s + f.givenKes, 0),
    gifts: suppress(amounts.length),
    givers: suppress(givers),
    bands: bandCounts(amounts),
    byMethod,
    byFund,
    expensesByCategory: expenses,
    totalSpentKes: expenses.reduce((s, e) => s + e.amountKes, 0),
    releases,
    closingTotalKes: byFund.reduce((s, f) => s + f.closingKes, 0),
    note: 'Aggregates only. A count under three is hidden, because with one or two givers a total is a person.',
  };
}

// ---- ledgers, by what the viewer may know ----------------------------------------------------------------------------

export interface LedgerRow {
  at: number;
  period: string;
  kind: string;
  label: string;
  /** Signed: money into the fund is positive. */
  amountKes: number;
  balanceKes: number;
  /** Only for the treasurer (full number) and the auditor (masked). Never for the committee or the pastor. */
  giver?: string | null;
  receiptNo?: string | null;
  mpesaReceipt?: string | null;
  /** How many gifts a grouped row covers; null when under three. Aggregate view only. */
  gifts?: number | null;
}

export interface FundLedger {
  fund: { id: number; name: string; restricted: boolean };
  view: 'rows' | 'masked' | 'aggregate';
  openingKes: number;
  rows: LedgerRow[];
  closingKes: number;
}

interface Movement {
  at: number;
  period: string;
  kind: string;
  refType: string;
  refId: number;
  memo: string;
  signed: number;
}

function movements(ctx: Ctx, fundId: number, period: string | null): Movement[] {
  return all<{
    at: number;
    period: string;
    kind: string;
    ref_type: string;
    ref_id: number;
    memo: string;
    signed: number;
  }>(
    ctx.db,
    `SELECT e.at, e.period, e.kind, e.ref_type, e.ref_id, e.memo,
            SUM(CASE WHEN l.account IN ('MPESA','CASH','INTERFUND') THEN (CASE WHEN l.side='D' THEN l.amount_kes ELSE -l.amount_kes END) ELSE 0 END) AS signed
       FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
      WHERE l.fund_id = ? ${period ? 'AND e.period = ?' : ''}
      GROUP BY e.id ORDER BY e.at, e.id`,
    ...(period ? [fundId, period] : [fundId]),
  ).map((r) => ({
    at: r.at,
    period: r.period,
    kind: r.kind,
    refType: r.ref_type,
    refId: r.ref_id,
    memo: r.memo,
    signed: r.signed,
  }));
}

const labelFor = (m: Movement): string =>
  m.kind === 'gift'
    ? `Gift (${METHOD_GROUP[m.memo] ?? m.memo})`
    : m.kind === 'expense'
      ? `Expense: ${CATEGORY_LABEL[m.memo as ExpenseCategory] ?? m.memo}`
      : m.kind === 'release'
        ? 'Release of restriction (approved transfer)'
        : 'Transfer between funds (approved)';

/**
 * A fund's ledger. Three views, chosen by what the viewer is allowed to know:
 *  - `rows` (treasurer): every entry, with the giver's member number and receipt;
 *  - `masked` (auditor): every entry, the giver shown only as a masked identifier;
 *  - `aggregate` (committee, pastor): spending and transfers one by one, and gifts only as a total per month and method.
 */
export function fundLedger(ctx: Ctx, fundId: number, period: string | null): FundLedger {
  need(ctx, 'fund.view');
  if (period) badRequestPeriod(period);
  const fund = getFund(ctx.db, fundId);
  const opening = period ? fundBalance(ctx.db, fundId, addMonths(period, -1)) : 0;
  const view: FundLedger['view'] = hasPermission(ctx, 'ledger.rows')
    ? 'rows'
    : hasPermission(ctx, 'ledger.masked')
      ? 'masked'
      : 'aggregate';
  const ms = movements(ctx, fundId, period);
  let balance = opening;
  let rows: LedgerRow[];
  if (view === 'aggregate') {
    // Gifts are grouped by month and method before anything is returned: a single prompt on a quiet Tuesday is never a row.
    const groups = new Map<string, LedgerRow & { n: number }>();
    const out: (LedgerRow & { n: number })[] = [];
    for (const m of ms) {
      if (m.kind === 'gift') {
        const key = `${m.period}|${m.memo}`;
        const g = groups.get(key);
        if (g) {
          g.amountKes += m.signed;
          g.n += 1;
        } else {
          const row = {
            at: m.at,
            period: m.period,
            kind: 'gifts',
            label: `Gifts received: ${METHOD_GROUP[m.memo] ?? m.memo}, ${m.period}`,
            amountKes: m.signed,
            balanceKes: 0,
            n: 1,
          };
          groups.set(key, row);
          out.push(row);
        }
      } else
        out.push({
          at: m.at,
          period: m.period,
          kind: m.kind,
          label: labelFor(m),
          amountKes: m.signed,
          balanceKes: 0,
          n: 1,
        });
    }
    rows = out.map(({ n, ...r }) => ({
      ...r,
      ...(r.kind === 'gifts' ? { gifts: suppress(n) } : {}),
    }));
    for (const r of rows) r.balanceKes = balance += r.amountKes;
  } else {
    rows = ms.map((m) => {
      balance += m.signed;
      const base: LedgerRow = {
        at: m.at,
        period: m.period,
        kind: m.kind,
        label: labelFor(m),
        amountKes: m.signed,
        balanceKes: balance,
      };
      if (m.refType !== 'gift') return base;
      const g = get<{
        member_id: number | null;
        mpesa_receipt: string | null;
        series: string | null;
        no: number | null;
      }>(
        ctx.db,
        `SELECT g.member_id, g.mpesa_receipt, r.series, r.no FROM gifts g LEFT JOIN receipts r ON r.gift_id = g.id WHERE g.id = ?`,
        m.refId,
      );
      const memberRef =
        g?.member_id === null || g?.member_id === undefined
          ? null
          : view === 'rows'
            ? formatMemberNo(g.member_id)
            : maskMemberNo(g.member_id);
      return {
        ...base,
        giver: memberRef,
        receiptNo: g?.series && g.no ? `${g.series}-${String(g.no).padStart(6, '0')}` : null,
        mpesaReceipt: g?.mpesa_receipt ?? null,
      };
    });
  }
  return {
    fund: { id: fund.id, name: fund.name, restricted: fund.restricted },
    view,
    openingKes: opening,
    rows,
    closingKes: balance,
  };
}

export interface Overview {
  today: string;
  period: string;
  givenThisMonthKes: number;
  funds: FundBalanceView[];
  totalHeldKes: number;
  restrictedHeldKes: number;
}

export function overview(ctx: Ctx): Overview {
  need(ctx, 'overview.view');
  const today = nairobiDate(ctx.now());
  const period = periodOf(today);
  const funds = fundBalances(ctx);
  const given =
    get<{ n: number | null }>(
      ctx.db,
      `SELECT SUM(l.amount_kes) AS n FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE e.period = ? AND l.account = 'GIVING' AND l.side = 'C'`,
      period,
    )?.n ?? 0;
  return {
    today,
    period,
    givenThisMonthKes: given,
    funds,
    totalHeldKes: funds.reduce((s, f) => s + f.balanceKes, 0),
    restrictedHeldKes: funds.filter((f) => f.restricted).reduce((s, f) => s + f.balanceKes, 0),
  };
}

export interface AuditRow {
  at: number;
  actorName: string;
  actorRole: string;
  action: string;
  entity: string;
  entityId: string;
  detail: Record<string, unknown>;
}

export function auditLog(ctx: Ctx, limit = 200): AuditRow[] {
  need(ctx, 'audit.view');
  return all<{
    at: number;
    actor_name: string;
    actor_role: string;
    action: string;
    entity: string;
    entity_id: string;
    detail: string;
  }>(
    ctx.db,
    'SELECT at, actor_name, actor_role, action, entity, entity_id, detail FROM audit_log ORDER BY id DESC LIMIT ?',
    Math.min(Math.max(limit, 1), 500),
  ).map((r) => ({
    at: r.at,
    actorName: r.actor_name,
    actorRole: r.actor_role,
    action: r.action,
    entity: r.entity,
    entityId: r.entity_id,
    detail: JSON.parse(r.detail) as Record<string, unknown>,
  }));
}
