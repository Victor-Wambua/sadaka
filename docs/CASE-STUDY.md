# Case study: Sadaka

## Problem

A congregation collects in envelopes, on a paybill and by M-Pesa to a treasurer's number. Cash is counted by one
person; restricted money drifts into general spending; statements are rebuilt by hand each January; and the pastor,
the board and curious members all want a different view of the same figures. The last one is the dangerous one:
religious practice is sensitive personal data, and a list of who gave and who did not becomes pressure.

## Constraints

- A volunteer treasurer on a phone, with patchy data, and two counters at a Sunday count with one or two phones.
- No real money, no real people: every name, number and shilling is invented, and the demo must run with no server.
- The owner's gateway, in mock mode by default; the Safaricom sandbox only behind an acknowledgement.
- The server code must be the real thing, because a demo of a mock proves nothing about the rules.

## Decisions that mattered

(Full records in [DECISIONS.md](DECISIONS.md).)

1. **Make privacy a property of the data layer, not the UI.** The functions that return an individual's giving require a
   permission that only the treasurer holds, reports are built from totals, and one test calls every route as every role.
   The test is written so a new route cannot slip past it unclassified.
2. **A fund ledger on a double-entry journal, with the rules also as triggers.** The restricted-fund rule is a pure
   function; the database refuses the same thing independently, so a route that forgot to call the rule still cannot break
   it. The tests attack the database directly with raw SQL.
3. **Decide who a gift belongs to only when the money arrives.** A member number is checked for typos on the device by a
   check digit and says nothing about membership; the server decides attribution after the giver approves a prompt on
   that phone.
4. **Two counters, blind.** If the second counter can see the first's figures, they agree by copying. The API returns only
   your own entry until both are in, and a trigger refuses a cash entry that two different people did not both sign.

## What went wrong, and how it was found

| What                                                                                                                                                                              | How it was found                                                                           | Fix                                                                                                                          |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| The count screen could not load for a counter: it asked for the fund list from a route counters may not call                                                                      | The first browser run of the two-counter flow                                              | Counters use the public fund list; a test of the flow now covers it                                                          |
| The "this would be refused" check on the expense form never appeared: the dry-run route demanded the whole expense body                                                           | A browser test of the refusal (the unit tests called the function directly, not the route) | The dry-run takes its own four fields; a regression test calls it over HTTP                                                  |
| The committee's view of a count carried a `memberNo` key, empty but present                                                                                                       | The every-route privacy sweep, which checks keys as well as values                         | The key is absent for roles that may not see it                                                                              |
| A seeded member and the church name collided with staff names, so the privacy sweep could not tell a leak from a staff name                                                       | The sweep failing on "Neema"                                                               | Distinct names; the sweep now also guards against that kind of masking                                                       |
| A month with a Sunday nobody counted could be closed                                                                                                                              | Writing the month-close browser test                                                       | A service day with no count is a warning on the close screen, listed by date                                                 |
| Several flaky browser tests: filling a field on the page that was about to be replaced, a reset that reloads mid-test, a style injection blocked by the page's own content policy | Running the suite on three engines                                                         | Tests wait for the new page; the content policy was left strict                                                              |
| The build's working directory was cleared twice by the environment, taking the unpushed local repository with it                                                                  | A missing directory                                                                        | Recovered by replaying the recorded file writes from the session transcript; from then on every step is pushed straight away |

## Results (measured; see [ACCEPTANCE.md](ACCEPTANCE.md))

Test counts, coverage, Lighthouse and axe numbers are in the acceptance table, each with its evidence file. Nothing here
was measured on a physical device.

## What I would do next

- A one-time code by SMS for statement requests, instead of number plus phone.
- A second signer for large statement exports, and a scheduled review of the access log by the auditor.
- Reconcile prompt gifts against the paybill statement by the gift reference, so a late success after the watch window is
  found automatically.
- A reversal screen for a mis-attributed gift.
- Run the same code on a Cloudflare Worker with D1, and measure PIN hashing against its CPU limit.
