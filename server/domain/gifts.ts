import { isPositiveKes, MAX_KES } from '../../shared/money.ts';
import { periodOf } from '../../shared/time.ts';
import { all, get, insert, tx } from '../db/core.ts';
import { unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { post } from './journal.ts';
import { assertOpen, bookingPeriod } from './periods.ts';

export type GiftMethod =
  'mpesa_prompt' | 'paybill' | 'cash_envelope' | 'cash_loose' | 'sandbox_test';

export interface GiftLineInput {
  fundId: number;
  amountKes: number;
}

export interface RecordGiftInput {
  memberId: number | null;
  method: GiftMethod;
  /** Unique per real-world gift: the same value never records twice. */
  sourceRef: string;
  mpesaReceipt?: string | null;
  payerMasked?: string | null;
  attribution?: string;
  receivedAt: number;
  /** Nairobi date the gift belongs to (the service date for a count, the payment date for M-Pesa). */
  givenOn: string;
  lines: GiftLineInput[];
  countId?: number;
  importId?: number;
  note?: string;
  /** A loose offering has no giver, so it gets no receipt. */
  issueReceipt: boolean;
  /** An automatic arrival for a closed month is booked in the current month instead of refused. */
  bookForward: boolean;
}

export interface GiftResult {
  giftId: number;
  receiptNo: string | null;
  replayed: boolean;
  late: boolean;
}

export const receiptLabel = (series: string, no: number): string =>
  `${series}-${String(no).padStart(6, '0')}`;

const ACCOUNT_FOR: Record<Exclude<GiftMethod, 'sandbox_test'>, 'MPESA' | 'CASH'> = {
  mpesa_prompt: 'MPESA',
  paybill: 'MPESA',
  cash_envelope: 'CASH',
  cash_loose: 'CASH',
};

function existing(ctx: Ctx, giftId: number): GiftResult {
  const r = get<{ series: string; no: number }>(
    ctx.db,
    'SELECT series, no FROM receipts WHERE gift_id = ?',
    giftId,
  );
  const g = get<{ late_after_close: number }>(
    ctx.db,
    'SELECT late_after_close FROM gifts WHERE id = ?',
    giftId,
  );
  return {
    giftId,
    receiptNo: r ? receiptLabel(r.series, r.no) : null,
    replayed: true,
    late: g?.late_after_close === 1,
  };
}

/**
 * Record money that has really arrived. Idempotent: the same `sourceRef` (or the same M-Pesa receipt) returns the
 * first result and changes nothing. A sandbox test gift gets a receipt in its own series (T) and never touches a fund,
 * a statement or the journal. Everything below happens in one transaction.
 */
export function recordGift(ctx: Ctx, input: RecordGiftInput): GiftResult {
  return tx(ctx.db, () => {
    const byRef = get<{ id: number }>(
      ctx.db,
      'SELECT id FROM gifts WHERE source_ref = ?',
      input.sourceRef,
    );
    if (byRef) return existing(ctx, byRef.id);
    const isTest = input.method === 'sandbox_test';
    if (input.mpesaReceipt && !isTest) {
      const byReceipt = get<{ id: number }>(
        ctx.db,
        'SELECT id FROM gifts WHERE mpesa_receipt = ? AND is_test = 0',
        input.mpesaReceipt,
      );
      if (byReceipt) return existing(ctx, byReceipt.id);
    }
    if (input.lines.length === 0 || input.lines.length > 12)
      throw unprocessable('A gift goes to between one and twelve funds.', 'lines');
    const seen = new Set<number>();
    let total = 0;
    for (const l of input.lines) {
      if (!isPositiveKes(l.amountKes))
        throw unprocessable(
          'Every amount is a whole number of shillings, more than zero.',
          'lines',
        );
      if (seen.has(l.fundId)) throw unprocessable('Each fund can appear once in a gift.', 'lines');
      seen.add(l.fundId);
      const fund = get<{ active: number }>(
        ctx.db,
        'SELECT active FROM funds WHERE id = ?',
        l.fundId,
      );
      if (!fund) throw unprocessable('That fund does not exist.', 'lines');
      if (fund.active !== 1) throw unprocessable('That fund is not taking gifts.', 'lines');
      total += l.amountKes;
    }
    if (total > MAX_KES) throw unprocessable('That total is too large.', 'lines');

    let period: string;
    let late = false;
    if (isTest) period = periodOf(input.givenOn);
    else if (input.bookForward) ({ period, late } = bookingPeriod(ctx, input.givenOn));
    else {
      period = periodOf(input.givenOn);
      assertOpen(ctx.db, period);
    }

    const giftId = insert(
      ctx.db,
      `INSERT INTO gifts (member_id, method, is_test, total_kes, source_ref, mpesa_receipt, payer_masked, attribution, received_at, given_on, period, late_after_close, count_id, import_id, recorded_by, note)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      input.memberId,
      input.method,
      isTest ? 1 : 0,
      total,
      input.sourceRef,
      input.mpesaReceipt ?? null,
      input.payerMasked ?? null,
      input.attribution ?? '',
      input.receivedAt,
      input.givenOn,
      period,
      late ? 1 : 0,
      input.countId ?? null,
      input.importId ?? null,
      ctx.actor.id,
      input.note ?? '',
    );
    for (const l of input.lines)
      insert(
        ctx.db,
        'INSERT INTO gift_lines (gift_id, fund_id, amount_kes) VALUES (?,?,?)',
        giftId,
        l.fundId,
        l.amountKes,
      );

    let receiptNo: string | null = null;
    if (input.issueReceipt) {
      const series = isTest ? 'T' : 'R';
      const no =
        (get<{ n: number | null }>(
          ctx.db,
          'SELECT MAX(no) AS n FROM receipts WHERE series = ?',
          series,
        )?.n ?? 0) + 1;
      insert(
        ctx.db,
        'INSERT INTO receipts (series, no, gift_id, total_kes, issued_at) VALUES (?,?,?,?,?)',
        series,
        no,
        giftId,
        total,
        ctx.now(),
      );
      receiptNo = receiptLabel(series, no);
    }
    if (!isTest) {
      const asset = ACCOUNT_FOR[input.method as Exclude<GiftMethod, 'sandbox_test'>];
      post(ctx, {
        kind: 'gift',
        refType: 'gift',
        refId: giftId,
        period,
        memo: input.method,
        lines: input.lines.flatMap((l) => [
          { fundId: l.fundId, account: asset, side: 'D' as const, amount: l.amountKes },
          { fundId: l.fundId, account: 'GIVING', side: 'C' as const, amount: l.amountKes },
        ]),
      });
    }
    audit(ctx, isTest ? 'gift.test' : 'gift.record', 'gift', giftId, {
      total,
      method: input.method,
      funds: input.lines.length,
      late,
      identified: input.memberId !== null,
    });
    return { giftId, receiptNo, replayed: false, late };
  });
}

/** The gift's lines, for receipts. No member information. */
export const giftLines = (
  ctx: Ctx,
  giftId: number,
): { fundId: number; fundName: string; amountKes: number }[] =>
  all(
    ctx.db,
    `SELECT gl.fund_id AS fundId, f.name AS fundName, gl.amount_kes AS amountKes
       FROM gift_lines gl JOIN funds f ON f.id = gl.fund_id WHERE gl.gift_id = ? ORDER BY f.sort, f.id`,
    giftId,
  );
