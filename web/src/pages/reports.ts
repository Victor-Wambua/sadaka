import type { MonthlyReport } from '../../../server/domain/reports.ts';
import { formatPeriod } from '../../../shared/time.ts';
import type { PeriodView } from '../../../server/domain/close.ts';
import { api } from '../lib/api.ts';
import { button, dataTable, notice, pageHead, sectionTitle, status } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatAmount, formatKes } from '../lib/format.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings.ts';

const R = S.reports;
const hidden = (n: number | null): string => (n === null ? R.hidden : String(n));
const dash = (n: number): string => (n === 0 ? '—' : formatAmount(n));
const moved = (n: number): string =>
  n === 0 ? '—' : n > 0 ? `+${formatAmount(n)}` : `-${formatAmount(-n)}`;

export async function reportsPage(query: URLSearchParams) {
  const periods = await api.get<PeriodView[]>('/api/periods');
  const today = current()?.today ?? '';
  const period =
    query.get('period') ??
    periods.find((p) => p.period < today.slice(0, 7))?.period ??
    today.slice(0, 7);
  const r = await api.get<MonthlyReport>(`/api/reports/monthly?period=${period}`);
  const sel = h(
    'select',
    {
      id: 'rep-month',
      onchange: (e: Event) =>
        (location.hash = `#/reports?period=${(e.target as HTMLSelectElement).value}`),
    },
    ...periods.map((p) =>
      h('option', { value: p.period, selected: p.period === period }, formatPeriod(p.period)),
    ),
  );
  return {
    title: R.title,
    node: h(
      'div',
      { class: 'stack-l' },
      pageHead(
        `${R.title}, ${formatPeriod(period)}`,
        R.lead,
        button(R.print, { onclick: () => window.print() }),
      ),
      h('div', { class: 'field filters no-print' }, h('label', { for: 'rep-month' }, R.month), sel),
      h('p', null, status(r.status === 'closed' ? 'ok' : 'info', R.status[r.status] ?? r.status)),
      h(
        'dl',
        { class: 'glance' },
        h('div', null, h('dt', null, R.given), h('dd', null, formatKes(r.totalGivenKes))),
        h('div', null, h('dt', null, R.spent), h('dd', null, formatKes(r.totalSpentKes))),
        h('div', null, h('dt', null, R.held), h('dd', null, formatKes(r.closingTotalKes))),
      ),
      h(
        'dl',
        { class: 'kv' },
        h('dt', null, R.gifts),
        h('dd', null, hidden(r.gifts)),
        h('dt', null, R.givers),
        h('dd', null, hidden(r.givers)),
      ),
      r.totalGivenKes === 0 ? notice('info', null, R.noGiving) : null,
      h(
        'section',
        { class: 'stack-s' },
        sectionTitle(R.byFund),
        dataTable({
          caption: R.byFund,
          hideCaption: true,
          compact: true,
          columns: [
            {
              label: R.colFund,
              rowHeader: true,
              cell: (f: MonthlyReport['byFund'][number]) =>
                f.restricted ? `${f.name} (restricted)` : f.name,
            },
            { label: R.colOpening, num: true, cell: (f) => dash(f.openingKes) },
            { label: R.colGiven, num: true, cell: (f) => dash(f.givenKes) },
            { label: R.colGivers, num: true, cell: (f) => hidden(f.givers) },
            { label: R.colSpent, num: true, cell: (f) => dash(f.spentKes) },
            {
              label: R.colMoved,
              num: true,
              cell: (f) => moved(f.transferredInKes - f.transferredOutKes),
            },
            { label: R.colClosing, num: true, cell: (f) => formatAmount(f.closingKes) },
          ],
          rows: r.byFund,
        }),
      ),
      h(
        'div',
        { class: 'split' },
        h(
          'section',
          { class: 'stack-s' },
          sectionTitle(R.byMethod),
          dataTable({
            caption: R.byMethod,
            hideCaption: true,
            compact: true,
            columns: [
              {
                label: 'Method',
                rowHeader: true,
                cell: (m: MonthlyReport['byMethod'][number]) => m.method,
              },
              { label: 'Total (KES)', num: true, cell: (m) => formatAmount(m.amountKes) },
            ],
            rows: r.byMethod,
            empty: h('p', { class: 'muted' }, R.noGiving),
          }),
        ),
        h(
          'section',
          { class: 'stack-s' },
          sectionTitle(R.bands),
          h('p', { class: 'muted' }, R.bandsLead),
          dataTable({
            caption: R.bands,
            hideCaption: true,
            compact: true,
            columns: [
              {
                label: 'Gift size',
                rowHeader: true,
                cell: (b: MonthlyReport['bands'][number]) => b.label,
              },
              { label: 'Gifts', num: true, cell: (b) => hidden(b.gifts) },
            ],
            rows: r.bands,
          }),
        ),
      ),
      h(
        'section',
        { class: 'stack-s' },
        sectionTitle(R.spending),
        dataTable({
          caption: R.spending,
          hideCaption: true,
          compact: true,
          columns: [
            {
              label: 'Purpose',
              rowHeader: true,
              cell: (e: MonthlyReport['expensesByCategory'][number]) => e.label,
            },
            { label: 'Spent (KES)', num: true, cell: (e) => formatAmount(e.amountKes) },
          ],
          rows: r.expensesByCategory,
          empty: h('p', { class: 'muted' }, 'Nothing was spent this month.'),
        }),
      ),
      h(
        'section',
        { class: 'stack-s' },
        sectionTitle(R.releases),
        r.releases.length === 0
          ? h('p', { class: 'muted' }, R.releasesNone)
          : dataTable({
              caption: R.releases,
              hideCaption: true,
              compact: true,
              columns: [
                {
                  label: 'From',
                  rowHeader: true,
                  cell: (x: MonthlyReport['releases'][number]) => x.fromFund,
                },
                { label: 'To', cell: (x) => x.toFund },
                { label: 'Amount (KES)', num: true, cell: (x) => formatAmount(x.amountKes) },
                { label: 'Reason', cell: (x) => x.reason },
              ],
              rows: r.releases,
            }),
      ),
      h('p', { class: 'hint' }, r.note),
    ),
  };
}
