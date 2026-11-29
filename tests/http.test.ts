import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { scalar } from '../server/db/core.ts';
import { DEMO_PIN } from '../server/seed/seed.ts';
import { formatMemberNo } from '../shared/memberNo.ts';
import { rig } from './httpHelpers.ts';

describe('sign-in and sessions', () => {
  it('signs in with a username and PIN, sets a session cookie that scripts cannot read, and signs out', async () => {
    const r = await rig();
    const c = await r.client();
    const res = await c.signIn('treasurer');
    assert.equal(res.status, 200);
    const cookie = res.headers.getSetCookie().join(';');
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Secure/);
    assert.match(cookie, /SameSite=Strict/);
    assert.equal(res.body.data.user.role, 'treasurer');
    assert.equal((await c.get('/api/auth/me')).body.data.user.name, 'Njeri');
    await c.post('/api/auth/logout', {});
    assert.equal((await c.get('/api/auth/me')).status, 401);
  });

  it('a wrong PIN and an unknown user look the same; five wrong tries lock the account with a back-off', async () => {
    const r = await rig();
    const c = await r.client();
    const a = await c.signIn('treasurer', '000000');
    const b = await c.signIn('nobody', '000000');
    assert.deepEqual([a.status, b.status, a.body.error.message], [401, 401, b.body.error.message]);
    for (let i = 0; i < 4; i += 1) await c.signIn('treasurer', '000000');
    const locked = await c.signIn('treasurer', DEMO_PIN);
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers.get('retry-after')) > 0);
    r.clock.advance(31_000);
    assert.equal((await c.signIn('treasurer', DEMO_PIN)).status, 200);
  });

  it('a session ends after 15 minutes without activity and says why', async () => {
    const r = await rig();
    const c = await r.client('treasurer');
    r.clock.advance(14 * 60_000);
    assert.equal((await c.get('/api/overview')).status, 200);
    r.clock.advance(16 * 60_000);
    const idle = await c.get('/api/overview');
    assert.equal(idle.status, 401);
    assert.equal(idle.body.error.code, 'session_locked');
  });

  it('a session never lasts more than 12 hours, even with activity', async () => {
    const r = await rig();
    const c = await r.client('treasurer');
    for (let i = 0; i < 52; i += 1) {
      r.clock.advance(14 * 60_000);
      await c.get('/api/overview');
    }
    assert.equal((await c.get('/api/overview')).status, 401);
  });

  it('state-changing requests need the CSRF token and a same-site origin', async () => {
    const r = await rig();
    const c = await r.client('treasurer');
    const noToken = await c.call(
      'POST',
      '/api/funds',
      { code: 'X1', name: 'Some fund', restricted: false },
      { 'x-csrf-token': 'wrong-token' },
    );
    assert.equal(noToken.status, 403);
    const crossOrigin = await c.call(
      'POST',
      '/api/funds',
      { code: 'X1', name: 'Some fund', restricted: false },
      { origin: 'https://evil.example' },
    );
    assert.equal(crossOrigin.status, 403);
    assert.equal(
      (await c.post('/api/funds', { code: 'X1', name: 'Some fund', restricted: false })).status,
      201,
    );
  });

  it('security headers are on every response', async () => {
    const r = await rig();
    const res = await (await r.client()).get('/api/health');
    assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'self'/);
    assert.match(res.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.match(res.headers.get('strict-transport-security') ?? '', /max-age/);
    assert.match(res.headers.get('permissions-policy') ?? '', /camera=\(\)/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(res.headers.get('x-request-id'));
  });

  it('every staff route refuses a request with no session', async () => {
    const r = await rig();
    const c = await r.client();
    const open = new Set([
      '/api/health',
      '/api/public/info',
      '/api/public/gifts',
      '/api/public/gifts/:id',
      '/api/public/statement',
      '/api/auth/login',
      '/api/auth/logout',
    ]);
    for (const x of r.app.routes) {
      if (
        x.method === 'ALL' ||
        !x.path.startsWith('/api/') ||
        x.path.includes('*') ||
        open.has(x.path)
      )
        continue;
      const res = await c.call(
        x.method,
        x.path.replace(':id', '1').replace(':period', '2026-10'),
        x.method === 'GET' ? undefined : {},
      );
      assert.equal(res.status, 401, `${x.method} ${x.path}`);
    }
  });
});

