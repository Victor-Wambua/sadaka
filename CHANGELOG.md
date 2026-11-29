# Changelog

All notable changes. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.1.0] - 2026-11-29

First release: a demo built from the real server code, running in the browser.

### Added

- Funds, restricted or unrestricted, on an append-only double-entry journal; a fund's balance is the sum of its entries.
- Restricted-fund rule (an off-purpose expense is refused, a fund never goes below zero), enforced in pure functions and
  again by database triggers.
- Expenses and transfers between funds with a proposer and a different approver and a recorded reason; a transfer out of
  a restricted fund is a labelled release of restriction.
- Giving by M-Pesa prompt with a gift split across funds, through the in-browser simulator, the mock gateway, or the
  Safaricom sandbox behind an acknowledgement (flat KES 1, kept out of every balance).
- Member numbers with a check digit; attribution decided when the money arrives.
- The Sunday cash count: two different counters, blind until both submit, differences kept as review notes, both sign.
- Paybill statement import with exact matching, suggestions that are never applied, and an exceptions queue.
- Member annual statements (number plus phone), printable, issued by the treasurer too; every treasurer view is logged.
- Aggregates-only monthly report; counts under three are hidden; an auditor's ledger with masked giver identifiers.
- Month close with blockers, a freeze enforced by triggers, and an audited reopen by the committee.
- Roles: treasurer, cash counter, finance committee, pastor, auditor.
- Demo: seed data, Reset demo, guided path, offline use, update bar.

### Known missing

See the README, "Limits and non-goals", and `docs/ACCEPTANCE.md`.
