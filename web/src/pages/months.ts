import type { PeriodView } from '../../../server/domain/close.ts';
import { formatPeriod } from '../../../shared/time.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import {
  buildForm,
  button,
  confirmDialog,
  dataTable,
  notice,
  openDialog,
  pageHead,
  status,
} from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatDateTime } from '../lib/format.ts';
import { refresh } from '../lib/router.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings.ts';

const M = S.months;

export async function monthsPage() {
  const periods = await api.get<PeriodView[]>('/api/periods');
  const role = current()?.user.role;
  const close = (p: string) =>
    confirmDialog(M.closeTitle(formatPeriod(p)), [h('p', null, M.closeBody)], M.close, async () => {
      await api.post(`/api/periods/${p}/close`, {});
      toast(M.closed(formatPeriod(p)));
      refresh();
    });
  const reopen = (p: string) =>
    openDialog(M.reopenTitle(formatPeriod(p)), (done) => {
      const f = buildForm({
        name: M.reopenTitle(formatPeriod(p)),
        submitLabel: M.reopen,
        cancel: { label: S.common.cancel, onclick: done },
        fields: [
          {
            name: 'reason',
            label: M.reopenReason,
            kind: 'textarea',
            required: true,
            hint: M.reopenHint,
            maxlength: 300,
            validate: (v) => (v.length < 10 ? 'Give a reason of at least 10 characters.' : null),
          },
        ],
        onSubmit: async (v, key) => {
          await api.post(`/api/periods/${p}/reopen`, { reason: v.reason }, key);
          toast(M.reopened(formatPeriod(p)));
          done();
          refresh();
        },
      });
      return [f.el];
    });
  return {
    title: M.title,
    node: h(
      'div',
      { class: 'stack-l' },
      pageHead(M.title, M.lead),
      ...periods.map((p) =>
        h(
          'section',
          { class: 'stack-s panel', 'aria-label': formatPeriod(p.period) },
          h(
            'div',
            { class: 'cluster' },
            h('h2', null, formatPeriod(p.period)),
            status(
              p.status === 'closed' ? 'ok' : 'info',
              p.status === 'closed' ? M.closedState : M.openState,
            ),
            h('a', { href: `#/reports?period=${p.period}` }, S.nav.reports),
          ),
          p.blockers.length
            ? h(
                'div',
                { class: 'stack-s' },
                h('h3', null, M.blockers),
                h(
                  'ul',
                  { class: 'steps' },
                  ...p.blockers.map((b) =>
                    h(
                      'li',
                      null,
                      b.text,
                      ' ',
                      b.link ? h('a', { href: `#${b.link}` }, S.counts.open) : null,
                    ),
                  ),
                ),
              )
            : null,
          p.warnings.length
            ? notice('warn', M.warnings, ...p.warnings.map((w) => h('p', null, w)))
            : null,
          p.status === 'open' && p.canClose ? notice('ok', null, M.ready) : null,
          h(
            'div',
            { class: 'cluster' },
            p.status === 'open' && role === 'treasurer'
              ? button(M.close, {
                  kind: 'primary',
                  disabled: !p.canClose,
                  onclick: () => close(p.period),
                })
              : null,
            p.status === 'closed' && role === 'committee'
              ? button(M.reopen, { disabled: !p.canReopen, onclick: () => reopen(p.period) })
              : null,
            p.status === 'closed' && role === 'committee' && !p.canReopen
              ? h('span', { class: 'muted' }, M.onlyLatest)
              : null,
            p.status === 'open' && role !== 'treasurer'
              ? h('span', { class: 'muted' }, M.notTreasurer)
              : null,
            p.status === 'closed' && role !== 'committee'
              ? h('span', { class: 'muted' }, M.notCommittee)
              : null,
          ),
          p.events.length
            ? dataTable({
                caption: M.history,
                hideCaption: true,
                compact: true,
                columns: [
                  {
                    label: 'When',
                    rowHeader: true,
                    cell: (e: PeriodView['events'][number]) => formatDateTime(e.at),
                  },
                  { label: 'What', cell: (e) => (e.action === 'close' ? 'Closed' : 'Reopened') },
                  { label: 'By', cell: (e) => e.byName ?? '' },
                  { label: 'Reason', cell: (e) => e.reason || '—' },
                ],
                rows: p.events,
              })
            : null,
        ),
      ),
    ),
  };
}
