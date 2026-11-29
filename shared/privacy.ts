/**
 * The pieces of giving privacy that are pure functions: what counts as too small to show, and how an amount is
 * turned into a band. Reports are built only from these and from totals, never from a member column.
 */

/** A count smaller than this is not shown: with one or two givers, a "total" is a person. */
export const MIN_CELL = 3;

export const suppress = (n: number): number | null => (n < MIN_CELL ? null : n);

export const BANDS = [
  { id: 'under_500', label: 'Under KES 500', min: 1, max: 499 },
  { id: '500_1999', label: 'KES 500 to 1,999', min: 500, max: 1_999 },
  { id: '2000_4999', label: 'KES 2,000 to 4,999', min: 2_000, max: 4_999 },
  { id: '5000_plus', label: 'KES 5,000 and over', min: 5_000, max: Number.MAX_SAFE_INTEGER },
] as const;
export type BandId = (typeof BANDS)[number]['id'];

export function bandOf(amountKes: number): BandId {
  const b = BANDS.find((x) => amountKes >= x.min && amountKes <= x.max);
  if (!b) throw new RangeError('An amount for a band is a positive whole number of shillings');
  return b.id;
}

export interface BandRow {
  id: BandId;
  label: string;
  /** Null when fewer than MIN_CELL gifts fall in the band. */
  gifts: number | null;
}

export function bandCounts(amounts: readonly number[]): BandRow[] {
  const counts = new Map<BandId, number>();
  for (const a of amounts) {
    const id = bandOf(a);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return BANDS.map((b) => {
    const n = counts.get(b.id) ?? 0;
    return { id: b.id, label: b.label, gifts: n === 0 ? 0 : suppress(n) };
  });
}