describe('role checks on the server, for every action', () => {
  const matrix: [string, string, string, unknown, string[]][] = [
    // [who, method, path, body, roles that must be refused]
    [
      'treasurer-only: members list',
      'GET',
      '/api/members',
      undefined,
      ['counter1', 'chair', 'pastor', 'auditor'],
    ],
    [
      'treasurer-only: import',
      'POST',
      '/api/imports',
      { text: 'x' },
      ['counter1', 'chair', 'pastor', 'auditor'],
    ],
    [
      'treasurer-only: close month',
      'POST',
      '/api/periods/2026-10/close',
      {},
      ['counter1', 'chair', 'pastor', 'auditor'],
    ],
    [
      'committee-only: reopen month',
      'POST',
      '/api/periods/2026-10/reopen',
      { reason: 'A long enough reason' },
      ['treasurer', 'counter1', 'pastor', 'auditor'],
    ],
    [
      'counter-only: sign a count',
      'POST',
      '/api/counts/1/sign',
      {},
      ['treasurer', 'chair', 'pastor', 'auditor'],
    ],
    [
      'counter-only: enter a count',
      'POST',
      '/api/counts/1/entries',
      { lines: [{ fundId: 1, memberId: null, amountKes: 1 }] },
      ['treasurer', 'chair', 'pastor', 'auditor'],
    ],
    [
      'propose expense',
      'POST',
      '/api/expenses',
      {
        fundId: 1,
        category: 'supplies',
        amountKes: 1,
        paidFrom: 'mpesa',
        payee: 'Shop',
        spentOn: '2026-11-10',
      },
      ['counter1', 'pastor', 'auditor'],
    ],
    [
      'decide expense',
      'POST',
      '/api/expenses/1/decide',
      { approve: true, reason: 'fine' },
      ['counter1', 'pastor', 'auditor'],
    ],
    [
      'propose transfer',
      'POST',
      '/api/transfers',
      { fromFundId: 1, toFundId: 2, amountKes: 1, reason: 'a perfectly good reason' },
      ['counter1', 'chair', 'pastor', 'auditor'],
    ],
    [
      'decide transfer',
      'POST',
      '/api/transfers/1/decide',
      { approve: true, reason: 'fine' },
      ['treasurer', 'counter1', 'pastor', 'auditor'],
    ],
    [
      'set-up: funds',
      'POST',
      '/api/funds',
      { code: 'ZZ', name: 'Zed fund', restricted: false },
      ['counter1', 'chair', 'pastor', 'auditor'],
    ],
    [
      'set-up: users',
      'POST',
      '/api/users',
      { username: 'new1', name: 'New One', role: 'counter', pin: '123456' },
      ['counter1', 'chair', 'pastor', 'auditor'],
    ],
    ['audit log', 'GET', '/api/audit', undefined, ['counter1', 'chair', 'pastor']],
    ['books check', 'GET', '/api/books', undefined, ['counter1', 'chair', 'pastor']],
    ['counts list', 'GET', '/api/counts', undefined, ['pastor']],
    ['reports', 'GET', '/api/reports/monthly?period=2026-10', undefined, ['counter1']],
  ];
  for (const [label, method, path, body, refused] of matrix)
    it(`${label}: refused for ${refused.join(', ')}`, async () => {
      const r = await rig();
      for (const who of refused) {
        const c = await r.client(who);
        const res = await c.call(method, path, body);
        assert.equal(
          res.status,
          403,
          `${who} ${method} ${path} -> ${res.status} ${JSON.stringify(res.body)}`,
        );
      }
    });
});

