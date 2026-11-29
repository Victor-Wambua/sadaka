import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { all, scalar } from '../server/db/core.ts';
import { recordGift } from '../server/domain/gifts.ts';
import { anonymiseMember, createMember } from '../server/domain/members.ts';
import {
  accessLog,
  selfStatement,
  treasurerIssue,
  treasurerView,
} from '../server/domain/statements.ts';
import { formatMemberNo } from '../shared/memberNo.ts';
import { PHONE_KEY, ref, world, type World } from './helpers.ts';

const PHONE = '0700 100 001';

async function setup() {
  const w = await world('2026-12-20');
  const a = await createMember(w.treasurer, PHONE_KEY, {
    firstName: 'Zawadi',
    phone: PHONE,
    consentNoted: true,
  });
  const b = await createMember(w.treasurer, PHONE_KEY, {
    firstName: 'Juma',
    phone: '0700 100 002',
    consentNoted: true,
  });
  const gift = (
    memberId: number | null,
    date: string,
    lines: { fundId: number; amountKes: number }[],
    method: 'mpesa_prompt' | 'cash_envelope' | 'sandbox_test' = 'mpesa_prompt',
  ) =>
    recordGift(w.treasurer, {
      memberId,
      method,
      sourceRef: ref(),
      mpesaReceipt:
        method === 'mpesa_prompt' ? `RCPT${ref().replace(/\D/g, '').padStart(6, '0')}` : null,
      receivedAt: w.clock.now(),
      givenOn: date,
      lines,
      issueReceipt: true,
      bookForward: true,
    });
  gift(a.id, '2026-03-01', [
    { fundId: w.funds.tithe, amountKes: 3_000 },
    { fundId: w.funds.build, amountKes: 1_000 },
  ]);
  gift(a.id, '2026-06-07', [{ fundId: w.funds.general, amountKes: 500 }], 'cash_envelope');
  gift(a.id, '2025-12-28', [{ fundId: w.funds.tithe, amountKes: 9_999 }]);
  gift(b.id, '2026-03-01', [{ fundId: w.funds.tithe, amountKes: 7_777 }]);
  gift(a.id, '2026-04-04', [{ fundId: w.funds.tithe, amountKes: 1 }], 'sandbox_test');
  return { w, a, b, gift };
}
const own = (w: World, a: { id: number }, phone = PHONE, year = 2026) =>
  selfStatement(w.pub, PHONE_KEY, { memberNo: formatMemberNo(a.id), phone, year });

