import { get, run } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { tooMany } from '../lib/errors.ts';

/**
 * A failure counter for the public routes, by bucket. After `limit` failures inside `windowMs` the bucket is locked
 * for `lockMs`, doubling each further failure up to `maxLockMs`. A success on a specific bucket clears it. The demo
 * keeps this in the database; a deployment also needs a per-IP limit at the edge (docs/THREATS.md).
 */
export interface Limit {
  limit: number;
  windowMs: number;
  lockMs: number;
  maxLockMs: number;
}

export const MEMBER_LIMIT: Limit = {
  limit: 5,
  windowMs: 15 * 60_000,
  lockMs: 30_000,
  maxLockMs: 15 * 60_000,
};
export const GLOBAL_LIMIT: Limit = {
  limit: 40,
  windowMs: 15 * 60_000,
  lockMs: 60_000,
  maxLockMs: 15 * 60_000,
};

interface Row {
  failures: number;
  window_start: number;
  locked_until: number;
}

export function assertOpen(db: Db, now: number, bucket: string): void {
  const r = get<Row>(
    db,
    'SELECT failures, window_start, locked_until FROM throttle WHERE bucket = ?',
    bucket,
  );
  if (r && r.locked_until > now) {
    const s = Math.ceil((r.locked_until - now) / 1000);
    throw tooMany(`Too many tries. Wait ${s} seconds and try again.`, s);
  }
}

export function recordFailure(db: Db, now: number, bucket: string, l: Limit): void {
  const r = get<Row>(
    db,
    'SELECT failures, window_start, locked_until FROM throttle WHERE bucket = ?',
    bucket,
  );
  const fresh = !r || now - r.window_start > l.windowMs;
  const failures = fresh ? 1 : (r as Row).failures + 1;
  const over = failures - l.limit;
  const lock = over >= 0 ? Math.min(l.maxLockMs, l.lockMs * 2 ** over) : 0;
  run(
    db,
    `INSERT INTO throttle (bucket, failures, window_start, locked_until) VALUES (?,?,?,?)
     ON CONFLICT(bucket) DO UPDATE SET failures = excluded.failures, window_start = excluded.window_start, locked_until = excluded.locked_until`,
    bucket,
    failures,
    fresh ? now : (r as Row).window_start,
    lock ? now + lock : 0,
  );
}

export const clearBucket = (db: Db, bucket: string): void =>
  void run(db, 'DELETE FROM throttle WHERE bucket = ?', bucket);
