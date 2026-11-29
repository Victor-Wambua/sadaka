/** The demo's sign-in PIN is shown on the sign-in page: these accounts and this data are invented. tests/seed.test.ts checks it equals the seed's PIN. */
export const DEMO_PIN = '135790';

export const DEMO_ACCOUNTS = [
  {
    username: 'treasurer',
    label: 'Treasurer (Njeri)',
    note: 'Everything about money: counts, paybill, funds, members, statements, close',
  },
  {
    username: 'counter1',
    label: 'Cash counter (Baraka)',
    note: 'Enters and signs the Sunday count',
  },
  {
    username: 'counter2',
    label: 'Cash counter (Halima)',
    note: 'The second counter: a different person, who counts on their own',
  },
  {
    username: 'chair',
    label: 'Committee chair (Mzee Kibet)',
    note: 'Approves expenses and transfers; sees aggregates only',
  },
  {
    username: 'secretary',
    label: 'Committee secretary (Amani)',
    note: 'A second committee member, for decisions the chair proposed',
  },
  {
    username: 'pastor',
    label: 'Pastor (Pastor Joseph)',
    note: 'Reports and fund balances. No individual’s giving, by design',
  },
  {
    username: 'auditor',
    label: 'Auditor (Wangari)',
    note: 'A read-only ledger with masked giver identifiers',
  },
] as const;
