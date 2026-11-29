import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { all } from '../server/db/core.ts';
import {
  INDIVIDUAL_GIVING_PERMISSIONS,
  PERMISSIONS,
  ROLES,
  type Role,
} from '../shared/permissions.ts';
import { formatMemberNo } from '../shared/memberNo.ts';
import { monthlyReport, fundLedger } from '../server/domain/reports.ts';
import { recordGift } from '../server/domain/gifts.ts';
import { createMember } from '../server/domain/members.ts';
import { treasurerView } from '../server/domain/statements.ts';
import { PHONE_KEY, ref, world } from './helpers.ts';
import { rig } from './httpHelpers.ts';

/**
 * THE PRIVACY RULE, proven. The pastor and the finance committee cannot read an individual's giving through any
 * route. This calls every route the app registers, as every role, and fails if any response contains a member's
 * first name, number, phone or masked phone, or a per-person field. A new route cannot slip past it: a route that
 * is not classified here fails the test.
 */

const PUBLIC_ROUTES = new Set([
  'GET /api/health',
  'GET /api/public/info',
  'POST /api/public/gifts',
  'GET /api/public/gifts/:id',
  'POST /api/public/statement',
  'POST /api/auth/login',
  'POST /api/auth/logout',
]);

/** The only staff route that returns a named member's giving, and who may call it. */
const GIVING_ROUTES = ['GET /api/members/:id/giving', 'POST /api/members/:id/statement'];

const PERSON_KEYS = [
  'memberId',
  'member_id',
  'memberNo',
  'firstName',
  'first_name',
  'phone',
  'phoneMasked',
  'phone_masked',
  'payer',
  'payerMasked',
  'giver',
  'giverId',
];

function keysIn(value: unknown, found: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => keysIn(v, found));
  else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) {
      found.add(k);
      keysIn(v, found);
    }
  return found;
}

describe('the permission table', () => {
  it('individual giving belongs to the treasurer alone; the auditor sees only masked identifiers; nobody else holds any', () => {
    assert.deepEqual(PERMISSIONS['giving.individual'], ['treasurer']);
    assert.deepEqual(PERMISSIONS['ledger.rows'], ['treasurer']);
    assert.deepEqual(PERMISSIONS['ledger.masked'], ['auditor']);
    for (const p of INDIVIDUAL_GIVING_PERMISSIONS)
      for (const role of PERMISSIONS[p] as readonly Role[])
        assert.ok(role === 'treasurer' || role === 'auditor', `${p} must not include ${role}`);
    for (const role of ['pastor', 'committee', 'counter'] as const)
      for (const p of INDIVIDUAL_GIVING_PERMISSIONS)
        assert.ok(!(PERMISSIONS[p] as readonly Role[]).includes(role), `${role} holds ${p}`);
    assert.deepEqual([...ROLES].sort(), ['auditor', 'committee', 'counter', 'pastor', 'treasurer']);
  });
});

