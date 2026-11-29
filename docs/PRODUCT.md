# Sadaka: product definition

Sadaka records the tithes and offerings a congregation receives by M-Pesa prompt, by paybill and in cash, puts
each shilling into the right fund, and lets the treasurer report plainly to the church without exposing what any
member gave. Everything in the demo is invented. This is not legal, tax or charity-law advice; a real church must
follow its own governing documents and the law that applies to it, and confirm anything here with a professional.

## 1. Problem

Churches collect in envelopes, on a paybill and by M-Pesa to a treasurer's own number. Four things go wrong, each
with a person who loses something:

- **Cash is counted by one person.** The treasurer (or a volunteer) counts on their own. Nobody can show the
  amount was right, so every shortfall is a suspicion and every honest volunteer is exposed.
- **Restricted money drifts.** A member gives to the building fund; a month later the roof repair is paid from
  it, or the electricity bill is paid from it. The donor's intent is broken and nobody notices until an audit.
- **Statements are rebuilt by hand.** In January members ask for what they gave last year. The treasurer rebuilds
  it from envelopes, phone messages and a paybill statement, at night, and sometimes gets it wrong.
- **Everyone wants a different view of the same numbers, and giving is sensitive.** The pastor, the board and
  curious members all ask who gave what. Religious belief and practice is sensitive personal data under the Data
  Protection Act 2019, and a list of who gave and who did not becomes a tool for pressure and shame.

## 2. Users and context

| Person                                                   | Device and setting                                                                         | What they need                                                                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| **Treasurer** (volunteer, part time, careful with trust) | Phone and a borrowed laptop, evenings; patchy data; M-Pesa paybill statement on the phone  | One place for every gift, a funds ledger that refuses wrong moves, statements without rebuilding them |
| **Cash counters** (two people at the Sunday count)       | One phone each, or a shared laptop passed between them, in the church office after service | Enter their own count without seeing the other's, see agreement or a difference, sign                 |
| **Finance committee**                                    | Phone                                                                                      | Approve expenses and fund transfers, read the monthly report, never see an individual                 |
| **Pastor**                                               | Phone                                                                                      | The same aggregates, never an individual                                                              |
| **Auditor** (an outside volunteer)                       | Laptop, once or twice a year                                                               | A read-only ledger where givers appear only as masked identifiers                                     |
| **Member** (low data, shared or old phone)               | Android phone, M-Pesa                                                                      | Give to a chosen fund, split across funds, get a receipt, ask for a yearly statement                  |

Situation of use: Sunday after service (the count, with people waiting to go home), a weekday evening (paybill
import), the first week of the month (report and close), January (statements). M-Pesa prompts need the member
to approve every one: **there is no recurring auto-debit**, and this product does not pretend otherwise.

## 3. Jobs to be done and core flows

1. **Set up.** Church name, funds (each restricted or unrestricted, with the purposes a restricted fund may pay
   for), service days, members (member number, first name, optional phone), staff roles.
   _Failure paths:_ a duplicate phone; a restricted fund with no allowed purposes (refused).
2. **Give by prompt.** The member enters an amount for one or more funds, their M-Pesa number and optionally
   their member number, approves the prompt, and gets a receipt. _Failure paths:_ wrong PIN, cancelled prompt,
   no answer, the success message arriving twice or after the deadline, an over-cap amount, a mistyped member
   number (caught by a check digit), a number that does not match the member on file (recorded without a member
   number and said plainly).
3. **Sunday cash count.** Two different counters each enter the count per fund (loose offering and envelopes
   attributed by member number) without seeing each other's figures. Agreement lets both sign; the signed count
   becomes one cash entry. A difference becomes a review note and a recount. _Failure paths:_ the counters
   disagree; one person tries to be both counters; a counter tries to sign a count they did not enter; a count
   for a closed month.
4. **Paybill import.** Paste or load the paybill CSV. The account field is matched to a member number or a fund
   code. Fuzzy suggestions are only suggestions. Unmatched money goes to the exceptions queue. _Failure paths:_
   the same file imported twice, a wrong member number, a typo in a fund code, a row for a closed month.
5. **Funds ledger and spending.** Money in and out per fund with balances. A restricted fund cannot pay an
   off-purpose expense or go below zero; moving money between funds needs a recorded approval with a reason;
   an expense needs a proposer and a different approver. _Failure paths:_ the refusal itself, the same person
   proposing and approving, an overspend.
