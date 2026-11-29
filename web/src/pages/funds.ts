import type { FundBalanceView, FundLedger } from '../../../server/domain/reports.ts';
import type { PeriodView } from '../../../server/domain/close.ts';
import {
  CATEGORY_LABEL,
  EXPENSE_CATEGORIES,
  PAID_FROM,
  PAID_FROM_LABEL,
  type ExpenseCategory,
} from '../../../shared/accounts.ts';
import { can } from '../../../shared/permissions.ts';
import { api, ApiError } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import {
  buildForm,
  button,
  dataTable,
  notice,
  openDialog,
  pageHead,
  status,
} from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatAmount, formatDate, formatDateTime, formatKes, plural } from '../lib/format.ts';
import { nairobiDate } from '../../../shared/time.ts';
import { refresh } from '../lib/router.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings.ts';

const F = S.funds;
const purposes = (f: FundBalanceView): string =>
  f.restricted ? f.allowedCategories.map((c) => CATEGORY_LABEL[c]).join(', ') : F.anyPurpose;

export async function fundsPage() {
  const funds = await api.get<FundBalanceView[]>('/api/funds');
  const role = current()?.user.role;
  const canExpense = !!role && can(role, 'expense.propose');
  const canTransfer = !!role && can(role, 'transfer.propose');
  const actions = [
    canExpense ? button(F.propose, { kind: 'primary', onclick: () => expenseDialog(funds) }) : null,
    canTransfer ? button(F.transfer, { onclick: () => transferDialog(funds) }) : null,
  ];
  return {
    title: F.title,
    node: h(
      'div',
      { class: 'stack-l' },
      pageHead(role === 'auditor' ? S.nav.ledger : F.title, F.lead, ...actions),
      dataTable({
        caption: F.title,
        hideCaption: true,
        columns: [
          {
            label: F.colFund,
            rowHeader: true,
            cell: (f: FundBalanceView) => h('a', { href: `#/fund/${f.id}` }, f.name),
          },
          {
            label: S.overview.colKind,
            cell: (f) =>
              status(
                f.restricted ? 'warn' : 'info',
                f.restricted ? S.overview.restricted : S.overview.unrestricted,
              ),
          },
          { label: F.colPurpose, cell: purposes },
          { label: F.colBalance, num: true, cell: (f) => formatAmount(f.balanceKes) },
        ],
        rows: funds,
      }),
    ),
  };
}

export async function fundPage(id: number, query: URLSearchParams) {
  const period = query.get('period') ?? 'all';
  const [l, periods, funds] = await Promise.all([
    api.get<FundLedger>(`/api/funds/${id}/ledger?period=${encodeURIComponent(period)}`),
    api.get<PeriodView[]>('/api/periods'),
    api.get<FundBalanceView[]>('/api/funds'),
  ]);
  const fund = funds.find((f) => f.id === id);
  const sel = h(
    'select',
    {
      id: 'period-sel',
      onchange: (e: Event) =>
        (location.hash = `#/fund/${id}?period=${(e.target as HTMLSelectElement).value}`),
    },
    h('option', { value: 'all', selected: period === 'all' }, F.allTime),
    ...periods.map((p) =>
      h('option', { value: p.period, selected: period === p.period }, p.period),
    ),
  );
  const hasGiver = l.rows.some((r) => r.giver !== undefined);
  const gifts = l.view === 'aggregate';
  return {
    title: F.ledgerTitle(l.fund.name),
    node: h(
      'div',
      { class: 'stack-l' },
      pageHead(
        F.ledgerTitle(l.fund.name),
        fund
          ? `${l.fund.restricted ? `Restricted: ${purposes(fund)}` : 'Unrestricted'}. Balance ${formatKes(fund.balanceKes)}.`
          : undefined,
        h('a', { class: 'btn', href: '#/funds' }, S.common.back),
      ),
      notice(
        'info',
        null,
        l.view === 'rows' ? F.viewRows : l.view === 'masked' ? F.viewMasked : F.viewAggregate,
      ),
      h('div', { class: 'field filters' }, h('label', { for: 'period-sel' }, F.month), sel),
      l.rows.length === 0 ? h('p', { class: 'muted' }, F.noRows) : ledgerBody(l, gifts, hasGiver),
      period !== 'all'
        ? h('p', { class: 'muted' }, `${F.opening}: ${formatKes(l.openingKes)}`)
        : null,
    ),
  };
}

