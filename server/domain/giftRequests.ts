import {
  ATTRIBUTION_COPY,
  resolveAttribution,
  type AttributionReason,
} from '../../shared/attribution.ts';
import {
  describeFlags,
  MOCK_GATEWAY_CAP_KES,
  reviewAdvice,
  SANDBOX_CHARGE_KES,
  type GatewayPayment,
  type GatewayStatus,
  type ProviderId,
} from '../../shared/gateway.ts';
import { formatKes, isPositiveKes } from '../../shared/money.ts';
import { parseMemberNo } from '../../shared/memberNo.ts';
import { maskPhone, normalisePhone } from '../../shared/phone.ts';
import { nairobiDate, periodOf } from '../../shared/time.ts';
import { get, insert, run, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { GatewayError, type Gateway } from '../gateway/client.ts';
import { SCENARIOS } from '../gateway/simulator.ts';
import { shortId } from '../lib/crypto.ts';
import { conflict, notFound, tooMany, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { receiptLabel, recordGift, type GiftLineInput } from './gifts.ts';
import { memberRefs, phoneHashOf } from './members.ts';
import { assertOpen as assertThrottleOpen, GLOBAL_LIMIT, recordFailure } from './throttle.ts';

export type Gateways = Partial<Record<ProviderId, Gateway>>;
export type RequestStatus = 'creating' | GatewayStatus;

interface RequestRow {
  id: string;
  lines: string;
  total_kes: number;
  provider: ProviderId;
  idem_key: string;
  gateway_payment_id: string | null;
  status: RequestStatus;
  flags: string;
  result_desc: string;
  receipt: string | null;
  gift_id: number | null;
  phone_masked: string | null;
  phone_hash: string | null;
  serial_claim: number | null;
  record_to_me: number;
  attribution: string;
  started_period: string;
  created_at: number;
  updated_at: number;
  expires_at: number;
  last_polled_at: number;
}

export interface GiftRequestView {
  id: string;
  provider: ProviderId;
  /** What the giver asked to give, and what the gateway was asked to charge (KES 1 for the sandbox). */
  totalKes: number;
  chargedKes: number;
  lines: { fundId: number; fundName: string; amountKes: number }[];
  status: RequestStatus;
  phoneMasked: string | null;
  flags: string[];
  message: string;
  receiptNo: string | null;
  mpesaReceipt: string | null;
  /** Only once the gift is recorded: whether it went to a giving record. */
  attributionNote: string | null;
  recordedLate: boolean;
  givenOn: string;
  expiresAt: number;
  isTest: boolean;
  needsPerson: boolean;
  retryAfterSeconds?: number;
}

export const LATE_WATCH_MS = 45_000;
const MIN_POLL_GAP_MS = 800;
const MAX_IN_FLIGHT = 25;
const MAX_IN_FLIGHT_PER_PHONE = 2;
const REQUEST_LIFETIME_MS = 150_000;

const FAIL_COPY: Record<'failed' | 'cancelled' | 'timed_out', string> = {
  failed: 'M-Pesa did not complete this gift, so nothing was charged. You can try again.',
  cancelled: 'The prompt was cancelled on the phone, so nothing was charged. You can try again.',
  timed_out:
    'No answer came before the deadline, so nothing was recorded. If money left your M-Pesa, keep the M-Pesa message and tell the treasurer; do not give twice.',
};

const chargeFor = (provider: ProviderId, total: number): number =>
  provider === 'sandbox' ? SANDBOX_CHARGE_KES : total;
const sourceRefFor = (provider: ProviderId, gatewayId: string): string =>
  `gw:${provider}:${gatewayId}`;
const rowById = (db: Db, id: string): RequestRow | undefined =>
  get<RequestRow>(db, 'SELECT * FROM gift_requests WHERE id = ?', id);

function messageFor(r: RequestRow, flags: string[]): string {
  switch (r.status) {
    case 'creating':
      return 'Sending the request. If this stays here, press Try again: you will not be charged twice.';
    case 'pending':
      return 'Check your phone for the M-Pesa prompt and enter your PIN. After you approve, we confirm it with M-Pesa. That can take up to 30 seconds, and nothing is marked as given until then.';
    case 'succeeded':
      return r.provider === 'sandbox'
        ? 'The KES 1 test succeeded. It is kept out of every fund and every statement.'
        : 'Thank you. Your gift has been recorded.';
    case 'needs_review':
      return `The treasurer needs to look at this. ${reviewAdvice(flags).why} Nothing has been recorded yet, so please do not give again.`;
    default:
      return FAIL_COPY[r.status];
  }
}

function view(
  ctx: Ctx,
  r: RequestRow,
  extra: { retryAfterSeconds?: number } = {},
): GiftRequestView {
  const flags = JSON.parse(r.flags) as string[];
  const lines = (JSON.parse(r.lines) as GiftLineInput[]).map((l) => ({
    fundId: l.fundId,
    fundName:
      get<{ name: string }>(ctx.db, 'SELECT name FROM funds WHERE id = ?', l.fundId)?.name ?? '',
    amountKes: l.amountKes,
  }));
  const gift =
    r.gift_id === null
      ? null
      : get<{ mpesa_receipt: string | null; late_after_close: number; given_on: string }>(
          ctx.db,
          'SELECT mpesa_receipt, late_after_close, given_on FROM gifts WHERE id = ?',
          r.gift_id,
        );
  const rc =
    r.gift_id === null
      ? null
      : get<{ series: string; no: number }>(
          ctx.db,
          'SELECT series, no FROM receipts WHERE gift_id = ?',
          r.gift_id,
        );
  return {
    id: r.id,
    provider: r.provider,
    totalKes: r.total_kes,
    chargedKes: chargeFor(r.provider, r.total_kes),
    lines,
    status: r.status,
    phoneMasked: r.phone_masked,
    flags,
    message:
      messageFor(r, flags) +
      (describeFlags(flags).length && r.status !== 'needs_review'
        ? ` ${describeFlags(flags).join(' ')}`
        : ''),
    receiptNo: rc ? receiptLabel(rc.series, rc.no) : null,
    mpesaReceipt: gift?.mpesa_receipt ?? r.receipt,
    attributionNote:
      r.status === 'succeeded' && r.provider !== 'sandbox' && r.attribution
        ? ATTRIBUTION_COPY[r.attribution as AttributionReason]
        : null,
    recordedLate: gift?.late_after_close === 1,
    givenOn: gift?.given_on ?? nairobiDate(r.created_at),
    expiresAt: r.expires_at,
    isTest: r.provider === 'sandbox',
    needsPerson: r.status === 'needs_review',
    ...extra,
  };
}

export interface CreateInput {
  lines: GiftLineInput[];
  phone: string;
  /** What the giver typed in the member number box, or an empty string. */
  memberNo: string;
  recordToMe: boolean;
  provider: ProviderId;
  scenario?: string;
  idempotencyKey: string;
  sandboxAcknowledged?: boolean;
}

/**
 * Start a gift by prompt. The request row, with its idempotency key, is written and committed BEFORE the gateway is
 * called, so a reload, a double tap or a dropped connection can only ever retry the same gift, never create a
 * second one. Nothing is recorded as given here: only `apply`, and only when the gateway itself says `succeeded`. The
 * reference sent to the gateway is a random id such as G7K2M9XQ4P: never a name, a member number or a fund.
 */
export async function createGiftRequest(
  ctx: Ctx,
  gateways: Gateways,
  opts: { allowScenarios: boolean; phoneKey: string },
  input: CreateInput,
): Promise<GiftRequestView> {
  const gw = gateways[input.provider];
  if (!gw) throw unprocessable('That way of giving is not available here.', 'provider');

  const existing = get<RequestRow>(
    ctx.db,
    'SELECT * FROM gift_requests WHERE idem_key = ?',
    input.idempotencyKey,
  );
  let row: RequestRow;
  const phone = normalisePhone(input.phone);
  if (existing) {
    if (
      existing.total_kes !== input.lines.reduce((s, l) => s + l.amountKes, 0) ||
      existing.provider !== input.provider
    )
      throw conflict(
        'That Idempotency-Key was already used for a different gift.',
        'idempotency_conflict',
      );
    row = existing;
    if (row.status !== 'creating') return view(ctx, row);
  } else {
    if (!phone) throw unprocessable('Enter a Safaricom number like 0712 345 678.', 'phone');
    const total = validateLines(ctx.db, input.lines);
    if (input.provider === 'sandbox' && input.sandboxAcknowledged !== true)
      throw unprocessable(
        'Tick the box to confirm you understand this sends a real prompt.',
        'sandboxAcknowledged',
        'acknowledgement_required',
      );
    if (
      input.scenario !== undefined &&
      (!opts.allowScenarios ||
        input.provider === 'sandbox' ||
        !(SCENARIOS as readonly string[]).includes(input.scenario))
    )
      throw unprocessable('That test outcome is not available.', 'scenario');
    if (input.provider === 'gateway' && total > MOCK_GATEWAY_CAP_KES)
      throw unprocessable(
        `The mock gateway accepts up to ${formatKes(MOCK_GATEWAY_CAP_KES)} a gift. Use the in-browser simulator for a larger amount, or give part now and the rest later.`,
        'lines',
        'over_cap',
      );
    let serial: number | null = null;
    if (input.memberNo.trim() !== '') {
      const p = parseMemberNo(input.memberNo);
      if (!p.ok)
        throw unprocessable(
          p.reason === 'check'
            ? 'That member number has a typing mistake: its last digit does not fit. Check it and try again.'
            : 'A member number looks like M-0042-2. Leave it empty to give without one.',
          'memberNo',
        );
      serial = p.serial;
    }
    const phoneHash = await phoneHashOf(opts.phoneKey, phone);
    const now = ctx.now();
    // Public routes are throttled against flooding the gateway with prompts.
    const inFlight =
      get<{ n: number }>(
        ctx.db,
        `SELECT COUNT(*) AS n FROM gift_requests WHERE status IN ('creating','pending')`,
      )?.n ?? 0;
    if (inFlight >= MAX_IN_FLIGHT)
      throw tooMany(
        'Many gifts are waiting for an answer right now. Wait a minute and try again.',
        60,
      );
    const mine =
      get<{ n: number }>(
        ctx.db,
        `SELECT COUNT(*) AS n FROM gift_requests WHERE status IN ('creating','pending') AND phone_hash = ?`,
        phoneHash,
      )?.n ?? 0;
    if (mine >= MAX_IN_FLIGHT_PER_PHONE)
      throw conflict(
        'A gift from this phone is already waiting for an answer. Wait for it to finish first.',
        'request_in_flight',
      );
    assertThrottleOpen(ctx.db, now, 'gift:global');
    recordFailure(ctx.db, now, 'gift:global', { ...GLOBAL_LIMIT, limit: 120 });
    const created = nairobiDate(now);
    let id = '';
    let raced = undefined as RequestRow | undefined;
    tx(ctx.db, () => {
      // Two requests with the same key can both get past the check above (it awaits the phone hash). Only one inserts.
      raced = get<RequestRow>(
        ctx.db,
        'SELECT * FROM gift_requests WHERE idem_key = ?',
        input.idempotencyKey,
      );
      if (raced) return;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        id = `G${shortId(9)}`;
        if (!rowById(ctx.db, id)) break;
      }
      insert(
        ctx.db,
        `INSERT INTO gift_requests (id, lines, total_kes, provider, idem_key, status, phone_masked, phone_hash, serial_claim, record_to_me, started_period, created_at, updated_at, expires_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id,
        JSON.stringify(input.lines.map((l) => ({ fundId: l.fundId, amountKes: l.amountKes }))),
        total,
        input.provider,
        input.idempotencyKey,
        'creating',
        maskPhone(phone),
        phoneHash,
        serial,
        input.recordToMe ? 1 : 0,
        periodOf(created),
        now,
        now,
        now + REQUEST_LIFETIME_MS,
      );
      audit(ctx, 'gift.request', 'gift_request', id, {
        total,
        provider: input.provider,
        funds: input.lines.length,
      });
    });
    if (raced) return view(ctx, raced);
    row = rowById(ctx.db, id) as RequestRow;
    return send(ctx, gw, row, phone, input.scenario);
  }
  if (!phone) throw unprocessable('Enter the number again to retry.', 'phone');
  return send(ctx, gw, row, phone, input.scenario);
}

/** Whole-shilling lines to active funds; returns the total. */
function validateLines(db: Db, lines: GiftLineInput[]): number {
  if (lines.length === 0 || lines.length > 6)
    throw unprocessable('Choose between one and six funds.', 'lines');
  const seen = new Set<number>();
  let total = 0;
  for (const l of lines) {
    if (!isPositiveKes(l.amountKes))
      throw unprocessable(
        'Enter a whole number of shillings for each fund, without cents.',
        'lines',
      );
    if (seen.has(l.fundId)) throw unprocessable('Each fund can appear once.', 'lines');
    seen.add(l.fundId);
    if (!get(db, 'SELECT id FROM funds WHERE id = ? AND active = 1', l.fundId))
      throw unprocessable('Choose a fund from the list.', 'lines');
    total += l.amountKes;
  }
  if (total > 150_000) throw unprocessable('The most one gift can be is KES 150,000.', 'lines');
  return total;
}

async function send(
  ctx: Ctx,
  gw: Gateway,
  row: RequestRow,
  phone: string,
  scenario: string | undefined,
): Promise<GiftRequestView> {
  try {
    const { payment } = await gw.createPayment(
      {
        amount: chargeFor(row.provider, row.total_kes),
        phone,
        reference: row.id,
        description: 'Gift',
        ...(scenario && row.provider !== 'sandbox' ? { scenario } : {}),
      },
      row.idem_key,
    );
    return apply(ctx, row, payment);
  } catch (err) {
    if (!(err instanceof GatewayError)) throw err;
    // We do not know whether the payment exists. Keep the row as `creating`; a retry reuses the key.
    if (err.unknownOutcome) return view(ctx, rowById(ctx.db, row.id) as RequestRow);
    run(
      ctx.db,
      `UPDATE gift_requests SET status = 'failed', result_desc = ?, phone_hash = NULL, updated_at = ? WHERE id = ?`,
      err.message.slice(0, 200),
      ctx.now(),
      row.id,
    );
    if (err.status === 429)
      throw tooMany(
        'The gateway is limiting requests right now. Nothing was charged. Wait a moment and try again.',
        err.retryAfterSeconds ?? 30,
      );
    if (err.code === 'amount_exceeds_key_cap')
      throw unprocessable(
        'That amount is over this gateway’s limit for the demo. Nothing was charged.',
        'lines',
        'over_cap',
      );
    if (err.code === 'phone_not_approved')
      throw unprocessable(
        'This gateway only accepts approved phone numbers. Nothing was charged.',
        'phone',
        'phone_not_approved',
      );
    throw unprocessable(
      `The gateway did not accept the request, so nothing was charged. ${err.message}`,
      err.field,
      'rejected',
    );
  }
}

/** Update our row from the gateway's payment and, only when the gateway says succeeded, record the gift. */
function apply(ctx: Ctx, row: RequestRow, p: GatewayPayment): GiftRequestView {
  return tx(ctx.db, () => {
    const fresh = rowById(ctx.db, row.id) as RequestRow;
    let status: RequestStatus = p.status;
    let flags = [...p.flags];
    let giftId = fresh.gift_id;
    let attribution = fresh.attribution;
    let phoneHash = fresh.phone_hash;
    const expected = chargeFor(fresh.provider, fresh.total_kes);
    if (p.status === 'succeeded') {
      if (p.amount !== expected || p.reference !== fresh.id) {
        // The success does not describe this request. Never apply it; hand it to a person.
        status = 'needs_review';
        flags = [...flags, 'amount_mismatch'];
      } else if (giftId === null) {
        const rec = recordRequest(ctx, fresh, p);
        giftId = rec.giftId;
        attribution = rec.attribution;
        phoneHash = null;
      }
    }
    run(
      ctx.db,
      `UPDATE gift_requests SET gateway_payment_id = ?, status = ?, flags = ?, result_desc = ?, receipt = ?, gift_id = ?, attribution = ?, phone_hash = ?, updated_at = ?, last_polled_at = ?, expires_at = ? WHERE id = ?`,
      p.id,
      status,
      JSON.stringify(flags),
      (p.result_desc ?? '').slice(0, 200),
      p.mpesa_receipt ?? null,
      giftId,
      attribution,
      ['failed', 'cancelled'].includes(status) ? null : phoneHash,
      ctx.now(),
      ctx.now(),
      Date.parse(p.expires_at) || fresh.expires_at,
      fresh.id,
    );
    const exceptionRef = `gwx:${fresh.provider}:${p.id}`;
    if (
      status === 'needs_review' &&
      !get(ctx.db, 'SELECT id FROM exceptions WHERE source_ref = ?', exceptionRef)
    ) {
      insert(
        ctx.db,
        `INSERT INTO exceptions (kind, source_ref, mpesa_receipt, amount_kes, raised_at, paid_on, period, payer_masked, account_text, details)
         VALUES ('gateway_review',?,?,?,?,?,?,?,?,?)`,
        exceptionRef,
        p.mpesa_receipt ?? null,
        expected,
        ctx.now(),
        nairobiDate(fresh.created_at),
        fresh.started_period,
        fresh.phone_masked,
        `Gift ${fresh.id}`,
        describeFlags(flags).join(' ') || reviewAdvice(flags).why,
      );
      audit(ctx, 'gift.needs_review', 'gift_request', fresh.id, { flags });
    }
    return view(ctx, rowById(ctx.db, fresh.id) as RequestRow);
  });
}

/** Resolve who the gift is recorded to and write it. The claim is checked now, when the money has arrived. */
function recordRequest(
  ctx: Ctx,
  r: RequestRow,
  p: GatewayPayment,
): { giftId: number; attribution: string } {
  const isTest = r.provider === 'sandbox';
  const decided = isTest
    ? { memberId: null, reason: 'no_claim' as AttributionReason }
    : resolveAttribution(
        { serial: r.serial_claim, phoneHash: r.phone_hash ?? '', recordToMe: r.record_to_me === 1 },
        memberRefs(ctx.db),
      );
  const res = recordGift(ctx, {
    memberId: decided.memberId,
    method: isTest ? 'sandbox_test' : 'mpesa_prompt',
    sourceRef: sourceRefFor(r.provider, p.id),
    mpesaReceipt: p.mpesa_receipt ?? null,
    payerMasked: p.phone_masked,
    attribution: decided.reason,
    receivedAt: ctx.now(),
    givenOn: nairobiDate(r.created_at),
    lines: JSON.parse(r.lines) as GiftLineInput[],
    note: isTest ? 'Safaricom sandbox KES 1 test charge' : `Gift ${r.id}`,
    issueReceipt: true,
    bookForward: true,
  });
  return { giftId: res.giftId, attribution: decided.reason };
}

/**
 * Ask the gateway where a gift stands. Safe to call as often as a poll loop likes: calls closer than a second return
 * the stored state, a settled gift is never asked about again, and a repeat of a success records nothing twice.
 */
export async function refreshGiftRequest(
  ctx: Ctx,
  gateways: Gateways,
  id: string,
): Promise<GiftRequestView> {
  const row = rowById(ctx.db, id);
  if (!row) throw notFound('We could not find that gift.');
  const settled =
    row.status === 'succeeded' || row.status === 'failed' || row.status === 'cancelled';
  const lateWatch = row.status === 'timed_out' && ctx.now() < row.expires_at + LATE_WATCH_MS;
  if (row.status === 'timed_out' && !lateWatch && row.phone_hash !== null)
    run(ctx.db, 'UPDATE gift_requests SET phone_hash = NULL WHERE id = ?', id);
  if (
    settled ||
    (row.status === 'timed_out' && !lateWatch) ||
    row.status === 'needs_review' ||
    row.status === 'creating' ||
    !row.gateway_payment_id
  )
    return view(ctx, row);
  if (ctx.now() - row.last_polled_at < MIN_POLL_GAP_MS) return view(ctx, row);
  const gw = gateways[row.provider];
  if (!gw) return view(ctx, row);
  try {
    return apply(ctx, row, await gw.getPayment(row.gateway_payment_id));
  } catch (err) {
    if (err instanceof GatewayError) {
      run(ctx.db, 'UPDATE gift_requests SET last_polled_at = ? WHERE id = ?', ctx.now(), id);
      return view(
        ctx,
        rowById(ctx.db, id) as RequestRow,
        err.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: err.retryAfterSeconds },
      );
    }
    throw err;
  }
}

/**
 * A person has checked the M-Pesa statement and decided a gift that needed review really arrived: record it as asked,
 * once. Used by the exceptions queue.
 */
export function applyReviewedRequest(
  ctx: Ctx,
  gatewayPaymentId: string,
  provider: string,
): { giftId: number } {
  const r = get<RequestRow>(
    ctx.db,
    'SELECT * FROM gift_requests WHERE gateway_payment_id = ? AND provider = ?',
    gatewayPaymentId,
    provider,
  );
  if (!r) throw notFound('We could not find the gift this item belongs to.');
  if (r.provider === 'sandbox')
    throw unprocessable('A test gift is never applied to a fund.', 'action');
  const rec = recordRequest(ctx, r, {
    id: gatewayPaymentId,
    reference: r.id,
    amount: r.total_kes,
    currency: 'KES',
    phone_masked: r.phone_masked ?? '',
    status: 'succeeded',
    created_at: '',
    updated_at: '',
    expires_at: '',
    flags: [],
    ...(r.receipt ? { mpesa_receipt: r.receipt } : {}),
  });
  run(
    ctx.db,
    `UPDATE gift_requests SET gift_id = ?, attribution = ?, phone_hash = NULL, status = 'succeeded', updated_at = ? WHERE id = ?`,
    rec.giftId,
    rec.attribution,
    ctx.now(),
    r.id,
  );
  return { giftId: rec.giftId };
}

/** The pending requests in a month, for the close check. */
export const pendingRequestsIn = (db: Db, period: string): number =>
  get<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM gift_requests WHERE started_period = ? AND status IN ('creating','pending')`,
    period,
  )?.n ?? 0;