describe('requests: idempotency, validation, size', () => {
  it('a create needs an Idempotency-Key; the same key and body returns the first answer; a different body is refused', async () => {
    const r = await rig();
    const c = await r.client('treasurer');
    const body = { code: 'NEWF', name: 'New fund', restricted: false };
    const noKey = await c.call('POST', '/api/funds', body, { 'Idempotency-Key': 'short' });
    assert.equal(noKey.body.error.code, 'idempotency_key_required');
    const a = await c.call('POST', '/api/funds', body, { 'Idempotency-Key': 'key-for-new-fund-1' });
    const b = await c.call('POST', '/api/funds', body, { 'Idempotency-Key': 'key-for-new-fund-1' });
    assert.deepEqual(
      [a.status, b.status, b.headers.get('idempotent-replayed')],
      [201, 201, 'true'],
    );
    assert.equal(a.body.data.id, b.body.data.id);
    const diff = await c.call(
      'POST',
      '/api/funds',
      { ...body, name: 'Other name' },
      { 'Idempotency-Key': 'key-for-new-fund-1' },
    );
    assert.equal(diff.body.error.code, 'idempotency_conflict');
    assert.equal(scalar(r.db, `SELECT COUNT(*) FROM funds WHERE code = 'NEWF'`, [], 0), 1);
  });

  it('concurrent repeats of one create make one record', async () => {
    const r = await rig();
    const c = await r.client('treasurer');
    const body = { firstName: 'Concurrent', consentNoted: true };
    const out = await Promise.all(
      [1, 2, 3].map(() =>
        c.call('POST', '/api/members', body, { 'Idempotency-Key': 'same-key-for-three' }),
      ),
    );
    assert.deepEqual(
      out.map((x) => x.status),
      [201, 201, 201],
    );
    assert.equal(
      scalar(r.db, `SELECT COUNT(*) FROM members WHERE first_name = 'Concurrent'`, [], 0),
      1,
    );
  });

  it('unknown fields, bad JSON, wrong types and oversized bodies are refused with a message and change nothing', async () => {
    const r = await rig();
    const c = await r.client('treasurer');
    assert.equal(
      (await c.post('/api/funds', { code: 'AB', name: 'Alpha', restricted: false, extra: 1 })).body
        .error.field,
      'extra',
    );
    assert.equal((await c.call('POST', '/api/funds', 'not json')).status, 400);
    assert.equal(
      (await c.post('/api/funds', { code: 'AB', name: 5, restricted: false })).status,
      400,
    );
    const big = await c.call('POST', '/api/funds', 'x'.repeat(1_100_000), {
      'content-length': '1100000',
    });
    assert.equal(big.status, 413);
    assert.equal(scalar(r.db, `SELECT COUNT(*) FROM funds WHERE code = 'AB'`, [], 0), 0);
  });

  it('an error never shows a stack trace, SQL or a path', async () => {
    const r = await rig();
    const c = await r.client('treasurer');
    for (const res of [
      await c.get('/api/nothing'),
      await c.get('/api/members/abc'),
      await c.post('/api/expenses', {
        fundId: 999,
        category: 'supplies',
        amountKes: 1,
        paidFrom: 'mpesa',
        payee: 'Shop',
        spentOn: '2026-11-10',
      }),
    ]) {
      const text = JSON.stringify(res.body);
      assert.ok(!/at .*\.ts|SELECT|INSERT|node_modules|sqlite/i.test(text), text);
    }
  });
});

describe('the expense dry-run over HTTP', () => {
  it('answers with the rule that would refuse an off-purpose expense, using only the four fields it needs', async () => {
    const r = await rig();
    const c = await r.client('treasurer');
    const bad = await c.post('/api/expenses/check', {
      fundId: 3,
      category: 'utilities',
      amountKes: 500,
      paidFrom: 'mpesa',
    });
    assert.equal(bad.status, 200);
    assert.equal(bad.body.data.ok, false);
    assert.equal(bad.body.data.code, 'off_purpose');
    assert.equal(
      (
        await c.post('/api/expenses/check', {
          fundId: 3,
          category: 'construction',
          amountKes: 500,
          paidFrom: 'mpesa',
        })
      ).body.data.ok,
      true,
    );
    assert.equal(
      (
        await c.post('/api/expenses/check', {
          fundId: 3,
          category: 'construction',
          amountKes: 500,
          paidFrom: 'mpesa',
          payee: 'x',
        })
      ).status,
      400,
    );
  });
});

