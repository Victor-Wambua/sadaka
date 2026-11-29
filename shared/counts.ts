import { formatKes, isPositiveKes } from './money.ts';

/**
 * The two-counter rule, as pure functions. A count becomes a cash entry only when two DIFFERENT counters each
 * entered it independently, the two agree line for line, and both signed that agreed round.
 */
export interface CountLine {
  fundId: number;
  /** An envelope attributed to a member; null for the loose offering, which is anonymous. */
  memberId: number | null;
  amountKes: number;
}

export interface CountEntry {
  round: number;
  counterId: number;
  lines: readonly CountLine[];
}

export const MAX_ROUNDS = 5;
export const MAX_LINES_PER_ENTRY = 200;

const keyOf = (l: CountLine): string => `${l.fundId}:${l.memberId ?? 'loose'}`;

/** One total per (fund, member) pair: two lines for the same envelope and fund are one figure. */
export function normaliseLines(lines: readonly CountLine[]): Map<string, CountLine> {
  const out = new Map<string, CountLine>();
  for (const l of lines) {
    const k = keyOf(l);
    const prior = out.get(k);
    out.set(k, { ...l, amountKes: (prior?.amountKes ?? 0) + l.amountKes });
  }
  return out;
}

export const totalOf = (lines: readonly CountLine[]): number =>
  lines.reduce((s, l) => s + l.amountKes, 0);

export function totalsByFund(lines: readonly CountLine[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const l of lines) out.set(l.fundId, (out.get(l.fundId) ?? 0) + l.amountKes);
  return out;
}

export interface DiffRow {
  fundId: number;
  memberId: number | null;
  a: number;
  b: number;
  /** b minus a. */
  delta: number;
}

export interface Comparison {
  agree: boolean;
  rows: DiffRow[];
  differences: DiffRow[];
}

export function compareCounts(a: readonly CountLine[], b: readonly CountLine[]): Comparison {
  const x = normaliseLines(a);
  const y = normaliseLines(b);
  const keys = new Set([...x.keys(), ...y.keys()]);
  const rows: DiffRow[] = [...keys].sort().map((k) => {
    const l = x.get(k) ?? y.get(k);
    const av = x.get(k)?.amountKes ?? 0;
    const bv = y.get(k)?.amountKes ?? 0;
    return {
      fundId: (l as CountLine).fundId,
      memberId: (l as CountLine).memberId,
      a: av,
      b: bv,
      delta: bv - av,
    };
  });
  const differences = rows.filter((r) => r.delta !== 0);
  return { agree: differences.length === 0, rows, differences };
}

export function validateLines(lines: readonly CountLine[]): string | null {
  if (lines.length === 0)
    return 'Enter at least one amount. If nothing was given, there is nothing to count.';
  if (lines.length > MAX_LINES_PER_ENTRY)
    return `A count can have at most ${MAX_LINES_PER_ENTRY} lines.`;
  for (const l of lines)
    if (!isPositiveKes(l.amountKes))
      return 'Every amount is a whole number of shillings, more than zero.';
  return null;
}

export type CountStatus =
  'awaiting_first' | 'awaiting_second' | 'disagree' | 'stuck' | 'agreed' | 'signed';

export interface CountState {
  status: CountStatus;
  /** The round a new submission would go into. */
  round: number;
  /** The two entries of the latest full round, when there is one. */
  pair: [CountEntry, CountEntry] | null;
  comparison: Comparison | null;
  signedBy: number[];
}

export function countState(
  entries: readonly CountEntry[],
  signoffs: readonly { round: number; counterId: number }[],
): CountState {
  if (entries.length === 0)
    return { status: 'awaiting_first', round: 1, pair: null, comparison: null, signedBy: [] };
  const latest = Math.max(...entries.map((e) => e.round));
  const inRound = entries.filter((e) => e.round === latest);
  if (inRound.length < 2)
    return { status: 'awaiting_second', round: latest, pair: null, comparison: null, signedBy: [] };
  const pair = [inRound[0], inRound[1]] as [CountEntry, CountEntry];
  const comparison = compareCounts(pair[0].lines, pair[1].lines);
  if (!comparison.agree) {
    return latest >= MAX_ROUNDS
      ? { status: 'stuck', round: latest, pair, comparison, signedBy: [] }
      : { status: 'disagree', round: latest + 1, pair, comparison, signedBy: [] };
  }
  const signedBy = signoffs
    .filter((s) => s.round === latest && pair.some((p) => p.counterId === s.counterId))
    .map((s) => s.counterId);
  const status: CountStatus = new Set(signedBy).size >= 2 ? 'signed' : 'agreed';
  return { status, round: latest, pair, comparison, signedBy };
}

export type CountVerdict = { ok: true } | { ok: false; code: string; message: string };
const refuse = (code: string, message: string): CountVerdict => ({ ok: false, code, message });

export function canSubmit(
  counterId: number,
  state: CountState,
  entries: readonly CountEntry[],
): CountVerdict {
  switch (state.status) {
    case 'signed':
      return refuse('already_signed', 'This count is signed and posted. It cannot change.');
    case 'agreed':
      return refuse('already_agreed', 'The two counts agree. Both counters now sign it.');
    case 'stuck':
      return refuse(
        'stuck',
        `The counts did not agree after ${MAX_ROUNDS} rounds. Stop here: nothing is posted. The treasurer and a committee member should count together and the result goes in a review note.`,
      );
    case 'awaiting_second': {
      const first = entries.find((e) => e.round === state.round);
      if (first?.counterId === counterId)
        return refuse(
          'same_person',
          'You already entered this count. A different counter must enter the second one, on their own.',
        );
      return { ok: true };
    }
    default:
      return { ok: true };
  }
}

export function canSign(counterId: number, state: CountState): CountVerdict {
  if (state.status === 'signed') return refuse('already_signed', 'This count is already signed.');
  if (state.status !== 'agreed' || !state.pair)
    return refuse('not_agreed', 'Only a count where both entries agree can be signed.');
  if (!state.pair.some((p) => p.counterId === counterId))
    return refuse('not_your_count', 'Only the two counters who entered this count can sign it.');
  if (state.signedBy.includes(counterId))
    return refuse(
      'already_signed_by_you',
      'You have already signed. The other counter signs next.',
    );
  return { ok: true };
}

/**
 * What a counter may see. A counter sees their own entry for the current round until both entries are in; once
 * both are in, the pair is revealed (that is how they find a difference). Entries of earlier rounds are visible
 * because they have already been compared.
 */
export function visibleEntries<T extends CountEntry>(
  viewerId: number,
  state: CountState,
  entries: readonly T[],
): T[] {
  return entries.filter((e) => {
    const roundEntries = entries.filter((x) => x.round === e.round);
    return roundEntries.length >= 2 || e.counterId === viewerId;
  });
}

export const describeDifference = (d: DiffRow): string =>
  `${formatKes(d.a)} against ${formatKes(d.b)}`;
