import { can, type Permission } from '../../shared/permissions.ts';
import { forbidden } from '../lib/errors.ts';
import type { Actor, Ctx } from './context.ts';

/** The staff role of an actor, or null for the public and the system. */
export const staffRole = (actor: Actor) =>
  actor.role === 'public' || actor.role === 'system' ? null : actor.role;

/**
 * The check every function that returns individual giving makes as its first line, so privacy does not depend on a
 * route remembering to check. A route's own permission check is a second, outer layer.
 */
export function need(ctx: Ctx, permission: Permission): void {
  const role = staffRole(ctx.actor);
  if (!role || !can(role, permission)) throw forbidden('Your role cannot see that.');
}

export const hasPermission = (ctx: Ctx, permission: Permission): boolean => {
  const role = staffRole(ctx.actor);
  return !!role && can(role, permission);
};
