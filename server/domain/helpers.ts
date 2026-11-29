import { isPeriod } from '../../shared/time.ts';
import { badRequest } from '../lib/errors.ts';

export function badRequestPeriod(period: unknown): asserts period is string {
  if (!isPeriod(period)) throw badRequest('Use a month like 2026-11.', 'period');
}