describe('the public giving flow over HTTP', () => {
  it('shows the funds, gives by prompt with a split, polls, and gets a receipt; a second tap with the same key does nothing new', async () => {
    const r = await rig();
    const c = await r.client();
    const info = (await c.get('/api/public/info')).body.data;
    assert.equal(info.funds.length, 5);
    assert.ok(info.funds.some((f: { restricted: boolean }) => f.restricted));
    const tithe = info.funds.find((f: { code: string }) => f.code === 'TITHE').id;
    const build = info.funds.find((f: { code: string }) => f.code === 'BUILD').id;
    const body = {
      lines: [
        { fundId: tithe, amountKes: 800 },
        { fundId: build, amountKes: 200 },
      ],
      phone: '0700 100 001',
      memberNo: formatMemberNo(1),
      recordToMe: false,
      provider: 'simulator',
    };
    const key = { 'Idempotency-Key': 'public-gift-key-0001' };
    const a = await c.call('POST', '/api/public/gifts', body, key);
    const b = await c.call('POST', '/api/public/gifts', body, key);
    assert.deepEqual([a.status, b.status, a.body.data.id === b.body.data.id], [202, 202, true]);
    assert.equal(a.body.data.status, 'pending');
    r.clock.advance(5_000);
    const done = await c.get(`/api/public/gifts/${a.body.data.id}`);
    assert.equal(done.body.data.status, 'succeeded');
    assert.match(done.body.data.receiptNo, /^R-\d{6}$/);
    assert.equal(done.body.data.attributionNote, 'Recorded to your giving record.');
    assert.equal((await c.get('/api/public/gifts/not-an-id')).status, 404);
  });

  it('a signed-in staff cookie does not change what a public route can do', async () => {
    const r = await rig();
    const t = await r.client('treasurer');
    const res = await t.call(
      'POST',
      '/api/public/gifts',
      {
        lines: [{ fundId: 2, amountKes: 100 }],
        phone: '0700 100 050',
        memberNo: '',
        provider: 'simulator',
      },
      { 'Idempotency-Key': 'staff-as-public-001', 'x-csrf-token': '' },
    );
    assert.equal(res.status, 202, JSON.stringify(res.body));
  });

  it('a member asks for their own statement with number and phone; a wrong phone is refused with one message', async () => {
    const r = await rig();
    const c = await r.client();
    const ok = await c.post('/api/public/statement', {
      memberNo: formatMemberNo(1),
      phone: '0700 100 001',
      year: 2026,
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.memberNo, formatMemberNo(1));
    assert.ok(
      ok.body.data.gifts.every(
        (g: { receiptNo: string | null }) => g.receiptNo === null || /^R-/.test(g.receiptNo),
      ),
    );
    const bad = await c.post('/api/public/statement', {
      memberNo: formatMemberNo(1),
      phone: '0700 100 999',
      year: 2026,
    });
    const unknown = await c.post('/api/public/statement', {
      memberNo: formatMemberNo(333),
      phone: '0700 100 999',
      year: 2026,
    });
    assert.deepEqual(
      [bad.status, unknown.status, bad.body.error.message],
      [403, 403, unknown.body.error.message],
    );
  });

  it('the Safaricom sandbox is refused without the acknowledgement, over HTTP too', async () => {
    const r = await rig();
    const c = await r.client();
    const res = await c.call(
      'POST',
      '/api/public/gifts',
      {
        lines: [{ fundId: 2, amountKes: 100 }],
        phone: '0700 100 060',
        memberNo: '',
        provider: 'sandbox',
      },
      { 'Idempotency-Key': 'sandbox-no-ack-0001' },
    );
    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'acknowledgement_required');
    assert.equal(scalar(r.db, 'SELECT COUNT(*) FROM gift_requests', [], 0), 0);
  });
});

