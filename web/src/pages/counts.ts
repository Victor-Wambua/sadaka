import type { CountDetail, CountSummary } from '../../../server/domain/counts.ts';
import { parseMemberNo } from '../../../shared/memberNo.ts';
import { parseKes } from '../../../shared/money.ts';
import { api, ApiError, keyFor } from '../lib/api.ts';
import { announce, toast } from '../lib/announce.ts';
import {
  button,
  dataTable,
  empty,
  notice,
  pageHead,
  sectionTitle,
  status,
} from '../lib/components.ts';
import { append, h, nextId, replace } from '../lib/dom.ts';
import { formatAmount, formatDate, formatDateTime, formatKes } from '../lib/format.ts';
import { refresh } from '../lib/router.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings.ts';

const C = S.counts;
const KIND = {
  awaiting_first: 'info',
  awaiting_second: 'info',
  disagree: 'warn',
  stuck: 'bad',
  agreed: 'ok',
  signed: 'ok',
} as const;

export async function countsPage() {
  const { counts, suggestions } = await api.get<{
    counts: CountSummary[];
    suggestions: { serviceId: number; name: string; date: string; counted: boolean }[];
  }>('/api/counts');
  const role = current()?.user.role;
  const canStart = role === 'counter' || role === 'treasurer';
  const starts = suggestions
    .filter((s) => !s.counted)
    .map((s) =>
      button(C.startFor(s.name, formatDate(s.date)), {
        kind: 'primary',
        onclick: async (e) => {
          const btn = e.currentTarget as HTMLButtonElement;
          btn.disabled = true;
          try {
            const r = await api.post<{ id: number }>('/api/counts', {
              serviceId: s.serviceId,
              serviceDate: s.date,
            });
            location.hash = `#/count/${r.id}`;
          } catch (err) {
            toast(err instanceof Error ? err.message : S.errors.notSaved);
            btn.disabled = false;
          }
        },
      }),
    );
  const countTable = (rows: CountSummary[]) =>
    dataTable({
      caption: C.title,
      hideCaption: true,
      columns: [
        {
          label: C.colService,
          rowHeader: true,
          cell: (c: CountSummary) => `${c.serviceName}, ${formatDate(c.serviceDate)}`,
        },
        { label: C.colStatus, cell: (c) => status(KIND[c.status], C.status[c.status] ?? c.status) },
        {
          label: C.colYou,
          cell: (c) =>
            c.youSigned
              ? C.you.signed
              : c.youEntered
                ? C.you.entered
                : role === 'counter' && c.status !== 'signed' && c.status !== 'stuck'
                  ? C.you.todo
                  : '—',
        },
        {
          label: C.colTotal,
          num: true,
          cell: (c) => (c.totalKes === null ? '—' : formatAmount(c.totalKes)),
        },
        {
          label: '',
          cell: (c) => h('a', { class: 'btn btn--small', href: `#/count/${c.id}` }, C.open),
        },
      ],
      rows,
    });
  // Anything still to do, and the latest few, are shown; older signed counts are folded away.
  const recent = counts.filter((c, i) => i < 5 || (c.status !== 'signed' && c.status !== 'stuck'));
  const older = counts.filter((c) => !recent.includes(c));
  const table =
    counts.length === 0
      ? empty(C.none, C.noneHint)
      : h(
          'div',
          { class: 'stack' },
          countTable(recent),
          older.length
            ? h(
                'details',
                { class: 'fold' },
                h('summary', null, C.earlier(older.length)),
                countTable(older),
              )
            : null,
        );
  return {
    title: C.title,
    node: h(
      'div',
      { class: 'stack-l' },
      pageHead(C.title, C.lead),
      canStart && starts.length ? h('section', { class: 'stack-s' }, ...starts) : null,
      table,
    ),
  };
}

interface Row {
  root: HTMLElement;
  member: HTMLInputElement;
  fund: HTMLSelectElement;
  amount: HTMLInputElement;
  err: HTMLElement;
}

