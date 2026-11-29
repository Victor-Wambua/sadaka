# Design decisions

Short records: context, options, decision, consequences. Written before the code and revised when the code taught
me something; the last section says what I would change with more time.

## ADR 1: Pattern A, real server code running in the browser

**Context.** The demo must work with no installation and no shared state, and it must be honest: the code a
deployment would run, not a mock of it.
**Options.** (a) A Worker with a database, shared between visitors. (b) A static page with fake data in the DOM.
(c) The real Hono app and SQLite schema, running in the page on SQLite compiled to WebAssembly, with the database
file kept in IndexedDB.
**Decision.** (c), as in the sibling projects (`lipa-mdogo`, `duka-admin`). `fetch('/api/*')` is answered by the
app inside the page; `sql.js` sits behind the same `Db` interface as `node:sqlite`, and the tests run against
both.
**Consequences.** No hosting, a Reset demo control, per-visitor state. The cost is 337 KB of WebAssembly on first
load (the engine), recorded as a known miss on the first-load transfer budget. A real church would run the same
code on a Worker with D1 or on Node; nothing in `server/` imports a browser or Node module.

## ADR 2: A fund ledger on a double-entry journal

**Context.** The treasurer's questions are "how much is in each fund" and "where did it go", and the church's
promise is that restricted money stays restricted.
**Options.** (a) A balance column per fund. (b) A transactions table. (c) An append-only journal where every line
carries a fund, and a fund's balance is the sum of its asset lines.
**Decision.** (c). Every entry balances within each fund it touches. Gifts debit an asset account (M-Pesa or
cash) and credit `GIVING`; expenses debit `EXP:<category>` and credit the asset; a transfer between funds posts
an interfund pair (`INTERFUND`) so total assets do not move. Fund balance is computed, never stored.
**Consequences.** "Fund balance equals the sum of its journal entries" is true by construction and tested as a
property. Triggers refuse UPDATE and DELETE on the journal. Corrections are new entries.

## ADR 3: The restricted-fund and two-counter rules are pure functions first

**Decision.** `shared/funds.ts` and `shared/counts.ts` hold the rules with no I/O: whether an expense is
allowed, whether a transfer is allowed, whether two counts agree. The server calls them, the database
independently enforces what it can (no overdraw of a fund, distinct counters, equal counts for a cash entry), and
property tests exercise both.
**Consequences.** The rule is readable in one file and cannot be bypassed by a route that forgot to call it,
because the database refuses what the function would. A rule that only the UI knew would be a suggestion.

## ADR 4: Two counters, blind until both have submitted

**Context.** If the second counter can see the first's figures, they agree by copying.
**Decision.** Each counter enters a full count per round. A counter sees only their own entries until both have
submitted. Equal counts (per fund and per member-numbered envelope) let both sign; a difference becomes a
system-written review note, and the counters recount (up to five rounds). A cash entry exists only when two
distinct counters signed the same agreed round; a trigger checks it, not just the code.
**Consequences.** On a shared laptop the counters take turns signing in; the demo has a quick switch. After five
disagreeing rounds nothing posts and the treasurer must handle it outside the app: honest and conservative.

## ADR 5: Member numbers carry a check digit; attribution is decided when the money arrives

**Context.** A member number typed into a public page is guessable and mistypable. Telling the typist whether a
number or a phone belongs to a member would leak membership, which is itself sensitive.
**Decision.** Numbers are `M-0042-3` (a Luhn check digit), so a typing mistake is caught on the device without
revealing anything. The server decides attribution only when the gateway confirms payment, and only if the
member exists and (when a phone is on file) the paying phone matches. The receipt says plainly whether the gift
was recorded to a member number. Whoever sees that has just approved a prompt on that phone.
**Consequences.** A wrong claim gives an anonymous gift, not an error, and the receipt says so. The statement
check (number plus phone) is throttled per number and globally and gives one message for every failure.

## ADR 6: The pastor and committee cannot see individual giving

**Context.** The brief asks for giving privacy as a design rule. Religious practice is sensitive data under the
Data Protection Act 2019, and "the pastor can see everything" is how pressure and favouritism start.
**Options.** (a) Hide it in the UI. (b) Check the role in each handler. (c) Make the data layer unable to return
it: the functions that return individual giving require the `giving.individual` permission and that permission is
the treasurer's alone, and reports are built from aggregates in one module that never selects a member column.
**Decision.** (c), plus a test that calls every registered route as the pastor and the committee and fails if any
response contains a member's number, first name, phone, or an individual gift.
**How a church could change this deliberately.** Add a role to `giving.individual` in `shared/permissions.ts`. Its
views are then logged like the treasurer's. That is a governance decision, not a setting; the church's own
governing body should make it and tell its members.
**Consequences.** Small congregations remain re-identifiable by differencing (see THREATS.md). Counts under three
are suppressed, which reduces but does not remove the risk.

## ADR 7: Expenses and transfers: proposer and a different approver, recorded reasons

**Decision.** A proposal is an immutable row; the decision is a separate immutable row in `approvals`. The
approver must be a different user from the proposer, and a transfer out of a restricted fund can only be approved
by the committee role, with a reason, and is labelled a release of restriction in the audit log and report. The
journal entry is posted at approval, in one transaction with the approval.
**Consequences.** No row is updated on the money path. The treasurer cannot approve their own proposal, and
cannot approve transfers at all.

## ADR 8: Period close freezes by trigger, and late money is booked forward

**Decision.** Closing a month (only after it has ended and with no open count, exception or proposal dated in it)
marks it closed. Triggers refuse journal entries and recorded gifts dated in a closed period. A gateway success
or a paybill row that arrives for a closed month is recorded in the current open month, flagged
`late_after_close`, and the closed month's figures do not change. Reopening needs the committee and a reason, only
for the latest closed month, and writes an audit row.

## ADR 9: Dependencies

`hono` (routes, MIT) and `sql.js` (SQLite as WebAssembly, MIT) are the only runtime dependencies. Everything else
is a development tool: TypeScript, Vite, tsx, ESLint, Prettier, fast-check (property tests), Playwright and axe
(browser tests), Lighthouse (measurement). No UI framework: the interface is about 40 small DOM functions; a
framework would add more bytes than it saves for this many screens. The licence audit and `npm audit` output are
recorded in `docs/evidence/`.

## ADR 10: The gateway, and what is simulated

Gifts use the owner's mock gateway or the in-browser simulator. The Safaricom sandbox is opt-in behind an
acknowledgement that is never remembered, charges a flat KES 1, never prefills a phone, and its receipt (series
`T`) is kept out of every fund balance and statement. A callback alone is never proof: the gateway's own
`payment.status` decides, and `needs_review` goes to the exceptions queue.

## What I would change with more time

- **Make the treasurer less of a single point of trust.** The access log is visible and append-only, but the
  treasurer still sees everything. A real deployment should offer a second signer for large statement exports and
  a periodic review of the log by the auditor, not just the ability to read it.
- **Stronger aggregation privacy.** Suppression under three is a blunt tool. A small church could use larger
  buckets, or report only quarterly figures for small funds.
- **Gift corrections.** Gifts are append-only; a mis-attributed gift needs a reversal and a new gift. There is no
  screen for that yet, and the treasurer would use an exception note.
- **Edge enforcement of rate limits.** The demo throttles in the database; a deployment needs per-IP limits at the
  edge as well.
- **Authentication for members.** The statement check (number plus phone) is deliberately light. A real
  deployment should send a one-time code to the phone on file by SMS, which this demo cannot do.