describe('the staff flows over HTTP, end to end', () => {
  it('two counters count, disagree, recount and sign; the treasurer imports a statement, places an exception and closes last month; the committee reopens it', async () => {
    const r = await rig({ date: '2026-12-02' });
    const counter1 = await r.client('counter1');
    const counter2 = await r.client('counter2');
    const treasurer = await r.client('treasurer');
    const chair = await r.client('chair');
    const info = (await (await r.client()).get('/api/public/info')).body.data;
    const fundId = (code: string) =>
      info.funds.find((f: { code: string }) => f.code === code).id as number;

    // 1. the latest Sunday has not been counted
    const list = (await counter1.get('/api/counts')).body.data;
    const next = list.suggestions[0];
    assert.equal(next.date, '2026-11-29');
    assert.equal(next.counted, false);
    const id = (
      await counter1.post('/api/counts', { serviceId: next.serviceId, serviceDate: next.date })
    ).body.data.id;
    const lines = (extra: number) => [
      { fundId: fundId('GEN'), memberId: null, amountKes: 5_000 },
      { fundId: fundId('TITHE'), memberId: 2, amountKes: 2_000 + extra },
    ];
    assert.equal(
      (await counter1.post(`/api/counts/${id}/entries`, { lines: lines(0) })).body.data.status,
      'awaiting_second',
    );
    // 2. one person cannot be both counters
    assert.equal(
      (await counter1.post(`/api/counts/${id}/entries`, { lines: lines(0) })).body.error.code,
      'same_person',
    );
    // 3. a difference
    assert.equal(
      (await counter2.post(`/api/counts/${id}/entries`, { lines: lines(500) })).body.data.status,
      'disagree',
    );
    const diff = (await counter1.get(`/api/counts/${id}`)).body.data;
    assert.equal(diff.comparison.differences[0].delta, 500);
    assert.equal((await counter1.post(`/api/counts/${id}/sign`, {})).status, 409);
    // 4. recount, agree, sign twice
    await counter1.post(`/api/counts/${id}/entries`, {
      lines: lines(0),
      note: 'Counted again together',
    });
    assert.equal(
      (await counter2.post(`/api/counts/${id}/entries`, { lines: lines(0) })).body.data.status,
      'agreed',
    );
    assert.equal((await counter1.post(`/api/counts/${id}/sign`, {})).body.data.posted, false);
    assert.equal((await counter2.post(`/api/counts/${id}/sign`, {})).body.data.posted, true);
    // 5. a paybill statement with one exact line and one unmatched
    const csv = [
      'Receipt No.,Completion Time,Details,Transaction Status,Paid In,Withdrawn,A/C No.,Other Party Info',
      'HTP0000001,2026-12-01 10:00:00,Pay Bill,Completed,"1,500.00",,TITHE,2547****555',
      'HTP0000002,2026-12-01 11:00:00,Pay Bill,Completed,"700.00",,BULDING,2547****556',
    ].join('\n');
    const imp = (await treasurer.post('/api/imports', { filename: 'november.csv', text: csv })).body
      .data;
    assert.deepEqual([imp.applied, imp.exceptions], [1, 1]);
    const ex = (await treasurer.get('/api/exceptions?status=open')).body.data[0];
    assert.equal(ex.suggestion.fundId, fundId('BUILD'));
    assert.equal(
      (
        await treasurer.post(`/api/exceptions/${ex.id}/resolve`, {
          action: 'apply',
          fundId: fundId('BUILD'),
          memberNo: null,
          note: 'Typo for Building fund',
        })
      ).status,
      200,
    );
    // 6. an off-purpose expense from the building fund is refused
    const refused = await treasurer.post('/api/expenses', {
      fundId: fundId('BUILD'),
      category: 'utilities',
      amountKes: 500,
      paidFrom: 'mpesa',
      payee: 'Power company',
      spentOn: '2026-12-01',
    });
    assert.equal(refused.status, 422);
    assert.equal(refused.body.error.code, 'off_purpose');
    // 7. the pastor sees the report and no individual
    const pastor = await r.client('pastor');
    const report = (await pastor.get('/api/reports/monthly?period=2026-11')).body.data;
    assert.ok(report.totalGivenKes > 0);
    // 8. close November, then the committee reopens it with a reason
    const periods = (await treasurer.get('/api/periods')).body.data;
    assert.equal(periods.find((p: { period: string }) => p.period === '2026-11').canClose, true);
    assert.equal((await treasurer.post('/api/periods/2026-11/close', {})).status, 200);
    assert.equal((await treasurer.post('/api/periods/2026-11/close', {})).status, 409);
    assert.equal(
      (await chair.post('/api/periods/2026-11/reopen', { reason: 'short' })).status,
      400,
    );
    assert.equal(
      (
        await chair.post('/api/periods/2026-11/reopen', {
          reason: 'A late envelope was found in the safe',
        })
      ).status,
      200,
    );
    // 9. the books still verify
    const books = (await (await r.client('auditor')).get('/api/books')).body.data;
    assert.deepEqual(
      books.checks.filter((c: { ok: boolean }) => !c.ok),
      [],
    );
  });
});
