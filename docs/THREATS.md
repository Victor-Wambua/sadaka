# Threat model

STRIDE-lite, written before the code and checked against it. "Test" means a file in `tests/` or `e2e/` that fails
if the mitigation is removed. Not legal advice; this is an engineering document about a demo.

## 1. What is being protected

| Asset | Why it matters |
|---|---|
| **An individual's giving** (who gave, how much, to which fund) | Religious belief and practice is sensitive personal data under the Data Protection Act 2019. Exposure enables pressure, shaming and discrimination. The most important asset. |
| Member identity (first name, number, phone) | A phone number is a route to a person; membership of a congregation is itself sensitive. |
| The fund ledger | Donors gave for a purpose. A mis-spent restricted fund breaks trust and may breach the church's own rules. |
| Cash in the count room | Counted by people, on a Sunday, before it is banked. |
| Receipts and statements | A member relies on them; a gap or a duplicate is a dispute. |
| Staff PINs and sessions | They authorise everything above. |
| The audit log and the access log | They are how the church finds out something went wrong. |

## 2. Actors

| Actor | Trust | Motive to misuse |
|---|---|---|
| Treasurer | High, a single point of trust | Curiosity, favouritism, theft |
| A cash counter | Medium | Skim, or cover a shortfall |
| Committee member | Medium | Approve their own spending |
| Pastor | Medium | See who gives; pressure |
| Auditor | Medium, read only | Over-reach |
| A member | Low | Read or alter another member's record |
| An anonymous visitor to the public pages | None | Enumerate members, read a statement, flood prompts |
| Someone with the phone of a counter (shared device) | None | Act as a counter |

## 3. Abuse cases, mitigations, tests and residual risk

