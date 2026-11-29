import type { ExceptionView, ImportResult, ImportView } from '../../../server/domain/paybill.ts';
import { sampleStatement } from '../../../shared/sampleStatement.ts';
import { api, keyFor } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import {
  buildForm,
  button,
  dataTable,
  notice,
  openDialog,
  pageHead,
  sectionTitle,
} from '../lib/components.ts';
import { h, nextId, replace } from '../lib/dom.ts';
import { formatAmount, formatDate, formatDateTime, formatKes } from '../lib/format.ts';
import { refresh } from '../lib/router.ts';
import { S } from '../strings.ts';

const P = S.paybill;

export async function paybillPage() {
  const [{ imports, summary }, exceptions, info] = await Promise.all([
    api.get<{ imports: ImportView[]; summary: { open: number; openKes: number } }>('/api/imports'),
    api.get<ExceptionView[]>('/api/exceptions'),
    api.get<{ today: string; funds: { id: number; code: string; name: string }[] }>(
      '/api/public/info',
    ),
  ]);
  const keys = new Map<string, string>();
  const area = h('textarea', {
    id: nextId('csv'),
    name: 'text',
    rows: 8,
    spellcheck: 'false',
    autocomplete: 'off',
    class: 'mono',
  }) as HTMLTextAreaElement;
  const file = h('input', {
    type: 'file',
    accept: '.csv,text/csv,text/plain',
    id: nextId('file'),
    onchange: async () => {
      const f = (file as HTMLInputElement).files?.[0];
      if (f) {
        area.value = await f.text();
        fileName = f.name;
      }
    },
  }) as HTMLInputElement;
  let fileName = 'pasted statement';
  const out = h('div', { class: 'stack', 'aria-live': 'polite' });
  const submit = button(P.import, { kind: 'primary', type: 'submit' });
  const form = h(
    'form',
    { class: 'form', novalidate: true, 'aria-label': P.paste },
    h(
      'div',
      { class: 'field' },
      h('label', { for: area.id }, P.paste),
      h('p', { class: 'hint' }, P.pasteHint),
      area,
    ),
    h('div', { class: 'field' }, h('label', { for: file.id }, P.file), file),
    h(
      'div',
      { class: 'cluster' },
      submit,
      button(P.sample, {
        onclick: () => (
          (area.value = sampleStatement(info.today)),
          (fileName = 'sample-statement.csv'),
          area.focus()
        ),
      }),
    ),
    h('p', { class: 'hint' }, P.sampleNote),
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    if (area.value.trim() === '') {
      replace(out, notice('bad', P.paste, 'Paste a statement or choose a file first.'));
      area.focus();
      return;
    }
    submit.disabled = true;
    submit.textContent = P.importing;
    try {
      const body = { filename: fileName, text: area.value };
      const r = await api.post<ImportResult>('/api/imports', body, keyFor(keys, 'import', body));
      replace(
        out,
        notice(
          r.problems.length ? 'warn' : 'ok',
          P.result(r.applied, r.exceptions, r.duplicates),
          `${formatKes(r.appliedKes)} placed, ${formatKes(r.exceptionKes)} to check.`,
        ),
        r.problems.length
          ? h(
              'section',
              { class: 'stack-s' },
              h('h3', null, P.problems),
              h(
                'ul',
                { class: 'steps' },
                ...r.problems.map((p) => h('li', null, P.problemLine(p.line, p.message))),
              ),
            )
          : null,
      );
      toast(P.result(r.applied, r.exceptions, r.duplicates));
      setTimeout(refresh, 900);
    } catch (err) {
      replace(
        out,
        notice('bad', S.errors.notSaved, err instanceof Error ? err.message : String(err)),
      );
    } finally {
      submit.disabled = false;
      submit.textContent = P.import;
    }
  });

  const open = exceptions.filter((x) => x.status === 'open');
  const fundName = (id: number | null) => info.funds.find((f) => f.id === id)?.name ?? null;
  const exTable =
    open.length === 0
      ? notice('ok', P.noExceptions, P.noExceptionsHint)
      : dataTable({
          caption: P.exceptions,
          hideCaption: true,
          wide: true,
          columns: [
            {
              label: P.colReceipt,
              rowHeader: true,
              cell: (x: ExceptionView) =>
                h('span', { class: 'mono' }, x.mpesaReceipt ?? 'Gift by prompt'),
            },
            { label: P.colDate, cell: (x) => formatDate(x.paidOn) },
            { label: P.colAmount, num: true, cell: (x) => formatAmount(x.amountKes) },
            {
              label: P.colAccount,
              cell: (x) => (x.kind === 'gateway_review' ? P.gatewayReview : x.accountText || '—'),
            },
            { label: P.colWhy, cell: (x) => x.why },
            {
              label: P.colSuggestion,
              cell: (x) =>
                x.suggestion
                  ? [
                      x.suggestion.reason,
                      fundName(x.suggestion.fundId) ? `Fund: ${fundName(x.suggestion.fundId)}` : '',
                      x.suggestion.memberNo ? `Member: ${x.suggestion.memberNo}` : '',
                    ]
                      .filter(Boolean)
                      .join(' ')
                  : P.none,
            },
            {
              label: P.colAction,
              cell: (x) =>
                h(
                  'div',
                  { class: 'cluster' },
                  button(x.kind === 'gateway_review' ? P.gatewayApply : P.place, {
                    small: true,
                    kind: 'primary',
                    onclick: () => placeDialog(x),
                  }),
                  button(P.dismiss, { small: true, onclick: () => dismissDialog(x) }),
                ),
            },
          ],
          rows: open,
        });

  function placeDialog(x: ExceptionView): void {
    const review = x.kind === 'gateway_review';
    openDialog(P.placeTitle, (close) => {
      const f = buildForm({
        name: P.placeTitle,
        submitLabel: review ? P.gatewayApply : P.place,
        cancel: { label: S.common.cancel, onclick: close },
        fields: [
          ...(review
            ? []
            : [
                {
                  name: 'fundId',
                  label: P.placeFund,
                  kind: 'select' as const,
                  required: true,
                  value: String(x.suggestion?.fundId ?? info.funds[0]?.id ?? ''),
                  options: info.funds.map((fd) => ({ value: String(fd.id), label: fd.name })),
                },
                {
                  name: 'memberNo',
                  label: P.placeMember,
                  hint: P.placeMemberHint,
                  value: x.suggestion?.memberNo ?? '',
                  autocomplete: 'off',
                },
              ]),
          {
            name: 'note',
            label: P.note,
            kind: 'textarea' as const,
            required: true,
            hint: P.noteHint,
            maxlength: 300,
          },
        ],
        onSubmit: async (v, key) => {
          await api.post(
            `/api/exceptions/${x.id}/resolve`,
            {
              action: 'apply',
              fundId: Number(v.fundId ?? 0) || 1,
              memberNo: v.memberNo || null,
              note: v.note,
            },
            key,
          );
          toast(`${formatKes(x.amountKes)} placed.`);
          close();
          refresh();
        },
      });
      return [
        h(
          'p',
          null,
          `${formatKes(x.amountKes)} paid on ${formatDate(x.paidOn)}. ${review ? P.gatewayLead : x.why}`,
        ),
        f.el,
      ];
    });
  }
  function dismissDialog(x: ExceptionView): void {
    openDialog(P.dismissTitle, (close) => {
      const f = buildForm({
        name: P.dismissTitle,
        submitLabel: P.dismiss,
        cancel: { label: S.common.cancel, onclick: close },
        fields: [
          {
            name: 'note',
            label: P.note,
            kind: 'textarea',
            required: true,
            hint: P.noteHint,
            maxlength: 300,
          },
        ],
        onSubmit: async (v, key) => {
          await api.post(
            `/api/exceptions/${x.id}/resolve`,
            { action: 'dismiss', note: v.note },
            key,
          );
          toast('Set aside.');
          close();
          refresh();
        },
      });
      return [h('p', null, P.dismissLead), f.el];
    });
  }

  return {
    title: P.title,
    node: h(
      'div',
      { class: 'stack-l' },
      pageHead(P.title, P.lead),
      form,
      out,
      h(
        'section',
        { class: 'stack-s', 'aria-labelledby': 'ex-h' },
        sectionTitle(P.exceptions),
        h('p', { class: 'muted' }, P.exceptionsLead),
        summary.open > 0
          ? h('p', null, h('strong', null, P.unplaced(summary.open, formatKes(summary.openKes))))
          : null,
        exTable,
      ),
      imports.length
        ? h(
            'section',
            { class: 'stack-s' },
            sectionTitle(P.history),
            dataTable({
              caption: P.history,
              hideCaption: true,
              compact: true,
              columns: [
                { label: P.historyCols.file, rowHeader: true, cell: (i: ImportView) => i.filename },
                { label: P.historyCols.when, cell: (i) => formatDateTime(i.importedAt) },
                { label: P.historyCols.lines, num: true, cell: (i) => String(i.lines) },
                { label: P.historyCols.placed, num: true, cell: (i) => String(i.applied) },
                { label: P.historyCols.checks, num: true, cell: (i) => String(i.exceptions) },
                { label: P.historyCols.dups, num: true, cell: (i) => String(i.duplicates) },
              ],
              rows: imports,
            }),
          )
        : null,
    ),
  };
}
