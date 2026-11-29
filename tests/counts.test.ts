import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { all, get, insert, scalar } from '../server/db/core.ts';
import {
  addCountNote,
  countDetail,
  listCounts,
  signCount,
  startCount,
  submitEntry,
} from '../server/domain/counts.ts';
import { verifyBooks, fundBalance } from '../server/domain/journal.ts';
import { createMember } from '../server/domain/members.ts';
import { PHONE_KEY, world, type World } from './helpers.ts';

const SUNDAY = '2026-11-15';
const refused = (fn: () => unknown, code: string) =>
  assert.throws(fn, (e: { code?: string }) => e.code === code, `expected ${code}`);

async function setup() {
  const w = await world();
  const m1 = await createMember(w.treasurer, PHONE_KEY, {
    firstName: 'Zawadi',
    phone: '0700 100 001',
    consentNoted: true,
  });
  const m2 = await createMember(w.treasurer, PHONE_KEY, { firstName: 'Juma', consentNoted: true });
  const id = startCount(w.counter1, { serviceId: w.serviceId, serviceDate: SUNDAY });
  const lines = (w: World, extra = 0) => [
    { fundId: w.funds.general, memberId: null, amountKes: 4_000 },
    { fundId: w.funds.build, memberId: null, amountKes: 1_500 },
    { fundId: w.funds.tithe, memberId: m1.id, amountKes: 3_000 + extra },
    { fundId: w.funds.build, memberId: m1.id, amountKes: 1_000 },
    { fundId: w.funds.tithe, memberId: m2.id, amountKes: 500 },
  ];
  return { w, m1, m2, id, lines };
}

