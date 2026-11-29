import type { MemberListItem } from '../../../server/domain/members.ts';
import type { Statement } from '../../../server/domain/statements.ts';
import { VIEW_REASON_LABEL } from '../../../server/domain/statements.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import {
  buildForm,
  button,
  dataTable,
  notice,
  openDialog,
  pageHead,
  sectionTitle,
  status,
} from '../lib/components.ts';
import { h, replace } from '../lib/dom.ts';
import { formatDate } from '../lib/format.ts';
import { refresh } from '../lib/router.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings.ts';
import { statementSheet } from './documents.ts';

const M = S.members;

const PAGE = 12;

export async function membersPage() {
  const members = await api.get<MemberListItem[]>('/api/members');
  let shown = PAGE;
  let query = '';
  const list = h('div', { class: 'stack-s' });
  const search = h('input', {
    id: 'member-find',
    type: 'search',
    autocomplete: 'off',
    spellcheck: 'false',
    enterkeyhint: 'search',
  }) as HTMLInputElement;
  const draw = (): void => {
    const q = query.trim().toLowerCase();
    const hits = members.filter(
      (m) =>
        !q ||
        m.firstName.toLowerCase().includes(q) ||
        m.memberNo.toLowerCase().replace(/-/g, '').includes(q.replace(/-/g, '')),
    );
    const rows = hits.slice(0, shown);
    replace(
      list,
      h('p', { class: 'muted', role: 'status' }, M.showing(rows.length, hits.length)),
      rows.length === 0
        ? h('p', { class: 'muted' }, M.noMatch)
        : dataTable({
            caption: M.title,
            hideCaption: true,
            columns: [
              {
                label: M.colNo,
                rowHeader: true,
                cell: (m: MemberListItem) => h('span', { class: 'mono' }, m.memberNo),
              },
              { label: M.colName, cell: (m) => m.firstName },
              { label: M.colPhone, cell: (m) => m.phoneMasked ?? M.noPhone },
              {
                label: M.colStatus,
                cell: (m) => (m.anonymised ? status('info', M.retired) : status('ok', M.active)),
              },
              { label: M.colJoined, cell: (m) => formatDate(m.joinedOn) },
              {
                label: '',
                cell: (m) =>
                  m.anonymised
                    ? ''
                    : h('a', { class: 'btn btn--small', href: `#/member/${m.id}` }, M.open),
              },
            ],
            rows,
          }),
      hits.length > rows.length
        ? button(M.more(Math.min(PAGE, hits.length - rows.length)), {
            onclick: () => ((shown += PAGE), draw()),
          })
        : null,
    );
  };
  search.addEventListener('input', () => ((query = search.value), (shown = PAGE), draw()));
  draw();
  return {
    title: M.title,
    node: h(
      'div',
      { class: 'stack-l' },
      pageHead(M.title, M.lead, button(M.add, { kind: 'primary', onclick: () => addDialog() })),
      h('div', { class: 'field filters' }, h('label', { for: 'member-find' }, M.find), search),
      list,
    ),
  };
}

function addDialog(): void {
  openDialog(M.add, (close) => {
    const f = buildForm({
      name: M.add,
      submitLabel: M.submit,
      cancel: { label: S.common.cancel, onclick: close },
      fields: [
        {
          name: 'firstName',
          label: M.firstName,
          required: true,
          hint: M.firstNameHint,
          maxlength: 40,
          autocomplete: 'off',
        },
        { name: 'phone', label: M.phone, kind: 'tel', hint: M.phoneHint, autocomplete: 'off' },
        { name: 'consentNoted', label: M.consentBox, kind: 'checkbox', required: true },
      ],
      onSubmit: async (v, key) => {
        const m = await api.post<MemberListItem>(
          '/api/members',
          { firstName: v.firstName, phone: v.phone, consentNoted: v.consentNoted === 'true' },
          key,
        );
        toast(M.added(m.memberNo));
        close();
        refresh();
      },
    });
    return [notice('info', 'Consent note', M.consentNote), f.el];
  });
}

export async function memberPage(id: number) {
  const m = await api.get<MemberListItem>(`/api/members/${id}`);
  const year = Number((current()?.today ?? '2026').slice(0, 4));
  const out = h('div', { class: 'stack', 'aria-live': 'polite' });
  const form = buildForm({
    name: M.giving,
    submitLabel: M.openGiving,
    fields: [
      {
        name: 'reason',
        label: M.reason,
        kind: 'select',
        required: true,
        value: 'member_query',
        options: Object.entries(VIEW_REASON_LABEL).map(([value, label]) => ({ value, label })),
      },
      {
        name: 'year',
        label: M.year,
        kind: 'select',
        required: true,
        value: String(year),
        options: Array.from({ length: 7 }, (_, i) => ({
          value: String(year - i),
          label: String(year - i),
        })),
      },
    ],
    onSubmit: async (v) => {
      const st = await api.get<Statement>(
        `/api/members/${id}/giving?year=${v.year}&reason=${v.reason}`,
      );
      replace(
        out,
        h(
          'div',
          { class: 'cluster no-print' },
          button(M.issue, {
            kind: 'primary',
            onclick: async () => {
              const issued = await api.post<Statement>(`/api/members/${id}/statement`, {
                year: Number(v.year),
              });
              replace(
                out,
                h(
                  'div',
                  { class: 'cluster no-print' },
                  button(S.statementPage.print, { kind: 'primary', onclick: () => window.print() }),
                ),
                statementSheet(issued),
              );
              toast('Statement issued and logged.');
            },
          }),
          button(S.statementPage.print, { onclick: () => window.print() }),
        ),
        statementSheet(st),
      );
    },
  });
  return {
    title: M.detailTitle(m.memberNo),
    node: h(
      'div',
      { class: 'stack-l' },
      pageHead(
        M.detailTitle(m.memberNo),
        `${m.firstName}. ${m.phoneMasked ?? M.noPhone}.`,
        h('a', { class: 'btn', href: '#/members' }, S.common.back),
      ),
      m.anonymised ? notice('info', null, M.erased) : null,
      m.anonymised
        ? null
        : h(
            'section',
            { class: 'stack-s', 'aria-labelledby': 'giv-h' },
            sectionTitle(M.giving),
            notice('warn', null, M.givingLead),
            form.el,
            out,
            h('hr'),
            button(M.erase, { kind: 'danger', onclick: () => eraseDialog(id) }),
          ),
    ),
  };
}

function eraseDialog(id: number): void {
  openDialog(M.eraseTitle, (close) => {
    const f = buildForm({
      name: M.eraseTitle,
      submitLabel: M.erase,
      cancel: { label: S.common.cancel, onclick: close },
      fields: [
        { name: 'reason', label: M.eraseReason, kind: 'textarea', required: true, maxlength: 200 },
      ],
      onSubmit: async (v, key) => {
        await api.post(`/api/members/${id}/anonymise`, { reason: v.reason }, key);
        toast(M.erased);
        close();
        location.hash = '#/members';
      },
    });
    return [h('p', null, M.eraseBody), f.el];
  });
}
