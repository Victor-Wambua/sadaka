import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { all, get, scalar } from '../server/db/core.ts';
import { closePeriod } from '../server/domain/close.ts';
import { fundBalance, verifyBooks } from '../server/domain/journal.ts';
import { createMember } from '../server/domain/members.ts';
import { importPaybill, listExceptions, resolveException } from '../server/domain/paybill.ts';
import { formatMemberNo } from '../shared/memberNo.ts';
import { PHONE_KEY, world, type World } from './helpers.ts';

const HEADER =
  'Receipt No.,Completion Time,Details,Transaction Status,Paid In,Withdrawn,A/C No.,Other Party Info';
const row = (
  receipt: string,
  when: string,
  amount: number | string,
  account: string,
  phone = '2547****321',
) => `${receipt},${when},Pay Bill,Completed,"${amount}",,${account},${phone}`;

async function setup() {
  const w = await world();
  const m1 = await createMember(w.treasurer, PHONE_KEY, {
    firstName: 'Zawadi',
    phone: '0700 100 001',
    consentNoted: true,
  });
  return { w, m1 };
}
const csv = (...rows: string[]) => [HEADER, ...rows].join('\n');
const run = (w: World, text: string) =>
  importPaybill(w.treasurer, { filename: 'statement.csv', text });