6. **Giving statements.** A member's annual statement lists their own gifts, by fund, with receipt numbers and
   nobody else's. The member gets it after a member-number-plus-phone check; the treasurer can issue it too, and
   that view is logged.
7. **Reports.** A monthly report of aggregates only. The same view for the committee and the pastor. An auditor's
   read-only ledger with masked giver identifiers.
8. **Month close.** Closing freezes the month. An audited reopen exists.

## 4. Giving is private by design

The pastor and the committee **cannot** see an individual's giving, through any route. This is enforced on the
server, in the data layer and again in the permission table, and proven by a test that calls every route as each
role (`tests/privacy.test.ts`). There is no giving leaderboard and no "who has not given" list anywhere, and no
pledge or target mechanic. Counts and averages that would single out a person are suppressed (fewer than three).
A church that deliberately wants its pastor to see individual giving can change one line in
`shared/permissions.ts`; that is a decision for the church's own governing body and is described in
[DECISIONS.md](DECISIONS.md#adr-6-the-pastor-and-committee-cannot-see-individual-giving).

## 5. Scope and explicit non-goals

In scope: the eight flows above, in a demo that runs the real server code in the browser with per-visitor state.

Not in scope, and why:

- **Recurring auto-debit.** M-Pesa prompts require the member to approve each one.
- **Pledges, targets, leaderboards, "who has not given" lists.** They turn giving into pressure.
- **Religious advice or theology.** Not this product's business.
- **Real SMS.** Reminders are drafts only, shown on screen.
- **Real money and real personal data.** Names are invented first names; phone numbers are invented.
- **Tax-exemption, charity-law or accounting-standard advice.** A real church follows its own governing documents.
- **Payroll, bank reconciliation and a full chart of accounts.** The journal here is a fund ledger, not a general
  ledger.
- **Household, family or children's data, photos.** Never collected.

## 6. Assumptions and risks (all unvalidated)

| Assumption                                                                                                             | How I would validate it                                                             |
| ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Two people counting separately is acceptable in a small congregation, and they have two phones or will pass one laptop | Sit through three Sunday counts at one church; time them and note where people wait |
| Treasurers want a refusal on off-purpose spending, rather than a warning                                               | Ask five treasurers to attempt a seeded off-purpose expense and watch the reaction  |
| A check digit on the member number is not a burden                                                                     | Watch members type their number from a printed slip                                 |
| A paybill account field mixes member numbers, fund names and typos                                                     | Collect (anonymised) account fields from one real statement, with consent           |
| The monthly report with aggregates only answers the pastor's real questions                                            | Walk a pastor through the report and record the questions it cannot answer          |
| Counts below three are the right suppression threshold                                                                 | Review with a data-protection practitioner for a small congregation                 |

Risks: small congregations make aggregates identifying even when suppressed (see [THREATS.md](THREATS.md),
residual risks); the treasurer is a single point of trust for individual giving, mitigated by a visible access log
but not removed; a shared phone at the count weakens "two different counters".

## 7. Success measures (hypotheses, not results)

- Time for two counters to complete and sign a count of 30 gifts: under 10 minutes.
- Counts that need a recount: trending down over three months.
- Treasurer time to produce one annual statement: under 2 minutes, from several hours.
- Off-purpose spending that reaches the ledger: zero.
- Number of times an individual's giving was viewed by an officer, visible to the auditor: every view logged.

## 8. Regulatory and ethical notes

Not legal advice; confirm with a professional.

- **Data Protection Act 2019.** Religious belief and practice is sensitive personal data. Minimum fields: member
  number, first name, optional phone. Phone numbers are stored as a keyed hash plus a masked copy. No household,
  family or child data, no photos, no birth dates. A plain consent note is shown where a member joins and on the
  statement request page. Individual giving is visible to the treasurer only, and every view is logged.
- **Retention and deletion.** Gift and journal records are kept as accounting records (a church sets the period;
  the demo states seven years as an assumption). A member can ask to be erased: the treasurer anonymises the
  member (name and phone removed, number retired), the gifts stay as accounting records with no person attached,
  and the member can no longer be issued a statement. The statement itself can be downloaded as JSON.
- **Fair treatment of people in difficulty.** Benevolence payments should use a reference, not a name; there is
  no list of members who are behind, because there is no pledge to be behind on.
- **No false claims.** The statement says it lists gifts recorded in this system. It is not a tax receipt.
