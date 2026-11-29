import { formatAmount, formatKes as formatKesPlain } from '../../../shared/money.ts';
import { formatDate, formatDateLong, formatDateTime } from '../../../shared/time.ts';

export { formatAmount, formatDate, formatDateLong, formatDateTime };

/** "KES\u00a01,250" with a no-break space, so a figure and its currency are never split across two lines. */
export const formatKes = (n: number): string => formatKesPlain(n).replace(' ', '\u00a0');

export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;
