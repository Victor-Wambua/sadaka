import { Hono } from 'hono/tiny';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { EXPENSE_CATEGORIES, PAID_FROM } from '../shared/accounts.ts';
import { MOCK_GATEWAY_CAP_KES, SANDBOX_CHARGE_KES } from '../shared/gateway.ts';
import { can, ROLES, type Permission } from '../shared/permissions.ts';
import { nairobiDate } from '../shared/time.ts';
import { COOKIE_NAME, createUser, csrfOk, loadSession, login, logout } from './auth.ts';
import type { Config } from './config.ts';
import { all, get } from './db/core.ts';
import type { Db } from './db/core.ts';
import { attention } from './domain/attention.ts';
import { closePeriod, listPeriods, reopenPeriod } from './domain/close.ts';
import { PUBLIC_ACTOR, type Ctx } from './domain/context.ts';
import {
  addCountNote,
  countDetail,
  listCounts,
  signCount,
  startCount,
  submitEntry,
  suggestedServiceDates,
} from './domain/counts.ts';
import { createGiftRequest, refreshGiftRequest, type Gateways } from './domain/giftRequests.ts';
import { verifyBooks } from './domain/journal.ts';
import { anonymiseMember, createMember, getMember, listMembers } from './domain/members.ts';
import {
  exceptionSummary,
  importPaybill,
  listExceptions,
  listImports,
  resolveException,
  type ResolveInput,
} from './domain/paybill.ts';
import { auditLog, fundBalances, fundLedger, monthlyReport, overview } from './domain/reports.ts';
import {
  addServiceDay,
  createFund,
  getChurch,
  listFunds,
  listServiceDays,
  setFundActive,
  updateChurch,
} from './domain/setup.ts';
import {
  checkExpenseDryRun,
  decideExpense,
  decideTransfer,
  listExpenses,
  listTransfers,
  proposeExpense,
  proposeTransfer,
} from './domain/spending.ts';
import {
  accessLog,
  selfStatement,
  treasurerIssue,
  treasurerView,
  type ViewReason,
} from './domain/statements.ts';
import { randomHex, sha256Hex } from './lib/crypto.ts';
import { badRequest, conflict, forbidden, HttpError, unauthorized } from './lib/errors.ts';
import * as v from './lib/validate.ts';

export interface AppDeps {
  db: Db;
  config: Config;
  /** Business time. */
  now?: () => number;
  gateways?: Gateways;
}

type Env = {
  Variables: {
    ctx: Ctx;
    csrf: string;
    text: string;
    requestId: string;
    sessionState: 'ok' | 'idle' | 'none';
  };
};
type C = Context<Env>;

const MAX_BODY = 1_048_576;
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

