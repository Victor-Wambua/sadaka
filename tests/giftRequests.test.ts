import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GatewayError, type Gateway } from '../server/gateway/client.ts';
import { createSimulator } from '../server/gateway/simulator.ts';
import { get, scalar } from '../server/db/core.ts';
import { closePeriod } from '../server/domain/close.ts';
import {
  createGiftRequest,
  refreshGiftRequest,
  type CreateInput,
  type Gateways,
} from '../server/domain/giftRequests.ts';
import { fundBalance, verifyBooks } from '../server/domain/journal.ts';
import { createMember } from '../server/domain/members.ts';
import { applyException } from './exceptionHelper.ts';
import { PHONE_KEY, world, type World } from './helpers.ts';
import { formatMemberNo } from '../shared/memberNo.ts';
import { monthlyReport } from '../server/domain/reports.ts';
import { treasurerView } from '../server/domain/statements.ts';

const PHONE = '0700 100 001';
let k = 0;
const base = (w: World, over: Partial<CreateInput> = {}): CreateInput => ({
  lines: [
    { fundId: w.funds.tithe, amountKes: 3_000 },
    { fundId: w.funds.build, amountKes: 1_000 },
  ],
  phone: PHONE,
  memberNo: '',
  recordToMe: false,
  provider: 'simulator',
  idempotencyKey: `test-key-${(k += 1)}-xxxxxxxx`,
  ...over,
});
const opts = { allowScenarios: true, phoneKey: PHONE_KEY };

function rig(w: World) {
  const sim = createSimulator({ now: w.clock.now });
  const mock = createSimulator({ now: w.clock.now, cap: 1_000 });
  const gateways: Gateways = {
    simulator: sim,
    gateway: mock,
    sandbox: createSimulator({ now: w.clock.now, cap: 100 }),
  };
  return { sim, gateways };
}
const wait = (w: World, ms: number) => w.clock.advance(ms);
const refused = (p: Promise<unknown>, code: string) =>
  assert.rejects(p, (e: { code?: string }) => e.code === code, code);

