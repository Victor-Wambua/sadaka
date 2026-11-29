import { get } from '../db/core.ts';
import { listCounts } from './counts.ts';
import type { Ctx } from './context.ts';
import { listPeriods } from './close.ts';
import { hasPermission } from './guard.ts';
import { exceptionSummary } from './paybill.ts';

export interface AttentionItem {
  id: string;
  text: string;
  link: string;
}

/** What needs this person next. Counts and totals only: nothing here names a giver. */
export function attention(ctx: Ctx): AttentionItem[] {
  const items: AttentionItem[] = [];
  const me = ctx.actor.id;
  if (hasPermission(ctx, 'count.view')) {
    const open = listCounts(ctx).filter((c) => c.status !== 'signed' && c.status !== 'stuck');
    for (const c of open.slice(0, 3)) {
      const mine =
        ctx.actor.role === 'counter'
          ? c.status === 'agreed'
            ? c.youSigned
              ? 'You signed. Waiting for the other counter.'
              : 'Both counts agree. Sign it.'
            : c.youEntered
              ? 'You entered your count. Waiting for the other counter.'
              : 'Enter your count.'
          : `Status: ${c.status.replace('_', ' ')}.`;
      items.push({
        id: `count-${c.id}`,
        text: `${c.serviceName}, ${c.serviceDate}: ${mine}`,
        link: `/count/${c.id}`,
      });
    }
  }
  if (hasPermission(ctx, 'exception.view')) {
    const ex = exceptionSummary(ctx);
    if (ex.open > 0)
      items.push({
        id: 'exceptions',
        text: `${ex.open} payment${ex.open === 1 ? '' : 's'} on the paybill exceptions list to place.`,
        link: '/paybill',
      });
  }
  if (hasPermission(ctx, 'expense.decide') || hasPermission(ctx, 'transfer.decide')) {
    const e =
      get<{ n: number }>(
        ctx.db,
        `SELECT COUNT(*) AS n FROM expenses e WHERE e.proposed_by <> ? AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.kind = 'expense' AND a.ref_id = e.id)`,
        me ?? 0,
      )?.n ?? 0;
    const t = hasPermission(ctx, 'transfer.decide')
      ? (get<{ n: number }>(
          ctx.db,
          `SELECT COUNT(*) AS n FROM transfers t WHERE t.proposed_by <> ? AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.kind = 'transfer' AND a.ref_id = t.id)`,
          me ?? 0,
        )?.n ?? 0)
      : 0;
    if (e + t > 0)
      items.push({
        id: 'approvals',
        text: `${e + t} proposal${e + t === 1 ? '' : 's'} waiting for your decision.`,
        link: '/approvals',
      });
  }
  if (hasPermission(ctx, 'period.close')) {
    const ready = listPeriods(ctx).find((p) => p.canClose);
    if (ready)
      items.push({ id: 'close', text: `${ready.period} is ready to close.`, link: '/months' });
  }
  return items;
}