export function createApp({ db, config, now = Date.now, gateways = {} }: AppDeps) {
  const app = new Hono<Env>();
  const running = new Map<string, Promise<void>>();

  app.use('*', async (c, next) => {
    const requestId = c.req.header('x-request-id') ?? randomHex(6);
    c.header('X-Request-Id', requestId);
    c.set('requestId', requestId);
    c.set('text', '');
    await next();
    c.header('Content-Security-Policy', CSP);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Frame-Options', 'DENY');
    c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    c.header('Cache-Control', 'no-store');
  });

  // Cookie auth for staff, so a staff request that changes data must come from this origin and echo the CSRF token.
  // The public routes use no cookie, so there is nothing for a forged request to ride on; they still check the origin.
  app.use('/api/*', async (c, next) => {
    const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method);
    const isPublic = c.req.path.startsWith('/api/public/');
    if (mutating) {
      const origin = c.req.header('origin');
      const host = c.req.header('host');
      if (origin) {
        let originHost = '';
        try {
          originHost = new URL(origin).host;
        } catch {
          /* rejected below */
        }
        if (!host || originHost !== host) throw forbidden('That request came from another site.');
      }
      const len = Number(c.req.header('content-length') ?? 0);
      if (len > MAX_BODY) throw new HttpError(413, 'too_large', 'That request is too large.');
      const text = await c.req.text();
      if (text.length > MAX_BODY)
        throw new HttpError(413, 'too_large', 'That request is too large.');
      c.set('text', text);
    }
    const session = await loadSession(db, config, now, getCookie(c, COOKIE_NAME));
    const requestId = c.get('requestId');
    if (session && session !== 'idle') {
      c.set('ctx', { db, now, actor: session.actor, requestId });
      c.set('csrf', session.csrf);
      c.set('sessionState', 'ok');
      if (mutating && !isPublic && !csrfOk(c.req.header('x-csrf-token'), session.csrf))
        throw forbidden('Your page is out of date. Reload and try again.');
    } else {
      c.set('sessionState', session === 'idle' ? 'idle' : 'none');
    }
    await next();
  });

  const ctxOf = (c: C): Ctx => {
    const ctx = c.get('ctx') as Ctx | undefined;
    if (!ctx) {
      if (c.get('sessionState') === 'idle') {
        deleteCookie(c, COOKIE_NAME, { path: '/' });
        throw new HttpError(
          401,
          'session_locked',
          'You were signed out after a few minutes of no activity. Sign in again.',
        );
      }
      throw unauthorized();
    }
    return ctx;
  };
  /** The context for the public pages: always the public actor, even if a staff cookie is present, so a staff session never widens what a public route can do. */
  const publicCtx = (c: C): Ctx => ({
    db,
    now,
    actor: PUBLIC_ACTOR,
    requestId: c.get('requestId'),
  });
  const perm =
    (p: Permission): MiddlewareHandler<Env> =>
    async (c, next) => {
      const ctx = ctxOf(c);
      if (ctx.actor.role === 'public' || ctx.actor.role === 'system' || !can(ctx.actor.role, p))
        throw forbidden(`Your role (${ctx.actor.role}) cannot do that.`);
      await next();
    };
  const json = (c: C): Record<string, unknown> => {
    try {
      return v.asObject(JSON.parse(c.get('text') || 'null'));
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw badRequest('Send a JSON object.');
    }
  };

  /**
   * Every create needs an Idempotency-Key. The same key with the same body returns the first answer and does nothing
   * again; the same key with a different body is refused. Concurrent repeats wait for the first.
   */
  const idem: MiddlewareHandler<Env> = async (c, next) => {
    const key = c.req.header('idempotency-key') ?? '';
    if (!/^[\x21-\x7e]{8,128}$/.test(key))
      throw badRequest(
        'Send an Idempotency-Key header of 8 to 128 characters.',
        undefined,
        'idempotency_key_required',
      );
    const who = c.req.path.startsWith('/api/public/')
      ? 'public'
      : String(c.get('ctx')?.actor.id ?? ctxOf(c).actor.id);
    const scope = `${who}|${c.req.method} ${c.req.path}`;
    const hash = await sha256Hex(c.get('text'));
    const id = `${scope}|${key}`;
    const prior = running.get(id);
    if (prior) await prior.catch(() => undefined);
    const stored = get<{ request_hash: string; status: number; response: string }>(
      db,
      'SELECT request_hash, status, response FROM idempotency_keys WHERE key = ? AND scope = ?',
      key,
      scope,
    );
    if (stored) {
      if (stored.request_hash !== hash)
        throw conflict(
          'That Idempotency-Key was already used for a different request.',
          'idempotency_conflict',
        );
      return new Response(stored.response, {
        status: stored.status,
        headers: { 'Content-Type': 'application/json', 'Idempotent-Replayed': 'true' },
      });
    }
    let release: () => void = () => undefined;
    running.set(id, new Promise<void>((r) => (release = r)));
    try {
      await next();
      const res = c.res;
      if (res.status >= 200 && res.status < 300) {
        const body = await res.clone().text();
        db.prepare(
          'INSERT OR IGNORE INTO idempotency_keys (key, scope, request_hash, status, response, created_at) VALUES (?,?,?,?,?,?)',
        ).run(key, scope, hash, res.status, body, now());
      }
    } finally {
      running.delete(id);
      release();
    }
    return undefined;
  };

  const idOf = (c: C, name = 'id') => v.id(c.req.param(name), name);
  const keyOf = (c: C): string => c.req.header('idempotency-key') as string;
  const ok = (c: C, data: unknown, status: 200 | 201 | 202 = 200) => c.json({ data }, status);
  const periodOf = (c: C): string => {
    const p = c.req.query('period');
    return p === undefined ? nairobiDate(now()).slice(0, 7) : v.period({ period: p }, 'period');
  };

  // ---- the public pages: giving and a member's own statement ----------------------------------------------------------
  app.get('/api/health', (c) => c.json({ ok: true }));

  app.get('/api/public/info', (c) => {
    const funds = listFunds(db).map((f) => ({
      id: f.id,
      code: f.code,
      name: f.name,
      description: f.description,
      restricted: f.restricted,
    }));
    return ok(c, {
      church: getChurch(db).name,
      today: nairobiDate(now()),
      funds,
      providers: Object.keys(gateways),
      allowScenarios: config.allowScenarios,
      demo: config.demo,
      mockCapKes: MOCK_GATEWAY_CAP_KES,
      sandboxChargeKes: SANDBOX_CHARGE_KES,
    });
  });

  app.post('/api/public/gifts', idem, async (c) => {
    const b = json(c);
    v.only(b, [
      'lines',
      'phone',
      'memberNo',
      'recordToMe',
      'provider',
      'scenario',
      'sandboxAcknowledged',
    ]);
    const rawLines = b.lines;
    if (!Array.isArray(rawLines)) throw badRequest('Choose at least one fund.', 'lines');
    const lines = rawLines.map((l) => {
      const o = v.asObject(l);
      v.only(o, ['fundId', 'amountKes']);
      return { fundId: v.id(o.fundId, 'lines'), amountKes: v.kes(o, 'amountKes') };
    });
    const view = await createGiftRequest(
      publicCtx(c),
      gateways,
      { allowScenarios: config.allowScenarios, phoneKey: config.phoneHashKey },
      {
        lines,
        phone: v.str(b, 'phone', { max: 20 }),
        memberNo: v.str(b, 'memberNo', { max: 20, optional: true }),
        recordToMe: b.recordToMe === true,
        provider: v.oneOf(b, 'provider', ['simulator', 'gateway', 'sandbox'] as const),
        ...(b.scenario === undefined ? {} : { scenario: v.str(b, 'scenario', { max: 40 }) }),
        idempotencyKey: keyOf(c),
        sandboxAcknowledged: b.sandboxAcknowledged === true,
      },
    );
    return ok(c, view, 202);
  });
  app.get('/api/public/gifts/:id', async (c) => {
    const id = c.req.param('id');
    if (!/^G[A-Z2-9]{9}$/.test(id))
      throw new HttpError(404, 'not_found', 'We could not find that gift.');
    return ok(c, await refreshGiftRequest(publicCtx(c), gateways, id));
  });
  app.post('/api/public/statement', async (c) => {
    const b = json(c);
    v.only(b, ['memberNo', 'phone', 'year']);
    const st = await selfStatement(publicCtx(c), config.phoneHashKey, {
      memberNo: v.str(b, 'memberNo', { max: 20 }),
      phone: v.str(b, 'phone', { max: 20 }),
      year: v.int(b, 'year', 2000, 2100),
    });
    return ok(c, st);
  });

  // ---- staff sign-in --------------------------------------------------------------------------------------------------
  app.post('/api/auth/login', async (c) => {
    const body = json(c);
    v.only(body, ['username', 'pin']);
    const s = await login(
      db,
      config,
      now,
      v.str(body, 'username', { max: 40 }),
      typeof body.pin === 'string' ? body.pin : '',
    );
    setCookie(c, COOKIE_NAME, s.token, {
      httpOnly: true,
      secure: true,
      sameSite: 'Strict',
      path: '/',
      maxAge: Math.floor(config.sessionTtlMs / 1000),
    });
    db.prepare(
      `INSERT INTO audit_log (at, actor_id, actor_name, actor_role, action, entity, entity_id, request_id) VALUES (?,?,?,?,?,?,?,?)`,
    ).run(
      now(),
      s.actor.id,
      s.actor.name,
      s.actor.role,
      'auth.login',
      'user',
      String(s.actor.id),
      'login',
    );
    return ok(c, { csrf: s.csrf, user: publicUser(s.actor) });
  });
  app.post('/api/auth/logout', async (c) => {
    await logout(db, getCookie(c, COOKIE_NAME));
    deleteCookie(c, COOKIE_NAME, { path: '/' });
    return ok(c, { ok: true });
  });
  app.get('/api/auth/me', (c) => {
    const ctx = ctxOf(c);
    return ok(c, {
      csrf: c.get('csrf'),
      user: publicUser(ctx.actor),
      today: nairobiDate(now()),
      demo: config.demo,
      idleTimeoutMs: config.idleTimeoutMs,
    });
  });

  // ---- staff reads ----------------------------------------------------------------------------------------------------
  app.get('/api/overview', perm('overview.view'), (c) =>
    ok(c, { ...overview(ctxOf(c)), attention: attention(ctxOf(c)) }),
  );
  app.get('/api/funds', perm('fund.view'), (c) => ok(c, fundBalances(ctxOf(c))));
  app.get('/api/funds/:id/ledger', perm('fund.view'), (c) => {
    const p = c.req.query('period');
    return ok(
      c,
      fundLedger(
        ctxOf(c),
        idOf(c),
        p === undefined || p === 'all' ? null : v.period({ period: p }, 'period'),
      ),
    );
  });
  app.get('/api/reports/monthly', perm('report.view'), (c) =>
    ok(c, monthlyReport(ctxOf(c), periodOf(c))),
  );
  app.get('/api/periods', perm('period.view'), (c) => ok(c, listPeriods(ctxOf(c))));
  app.get('/api/expenses', perm('expense.view'), (c) => ok(c, listExpenses(ctxOf(c))));
  app.get('/api/transfers', perm('expense.view'), (c) => ok(c, listTransfers(ctxOf(c))));
  app.get('/api/categories', perm('expense.view'), (c) =>
    ok(c, { categories: EXPENSE_CATEGORIES, paidFrom: PAID_FROM }),
  );
  app.get('/api/counts', perm('count.view'), (c) =>
    ok(c, {
      counts: listCounts(ctxOf(c)),
      suggestions: suggestedServiceDates(db, nairobiDate(now())),
    }),
  );
  app.get('/api/counts/:id', perm('count.view'), (c) => ok(c, countDetail(ctxOf(c), idOf(c))));
  app.get('/api/members', perm('member.list'), (c) => ok(c, listMembers(ctxOf(c))));
  app.get('/api/members/:id', perm('member.list'), (c) => ok(c, getMember(ctxOf(c), idOf(c))));
  app.get('/api/members/:id/giving', perm('giving.individual'), (c) => {
    const year = v.int({ year: Number(c.req.query('year')) }, 'year', 2000, 2100);
    const reason = c.req.query('reason') as ViewReason;
    return ok(c, treasurerView(ctxOf(c), idOf(c), year, reason));
  });
  app.get('/api/imports', perm('exception.view'), (c) =>
    ok(c, { imports: listImports(ctxOf(c)), summary: exceptionSummary(ctxOf(c)) }),
  );
  app.get('/api/exceptions', perm('exception.view'), (c) =>
    ok(c, listExceptions(ctxOf(c), c.req.query('status'))),
  );
  app.get('/api/audit', perm('audit.view'), (c) => ok(c, auditLog(ctxOf(c))));
  app.get('/api/access-log', perm('access.view'), (c) => ok(c, accessLog(ctxOf(c))));
  app.get('/api/books', perm('books.view'), (c) => ok(c, verifyBooks(db)));
  app.get('/api/setup', perm('setup.manage'), (c) =>
    ok(c, {
      church: getChurch(db),
      funds: listFunds(db, true),
      serviceDays: listServiceDays(db),
      users: all(db, 'SELECT id, username, name, role, active FROM users ORDER BY id'),
    }),
  );
  app.get('/api/service-days', perm('count.start'), (c) => ok(c, listServiceDays(db)));

  // ---- staff writes ---------------------------------------------------------------------------------------------------
  app.put('/api/church', perm('setup.manage'), (c) => {
    const b = json(c);
    v.only(b, ['name', 'place', 'retentionYears']);
    return ok(
      c,
      updateChurch(ctxOf(c), {
        name: v.str(b, 'name', { min: 2, max: 80 }),
        place: v.str(b, 'place', { max: 80, optional: true }),
        retentionYears: v.int(b, 'retentionYears', 1, 30),
      }),
    );
  });
  app.post('/api/funds', perm('setup.manage'), idem, (c) => {
    const b = json(c);
    v.only(b, ['code', 'name', 'description', 'restricted', 'allowedCategories']);
    const cats = Array.isArray(b.allowedCategories)
      ? b.allowedCategories.map((x) => String(x))
      : [];
    return ok(
      c,
      createFund(ctxOf(c), {
        code: v.str(b, 'code', { min: 2, max: 12 }),
        name: v.str(b, 'name', { min: 2, max: 60 }),
        description: v.str(b, 'description', { max: 200, optional: true }),
        restricted: v.bool(b, 'restricted'),
        allowedCategories: cats,
      }),
      201,
    );
  });
  app.put('/api/funds/:id/active', perm('setup.manage'), (c) => {
    const b = json(c);
    v.only(b, ['active']);
    setFundActive(ctxOf(c), idOf(c), v.bool(b, 'active'));
    return ok(c, { ok: true });
  });
  app.post('/api/service-days', perm('setup.manage'), idem, (c) => {
    const b = json(c);
    v.only(b, ['name', 'weekday']);
    return ok(
      c,
      addServiceDay(ctxOf(c), {
        name: v.str(b, 'name', { min: 2, max: 60 }),
        weekday: v.int(b, 'weekday', 0, 6),
      }),
      201,
    );
  });
  app.post('/api/users', perm('user.manage'), idem, async (c) => {
    const b = json(c);
    v.only(b, ['username', 'name', 'role', 'pin']);
    const id = await createUser(ctxOf(c), config, {
      username: v.str(b, 'username', { min: 2, max: 40 }),
      name: v.str(b, 'name', { min: 2, max: 60 }),
      role: v.oneOf(b, 'role', ROLES),
      pin: typeof b.pin === 'string' ? b.pin : '',
    });
    return ok(c, { id }, 201);
  });
  app.post('/api/members', perm('member.manage'), idem, async (c) => {
    const b = json(c);
    v.only(b, ['firstName', 'phone', 'consentNoted']);
    return ok(
      c,
      await createMember(ctxOf(c), config.phoneHashKey, {
        firstName: v.str(b, 'firstName', { min: 1, max: 40 }),
        phone: v.str(b, 'phone', { max: 20, optional: true }),
        consentNoted: b.consentNoted === true,
      }),
      201,
    );
  });
  app.post('/api/members/:id/anonymise', perm('member.manage'), idem, (c) => {
    const b = json(c);
    v.only(b, ['reason']);
    anonymiseMember(ctxOf(c), idOf(c), v.str(b, 'reason', { min: 3, max: 200 }));
    return ok(c, { ok: true });
  });
  app.post('/api/members/:id/statement', perm('giving.individual'), (c) => {
    const b = json(c);
    v.only(b, ['year']);
    return ok(c, treasurerIssue(ctxOf(c), idOf(c), v.int(b, 'year', 2000, 2100)));
  });

  app.post('/api/counts', perm('count.start'), idem, (c) => {
    const b = json(c);
    v.only(b, ['serviceId', 'serviceDate']);
    return ok(
      c,
      {
        id: startCount(ctxOf(c), {
          serviceId: v.id(b.serviceId, 'serviceId'),
          serviceDate: v.date(b, 'serviceDate'),
        }),
      },
      201,
    );
  });
  app.post('/api/counts/:id/entries', perm('count.enter'), idem, (c) => {
    const b = json(c);
    v.only(b, ['lines', 'note']);
    if (!Array.isArray(b.lines)) throw badRequest('Enter at least one amount.', 'lines');
    const lines = b.lines.map((l) => {
      const o = v.asObject(l);
      v.only(o, ['fundId', 'memberId', 'amountKes']);
      return {
        fundId: v.id(o.fundId, 'lines'),
        memberId:
          o.memberId === null || o.memberId === undefined ? null : v.id(o.memberId, 'lines'),
        amountKes: v.kes(o, 'amountKes'),
      };
    });
    return ok(
      c,
      submitEntry(ctxOf(c), idOf(c), {
        lines,
        note: v.str(b, 'note', { max: 1000, optional: true }),
      }),
      201,
    );
  });
  app.post('/api/counts/:id/notes', perm('count.enter'), idem, (c) => {
    const b = json(c);
    v.only(b, ['note']);
    addCountNote(ctxOf(c), idOf(c), v.str(b, 'note', { min: 3, max: 1000 }));
    return ok(c, { ok: true }, 201);
  });
  app.post('/api/counts/:id/sign', perm('count.sign'), idem, (c) =>
    ok(c, signCount(ctxOf(c), idOf(c)), 201),
  );

  app.post('/api/imports', perm('import.run'), idem, (c) => {
    const b = json(c);
    v.only(b, ['filename', 'text']);
    return ok(
      c,
      importPaybill(ctxOf(c), {
        filename: v.str(b, 'filename', { max: 80, optional: true }) || 'pasted statement',
        text: typeof b.text === 'string' ? b.text : '',
      }),
      201,
    );
  });
  app.post('/api/exceptions/:id/resolve', perm('exception.resolve'), idem, (c) => {
    const b = json(c);
    v.only(b, ['action', 'fundId', 'memberNo', 'note']);
    const action = v.oneOf(b, 'action', ['apply', 'dismiss'] as const);
    const input: ResolveInput =
      action === 'apply'
        ? {
            action,
            fundId: v.id(b.fundId, 'fundId'),
            memberNo: typeof b.memberNo === 'string' ? b.memberNo : null,
            note: v.str(b, 'note', { min: 3, max: 300 }),
          }
        : { action, note: v.str(b, 'note', { min: 3, max: 300 }) };
    resolveException(ctxOf(c), idOf(c), input);
    return ok(c, { ok: true });
  });

  const expenseBody = (c: C) => {
    const b = json(c);
    v.only(b, ['fundId', 'category', 'amountKes', 'paidFrom', 'payee', 'description', 'spentOn']);
    return {
      fundId: v.id(b.fundId, 'fundId'),
      category: v.oneOf(b, 'category', EXPENSE_CATEGORIES),
      amountKes: v.kes(b, 'amountKes'),
      paidFrom: v.oneOf(b, 'paidFrom', PAID_FROM),
      payee: v.str(b, 'payee', { min: 2, max: 80 }),
      description: v.str(b, 'description', { max: 200, optional: true }),
      spentOn: v.date(b, 'spentOn'),
    };
  };
  app.post('/api/expenses/check', perm('expense.propose'), (c) => {
    const b = json(c);
    v.only(b, ['fundId', 'category', 'amountKes', 'paidFrom']);
    return ok(
      c,
      checkExpenseDryRun(ctxOf(c), {
        fundId: v.id(b.fundId, 'fundId'),
        category: v.oneOf(b, 'category', EXPENSE_CATEGORIES),
        amountKes: v.kes(b, 'amountKes'),
        paidFrom: v.oneOf(b, 'paidFrom', PAID_FROM),
      }),
    );
  });
  app.post('/api/expenses', perm('expense.propose'), idem, (c) =>
    ok(c, { id: proposeExpense(ctxOf(c), expenseBody(c)) }, 201),
  );
  const decisionBody = (c: C) => {
    const b = json(c);
    v.only(b, ['approve', 'reason']);
    return { approve: v.bool(b, 'approve'), reason: v.str(b, 'reason', { min: 3, max: 300 }) };
  };
  app.post('/api/expenses/:id/decide', perm('expense.decide'), idem, (c) => {
    decideExpense(ctxOf(c), idOf(c), decisionBody(c));
    return ok(c, { ok: true });
  });
  app.post('/api/transfers', perm('transfer.propose'), idem, (c) => {
    const b = json(c);
    v.only(b, ['fromFundId', 'toFundId', 'amountKes', 'reason']);
    return ok(
      c,
      {
        id: proposeTransfer(ctxOf(c), {
          fromFundId: v.id(b.fromFundId, 'fromFundId'),
          toFundId: v.id(b.toFundId, 'toFundId'),
          amountKes: v.kes(b, 'amountKes'),
          reason: v.str(b, 'reason', { min: 3, max: 300 }),
        }),
      },
      201,
    );
  });
  app.post('/api/transfers/:id/decide', perm('transfer.decide'), idem, (c) => {
    decideTransfer(ctxOf(c), idOf(c), decisionBody(c));
    return ok(c, { ok: true });
  });
  app.post('/api/periods/:period/close', perm('period.close'), idem, (c) => {
    closePeriod(ctxOf(c), v.period({ period: c.req.param('period') }, 'period'));
    return ok(c, { ok: true });
  });
  app.post('/api/periods/:period/reopen', perm('period.reopen'), idem, (c) => {
    const b = json(c);
    v.only(b, ['reason']);
    reopenPeriod(
      ctxOf(c),
      v.period({ period: c.req.param('period') }, 'period'),
      v.str(b, 'reason', { min: 10, max: 300 }),
    );
    return ok(c, { ok: true });
  });

  app.notFound((c) =>
    c.json({ error: { code: 'not_found', message: 'We could not find that.' } }, 404),
  );
  app.onError((err, c) => {
    if (err instanceof HttpError) {
      const retry = (err as HttpError & { retryAfterSeconds?: number }).retryAfterSeconds;
      if (retry) c.header('Retry-After', String(retry));
      return c.json(
        {
          error: {
            code: err.code,
            message: err.message,
            ...(err.field ? { field: err.field } : {}),
          },
        },
        err.status as 400,
      );
    }
    const msg = err instanceof Error ? err.message : 'unknown';
    // Database rules refusing a write (a fund below zero, a closed month, an off-purpose expense): say so without internals.
    if (
      /append-only|never edited|never deleted|gapless|below zero|test gift|closed|cannot pay|two different|must have|do not agree|cannot decide|only the finance|restriction cannot|exceed/.test(
        msg,
      )
    )
      return c.json(
        {
          error: {
            code: 'rule_violation',
            message: 'That change would break a money rule, so it was not made.',
          },
        },
        409,
      );
    console.error(
      JSON.stringify({
        level: 'error',
        requestId: c.get('requestId'),
        path: c.req.path,
        message: msg.slice(0, 200),
      }),
    );
    return c.json(
      {
        error: {
          code: 'internal',
          message: 'Something went wrong on our side. Nothing was saved. Try again.',
        },
      },
      500,
    );
  });

  return app;
}

function publicUser(a: { id: number | null; name: string; role: string }) {
  return { id: a.id, name: a.name, role: a.role };
}
