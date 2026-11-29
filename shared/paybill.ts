import { maskPhone, normalisePhone } from './phone.ts';
import { parseMemberNo } from './memberNo.ts';
import { isKes } from './money.ts';
import { NAIROBI_OFFSET_MS, isDate } from './time.ts';

/**
 * Reading a paybill statement and matching each line to a fund and, when the account field says so, to a member.
 * Pure: no I/O. A fuzzy guess is only ever a suggestion (an exception for a person to confirm), never applied.
 */
export const MAX_IMPORT_BYTES = 200_000;
export const MAX_IMPORT_ROWS = 2_000;

export interface PaybillRow {
  /** 1-based line in the file, header included, so a message can say where. */
  line: number;
  receipt: string;
  paidAtMs: number;
  /** Nairobi calendar date of the payment. */
  paidOn: string;
  amountKes: number;
  account: string;
  payerMasked: string | null;
}

export interface Problem {
  line: number;
  message: string;
}

const HEADERS = {
  receipt: ['receipt', 'receipt no', 'receipt no.', 'receipt number', 'transaction id', 'trans id'],
  time: ['completion time', 'time', 'date', 'transaction date', 'trans time'],
  amount: ['paid in', 'amount', 'trans amount', 'credit'],
  withdrawn: ['withdrawn', 'debit'],
  account: [
    'a/c no',
    'a/c no.',
    'account',
    'account no',
    'account number',
    'bill ref',
    'bill ref number',
    'reference',
  ],
  phone: ['other party info', 'phone', 'msisdn', 'payer', 'other party'],
  status: ['transaction status', 'status'],
} as const;

/** Splits CSV text into rows of cells, handling quoted cells, doubled quotes and CRLF. */
export function splitCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i] as string;
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i += 1;
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