describe('the Sunday count: two different counters, blind, signed', () => {
  it('agreement, two signatures, then one cash entry, gifts, receipts and journal entries', async () => {
    const { w, m1, id, lines } = await setup();
    assert.equal(submitEntry(w.counter1, id, { lines: lines(w) }).status, 'awaiting_second');
    assert.equal(submitEntry(w.counter2, id, { lines: lines(w) }).status, 'agreed');
    assert.equal(
      scalar(w.db, 'SELECT COUNT(*) FROM cash_entries', [], 0),
      0,
      'agreement alone posts nothing',
    );
    assert.equal(signCount(w.counter1, id).posted, false);
    assert.equal(fundBalance(w.db, w.funds.tithe), 0);
    const done = signCount(w.counter2, id);
    assert.deepEqual([done.posted, done.totalKes, done.status], [true, 10_000, 'signed']);
    assert.equal(fundBalance(w.db, w.funds.general), 4_000);
    assert.equal(fundBalance(w.db, w.funds.build), 2_500);
    assert.equal(fundBalance(w.db, w.funds.tithe), 3_500);
    // envelope gifts are attributed and receipted; the loose offering is anonymous and has no receipt
    assert.equal(
      scalar(w.db, `SELECT COUNT(*) FROM gifts WHERE method = 'cash_envelope'`, [], 0),
      2,
    );
    assert.equal(
      scalar(
        w.db,
        `SELECT COUNT(*) FROM gifts WHERE method = 'cash_loose' AND member_id IS NULL`,
        [],
        0,
      ),
      1,
    );
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM receipts', [], 0), 2);
    const m1gift = get<{ total_kes: number }>(
      w.db,
      'SELECT total_kes FROM gifts WHERE member_id = ?',
      m1.id,
    );
    assert.equal(m1gift?.total_kes, 4_000);
    assert.deepEqual(
      verifyBooks(w.db).checks.filter((c) => !c.ok),
      [],
    );
    assert.equal(countDetail(w.counter1, id).status, 'signed');
  });

  it('one person cannot be both counters', async () => {
    const { w, id, lines } = await setup();
    submitEntry(w.counter1, id, { lines: lines(w) });
    refused(() => submitEntry(w.counter1, id, { lines: lines(w) }), 'same_person');
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM count_entries', [], 0), 1);
  });

  it('only a counter can enter or sign: the treasurer, the committee and the pastor cannot be a counter', async () => {
    const { w, id, lines } = await setup();
    for (const c of [w.treasurer, w.chair, w.pastor, w.auditor, w.pub]) {
      assert.throws(() => submitEntry(c, id, { lines: lines(w) }), /Your role cannot see that/);
      assert.throws(() => signCount(c, id), /Your role cannot see that/);
    }
    // and the database agrees: an entry from a non-counter cannot be written
    assert.throws(
      () =>
        insert(
          w.db,
          `INSERT INTO count_entries (count_id, round, counter_id, submitted_at) VALUES (?,1,?,?)`,
          id,
          w.treasurer.actor.id as number,
          w.clock.now(),
        ),
      /only a cash counter/,
    );
  });

  it('a difference is kept as a review note, nothing is posted, and a recount that agrees can be signed', async () => {
    const { w, id, lines } = await setup();
    submitEntry(w.counter1, id, { lines: lines(w) });
    const r = submitEntry(w.counter2, id, { lines: lines(w, 1_000) });
    assert.equal(r.status, 'disagree');
    const d = countDetail(w.counter1, id);
    assert.equal(d.comparison?.differences.length, 1);
    assert.deepEqual(
      [d.comparison?.differences[0]?.a, d.comparison?.differences[0]?.b],
      [3_000, 4_000],
    );
    assert.equal(d.notes.filter((n) => n.kind === 'difference').length, 1);
    refused(() => signCount(w.counter1, id), 'not_agreed');
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM gifts', [], 0), 0);
    // round 2
    assert.equal(
      submitEntry(w.counter1, id, { lines: lines(w), note: 'Recounted: the envelope was 3,000' })
        .round,
      2,
    );
    assert.equal(submitEntry(w.counter2, id, { lines: lines(w) }).status, 'agreed');
    signCount(w.counter1, id);
    signCount(w.counter2, id);
    assert.equal(fundBalance(w.db, w.funds.tithe), 3_500);
    // both rounds' entries and the difference note remain on record
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM count_entries', [], 0), 4);
  });

  it('five disagreeing rounds stop the count: nothing posts and nothing more can be entered', async () => {
    const { w, id, lines } = await setup();
    for (let r = 1; r <= 5; r += 1) {
      submitEntry(w.counter1, id, { lines: lines(w) });
      submitEntry(w.counter2, id, { lines: lines(w, 100 * r) });
    }
    assert.equal(countDetail(w.counter1, id).status, 'stuck');
    refused(() => submitEntry(w.counter1, id, { lines: lines(w) }), 'stuck');
    refused(() => signCount(w.counter1, id), 'not_agreed');
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM cash_entries', [], 0), 0);
  });

  it('blind: the second counter cannot read the first counter’s figures until both are in', async () => {
    const { w, id, lines } = await setup();
    submitEntry(w.counter1, id, { lines: lines(w) });
    assert.equal(countDetail(w.counter2, id).entries.length, 0);
    assert.equal(countDetail(w.counter1, id).entries.length, 1);
    assert.equal(
      countDetail(w.chair, id).entries.length,
      0,
      'the committee sees nothing until both are in',
    );
    submitEntry(w.counter2, id, { lines: lines(w) });
    assert.equal(countDetail(w.counter2, id).entries.length, 2);
  });

  it('the committee and auditor see totals per fund, never the member numbers of envelopes', async () => {
    const { w, id, lines } = await setup();
    submitEntry(w.counter1, id, { lines: lines(w) });
    submitEntry(w.counter2, id, { lines: lines(w) });
    for (const c of [w.chair, w.auditor]) {
      const d = countDetail(c, id);
      assert.ok(d.entries.length === 2);
      assert.ok(d.entries.every((e) => e.lines.every((l) => l.memberNo === null)));
    }
    assert.ok(countDetail(w.treasurer, id).entries[0]?.lines.some((l) => l.memberNo !== null));
    assert.throws(() => countDetail(w.pastor, id), /Your role cannot see that/);
  });

  it('a counter who did not enter the round cannot sign it, and nobody signs twice', async () => {
    const { w, id, lines } = await setup();
    const extra = w.as({
      id: insert(
        w.db,
        `INSERT INTO users (username, name, role, pin_hash, created_at) VALUES ('c3','Third','counter','x',?)`,
        w.clock.now(),
      ),
      name: 'Third',
      role: 'counter',
    });
    submitEntry(w.counter1, id, { lines: lines(w) });
    submitEntry(w.counter2, id, { lines: lines(w) });
    refused(() => signCount(extra, id), 'not_your_count');
    signCount(w.counter1, id);
    refused(() => signCount(w.counter1, id), 'already_signed_by_you');
    // the database: a cash entry for the same person twice, or for a count they did not both sign, is refused
    assert.throws(
      () =>
        insert(
          w.db,
          `INSERT INTO cash_entries (count_id, round, counter_a, counter_b, total_kes, posted_at) VALUES (?,1,?,?,10000,?)`,
          id,
          w.counter1.actor.id as number,
          w.counter1.actor.id as number,
          w.clock.now(),
        ),
      /two different counters/,
    );
    assert.throws(
      () =>
        insert(
          w.db,
          `INSERT INTO cash_entries (count_id, round, counter_a, counter_b, total_kes, posted_at) VALUES (?,1,?,?,10000,?)`,
          id,
          w.counter1.actor.id as number,
          w.counter2.actor.id as number,
          w.clock.now(),
        ),
      /must have signed/,
    );
  });

  it('the database refuses a cash entry for counts that do not agree, even when both signed', async () => {
    const { w, id, lines } = await setup();
    submitEntry(w.counter1, id, { lines: lines(w) });
    submitEntry(w.counter2, id, { lines: lines(w, 500) });
    // forge both signatures on the disagreeing round
    for (const c of [w.counter1, w.counter2])
      insert(
        w.db,
        `INSERT INTO count_signoffs (count_id, round, counter_id, signed_at) VALUES (?,1,?,?)`,
        id,
        c.actor.id as number,
        w.clock.now(),
      );
    assert.throws(
      () =>
        insert(
          w.db,
          `INSERT INTO cash_entries (count_id, round, counter_a, counter_b, total_kes, posted_at) VALUES (?,1,?,?,1,?)`,
          id,
          w.counter1.actor.id as number,
          w.counter2.actor.id as number,
          w.clock.now(),
        ),
      /do not agree/,
    );
  });

  it('input is checked: whole shillings, known funds, active members, at least one line', async () => {
    const { w, id } = await setup();
    assert.throws(() => submitEntry(w.counter1, id, { lines: [] }), /at least one amount/);
    assert.throws(
      () =>
        submitEntry(w.counter1, id, {
          lines: [{ fundId: w.funds.general, memberId: null, amountKes: 0 }],
        }),
      /whole number/,
    );
    assert.throws(
      () => submitEntry(w.counter1, id, { lines: [{ fundId: 999, memberId: null, amountKes: 5 }] }),
      /fund does not exist/,
    );
    assert.throws(
      () =>
        submitEntry(w.counter1, id, {
          lines: [{ fundId: w.funds.general, memberId: 9999, amountKes: 5 }],
        }),
      /not in use/,
    );
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM count_entries', [], 0), 0);
  });

  it('a count is for a service that has happened, and starting it twice returns the same count', async () => {
    const { w, id } = await setup();
    assert.equal(startCount(w.counter2, { serviceId: w.serviceId, serviceDate: SUNDAY }), id);
    assert.throws(
      () => startCount(w.counter1, { serviceId: w.serviceId, serviceDate: '2026-11-22' }),
      /has happened/,
    );
    assert.throws(
      () => startCount(w.counter1, { serviceId: w.serviceId, serviceDate: '2026-01-04' }),
      /too long ago/,
    );
    assert.throws(
      () => startCount(w.counter1, { serviceId: 99, serviceDate: SUNDAY }),
      /Choose a service/,
    );
  });

  it('a count in a closed month cannot be started or entered', async () => {
    const { w, id, lines } = await setup();
    submitEntry(w.counter1, id, { lines: lines(w) });
    w.clock.set('2026-12-02');
    // November is over: close it by hand, the way the domain would once the count is signed
    insert(
      w.db,
      `INSERT INTO periods (period, status, changed_at) VALUES ('2026-11','closed',?)`,
      w.clock.now(),
    );
    assert.throws(() => submitEntry(w.counter2, id, { lines: lines(w) }), /closed/);
    assert.throws(
      () => startCount(w.counter1, { serviceId: w.serviceId, serviceDate: '2026-11-08' }),
      /closed/,
    );
  });

  it('notes can be added until the count is signed, and the list shows each person only their own progress', async () => {
    const { w, id, lines } = await setup();
    addCountNote(w.counter2, id, 'The loose offering bag was damp');
    submitEntry(w.counter1, id, { lines: lines(w) });
    const l1 = listCounts(w.counter1).find((c) => c.id === id);
    const l2 = listCounts(w.counter2).find((c) => c.id === id);
    assert.deepEqual([l1?.youEntered, l2?.youEntered], [true, false]);
    submitEntry(w.counter2, id, { lines: lines(w) });
    signCount(w.counter1, id);
    signCount(w.counter2, id);
    assert.throws(() => addCountNote(w.counter1, id, 'Too late for this'), /signed count/);
    assert.equal(all(w.db, 'SELECT id FROM count_notes WHERE kind = ?', 'note').length, 1);
  });
});
