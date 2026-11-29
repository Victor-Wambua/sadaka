import { formatMemberNo, parseMemberNo } from '../../shared/memberNo.ts';
import { matchAccount, parsePaybillCsv, type Match, type Problem } from '../../shared/paybill.ts';
import { periodOf } from '../../shared/time.ts';
import { all, get, insert, run, tx } from '../db/core.ts';
import { conflict, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { need } from './guard.ts';
import { applyReviewedRequest } from './giftRequests.ts';
import { recordGift } from './gifts.ts';
import { knownSerials } from './members.ts';
import { listFunds } from './setup.ts';

export interface ImportResult {
  importId: number;
  lines: number;
  applied: number;
  duplicates: number;
  exceptions: number;
  problems: Problem[];
  appliedKes: number;
  exceptionKes: number;
  late: number;
}

/**
 * Read a paybill statement and place each line. An exact match (a member number and a fund, or a fund alone) is
 * recorded; anything else is queued as an exception with a suggestion for a person to confirm. Safe to run twice on
 * the same file: a line is identified by its M-Pesa receipt number and never recorded or queued twice.
 */
export function importPaybill(ctx: Ctx, input: { filename: string; text: string }): ImportResult {
  need(ctx, 'import.run');
  const parsed = parsePaybillCsv(input.text);
  if (parsed.rows.length === 0 && parsed.problems.length > 0 && parsed.lines === 0)
    throw unprocessable(
      parsed.problems[0]?.message ?? 'That file could not be read.',
      'text',
      'unreadable_file',
    );
  return tx(ctx.db, () => {
    const funds = listFunds(ctx.db);
    const serials = knownSerials(ctx.db);
    const fundRefs = funds.map((f) => ({ id: f.id, code: f.code, name: f.name }));
    const importId = insert(
      ctx.db,
      `INSERT INTO imports (kind, filename, lines, applied, duplicates, exceptions, problems, applied_kes, exception_kes, imported_by, imported_at) VALUES ('paybill',?,?,0,0,0,?,0,0,?,?)`,
      input.filename.slice(0, 80),
      parsed.lines,
      parsed.problems.length,
      ctx.actor.id,
      ctx.now(),
    );
    const out = {
      applied: 0,
      duplicates: 0,
      exceptions: 0,
      appliedKes: 0,
      exceptionKes: 0,
      late: 0,
    };
    for (const row of parsed.rows) {
      const ref = `pb:${row.receipt}`;
      if (
        get(
          ctx.db,
          'SELECT id FROM gifts WHERE source_ref = ? OR (mpesa_receipt = ? AND is_test = 0)',
          ref,
          row.receipt,
        ) ||
        get(ctx.db, 'SELECT id FROM exceptions WHERE source_ref = ?', ref)
      ) {
        out.duplicates += 1;
        continue;
      }
      const m: Match = matchAccount(row.account, fundRefs, serials);
      if ((m.status === 'exact' || m.status === 'fund_only') && m.fundId !== null) {
        const r = recordGift(ctx, {
          memberId: m.serial,
          method: 'paybill',
          sourceRef: ref,
          mpesaReceipt: row.receipt,
          payerMasked: row.payerMasked,
          attribution:
            m.status === 'exact' ? 'paybill: member number and fund' : 'paybill: fund only',
          receivedAt: row.paidAtMs,
          givenOn: row.paidOn,
          lines: [{ fundId: m.fundId, amountKes: row.amountKes }],
          importId,
          issueReceipt: m.serial !== null,
          bookForward: true,
        });
        out.applied += 1;
        out.appliedKes += row.amountKes;
        if (r.late) out.late += 1;
      } else {
        insert(
          ctx.db,
          `INSERT INTO exceptions (kind, source_ref, mpesa_receipt, amount_kes, raised_at, paid_on, period, payer_masked, account_text, details, suggestion, import_id)
           VALUES ('paybill_unmatched',?,?,?,?,?,?,?,?,?,?,?)`,
          ref,
          row.receipt,
          row.amountKes,
          ctx.now(),
          row.paidOn,
          periodOf(row.paidOn),
          row.payerMasked,
          row.account,
          m.why,
          m.suggestion
            ? JSON.stringify({
                memberNo: m.suggestion.serial === null ? null : formatMemberNo(m.suggestion.serial),
                fundId: m.suggestion.fundId,
                reason: m.suggestion.reason,
              })
            : null,
          importId,
        );
        out.exceptions += 1;
        out.exceptionKes += row.amountKes;
      }
    }
    run(
      ctx.db,
      `UPDATE imports SET applied = ?, duplicates = ?, exceptions = ?, applied_kes = ?, exception_kes = ? WHERE id = ?`,
      out.applied,
      out.duplicates,
      out.exceptions,
      out.appliedKes,
      out.exceptionKes,
      importId,
    );
    audit(ctx, 'import.run', 'import', importId, {
      lines: parsed.lines,
      ...out,
      problems: parsed.problems.length,
    });
    return { importId, lines: parsed.lines, problems: parsed.problems, ...out };
  });
}

export interface ImportView {
  id: number;
  filename: string;
  lines: number;
  applied: number;
  duplicates: number;
  exceptions: number;
  problems: number;
  appliedKes: number;
  exceptionKes: number;
  importedAt: number;
}

export function listImports(ctx: Ctx): ImportView[] {
  need(ctx, 'exception.view');
  return all<{
    id: number;
    filename: string;
    lines: number;
    applied: number;
    duplicates: number;
    exceptions: number;
    problems: number;
    applied_kes: number;
    exception_kes: number;
    imported_at: number;
  }>(ctx.db, 'SELECT * FROM imports ORDER BY id DESC LIMIT 20').map((r) => ({
    id: r.id,
    filename: r.filename,
    lines: r.lines,
    applied: r.applied,
    duplicates: r.duplicates,
    exceptions: r.exceptions,
    problems: r.problems,
    appliedKes: r.applied_kes,
    exceptionKes: r.exception_kes,
    importedAt: r.imported_at,
  }));
}

export interface ExceptionView {
  id: number;
  kind: 'paybill_unmatched' | 'gateway_review';
  amountKes: number;
  paidOn: string;
  mpesaReceipt: string | null;
  payerMasked: string | null;
  accountText: string;
  why: string;
  suggestion: { memberNo: string | null; fundId: number | null; reason: string } | null;
  status: 'open' | 'resolved' | 'dismissed';
  resolution: string;
}

interface ExceptionRow {
  id: number;
  kind: 'paybill_unmatched' | 'gateway_review';
  source_ref: string;
  mpesa_receipt: string | null;
  amount_kes: number;
  paid_on: string;
  payer_masked: string | null;
  account_text: string;
  details: string;
  suggestion: string | null;
  status: 'open' | 'resolved' | 'dismissed';
  resolution: string;
}

const exView = (r: ExceptionRow): ExceptionView => ({
  id: r.id,
  kind: r.kind,
  amountKes: r.amount_kes,
  paidOn: r.paid_on,
  mpesaReceipt: r.mpesa_receipt,
  payerMasked: r.payer_masked,
  accountText: r.account_text,
  why: r.details,
  suggestion: r.suggestion ? (JSON.parse(r.suggestion) as ExceptionView['suggestion']) : null,
  status: r.status,
  resolution: r.resolution,
});

export function listExceptions(ctx: Ctx, status?: string): ExceptionView[] {
  need(ctx, 'exception.view');
  const rows = status
    ? all<ExceptionRow>(ctx.db, 'SELECT * FROM exceptions WHERE status = ? ORDER BY id', status)
    : all<ExceptionRow>(
        ctx.db,
        "SELECT * FROM exceptions ORDER BY status = 'open' DESC, id DESC LIMIT 100",
      );
  return rows.map(exView);
}

export type ResolveInput =
  | { action: 'apply'; fundId: number; memberNo: string | null; note: string }
  | { action: 'dismiss'; note: string };

/**
 * A person places (or sets aside) a line the matcher could not. The gift is recorded under the same M-Pesa receipt, so
 * resolving twice, or importing the same file again, cannot record it twice.
 */
export function resolveException(ctx: Ctx, id: number, input: ResolveInput): void {
  need(ctx, 'exception.resolve');
  if (input.note.trim().length < 3)
    throw unprocessable('Write a note, in a few words, saying what you did and why.', 'note');
  tx(ctx.db, () => {
    const ex = get<ExceptionRow & { period: string }>(
      ctx.db,
      'SELECT * FROM exceptions WHERE id = ?',
      id,
    );
    if (!ex) throw notFound('We could not find that item.');
    if (ex.status !== 'open')
      throw conflict('That item was already dealt with.', 'already_resolved');
    if (input.action === 'dismiss') {
      run(
        ctx.db,
        `UPDATE exceptions SET status = 'dismissed', resolution = ?, resolved_by = ?, resolved_at = ? WHERE id = ?`,
        input.note.trim().slice(0, 300),
        ctx.actor.id,
        ctx.now(),
        id,
      );
      audit(ctx, 'exception.dismiss', 'exception', id, { amount: ex.amount_kes });
      return;
    }
    if (ex.kind === 'gateway_review') {
      // A gift by prompt that the gateway flagged: the treasurer checked the M-Pesa statement and the money is there.
      const [, provider = '', paymentId = ''] = ex.source_ref.split(':');
      const r = applyReviewedRequest(ctx, paymentId, provider);
      run(
        ctx.db,
        `UPDATE exceptions SET status = 'resolved', resolution = ?, gift_id = ?, resolved_by = ?, resolved_at = ? WHERE id = ?`,
        input.note.trim().slice(0, 300),
        r.giftId,
        ctx.actor.id,
        ctx.now(),
        id,
      );
      audit(ctx, 'exception.apply', 'exception', id, { amount: ex.amount_kes, giftId: r.giftId });
      return;
    }
    let memberId: number | null = null;
    if (input.memberNo && input.memberNo.trim() !== '') {
      const p = parseMemberNo(input.memberNo);
      if (!p.ok)
        throw unprocessable(
          'That member number has a typing mistake or is not a member number.',
          'memberNo',
        );
      if (!get(ctx.db, 'SELECT id FROM members WHERE id = ? AND active = 1', p.serial))
        throw unprocessable('No member has that number.', 'memberNo');
      memberId = p.serial;
    }
    const r = recordGift(ctx, {
      memberId,
      method: 'paybill',
      sourceRef: ex.source_ref,
      mpesaReceipt: ex.mpesa_receipt,
      payerMasked: ex.payer_masked,
      attribution: 'paybill: placed by a person',
      receivedAt: ctx.now(),
      givenOn: ex.paid_on,
      lines: [{ fundId: input.fundId, amountKes: ex.amount_kes }],
      issueReceipt: memberId !== null,
      bookForward: true,
    });
    run(
      ctx.db,
      `UPDATE exceptions SET status = 'resolved', resolution = ?, gift_id = ?, resolved_by = ?, resolved_at = ? WHERE id = ?`,
      input.note.trim().slice(0, 300),
      r.giftId,
      ctx.actor.id,
      ctx.now(),
      id,
    );
    audit(ctx, 'exception.apply', 'exception', id, {
      amount: ex.amount_kes,
      giftId: r.giftId,
      late: r.late,
    });
  });
}

export const exceptionSummary = (ctx: Ctx): { open: number; openKes: number } => {
  need(ctx, 'exception.view');
  const r = get<{ n: number; s: number | null }>(
    ctx.db,
    `SELECT COUNT(*) AS n, SUM(amount_kes) AS s FROM exceptions WHERE status = 'open'`,
  );
  return { open: r?.n ?? 0, openKes: r?.s ?? 0 };
};
