import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import fc from 'fast-check';
import { resolveAttribution, type MemberRef } from '../shared/attribution.ts';
import { formatMemberNo } from '../shared/memberNo.ts';
import {
  editDistance,
  matchAccount,
  parseAmount,
  parseNairobiTime,
  parsePaybillCsv,
  splitCsv,
  type FundRef,
} from '../shared/paybill.ts';

const funds: FundRef[] = [
  { id: 1, code: 'GEN', name: 'General fund' },
  { id: 2, code: 'TITHE', name: 'Tithe' },
  { id: 3, code: 'BUILD', name: 'Building fund' },
  { id: 4, code: 'MISSION', name: 'Mission trip' },
];
const known = new Set([7, 42]);

describe('paybill statement parsing', () => {
  const header =
    'Receipt No.,Completion Time,Details,Transaction Status,Paid In,Withdrawn,A/C No.,Other Party Info';

  test('reads a real-shaped statement and keeps only completed credits', () => {
    const csv = [
      header,
      'SAD0000001,2026-11-15 10:42:03,Pay Bill from 2547****123,Completed,"1,000.00",,TITHE,2547****123',
      'SAD0000002,2026-11-15 11:00:00,Pay Bill,Failed,500,,TITHE,',
      'SAD0000003,2026-11-15 11:05:00,Reversal,Completed,,300,TITHE,',
      'SAD0000004,15-11-2026 12:30,Pay Bill,Completed,250,,m-0042-2 build,',
    ].join('\r\n');
    const r = parsePaybillCsv(csv);
    assert.equal(r.problems.length, 0);
    assert.deepEqual(
      r.rows.map((x) => [x.receipt, x.amountKes, x.paidOn, x.account]),
      [
        ['SAD0000001', 1000, '2026-11-15', 'TITHE'],
        ['SAD0000004', 250, '2026-11-15', 'm-0042-2 build'],
      ],
    );
    assert.equal(r.rows[0]?.payerMasked, '2547****123');
  });

  test('times are Nairobi time: 00:30 on the 15th is still the 15th, and 23:59 is not the 16th', () => {
    assert.equal(parseNairobiTime('2026-11-15 00:30:00')?.date, '2026-11-15');
    assert.equal(parseNairobiTime('2026-11-15 23:59:59')?.date, '2026-11-15');
    assert.equal(parseNairobiTime('2026-11-15 00:00:00')?.ms, Date.UTC(2026, 10, 14, 21, 0, 0));
    assert.equal(parseNairobiTime('2026-02-30'), null);
    assert.equal(parseNairobiTime('2026-11-15 25:00'), null);
    assert.equal(parseNairobiTime('tomorrow'), null);
  });

  test('cents are refused, whole shillings with .00 are accepted', () => {
    assert.equal(parseAmount('1,000.00'), 1000);
    assert.equal(parseAmount('1000'), 1000);
    assert.equal(parseAmount('500.50'), null);
    assert.equal(parseAmount('0'), null);
    assert.equal(parseAmount('-5'), null);
    assert.equal(parseAmount('abc'), null);
  });

  test('a bad line is reported with its line number and the rest still read', () => {
    const csv = [
      header,
      'SAD0000001,2026-11-15 10:00,x,Completed,100,,TITHE,',
      'bad,2026-11-15 10:00,x,Completed,100,,TITHE,',
      'SAD0000003,nonsense,x,Completed,100,,TITHE,',
      'SAD0000004,2026-11-15 10:00,x,Completed,12.5,,TITHE,',
    ].join('\n');
    const r = parsePaybillCsv(csv);
    assert.equal(r.rows.length, 1);
    assert.deepEqual(
      r.problems.map((p) => p.line),
      [3, 4, 5],
    );
  });

  test('a receipt that appears twice in one file is skipped the second time', () => {
    const csv = [
      header,
      'SAD0000001,2026-11-15 10:00,x,Completed,100,,TITHE,',
      'SAD0000001,2026-11-15 10:00,x,Completed,100,,TITHE,',
    ].join('\n');
    const r = parsePaybillCsv(csv);
    assert.equal(r.rows.length, 1);
    assert.match(r.problems[0]?.message ?? '', /appears twice/);
  });

  test('missing columns, an empty file and an oversize file are refused with a message', () => {
    assert.match(
      parsePaybillCsv('foo,bar\n1,2').problems[0]?.message ?? '',
      /must name these columns/,
    );
    assert.match(parsePaybillCsv('').problems[0]?.message ?? '', /empty/);
    assert.match(parsePaybillCsv('x'.repeat(200_001)).problems[0]?.message ?? '', /larger than/);
    const many = [
      header,
      ...Array.from(
        { length: 2_001 },
        (_, i) => `SAD${String(i).padStart(7, '0')},2026-11-15 10:00,x,Completed,1,,T,`,
      ),
    ].join('\n');
    assert.match(parsePaybillCsv(many).problems[0]?.message ?? '', /More than/);
  });

  test('quoted cells, doubled quotes and a byte-order mark', () => {
    assert.deepEqual(splitCsv('\uFEFFa,"b,c","d""e"\n1,2,3'), [
      ['a', 'b,c', 'd"e'],
      ['1', '2', '3'],
    ]);
  });

  test('a formula in the account field stays plain text and is kept short', () => {
    const csv = [
      header,
      `SAD0000001,2026-11-15 10:00,x,Completed,100,,"=HYPERLINK(""http://x"")${'z'.repeat(100)}",`,
    ].join('\n');
    const r = parsePaybillCsv(csv);
    assert.ok((r.rows[0]?.account.length ?? 99) <= 60);
  });

  test('property: the parser never throws on arbitrary text', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 400 }), (s) => {
        parsePaybillCsv(s);
        return true;
      }),
      { numRuns: 1000 },
    );
  });
});