describe('a member’s annual statement', () => {
  it('lists their own gifts for the year by fund with receipt numbers, and nobody else’s; tests are not included', async () => {
    const { w, a } = await setup();
    const s = await own(w, a);
    assert.equal(s.totalKes, 4_500);
    assert.deepEqual(
      [...s.byFund].sort((x, y) => x.fundName.localeCompare(y.fundName)),
      [
        { fundName: 'Building fund', amountKes: 1_000 },
        { fundName: 'General fund', amountKes: 500 },
        { fundName: 'Tithe', amountKes: 3_000 },
      ],
    );
    assert.equal(s.gifts.length, 2);
    assert.ok(s.gifts.every((g) => g.receiptNo?.startsWith('R-')));
    assert.deepEqual(
      s.gifts.map((g) => g.date),
      ['2026-03-01', '2026-06-07'],
    );
    assert.ok(
      !JSON.stringify(s).includes('Juma') &&
        !JSON.stringify(s).includes('7,777') &&
        !JSON.stringify(s).includes('7777'),
    );
    assert.match(s.note, /not a tax receipt/);
    // last year's statement is a different statement
    assert.equal((await own(w, a, PHONE, 2025)).totalKes, 9_999);
    // one row each in the issued log
    assert.equal(
      scalar(w.db, `SELECT COUNT(*) FROM statements_issued WHERE channel = 'self'`, [], 0),
      2,
    );
  });

  it('every kind of failure looks the same: wrong number, wrong phone, unknown member, no phone on file, garbage', async () => {
    const { w, a } = await setup();
    const noPhone = await createMember(w.treasurer, PHONE_KEY, {
      firstName: 'Tumaini',
      consentNoted: true,
    });
    const attempts = [
      { memberNo: formatMemberNo(a.id), phone: '0700 100 999' },
      { memberNo: formatMemberNo(300), phone: PHONE },
      { memberNo: formatMemberNo(noPhone.id), phone: PHONE },
      { memberNo: 'M-0001-0', phone: PHONE },
      { memberNo: 'nonsense', phone: PHONE },
      { memberNo: formatMemberNo(a.id), phone: 'abc' },
    ];
    const messages = new Set<string>();
    for (const x of attempts) {
      w.clock.advance(20 * 60_000);
      await assert.rejects(
        selfStatement(w.pub, PHONE_KEY, { ...x, year: 2026 }),
        (e: Error & { status?: number }) => {
          messages.add(e.message);
          return e.status === 403;
        },
      );
    }
    assert.equal(
      messages.size,
      1,
      'one message for every failure, so the page cannot be used to find members',
    );
  });

  it('a member number is locked after five wrong tries, then backs off; a right answer clears it', async () => {
    const { w, a } = await setup();
    for (let i = 0; i < 5; i += 1) await assert.rejects(own(w, a, '0700 100 999'), /do not match/);
    await assert.rejects(own(w, a), /Too many tries/);
    w.clock.advance(31_000);
    assert.equal((await own(w, a)).memberNo, formatMemberNo(a.id));
    // cleared: five more are allowed again
    await assert.rejects(own(w, a, '0700 100 999'), /do not match/);
  });

  it('the whole page locks after many failures across many numbers (enumeration)', async () => {
    const { w } = await setup();
    let locked = false;
    for (let i = 1; i <= 60 && !locked; i += 1) {
      try {
        await selfStatement(w.pub, PHONE_KEY, {
          memberNo: formatMemberNo(100 + i),
          phone: '0700 100 999',
          year: 2026,
        });
      } catch (e) {
        locked = /Too many tries/.test((e as Error).message);
      }
    }
    assert.ok(locked, 'a guessing run is stopped');
  });

  it('refuses years that make no sense, an anonymised member, and a member with the right number but a retired phone', async () => {
    const { w, a } = await setup();
    await assert.rejects(own(w, a, PHONE, 2031), /Choose a year/);
    await assert.rejects(own(w, a, PHONE, 2019), /Choose a year/);
    anonymiseMember(w.treasurer, a.id, 'The member asked to be erased');
    await assert.rejects(own(w, a), /do not match/);
  });

  it('the treasurer can issue one, and every view and issue is logged, visible to the auditor with the number masked', async () => {
    const { w, a, b } = await setup();
    const v = treasurerView(w.treasurer, a.id, 2026, 'statement_request');
    assert.equal(v.totalKes, 4_500);
    const issued = treasurerIssue(w.treasurer, b.id, 2026);
    assert.equal(issued.totalKes, 7_777);
    const t = accessLog(w.treasurer);
    assert.deepEqual(t.map((r) => r.kind).sort(), ['statement', 'view']);
    const aud = accessLog(w.auditor);
    assert.ok(aud.every((r) => /^M-••\d\d-•$/.test(r.memberRef)));
    assert.ok(t.some((r) => r.memberRef === formatMemberNo(a.id)));
    assert.throws(() => accessLog(w.chair), /Your role cannot see that/);
    assert.throws(() => accessLog(w.pastor), /Your role cannot see that/);
    // the member can see that officers have looked: a count on their own statement
    assert.equal((await own(w, a)).officerViews, 1);
  });

  it('the issue works for a member with no phone on file, which is why the treasurer path exists', async () => {
    const { w } = await setup();
    const none = await createMember(w.treasurer, PHONE_KEY, {
      firstName: 'Tumaini',
      consentNoted: true,
    });
    assert.equal(treasurerIssue(w.treasurer, none.id, 2026).gifts.length, 0);
  });
});

