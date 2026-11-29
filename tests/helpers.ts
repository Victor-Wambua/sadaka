import type { SqlJsStatic } from 'sql.js';
import { openNodeDb } from '../server/db/nodeSqlite.ts';
import { openSqlJsDb } from '../server/db/sqljs.ts';
import type { Db } from '../server/db/core.ts';
import { DEFAULT_CONFIG, type Config } from '../server/config.ts';
import type { Actor, Ctx } from '../server/domain/context.ts';
import { PUBLIC_ACTOR } from '../server/domain/context.ts';
import { DEMO_PIN_HASH } from '../server/seed/demoPinHash.ts';
import { seedBase, type Base } from '../server/seed/seed.ts';
import { startOfNairobiDay } from '../shared/time.ts';

let sqlJsModule: Promise<SqlJsStatic> | undefined;

/** A fresh, migrated database. `SADAKA_TEST_DB=sqljs` runs the same tests on the browser's SQLite build. */
export async function openTestDb(): Promise<Db> {
  if (process.env.SADAKA_TEST_DB === 'sqljs') {
    const { default: initSqlJs } = await import('sql.js');
    sqlJsModule ??= initSqlJs();
    return openSqlJsDb(await sqlJsModule);
  }
  return openNodeDb(':memory:');
}

/** A mutable clock set to noon Nairobi on a fixed day, so no test depends on the date it runs. */
export function fixedClock(date = '2026-11-18') {
  let t = startOfNairobiDay(date) + 12 * 3600 * 1000;
  return {
    now: () => t,
    set: (d: string, hour = 12, minute = 0) => {
      t = startOfNairobiDay(d) + (hour * 60 + minute) * 60 * 1000;
    },
    advance: (ms: number) => {
      t += ms;
    },
  };
}
export type Clock = ReturnType<typeof fixedClock>;

export const PHONE_KEY = 'test-phone-key-not-a-secret';
export const TEST_CONFIG: Config = {
  ...DEFAULT_CONFIG,
  phoneHashKey: PHONE_KEY,
  pbkdf2Iterations: 1000,
  allowScenarios: true,
};

export interface World extends Base {
  db: Db;
  clock: Clock;
  config: Config;
  /** A context for any actor, sharing the world's clock. */
  as: (actor: Actor) => Ctx;
  treasurer: Ctx;
  counter1: Ctx;
  counter2: Ctx;
  chair: Ctx;
  secretary: Ctx;
  pastor: Ctx;
  auditor: Ctx;
  pub: Ctx;
}

/**
 * The church, five funds (two unrestricted, three restricted), a Sunday service and seven staff, on a fixed date.
 * No members, no gifts: each test adds what it needs.
 */
export async function world(date = '2026-11-18'): Promise<World> {
  const db = await openTestDb();
  const clock = fixedClock(date);
  const base = await seedBase(db, {
    now: clock.now(),
    config: TEST_CONFIG,
    pinHash: DEMO_PIN_HASH,
  });
  const as = (actor: Actor): Ctx => ({ db, now: clock.now, actor, requestId: 'test' });
  const u = base.users as Record<string, Actor>;
  return {
    ...base,
    db,
    clock,
    config: TEST_CONFIG,
    as,
    treasurer: as(u.treasurer as Actor),
    counter1: as(u.counter1 as Actor),
    counter2: as(u.counter2 as Actor),
    chair: as(u.chair as Actor),
    secretary: as(u.secretary as Actor),
    pastor: as(u.pastor as Actor),
    auditor: as(u.auditor as Actor),
    pub: as(PUBLIC_ACTOR),
  };
}

let n = 0;
/** A unique source reference for a recorded gift. */
export const ref = (): string => `test:${(n += 1)}`;
