import type { GiftRequestView } from '../../../server/domain/giftRequests.ts';
import type { Statement } from '../../../server/domain/statements.ts';
import { PROVIDER_LABEL } from '../../../shared/gateway.ts';
import { api } from '../lib/api.ts';
import { button, dataTable, notice, pageHead } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatAmount, formatDate, formatKes } from '../lib/format.ts';
import { S } from '../strings.ts';

/** A printable receipt for a gift by prompt. Reached from the Give page; the id is an unguessable random reference. */
export async function receiptPage(id: string) {
  const [view, info] = await Promise.all([
    api.get<GiftRequestView>(`/api/public/gifts/${encodeURIComponent(id)}`),
    api.get<{ church: string }>('/api/public/info'),
  ]);
  const R = S.receipt;
  if (view.status !== 'succeeded' || !view.receiptNo)
    return {
      title: R.title,
      node: h(
        'div',
        { class: 'stack' },
        pageHead(R.title),
        notice(
          'info',
          null,
          'There is no receipt for this gift yet. A receipt is issued only after M-Pesa confirms the gift.',
        ),
        h('a', { href: '#/' }, 'Back to the Give page'),
      ),
    };
  const sheet = h(
    'article',
    { class: 'sheet', 'aria-label': R.title },
    h(
      'div',
      { class: 'sheet-head' },
      h('p', { class: 'sheet-shop' }, info.church),
      h('p', { class: 'muted' }, `${R.title} ${view.receiptNo}`),
    ),
    h(
      'dl',
      { class: 'kv' },
      h('dt', null, R.number),
      h('dd', { class: 'mono' }, view.receiptNo),
      h('dt', null, R.date),
      h('dd', null, formatDate(view.givenOn)),
      h('dt', null, R.method),
      h(
        'dd',
        null,
        `M-Pesa prompt${view.isTest ? ' (sandbox test)' : ''}, ${PROVIDER_LABEL[view.provider]}`,
      ),
      view.mpesaReceipt ? h('dt', null, R.mpesa) : null,
      view.mpesaReceipt ? h('dd', { class: 'mono' }, view.mpesaReceipt) : null,
    ),
    dataTable({
      caption: R.funds,
      compact: true,
      columns: [
        {
          label: 'Fund',
          cell: (l: GiftRequestView['lines'][number]) => l.fundName,
          rowHeader: true,
        },
        { label: 'Amount (KES)', num: true, cell: (l) => formatAmount(l.amountKes) },
      ],
      rows: view.lines,
      footer: [
        h(
          'tr',
          null,
          h('th', { scope: 'row' }, R.total),
          h('td', { class: 'num' }, formatAmount(view.totalKes)),
        ),
      ],
    }),
    view.isTest ? notice('warn', null, R.testStamp) : null,
    view.attributionNote ? h('p', null, view.attributionNote) : null,
    view.recordedLate ? h('p', { class: 'hint' }, R.recordedLate) : null,
    h('p', { class: 'hint sheet-stamp' }, R.note),
  );
  return {
    title: R.title,
    node: h(
      'div',
      { class: 'stack' },
      pageHead(
        R.title,
        undefined,
        button(R.print, { kind: 'primary', onclick: () => window.print() }),
        h('a', { class: 'btn', href: '#/' }, S.give.title),
      ),
      sheet,
    ),
  };
}

/** The printable annual statement, for a member (after the identity check) or issued by the treasurer. */
export function statementSheet(st: Statement): HTMLElement {
  const T = S.statementPage;
  return h(
    'article',
    { class: 'sheet', 'aria-label': `${T.printTitle} ${st.year}` },
    h(
      'div',
      { class: 'sheet-head' },
      h('p', { class: 'sheet-shop' }, st.church),
      h('h2', null, `${T.printTitle}, ${st.year}`),
    ),
    h(
      'dl',
      { class: 'kv' },
      h('dt', null, 'Member'),
      h('dd', null, `${st.firstName}, ${st.memberNo}`),
      h('dt', null, 'For'),
      h('dd', null, `1 January to 31 December ${st.year}`),
    ),
    st.gifts.length === 0
      ? h('p', null, T.none)
      : dataTable({
          caption: T.gifts,
          compact: true,
          columns: [
            {
              label: T.colDate,
              cell: (g: Statement['gifts'][number]) => formatDate(g.date),
              rowHeader: true,
            },
            { label: T.colReceipt, cell: (g) => g.receiptNo ?? 'No receipt' },
            { label: T.colHow, cell: (g) => g.method },
            {
              label: T.colFunds,
              cell: (g) =>
                g.lines.map((l) => `${l.fundName} ${formatAmount(l.amountKes)}`).join(', '),
            },
            { label: `${T.colAmount} (KES)`, num: true, cell: (g) => formatAmount(g.totalKes) },
          ],
          rows: st.gifts,
        }),
    h(
      'section',
      { 'aria-labelledby': 'by-fund-h' },
      h('h3', { id: 'by-fund-h' }, T.byFund),
      dataTable({
        caption: T.byFund,
        hideCaption: true,
        compact: true,
        columns: [
          { label: 'Fund', cell: (f: Statement['byFund'][number]) => f.fundName, rowHeader: true },
          { label: 'Total (KES)', num: true, cell: (f) => formatAmount(f.amountKes) },
        ],
        rows: st.byFund,
        footer: [
          h(
            'tr',
            null,
            h('th', { scope: 'row' }, T.total),
            h('td', { class: 'num' }, formatKes(st.totalKes)),
          ),
        ],
      }),
    ),
    h('p', { class: 'hint' }, st.note),
    h('p', { class: 'hint' }, T.views(st.officerViews)),
    h('p', { class: 'hint sheet-stamp' }, T.generated(formatDate(st.generatedOn))),
  );
}