const categoryOptions = (): { value: string; label: string }[] =>
  EXPENSE_CATEGORIES.map((c) => ({ value: c, label: CATEGORY_LABEL[c] }));

function expenseDialog(funds: FundBalanceView[]): void {
  openDialog(F.expenseTitle, (close) => {
    const verdict = h('div', { 'aria-live': 'polite' });
    const f = buildForm({
      name: F.expenseTitle,
      submitLabel: F.expSubmit,
      cancel: { label: S.common.cancel, onclick: close },
      extra: verdict,
      fields: [
        {
          name: 'fundId',
          label: F.expFund,
          kind: 'select',
          required: true,
          value: String(funds.find((x) => x.restricted)?.id ?? funds[0]?.id),
          options: funds.map((x) => ({ value: String(x.id), label: x.name })),
        },
        {
          name: 'category',
          label: F.expCategory,
          kind: 'select',
          required: true,
          value: 'utilities',
          options: categoryOptions(),
        },
        {
          name: 'amountKes',
          label: F.expAmount,
          kind: 'kes',
          required: true,
          min: 1,
          enterkeyhint: 'next',
        },
        {
          name: 'paidFrom',
          label: F.expPaidFrom,
          kind: 'select',
          required: true,
          value: 'mpesa',
          options: PAID_FROM.map((p) => ({ value: p, label: PAID_FROM_LABEL[p] })),
        },
        { name: 'payee', label: F.expPayee, required: true, hint: F.expPayeeHint, maxlength: 80 },
        { name: 'description', label: F.expDesc, maxlength: 200 },
        {
          name: 'spentOn',
          label: F.expDate,
          kind: 'date',
          required: true,
          value: current()?.today ?? '',
        },
      ],
      onSubmit: async (v, key) => {
        await api.post('/api/expenses', body(v), key);
        toast(F.expSaved);
        close();
        refresh();
      },
    });
    const body = (v: Record<string, string>) => ({
      fundId: Number(v.fundId),
      category: v.category,
      amountKes: Number(String(v.amountKes).replace(/[^\d]/g, '')),
      paidFrom: v.paidFrom,
      payee: v.payee,
      description: v.description ?? '',
      spentOn: v.spentOn,
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const v = f.values();
        const kes = Number(String(v.amountKes).replace(/[^\d]/g, ''));
        if (!kes) return;
        try {
          const r = await api.post<{ ok: boolean; message?: string }>('/api/expenses/check', {
            fundId: Number(v.fundId),
            category: v.category,
            amountKes: kes,
            paidFrom: v.paidFrom,
          });
          verdict.replaceChildren(
            r.ok ? notice('ok', null, F.expOk) : notice('bad', F.expRefused, r.message ?? ''),
          );
        } catch (e) {
          verdict.replaceChildren(
            e instanceof ApiError ? notice('warn', null, e.message) : h('span'),
          );
        }
      }, 250);
    };
    for (const n of ['fundId', 'category', 'amountKes', 'paidFrom'])
      f.field(n).input.addEventListener('input', check);
    return [h('p', { class: 'muted' }, F.expenseLead), f.el];
  });
}

