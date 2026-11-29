# UX review

A written review of the demo against the quality bar (section 6), with the screen where each point is met or violated.
Screenshots are in `docs/screenshots/` (names below, at nine widths in light and dark where the name says so) and are rebuilt
by `npm run screenshots`. Findings from my own pass are recorded in section 11; the lead's independent pass is recorded in
[ACCEPTANCE.md](ACCEPTANCE.md), section 3.

## 1. Nielsen's ten heuristics

| Heuristic                                       | Where it is met                                                                                                                                                                                                                                             | Where it is not, or only partly                                                                                           |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 1. Visibility of system status                  | A gift shows "Confirming with M-Pesa" with a pulse and the reference until the gateway decides (`give-confirming`); the count page names its state and round (`count-waiting`, `count-agreed`); the month page says what blocks a close (`months`)          | The demo banner's "saved" state is a footer note shown only when storage is blocked                                       |
| 2. Match with the real world                    | Words a church uses: tithe, offering, envelope, building fund, the count, Sunday service; amounts as `KES 1,250`; Nairobi dates                                                                                                                             | "Journal" and "release of restriction" appear in a few places for the treasurer; each is explained where it first appears |
| 3. User control and freedom                     | Remove a fund row or an envelope row; Cancel on every dialog; a refused expense stays in the form with its reason (`expense-refused`)                                                                                                                       | A signed count and a posted gift cannot be undone (by design: corrections are new entries)                                |
| 4. Consistency and standards                    | One layout for every staff screen; one table component; one form component; the same button for the same action                                                                                                                                             | The public pages use a bottom bar of three links while staff get role-specific bars                                       |
| 5. Error prevention                             | A check digit catches a mistyped member number on the device (`give-error`); the expense form says "this would be refused" before anyone submits; the sandbox needs an acknowledgement that is not remembered                                               | None found                                                                                                                |
| 6. Recognition over recall                      | Funds, members and months are chosen from lists; the member search filters as you type (`members`); the demo's "Try this" path and a sample paybill statement are one tap away                                                                              | A member number must be typed or read from a slip: unavoidable                                                            |
| 7. Flexibility and efficiency                   | A gift can go to several funds in one prompt; the treasurer's most used screens are one tap on the phone bar; the ledger for a long month folds by day                                                                                                      | No keyboard shortcuts (not needed at this size)                                                                           |
| 8. Aesthetic and minimalist design              | One accent, hairline rules, figures first on money screens (`overview`, `report`)                                                                                                                                                                           | The count page is long on a phone because it holds a form, a difference and the entries; the difference is shown first    |
| 9. Help users recognise and recover from errors | Every message says what happened and what to do next, beside the field: "That member number has a typing mistake: its last digit does not fit. Check it." (`give-error`); a wrong statement check gives one message and says who to ask (`statement-error`) | A "stuck" count (five rounds) tells people to stop and count together, but cannot help them do so                         |
| 10. Help and documentation                      | Each screen opens with one plain sentence of what it is for; the privacy rule is explained to the pastor on their own overview (`pastor-overview`)                                                                                                          | A first-time counter gets the instructions on the page, not a tour                                                        |

## 2. Task success and steps

Counted from the first screen after the page is open (signed in for staff). Times are **hypotheses** to be measured with real
users, not results.

| Flow                                                        | Steps (taps and fields)                                       | Hypothesis                       |
| ----------------------------------------------------------- | ------------------------------------------------------------- | -------------------------------- |
| Give KES 500 to one fund                                    | 3 (amount, M-Pesa number, send), then approve on the phone    | under 30 s plus the member's PIN |
| Give split across two funds, with a member number           | 6 (amount, add fund, amount, number, member number, send)     | under 60 s                       |
| Ask for my statement                                        | 4 (member number, phone, year, show)                          | under 30 s                       |
| A counter enters a count of 3 loose amounts and 2 envelopes | 1 start + 3 + 2×3 fields + 1 submit                           | under 4 min                      |
| Counters sign an agreed count                               | 1 tap each                                                    | under 20 s                       |
| Import a paybill statement and place one exception          | paste or load (1), import (1), place (3: fund, note, confirm) | under 3 min                      |
| Close a month                                               | 2 (close, confirm) once nothing blocks it                     | under 1 min                      |

## 3. States

