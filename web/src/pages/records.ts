import type { AuditRow } from '../../../server/domain/reports.ts';
import type { AccessLogRow } from '../../../server/domain/statements.ts';
import { api } from '../lib/api.ts';
import { dataTable, empty, notice, pageHead, status } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatDateTime } from '../lib/format.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings.ts';

const R = S.records;

export async function recordsPage(query: URLSearchParams) {
  const tab = query.get('tab') ?? 'audit';
  const role = current()?.user.role;
  const tabs = h(
    'nav',
    { class: 'tabs no-print', 'aria-label': R.title },
    ...(['audit', 'access', 'books'] as const).map((t) =>
      h(
        'a',
        { href: `#/records?tab=${t}`, ...(t === tab ? { 'aria-current': 'page' } : {}) },
        R.tabs[t],
      ),
    ),
  );
  let body: HTMLElement;
  if (tab === 'access') {
    const rows = await api.get<AccessLogRow[]>('/api/access-log');
    body = h(
      'div',
      { class: 'stack' },
      h('p', { class: 'muted' }, R.accessLead),
      role !== 'treasurer' ? notice('info', null, R.accessMasked) : null,
      rows.length === 0
        ? empty(R.none)
        : dataTable({
            caption: R.tabs.access,
            hideCaption: true,
            columns: [
              {
                label: R.colWhen,
                rowHeader: true,
                cell: (r: AccessLogRow) => formatDateTime(r.at),
              },
              { label: R.colWho, cell: (r) => r.viewerName },
              { label: R.colMember, cell: (r) => h('span', { class: 'mono' }, r.memberRef) },
              {
                label: R.colKind,
                cell: (r) => (r.kind === 'statement' ? 'Issued a statement' : 'Opened giving'),
              },
              { label: R.colReason, cell: (r) => r.reason },
              { label: R.colYear, cell: (r) => String(r.year ?? '') },
            ],
            rows,
          }),
    );
  } else if (tab === 'books') {
    const b = await api.get<{
      ok: boolean;
      checks: { name: string; ok: boolean; detail: string }[];
    }>('/api/books');
    body = h(
      'div',
      { class: 'stack' },
      h('p', { class: 'muted' }, R.booksLead),
      notice(b.ok ? 'ok' : 'bad', null, b.ok ? R.booksOk : R.booksBad),
      dataTable({
        caption: R.tabs.books,
        hideCaption: true,
        columns: [
          { label: 'Check', rowHeader: true, cell: (c: (typeof b.checks)[number]) => c.name },
          { label: 'Result', cell: (c) => status(c.ok ? 'ok' : 'bad', c.ok ? R.pass : R.fail) },
          { label: R.colDetail, cell: (c) => c.detail },
        ],
        rows: b.checks,
      }),
    );
  } else {
    const rows = await api.get<AuditRow[]>('/api/audit');
    body = h(
      'div',
      { class: 'stack' },
      h('p', { class: 'muted' }, R.auditLead),
      rows.length === 0
        ? empty(R.none)
        : dataTable({
            caption: R.tabs.audit,
            hideCaption: true,
            wide: true,
            columns: [
              { label: R.colWhen, rowHeader: true, cell: (r: AuditRow) => formatDateTime(r.at) },
              { label: R.colWho, cell: (r) => `${r.actorName} (${r.actorRole})` },
              { label: R.colAction, cell: (r) => h('span', { class: 'mono' }, r.action) },
              { label: R.colWhat, cell: (r) => `${r.entity} ${r.entityId}` },
              {
                label: R.colDetail,
                cell: (r) =>
                  Object.entries(r.detail)
                    .map(([k, v]) => `${k}: ${String(v)}`)
                    .join(', '),
              },
            ],
            rows,
          }),
    );
  }
  return {
    title: R.title,
    node: h('div', { class: 'stack-l' }, pageHead(R.title, R.lead), tabs, body),
  };
}