describe('erasing a member', () => {
  it('removes the name and phone, keeps the gifts as accounting records with no person, and cannot be undone', async () => {
    const { w, a } = await setup();
    anonymiseMember(w.treasurer, a.id, 'The member asked to be erased');
    const m = all<{
      first_name: string;
      phone_hash: string | null;
      phone_masked: string | null;
      active: number;
      anonymised_at: number | null;
    }>(w.db, 'SELECT * FROM members WHERE id = ?', a.id)[0];
    assert.deepEqual(
      [m?.first_name, m?.phone_hash, m?.phone_masked, m?.active],
      ['Former member', null, null, 0],
    );
    assert.ok(m?.anonymised_at);
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM gifts', [], 0), 5, 'the books keep every gift');
    assert.throws(() => treasurerView(w.treasurer, a.id, 2026, 'member_query'), /anonymised/);
    assert.throws(() => treasurerIssue(w.treasurer, a.id, 2026), /anonymised/);
    assert.throws(
      () => anonymiseMember(w.treasurer, a.id, 'Again for some reason'),
      /already anonymised/,
    );
    // the phone is free to be used by someone else, and nothing in the audit log names the person
    await createMember(w.treasurer, PHONE_KEY, {
      firstName: 'Newcomer',
      phone: PHONE,
      consentNoted: true,
    });
    assert.ok(
      !JSON.stringify(all(w.db, 'SELECT detail, entity_id FROM audit_log')).includes('Zawadi'),
    );
  });

  it('a new member must be told about consent, gives a first name only, and a phone is optional but unique', async () => {
    const w = await world();
    await assert.rejects(
      createMember(w.treasurer, PHONE_KEY, { firstName: 'Zawadi', consentNoted: false }),
      /consent note/,
    );
    for (const bad of ['', 'Zawadi Wanjiku 2', '12345', '<b>x</b>'])
      await assert.rejects(
        createMember(w.treasurer, PHONE_KEY, { firstName: bad, consentNoted: true }),
        /first name only|required/i,
      );
    await createMember(w.treasurer, PHONE_KEY, {
      firstName: 'Zawadi',
      phone: PHONE,
      consentNoted: true,
    });
    await assert.rejects(
      createMember(w.treasurer, PHONE_KEY, {
        firstName: 'Other',
        phone: '+254 700 100 001',
        consentNoted: true,
      }),
      /already on file/,
    );
    await assert.rejects(
      createMember(w.treasurer, PHONE_KEY, {
        firstName: 'Other',
        phone: '12345',
        consentNoted: true,
      }),
      /Safaricom number/,
    );
    for (const c of [w.chair, w.pastor, w.counter1, w.auditor, w.pub])
      await assert.rejects(
        createMember(c, PHONE_KEY, { firstName: 'Nope', consentNoted: true }),
        /Your role cannot see that/,
      );
  });

  it('the phone is stored only as a keyed hash and a masked copy, never as a number', async () => {
    const { w } = await setup();
    const rows = all<{ phone_masked: string; phone_hash: string }>(
      w.db,
      'SELECT phone_masked, phone_hash FROM members WHERE phone_hash IS NOT NULL',
    );
    assert.ok(
      rows.every(
        (r) => /^2547\*\*\*\*\d{3}$/.test(r.phone_masked) && /^[0-9a-f]{64}$/.test(r.phone_hash),
      ),
    );
    const dump =
      JSON.stringify(all(w.db, 'SELECT * FROM members')) +
      JSON.stringify(all(w.db, 'SELECT * FROM audit_log'));
    assert.ok(!/0700 ?100 ?00\d|254700100/.test(dump));
  });
});
