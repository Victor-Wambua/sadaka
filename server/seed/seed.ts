import type { Config } from '../config.ts';
import type { Db } from '../db/core.ts';
import { insert, run } from '../db/core.ts';
import {
  addDays,
  addMonths,
  nairobiDate,
  periodOf,
  startOfNairobiDay,
  weekdayIndex,
} from '../../shared/time.ts';
import type { Role } from '../../shared/permissions.ts';
import { signCount, startCount, submitEntry } from '../domain/counts.ts';
import type { Actor, Ctx } from '../domain/context.ts';
import { SYSTEM_ACTOR } from '../domain/context.ts';
import { recordGift } from '../domain/gifts.ts';
import { accountBalance, fundBalance } from '../domain/journal.ts';
import { createMember } from '../domain/members.ts';
import { createFund, addServiceDay } from '../domain/setup.ts';
import {
  decideExpense,
  decideTransfer,
  proposeExpense,
  proposeTransfer,
} from '../domain/spending.ts';
import { treasurerView } from '../domain/statements.ts';

/** The demo's sign-in PIN is shown on the sign-in page: every account and every record here is invented. */
export const DEMO_PIN = '135790';

export interface SeedOptions {
  /** The instant the demo is created for. Everything is dated relative to it, so the demo is never stale. */
  now: number;
  config: Config;
  /** A precomputed PBKDF2 hash of DEMO_PIN, so opening the demo does not spend CPU deriving one. */
  pinHash: string;
  /** Called now and then so a page can paint while the data is made. */
  yieldToMain?: () => Promise<void>;
}

export const DEMO_STAFF = [
  { username: 'treasurer', name: 'Njeri', role: 'treasurer' },
  { username: 'counter1', name: 'Baraka', role: 'counter' },
  { username: 'counter2', name: 'Halima', role: 'counter' },
  { username: 'chair', name: 'Mzee Kibet', role: 'committee' },
  { username: 'secretary', name: 'Amani', role: 'committee' },
  { username: 'pastor', name: 'Pastor Joseph', role: 'pastor' },
  { username: 'auditor', name: 'Wangari', role: 'auditor' },
] as const satisfies readonly { username: string; name: string; role: Role }[];

/** Invented first names only. No surnames, no households, no real people. */
export const DEMO_FIRST_NAMES = [
  'Wanjiru',
  'Otieno',
  'Achieng',
  'Kamau',
  'Atieno',
  'Mwende',
  'Kiprono',
  'Njoki',
  'Odhiambo',
  'Chebet',
  'Mutua',
  'Naliaka',
  'Barasa',
  'Akinyi',
  'Kariuki',
  'Wambui',
  'Omondi',
  'Jepchirchir',
  'Mbugua',
  'Nyambura',
  'Kimani',
  'Awuor',
  'Cheruiyot',
  'Muthoni',
  'Onyango',
  'Nekesa',
  'Maina',
  'Adhiambo',
  'Rotich',
  'Wairimu',
  'Ouma',
  'Zawadi',
  'Juma',
  'Neema',
  'Faraja',
  'Tumaini',
  'Imani',
  'Pendo',
  'Sifa',
  'Furaha',
] as const;

/** An invented phone number for a demo member, in a range used for nothing else. */
export const demoPhone = (serial: number): string => `0700 100 ${String(serial).padStart(3, '0')}`;

export interface Base {
  users: Record<string, Actor>;
  funds: { general: number; tithe: number; build: number; mission: number; benevolence: number };
  serviceId: number;
}

