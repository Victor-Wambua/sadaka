import type { Clock } from '../../shared/time.ts';
import type { Role } from '../../shared/permissions.ts';
import type { Db } from '../db/core.ts';

export interface Actor {
  id: number | null;
  name: string;
  /** A staff role, or `public` for a giver or a member using the public pages, or `system` for the seed. */
  role: Role | 'public' | 'system';
}

/** Everything a domain function needs. Time and the actor are explicit; nothing reads a global clock. */
export interface Ctx {
  db: Db;
  now: Clock;
  actor: Actor;
  requestId: string;
}

export const PUBLIC_ACTOR: Actor = { id: null, name: 'Giver', role: 'public' };
export const SYSTEM_ACTOR: Actor = { id: null, name: 'System', role: 'system' };
