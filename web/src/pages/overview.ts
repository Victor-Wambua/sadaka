import type { Overview } from '../../../server/domain/reports.ts';
import type { AttentionItem } from '../../../server/domain/attention.ts';
import { api } from '../lib/api.ts';
import { dataTable, notice, pageHead, sectionTitle, status } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatAmount, formatDateLong, formatKes } from '../lib/format.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings.ts';

const O = S.overview;

export async function overviewPage() {
  const o = await api.get<Overview & { attention: AttentionItem[] }>('/api/overview');
  const role = current()?.user.role ?? 'pastor';
  const glance = h(
    'dl',
    { class: 'glance' },
    h('div', null, h('dt', null, O.givenMonth), h('dd', null, formatKes(o.givenThisMonthKes))),
    h('div', null, h('dt', null, O.held), h('dd', null, formatKes(o.totalHeldKes))),
    h('div', null, h('dt', null, O.heldRestricted), h('dd', null, formatKes(o.restrictedHeldKes))),
  );
  const needs =
    o.attention.length === 0
      ? h('p', { class: 'muted' }, O.nothing)
      : h(
          'ul',
          { class: 'attention' },
          ...o.attention.map((a) =>
            h(
              'li',
              null,
              h('span', null, a.text),
              h('a', { class: 'btn btn--small', href: `#${a.link}` }, S.counts.open),
            ),
          ),
        );
  return {
    title: O.title,
    node: h(
      'div',
      { class: 'stack-l' },
      pageHead(O.title, O.lead(formatDateLong(o.today))),
      glance,
      h(
        'section',
        { class: 'stack-s', 'aria-labelledby': 'needs-h' },
        sectionTitle(O.needsYou),
        needs,
      ),
      h(
        'section',
        { class: 'stack-s', 'aria-labelledby': 'funds-h' },
        sectionTitle(O.funds),
        dataTable({
          caption: O.funds,
          hideCaption: true,
          compact: true,
          columns: [
            {
              label: O.colFund,
              rowHeader: true,
              cell: (f: Overview['funds'][number]) => h('a', { href: `#/fund/${f.id}` }, f.name),
            },
            {
              label: O.colKind,
              cell: (f) =>
                status(
                  f.restricted ? 'warn' : 'info',
                  f.restricted ? O.restricted : O.unrestricted,
                ),
            },
            { label: O.colBalance, num: true, cell: (f) => formatAmount(f.balanceKes) },
          ],
          rows: o.funds,
        }),
      ),
      notice('info', null, O.what[role] ?? ''),
    ),
  };
}