| State                    | Screen                                                                                                                             |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| First use, loading       | the skeleton painted before the database is ready; `give`                                                                          |
| Empty                    | `paybill-empty` (no exceptions), counts list with none, ledger with no rows                                                        |
| Loading, confirming      | `give-confirming`                                                                                                                  |
| Success                  | `give-success`, `receipt`, `count-posted`                                                                                          |
| Error                    | `give-error` (field errors with focus on the first), `statement-error`, `give-failed`                                              |
| Partial                  | `count-waiting` (one counter in), `count-agreed` (one signature)                                                                   |
| Offline                  | the app opens offline after one visit (browser test); the give form says so when offline                                           |
| Long text and many items | the ledger folds by day (`fund-ledger`); members are searchable and paged; older counts fold; the report's tables stack on a phone |
| Zero results             | member search with no match says so                                                                                                |
| Session expiry           | the sign-in page says why: "You were signed out after a few minutes of no activity"                                                |
| Permission               | `pastor-denied`: a role that cannot open a page is told plainly                                                                    |

## 4. Content design

Plain, concrete sentences in one voice; no exclamation marks and none of the banned words; every string is in
`web/src/strings.ts` so Kiswahili can be added. Amounts use `Intl` with `en-KE` and a no-break space after `KES`, with tabular
figures. Dates are Nairobi dates written out ("29 Nov 2026"). The privacy promises are stated where they matter: on the giving
page, on the statement page and in the footer.

## 5. Forms

Visible labels (no placeholder labels); hints under labels; validation on blur and on submit; input is kept on error; focus
moves to the first invalid field; `inputmode`, `autocomplete` and `enterkeyhint` are set on every field (numeric keypad for
amounts, telephone keypad for phones); one idempotency key per distinct submission so a double tap cannot create twice; the
send button is disabled while saving. Data that is not used is not asked for: a first name, a member number, an optional phone.

## 6. Feedback and safety

Every action is acknowledged (a status line, a toast and an announcement). Destructive or irreversible actions say what will
happen: closing a month, erasing a member, signing a count. Double submit is impossible (disabled button, idempotency key,
server-side uniqueness).

## 7. Information hierarchy

The giving page leads with what to give and to which fund; secondary choices (the member number, the other ways to send the
prompt) are quieter, and the sandbox is behind a disclosure. Money screens put the numbers first (`overview`, `report`). Every
screen has one `h1`.

## 8. Not template-made

| Check                                          | Result                                                                                                                                                 |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| No centred gradient hero                       | Passed: the first screen is the form                                                                                                                   |
| No row of three identical rounded cards        | Passed: figures sit in a ruled strip, funds in a real table                                                                                            |
| No pill badges everywhere                      | Passed: status words with a shape, restricted funds in a ruled label                                                                                   |
| No emoji or dingbat decoration                 | Passed                                                                                                                                                 |
| No soft shadow on everything                   | Passed: hairline rules only                                                                                                                            |
| No stock icon rows, no purple-to-blue gradient | Passed                                                                                                                                                 |
| A point of view                                | A cash-book: cream paper, a serif display face, tabular figures, hairline rules, one indigo accent, brass for the ledger rule, a designed dark palette |

## 9. Accessibility in this review

Axe finds no serious or critical issue on every view at 320 and 1440 px in both themes (12 minor "empty table header" findings
were fixed by naming the action column). Contrast is computed for 31 pairs in both themes ([evidence](evidence/contrast.md)).
Keyboard-only walkthroughs of the giving flow, the count form, dialogs and the staff navigation are browser tests
(`e2e/keyboard.spec.ts`). Screen readers were **not run**: see the owner's script in ACCEPTANCE.md.

## 10. Internationalisation readiness

All copy is in one module; numbers, currency and dates go through `Intl` with `en-KE`; the layouts tolerate text about 40 %
longer (cards stack, labels wrap) and the 200 % text size test passes. Kiswahili is not written.

## 11. Findings from my own pass, and what I did

| Finding                                                                                     | Severity                                         | Fixed                                                                                                 |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| The demo banner took four lines on a phone, pushing the form off the first screen           | Blocking (a rule since added to the quality bar) | One line with a Details control; the form's heading starts under 200 px                               |
| Figures could split across lines in tables on a 320 px phone                                | Blocking                                         | Stacked layout under 480 px for wide tables, no-break spaces, `nowrap` on figures, and a browser test |
| On the count page, the difference sat below the entry form                                  | Major                                            | The difference and entries come first when there is one                                               |
| The report's fund table had eight columns, mostly zeros, as cards on a phone                | Major                                            | Merged the two transfer columns; zero shown as a dash                                                 |
| A 40-member list and a long ledger were a wall of near-identical rows                       | Major                                            | Member search and paging; the ledger folds by day; older counts fold                                  |
| The largest layout shift (0.9) came from a loading message being replaced                   | Major                                            | A placeholder as tall as the form and a first paint that does not wait for the database; CLS is 0.04  |
| A screenshot of a long page shows the fixed bottom bar mid-page                             | Cosmetic, screenshot only                        | Left: it is how a full-page capture renders a fixed element                                           |
| The landing form needs the database engine, so LCP on the throttled profile is 3.2 to 3.6 s | Known miss                                       | Recorded as not met; the first paint no longer waits                                                  |