export async function countPage(id: number) {
  const [d, funds] = await Promise.all([
    api.get<CountDetail>(`/api/counts/${id}`),
    api.get<{ funds: { id: number; name: string }[] }>('/api/public/info').then((i) => i.funds),
  ]);
  const keys = new Map<string, string>();
  const root = h('div', { class: 'stack-l' });

  const statusKind = KIND[d.status];
  const head = h(
    'div',
    { class: 'stack-s' },
    h('p', null, status(statusKind, C.status[d.status] ?? d.status), ` · ${C.round(d.round)}`),
    notice(d.status === 'stuck' ? 'bad' : d.status === 'signed' ? 'ok' : 'info', null, d.message),
    d.status === 'agreed' && d.signedByNames.length
      ? h('p', null, C.signed(d.signedByNames.join(' and ')), ' Waiting for the other counter.')
      : null,
  );

  // ---- the counter's own entry form -----------------------------------------------------------------------------
  const entryForm = d.canSubmit ? buildEntry() : null;
  function buildEntry(): HTMLElement {
    const looseInputs = funds.map((f) => ({
      fund: f,
      input: h('input', {
        name: `loose-${f.id}`,
        type: 'text',
        inputmode: 'numeric',
        autocomplete: 'off',
        'aria-label': `${C.loose}: ${f.name}`,
        enterkeyhint: 'next',
      }) as HTMLInputElement,
    }));
    const rows: Row[] = [];
    const rowBox = h('div', { class: 'stack' });
    const summary = h('div', { 'aria-live': 'assertive' });
    const totalEl = h('p', { class: 'total-line', 'aria-live': 'polite' });
    const sum = (): number =>
      looseInputs.reduce((s, l) => s + (parseKes(l.input.value) ?? 0), 0) +
      rows.reduce((s, r) => s + (parseKes(r.amount.value) ?? 0), 0);
    const refreshTotal = () => (totalEl.textContent = C.totalLine(formatKes(sum())));
    looseInputs.forEach((l) => l.input.addEventListener('input', refreshTotal));
    const addRow = () => {
      const n = rows.length + 1;
      const member = h('input', {
        type: 'text',
        autocomplete: 'off',
        autocapitalize: 'characters',
        spellcheck: 'false',
        'aria-label': `${C.envelopeRow(n)}: ${C.memberNo}`,
        enterkeyhint: 'next',
      }) as HTMLInputElement;
      const fund = h(
        'select',
        { 'aria-label': `${C.envelopeRow(n)}: ${C.fund}` },
        ...funds.map((f) => h('option', { value: String(f.id) }, f.name)),
      ) as HTMLSelectElement;
      const amount = h('input', {
        type: 'text',
        inputmode: 'numeric',
        autocomplete: 'off',
        'aria-label': `${C.envelopeRow(n)}: ${C.amount}`,
        oninput: refreshTotal,
        enterkeyhint: 'next',
      }) as HTMLInputElement;
      const err = h('p', { class: 'field-error', hidden: true, role: 'alert' });
      const rm = button('Remove', {
        small: true,
        ariaLabel: C.removeRow(n),
        onclick: () => (rows.splice(rows.indexOf(row), 1), row.root.remove(), refreshTotal()),
      });
      const rowRoot = h(
        'div',
        { class: 'gift-line envelope' },
        h('div', { class: 'field' }, h('label', null, C.memberNo, member)),
        h('div', { class: 'field' }, h('label', null, C.fund, fund)),
        h(
          'div',
          { class: 'field' },
          h(
            'label',
            null,
            C.amount,
            h(
              'div',
              { class: 'input-prefix' },
              h('span', { 'aria-hidden': 'true' }, 'KES'),
              amount,
            ),
          ),
        ),
        h('div', { class: 'gift-line-remove' }, rm),
        h('div', { class: 'gift-line-notes' }, err),
      );
      const row: Row = { root: rowRoot, member, fund, amount, err };
      rows.push(row);
      rowBox.append(rowRoot);
      member.focus();
    };
    const note = h('textarea', {
      name: 'note',
      rows: 2,
      maxlength: 1000,
      id: nextId('n'),
    }) as HTMLTextAreaElement;
    const submit = button(C.submit, { kind: 'primary', type: 'submit', block: true });
    const form = h(
      'form',
      { class: 'form', novalidate: true, 'aria-label': C.yourCount },
      summary,
      h(
        'fieldset',
        null,
        h('legend', null, C.loose),
        h('p', { class: 'hint' }, C.looseHint),
        ...looseInputs.map((l) =>
          h(
            'div',
            { class: 'field' },
            h(
              'label',
              null,
              l.fund.name,
              h(
                'div',
                { class: 'input-prefix' },
                h('span', { 'aria-hidden': 'true' }, 'KES'),
                l.input,
              ),
            ),
          ),
        ),
      ),
      h(
        'fieldset',
        null,
        h('legend', null, C.envelopes),
        h('p', { class: 'hint' }, C.envelopesHint),
        rowBox,
        h(
          'div',
          { class: 'cluster no-print' },
          button(C.addEnvelope, { small: true, onclick: addRow }),
        ),
      ),
      totalEl,
      h('div', { class: 'field' }, h('label', { for: note.id }, C.note), note),
      submit,
    );
    refreshTotal();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      replace(summary);
      let first: HTMLElement | null = null;
      let problems = 0;
      const lines: { fundId: number; memberId: number | null; amountKes: number }[] = [];
      for (const l of looseInputs) {
        const v = l.input.value.trim();
        if (v === '') continue;
        const kes = parseKes(v);
        l.input.removeAttribute('aria-invalid');
        if (kes === null || kes < 1) {
          l.input.setAttribute('aria-invalid', 'true');
          first ??= l.input;
          problems += 1;
        } else lines.push({ fundId: l.fund.id, memberId: null, amountKes: kes });
      }
      for (const r of rows) {
        r.err.hidden = true;
        r.member.removeAttribute('aria-invalid');
        r.amount.removeAttribute('aria-invalid');
        const p = parseMemberNo(r.member.value);
        const kes = parseKes(r.amount.value);
        if (!p.ok) {
          r.member.setAttribute('aria-invalid', 'true');
          r.err.textContent = p.reason === 'check' ? S.errors.memberNoCheck : S.errors.memberNo;
          r.err.hidden = false;
          first ??= r.member;
          problems += 1;
        } else if (kes === null || kes < 1) {
          r.amount.setAttribute('aria-invalid', 'true');
          r.err.textContent = S.errors.wholeShillings;
          r.err.hidden = false;
          first ??= r.amount;
          problems += 1;
        } else lines.push({ fundId: Number(r.fund.value), memberId: p.serial, amountKes: kes });
      }
      if (problems === 0 && lines.length === 0) {
        replace(summary, notice('bad', C.needAmount));
        looseInputs[0]?.input.focus();
        return;
      }
      if (problems > 0) {
        replace(summary, notice('bad', S.errors.fixCount(problems)));
        announce(S.errors.fixCount(problems));
        first?.focus();
        return;
      }
      submit.disabled = true;
      submit.textContent = S.common.saving;
      try {
        const body = { lines, ...(note.value.trim() ? { note: note.value.trim() } : {}) };
        await api.post(`/api/counts/${id}/entries`, body, keyFor(keys, 'entry', body));
        toast(C.submitted);
        refresh();
      } catch (err) {
        const n = notice(
          'bad',
          S.errors.notSaved,
          err instanceof Error ? err.message : String(err),
        );
        n.setAttribute('tabindex', '-1');
        replace(summary, n);
        n.focus();
        submit.disabled = false;
        submit.textContent = C.submit;
      }
    });
    return h(
      'section',
      { class: 'stack-s', 'aria-labelledby': 'yours-h' },
      h('h2', { id: 'yours-h' }, C.yourCount),
      h('p', { class: 'muted' }, C.yourCountLead),
      form,
    );
  }

  // ---- signing ---------------------------------------------------------------------------------------------------
  const signBox = d.canSign
    ? h(
        'section',
        { class: 'stack-s', 'aria-labelledby': 'sign-h' },
        h('h2', { id: 'sign-h' }, C.sign),
        h('p', { class: 'muted' }, C.signLead),
        button(C.sign, {
          kind: 'primary',
          onclick: async (e) => {
            const btn = e.currentTarget as HTMLButtonElement;
            btn.disabled = true;
            try {
              await api.post(`/api/counts/${id}/sign`, {});
              refresh();
            } catch (err) {
              toast(err instanceof Error ? err.message : S.errors.notSaved);
              btn.disabled = false;
            }
          },
        }),
      )
    : null;

  // ---- what has been entered, the difference, the notes ---------------------------------------------------------
  const entries = d.entries.length
    ? h(
        'section',
        { class: 'stack', 'aria-labelledby': 'entries-h' },
        sectionTitle(C.entries),
        ...d.entries.map((e) =>
          h(
            'div',
            { class: 'stack-s' },
            h('h3', null, C.entryTitle(e.counterName, e.round, e.yours)),
            dataTable({
              caption: C.entryTitle(e.counterName, e.round, e.yours),
              hideCaption: true,
              compact: true,
              columns: [
                {
                  label: C.fund,
                  rowHeader: true,
                  cell: (l: CountDetail['entries'][number]['lines'][number]) => l.fundName,
                },
                ...(e.lines.some((l) => l.memberNo !== undefined)
                  ? [
                      {
                        label: C.memberNo,
                        cell: (l: CountDetail['entries'][number]['lines'][number]) =>
                          l.memberNo ?? 'Loose offering',
                      },
                    ]
                  : []),
                { label: `${C.amount} (KES)`, num: true, cell: (l) => formatAmount(l.amountKes) },
              ],
              rows: e.lines,
              footer: [
                h(
                  'tr',
                  null,
                  h('th', { scope: 'row' }, 'Total'),
                  ...(e.lines.some((l) => l.memberNo !== undefined) ? [h('td')] : []),
                  h('td', { class: 'num' }, formatAmount(e.totalKes)),
                ),
              ],
            }),
          ),
        ),
      )
    : d.status === 'awaiting_first' || d.status === 'awaiting_second'
      ? h('p', { class: 'muted' }, C.noEntries)
      : null;
  const diff =
    d.comparison && !d.comparison.agree
      ? h(
          'section',
          { class: 'stack-s', 'aria-labelledby': 'diff-h' },
          sectionTitle(C.differences),
          dataTable({
            caption: C.differences,
            hideCaption: true,
            compact: true,
            columns: [
              {
                label: C.fund,
                rowHeader: true,
                cell: (r: NonNullable<CountDetail['comparison']>['differences'][number]) =>
                  r.fundName,
              },
              ...(d.comparison.differences.some((r) => r.memberNo !== undefined)
                ? [
                    {
                      label: C.memberNo,
                      cell: (r: NonNullable<CountDetail['comparison']>['differences'][number]) =>
                        r.memberNo ?? 'Loose',
                    },
                  ]
                : []),
              { label: C.colA, num: true, cell: (r) => formatAmount(r.a) },
              { label: C.colB, num: true, cell: (r) => formatAmount(r.b) },
              {
                label: C.colDiff,
                num: true,
                cell: (r) =>
                  r.delta > 0 ? `+${formatAmount(r.delta)}` : `-${formatAmount(Math.abs(r.delta))}`,
              },
            ],
            rows: d.comparison.differences,
          }),
        )
      : null;
  const notes = d.notes.length
    ? h(
        'section',
        { class: 'stack-s', 'aria-labelledby': 'notes-h' },
        sectionTitle(C.notes),
        h(
          'ul',
          { class: 'steps' },
          ...d.notes.map((n) =>
            h('li', null, `${C.round(n.round)}, ${formatDateTime(n.at)}: ${n.note}`),
          ),
        ),
      )
    : null;
  const posted = d.posted
    ? h(
        'section',
        { class: 'stack-s', 'aria-labelledby': 'posted-h' },
        sectionTitle(C.posted),
        h(
          'p',
          null,
          C.postedTotal(formatKes(d.posted.totalKes)),
          d.signedByNames.length ? ` ${C.signed(d.signedByNames.join(' and '))}` : '',
        ),
        dataTable({
          caption: C.posted,
          hideCaption: true,
          compact: true,
          columns: [
            {
              label: C.fund,
              rowHeader: true,
              cell: (f: { fundName: string; amountKes: number }) => f.fundName,
            },
            { label: `${C.amount} (KES)`, num: true, cell: (f) => formatAmount(f.amountKes) },
          ],
          rows: d.posted.byFund,
        }),
      )
    : null;
  const addNote =
    current()?.user.role === 'counter' && d.status !== 'signed' && !entryForm ? noteForm() : null;
  function noteForm(): HTMLElement {
    const ta = h('textarea', { rows: 2, maxlength: 1000, id: nextId('cn') }) as HTMLTextAreaElement;
    const msg = h('p', { role: 'status', class: 'hint' });
    return h(
      'form',
      {
        class: 'form',
        novalidate: true,
        'aria-label': C.addNote,
        onsubmit: async (e: Event) => {
          e.preventDefault();
          try {
            await api.post(`/api/counts/${id}/notes`, { note: ta.value });
            ta.value = '';
            msg.textContent = C.noteSaved;
            refresh();
          } catch (err) {
            msg.textContent = err instanceof ApiError ? err.message : S.errors.notSaved;
          }
        },
      },
      h('div', { class: 'field' }, h('label', { for: ta.id }, C.addNote), ta),
      h('div', { class: 'cluster' }, button(S.common.save, { type: 'submit' }), msg),
    );
  }

  append(root, [
    pageHead(
      C.detail(d.serviceName, formatDate(d.serviceDate)),
      undefined,
      h('a', { class: 'btn', href: '#/counts' }, S.common.back),
    ),
    head,
    entryForm,
    signBox,
    diff,
    entries,
    posted,
    notes,
    addNote,
  ]);
  return { title: C.detail(d.serviceName, formatDate(d.serviceDate)), node: root };
}
