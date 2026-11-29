import { nairobiDate, periodOf } from '../../shared/time.ts';
import { get } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { conflict } from '../lib/errors.ts';
import type { Ctx } from './context.ts';

export const isClosed = (db: Db, period: string): boolean =>
  get<{ status: string }>(db, 'SELECT status FROM periods WHERE period = ?', period)?.status ===
  'closed';

export interface Booking {
  period: string;
  /** True when the event belongs to a month that is closed, so it was booked in the current month instead. */
  late: boolean;
}

/**
 * The month an automatic arrival (a gateway success, a paybill line) is booked in. Its own month if that is open;
 * otherwise the current month, flagged late, so a closed month's figures never change. If the current month is
 * closed too, nothing can be booked until someone reopens it.
 */
export function bookingPeriod(ctx: Ctx, eventDate: string): Booking {
  const own = periodOf(eventDate);
  if (!isClosed(ctx.db, own)) return { period: own, late: false };
  const current = periodOf(nairobiDate(ctx.now()));
  if (isClosed(ctx.db, current))
    throw conflict(
      'The current month is closed too. The committee has to reopen it before this can be recorded.',
      'period_closed',
    );
  return { period: current, late: true };
}

/** For a person's own action (an expense, a count): the month must be open; there is no booking forward. */
export function assertOpen(db: Db, period: string): void {
  if (isClosed(db, period))
    throw conflict(
      `${period} is closed. Date it in an open month, or ask the committee to reopen ${period}.`,
      'period_closed',
    );
}