describe('paybill import', () => {
  it('places exact matches, queues the rest, and a re-import records nothing twice', async () => {
    const { w, m1 } = await setup();
    const text = csv(
      row('PBA0000001', '2026-11-16 09:00:00', '1,000.00', 'TITHE'),
      row('PBA0000002', '2026-11-16 09:05:00', 2500, `${formatMemberNo(m1.id)} BUILD`),
      row('PBA0000003', '2026-11-16 09:10:00', 700, 'BULDING'),
      row('PBA0000004', '2026-11-16 09:15:00', 400, `${formatMemberNo(77)} TITHE`),
      row('PBA0000005', '2026-11-16 09:20:00', 300, formatMemberNo(m1.id)),
      row('PBA0000006', '2026-11-16 09:25:00', 100, 'thanks'),
      'bad line,x',
    );
    const r = run(w, text);
    assert.deepEqual(
      [r.lines, r.applied, r.exceptions, r.duplicates, r.problems.length],
      [7, 2, 4, 0, 1],
    );
    assert.equal(r.appliedKes, 3_500);
    assert.equal(r.exceptionKes, 1_500);
    assert.equal(fundBalance(w.db, w.funds.tithe), 1_000);
    assert.equal(fundBalance(w.db, w.funds.build), 2_500);
    assert.deepEqual(
      verifyBooks(w.db).checks.filter((c) => !c.ok),
      [],
    );
    // the member-numbered line is receipted and attributed; the fund-only line is anonymous with no receipt
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM receipts', [], 0), 1);
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM gifts WHERE member_id IS NULL', [], 0), 1);
    // the same file again
    const again = run(w, text);
    assert.deepEqual([again.applied, again.exceptions, again.duplicates], [0, 0, 6]);
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM gifts', [], 0), 2);
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM exceptions', [], 0), 4);
  });

  it('a wrong member number is never applied: it queues with the fund suggested and a plain reason', async () => {
    const { w } = await setup();
    run(
      w,
      csv(
        row('PBA0000004', '2026-11-16 09:15:00', 400, `${formatMemberNo(77)} TITHE`),
        row('PBA0000005', '2026-11-16 09:16:00', 400, 'M-0001-9 TITHE'),
      ),
    );
    const ex = listExceptions(w.treasurer);
    assert.equal(ex.length, 2);
    assert.match(ex.map((e) => e.why).join(' '), /No member has that number/);
    assert.match(ex.map((e) => e.why).join(' '), /typing mistake/);
    assert.ok(ex.every((e) => e.suggestion?.fundId === w.funds.tithe));
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM gifts', [], 0), 0);
  });

  it('a fuzzy guess is only a suggestion: nothing is recorded until a person confirms it', async () => {
    const { w } = await setup();
    run(w, csv(row('PBA0000003', '2026-11-16 09:10:00', 700, 'BULDING')));
    const [ex] = listExceptions(w.treasurer);
    assert.equal(ex?.suggestion?.fundId, w.funds.build);
    assert.equal(fundBalance(w.db, w.funds.build), 0);
    resolveException(w.treasurer, ex?.id as number, {
      action: 'apply',
      fundId: w.funds.build,
      memberNo: null,
      note: 'Typo for Building fund; the payer confirmed',
    });
    assert.equal(fundBalance(w.db, w.funds.build), 700);
    assert.equal(listExceptions(w.treasurer, 'resolved').length, 1);
    // resolving again, or importing the file again, cannot record it twice
    assert.throws(
      () =>
        resolveException(w.treasurer, ex?.id as number, {
          action: 'apply',
          fundId: w.funds.build,
          memberNo: null,
          note: 'Trying again to apply',
        }),
      /already dealt with/,
    );
    run(w, csv(row('PBA0000003', '2026-11-16 09:10:00', 700, 'BULDING')));
    assert.equal(fundBalance(w.db, w.funds.build), 700);
  });

  it('a person can attribute a queued line to a member by number, or dismiss it with a note', async () => {
    const { w, m1 } = await setup();
    run(
      w,
      csv(
        row('PBA0000005', '2026-11-16 09:20:00', 300, 'help'),
        row('PBA0000006', '2026-11-16 09:25:00', 100, 'oops'),
      ),
    );
    const [a, b] = listExceptions(w.treasurer, 'open');
    assert.throws(
      () =>
        resolveException(w.treasurer, a?.id as number, {
          action: 'apply',
          fundId: w.funds.tithe,
          memberNo: 'M-0001-0',
          note: 'The payer told me their number',
        }),
      /typing mistake/,
    );
    assert.throws(
      () =>
        resolveException(w.treasurer, a?.id as number, {
          action: 'apply',
          fundId: w.funds.tithe,
          memberNo: formatMemberNo(55),
          note: 'The payer told me their number',
        }),
      /No member has that number/,
    );
    assert.throws(
      () => resolveException(w.treasurer, a?.id as number, { action: 'dismiss', note: '' }),
      /Write a note/,
    );
    resolveException(w.treasurer, a?.id as number, {
      action: 'apply',
      fundId: w.funds.tithe,
      memberNo: formatMemberNo(m1.id),
      note: 'The payer told me their number',
    });
    resolveException(w.treasurer, b?.id as number, {
      action: 'dismiss',
      note: 'Sent to the wrong paybill; refunded outside the app',
    });
    assert.equal(get<{ member_id: number }>(w.db, 'SELECT member_id FROM gifts')?.member_id, m1.id);
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM receipts', [], 0), 1);
    assert.equal(listExceptions(w.treasurer, 'dismissed').length, 1);
    assert.equal(
      scalar(w.db, 'SELECT COUNT(*) FROM gifts', [], 0),
      1,
      'a dismissed line records nothing',
    );
  });

  it('unreadable files are refused with a message; only the treasurer can import or see exceptions', async () => {
    const { w } = await setup();
    assert.throws(() => run(w, ''), /file is empty/);
    assert.throws(() => run(w, 'a,b\n1,2'), /must name these columns/);
    for (const c of [w.counter1, w.chair, w.pastor, w.auditor, w.pub]) {
      assert.throws(
        () => importPaybill(c, { filename: 'x', text: csv() }),
        /Your role cannot see that/,
      );
      assert.throws(() => listExceptions(c), /Your role cannot see that/);
    }
  });

  it('a line for a closed month is booked in the open month and flagged; the closed month does not change', async () => {
    const { w } = await setup();
    run(w, csv(row('PBA0000001', '2026-10-20 09:00:00', 1_000, 'TITHE')));
    w.clock.set('2026-11-02');
    closePeriod(w.treasurer, '2026-10');
    run(w, csv(row('PBA0000002', '2026-10-31 23:50:00', 500, 'TITHE')));
    const late = get<{ period: string; late_after_close: number; given_on: string }>(
      w.db,
      `SELECT period, late_after_close, given_on FROM gifts WHERE mpesa_receipt = 'PBA0000002'`,
    );
    assert.deepEqual(
      [late?.period, late?.late_after_close, late?.given_on],
      ['2026-11', 1, '2026-10-31'],
    );
    assert.equal(
      scalar(
        w.db,
        `SELECT SUM(amount_kes) FROM journal_lines WHERE account = 'GIVING' AND entry_id IN (SELECT id FROM journal_entries WHERE period = '2026-10')`,
        [],
        0,
      ),
      1_000,
    );
  });

  it('the account field cannot inject anything: it is stored as short plain text', async () => {
    const { w } = await setup();
    run(
      w,
      csv(
        row(
          'PBA0000001',
          '2026-11-16 09:00:00',
          100,
          '"=HYPERLINK(""http://x"")<script>alert(1)</script>"',
        ),
      ),
    );
    const [ex] = all<{ account_text: string }>(w.db, 'SELECT account_text FROM exceptions');
    assert.ok((ex?.account_text.length ?? 0) <= 60);
  });

  it('a closed month cannot be closed while a line for it is unplaced', async () => {
    const { w } = await setup();
    run(w, csv(row('PBA0000001', '2026-10-20 09:00:00', 100, 'thanks')));
    w.clock.set('2026-11-03');
    assert.throws(() => closePeriod(w.treasurer, '2026-10'), /not placed yet/);
  });
});