function transferDialog(funds: FundBalanceView[]): void {
  openDialog(F.transferTitle, (close) => {
    const release = h('div', { 'aria-live': 'polite' });
    const f = buildForm({
      name: F.transferTitle,
      submitLabel: F.trSubmit,
      cancel: { label: S.common.cancel, onclick: close },
      extra: release,
      fields: [
        {
          name: 'fromFundId',
          label: F.trFrom,
          kind: 'select',
          required: true,
          value: String(funds[0]?.id),
          options: funds.map((x) => ({
            value: String(x.id),
            label: `${x.name} (${formatKes(x.balanceKes)})`,
          })),
        },
        {
          name: 'toFundId',
          label: F.trTo,
          kind: 'select',
          required: true,
          value: String(funds[1]?.id),
          options: funds.map((x) => ({ value: String(x.id), label: x.name })),
        },
        { name: 'amountKes', label: F.trAmount, kind: 'kes', required: true, min: 1 },
        {
          name: 'reason',
          label: F.trReason,
          kind: 'textarea',
          required: true,
          hint: F.trReasonHint,
          maxlength: 300,
          validate: (v) => (v.length < 10 ? 'Give a reason of at least 10 characters.' : null),
        },
      ],
      onSubmit: async (v, key) => {
        await api.post(
          '/api/transfers',
          {
            fromFundId: Number(v.fromFundId),
            toFundId: Number(v.toFundId),
            amountKes: Number(String(v.amountKes).replace(/[^\d]/g, '')),
            reason: v.reason,
          },
          key,
        );
        toast(F.trSaved);
        close();
        refresh();
      },
    });
    const sync = () => {
      const from = funds.find((x) => String(x.id) === f.values().fromFundId);
      release.replaceChildren(...(from?.restricted ? [notice('warn', null, F.trRelease)] : []));
    };
    f.field('fromFundId').input.addEventListener('input', sync);
    sync();
    return [h('p', { class: 'muted' }, F.transferLead), f.el];
  });
}

export const categoryLabel = (c: string): string => CATEGORY_LABEL[c as ExpenseCategory] ?? c;

type Row = FundLedger['rows'][number];

/** The ledger as a table; a long one is grouped by day and collapsed, newest day open, so a phone is not a wall of near-identical rows. */
function ledgerBody(l: FundLedger, aggregate: boolean, hasGiver: boolean): HTMLElement {
  const table = (rows: Row[], withFooter: boolean) =>
    dataTable({
      caption: F.ledgerTitle(l.fund.name),
      hideCaption: true,
      wide: true,
      columns: [
        {
          label: F.colWhen,
          rowHeader: true,
          cell: (r: Row) => (aggregate ? r.period : formatDateTime(r.at)),
        },
        {
          label: F.colWhat,
          cell: (r) =>
            r.label + (aggregate && r.gifts !== undefined ? ` (${F.gifts(r.gifts)})` : ''),
        },
        ...(hasGiver
          ? [
              {
                label: F.colGiver,
                cell: (r: Row) => (r.kind === 'gift' ? (r.giver ?? F.anon) : ''),
              },
              { label: F.colReceipt, cell: (r: Row) => r.receiptNo ?? r.mpesaReceipt ?? '' },
            ]
          : []),
        {
          label: F.colMoney,
          num: true,
          cell: (r) =>
            r.amountKes > 0
              ? `+${formatAmount(r.amountKes)}`
              : `-${formatAmount(Math.abs(r.amountKes))}`,
        },
        { label: F.colBal, num: true, cell: (r) => formatAmount(r.balanceKes) },
      ],
      rows,
      ...(withFooter
        ? {
            footer: [
              h(
                'tr',
                null,
                h('th', { scope: 'row' }, F.closing),
                ...(hasGiver ? [h('td'), h('td')] : []),
                h('td'),
                h('td'),
                h('td', { class: 'num' }, formatAmount(l.closingKes)),
              ),
            ],
          }
        : {}),
    });
  if (l.rows.length <= 12 || aggregate) return table(l.rows, true);
  const days = new Map<string, Row[]>();
  for (const r of l.rows) {
    const d = nairobiDate(r.at);
    days.set(d, [...(days.get(d) ?? []), r]);
  }
  const groups = [...days.entries()].reverse();
  return h(
    'div',
    { class: 'stack-s' },
    ...groups.map(([d, rows], i) => {
      const net = rows.reduce((s, r) => s + r.amountKes, 0);
      return h(
        'details',
        { class: 'ledger-day', ...(i === 0 ? { open: true } : {}) },
        h(
          'summary',
          null,
          h('span', null, formatDate(d)),
          h('span', { class: 'muted nowrap' }, plural(rows.length, 'entry', 'entries')),
          h('span', { class: 'nowrap' }, `${net >= 0 ? '+' : '-'}${formatAmount(Math.abs(net))}`),
        ),
        table(rows, false),
      );
    }),
    h('p', { class: 'muted' }, `${F.closing}: ${formatKes(l.closingKes)}`),
  );
}