/** "2026-11-15 10:42:03" or "15-11-2026 10:42" (Nairobi time) to an instant. */
export function parseNairobiTime(input: string): { ms: number; date: string } | null {
  const t = input.trim();
  let y: number, mo: number, d: number;
  let rest: string;
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](.*))?$/.exec(t);
  if (m) {
    [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    rest = m[4] ?? '';
  } else {
    m = /^(\d{2})[-/](\d{2})[-/](\d{4})(?:[ T](.*))?$/.exec(t);
    if (!m) return null;
    [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    rest = m[4] ?? '';
  }
  const date = `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  if (!isDate(date)) return null;
  const tm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(rest.trim());
  if (rest.trim() !== '' && !tm) return null;
  const hh = tm ? Number(tm[1]) : 0;
  const mm = tm ? Number(tm[2]) : 0;
  const ss = tm ? Number(tm[3] ?? 0) : 0;
  if (hh > 23 || mm > 59 || ss > 59) return null;
  const ms = Date.UTC(y, mo - 1, d, hh, mm, ss) - NAIROBI_OFFSET_MS;
  return { ms, date };
}

/** "1,000.00" -> 1000. Cents are refused: this product works in whole shillings. */
export function parseAmount(input: string): number | null {
  const cleaned = input.trim().replace(/,/g, '');
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!m) return null;
  if (m[2] !== undefined && Number(m[2]) !== 0) return null;
  const n = Number(m[1]);
  return isKes(n) && n > 0 ? n : null;
}

export interface ParsedStatement {
  rows: PaybillRow[];
  problems: Problem[];
  /** Lines read, not counting the header or blank lines. */
  lines: number;
}

export function parsePaybillCsv(text: string): ParsedStatement {
  const problems: Problem[] = [];
  if (text.length > MAX_IMPORT_BYTES)
    return {
      rows: [],
      lines: 0,
      problems: [
        {
          line: 0,
          message: `The file is larger than ${MAX_IMPORT_BYTES / 1000} KB. Split it by month.`,
        },
      ],
    };
  const cells = splitCsv(text);
  if (cells.length === 0)
    return { rows: [], lines: 0, problems: [{ line: 0, message: 'The file is empty.' }] };
  const header = (cells[0] as string[]).map((c) => c.trim().toLowerCase());
  const col = (names: readonly string[]): number => header.findIndex((h) => names.includes(h));
  const idx = {
    receipt: col(HEADERS.receipt),
    time: col(HEADERS.time),
    amount: col(HEADERS.amount),
    withdrawn: col(HEADERS.withdrawn),
    account: col(HEADERS.account),
    phone: col(HEADERS.phone),
    status: col(HEADERS.status),
  };
  const missing = (['receipt', 'time', 'amount', 'account'] as const).filter((k) => idx[k] < 0);
  if (missing.length)
    return {
      rows: [],
      lines: 0,
      problems: [
        {
          line: 1,
          message: `The first line must name these columns: ${missing.join(', ')}. Found: ${header.join(', ') || 'nothing'}.`,
        },
      ],
    };
  if (cells.length - 1 > MAX_IMPORT_ROWS)
    return {
      rows: [],
      lines: cells.length - 1,
      problems: [
        { line: 0, message: `More than ${MAX_IMPORT_ROWS} lines. Split the file by month.` },
      ],
    };
  const rows: PaybillRow[] = [];
  const seen = new Set<string>();
  cells.slice(1).forEach((r, i) => {
    const line = i + 2;
    const get = (k: number) => (k >= 0 ? (r[k] ?? '').trim() : '');
    const status = get(idx.status);
    if (idx.status >= 0 && status !== '' && !/^completed$/i.test(status)) return;
    const withdrawn = idx.withdrawn >= 0 ? get(idx.withdrawn).replace(/,/g, '') : '';
    if (withdrawn !== '' && Number(withdrawn) > 0) return;
    const receipt = get(idx.receipt).toUpperCase();
    if (!/^[A-Z0-9]{8,12}$/.test(receipt))
      return void problems.push({
        line,
        message: 'The receipt number should be 8 to 12 letters and digits.',
      });
    if (seen.has(receipt))
      return void problems.push({
        line,
        message: `Receipt ${receipt} appears twice in this file; the second is skipped.`,
      });
    const when = parseNairobiTime(get(idx.time));
    if (!when)
      return void problems.push({
        line,
        message: 'The date and time should look like 2026-11-15 10:42:03.',
      });
    const amount = parseAmount(get(idx.amount));
    if (amount === null)
      return void problems.push({
        line,
        message: 'The amount must be whole shillings, for example 1,000 or 1,000.00.',
      });
    seen.add(receipt);
    const phone = idx.phone >= 0 ? get(idx.phone) : '';
    const normal = normalisePhone(phone);
    rows.push({
      line,
      receipt,
      paidAtMs: when.ms,
      paidOn: when.date,
      amountKes: amount,
      account: get(idx.account).slice(0, 60),
      // A statement already masks phones (2547****123). Keep only a masked form, never a full number.
      payerMasked: normal ? maskPhone(normal) : phone.includes('*') ? phone.slice(0, 20) : null,
    });
  });
  return { rows, problems, lines: cells.length - 1 };
}

// ---- matching the account field ---------------------------------------------------------------------------

export interface FundRef {
  id: number;
  code: string;
  name: string;
}

export type MatchStatus = 'exact' | 'fund_only' | 'member_only' | 'unmatched';

export interface Suggestion {
  /** Member serial and fund id that might be right. A suggestion is never applied without a person. */
  serial: number | null;
  fundId: number | null;
  reason: string;
}

export interface Match {
  status: MatchStatus;
  serial: number | null;
  fundId: number | null;
  suggestion: Suggestion | null;
  why: string;
}

export function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [
    i,
    ...new Array<number>(b.length).fill(0),
  ]);
  for (let j = 1; j <= b.length; j += 1) (dp[0] as number[])[j] = j;
  for (let i = 1; i <= a.length; i += 1)
    for (let j = 1; j <= b.length; j += 1)
      (dp[i] as number[])[j] = Math.min(
        (dp[i - 1] as number[])[j]! + 1,
        (dp[i] as number[])[j - 1]! + 1,
        (dp[i - 1] as number[])[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
  return (dp[a.length] as number[])[b.length] as number;
}

const MEMBER_IN_TEXT = /\bM[\s-]?(\d{4})[\s-]?(\d)\b/i;

/**
 * Reads an account field such as `TITHE`, `M-0042-3 BUILD`, `bulding` or `M-0042-3`. `knownSerials` is the set of
 * member serials that exist; the caller supplies it so this stays pure.
 */
export function matchAccount(
  account: string,
  funds: readonly FundRef[],
  knownSerials: ReadonlySet<number>,
): Match {
  const text = account.toUpperCase().trim();
  let serial: number | null = null;
  let memberProblem: string | null = null;
  let rest = text;
  const m = MEMBER_IN_TEXT.exec(text);
  if (m) {
    const parsed = parseMemberNo(m[0]);
    rest = text.replace(m[0], ' ');
    if (!parsed.ok)
      memberProblem = 'The member number has a typing mistake: its last digit does not fit.';
    else if (!knownSerials.has(parsed.serial)) memberProblem = 'No member has that number.';
    else serial = parsed.serial;
  }
  const tokens = rest.split(/[^A-Z0-9]+/).filter(Boolean);
  const exactFund = (t: string): FundRef | undefined =>
    funds.find(
      (f) => f.code.toUpperCase() === t || f.name.toUpperCase().replace(/[^A-Z0-9]+/g, '') === t,
    );
  let fund: FundRef | undefined;
  for (const t of tokens) {
    fund = exactFund(t);
    if (fund) break;
  }
  if (!fund && tokens.length > 1) fund = exactFund(tokens.join(''));
  if (serial !== null && fund)
    return {
      status: 'exact',
      serial,
      fundId: fund.id,
      suggestion: null,
      why: 'Member number and fund both match.',
    };
  if (serial === null && !memberProblem && fund)
    return {
      status: 'fund_only',
      serial: null,
      fundId: fund.id,
      suggestion: null,
      why: `Fund ${fund.code}, no member number.`,
    };
  if (serial !== null)
    return {
      status: 'member_only',
      serial,
      fundId: null,
      suggestion: { serial, fundId: null, reason: 'The member number matches; choose the fund.' },
      why: 'The member number matches but no fund was named.',
    };
  // Nothing exact. Offer a suggestion for a person to confirm.
  let near: { f: FundRef; d: number } | null = null;
  for (const t of tokens) {
    if (t.length < 4) continue;
    for (const f of funds) {
      const candidates = [
        f.code.toUpperCase(),
        ...f.name
          .toUpperCase()
          .split(/[^A-Z0-9]+/)
          .filter((w) => w.length >= 4),
      ];
      for (const c of candidates) {
        const d = editDistance(t, c);
        if (d <= 2 && (!near || d < near.d)) near = { f, d };
      }
    }
  }
  const why =
    memberProblem ??
    (near
      ? 'No fund matched exactly.'
      : 'Nothing in the account field matched a fund or a member.');
  return {
    status: 'unmatched',
    serial: null,
    fundId: fund ? fund.id : null,
    suggestion:
      near || fund
        ? {
            serial: null,
            fundId: (fund ?? (near as { f: FundRef }).f).id,
            reason: near ? `Looks like ${near.f.name}.` : `Fund ${(fund as FundRef).code} matched.`,
          }
        : null,
    why,
  };
}
