import type { Db } from './core.ts';

/**
 * Schema, in numbered migrations. Money, counts and records of who looked at what are append-only: triggers
 * refuse UPDATE and DELETE. Other triggers refuse what the pure rules in `shared/` refuse, independently of the
 * code that calls them:
 *
 *  - a fund going below zero, or the M-Pesa or cash account going below zero;
 *  - an expense posted to a restricted fund for a purpose it does not allow;
 *  - a journal entry or a recorded gift dated in a closed month;
 *  - a test (sandbox) gift touching the journal;
 *  - receipt numbers that skip;
 *  - a cash entry without two different counters who both signed the same agreed count;
 *  - an expense or transfer approved by the person who proposed it, or a transfer approved by anyone but the committee;
 *  - a fund's restriction being changed once it holds money.
 *
 * Equality of debits and credits within each fund is checked when an entry is posted (`journal.ts`) and re-checked by
 * `verifyBooks`.
 */
const APPEND_ONLY = [
  'gifts',
  'gift_lines',
  'receipts',
  'journal_entries',
  'journal_lines',
  'counts',
  'count_entries',
  'count_lines',
  'count_notes',
  'count_signoffs',
  'cash_entries',
  'expenses',
  'transfers',
  'approvals',
  'giving_views',
  'statements_issued',
  'period_events',
  'audit_log',
];