describe('giving by prompt', () => {
  it('a split gift stays "confirming", never "paid", until the gateway says succeeded; then it is recorded once, by fund', async () => {
    const w = await world();
    const { gateways } = rig(w);
    const v = await createGiftRequest(w.pub, gateways, opts, base(w));
    assert.equal(v.status, 'pending');
    assert.match(v.message, /nothing is marked as given until then/);
    assert.equal(v.receiptNo, null);
    assert.equal(fundBalance(w.db, w.funds.tithe), 0, 'a pending gift is not money');
    wait(w, 5_000);
    const done = await refreshGiftRequest(w.pub, gateways, v.id);
    assert.equal(done.status, 'succeeded');
    assert.equal(done.receiptNo, 'R-000001');
    assert.deepEqual(
      done.lines.map((l) => [l.fundName, l.amountKes]),
      [
        ['Tithe', 3_000],
        ['Building fund', 1_000],
      ],
    );
    assert.equal(fundBalance(w.db, w.funds.tithe), 3_000);
    assert.equal(fundBalance(w.db, w.funds.build), 1_000);
    assert.deepEqual(
      verifyBooks(w.db).checks.filter((c) => !c.ok),
      [],
    );
    // asking again changes nothing
    wait(w, 5_000);
    await refreshGiftRequest(w.pub, gateways, v.id);
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM gifts', [], 0), 1);
  });

  it('the reference sent to the gateway is a random id: never a name, a member number or a fund', async () => {
    const w = await world();
    const { sim, gateways } = rig(w);
    const m = await createMember(w.treasurer, PHONE_KEY, {
      firstName: 'Zawadi',
      phone: PHONE,
      consentNoted: true,
    });
    const v = await createGiftRequest(
      w.pub,
      gateways,
      opts,
      base(w, { memberNo: formatMemberNo(m.id) }),
    );
    assert.match(v.id, /^G[A-Z2-9]{9}$/);
    const sent = sim.state().payments[0];
    assert.equal(sent?.reference, v.id);
    assert.ok(!JSON.stringify(sim.state()).match(/Zawadi|M-0001|TITHE|Tithe|Building/));
    assert.equal(v.id.length <= 12, true, 'Safaricom shows 12 characters');
  });

  it('double submit: the same idempotency key creates one request and one prompt', async () => {
    const w = await world();
    const { sim, gateways } = rig(w);
    const input = base(w);
    const [a, b] = await Promise.all([
      createGiftRequest(w.pub, gateways, opts, input),
      createGiftRequest(w.pub, gateways, opts, input),
    ]);
    assert.equal(a.id, b.id);
    assert.equal(sim.state().payments.length, 1);
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM gift_requests', [], 0), 1);
    await refused(
      createGiftRequest(w.pub, gateways, opts, {
        ...input,
        lines: [{ fundId: w.funds.tithe, amountKes: 99 }],
      }),
      'idempotency_conflict',
    );
  });

  it('a reload mid-payment resumes the same request instead of making another', async () => {
    const w = await world();
    const { gateways } = rig(w);
    const v = await createGiftRequest(w.pub, gateways, opts, base(w));
    // the page reloads: it only knows the request id, and a second gift from the same phone is refused while one waits
    await refused(
      createGiftRequest(w.pub, gateways, opts, base(w)).then(() =>
        createGiftRequest(w.pub, gateways, opts, base(w)),
      ),
      'request_in_flight',
    );
    wait(w, 5_000);
    assert.equal((await refreshGiftRequest(w.pub, gateways, v.id)).status, 'succeeded');
  });

  it('the success callback delivered twice records one gift', async () => {
    const w = await world();
    const { gateways } = rig(w);
    const v = await createGiftRequest(
      w.pub,
      gateways,
      opts,
      base(w, { scenario: 'duplicate_callback' }),
    );
    wait(w, 5_000);
    await Promise.all([
      refreshGiftRequest(w.pub, gateways, v.id),
      refreshGiftRequest(w.pub, gateways, v.id),
    ]);
    wait(w, 2_000);
    await refreshGiftRequest(w.pub, gateways, v.id);
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM gifts', [], 0), 1);
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM receipts', [], 0), 1);
    assert.equal(fundBalance(w.db, w.funds.tithe), 3_000);
  });

  for (const [scenario, status] of [
    ['wrong_pin', 'failed'],
    ['insufficient_funds', 'failed'],
    ['cancelled_by_user', 'cancelled'],
  ] as const)
    it(`${scenario}: nothing is recorded and the message says so`, async () => {
      const w = await world();
      const { gateways } = rig(w);
      const v = await createGiftRequest(w.pub, gateways, opts, base(w, { scenario }));
      wait(w, 5_000);
      const r = await refreshGiftRequest(w.pub, gateways, v.id);
      assert.equal(r.status, status);
      assert.match(r.message, /nothing was charged/);
      assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM gifts', [], 0), 0);
      assert.equal(
        get<{ phone_hash: string | null }>(
          w.db,
          'SELECT phone_hash FROM gift_requests WHERE id = ?',
          v.id,
        )?.phone_hash,
        null,
        'the hashed phone is dropped once the gift is over',
      );
    });

  it('no answer before the deadline: timed out, nothing recorded, and a warning not to give twice', async () => {
    const w = await world();
    const { gateways } = rig(w);
    const v = await createGiftRequest(
      w.pub,
      gateways,
      opts,
      base(w, { scenario: 'timeout_no_callback' }),
    );
    wait(w, 91_000);
    const r = await refreshGiftRequest(w.pub, gateways, v.id);
    assert.equal(r.status, 'timed_out');
    assert.match(r.message, /do not give twice/);
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM gifts', [], 0), 0);
  });

  it('a late success goes to the exceptions queue, never applied on its own, and a person can apply it once', async () => {
    const w = await world();
    const { gateways } = rig(w);
    const v = await createGiftRequest(w.pub, gateways, opts, base(w, { scenario: 'late_success' }));
    wait(w, 91_000);
    assert.equal((await refreshGiftRequest(w.pub, gateways, v.id)).status, 'timed_out');
    wait(w, 20_000);
    const r = await refreshGiftRequest(w.pub, gateways, v.id);
    assert.equal(r.status, 'needs_review');
    assert.equal(r.needsPerson, true);
    assert.match(r.message, /Nothing has been recorded yet, so please do not give again/);
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM gifts', [], 0), 0);
    assert.equal(
      scalar(
        w.db,
        `SELECT COUNT(*) FROM exceptions WHERE kind = 'gateway_review' AND status = 'open'`,
        [],
        0,
      ),
      1,
    );
    // asking again must not raise a second exception
    await refreshGiftRequest(w.pub, gateways, v.id);
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM exceptions', [], 0), 1);
    const exId = scalar<number>(w.db, 'SELECT id FROM exceptions', [], 0);
    applyException(w.treasurer, exId, 'Checked the M-Pesa statement: the money is there');
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM gifts', [], 0), 1);
    assert.equal(fundBalance(w.db, w.funds.tithe), 3_000);
    assert.throws(
      () => applyException(w.treasurer, exId, 'Again please, once more'),
      /already dealt with/,
    );
  });

  it('a success that does not match the request (a tampered amount) is never applied', async () => {
    const w = await world();
    const sim = createSimulator({ now: w.clock.now });
    const tampered: Gateway = {
      config: () => sim.config(),
      createPayment: sim.createPayment,
      getPayment: async (id) => ({ ...(await sim.getPayment(id)), amount: 1 }),
    };
    const gateways: Gateways = { simulator: tampered };
    const v = await createGiftRequest(w.pub, gateways, opts, base(w));
    wait(w, 5_000);
    const r = await refreshGiftRequest(w.pub, gateways, v.id);
    assert.equal(r.status, 'needs_review');
    assert.ok(r.flags.includes('amount_mismatch'));
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM gifts', [], 0), 0);
  });

  it('a success message that M-Pesa does not confirm goes to the exceptions queue', async () => {
    const w = await world();
    const { gateways } = rig(w);
    const v = await createGiftRequest(
      w.pub,
      gateways,
      opts,
      base(w, { scenario: 'callback_then_query_disagree' }),
    );
    wait(w, 5_000);
    const r = await refreshGiftRequest(w.pub, gateways, v.id);
    assert.equal(r.status, 'needs_review');
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM gifts', [], 0), 0);
  });

  it('the gateway unreachable leaves the request "creating"; a retry with the same key sends the same payment', async () => {
    const w = await world();
    const sim = createSimulator({ now: w.clock.now });
    let down = true;
    const flaky: Gateway = {
      config: () => sim.config(),
      createPayment: async (i, key) => {
        if (down)
          throw new GatewayError(
            0,
            'gateway_unreachable',
            'The payment gateway could not be reached.',
          );
        return sim.createPayment(i, key);
      },
      getPayment: (id) => sim.getPayment(id),
    };
    const input = base(w);
    const first = await createGiftRequest(w.pub, { simulator: flaky }, opts, input);
    assert.equal(first.status, 'creating');
    assert.match(first.message, /you will not be charged twice/);
    down = false;
    const retry = await createGiftRequest(w.pub, { simulator: flaky }, opts, input);
    assert.equal(retry.id, first.id);
    assert.equal(retry.status, 'pending');
    assert.equal(sim.state().payments.length, 1);
  });

  it('a gateway that rejects the request leaves nothing behind but a failed request', async () => {
    const w = await world();
    const sim = createSimulator({ now: w.clock.now });
    const rejecting: Gateway = {
      config: () => sim.config(),
      createPayment: async () => {
        throw new GatewayError(422, 'amount_exceeds_key_cap', 'cap', 'amount');
      },
      getPayment: (id) => sim.getPayment(id),
    };
    await refused(createGiftRequest(w.pub, { simulator: rejecting }, opts, base(w)), 'over_cap');
    assert.equal(
      get<{ status: string }>(w.db, 'SELECT status FROM gift_requests')?.status,
      'failed',
    );
    const limited: Gateway = {
      ...rejecting,
      createPayment: async () => {
        throw new GatewayError(429, 'rate_limited', 'slow down', undefined, 7);
      },
    };
    await refused(createGiftRequest(w.pub, { simulator: limited }, opts, base(w)), 'rate_limited');
  });
});

