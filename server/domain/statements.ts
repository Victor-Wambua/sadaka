import { formatMemberNo, maskMemberNo, parseMemberNo } from '../../shared/memberNo.ts';
import { normalisePhone } from '../../shared/phone.ts';
import { nairobiDate } from '../../shared/time.ts';
import { all, get, insert, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { forbidden, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { need } from './guard.ts';
import { receiptLabel } from './gifts.ts';
import { phoneHashOf } from './members.ts';
import { getChurch } from './setup.ts';
import { assertOpen, clearBucket, GLOBAL_LIMIT, MEMBER_LIMIT, recordFailure } from './throttle.ts';

export interface StatementLine {
  date: string;
  receiptNo: string | null;
  method: string;
  mpesaReceipt: string | null;
  lines: { fundName: string; amountKes: number }[];
  totalKes: number;
}

export interface Statement {
  church: string;
  year: number;
  memberNo: string;
  firstName: string;
  generatedOn: string;
  gifts: StatementLine[];
  byFund: { fundName: string; amountKes: number }[];
  totalKes: number;
  /** How many times an officer opened this member's giving that year: members can see who has looked. */
  officerViews: number;
  note: string;
}

export const METHOD_LABEL: Record<string, string> = {
  mpesa_prompt: 'M-Pesa prompt',
  paybill: 'Paybill',
  cash_envelope: 'Cash envelope',
  cash_loose: 'Cash',
  sandbox_test: 'Test',
};

const NOTE =
  'This lists the gifts recorded in Sadaka for the year. Test payments are not included. It is a record of gifts, not a tax receipt.';

interface MemberRow {
  id: number;
  first_name: string;
  phone_hash: string | null;
  anonymised_at: number | null;
}

/** The statement itself. Callers check who may ask for it; this only builds it for one member and one year. */
function build(db: Db, now: number, member: MemberRow, year: number): Statement {
  const start = `${year}-01-01`;
  const end = `${year}-12-31`;
  const gifts = all<{
    id: number;
    given_on: string;
    method: string;
    mpesa_receipt: string | null;
    total_kes: number;
  }>(
    db,
    `SELECT id, given_on, method, mpesa_receipt, total_kes FROM gifts WHERE member_id = ? AND is_test = 0 AND given_on BETWEEN ? AND ? ORDER BY given_on, id`,
    member.id,
    start,
    end,
  );
  const byFund = new Map<string, number>();
  const lines: StatementLine[] = gifts.map((g) => {
    const gl = all<{ name: string; amount_kes: number }>(
      db,
      `SELECT f.name, gl.amount_kes FROM gift_lines gl JOIN funds f ON f.id = gl.fund_id WHERE gl.gift_id = ? ORDER BY f.sort, f.id`,
      g.id,
    );
    for (const l of gl) byFund.set(l.name, (byFund.get(l.name) ?? 0) + l.amount_kes);
    const r = get<{ series: string; no: number }>(
      db,
      'SELECT series, no FROM receipts WHERE gift_id = ?',
      g.id,
    );
    return {
      date: g.given_on,
      receiptNo: r ? receiptLabel(r.series, r.no) : null,
      method: METHOD_LABEL[g.method] ?? g.method,
      mpesaReceipt: g.mpesa_receipt,
      lines: gl.map((l) => ({ fundName: l.name, amountKes: l.amount_kes })),
      totalKes: g.total_kes,
    };
  });
  const views =
    get<{ n: number }>(
      db,
      `SELECT COUNT(*) AS n FROM giving_views WHERE member_id = ? AND kind = 'view' AND at >= ? AND at < ?`,
      member.id,
      Date.UTC(year, 0, 1) - 3 * 3_600_000,
      Date.UTC(year + 1, 0, 1) - 3 * 3_600_000,
    )?.n ?? 0;
  return {
    church: getChurch(db).name,
    year,
    memberNo: formatMemberNo(member.id),
    firstName: member.first_name,
    generatedOn: nairobiDate(now),
    gifts: lines,
    byFund: [...byFund].map(([fundName, amountKes]) => ({ fundName, amountKes })),
    totalKes: lines.reduce((s, l) => s + l.totalKes, 0),
    officerViews: views,
    note: NOTE,
  };
}

const validYear = (ctx: Ctx, year: number): number => {
  const current = Number(nairobiDate(ctx.now()).slice(0, 4));
  if (!Number.isInteger(year) || year > current || year < current - 6)
    throw unprocessable(`Choose a year from ${current - 6} to ${current}.`, 'year');
  return year;
};

const GENERIC =
  'That member number and phone number do not match what the church has. Check both, or ask the treasurer.';

/**
 * A member asks for their own statement: member number plus the phone on file. Every kind of failure gives the same
 * answer, is counted against that number and against the whole page, and locks out after a few tries, so the page
 * cannot be used to find out who is a member.
 */
export async function selfStatement(
  ctx: Ctx,
  phoneKey: string,
  input: { memberNo: string; phone: string; year: number },
): Promise<Statement> {
  const now = ctx.now();
  assertOpen(ctx.db, now, 'stmt:global');
  const parsed = parseMemberNo(input.memberNo);
  const phone = normalisePhone(input.phone);
  const bucket = `stmt:${parsed.ok ? parsed.serial : 'unparsed'}`;
  assertOpen(ctx.db, now, bucket);
  const hash = await phoneHashOf(phoneKey, phone ?? 'none');
  const member = parsed.ok
    ? get<MemberRow>(
        ctx.db,
        'SELECT id, first_name, phone_hash, anonymised_at FROM members WHERE id = ?',
        parsed.serial,
      )
    : undefined;
  const year = validYear(ctx, input.year);
  if (
    !parsed.ok ||
    !phone ||
    !member ||
    member.anonymised_at !== null ||
    member.phone_hash === null ||
    member.phone_hash !== hash
  ) {
    recordFailure(ctx.db, now, bucket, MEMBER_LIMIT);
    recordFailure(ctx.db, now, 'stmt:global', GLOBAL_LIMIT);
    throw forbidden(GENERIC);
  }
  clearBucket(ctx.db, bucket);
  const st = build(ctx.db, now, member, year);
  tx(ctx.db, () => {
    insert(
      ctx.db,
      `INSERT INTO statements_issued (member_id, year, issued_at, issued_by, channel, gifts, total_kes) VALUES (?,?,?,NULL,'self',?,?)`,
      member.id,
      year,
      now,
      st.gifts.length,
      st.totalKes,
    );
    audit(ctx, 'statement.self', 'member', maskMemberNo(member.id), {
      year,
      gifts: st.gifts.length,
    });
  });
  return st;
}

export type ViewReason = 'statement_request' | 'reconcile_receipt' | 'member_query';
export const VIEW_REASONS: readonly ViewReason[] = [
  'statement_request',
  'reconcile_receipt',
  'member_query',
];
export const VIEW_REASON_LABEL: Record<ViewReason, string> = {
  statement_request: 'The member asked for a statement',
  reconcile_receipt: 'Checking a receipt or a payment',
  member_query: 'The member asked about their giving',
};

/** The treasurer opens one member's giving. Every call is written to the access log first, so a view cannot go unrecorded. */
export function treasurerView(
  ctx: Ctx,
  memberId: number,
  year: number,
  reason: ViewReason,
): Statement {
  need(ctx, 'giving.individual');
  if (!VIEW_REASONS.includes(reason))
    throw unprocessable('Choose why you are opening this.', 'reason');
  const y = validYear(ctx, year);
  return tx(ctx.db, () => {
    const member = get<MemberRow>(
      ctx.db,
      'SELECT id, first_name, phone_hash, anonymised_at FROM members WHERE id = ?',
      memberId,
    );
    if (!member) throw notFound('We could not find that member.');
    if (member.anonymised_at !== null)
      throw forbidden(
        'That member was anonymised. Their gifts remain as records with no person attached.',
      );
    insert(
      ctx.db,
      `INSERT INTO giving_views (at, viewer_id, member_id, kind, reason, year) VALUES (?,?,?,'view',?,?)`,
      ctx.now(),
      ctx.actor.id as number,
      memberId,
      reason,
      y,
    );
    audit(ctx, 'giving.view', 'member', maskMemberNo(memberId), { year: y, reason });
    return build(ctx.db, ctx.now(), member, y);
  });
}

/** The treasurer issues a printed statement for a member who asked. Logged as an issue, not just a view. */
export function treasurerIssue(ctx: Ctx, memberId: number, year: number): Statement {
  need(ctx, 'giving.individual');
  const y = validYear(ctx, year);
  return tx(ctx.db, () => {
    const member = get<MemberRow>(
      ctx.db,
      'SELECT id, first_name, phone_hash, anonymised_at FROM members WHERE id = ?',
      memberId,
    );
    if (!member) throw notFound('We could not find that member.');
    if (member.anonymised_at !== null)
      throw forbidden('That member was anonymised, so no statement can be issued.');
    insert(
      ctx.db,
      `INSERT INTO giving_views (at, viewer_id, member_id, kind, reason, year) VALUES (?,?,?,'statement','statement_request',?)`,
      ctx.now(),
      ctx.actor.id as number,
      memberId,
      y,
    );
    const st = build(ctx.db, ctx.now(), member, y);
    insert(
      ctx.db,
      `INSERT INTO statements_issued (member_id, year, issued_at, issued_by, channel, gifts, total_kes) VALUES (?,?,?,?,'treasurer',?,?)`,
      memberId,
      y,
      ctx.now(),
      ctx.actor.id as number,
      st.gifts.length,
      st.totalKes,
    );
    audit(ctx, 'statement.issue', 'member', maskMemberNo(memberId), {
      year: y,
      gifts: st.gifts.length,
    });
    return st;
  });
}

export interface AccessLogRow {
  at: number;
  viewerName: string;
  /** Full number for the treasurer, masked for the auditor. */
  memberRef: string;
  kind: 'view' | 'statement';
  reason: string;
  year: number | null;
}

export function accessLog(ctx: Ctx): AccessLogRow[] {
  need(ctx, 'access.view');
  const mask = ctx.actor.role !== 'treasurer';
  return all<{
    at: number;
    name: string;
    member_id: number;
    kind: 'view' | 'statement';
    reason: string;
    year: number | null;
  }>(
    ctx.db,
    `SELECT v.at, u.name, v.member_id, v.kind, v.reason, v.year FROM giving_views v JOIN users u ON u.id = v.viewer_id ORDER BY v.id DESC LIMIT 200`,
  ).map((r) => ({
    at: r.at,
    viewerName: r.name,
    memberRef: mask ? maskMemberNo(r.member_id) : formatMemberNo(r.member_id),
    kind: r.kind,
    reason: VIEW_REASON_LABEL[r.reason as ViewReason] ?? r.reason,
    year: r.year,
  }));
}