const MIGRATION_1 = `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE church (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  place TEXT NOT NULL DEFAULT '' CHECK (length(place) <= 80),
  retention_years INTEGER NOT NULL DEFAULT 7 CHECK (retention_years BETWEEN 1 AND 30)
);

CREATE TABLE funds (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE CHECK (code GLOB '[A-Z0-9]*' AND length(code) BETWEEN 2 AND 12),
  name TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 2 AND 60),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 200),
  restricted INTEGER NOT NULL CHECK (restricted IN (0,1)),
  allowed_categories TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  sort INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  CHECK (restricted = 0 OR allowed_categories <> '[]')
);
CREATE TRIGGER funds_no_delete BEFORE DELETE ON funds BEGIN SELECT RAISE(ABORT, 'funds are never deleted'); END;

CREATE TABLE service_days (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 60),
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1))
);

CREATE TABLE members (
  id INTEGER PRIMARY KEY CHECK (id BETWEEN 1 AND 9999),
  first_name TEXT NOT NULL CHECK (length(first_name) BETWEEN 1 AND 40),
  phone_masked TEXT,
  phone_hash TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  consent_noted_at INTEGER NOT NULL,
  joined_on TEXT NOT NULL,
  anonymised_at INTEGER,
  created_at INTEGER NOT NULL,
  CHECK ((phone_masked IS NULL) = (phone_hash IS NULL))
);
CREATE UNIQUE INDEX members_phone ON members(phone_hash) WHERE phone_hash IS NOT NULL;
CREATE TRIGGER members_no_delete BEFORE DELETE ON members BEGIN SELECT RAISE(ABORT, 'members are anonymised, never deleted'); END;

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE CHECK (length(username) BETWEEN 2 AND 40),
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('treasurer','counter','committee','pastor','auditor')),
  pin_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at INTEGER NOT NULL
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  csrf_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE login_attempts (
  username TEXT PRIMARY KEY,
  failures INTEGER NOT NULL,
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
-- Failed attempts on the public routes (statement check, gift requests), by bucket: one per member number, and one overall.
CREATE TABLE throttle (
  bucket TEXT PRIMARY KEY,
  failures INTEGER NOT NULL,
  window_start INTEGER NOT NULL,
  locked_until INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE idempotency_keys (
  key TEXT NOT NULL,
  scope TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status INTEGER NOT NULL,
  response TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (key, scope)
);

-- A month is open unless it has a row saying closed. Only the latest closed month can be reopened (domain code).
CREATE TABLE periods (
  period TEXT PRIMARY KEY CHECK (period GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
  status TEXT NOT NULL CHECK (status IN ('open','closed')),
  changed_at INTEGER NOT NULL,
  changed_by INTEGER
);
CREATE TABLE period_events (
  id INTEGER PRIMARY KEY,
  period TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('close','reopen')),
  reason TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 300),
  at INTEGER NOT NULL,
  by_user INTEGER
);

-- ---- gifts and receipts --------------------------------------------------------------------------------------

CREATE TABLE gifts (
  id INTEGER PRIMARY KEY,
  member_id INTEGER REFERENCES members(id),
  method TEXT NOT NULL CHECK (method IN ('mpesa_prompt','paybill','cash_envelope','cash_loose','sandbox_test')),
  is_test INTEGER NOT NULL DEFAULT 0 CHECK (is_test IN (0,1)),
  total_kes INTEGER NOT NULL CHECK (total_kes BETWEEN 1 AND 10000000),
  source_ref TEXT NOT NULL UNIQUE,
  mpesa_receipt TEXT,
  payer_masked TEXT,
  attribution TEXT NOT NULL DEFAULT '',
  received_at INTEGER NOT NULL,
  given_on TEXT NOT NULL,
  period TEXT NOT NULL,
  late_after_close INTEGER NOT NULL DEFAULT 0 CHECK (late_after_close IN (0,1)),
  count_id INTEGER,
  import_id INTEGER,
  recorded_by INTEGER,
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  CHECK ((method = 'sandbox_test') = (is_test = 1))
);
CREATE UNIQUE INDEX gifts_mpesa_receipt ON gifts(mpesa_receipt) WHERE mpesa_receipt IS NOT NULL AND is_test = 0;
CREATE INDEX gifts_period ON gifts(period);
CREATE INDEX gifts_member ON gifts(member_id, given_on);
CREATE TRIGGER gifts_period_open BEFORE INSERT ON gifts
WHEN NEW.is_test = 0 AND EXISTS (SELECT 1 FROM periods WHERE period = NEW.period AND status = 'closed')
BEGIN SELECT RAISE(ABORT, 'that month is closed'); END;

CREATE TABLE gift_lines (
  id INTEGER PRIMARY KEY,
  gift_id INTEGER NOT NULL REFERENCES gifts(id),
  fund_id INTEGER NOT NULL REFERENCES funds(id),
  amount_kes INTEGER NOT NULL CHECK (amount_kes BETWEEN 1 AND 10000000),
  UNIQUE (gift_id, fund_id)
);
CREATE INDEX gift_lines_fund ON gift_lines(fund_id);
CREATE TRIGGER gift_lines_within_total AFTER INSERT ON gift_lines
BEGIN
  SELECT RAISE(ABORT, 'gift lines exceed the gift total')
  WHERE (SELECT COALESCE(SUM(amount_kes),0) FROM gift_lines WHERE gift_id = NEW.gift_id)
      > (SELECT total_kes FROM gifts WHERE id = NEW.gift_id);
END;

CREATE TABLE receipts (
  id INTEGER PRIMARY KEY,
  series TEXT NOT NULL CHECK (series IN ('R','T')),
  no INTEGER NOT NULL CHECK (no >= 1),
  gift_id INTEGER NOT NULL UNIQUE REFERENCES gifts(id),
  total_kes INTEGER NOT NULL CHECK (total_kes > 0),
  issued_at INTEGER NOT NULL,
  UNIQUE (series, no)
);
CREATE TRIGGER receipts_gapless BEFORE INSERT ON receipts
BEGIN
  SELECT RAISE(ABORT, 'receipt numbers must be gapless')
  WHERE NEW.no <> COALESCE((SELECT MAX(no) FROM receipts WHERE series = NEW.series), 0) + 1;
END;

-- A gift asked for by prompt: written before the gateway is called, updated as the gateway answers.
CREATE TABLE gift_requests (
  id TEXT PRIMARY KEY,
  lines TEXT NOT NULL,
  total_kes INTEGER NOT NULL CHECK (total_kes > 0),
  provider TEXT NOT NULL CHECK (provider IN ('simulator','gateway','sandbox')),
  idem_key TEXT NOT NULL UNIQUE,
  gateway_payment_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('creating','pending','succeeded','failed','cancelled','timed_out','needs_review')),
  flags TEXT NOT NULL DEFAULT '[]',
  result_desc TEXT NOT NULL DEFAULT '',
  receipt TEXT,
  gift_id INTEGER REFERENCES gifts(id),
  phone_masked TEXT,
  phone_hash TEXT,
  serial_claim INTEGER,
  record_to_me INTEGER NOT NULL DEFAULT 0 CHECK (record_to_me IN (0,1)),
  attribution TEXT NOT NULL DEFAULT '',
  started_period TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_polled_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX gift_requests_status ON gift_requests(status);

CREATE TABLE imports (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('paybill')),
  filename TEXT NOT NULL CHECK (length(filename) <= 80),
  lines INTEGER NOT NULL,
  applied INTEGER NOT NULL,
  duplicates INTEGER NOT NULL,
  exceptions INTEGER NOT NULL,
  problems INTEGER NOT NULL,
  applied_kes INTEGER NOT NULL,
  exception_kes INTEGER NOT NULL,
  imported_by INTEGER,
  imported_at INTEGER NOT NULL
);
-- Totals are filled in as the file is read, so an import row is updated once; it is never deleted.
CREATE TRIGGER imports_no_delete BEFORE DELETE ON imports BEGIN SELECT RAISE(ABORT, 'imports are never deleted'); END;

-- Money that arrived but could not be placed without a person: a paybill line that did not match, a gateway result that needs a look.
CREATE TABLE exceptions (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('paybill_unmatched','gateway_review')),
  source_ref TEXT NOT NULL UNIQUE,
  mpesa_receipt TEXT,
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  raised_at INTEGER NOT NULL,
  paid_on TEXT NOT NULL,
  period TEXT NOT NULL,
  payer_masked TEXT,
  account_text TEXT NOT NULL DEFAULT '',
  details TEXT NOT NULL DEFAULT '',
  suggestion TEXT,
  import_id INTEGER REFERENCES imports(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
  resolution TEXT NOT NULL DEFAULT '',
  gift_id INTEGER REFERENCES gifts(id),
  resolved_by INTEGER,
  resolved_at INTEGER
);
CREATE INDEX exceptions_status ON exceptions(status, period);

-- ---- the journal ----------------------------------------------------------------------------------------------

CREATE TABLE journal_entries (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  period TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref_type TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  memo TEXT NOT NULL DEFAULT '',
  total_kes INTEGER NOT NULL CHECK (total_kes > 0),
  created_by INTEGER
);
CREATE INDEX journal_entries_period ON journal_entries(period);
CREATE INDEX journal_entries_ref ON journal_entries(ref_type, ref_id);
CREATE TRIGGER journal_period_open BEFORE INSERT ON journal_entries
WHEN EXISTS (SELECT 1 FROM periods WHERE period = NEW.period AND status = 'closed')
BEGIN SELECT RAISE(ABORT, 'that month is closed'); END;
CREATE TRIGGER journal_no_test_gifts BEFORE INSERT ON journal_entries
WHEN NEW.ref_type = 'gift' AND COALESCE((SELECT is_test FROM gifts WHERE id = NEW.ref_id), 0) = 1
BEGIN SELECT RAISE(ABORT, 'a test gift never touches a balance'); END;

CREATE TABLE journal_lines (
  id INTEGER PRIMARY KEY,
  entry_id INTEGER NOT NULL REFERENCES journal_entries(id),
  fund_id INTEGER NOT NULL REFERENCES funds(id),
  account TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('D','C')),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0)
);
CREATE INDEX journal_lines_entry ON journal_lines(entry_id);
CREATE INDEX journal_lines_fund ON journal_lines(fund_id, account);
CREATE TRIGGER journal_lines_within_total AFTER INSERT ON journal_lines
BEGIN
  SELECT RAISE(ABORT, 'journal side exceeds the entry total')
  WHERE (SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE entry_id = NEW.entry_id AND side = NEW.side)
      > (SELECT total_kes FROM journal_entries WHERE id = NEW.entry_id);
END;
-- A restricted fund pays only for the purposes it names.
CREATE TRIGGER journal_restricted_purpose BEFORE INSERT ON journal_lines
WHEN NEW.account LIKE 'EXP:%'
 AND (SELECT restricted FROM funds WHERE id = NEW.fund_id) = 1
 AND NOT EXISTS (
   SELECT 1 FROM json_each((SELECT allowed_categories FROM funds WHERE id = NEW.fund_id))
   WHERE value = substr(NEW.account, 5))
BEGIN SELECT RAISE(ABORT, 'a restricted fund cannot pay for that purpose'); END;
-- A fund never goes below zero: its balance is the net of its asset lines.
CREATE TRIGGER journal_fund_not_negative AFTER INSERT ON journal_lines
WHEN NEW.side = 'C' AND NEW.account IN ('MPESA','CASH','INTERFUND')
BEGIN
  SELECT RAISE(ABORT, 'a fund cannot go below zero')
  WHERE (SELECT COALESCE(SUM(CASE WHEN side='D' THEN amount_kes ELSE -amount_kes END),0)
           FROM journal_lines WHERE fund_id = NEW.fund_id AND account IN ('MPESA','CASH','INTERFUND')) < 0;
END;
-- The account money is paid from (M-Pesa or cash) never goes below zero across all funds.
CREATE TRIGGER journal_account_not_negative AFTER INSERT ON journal_lines
WHEN NEW.side = 'C' AND NEW.account IN ('MPESA','CASH')
BEGIN
  SELECT RAISE(ABORT, 'an account cannot go below zero')
  WHERE (SELECT COALESCE(SUM(CASE WHEN side='D' THEN amount_kes ELSE -amount_kes END),0)
           FROM journal_lines WHERE account = NEW.account) < 0;
END;
-- A fund's restriction cannot be loosened once it holds money.
CREATE TRIGGER funds_restriction_frozen BEFORE UPDATE ON funds
WHEN (NEW.restricted <> OLD.restricted OR NEW.allowed_categories <> OLD.allowed_categories OR NEW.code <> OLD.code)
 AND EXISTS (SELECT 1 FROM journal_lines WHERE fund_id = OLD.id)
BEGIN SELECT RAISE(ABORT, 'a fund''s restriction cannot change once it holds money'); END;

-- ---- the Sunday count -----------------------------------------------------------------------------------------

CREATE TABLE counts (
  id INTEGER PRIMARY KEY,
  service_id INTEGER NOT NULL REFERENCES service_days(id),
  service_date TEXT NOT NULL,
  period TEXT NOT NULL,
  opened_by INTEGER,
  opened_at INTEGER NOT NULL,
  UNIQUE (service_id, service_date)
);
CREATE TRIGGER counts_period_open BEFORE INSERT ON counts
WHEN EXISTS (SELECT 1 FROM periods WHERE period = NEW.period AND status = 'closed')
BEGIN SELECT RAISE(ABORT, 'that month is closed'); END;

CREATE TABLE count_entries (
  id INTEGER PRIMARY KEY,
  count_id INTEGER NOT NULL REFERENCES counts(id),
  round INTEGER NOT NULL CHECK (round BETWEEN 1 AND 5),
  counter_id INTEGER NOT NULL REFERENCES users(id),
  submitted_at INTEGER NOT NULL,
  UNIQUE (count_id, round, counter_id)
);
CREATE TRIGGER count_entries_rules BEFORE INSERT ON count_entries
BEGIN
  SELECT RAISE(ABORT, 'only a cash counter can enter a count')
  WHERE (SELECT role FROM users WHERE id = NEW.counter_id) IS NOT 'counter';
  SELECT RAISE(ABORT, 'a round has two entries at most')
  WHERE (SELECT COUNT(*) FROM count_entries WHERE count_id = NEW.count_id AND round = NEW.round) >= 2;
  SELECT RAISE(ABORT, 'that month is closed')
  WHERE EXISTS (SELECT 1 FROM periods p JOIN counts c ON c.period = p.period WHERE c.id = NEW.count_id AND p.status = 'closed');
END;

CREATE TABLE count_lines (
  id INTEGER PRIMARY KEY,
  entry_id INTEGER NOT NULL REFERENCES count_entries(id),
  fund_id INTEGER NOT NULL REFERENCES funds(id),
  member_id INTEGER REFERENCES members(id),
  amount_kes INTEGER NOT NULL CHECK (amount_kes BETWEEN 1 AND 10000000)
);
CREATE INDEX count_lines_entry ON count_lines(entry_id);

CREATE TABLE count_notes (
  id INTEGER PRIMARY KEY,
  count_id INTEGER NOT NULL REFERENCES counts(id),
  round INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('difference','note')),
  note TEXT NOT NULL CHECK (length(note) BETWEEN 1 AND 1000),
  by_user INTEGER,
  at INTEGER NOT NULL
);

CREATE TABLE count_signoffs (
  id INTEGER PRIMARY KEY,
  count_id INTEGER NOT NULL REFERENCES counts(id),
  round INTEGER NOT NULL,
  counter_id INTEGER NOT NULL REFERENCES users(id),
  signed_at INTEGER NOT NULL,
  UNIQUE (count_id, counter_id)
);
CREATE TRIGGER count_signoffs_rules BEFORE INSERT ON count_signoffs
BEGIN
  SELECT RAISE(ABORT, 'only a counter who entered this round can sign it')
  WHERE NOT EXISTS (SELECT 1 FROM count_entries WHERE count_id = NEW.count_id AND round = NEW.round AND counter_id = NEW.counter_id);
END;

CREATE TABLE cash_entries (
  id INTEGER PRIMARY KEY,
  count_id INTEGER NOT NULL UNIQUE REFERENCES counts(id),
  round INTEGER NOT NULL,
  counter_a INTEGER NOT NULL REFERENCES users(id),
  counter_b INTEGER NOT NULL REFERENCES users(id),
  total_kes INTEGER NOT NULL CHECK (total_kes > 0),
  posted_at INTEGER NOT NULL
);
-- A cash entry exists only for a round that two DIFFERENT counters entered, that agree line for line, and that both signed.
CREATE TRIGGER cash_entries_two_counters BEFORE INSERT ON cash_entries
BEGIN
  SELECT RAISE(ABORT, 'a cash entry needs two different counters') WHERE NEW.counter_a = NEW.counter_b;
  SELECT RAISE(ABORT, 'both counters must have entered this round')
  WHERE (SELECT COUNT(*) FROM count_entries WHERE count_id = NEW.count_id AND round = NEW.round AND counter_id IN (NEW.counter_a, NEW.counter_b)) <> 2;
  SELECT RAISE(ABORT, 'both counters must have signed this round')
  WHERE (SELECT COUNT(*) FROM count_signoffs WHERE count_id = NEW.count_id AND round = NEW.round AND counter_id IN (NEW.counter_a, NEW.counter_b)) <> 2;
  SELECT RAISE(ABORT, 'the two counts do not agree')
  WHERE EXISTS (
    SELECT fund_id, member_id, SUM(amount_kes) FROM count_lines
      WHERE entry_id = (SELECT id FROM count_entries WHERE count_id = NEW.count_id AND round = NEW.round AND counter_id = NEW.counter_a)
      GROUP BY fund_id, member_id
    EXCEPT
    SELECT fund_id, member_id, SUM(amount_kes) FROM count_lines
      WHERE entry_id = (SELECT id FROM count_entries WHERE count_id = NEW.count_id AND round = NEW.round AND counter_id = NEW.counter_b)
      GROUP BY fund_id, member_id)
  OR EXISTS (
    SELECT fund_id, member_id, SUM(amount_kes) FROM count_lines
      WHERE entry_id = (SELECT id FROM count_entries WHERE count_id = NEW.count_id AND round = NEW.round AND counter_id = NEW.counter_b)
      GROUP BY fund_id, member_id
    EXCEPT
    SELECT fund_id, member_id, SUM(amount_kes) FROM count_lines
      WHERE entry_id = (SELECT id FROM count_entries WHERE count_id = NEW.count_id AND round = NEW.round AND counter_id = NEW.counter_a)
      GROUP BY fund_id, member_id);
END;

-- ---- spending and moving money between funds -------------------------------------------------------------------

CREATE TABLE expenses (
  id INTEGER PRIMARY KEY,
  fund_id INTEGER NOT NULL REFERENCES funds(id),
  category TEXT NOT NULL,
  amount_kes INTEGER NOT NULL CHECK (amount_kes BETWEEN 1 AND 10000000),
  paid_from TEXT NOT NULL CHECK (paid_from IN ('mpesa','cash')),
  payee TEXT NOT NULL CHECK (length(payee) BETWEEN 2 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 200),
  spent_on TEXT NOT NULL,
  period TEXT NOT NULL,
  proposed_by INTEGER NOT NULL REFERENCES users(id),
  proposed_at INTEGER NOT NULL
);
CREATE INDEX expenses_fund ON expenses(fund_id);

CREATE TABLE transfers (
  id INTEGER PRIMARY KEY,
  from_fund_id INTEGER NOT NULL REFERENCES funds(id),
  to_fund_id INTEGER NOT NULL REFERENCES funds(id),
  amount_kes INTEGER NOT NULL CHECK (amount_kes BETWEEN 1 AND 10000000),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 10 AND 300),
  is_release INTEGER NOT NULL CHECK (is_release IN (0,1)),
  proposed_by INTEGER NOT NULL REFERENCES users(id),
  proposed_at INTEGER NOT NULL,
  period TEXT NOT NULL,
  CHECK (from_fund_id <> to_fund_id)
);

CREATE TABLE approvals (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('expense','transfer')),
  ref_id INTEGER NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approved','rejected')),
  decided_by INTEGER NOT NULL REFERENCES users(id),
  decided_at INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 3 AND 300),
  UNIQUE (kind, ref_id)
);
CREATE TRIGGER approvals_rules BEFORE INSERT ON approvals
BEGIN
  SELECT RAISE(ABORT, 'the person who proposed it cannot decide it')
  WHERE NEW.decided_by = CASE NEW.kind
        WHEN 'expense' THEN (SELECT proposed_by FROM expenses WHERE id = NEW.ref_id)
        ELSE (SELECT proposed_by FROM transfers WHERE id = NEW.ref_id) END;
  SELECT RAISE(ABORT, 'only the finance committee can approve a transfer')
  WHERE NEW.kind = 'transfer' AND (SELECT role FROM users WHERE id = NEW.decided_by) IS NOT 'committee';
  SELECT RAISE(ABORT, 'that proposal does not exist')
  WHERE (NEW.kind = 'expense' AND NOT EXISTS (SELECT 1 FROM expenses WHERE id = NEW.ref_id))
     OR (NEW.kind = 'transfer' AND NOT EXISTS (SELECT 1 FROM transfers WHERE id = NEW.ref_id));
END;

-- ---- who looked, and what was issued ------------------------------------------------------------------------------

-- Every time an officer reads a named member's giving. Visible to the treasurer and the auditor (member numbers masked for the auditor).
CREATE TABLE giving_views (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  viewer_id INTEGER NOT NULL REFERENCES users(id),
  member_id INTEGER NOT NULL REFERENCES members(id),
  kind TEXT NOT NULL CHECK (kind IN ('view','statement')),
  reason TEXT NOT NULL CHECK (reason IN ('statement_request','reconcile_receipt','member_query')),
  year INTEGER
);

CREATE TABLE statements_issued (
  id INTEGER PRIMARY KEY,
  member_id INTEGER NOT NULL REFERENCES members(id),
  year INTEGER NOT NULL,
  issued_at INTEGER NOT NULL,
  issued_by INTEGER REFERENCES users(id),
  channel TEXT NOT NULL CHECK (channel IN ('self','treasurer')),
  gifts INTEGER NOT NULL,
  total_kes INTEGER NOT NULL
);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  actor_id INTEGER,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  request_id TEXT NOT NULL DEFAULT ''
);
CREATE INDEX audit_entity ON audit_log(entity, entity_id);
`;

const appendOnlyTriggers = (): string =>
  APPEND_ONLY.map(
    (t) => `
CREATE TRIGGER ${t}_no_update BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only'); END;
CREATE TRIGGER ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only'); END;`,
  ).join('\n');

/** Bump when the schema changes; the browser demo keeps its saved database only for the same version. */
export const SCHEMA_VERSION = 1;

export function migrate(db: Db): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  const current = row?.user_version ?? 0;
  if (current >= SCHEMA_VERSION) return;
  db.exec('BEGIN');
  try {
    if (current < 1) {
      db.exec(MIGRATION_1);
      db.exec(appendOnlyTriggers());
    }
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