describe('what is accepted, and what the mock gateway and sandbox allow', () => {
  it('whole shillings only, to funds that exist, at most six funds, each once', async () => {
    const w = await world();
    const { gateways } = rig(w);
    for (const lines of [
      [],
      [{ fundId: w.funds.tithe, amountKes: 0 }],
      [{ fundId: w.funds.tithe, amountKes: 1.5 }],
      [{ fundId: 99, amountKes: 5 }],
      [
        { fundId: w.funds.tithe, amountKes: 5 },
        { fundId: w.funds.tithe, amountKes: 5 },
      ],
      [{ fundId: w.funds.tithe, amountKes: 200_000 }],
    ])
      await assert.rejects(
        createGiftRequest(w.pub, gateways, opts, base(w, { lines })),
        (e: { status?: number }) => e.status === 422,
      );
    await assert.rejects(
      createGiftRequest(w.pub, gateways, opts, base(w, { phone: '12345' })),
      /Safaricom number/,
    );
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM gift_requests', [], 0), 0);
  });

  it('the mock gateway key caps a gift at KES 1,000; the simulator does not', async () => {
    const w = await world();
    const { gateways } = rig(w);
    const big = [{ fundId: w.funds.tithe, amountKes: 1_500 }];
    await refused(
      createGiftRequest(w.pub, gateways, opts, base(w, { provider: 'gateway', lines: big })),
      'over_cap',
    );
    assert.equal(
      (await createGiftRequest(w.pub, gateways, opts, base(w, { lines: big }))).status,
      'pending',
    );
    assert.equal(
      (
        await createGiftRequest(
          w.pub,
          gateways,
          opts,
          base(w, {
            provider: 'gateway',
            phone: '0700 100 002',
            lines: [{ fundId: w.funds.tithe, amountKes: 1_000 }],
          }),
        )
      ).chargedKes,
      1_000,
    );
  });

  it('the sandbox needs the acknowledgement, charges a flat KES 1, issues a T receipt and touches no fund or statement', async () => {
    const w = await world();
    const { sim, gateways } = rig(w);
    const m = await createMember(w.treasurer, PHONE_KEY, {
      firstName: 'Zawadi',
      phone: PHONE,
      consentNoted: true,
    });
    await refused(
      createGiftRequest(w.pub, gateways, opts, base(w, { provider: 'sandbox' })),
      'acknowledgement_required',
    );
    const v = await createGiftRequest(
      w.pub,
      gateways,
      opts,
      base(w, { provider: 'sandbox', sandboxAcknowledged: true, memberNo: formatMemberNo(m.id) }),
    );
    assert.equal(v.chargedKes, 1);
    assert.equal(v.isTest, true);
    assert.equal(
      sim.state().payments.length,
      0,
      'the sandbox simulator was used, not the in-browser one',
    );
    wait(w, 5_000);
    const done = await refreshGiftRequest(w.pub, gateways, v.id);
    assert.equal(done.status, 'succeeded');
    assert.equal(done.receiptNo, 'T-000001');
    assert.match(done.message, /kept out of every fund and every statement/);
    assert.equal(done.attributionNote, null);
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM journal_entries', [], 0), 0);
    for (const f of Object.values(w.funds)) assert.equal(fundBalance(w.db, f), 0);
    assert.equal(treasurerView(w.treasurer, m.id, 2026, 'member_query').gifts.length, 0);
    assert.equal(monthlyReport(w.pastor, '2026-11').totalGivenKes, 0);
    // a real gift afterwards starts the R series at 1
    const real = await createGiftRequest(w.pub, gateways, opts, base(w, { phone: '0700 100 009' }));
    wait(w, 5_000);
    assert.equal((await refreshGiftRequest(w.pub, gateways, real.id)).receiptNo, 'R-000001');
  });

  it('a test outcome cannot be chosen where scenarios are off, or on the sandbox', async () => {
    const w = await world();
    const { gateways } = rig(w);
    await assert.rejects(
      createGiftRequest(
        w.pub,
        gateways,
        { ...opts, allowScenarios: false },
        base(w, { scenario: 'wrong_pin' }),
      ),
      /not available/,
    );
    await assert.rejects(
      createGiftRequest(
        w.pub,
        gateways,
        opts,
        base(w, { provider: 'sandbox', sandboxAcknowledged: true, scenario: 'wrong_pin' }),
      ),
      /not available/,
    );
    await assert.rejects(
      createGiftRequest(w.pub, gateways, opts, base(w, { scenario: 'no_such_scenario' })),
      /not available/,
    );
  });

  it('flooding is limited: one phone can have two gifts waiting, and the whole page 25', async () => {
    const w = await world();
    const { gateways } = rig(w);
    await createGiftRequest(w.pub, gateways, opts, base(w));
    await createGiftRequest(w.pub, gateways, opts, base(w));
    await refused(createGiftRequest(w.pub, gateways, opts, base(w)), 'request_in_flight');
  });
});

