import { EXPENSE_CATEGORIES, type ExpenseCategory } from '../../shared/accounts.ts';
import type { FundRules } from '../../shared/funds.ts';
import { all, get, insert, run, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { conflict, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { need } from './guard.ts';
import { fundBalance } from './journal.ts';

export interface Church {
  name: string;
  place: string;
  retentionYears: number;
}

export function getChurch(db: Db): Church {
  const c = get<{ name: string; place: string; retention_years: number }>(
    db,
    'SELECT * FROM church WHERE id = 1',
  );
  return {
    name: c?.name ?? 'Church',
    place: c?.place ?? '',
    retentionYears: c?.retention_years ?? 7,
  };
}

export function updateChurch(
  ctx: Ctx,
  input: { name: string; place: string; retentionYears: number },
): Church {
  need(ctx, 'setup.manage');
  tx(ctx.db, () => {
    run(
      ctx.db,
      'UPDATE church SET name = ?, place = ?, retention_years = ? WHERE id = 1',
      input.name,
      input.place,
      input.retentionYears,
    );
    audit(ctx, 'church.update', 'church', '1');
  });
  return getChurch(ctx.db);
}

interface FundRow {
  id: number;
  code: string;
  name: string;
  description: string;
  restricted: number;
  allowed_categories: string;
  active: number;
  sort: number;
}

export interface FundView {
  id: number;
  code: string;
  name: string;
  description: string;
  restricted: boolean;
  allowedCategories: ExpenseCategory[];
  active: boolean;
}

const fundView = (f: FundRow): FundView => ({
  id: f.id,
  code: f.code,
  name: f.name,
  description: f.description,
  restricted: f.restricted === 1,
  allowedCategories: JSON.parse(f.allowed_categories) as ExpenseCategory[],
  active: f.active === 1,
});

export const listFunds = (db: Db, includeInactive = false): FundView[] =>
  all<FundRow>(
    db,
    `SELECT * FROM funds ${includeInactive ? '' : 'WHERE active = 1'} ORDER BY sort, id`,
  ).map(fundView);

export function getFund(db: Db, id: number): FundView {
  const f = get<FundRow>(db, 'SELECT * FROM funds WHERE id = ?', id);
  if (!f) throw notFound('We could not find that fund.');
  return fundView(f);
}

export const fundRules = (db: Db, id: number): FundRules => {
  const f = getFund(db, id);
  return {
    id: f.id,
    name: f.name,
    restricted: f.restricted,
    allowedCategories: f.allowedCategories,
  };
};

export interface NewFund {
  code: string;
  name: string;
  description: string;
  restricted: boolean;
  allowedCategories: string[];
}

export function createFund(ctx: Ctx, input: NewFund): FundView {
  need(ctx, 'setup.manage');
  const code = input.code.trim().toUpperCase();
  if (!/^[A-Z0-9]{2,12}$/.test(code))
    throw unprocessable('Use 2 to 12 capital letters or digits, no spaces.', 'code');
  const cats = [...new Set(input.allowedCategories)];
  if (cats.some((c) => !(EXPENSE_CATEGORIES as readonly string[]).includes(c)))
    throw unprocessable('Choose from the listed purposes.', 'allowedCategories');
  if (input.restricted && cats.length === 0)
    throw unprocessable(
      'A restricted fund must name at least one purpose it may pay for.',
      'allowedCategories',
    );
  return tx(ctx.db, () => {
    if (get(ctx.db, 'SELECT id FROM funds WHERE code = ? OR name = ?', code, input.name.trim()))
      throw conflict('A fund with that code or name already exists.', 'duplicate_fund');
    const sort =
      (get<{ n: number | null }>(ctx.db, 'SELECT MAX(sort) AS n FROM funds')?.n ?? 0) + 1;
    const id = insert(
      ctx.db,
      `INSERT INTO funds (code, name, description, restricted, allowed_categories, sort, created_at) VALUES (?,?,?,?,?,?,?)`,
      code,
      input.name.trim(),
      input.description.trim(),
      input.restricted ? 1 : 0,
      JSON.stringify(input.restricted ? cats : []),
      sort,
      ctx.now(),
    );
    audit(ctx, 'fund.create', 'fund', id, { code, restricted: input.restricted });
    return getFund(ctx.db, id);
  });
}

export function setFundActive(ctx: Ctx, id: number, active: boolean): void {
  need(ctx, 'setup.manage');
  tx(ctx.db, () => {
    getFund(ctx.db, id);
    if (!active && fundBalance(ctx.db, id) > 0)
      throw conflict(
        'This fund still holds money. Move it with an approved transfer first.',
        'fund_not_empty',
      );
    run(ctx.db, 'UPDATE funds SET active = ? WHERE id = ?', active ? 1 : 0, id);
    audit(ctx, active ? 'fund.activate' : 'fund.deactivate', 'fund', id);
  });
}

export interface ServiceDay {
  id: number;
  name: string;
  weekday: number;
  active: boolean;
}

export const listServiceDays = (db: Db): ServiceDay[] =>
  all<{ id: number; name: string; weekday: number; active: number }>(
    db,
    'SELECT * FROM service_days WHERE active = 1 ORDER BY weekday, id',
  ).map((s) => ({
    id: s.id,
    name: s.name,
    weekday: s.weekday,
    active: s.active === 1,
  }));

export function addServiceDay(ctx: Ctx, input: { name: string; weekday: number }): ServiceDay {
  need(ctx, 'setup.manage');
  if (!Number.isInteger(input.weekday) || input.weekday < 0 || input.weekday > 6)
    throw unprocessable('Choose a day of the week.', 'weekday');
  return tx(ctx.db, () => {
    const id = insert(
      ctx.db,
      'INSERT INTO service_days (name, weekday) VALUES (?,?)',
      input.name.trim(),
      input.weekday,
    );
    audit(ctx, 'service_day.create', 'service_day', id, { weekday: input.weekday });
    return { id, name: input.name.trim(), weekday: input.weekday, active: true };
  });
}