/** The church, its funds, its service day and its staff. Tests and the demo both start here. */
export async function seedBase(db: Db, o: SeedOptions): Promise<Base> {
  run(
    db,
    `INSERT INTO church (id, name, place, retention_years) VALUES (1, 'Mwangaza Chapel (demo)', 'Nairobi, an invented church', 7)`,
  );
  const sys: Ctx = { db, now: () => o.now, actor: SYSTEM_ACTOR, requestId: 'seed' };
  const users: Record<string, Actor> = {};
  for (const u of DEMO_STAFF) {
    const id = insert(
      db,
      'INSERT INTO users (username, name, role, pin_hash, created_at) VALUES (?,?,?,?,?)',
      u.username,
      u.name,
      u.role,
      o.pinHash,
      o.now,
    );
    users[u.username] = { id, name: u.name, role: u.role };
  }
  // `createUser` (server/auth.ts) is the path for adding staff later; the seed inserts the precomputed hash directly.
  const as = (a: Actor): Ctx => ({ ...sys, actor: a });
  const t = as(users.treasurer as Actor);
  const f = (
    code: string,
    name: string,
    description: string,
    restricted: boolean,
    allowed: string[] = [],
  ) => createFund(t, { code, name, description, restricted, allowedCategories: allowed }).id;
  const funds = {
    general: f(
      'GEN',
      'General fund',
      'Running the church: stipend, electricity, repairs and supplies.',
      false,
    ),
    tithe: f('TITHE', 'Tithe', 'Tithes, available for the work of the church.', false),
    build: f(
      'BUILD',
      'Building fund',
      'The new hall. Restricted: construction, materials and professional fees only.',
      true,
      ['construction', 'professional'],
    ),
    mission: f(
      'MISSION',
      'Mission trip',
      'The youth mission trip. Restricted: travel and supplies only.',
      true,
      ['travel', 'supplies'],
    ),
    benevolence: f(
      'BENEV',
      'Benevolence',
      'Help for people in need. Restricted: assistance only, recorded by case reference.',
      true,
      ['assistance'],
    ),
  };
  const svc = addServiceDay(t, { name: 'Sunday service', weekday: 0 });
  return { users, funds, serviceId: svc.id };
}

/** A tiny deterministic generator, so the demo's history is the same every time it is made for the same date. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Sundays from the first of last month up to today, oldest first. */
export function sundaysSince(today: string): string[] {
  const first = `${addMonths(periodOf(today), -1)}-01`;
  const out: string[] = [];
  for (let d = first; d <= today; d = addDays(d, 1)) if (weekdayIndex(d) === 6) out.push(d);
  return out;
}

/**
 * Last month and this month so far, made with the real domain code: Sunday counts (one with a recount), M-Pesa
 * prompts, paybill gifts, approved and pending spending, one approved release, and a few logged treasurer views.
 * The most recent Sunday is deliberately left uncounted so the count flow can be tried from the start.
 */