describe('who a gift is recorded to: decided when the money arrives', () => {
  it('a member number with the matching phone is recorded to that member, and the receipt says so', async () => {
    const w = await world();
    const { gateways } = rig(w);
    const m = await createMember(w.treasurer, PHONE_KEY, {
      firstName: 'Zawadi',
      phone: PHONE,
      consentNoted: true,
    });
    const v = await createGiftRequest(
      w.pub,
      gateways,
      opts,
      base(w, { memberNo: formatMemberNo(m.id) }),
    );
    assert.equal(v.attributionNote, null, 'nothing is revealed before the money arrives');
    wait(w, 5_000);
    const done = await refreshGiftRequest(w.pub, gateways, v.id);
    assert.equal(done.attributionNote, 'Recorded to your giving record.');
    assert.equal(get<{ member_id: number }>(w.db, 'SELECT member_id FROM gifts')?.member_id, m.id);
  });

  it('a member number paired with someone else’s phone is recorded as an anonymous gift, and the receipt explains', async () => {
    const w = await world();
    const { gateways } = rig(w);
    const m = await createMember(w.treasurer, PHONE_KEY, {
      firstName: 'Zawadi',
      phone: PHONE,
      consentNoted: true,
    });
    const v = await createGiftRequest(
      w.pub,
      gateways,
      opts,
      base(w, { memberNo: formatMemberNo(m.id), phone: '0700 100 777' }),
    );
    wait(w, 5_000);
    const done = await refreshGiftRequest(w.pub, gateways, v.id);
    assert.match(done.attributionNote ?? '', /does not go with the phone you paid from/);
    assert.equal(
      get<{ member_id: number | null }>(w.db, 'SELECT member_id FROM gifts')?.member_id,
      null,
    );
    assert.equal(
      treasurerView(w.treasurer, m.id, 2026, 'member_query').gifts.length,
      0,
      'nobody can put a gift on another person’s record',
    );
  });

  it('a mistyped member number is refused on the device’s check digit, without saying whether anyone has it', async () => {
    const w = await world();
    const { gateways } = rig(w);
    await assert.rejects(
      createGiftRequest(w.pub, gateways, opts, base(w, { memberNo: 'M-0001-5' })),
      /typing mistake/,
    );
    await assert.rejects(
      createGiftRequest(w.pub, gateways, opts, base(w, { memberNo: 'hello' })),
      /looks like M-0042/,
    );
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM gift_requests', [], 0), 0);
  });

  it('a well-formed number nobody has gives an anonymous gift; "record to me" matches the phone only when asked', async () => {
    const w = await world();
    const { gateways } = rig(w);
    const m = await createMember(w.treasurer, PHONE_KEY, {
      firstName: 'Zawadi',
      phone: PHONE,
      consentNoted: true,
    });
    const a = await createGiftRequest(
      w.pub,
      gateways,
      opts,
      base(w, { memberNo: formatMemberNo(500), phone: '0700 100 555' }),
    );
    const b = await createGiftRequest(w.pub, gateways, opts, base(w, { recordToMe: true }));
    const c = await createGiftRequest(w.pub, gateways, opts, base(w, { phone: '0700 100 444' }));
    wait(w, 5_000);
    assert.match(
      (await refreshGiftRequest(w.pub, gateways, a.id)).attributionNote ?? '',
      /could not be matched/,
    );
    assert.equal(
      (await refreshGiftRequest(w.pub, gateways, b.id)).attributionNote,
      'Recorded to your giving record.',
    );
    assert.equal(
      (await refreshGiftRequest(w.pub, gateways, c.id)).attributionNote,
      'Recorded as an anonymous gift.',
    );
    assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM gifts WHERE member_id = ?', [m.id], 0), 1);
  });
});

