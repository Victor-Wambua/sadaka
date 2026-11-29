/**
 * Journal accounts. Every journal line carries a fund. A fund's balance is the net of its asset accounts:
 * money received but not yet spent, wherever it physically is. Income and expense accounts exist so the
 * entries balance and the reports can say where money came from and went.
 */
export const ASSET_ACCOUNTS = ['MPESA', 'CASH', 'INTERFUND'] as const;
export type AssetAccount = (typeof ASSET_ACCOUNTS)[number];

export const INCOME_ACCOUNTS = ['GIVING', 'TRANSFER_IN'] as const;

/** What a spending category is called, and the account it posts to. */
export const EXPENSE_CATEGORIES = [
  'stipend',
  'utilities',
  'maintenance',
  'construction',
  'professional',
  'travel',
  'supplies',
  'assistance',
  'admin',
] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export const CATEGORY_LABEL: Record<ExpenseCategory, string> = {
  stipend: 'Pastoral stipend',
  utilities: 'Electricity, water and rent',
  maintenance: 'Repairs and upkeep',
  construction: 'Construction and materials',
  professional: 'Professional fees',
  travel: 'Travel and accommodation',
  supplies: 'Supplies',
  assistance: 'Assistance to people in need',
  admin: 'Office and administration',
};

export const expenseAccount = (category: ExpenseCategory): string => `EXP:${category}`;

export const isAssetAccount = (account: string): account is AssetAccount =>
  (ASSET_ACCOUNTS as readonly string[]).includes(account);

/** Where an expense is paid from. */
export const PAID_FROM = ['mpesa', 'cash'] as const;
export type PaidFrom = (typeof PAID_FROM)[number];
export const PAID_FROM_ACCOUNT: Record<PaidFrom, AssetAccount> = { mpesa: 'MPESA', cash: 'CASH' };
export const PAID_FROM_LABEL: Record<PaidFrom, string> = {
  mpesa: 'M-Pesa (paybill)',
  cash: 'Cash in hand',
};
