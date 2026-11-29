import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import fc from 'fast-check';
import { formatMemberNo, luhnDigit, maskMemberNo, parseMemberNo } from '../shared/memberNo.ts';

describe('member numbers', () => {
  test('format and parse round trip for every serial', () => {
    for (let n = 1; n <= 9999; n += 1) {
      const parsed = parseMemberNo(formatMemberNo(n));
      assert.deepEqual(parsed, { ok: true, serial: n });
    }
  });

  test('known values', () => {
    assert.equal(formatMemberNo(42), 'M-0042-2');
    assert.equal(formatMemberNo(1), 'M-0001-8');
    assert.equal(luhnDigit('7992739871'), 3); // the standard Luhn example
  });

  test('forgiving input: case, spaces and dashes do not matter', () => {
    const n = formatMemberNo(42);
    for (const v of [n, n.toLowerCase(), n.replace(/-/g, ''), n.replace(/-/g, ' '), `  ${n} `])
      assert.deepEqual(parseMemberNo(v), { ok: true, serial: 42 });
  });

  test('a wrong check digit is a typing mistake, not "no such member"', () => {
    assert.deepEqual(parseMemberNo('M-0042-3'), { ok: false, reason: 'check' });
  });

  test('anything else is the wrong format', () => {
    for (const v of ['', '42', 'M-42', 'X-0042-8', 'M-0000-0', 'M-00422-2', 'M-0042-22'])
      assert.deepEqual(parseMemberNo(v), { ok: false, reason: 'format' }, v);
  });

  test('property: any single wrong digit is caught', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 9999 }),
        fc.integer({ min: 0, max: 4 }),
        fc.integer({ min: 1, max: 9 }),
        (serial, position, shift) => {
          const good = formatMemberNo(serial).replace(/\D/g, '').slice(0, 5);
          const digits = good.split('');
          digits[position] = String((Number(digits[position]) + shift) % 10);
          const bad = `M${digits.join('')}`;
          if (bad === `M${good}`) return true;
          const r = parseMemberNo(bad);
          return !(r.ok && r.serial === serial);
        },
      ),
      { numRuns: 2000 },
    );
  });

  test('property: swapping two neighbouring digits is caught (except 09 and 90, a known Luhn limit)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 9999 }),
        fc.integer({ min: 0, max: 3 }),
        (serial, at) => {
          const digits = formatMemberNo(serial).replace(/\D/g, '').slice(0, 5).split('');
          const a = digits[at] as string;
          const b = digits[at + 1] as string;
          if (a === b || (a === '0' && b === '9') || (a === '9' && b === '0')) return true;
          [digits[at], digits[at + 1]] = [b, a];
          const r = parseMemberNo(`M${digits.join('')}`);
          return !(r.ok && r.serial === serial);
        },
      ),
      { numRuns: 2000 },
    );
  });

  test('a mask never shows the whole number', () => {
    assert.equal(maskMemberNo(42), 'M-••42-•');
    assert.throws(() => formatMemberNo(0), RangeError);
    assert.throws(() => formatMemberNo(10000), RangeError);
  });
});
