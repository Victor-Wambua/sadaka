import type { ExpenseView, TransferView } from '../../../server/domain/spending.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import {
  buildForm,
  button,
  dataTable,
  empty,
  openDialog,
  pageHead,
  sectionTitle,
  status,
} from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatAmount, formatDate } from '../lib/format.ts';
import { refresh } from '../lib/router.ts';
import { S } from '../strings.ts';

const A = S.approvals;
const KIND = { proposed: 'info', approved: 'ok', rejected: 'bad' } as const;

export async function approvalsPage() {
  const [expenses, transfers] = await Promise.all([
    api.get<ExpenseView[]>('/api/expenses'),
    api.get<TransferView[]>('/api/transfers'),
  ]);
  const decide = (kind: 'expenses' | 'transfers', id: number, approve: boolean, what: string) =>
    openDialog(A.decideTitle(approve ? A.approve : A.reject), (close) => {
      const f = buildForm({
        name: A.decideTitle(approve ? A.approve : A.reject),
        submitLabel: approve ? A.approve : A.reject,
        cancel: { label: S.common.cancel, onclick: close },
        fields: [
          {
            name: 'reason',
            label: A.reason,
            kind: 'textarea',
            required: true,
            hint: A.reasonHint,
            maxlength: 300,
          },
        ],
        onSubmit: async (v, key) => {
          await api.post(`/api/${kind}/${id}/decide`, { approve, reason: v.reason }, key);
          toast(approve ? 'Approved.' : 'Rejected.');
          close();
          refresh();
        },
      });
      return [h('p', null, what), f.el];
    });
  const actionCell = (
    r: { youCanDecide: boolean; status: string; proposedByName: string },
    kind: 'expenses' | 'transfers',
    id: number,
    what: string,
  ) =>
    r.status !== 'proposed'
      ? '—'
      : r.youCanDecide
        ? h(
            'div',
            { class: 'cluster' },
            button(A.approve, {
              small: true,
              kind: 'primary',
              onclick: () => decide(kind, id, true, what),
            }),
            button(A.reject, { small: true, onclick: () => decide(kind, id, false, what) }),
          )
        : h('span', { class: 'muted' }, kind === 'transfers' ? A.notYours : A.youProposed);
  return {
    title: A.title,
    node: h(
      'div',
      { class: 'stack-l' },
      pageHead(A.title, A.lead),
      h(
        'section',
        { class: 'stack-s' },
        sectionTitle(A.expenses),
        expenses.length === 0
          ? empty(A.none)
          : dataTable({
              caption: A.expenses,
              hideCaption: true,
              wide: true,
              columns: [
                {
                  label: A.colWhat,
                  rowHeader: true,
                  cell: (e: ExpenseView) =>
                    h(
                      'span',
                      null,
                      `${e.categoryLabel}: ${e.payee}`,
                      e.description ? h('span', { class: 'muted' }, ` (${e.description})`) : null,
                    ),
                },
                { label: A.colFund, cell: (e) => e.fundName },
                { label: A.colAmount, num: true, cell: (e) => formatAmount(e.amountKes) },
                { label: A.colBy, cell: (e) => `${e.proposedByName}, ${formatDate(e.spentOn)}` },
                {
                  label: A.colStatus,
                  cell: (e) =>
                    h(
                      'span',
                      null,
                      status(KIND[e.status], A.status[e.status] ?? e.status),
                      e.decidedByName
                        ? h(
                            'span',
                            { class: 'muted' },
                            ` ${A.by(e.decidedByName, e.decisionReason ?? '')}`,
                          )
                        : null,
                    ),
                },
                {
                  label: A.colAction,
                  cell: (e) =>
                    actionCell(
                      e,
                      'expenses',
                      e.id,
                      `${e.categoryLabel}, ${e.payee}, KES ${formatAmount(e.amountKes)} from ${e.fundName}.`,
                    ),
                },
              ],
              rows: expenses,
            }),
      ),
      h(
        'section',
        { class: 'stack-s' },
        sectionTitle(A.transfers),
        transfers.length === 0
          ? empty(A.none)
          : dataTable({
              caption: A.transfers,
              hideCaption: true,
              wide: true,
              columns: [
                {
                  label: A.colWhat,
                  rowHeader: true,
                  cell: (t: TransferView) =>
                    h(
                      'span',
                      null,
                      `${t.fromFundName} to ${t.toFundName}`,
                      t.isRelease ? h('strong', null, ` · ${A.release}`) : null,
                      h('span', { class: 'muted' }, ` (${t.reason})`),
                    ),
                },
                { label: A.colFund, cell: (t) => t.fromFundName },
                { label: A.colAmount, num: true, cell: (t) => formatAmount(t.amountKes) },
                { label: A.colBy, cell: (t) => t.proposedByName },
                {
                  label: A.colStatus,
                  cell: (t) =>
                    h(
                      'span',
                      null,
                      status(KIND[t.status], A.status[t.status] ?? t.status),
                      t.decidedByName
                        ? h(
                            'span',
                            { class: 'muted' },
                            ` ${A.by(t.decidedByName, t.decisionReason ?? '')}`,
                          )
                        : null,
                    ),
                },
                {
                  label: A.colAction,
                  cell: (t) =>
                    actionCell(
                      t,
                      'transfers',
                      t.id,
                      `${t.fromFundName} to ${t.toFundName}, KES ${formatAmount(t.amountKes)}. ${t.reason}`,
                    ),
                },
              ],
              rows: transfers,
            }),
      ),
    ),
  };
}