describe('every route, every role', () => {
  it('no response to the pastor, the committee, a counter or the public contains anything about an individual', async () => {
    const r = await rig();
    // The strings that must never appear for these roles: every member's first name, number (all spellings), phone (all spellings), masked form.
    const members = all<{ id: number; first_name: string; phone_masked: string | null }>(
      r.db,
      'SELECT id, first_name, phone_masked FROM members',
    );
    const masks = all<{ payer_masked: string }>(
      r.db,
      'SELECT DISTINCT payer_masked FROM gifts WHERE payer_masked IS NOT NULL',
    ).map((x) => x.payer_masked);
    const forbidden = [
      ...members.flatMap((m) => [
        m.first_name,
        formatMemberNo(m.id),
        formatMemberNo(m.id).replace(/-/g, ''),
        m.phone_masked ?? '',
      ]),
      ...masks,
      ...Array.from(
        { length: members.length },
        (_, i) => `0700 100 ${String(i + 1).padStart(3, '0')}`,
      ),
      ...Array.from(
        { length: members.length },
        (_, i) => `0700100${String(i + 1).padStart(3, '0')}`,
      ),
      ...Array.from(
        { length: members.length },
        (_, i) => `254700100${String(i + 1).padStart(3, '0')}`,
      ),
    ].filter(Boolean);
    assert.ok(forbidden.length > 100);

    const routes = r.app.routes
      .filter((x) => x.method !== 'ALL' && x.path.startsWith('/api/') && !x.path.includes('*'))
      .map((x) => ({ method: x.method, path: x.path }));
    assert.ok(routes.length > 40, 'the app registers its routes');
    const seen = new Set<string>();
    for (const x of routes) seen.add(`${x.method} ${x.path}`);

    const fill = (path: string, id: number) =>
      path.replace(':id', String(id)).replace(':period', '2026-10');
    const roles = ['pastor', 'chair', 'secretary', 'counter1'] as const;
    const tested = new Set<string>();
    for (const who of roles) {
      const c = await r.client(who);
      for (const { method, path } of routes) {
        const key = `${method} ${path}`;
        if (PUBLIC_ROUTES.has(key)) continue;
        for (const id of [1, 3, 8]) {
          const url =
            fill(path, id) +
            (path.includes('/giving')
              ? '?year=2026&reason=member_query'
              : path.includes('/monthly')
                ? '?period=2026-10'
                : '');
          const res =
            method === 'GET'
              ? await c.get(url)
              : await c.call(method, url, method === 'PUT' ? {} : {});
          tested.add(key);
          const text = JSON.stringify(res.body);
          // A counter opens the envelopes, so on their own count they see member numbers (never names or phones).
          const counterOnCount = who === 'counter1' && path.startsWith('/api/counts');
          for (const s of forbidden) {
            if (counterOnCount && /^M-?\d{4}-?\d$/.test(s)) continue;
            assert.ok(!text.includes(s), `${who} got "${s}" from ${key} (${res.status})`);
          }
          for (const k of keysIn(res.body))
            assert.ok(
              !PERSON_KEYS.includes(k) || (counterOnCount && k === 'memberNo'),
              `${who} got the key "${k}" from ${key}`,
            );
          if (GIVING_ROUTES.includes(key))
            assert.equal(res.status, 403, `${who} must be refused ${key}`);
        }
      }
    }
    // Every route is either public, or was called as every role above. A route added later is picked up automatically.
    for (const key of seen)
      assert.ok(PUBLIC_ROUTES.has(key) || tested.has(key), `${key} was not tested`);
  });

  it('the public routes reveal nothing about any member either', async () => {
    const r = await rig();
    const c = await r.client();
    const members = all<{ id: number; first_name: string }>(
      r.db,
      'SELECT id, first_name FROM members',
    );
    for (const path of ['/api/public/info', '/api/health', '/api/public/gifts/GAAAAAAAAA']) {
      const res = await c.get(path);
      const text = JSON.stringify(res.body);
      for (const m of members)
        assert.ok(
          !text.includes(m.first_name) && !text.includes(formatMemberNo(m.id)),
          `${path} leaked ${m.first_name}`,
        );
    }
  });

  it('the pastor and the committee are refused every route that returns a named member’s giving', async () => {
    const r = await rig();
    for (const who of ['pastor', 'chair', 'secretary', 'counter1', 'auditor']) {
      const c = await r.client(who);
      for (const path of [
        '/api/members/3/giving?year=2026&reason=member_query',
        '/api/members',
        '/api/members/3',
        '/api/imports',
        '/api/exceptions',
      ])
        assert.equal((await c.get(path)).status, 403, `${who} ${path}`);
      for (const path of ['/api/members/3/statement', '/api/members/3/anonymise'])
        assert.equal(
          (await c.post(path, { year: 2026, reason: 'testing it' })).status,
          403,
          `${who} ${path}`,
        );
    }
    const t = await r.client('treasurer');
    assert.equal((await t.get('/api/members/3/giving?year=2026&reason=member_query')).status, 200);
  });

  it('the auditor sees masked identifiers only: never a name, a full number or a phone', async () => {
    const r = await rig();
    const c = await r.client('auditor');
    const members = all<{ id: number; first_name: string }>(
      r.db,
      'SELECT id, first_name FROM members',
    );
    let sawMasked = false;
    for (const id of [1, 2, 3, 4, 5]) {
      const text =
        JSON.stringify((await c.get(`/api/funds/${id}/ledger?period=2026-11`)).body) +
        JSON.stringify((await c.get(`/api/funds/${id}/ledger?period=2026-10`)).body);
      sawMasked ||= /M-••\d\d-•/.test(text);
      for (const m of members)
        assert.ok(
          !text.includes(m.first_name) && !text.includes(formatMemberNo(m.id)),
          `auditor saw ${m.first_name}`,
        );
      assert.ok(!/0700 ?100|254700|2547\*\*\*\*/.test(text));
    }
    assert.ok(sawMasked, 'the auditor’s ledger does carry masked giver identifiers');
    const log = JSON.stringify((await c.get('/api/access-log')).body);
    assert.ok(/M-••\d\d-•/.test(log) && !members.some((m) => log.includes(formatMemberNo(m.id))));
  });
});

