import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HttpError } from '../server/lib/errors.ts';
import * as v from '../server/lib/validate.ts';

const fails = (fn: () => unknown, field?: string) =>
  assert.throws(
    fn,
    (e: unknown) =>
      e instanceof HttpError && e.status === 400 && (field === undefined || e.field === field),
  );

describe('request validation', () => {
  it('only accepts a JSON object and only the fields it expects', () => {
    for (const bad of [null, 5, 'x', [], undefined]) fails(() => v.asObject(bad));
    fails(() => v.only({ a: 1, b: 2 }, ['a']), 'b');
    assert.doesNotThrow(() => v.only({ a: 1 }, ['a', 'b']));
  });

  it('text: trims, requires, limits length and refuses control characters', () => {
    assert.equal(v.str({ n: '  Jane  ' }, 'n'), 'Jane');
    assert.equal(v.str({}, 'n', { optional: true }), '');
    fails(() => v.str({}, 'n'), 'n');
    fails(() => v.str({ n: 5 }, 'n'), 'n');
    fails(() => v.str({ n: ' ' }, 'n'), 'n');
    fails(() => v.str({ n: 'ab' }, 'n', { min: 3 }), 'n');
    fails(() => v.str({ n: 'x'.repeat(201) }, 'n'), 'n');
    fails(() => v.str({ n: 'bad\u0007text' }, 'n'), 'n');
    assert.equal(v.str({ n: 'line one\nline two' }, 'n'), 'line one\nline two');
  });

  it('enumerations are allow-lists', () => {
    assert.equal(v.oneOf({ k: 'cash' }, 'k', ['cash', 'bank'] as const), 'cash');
    fails(() => v.oneOf({ k: 'crypto' }, 'k', ['cash', 'bank'] as const), 'k');
    fails(() => v.oneOf({ k: 5 }, 'k', ['cash', 'bank'] as const), 'k');
  });

  it('amounts: whole shillings within the allowed range, never floats, strings or negatives', () => {
    assert.equal(v.kes({ a: 8000 }, 'a'), 8000);
    for (const bad of [1.5, '8000', -1, 0, Number.NaN, 10_000_001, undefined, null])
      fails(() => v.kes({ a: bad }, 'a'), 'a');
    assert.equal(v.kes({ a: 0 }, 'a', { min: 0 }), 0);
    fails(() => v.kes({ a: 600 }, 'a', { max: 500 }), 'a');
  });

  it('integers, dates, periods, ids and booleans', () => {
    assert.equal(v.int({ n: 5 }, 'n', 1, 10), 5);
    for (const bad of [0, 11, 1.2, '5']) fails(() => v.int({ n: bad }, 'n', 1, 10), 'n');
    assert.equal(v.date({ d: '2026-11-28' }, 'd'), '2026-11-28');
    assert.equal(v.date({}, 'd', { optional: true }), null);
    assert.equal(v.date({ d: '' }, 'd', { optional: true }), null);
    fails(() => v.date({ d: '2026-02-30' }, 'd'));
    assert.equal(v.period({ p: '2026-11' }, 'p'), '2026-11');
    fails(() => v.period({ p: '2026-13' }, 'p'));
    assert.equal(v.id('12'), 12);
    assert.equal(v.id(7), 7);
    for (const bad of ['0', '-1', 'x', '1.5', '99999999999999', 0, null]) fails(() => v.id(bad));
    assert.equal(v.bool({ b: true }, 'b'), true);
    fails(() => v.bool({ b: 'true' }, 'b'));
  });
});