describe('matching the account field', () => {
  const m42 = formatMemberNo(42);
  const m7 = formatMemberNo(7);

  test('a fund code alone is an anonymous gift to that fund', () => {
    const r = matchAccount('tithe', funds, known);
    assert.deepEqual([r.status, r.fundId, r.serial], ['fund_only', 2, null]);
  });

  test('a member number and a fund code together are exact', () => {
    const r = matchAccount(`${m42} BUILD`, funds, known);
    assert.deepEqual([r.status, r.fundId, r.serial], ['exact', 3, 42]);
    assert.equal(matchAccount(`build ${m7.replace(/-/g, '')}`, funds, known).status, 'exact');
  });

  test('a full fund name works, spaces and all', () => {
    assert.equal(matchAccount('Building Fund', funds, known).fundId, 3);
    assert.equal(matchAccount('mission trip', funds, known).status, 'fund_only');
  });

  test('a member number alone needs a person to choose the fund', () => {
    const r = matchAccount(m42, funds, known);
    assert.deepEqual([r.status, r.serial, r.fundId], ['member_only', 42, null]);
  });

  test('a wrong member number is never applied, even when the fund is right', () => {
    const typo = matchAccount('M-0042-5 TITHE', funds, known);
    assert.equal(typo.status, 'unmatched');
    assert.match(typo.why, /typing mistake/);
    const unknown = matchAccount(`${formatMemberNo(999)} TITHE`, funds, known);
    assert.equal(unknown.status, 'unmatched');
    assert.match(unknown.why, /No member has that number/);
    assert.equal(unknown.suggestion?.fundId, 2);
  });

  test('a typo in a fund code is a suggestion, not a match', () => {
    const r = matchAccount('BULDING', funds, known);
    assert.equal(r.status, 'unmatched');
    assert.equal(r.fundId, null);
    assert.equal(r.suggestion?.fundId, 3);
    assert.match(r.suggestion?.reason ?? '', /Building fund/);
  });

  test('short or unrelated text matches nothing and suggests nothing', () => {
    for (const a of ['', 'hi', 'THANKS GOD', '254712345678'])
      assert.deepEqual(
        [matchAccount(a, funds, known).status, matchAccount(a, funds, known).suggestion],
        ['unmatched', null],
        a,
      );
  });

  test('property: matching never claims a fund or member that does not exist', () => {
    const ids = new Set(funds.map((f) => f.id));
    fc.assert(
      fc.property(fc.string({ maxLength: 40 }), (s) => {
        const r = matchAccount(s, funds, known);
        const fundOk = r.fundId === null || ids.has(r.fundId);
        const memberOk = r.serial === null || known.has(r.serial);
        const exactNeedsBoth = r.status !== 'exact' || (r.fundId !== null && r.serial !== null);
        return fundOk && memberOk && exactNeedsBoth;
      }),
      { numRuns: 2000 },
    );
  });

  test('edit distance basics', () => {
    assert.equal(editDistance('BUILD', 'BUILD'), 0);
    assert.equal(editDistance('BULD', 'BUILD'), 1);
    assert.equal(editDistance('', 'ABC'), 3);
  });
});

describe('attributing a gift when the money has arrived', () => {
  const members: MemberRef[] = [
    { id: 1, serial: 7, phoneHash: 'hash-a', active: true },
    { id: 2, serial: 42, phoneHash: null, active: true },
    { id: 3, serial: 50, phoneHash: 'hash-c', active: false },
    { id: 4, serial: 51, phoneHash: 'hash-d', active: true },
    { id: 5, serial: 52, phoneHash: 'hash-d', active: true },
  ];

  test('a member number with a matching phone is recorded to the member', () => {
    assert.deepEqual(
      resolveAttribution({ serial: 7, phoneHash: 'hash-a', recordToMe: false }, members),
      { memberId: 1, reason: 'member_number' },
    );
  });

  test('a member with no phone on file is recorded on the number alone', () => {
    assert.equal(
      resolveAttribution({ serial: 42, phoneHash: 'anything', recordToMe: false }, members)
        .memberId,
      2,
    );
  });

  test('a member number with a different phone is NOT attributed: nobody can put a gift on another person’s record', () => {
    assert.deepEqual(
      resolveAttribution({ serial: 7, phoneHash: 'hash-z', recordToMe: false }, members),
      { memberId: null, reason: 'phone_mismatch' },
    );
  });

  test('an unknown or retired member number gives an anonymous gift', () => {
    assert.equal(
      resolveAttribution({ serial: 999, phoneHash: 'h', recordToMe: false }, members).reason,
      'unknown_member',
    );
    assert.equal(
      resolveAttribution({ serial: 50, phoneHash: 'hash-c', recordToMe: false }, members).reason,
      'inactive_member',
    );
  });

  test('a phone match counts only when asked for, and only when unambiguous', () => {
    assert.equal(
      resolveAttribution({ serial: null, phoneHash: 'hash-a', recordToMe: false }, members).reason,
      'no_claim',
    );
    assert.equal(
      resolveAttribution({ serial: null, phoneHash: 'hash-a', recordToMe: true }, members).memberId,
      1,
    );
    assert.equal(
      resolveAttribution({ serial: null, phoneHash: 'hash-d', recordToMe: true }, members).reason,
      'ambiguous_phone',
    );
    assert.equal(
      resolveAttribution({ serial: null, phoneHash: 'nobody', recordToMe: true }, members).memberId,
      null,
    );
  });
});
