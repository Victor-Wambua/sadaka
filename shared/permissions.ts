export const ROLES = ['treasurer', 'counter', 'committee', 'pastor', 'auditor'] as const;
export type Role = (typeof ROLES)[number];

/**
 * What each role may do. The server checks these on every request (`perm` in server/app.ts) and again inside
 * the functions that return individual giving; the web app only reads the same table to decide what to show.
 *
 * Giving privacy is this table's most important property: `giving.individual` belongs to the treasurer alone.
 * No other permission leads to a member's gifts. To let a church's pastor see individual giving, add the role
 * to `giving.individual` and nothing else (docs/DECISIONS.md, ADR 6). That is a governance decision.
 */
export const PERMISSIONS = {
  // Individual giving: who gave what.
  'giving.individual': ['treasurer'],
  'ledger.rows': ['treasurer'],
  'ledger.masked': ['auditor'],
  'access.view': ['treasurer', 'auditor'],
  'audit.view': ['treasurer', 'auditor'],
  // Aggregates: no person can be read from them.
  'report.view': ['treasurer', 'committee', 'pastor', 'auditor'],
  'overview.view': ['treasurer', 'committee', 'pastor', 'auditor'],
  'fund.view': ['treasurer', 'committee', 'pastor', 'auditor'],
  'ledger.aggregate': ['committee', 'pastor'],
  // Set-up and records.
  'setup.manage': ['treasurer'],
  'member.manage': ['treasurer'],
  'member.list': ['treasurer'],
  'user.manage': ['treasurer'],
  // The Sunday count.
  'count.view': ['treasurer', 'counter', 'committee', 'auditor'],
  'count.enter': ['counter'],
  'count.sign': ['counter'],
  'count.start': ['counter', 'treasurer'],
  // Paybill and exceptions.
  'import.run': ['treasurer'],
  'exception.view': ['treasurer'],
  'exception.resolve': ['treasurer'],
  // Spending and moving money between funds.
  'expense.view': ['treasurer', 'committee', 'pastor', 'auditor'],
  'expense.propose': ['treasurer', 'committee'],
  'expense.decide': ['treasurer', 'committee'],
  'transfer.propose': ['treasurer'],
  'transfer.decide': ['committee'],
  // Months.
  'period.view': ['treasurer', 'committee', 'pastor', 'auditor'],
  'period.close': ['treasurer'],
  'period.reopen': ['committee'],
  // Books check (journal against its own invariants).
  'books.view': ['treasurer', 'auditor'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export const can = (role: Role, permission: Permission): boolean =>
  (PERMISSIONS[permission] as readonly Role[]).includes(role);

export const ROLE_LABEL: Record<Role, string> = {
  treasurer: 'Treasurer',
  counter: 'Cash counter',
  committee: 'Finance committee',
  pastor: 'Pastor',
  auditor: 'Auditor',
};

/** Permissions that lead to a named person's giving. The privacy test asserts only these roles hold them. */
export const INDIVIDUAL_GIVING_PERMISSIONS = [
  'giving.individual',
  'ledger.rows',
  'ledger.masked',
  'access.view',
] as const satisfies readonly Permission[];