export async function seedDemo(db: Db, o: SeedOptions): Promise<Base> {
  const base = await seedBase(db, o);
  const rnd = lcg(Number(nairobiDate(o.now).replaceAll('-', '')));
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T;
  let at = o.now;
  const ctxFor = (a: Actor): Ctx => ({ db, now: () => at, actor: a, requestId: 'seed' });
  const at10 = (date: string, hour = 10, minute = 0) => {
    at = startOfNairobiDay(date) + (hour * 60 + minute) * 60_000;
  };
  const u = base.users as Record<string, Actor>;
  const treasurer = ctxFor(u.treasurer as Actor);
  const today = nairobiDate(o.now);
  const [FIRST_PERIOD] = [addMonths(periodOf(today), -1)];

  // Members, joined well before last month.
  at10(addDays(`${FIRST_PERIOD}-01`, -60));
  for (let i = 0; i < DEMO_FIRST_NAMES.length; i += 1) {
    await createMember(treasurer, o.config.phoneHashKey, {
      firstName: DEMO_FIRST_NAMES[i] as string,
      // Every fifth member has no phone on file: a statement for them is issued by the treasurer.
      ...(i % 5 === 4 ? {} : { phone: demoPhone(i + 1) }),
      consentNoted: true,
    });
    if (i % 10 === 9) await o.yieldToMain?.();
  }
  const memberSerials = Array.from({ length: DEMO_FIRST_NAMES.length }, (_, i) => i + 1);
  const F = base.funds;
  const round100 = (n: number) => Math.max(100, Math.round(n / 100) * 100);

  const sundays = sundaysSince(today);
  const uncounted = sundays.at(-1);
  const recountOn = sundays.find((s) => periodOf(s) === FIRST_PERIOD && s !== uncounted);
  let receiptSeq = 1000;
  for (const sunday of sundays) {
    if (sunday === uncounted) continue;
    at10(sunday, 13, 0);
    const counts = ctxFor(u.counter1 as Actor);
    const id = startCount(counts, { serviceId: base.serviceId, serviceDate: sunday });
    const lines: { fundId: number; memberId: number | null; amountKes: number }[] = [];
    for (const fundId of [F.general, F.tithe, F.build, F.mission])
      lines.push({ fundId, memberId: null, amountKes: round100(2000 + rnd() * 5000) });
    lines.push({ fundId: F.benevolence, memberId: null, amountKes: round100(500 + rnd() * 1000) });
    const envelopes = 6 + Math.floor(rnd() * 4);
    const seen = new Set<number>();
    for (let k = 0; k < envelopes; k += 1) {
      const m = pick(memberSerials);
      if (seen.has(m)) continue;
      seen.add(m);
      lines.push({
        fundId: rnd() < 0.7 ? F.tithe : F.general,
        memberId: m,
        amountKes: round100(500 + rnd() * 4500),
      });
      if (rnd() < 0.3)
        lines.push({ fundId: F.build, memberId: m, amountKes: round100(500 + rnd() * 1500) });
    }
    const c1 = ctxFor(u.counter1 as Actor);
    const c2 = ctxFor(u.counter2 as Actor);
    if (sunday === recountOn) {
      // First round: the second counter mistypes one envelope. They see the difference, count again and agree.
      submitEntry(c1, id, { lines });
      at += 4 * 60_000;
      const wrong = lines.map((l, i) =>
        i === lines.length - 1 ? { ...l, amountKes: l.amountKes + 1000 } : l,
      );
      submitEntry(c2, id, { lines: wrong });
      at += 6 * 60_000;
      submitEntry(c1, id, {
        lines,
        note: 'Recounted the envelopes together; the last one was mistyped.',
      });
      at += 3 * 60_000;
      submitEntry(c2, id, { lines });
    } else {
      submitEntry(c1, id, { lines });
      at += 5 * 60_000;
      submitEntry(c2, id, { lines });
    }
    at += 2 * 60_000;
    signCount(c1, id);
    at += 60_000;
    signCount(c2, id);
    await o.yieldToMain?.();
  }

  // M-Pesa prompts and paybill gifts across both months, up to today.
  const days: string[] = [];
  for (let d = `${FIRST_PERIOD}-01`; d <= today; d = addDays(d, 1)) days.push(d);
  const system: Ctx = ctxFor(SYSTEM_ACTOR);
  for (const d of days) {
    const n = rnd() < 0.55 ? 1 : 0;
    for (let k = 0; k < n; k += 1) {
      at10(d, 9 + Math.floor(rnd() * 9), Math.floor(rnd() * 60));
      const member = rnd() < 0.7 ? pick(memberSerials) : null;
      const lines =
        rnd() < 0.35
          ? [
              { fundId: F.tithe, amountKes: round100(1000 + rnd() * 3000) },
              { fundId: F.build, amountKes: round100(500 + rnd() * 1500) },
            ]
          : [
              {
                fundId: pick([F.tithe, F.general, F.mission]),
                amountKes: round100(300 + rnd() * 2500),
              },
            ];
      recordGift(system, {
        memberId: member,
        method: rnd() < 0.6 ? 'mpesa_prompt' : 'paybill',
        sourceRef: `seed:${d}:${k}`,
        mpesaReceipt: `SEED${String((receiptSeq += 1)).padStart(6, '0')}`,
        payerMasked: `2547****${String(100 + Math.floor(rnd() * 899))}`,
        attribution: member === null ? 'no_claim' : 'member_number',
        receivedAt: at,
        givenOn: d,
        lines,
        issueReceipt: member !== null,
        bookForward: true,
      });
    }
  }
  await o.yieldToMain?.();

  // Spending: last month, proposed by the treasurer and approved by someone else.
  const chair = ctxFor(u.chair as Actor);
  // The amount asked for is trimmed to what the fund and the account really hold, so the demo never starts from a refusal.
  const spend = (
    date: string,
    fundId: number,
    category: string,
    wanted: number,
    payee: string,
    description: string,
    paidFrom: 'mpesa' | 'cash',
  ) => {
    at10(date, 11);
    const room = Math.min(
      fundBalance(db, fundId),
      accountBalance(db, paidFrom === 'cash' ? 'CASH' : 'MPESA'),
    );
    const amountKes = Math.min(wanted, Math.floor((room * 0.8) / 100) * 100);
    if (amountKes < 500) return;
    const id = proposeExpense(treasurer, {
      fundId,
      category,
      amountKes,
      paidFrom,
      payee,
      description,
      spentOn: date,
    });
    at10(date, 16);
    decideExpense(chair, id, { approve: true, reason: 'Within the budget the committee agreed.' });
  };
  const dayOf = (period: string, n: number) => `${period}-${String(n).padStart(2, '0')}`;
  const P1 = FIRST_PERIOD;
  spend(dayOf(P1, 5), F.general, 'stipend', 30_000, 'Pastor Joseph', 'Monthly stipend', 'cash');
  spend(dayOf(P1, 9), F.general, 'utilities', 8_500, 'Power company', 'Electricity', 'mpesa');
  spend(
    dayOf(P1, 14),
    F.build,
    'construction',
    25_000,
    'Hall builders',
    'Cement and sand for the hall',
    'cash',
  );
  spend(
    dayOf(P1, 18),
    F.general,
    'maintenance',
    6_000,
    'Roof repair',
    'Gutters over the porch',
    'cash',
  );
  spend(
    dayOf(P1, 20),
    F.mission,
    'travel',
    9_000,
    'Bus hire',
    'Deposit for the mission trip bus',
    'mpesa',
  );
  spend(
    dayOf(P1, 22),
    F.benevolence,
    'assistance',
    4_000,
    'CASE-014',
    'Help with school fees',
    'cash',
  );
  await o.yieldToMain?.();

  // A release of restriction, approved by the committee with a reason, so the ledger and report show how it looks.
  at10(dayOf(P1, 24), 10);
  const tid = proposeTransfer(treasurer, {
    fromFundId: F.mission,
    toFundId: F.benevolence,
    amountKes: Math.max(100, Math.min(1_500, Math.floor(fundBalance(db, F.mission) / 200) * 100)),
    reason:
      'The trip is smaller than planned and the youth leaders agreed to release this to benevolence.',
  });
  at10(dayOf(P1, 25), 15);
  decideTransfer(chair, tid, {
    approve: true,
    reason: 'Youth leaders confirmed in writing; recorded as a release.',
  });

  // Pending in the current month, for the committee to try. Proposed by the treasurer, so the chair or the secretary decides.
  at10(today, 8, 30);
  const general = fundBalance(db, F.general);
  if (periodOf(today) !== P1 && general >= 5_000) {
    proposeExpense(treasurer, {
      fundId: F.general,
      category: 'supplies',
      amountKes: 3_200,
      paidFrom: 'mpesa',
      payee: 'Stationery shop',
      description: 'Printing for the new year booklets',
      spentOn: today,
    });
    proposeTransfer(treasurer, {
      fromFundId: F.general,
      toFundId: F.benevolence,
      amountKes: Math.min(2_000, Math.floor((general - 3_200) / 100) * 100),
      reason: 'Top up the benevolence fund before the school fees season.',
    });
  }

  // Two logged views by the treasurer, so the access log is not empty.
  at10(addDays(today, -3), 19);
  treasurerView(treasurer, 3, Number(nairobiDate(at).slice(0, 4)), 'statement_request');
  at10(addDays(today, -2), 19, 20);
  treasurerView(treasurer, 8, Number(nairobiDate(at).slice(0, 4)), 'member_query');
  at = o.now;
  return base;
}
