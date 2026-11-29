import {
  addDays,
  addMonths,
  formatDate,
  formatPeriod,
  lastOfPeriod,
  nairobiDate,
  periodOf,
  weekdayIndex,
} from '../../shared/time.ts';
import { all, get, insert, run, tx } from '../db/core.ts';
import { conflict, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import { loadCount } from './counts.ts';
import type { Ctx } from './context.ts';
import { badRequestPeriod } from './helpers.ts';
import { need } from './guard.ts';
import { pendingRequestsIn } from './giftRequests.ts';
import { isClosed } from './periods.ts';

export interface Blocker {
  kind: 'not_ended' | 'count' | 'expense' | 'transfer' | 'exception' | 'payment';
  text: string;
  link: string;
}

/** Why a month cannot be closed yet. A stuck count (five rounds, no agreement) is reported but does not block: nothing was posted for it. */
export function closeBlockers(
  ctx: Ctx,
  period: string,
): { blockers: Blocker[]; warnings: string[] } {
  const blockers: Blocker[] = [];
  const warnings: string[] = [];
  const current = periodOf(nairobiDate(ctx.now()));
  if (period >= current)
    blockers.push({
      kind: 'not_ended',
      text: `${formatPeriod(period)} has not ended yet. A month can be closed after its last day.`,
      link: '',
    });
  for (const c of all<{ id: number; service_date: string }>(
    ctx.db,
    'SELECT id, service_date FROM counts WHERE period = ? ORDER BY service_date',
    period,
  )) {
    const { state } = loadCount(ctx.db, c.id);
    if (state.status === 'signed') continue;
    if (state.status === 'stuck')
      warnings.push(
        `The count for ${c.service_date} never agreed and nothing was posted for it. Its review notes stay on record.`,
      );
    else
      blockers.push({
        kind: 'count',
        text: `The count for ${c.service_date} is not signed yet.`,
        link: `/count/${c.id}`,
      });
  }
  // A service day with no count at all is not a blocker (there may have been no service), but the treasurer is told.
  const today = nairobiDate(ctx.now());
  const last = lastOfPeriod(period) < today ? lastOfPeriod(period) : today;
  for (const svc of all<{ id: number; name: string; weekday: number }>(
    ctx.db,
    'SELECT id, name, weekday FROM service_days WHERE active = 1',
  )) {
    for (let d = `${period}-01`; d <= last; d = addDays(d, 1)) {
      if (weekdayIndex(d) !== (svc.weekday + 6) % 7) continue;
      if (
        !get(ctx.db, 'SELECT id FROM counts WHERE service_id = ? AND service_date = ?', svc.id, d)
      )
        warnings.push(
          `No count was recorded for ${svc.name}, ${formatDate(d)}. If cash was given, count it before closing; if there was no service, you can ignore this.`,
        );
    }
  }
  for (const e of all<{ id: number; payee: string }>(
    ctx.db,
    `SELECT e.id, e.payee FROM expenses e WHERE e.period = ? AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.kind = 'expense' AND a.ref_id = e.id)`,
    period,
  ))
    blockers.push({
      kind: 'expense',
      text: `An expense to ${e.payee} has not been decided.`,
      link: '/approvals',
    });
  for (const t of all<{ id: number }>(
    ctx.db,
    `SELECT t.id FROM transfers t WHERE t.period = ? AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.kind = 'transfer' AND a.ref_id = t.id)`,
    period,
  ))
    blockers.push({
      kind: 'transfer',
      text: `A transfer between funds (number ${t.id}) has not been decided.`,
      link: '/approvals',
    });
  const open =
    get<{ n: number }>(
      ctx.db,
      `SELECT COUNT(*) AS n FROM exceptions WHERE period = ? AND status = 'open'`,
      period,
    )?.n ?? 0;
  if (open > 0)
    blockers.push({
      kind: 'exception',
      text: `${open} payment${open === 1 ? '' : 's'} on the exceptions list for this month ${open === 1 ? 'is' : 'are'} not placed yet.`,
      link: '/paybill',
    });
  const pending = pendingRequestsIn(ctx.db, period);
  if (pending > 0)
    blockers.push({
      kind: 'payment',
      text: `${pending} gift${pending === 1 ? ' is' : 's are'} still waiting for M-Pesa to answer.`,
      link: '',
    });
  return { blockers, warnings };
}

export interface PeriodView {
  period: string;
  status: 'open' | 'closed';
  blockers: Blocker[];
  warnings: string[];
  canClose: boolean;
  /** Only the latest closed month can be reopened, so opening balances never change under a later closed month. */
  canReopen: boolean;
  events: { action: string; reason: string; at: number; byName: string | null }[];
}

export function listPeriods(ctx: Ctx): PeriodView[] {
  need(ctx, 'period.view');
  const current = periodOf(nairobiDate(ctx.now()));
  const seen = new Set<string>([current, addMonths(current, -1)]);
  for (const t of ['gifts', 'journal_entries', 'counts', 'periods'] as const)
    for (const r of all<{ period: string }>(ctx.db, `SELECT DISTINCT period FROM ${t}`))
      seen.add(r.period);
  const latestClosed =
    get<{ period: string }>(
      ctx.db,
      `SELECT MAX(period) AS period FROM periods WHERE status = 'closed'`,
    )?.period ?? null;
  return [...seen]
    .sort()
    .reverse()
    .slice(0, 14)
    .map((period) => {
      const closed = isClosed(ctx.db, period);
      const b = closed ? { blockers: [], warnings: [] } : closeBlockers(ctx, period);
      return {
        period,
        status: closed ? 'closed' : 'open',
        blockers: b.blockers,
        warnings: b.warnings,
        canClose: !closed && b.blockers.length === 0,
        canReopen: closed && period === latestClosed,
        events: all<{ action: string; reason: string; at: number; name: string | null }>(
          ctx.db,
          'SELECT e.action, e.reason, e.at, u.name FROM period_events e LEFT JOIN users u ON u.id = e.by_user WHERE e.period = ? ORDER BY e.id DESC',
          period,
        ).map((e) => ({ action: e.action, reason: e.reason, at: e.at, byName: e.name })),
      };
    });
}

export function closePeriod(ctx: Ctx, period: string): void {
  need(ctx, 'period.close');
  badRequestPeriod(period);
  tx(ctx.db, () => {
    if (isClosed(ctx.db, period))
      throw conflict(`${formatPeriod(period)} is already closed.`, 'already_closed');
    const { blockers } = closeBlockers(ctx, period);
    if (blockers.length > 0)
      throw conflict(
        `${formatPeriod(period)} cannot be closed yet: ${blockers[0]?.text}`,
        'close_blocked',
      );
    run(
      ctx.db,
      `INSERT INTO periods (period, status, changed_at, changed_by) VALUES (?, 'closed', ?, ?) ON CONFLICT(period) DO UPDATE SET status = 'closed', changed_at = excluded.changed_at, changed_by = excluded.changed_by`,
      period,
      ctx.now(),
      ctx.actor.id,
    );
    insert(
      ctx.db,
      `INSERT INTO period_events (period, action, reason, at, by_user) VALUES (?, 'close', '', ?, ?)`,
      period,
      ctx.now(),
      ctx.actor.id,
    );
    audit(ctx, 'period.close', 'period', period);
  });
}

export function reopenPeriod(ctx: Ctx, period: string, reason: string): void {
  need(ctx, 'period.reopen');
  badRequestPeriod(period);
  if (reason.trim().length < 10)
    throw unprocessable(
      'Give a reason of at least 10 characters. It goes in the audit log.',
      'reason',
    );
  tx(ctx.db, () => {
    if (!isClosed(ctx.db, period))
      throw conflict(`${formatPeriod(period)} is not closed.`, 'not_closed');
    const latest = get<{ period: string }>(
      ctx.db,
      `SELECT MAX(period) AS period FROM periods WHERE status = 'closed'`,
    )?.period;
    if (latest !== period)
      throw conflict(
        `Only the latest closed month (${latest ? formatPeriod(latest) : 'none'}) can be reopened.`,
        'not_latest',
      );
    run(
      ctx.db,
      `UPDATE periods SET status = 'open', changed_at = ?, changed_by = ? WHERE period = ?`,
      ctx.now(),
      ctx.actor.id,
      period,
    );
    insert(
      ctx.db,
      `INSERT INTO period_events (period, action, reason, at, by_user) VALUES (?, 'reopen', ?, ?, ?)`,
      period,
      reason.trim().slice(0, 300),
      ctx.now(),
      ctx.actor.id,
    );
    audit(ctx, 'period.reopen', 'period', period, { reason: reason.trim().slice(0, 100) });
  });
}
