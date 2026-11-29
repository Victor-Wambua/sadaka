import { resolveException } from '../server/domain/paybill.ts';
import type { Ctx } from '../server/domain/context.ts';

/** Apply an exception as the treasurer would: for a gateway review the action needs no fund (it uses the request's own). */
export const applyException = (ctx: Ctx, id: number, note: string): void =>
  resolveException(ctx, id, { action: 'apply', fundId: 0, memberNo: null, note });
