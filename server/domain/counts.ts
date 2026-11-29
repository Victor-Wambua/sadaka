import {
  canSign,
  canSubmit,
  countState,
  totalOf,
  totalsByFund,
  validateLines,
  visibleEntries,
  type CountEntry,
  type CountLine,
  type CountState,
  type CountStatus,
} from '../../shared/counts.ts';
import { formatMemberNo } from '../../shared/memberNo.ts';
import { addDays, nairobiDate, periodOf, weekdayIndex } from '../../shared/time.ts';
import { all, get, insert, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { need } from './guard.ts';
import { recordGift, type GiftLineInput } from './gifts.ts';
import { assertOpen } from './periods.ts';

interface CountRow {
  id: number;
  service_id: number;
  service_date: string;
  period: string;
  opened_at: number;
}

/** Entries and signoffs for a count, as the pure rules want them. */
export function loadCount(
  db: Db,
  countId: number,
): { entries: CountEntry[]; signoffs: { round: number; counterId: number }[]; state: CountState } {
  const entries = all<{ id: number; round: number; counter_id: number }>(
    db,
    'SELECT id, round, counter_id FROM count_entries WHERE count_id = ? ORDER BY round, id',
    countId,
  ).map<CountEntry>((e) => ({
    round: e.round,
    counterId: e.counter_id,
    lines: all<{ fund_id: number; member_id: number | null; amount_kes: number }>(
      db,
      'SELECT fund_id, member_id, amount_kes FROM count_lines WHERE entry_id = ? ORDER BY id',
      e.id,
    ).map((l) => ({ fundId: l.fund_id, memberId: l.member_id, amountKes: l.amount_kes })),
  }));
  const signoffs = all<{ round: number; counter_id: number }>(
    db,
    'SELECT round, counter_id FROM count_signoffs WHERE count_id = ?',
    countId,
  ).map((s) => ({ round: s.round, counterId: s.counter_id }));
  return { entries, signoffs, state: countState(entries, signoffs) };
}

const getCount = (db: Db, id: number): CountRow => {
  const c = get<CountRow>(db, 'SELECT * FROM counts WHERE id = ?', id);
  if (!c) throw notFound('We could not find that count.');
  return c;
};

/** The most recent service date on or before `today` for each service day, as suggestions for starting a count. */
export function suggestedServiceDates(
  db: Db,
  today: string,
): { serviceId: number; name: string; date: string; counted: boolean }[] {
  return all<{ id: number; name: string; weekday: number }>(
    db,
    'SELECT id, name, weekday FROM service_days WHERE active = 1 ORDER BY weekday',
  ).map((s) => {
    // weekdayIndex: Monday 0 .. Sunday 6; the table stores Sunday as 0.
    const want = (s.weekday + 6) % 7;
    const back = (weekdayIndex(today) - want + 7) % 7;
    const date = addDays(today, -back);
    return {
      serviceId: s.id,
      name: s.name,
      date,
      counted: !!get(
        db,
        'SELECT id FROM counts WHERE service_id = ? AND service_date = ?',
        s.id,
        date,
      ),
    };
  });
}

export function startCount(ctx: Ctx, input: { serviceId: number; serviceDate: string }): number {
  need(ctx, 'count.start');
  const today = nairobiDate(ctx.now());
  if (input.serviceDate > today)
    throw unprocessable(
      'A count is for a service that has happened. Pick today or an earlier date.',
      'serviceDate',
    );
  if (addDays(today, -62) > input.serviceDate)
    throw unprocessable('That service is too long ago to count now.', 'serviceDate');
  return tx(ctx.db, () => {
    const svc = get<{ id: number }>(
      ctx.db,
      'SELECT id FROM service_days WHERE id = ? AND active = 1',
      input.serviceId,
    );
    if (!svc) throw unprocessable('Choose a service.', 'serviceId');
    const dup = get<{ id: number }>(
      ctx.db,
      'SELECT id FROM counts WHERE service_id = ? AND service_date = ?',
      input.serviceId,
      input.serviceDate,
    );
    if (dup) return dup.id;
    const period = periodOf(input.serviceDate);
    assertOpen(ctx.db, period);
    const id = insert(
      ctx.db,
      'INSERT INTO counts (service_id, service_date, period, opened_by, opened_at) VALUES (?,?,?,?,?)',
      input.serviceId,
      input.serviceDate,
      period,
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, 'count.start', 'count', id, { serviceDate: input.serviceDate });
    return id;
  });
}

export interface EntryInput {
  lines: { fundId: number; memberId: number | null; amountKes: number }[];
  note?: string;
}

/** A counter enters their own count for the current round. Blind: nothing of the other counter's is read here. */
export function submitEntry(
  ctx: Ctx,
  countId: number,
  input: EntryInput,
): { round: number; status: CountStatus } {
  need(ctx, 'count.enter');
  const counterId = ctx.actor.id as number;
  const lines: CountLine[] = input.lines;
  const bad = validateLines(lines);
  if (bad) throw unprocessable(bad, 'lines');
  return tx(ctx.db, () => {
    const count = getCount(ctx.db, countId);
    assertOpen(ctx.db, count.period);
    for (const l of lines) {
      if (!get(ctx.db, 'SELECT id FROM funds WHERE id = ? AND active = 1', l.fundId))
        throw unprocessable('That fund does not exist.', 'lines');
      if (
        l.memberId !== null &&
        !get(ctx.db, 'SELECT id FROM members WHERE id = ? AND active = 1', l.memberId)
      )
        throw unprocessable('A member number on this count is not in use.', 'lines');
    }
    const { entries, state } = loadCount(ctx.db, countId);
    const verdict = canSubmit(counterId, state, entries);
    if (!verdict.ok) throw conflict(verdict.message, verdict.code);
    const round = state.round;
    const entryId = insert(
      ctx.db,
      'INSERT INTO count_entries (count_id, round, counter_id, submitted_at) VALUES (?,?,?,?)',
      countId,
      round,
      counterId,
      ctx.now(),
    );
    for (const l of lines)
      insert(
        ctx.db,
        'INSERT INTO count_lines (entry_id, fund_id, member_id, amount_kes) VALUES (?,?,?,?)',
        entryId,
        l.fundId,
        l.memberId,
        l.amountKes,
      );
    if (input.note?.trim())
      insert(
        ctx.db,
        `INSERT INTO count_notes (count_id, round, kind, note, by_user, at) VALUES (?,?,?,?,?,?)`,
        countId,
        round,
        'note',
        input.note.trim().slice(0, 1000),
        counterId,
        ctx.now(),
      );
    audit(ctx, 'count.entry', 'count', countId, { round, total: totalOf(lines) });
    const after = loadCount(ctx.db, countId).state;
    if (after.status === 'disagree' || after.status === 'stuck') {
      const diffs = (after.comparison?.differences ?? []).length;
      insert(
        ctx.db,
        `INSERT INTO count_notes (count_id, round, kind, note, by_user, at) VALUES (?,?,?,?,?,?)`,
        countId,
        round,
        'difference',
        `Round ${round}: the two counts differ on ${diffs} line${diffs === 1 ? '' : 's'}. ${after.status === 'stuck' ? 'No further rounds are allowed.' : 'Both counters count again.'}`,
        null,
        ctx.now(),
      );
      audit(ctx, 'count.difference', 'count', countId, { round, lines: diffs });
    }
    return { round, status: after.status };
  });
}

export interface SignResult {
  status: CountStatus;
  posted: boolean;
  totalKes: number | null;
}

/**
 * A counter signs the agreed round. When the second distinct counter signs, the count becomes one cash entry and
 * its gifts and journal entry are posted, in the same transaction.
 */
export function signCount(ctx: Ctx, countId: number): SignResult {
  need(ctx, 'count.sign');
  const counterId = ctx.actor.id as number;
  return tx(ctx.db, () => {
    const count = getCount(ctx.db, countId);
    assertOpen(ctx.db, count.period);
    const { state } = loadCount(ctx.db, countId);
    const verdict = canSign(counterId, state);
    if (!verdict.ok) throw conflict(verdict.message, verdict.code);
    insert(
      ctx.db,
      'INSERT INTO count_signoffs (count_id, round, counter_id, signed_at) VALUES (?,?,?,?)',
      countId,
      state.round,
      counterId,
      ctx.now(),
    );
    audit(ctx, 'count.sign', 'count', countId, { round: state.round });
    const after = loadCount(ctx.db, countId).state;
    if (after.status !== 'signed' || !after.pair)
      return { status: after.status, posted: false, totalKes: null };
    const [a, b] = after.pair;
    const lines = a.lines;
    const total = totalOf(lines);
    insert(
      ctx.db,
      'INSERT INTO cash_entries (count_id, round, counter_a, counter_b, total_kes, posted_at) VALUES (?,?,?,?,?,?)',
      countId,
      state.round,
      a.counterId,
      b.counterId,
      total,
      ctx.now(),
    );
    postCountGifts(ctx, count, lines);
    audit(ctx, 'count.post', 'count', countId, { total, round: state.round });
    return { status: 'signed', posted: true, totalKes: total };
  });
}

function postCountGifts(ctx: Ctx, count: CountRow, lines: readonly CountLine[]): void {
  const byMember = new Map<number | null, GiftLineInput[]>();
  const merged = new Map<string, number>();
  for (const l of lines) {
    const k = `${l.memberId ?? 'loose'}:${l.fundId}`;
    merged.set(k, (merged.get(k) ?? 0) + l.amountKes);
  }
  for (const [k, amountKes] of merged) {
    const [m, f] = k.split(':') as [string, string];
    const memberId = m === 'loose' ? null : Number(m);
    const arr = byMember.get(memberId) ?? [];
    arr.push({ fundId: Number(f), amountKes });
    byMember.set(memberId, arr);
  }
  for (const [memberId, glines] of byMember) {
    recordGift(ctx, {
      memberId,
      method: memberId === null ? 'cash_loose' : 'cash_envelope',
      sourceRef:
        memberId === null ? `count:${count.id}:loose` : `count:${count.id}:envelope:${memberId}`,
      receivedAt: ctx.now(),
      givenOn: count.service_date,
      lines: glines.sort((x, y) => x.fundId - y.fundId),
      countId: count.id,
      issueReceipt: memberId !== null,
      bookForward: false,
      attribution: memberId === null ? 'loose offering' : 'envelope',
    });
  }
}

// ---- reads --------------------------------------------------------------------------------------------------------

export interface CountSummary {
  id: number;
  serviceName: string;
  serviceDate: string;
  status: CountStatus;
  round: number;
  /** Whether the viewer has already entered this round. */
  youEntered: boolean;
  youSigned: boolean;
  totalKes: number | null;
}

export function listCounts(ctx: Ctx): CountSummary[] {
  need(ctx, 'count.view');
  const rows = all<CountRow & { name: string }>(
    ctx.db,
    `SELECT c.*, s.name FROM counts c JOIN service_days s ON s.id = c.service_id ORDER BY c.service_date DESC, c.id DESC LIMIT 40`,
  );
  return rows.map((c) => {
    const { entries, signoffs, state } = loadCount(ctx.db, c.id);
    const me = ctx.actor.id;
    const posted = get<{ total_kes: number }>(
      ctx.db,
      'SELECT total_kes FROM cash_entries WHERE count_id = ?',
      c.id,
    );
    return {
      id: c.id,
      serviceName: c.name,
      serviceDate: c.service_date,
      status: state.status,
      round: state.round,
      youEntered: entries.some((e) => e.round === state.round && e.counterId === me),
      youSigned: signoffs.some((s) => s.counterId === me),
      totalKes: posted?.total_kes ?? null,
    };
  });
}

export interface CountEntryView {
  round: number;
  counterName: string;
  yours: boolean;
  /** `memberNo` is present only for the counters and the treasurer. For everyone else the key is absent, not null. */
  lines: { fundId: number; fundName: string; memberNo?: string | null; amountKes: number }[];
  totalKes: number;
}

export interface CountDetail {
  id: number;
  serviceName: string;
  serviceDate: string;
  status: CountStatus;
  round: number;
  entries: CountEntryView[];
  comparison: {
    agree: boolean;
    differences: {
      fundName: string;
      memberNo?: string | null;
      a: number;
      b: number;
      delta: number;
    }[];
  } | null;
  notes: { round: number; kind: string; note: string; at: number }[];
  signedByNames: string[];
  posted: { totalKes: number; byFund: { fundName: string; amountKes: number }[] } | null;
  canSubmit: boolean;
  canSign: boolean;
  message: string;
}

/**
 * One count. A counter sees their own entry until both are in (blind); the treasurer, committee and auditor see
 * the entries only once both counters have submitted that round. Envelope member numbers are shown to the people
 * who counted them and the treasurer; the committee and auditor see only totals per fund.
 */
export function countDetail(ctx: Ctx, countId: number): CountDetail {
  need(ctx, 'count.view');
  const count = getCount(ctx.db, countId);
  const svc = get<{ name: string }>(
    ctx.db,
    'SELECT name FROM service_days WHERE id = ?',
    count.service_id,
  );
  const { entries, signoffs, state } = loadCount(ctx.db, countId);
  const role = ctx.actor.role;
  const me = ctx.actor.id as number;
  const names = new Map(
    all<{ id: number; name: string }>(ctx.db, 'SELECT id, name FROM users').map((u) => [
      u.id,
      u.name,
    ]),
  );
  const funds = new Map(
    all<{ id: number; name: string }>(ctx.db, 'SELECT id, name FROM funds').map((f) => [
      f.id,
      f.name,
    ]),
  );
  const showMembers = role === 'counter' || role === 'treasurer';
  const visible =
    role === 'counter'
      ? visibleEntries(me, entries)
      : entries.filter((e) => entries.filter((x) => x.round === e.round).length >= 2);
  const view = (e: CountEntry): CountEntryView => ({
    round: e.round,
    counterName: names.get(e.counterId) ?? 'Counter',
    yours: e.counterId === me,
    lines: showMembers
      ? e.lines.map((l) => ({
          fundId: l.fundId,
          fundName: funds.get(l.fundId) ?? '',
          memberNo: l.memberId === null ? null : formatMemberNo(l.memberId),
          amountKes: l.amountKes,
        }))
      : [...totalsByFund(e.lines)].map(([fundId, amountKes]) => ({
          fundId,
          fundName: funds.get(fundId) ?? '',
          amountKes,
        })),
    totalKes: totalOf(e.lines),
  });
  const cmp = state.comparison;
  const posted = get<{ total_kes: number }>(
    ctx.db,
    'SELECT total_kes FROM cash_entries WHERE count_id = ?',
    countId,
  );
  const iAmCounter = role === 'counter';
  const submitVerdict = iAmCounter
    ? canSubmit(me, state, entries)
    : { ok: false as const, message: '', code: '' };
  const signVerdict = iAmCounter
    ? canSign(me, state)
    : { ok: false as const, message: '', code: '' };
  const messages: Record<CountStatus, string> = {
    awaiting_first: 'Waiting for the first counter to enter their count.',
    awaiting_second:
      'One count is in. A different counter enters the second, on their own. Neither sees the other’s figures until both are in.',
    disagree:
      'The two counts differ. Each counter counts again and enters a new round. The difference is kept as a review note.',
    stuck:
      'The counts still differ after five rounds. Nothing is posted. The treasurer and a committee member should count together and record the result in a review note.',
    agreed: 'The two counts agree. Both counters now sign it. Signing posts it as one cash entry.',
    signed: 'Signed by both counters and posted as one cash entry.',
  };
  return {
    id: count.id,
    serviceName: svc?.name ?? 'Service',
    serviceDate: count.service_date,
    status: state.status,
    round: state.round,
    entries: visible.map(view),
    comparison: cmp
      ? {
          agree: cmp.agree,
          differences: showMembers
            ? cmp.differences.map((d) => ({
                fundName: funds.get(d.fundId) ?? '',
                memberNo: d.memberId === null ? null : formatMemberNo(d.memberId),
                a: d.a,
                b: d.b,
                delta: d.delta,
              }))
            : // Everyone else sees the difference per fund, never per envelope.
              [
                ...cmp.differences
                  .reduce((m, d) => {
                    const t = m.get(d.fundId) ?? { a: 0, b: 0 };
                    m.set(d.fundId, { a: t.a + d.a, b: t.b + d.b });
                    return m;
                  }, new Map<number, { a: number; b: number }>())
                  .entries(),
              ]
                .map(([fundId, t]) => ({
                  fundName: funds.get(fundId) ?? '',
                  a: t.a,
                  b: t.b,
                  delta: t.b - t.a,
                }))
                .filter((d) => d.delta !== 0),
        }
      : null,
    notes: all<{ round: number; kind: string; note: string; at: number }>(
      ctx.db,
      'SELECT round, kind, note, at FROM count_notes WHERE count_id = ? ORDER BY id',
      countId,
    ),
    signedByNames: signoffs
      .filter((s) => s.round === state.round)
      .map((s) => names.get(s.counterId) ?? 'Counter'),
    posted: posted
      ? {
          totalKes: posted.total_kes,
          byFund: [...totalsByFund(state.pair?.[0].lines ?? [])].map(([fid, amountKes]) => ({
            fundName: funds.get(fid) ?? '',
            amountKes,
          })),
        }
      : null,
    canSubmit: iAmCounter && submitVerdict.ok,
    canSign: iAmCounter && signVerdict.ok,
    message: messages[state.status],
  };
}

export function addCountNote(ctx: Ctx, countId: number, note: string): void {
  need(ctx, 'count.enter');
  if (note.trim().length < 3) throw unprocessable('Write a short note.', 'note');
  tx(ctx.db, () => {
    const { state } = loadCount(ctx.db, countId);
    getCount(ctx.db, countId);
    if (state.status === 'signed') throw forbidden('A signed count cannot take more notes.');
    insert(
      ctx.db,
      `INSERT INTO count_notes (count_id, round, kind, note, by_user, at) VALUES (?,?,?,?,?,?)`,
      countId,
      state.round,
      'note',
      note.trim().slice(0, 1000),
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, 'count.note', 'count', countId);
  });
}
