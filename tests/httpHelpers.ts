import { createApp } from '../server/app.ts';
import type { Config } from '../server/config.ts';
import type { Db } from '../server/db/core.ts';
import type { Gateways } from '../server/domain/giftRequests.ts';
import { createSimulator } from '../server/gateway/simulator.ts';
import { DEMO_PIN_HASH } from '../server/seed/demoPinHash.ts';
import { DEMO_PIN, seedBase, seedDemo, type Base } from '../server/seed/seed.ts';
import { startOfNairobiDay } from '../shared/time.ts';
import { fixedClock, openTestDb, PHONE_KEY, TEST_CONFIG } from './helpers.ts';

export interface Reply {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper: JSON bodies are asserted field by field
  body: any;
  headers: Headers;
}

/** A browser stand-in: keeps the session cookie and the CSRF token, and sends requests straight to the app. */
export class Client {
  cookie = '';
  csrf = '';
  private n = 0;
  constructor(private readonly app: ReturnType<typeof createApp>) {}

  async call(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Reply> {
    const h: Record<string, string> = { ...headers };
    if (this.cookie) h.cookie = this.cookie;
    if (this.csrf && method !== 'GET' && !('x-csrf-token' in h)) h['x-csrf-token'] = this.csrf;
    if (body !== undefined) h['content-type'] = 'application/json';
    if (method !== 'GET' && !('idempotency-key' in h) && !('Idempotency-Key' in h)) {
      this.n += 1;
      h['Idempotency-Key'] = `auto-key-${this.n}-${Math.random().toString(16).slice(2)}`;
    }
    const res = await this.app.request(`http://sadaka.test${path}`, {
      method,
      headers: { host: 'sadaka.test', ...h },
      ...(body === undefined
        ? {}
        : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
    for (const line of res.headers.getSetCookie?.() ?? []) {
      const pair = line.split(';')[0] as string;
      this.cookie = /Max-Age=0|expires=Thu, 01 Jan 1970/i.test(line) ? '' : pair;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same reason
    let parsed: any = null;
    try {
      parsed = await res.json();
    } catch {
      /* no body */
    }
    return { status: res.status, body: parsed, headers: res.headers };
  }
  get = (path: string) => this.call('GET', path);
  post = (path: string, body: unknown, headers?: Record<string, string>) =>
    this.call('POST', path, body, headers);
  put = (path: string, body: unknown) => this.call('PUT', path, body);

  async signIn(username: string, pin: string = DEMO_PIN) {
    const r = await this.post('/api/auth/login', { username, pin });
    if (r.status === 200) this.csrf = r.body.data.csrf;
    return r;
  }
}

export interface Rig {
  db: Db;
  app: ReturnType<typeof createApp>;
  clock: ReturnType<typeof fixedClock>;
  config: Config;
  base: Base;
  gateways: Gateways;
  client: (username?: string) => Promise<Client>;
}

export async function rig(
  opts: { date?: string; demo?: boolean; seed?: 'demo' | 'base' } = {},
): Promise<Rig> {
  const db = await openTestDb();
  const clock = fixedClock(opts.date ?? '2026-11-18');
  const config: Config = { ...TEST_CONFIG, phoneHashKey: PHONE_KEY, demo: opts.demo ?? false };
  const seedOpts = {
    now: startOfNairobiDay(opts.date ?? '2026-11-18') + 9 * 3600_000,
    config,
    pinHash: DEMO_PIN_HASH,
  };
  const base = opts.seed === 'base' ? await seedBase(db, seedOpts) : await seedDemo(db, seedOpts);
  const gateways: Gateways = {
    simulator: createSimulator({ now: clock.now }),
    gateway: createSimulator({ now: clock.now, cap: 1_000 }),
    sandbox: createSimulator({ now: clock.now, cap: 100 }),
  };
  const app = createApp({ db, config, now: clock.now, gateways });
  return {
    db,
    app,
    clock,
    config,
    base,
    gateways,
    client: async (username) => {
      const c = new Client(app);
      if (username) {
        const r = await c.signIn(username);
        if (r.status !== 200)
          throw new Error(`sign-in failed for ${username}: ${JSON.stringify(r.body)}`);
      }
      return c;
    },
  };
}