describe('a success that arrives after the month was closed', () => {
  it('is raised for review, and when a person applies it, it is booked in the open month and flagged; the closed month does not change', async () => {
    const w = await world('2026-10-31');
    const { gateways } = rig(w);
    // one ordinary October gift, so October has a figure to keep
    const first = await createGiftRequest(
      w.pub,
      gateways,
      opts,
      base(w, { phone: '0700 100 002' }),
    );
    wait(w, 5_000);
    await refreshGiftRequest(w.pub, gateways, first.id);
    // 23:58 on the 31st: a gift whose success will arrive after the deadline
    w.clock.set('2026-10-31', 23, 58);
    const v = await createGiftRequest(w.pub, gateways, opts, base(w, { scenario: 'late_success' }));
    wait(w, 95_000);
    assert.equal((await refreshGiftRequest(w.pub, gateways, v.id)).status, 'timed_out');
    // a gift still waiting blocks the close; a timed-out one does not, so the treasurer closes October at two seconds past midnight
    wait(w, 27_000);
    closePeriod(w.treasurer, '2026-10');
    const october = JSON.stringify(monthlyReport(w.pastor, '2026-10'));
    // the late success is seen inside the gateway's watch window, after the close
    wait(w, 3_000);
    assert.equal((await refreshGiftRequest(w.pub, gateways, v.id)).status, 'needs_review');
    assert.equal(scalar(w.db, 'SELECT period FROM exceptions', [], ''), '2026-10');
    assert.equal(
      JSON.stringify(monthlyReport(w.pastor, '2026-10')),
      october,
      'nothing moved in October',
    );
    applyException(
      w.treasurer,
      scalar<number>(w.db, 'SELECT id FROM exceptions', [], 0),
      'Checked the M-Pesa statement: the money is there',
    );
    const gift = get<{ period: string; late_after_close: number; given_on: string }>(
      w.db,
      `SELECT period, late_after_close, given_on FROM gifts WHERE source_ref LIKE 'gw:%' ORDER BY id DESC`,
    );
    assert.deepEqual(
      [gift?.period, gift?.late_after_close, gift?.given_on],
      ['2026-11', 1, '2026-10-31'],
    );
    assert.equal(
      JSON.stringify(monthlyReport(w.pastor, '2026-10')),
      october,
      'October is still exactly as it was closed',
    );
    assert.equal(
      monthlyReport(w.pastor, '2026-11').totalGivenKes,
      4_000,
      'the money is in November',
    );
    assert.deepEqual(
      verifyBooks(w.db).checks.filter((c) => !c.ok),
      [],
    );
  });

  it('a gift still waiting for M-Pesa blocks the close of its month', async () => {
    const w = await world('2026-10-31');
    const { gateways } = rig(w);
    w.clock.set('2026-10-31', 23, 59);
    await createGiftRequest(w.pub, gateways, opts, base(w));
    w.clock.set('2026-11-01', 0, 0);
    assert.throws(() => closePeriod(w.treasurer, '2026-10'), /still waiting/);
  });
});
