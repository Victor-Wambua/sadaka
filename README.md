# Sadaka

Church giving by fund: M-Pesa gifts, a two-counter cash count, restricted funds, and reports that never expose a
member's giving.

**[Live demo](https://victor-wambua.github.io/sadaka/) | [Source](https://github.com/Victor-Wambua/sadaka) | [Case study](docs/CASE-STUDY.md)**
· [Decisions](docs/DECISIONS.md) · [Threat model](docs/THREATS.md) · [Acceptance](docs/ACCEPTANCE.md)

| Giving, on a phone                                                | The count, with a difference                                                                         | The pastor's view, on a desktop                                                      |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| ![The giving page at 390 px](docs/screenshots/give-390-light.png) | ![A count where the two counters differ, at 390 px](docs/screenshots/count-difference-390-light.png) | ![The pastor's overview at 1440 px](docs/screenshots/pastor-overview-1440-light.png) |

Everything in the demo is invented: the church, every name, every phone number and every shilling. It runs the real
server code in your browser, keeps its state in your browser, and has a **Reset demo** control. This is not legal, tax or
charity-law advice; a real church must follow its own governing documents and the law that applies to it.

## What it is, and who it is for

A congregation records tithes and offerings given by M-Pesa prompt, paybill or cash into the right funds, so the
treasurer can report plainly to the church without exposing any member's giving.

- **Treasurer**: sets up funds and members, imports the paybill statement, proposes spending, closes the month, issues statements.
- **Two cash counters**: each count the Sunday offering on their own; an agreed count signed by both becomes one cash entry.
- **Finance committee**: approves expenses and transfers between funds; sees totals only.
- **Pastor**: reads the monthly report and fund balances; **cannot** see an individual's giving, by design.
- **Auditor**: a read-only ledger where givers appear only as masked identifiers, plus the audit and access logs.
- **Member** (no account): gives by prompt, splits a gift across funds, asks for a yearly statement.

The product definition is in [docs/PRODUCT.md](docs/PRODUCT.md).

## How it works

```text
 browser page                                                       the owner's gateway
┌──────────────────────────────────────────────────────────┐       (mock by default)
│  UI (plain TypeScript, DOM built with h(), no framework) │              ▲
│        │ fetch('/api/*')                                 │              │ POST /v1/payments
│        ▼                                                 │              │ Idempotency-Key,
│  Hono app  ── roles, CSRF, idempotency, validation       │              │ poll GET until succeeded
│        │                                                 │              │
│        ▼                                                 │      ┌───────┴────────┐
│  domain code: gifts, counts, funds, spending, reports ───┼─────►│ gateway client │
│  (pure rules in shared/: funds, counts, privacy, paybill)│      └────────────────┘
│        │                                                 │
│        ▼                                                 │
│  SQLite (sql.js, WebAssembly): triggers enforce the      │
│  rules again; the file is kept in IndexedDB              │
└──────────────────────────────────────────────────────────┘
```

The same `server/` and `shared/` code runs on Node in the tests (`node:sqlite`) and in the browser (`sql.js`); the whole
suite also runs against the browser's engine.

**The main flows**

1. _Give by prompt_: choose funds and amounts, enter the M-Pesa number and (optionally) a member number, approve the prompt.
   The page shows "Confirming" until the gateway says `succeeded`; only then is a gift recorded, with a gapless receipt.
2. _Sunday count_: counter 1 and counter 2 each enter the count (loose offering per fund, envelopes by member number) without
   seeing each other's figures. A difference is kept as a review note and both count again; an agreement is signed by both and
   posts one cash entry, its gifts and its journal entry.
3. _Paybill_: paste or load the CSV; the account field is matched to a member number and a fund; guesses are suggestions only;
   everything else goes to the exceptions queue.
4. _Spending_: a proposal, then a decision by a different person with a reason. A restricted fund refuses an off-purpose
   expense and never goes below zero; a transfer out of a restricted fund is a labelled release of restriction.
5. _Statements and reports_: a member's annual statement after a number-plus-phone check; a monthly report of aggregates only.
6. _Month close_: freezes the month by trigger; an audited reopen by the committee.

## Run it locally

```bash
git clone https://github.com/Victor-Wambua/sadaka.git && cd sadaka
npm ci
npm run dev            # http://localhost:5414
npm run build && npm run preview     # http://localhost:4414
```

Node 22.13 or newer.

## Tests

```bash
npm run check                  # ESLint, Prettier, types, tests
npm test                       # unit, integration, invariant, privacy, HTTP and concurrency tests on node:sqlite
npm run test:sqljs             # the same tests on the browser's SQLite build (sql.js)
npm run test:coverage          # coverage of shared/ and server/
npm run test:e2e               # browser tests on Chromium, Firefox and WebKit (set CHROME_PATH if the bundled Chromium is missing)
npm run screenshots            # rebuild docs/screenshots (every core flow, nine widths, light and dark)
npm run measure && npm run lighthouse
npm run audit:licences && npm run secret-scan && npm run contrast && npm run links
```

CI never calls a live gateway. The browser tests block the gateway hosts and assert that the only host contacted is this site.

## What is verified and what is not