| # | Abuse case | Mitigation | Test | Residual risk |
|---|---|---|---|---|
| 1 | The pastor or a committee member reads an individual's giving | `giving.individual` belongs to the treasurer alone; every function that returns individual giving calls `need()` first; reports are built from totals; routes are guarded by permission as an outer layer | `tests/privacy.test.ts` calls every registered route as the pastor, both committee members and a counter and fails on any member name, number, phone, masked phone or per-person key | The treasurer can still see everything (case 2) |
| 2 | The treasurer browses members' giving out of curiosity | Every open and every issued statement is written to an append-only access log **before** it returns, with a reason; the auditor reads the log with numbers masked; the member's statement says how many times an officer opened their giving | `tests/statements.test.ts`, `tests/privacy.test.ts` | Logging deters but does not prevent; the treasurer could look at the raw database in a real deployment |
| 3 | Aggregates single a person out (a fund with one giver) | Counts under 3 are hidden; the committee's and pastor's ledger groups gifts by month and method, so one prompt is never a row; the loose offering is not counted as a gift | `tests/rules.test.ts`, `tests/privacy.test.ts` | **Differencing** across months, or a very small church, can still identify a person. Suppression is blunt. |
| 4 | A member reads or forges another member's statement | Member number (with a check digit) plus the phone on file; one message for every failure; lockout per number (5 tries, then back-off) and for the whole page (40 failures per 15 minutes) | `tests/statements.test.ts` | Number plus phone is weaker than an SMS code, which a static demo cannot send (ADR, "what I would change") |
| 5 | Enumerating which numbers or phones belong to members | A check digit rejects typos on the device and says nothing about membership; attribution is decided only after the giver approves a prompt on that phone; failure messages are identical | `tests/paybill.test.ts` (attribution), `tests/statements.test.ts` | A person who controls a phone can learn whether it matches a member after paying from it. Accepted: they already control the phone. |
| 6 | Putting a gift on someone else's record | A member number is honoured only if the paying phone matches the one on file (when there is one); otherwise the gift is recorded anonymously and the receipt says so | `tests/giftRequests.test.ts` | A member with no phone on file can have a gift attributed on the number alone; the treasurer is told in the member list that no phone is on file |
| 7 | A counter counts alone, or one person is both counters | Two entries per round from two different users; the second counter's entry is refused from the same person; the database refuses a cash entry with the same counter twice, without two signatures from the entering counters, or with disagreeing counts | `tests/counts.test.ts`, `tests/invariants.test.ts` | Two counters can collude. A shared phone weakens "two people". |
| 8 | The second counter copies the first | Blind until both submit: the API returns only your own entry for the current round | `tests/counts.test.ts` | Counters can talk to each other |
| 9 | A restricted fund pays an off-purpose expense | Pure rule `checkExpense`; the same refusal again at approval; a trigger refuses the journal line even if code is bypassed | `tests/rules.test.ts` (property), `tests/spending.test.ts`, `tests/invariants.test.ts` | Mislabelling the purpose (calling a salary "construction") is a human lie the software cannot see; the approver and the audit trail are the control |
| 10 | The proposer approves their own expense or transfer | The approver must differ (code and trigger); transfers need the committee role | `tests/spending.test.ts`, `tests/invariants.test.ts` | Two colluding officers |
| 11 | A fund or account is overdrawn by a race | One transaction per action; triggers refuse a fund or the M-Pesa or cash account going below zero | `tests/concurrency.test.ts`, `tests/invariants.test.ts` | None known |
| 12 | A callback or a paybill line is replayed or arrives twice | Idempotent by gateway payment id, by M-Pesa receipt and by source reference; unique indexes | `tests/giftRequests.test.ts`, `tests/imports.test.ts`, `tests/concurrency.test.ts` | None known |
| 13 | A tampered amount on a "success" | The gateway's `payment.status` decides; an amount or reference that does not match the request goes to the exceptions queue | `tests/giftRequests.test.ts` | The mock/sandbox gateway's own verification is out of scope |
| 14 | A late success, or one that M-Pesa does not confirm, is applied automatically | `needs_review` and `late_success` are never applied; they go to the exceptions queue with plain next steps | `tests/giftRequests.test.ts` | A success after the late-watch window (about 45 s past the deadline) is found only when the treasurer reconciles the statement |
| 15 | A gift arrives after its month is closed | Closed months are frozen by trigger; the gift is booked in the open month, flagged, and the closed month's report is unchanged; a gift still pending blocks the close | `tests/giftRequests.test.ts`, `tests/imports.test.ts`, `tests/close.test.ts` | None known |
| 16 | Receipt numbers are skipped or reused | Per-series gapless trigger; a receipt per gift unique | `tests/invariants.test.ts` | None known |
| 17 | Someone edits or deletes the journal, receipts, counts or logs | Triggers refuse UPDATE and DELETE; `verifyBooks` re-checks from the rows | `tests/invariants.test.ts` | A database administrator can drop the triggers; `verifyBooks` then reports the damage |
| 18 | Double submit, reload mid-payment, two tabs | `Idempotency-Key` on every create; the request row is written before the gateway is called; the page resumes the gift after a reload | `tests/http.test.ts`, `tests/giftRequests.test.ts`, `e2e/security.spec.ts` | None known |
| 19 | PIN guessing | PBKDF2-SHA256, 600,000 iterations (about 55 ms on the build machine); 5 tries, then 30 s doubling to 15 min; the same message and timing for an unknown user | `tests/http.test.ts` | Six-digit PINs are weak; lockout and the idle timeout are the control. On a Cloudflare Worker's free plan 600,000 iterations exceeds the 10 ms CPU limit: use a paid plan or measure and lower it, recorded in `docs/OPERATIONS.md`. |
| 20 | A shared device keeps a session | 15 minutes idle ends a session, 12 hours hard limit; the cookie is `HttpOnly; Secure; SameSite=Strict` | `tests/http.test.ts` | The browser demo holds the cookie in the page (documented deviation) |
| 21 | Cross-site request forgery | Origin check on every state-changing request; a CSRF token for staff sessions; the public routes use no cookie | `tests/http.test.ts` | None known |
| 22 | Cross-site scripting through a name, a note or a CSV | The UI is built with `h()` (text nodes only); `innerHTML` is a lint error; the paybill account field is length-limited plain text; names are letters only | `e2e/security.spec.ts`, `tests/paybill.test.ts` | None known |
| 23 | CSV injection | Nothing is exported as CSV by the app; the account field is stored as text | `tests/paybill.test.ts` | A spreadsheet that opens an exported statement later is outside the app |
| 24 | Flooding the gateway with prompts | At most 2 prompts waiting per phone and 25 overall; the gateway's own limits | `tests/giftRequests.test.ts` | Per-IP limits need an edge in a real deployment |
| 25 | Oversized or malformed bodies | 1 MB body limit, 200 KB and 2,000 rows for an import, allow-listed fields, typed errors with no internals | `tests/http.test.ts`, `tests/validate.test.ts`, `tests/paybill.test.ts` | None known |
| 26 | A member asks to be erased | The treasurer anonymises the member: name and phone removed, number retired, gifts stay as records with no person | `tests/statements.test.ts` | Gift records are kept for the retention period (assumption: 7 years) |
| 27 | Insider reads the database directly | Out of scope for the demo | none | In a real deployment, database access is as sensitive as the treasurer's login |
| 28 | A malicious dependency | Two runtime dependencies; lockfile; `npm audit` and a licence check in CI; Dependabot weekly, grouped, at most three PRs | CI `security` job | Transitive tooling is development-only |