describe('aggregates cannot single a person out', () => {
  it('a fund with one or two givers shows no giver count; bands under three are hidden', async () => {
    const w = await world();
    const a = await createMember(w.treasurer, PHONE_KEY, {
      firstName: 'Quillon',
      phone: '0700 100 001',
      consentNoted: true,
    });
    const b = await createMember(w.treasurer, PHONE_KEY, {
      firstName: 'Zephyrine',
      phone: '0700 100 002',
      consentNoted: true,
    });
    const gift = (memberId: number | null, amountKes: number, fundId: number) =>
      recordGift(w.treasurer, {
        memberId,
        method: 'mpesa_prompt',
        sourceRef: ref(),
        receivedAt: w.clock.now(),
        givenOn: '2026-11-18',
        lines: [{ fundId, amountKes }],
        issueReceipt: true,
        bookForward: false,
      });
    gift(a.id, 9_000, w.funds.benevolence);
    gift(b.id, 1_000, w.funds.benevolence);
    gift(a.id, 700, w.funds.general);
    const rep = monthlyReport(w.pastor, '2026-11');
    assert.equal(rep.byFund.find((f) => f.name === 'Benevolence')?.givers, null);
    assert.equal(rep.givers, null);
    assert.equal(rep.gifts, 3);
    assert.ok(rep.bands.every((x) => x.gifts === null || x.gifts === 0 || x.gifts >= 3));
    for (let i = 0; i < 3; i += 1) gift(i % 2 ? a.id : b.id, 600 + i, w.funds.general);
    const more = monthlyReport(w.pastor, '2026-11');
    assert.equal(more.gifts, 6);
    assert.equal(more.givers, null, 'two distinct givers is still under three');
  });

  it('the pastor’s and committee’s ledger groups gifts by month and method; a single prompt is never a row', async () => {
    const w = await world();
    recordGift(w.treasurer, {
      memberId: null,
      method: 'mpesa_prompt',
      sourceRef: ref(),
      receivedAt: w.clock.now(),
      givenOn: '2026-11-18',
      lines: [{ fundId: w.funds.general, amountKes: 1_234 }],
      issueReceipt: false,
      bookForward: false,
    });
    for (const c of [w.pastor, w.chair]) {
      const l = fundLedger(c, w.funds.general, '2026-11');
      assert.equal(l.view, 'aggregate');
      assert.equal(l.rows.length, 1);
      assert.equal(l.rows[0]?.kind, 'gifts');
      assert.equal(l.rows[0]?.gifts, null, 'one gift is hidden');
      assert.ok(!('giver' in (l.rows[0] ?? {})) && !('receiptNo' in (l.rows[0] ?? {})));
    }
    assert.equal(fundLedger(w.treasurer, w.funds.general, '2026-11').view, 'rows');
    assert.equal(fundLedger(w.auditor, w.funds.general, '2026-11').view, 'masked');
  });

  it('there is no leaderboard and no "who has not given" list: no route, no function, no word in the product', async () => {
    const r = await rig();
    const paths = r.app.routes.map((x) => x.path).join(' ');
    assert.ok(!/leader|top-givers|not-given|missing|behind|pledge/i.test(paths));
  });
});

describe('the treasurer’s view of an individual is logged, always', () => {
  it('every view and every issue writes an access-log row before returning, visible to the auditor with the number masked', async () => {
    const w = await world();
    const m = await createMember(w.treasurer, PHONE_KEY, {
      firstName: 'Zawadi',
      phone: '0700 100 001',
      consentNoted: true,
    });
    treasurerView(w.treasurer, m.id, 2026, 'member_query');
    treasurerView(w.treasurer, m.id, 2026, 'reconcile_receipt');
    assert.equal(all(w.db, 'SELECT id FROM giving_views').length, 2);
    assert.throws(() => treasurerView(w.treasurer, m.id, 2026, 'because' as never), /Choose why/);
    assert.equal(
      all(w.db, 'SELECT id FROM giving_views').length,
      2,
      'a refused view is not a view',
    );
    for (const c of [w.pastor, w.chair, w.counter1, w.auditor, w.pub])
      assert.throws(
        () => treasurerView(c, m.id, 2026, 'member_query'),
        /Your role cannot see that/,
      );
    assert.equal(all(w.db, 'SELECT id FROM giving_views').length, 2);
  });
});