| Claim                                                                                                                                                                                                         | Evidence                                                                                                       | Label                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Fund balances equal their journal sums; restricted funds never go negative or pay off-purpose; a cash entry has two distinct agreeing signers; receipts gapless; append-only tables; a closed month is frozen | `tests/rules.test.ts`, `tests/invariants.test.ts` (property tests and raw-SQL attacks), `tests/counts.test.ts` | Verified by script                                                                                         |
| The pastor, committee and a counter cannot read an individual's giving through any route                                                                                                                      | `tests/privacy.test.ts` calls every registered route as each role                                              | Verified by script                                                                                         |
| 228 tests, on both SQLite engines; domain coverage 97.0 % lines, 91.5 % branches                                                                                                                              | `docs/evidence/tests.txt`, `docs/evidence/coverage.txt`                                                        | Verified by script                                                                                         |
| Core flows on Chromium, Firefox, WebKit; axe: no serious or critical issue on every view at 320 and 1440 px, light and dark; keyboard, 200 % text, print, offline                                             | `e2e/`, `docs/evidence/axe-results.json`                                                                       | Verified by script, and viewed in a browser by the builder                                                 |
| Lighthouse mobile 90 / 100 / 100 / 100; CLS 0.04; INP 48 ms                                                                                                                                                   | `docs/evidence/lighthouse-mobile.json`, `docs/evidence/performance.json`                                       | Verified by script (lab)                                                                                   |
| LCP on the throttled profile (4x CPU, Slow 4G)                                                                                                                                                                | 3.2 to 3.6 s, **over the 2.5 s budget**: the landing form needs the database engine                            | **Not met**, recorded                                                                                      |
| First-load transfer under 300 KB                                                                                                                                                                              | 441 KB gzip, of which the SQLite WebAssembly is 337 KB; the JavaScript that paints the first screen is 34 KB   | **Not met**, recorded                                                                                      |
| A real phone, tablet, screen reader, Samsung Internet, Safari on iOS                                                                                                                                          | not run                                                                                                        | **Not verified on physical devices**; the owner's checklist is in [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md) |
| A real M-Pesa prompt                                                                                                                                                                                          | not sent by the builder                                                                                        | **Not verified**; the owner tests the sandbox on their own phone                                           |
| The lead's independent Chrome pass                                                                                                                                                                            | pending                                                                                                        | **Not yet recorded**                                                                                       |

What is real in the demo: the server code, the money rules, the privacy rules, the gateway client, idempotency, polling and
the rule that a gift counts only when the gateway says `succeeded`. What is simulated: the church and its data, and the Daraja
side of M-Pesa (the in-browser simulator, or the owner's mock gateway). Two KES 1 sandbox payments have been completed with a PIN
(a small sample, by the owner); whether approving a sandbox prompt debits a real wallet has **not** been checked.

## Failure modes

| What happens                                                | What the app does                                                                                                                                    |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| The network drops during a prompt                           | The request row and its idempotency key are saved first; the page keeps showing "Confirming" and a retry reuses the key, so nothing is charged twice |
| The gateway is slow, or answers late                        | The page polls with back-off and honours `Retry-After`; a timed-out prompt is watched a little longer; nothing is recorded until `succeeded`         |
| The callback never arrives                                  | After the deadline the gift is `timed_out` and recorded as nothing; the message says "do not give twice"                                             |
| The callback arrives twice                                  | Recording is idempotent by gateway payment id and M-Pesa receipt: one gift, one receipt                                                              |
| It arrives late, or M-Pesa does not confirm the success     | `needs_review`: never applied on its own; it goes to the exceptions queue with plain next steps                                                      |
| It arrives after the month was closed                       | Booked in the open month, flagged late; the closed month's figures do not change                                                                     |
| The browser reloads mid-payment                             | The gift id is kept for the tab; the page resumes the same request                                                                                   |
| Two counters disagree                                       | The difference is a review note; both count again (up to five rounds); nothing posts until two agree and both sign                                   |
| One person tries to be both counters                        | Refused by code and by trigger                                                                                                                       |
| A restricted fund is asked to pay off-purpose, or overspent | Refused, with the reason and what to do next; the database refuses it too                                                                            |
| A wrong member number on a paybill line                     | Never applied; queued with a suggestion for a person to confirm                                                                                      |
| The same paybill file is imported twice                     | Each line is identified by its M-Pesa receipt: recorded once                                                                                         |
| Two people act on the same thing at once                    | One transaction per action; one winner; tests race the pairs                                                                                         |
| Storage is full or blocked                                  | The demo says so and runs in memory; the page tells the visitor it will not be saved                                                                 |
| The clock is wrong                                          | Business time is injected; the month and the check use Nairobi time; tests never read the real date                                                  |

## Limits and non-goals

No recurring auto-debit (M-Pesa asks the member to approve each prompt), no pledges, targets, leaderboards or "who has not
given" lists, no theology, no real SMS, no real money or personal data, no tax or charity-law advice. A statement check by
member number plus phone is weaker than an SMS code, which a static demo cannot send. Aggregates can still identify a person
in a very small congregation, even with counts under three hidden. No project here claims production readiness; a live
till or paybill needs Daraja Go Live.

## Roadmap

One-time code by SMS for statements; a second signer for large statement exports; reconciling prompt gifts against the paybill
statement by gift reference; a reversal screen for a mis-attributed gift; a Worker and D1 deployment with PIN hashing measured
against its CPU limit. See [docs/DECISIONS.md](docs/DECISIONS.md#what-i-would-change-with-more-time).

## Licence

[MIT](LICENSE). Dependencies and their licences: [docs/evidence/licences.md](docs/evidence/licences.md).