## 4. Demo-only deviations

The public sign-in PIN is printed on the page because every account is invented. The session cookie is held by the
page (a response that never crossed the network cannot set a cookie). The content policy is a `<meta>` tag because
GitHub Pages cannot send headers. The database lives in the visitor's browser. None of these applies to a deployment,
which would send real headers and keep the cookie out of script's reach.

## 5. OWASP ASVS Level 1: items relevant to this product

| ASVS area | Item | Status | Proof |
|---|---|---|---|
| V2 Authentication | Passwords/PINs stored with a slow salted hash | Met | `server/lib/crypto.ts` (PBKDF2, per-hash salt), `tests/http.test.ts` |
| V2 | Rate limiting and lockout on credential checks | Met | `tests/http.test.ts`, `tests/statements.test.ts` |
| V2 | Generic failure messages | Met | `tests/http.test.ts`, `tests/statements.test.ts` |
| V3 Session | Tokens are random, stored hashed, expire, are revoked on sign-out | Met | `server/auth.ts`, `tests/http.test.ts` |
| V3 | Cookie flags HttpOnly, Secure, SameSite | Met (server code) | `tests/http.test.ts` |
| V3 | Inactivity timeout | Met | `tests/http.test.ts` |
| V4 Access control | Enforced on the server for every action, deny by default | Met | `tests/http.test.ts` (matrix), `tests/privacy.test.ts` (every route) |
| V4 | Object-level access (no member's record via another's number) | Met | `tests/statements.test.ts`, `tests/giftRequests.test.ts` |
| V4 | CSRF protection | Met | `tests/http.test.ts` |
| V5 Validation | Input validated on the server, allow-listed fields, size limits | Met | `tests/validate.test.ts`, `tests/http.test.ts` |
| V5 | Output encoding; no HTML from data | Met | ESLint rule, `e2e/security.spec.ts` |
| V5 | Parameterised queries only | Met | every query uses `?` placeholders (`server/db/core.ts`); reviewed |
| V7 Errors and logging | No stack traces or internals to users; structured logs without personal data | Met | `tests/http.test.ts`; audit detail holds ids and amounts only (`tests/statements.test.ts`) |
| V8 Data protection | Sensitive data minimised, masked, deletable | Met | `tests/statements.test.ts`, `docs/PRODUCT.md` |
| V9 Communication | Security headers, no mixed content, no third-party requests | Met (headers from server code; meta policy on Pages) | `tests/http.test.ts`, `e2e/security.spec.ts` |
| V10 Malicious code | No dynamic code execution; dependencies audited | Met | ESLint `no-eval`, CI audit |
| V12 Files | Upload size and type limits (paybill CSV) | Met | `tests/paybill.test.ts` |
| V13 API | Content-type and method checks, idempotency | Met | `tests/http.test.ts` |
| V14 Configuration | No secrets in the repository; headers; dependencies pinned | Met | secret scan in CI, lockfile |
| Multi-factor / SMS code for members | Not implemented | **Not met** | Recorded as a limit; see DECISIONS |
