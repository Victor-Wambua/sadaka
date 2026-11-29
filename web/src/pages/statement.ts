import type { Statement } from '../../../server/domain/statements.ts';
import { nairobiDate } from '../../../shared/time.ts';
import { api } from '../lib/api.ts';
import { buildForm, button, notice, pageHead } from '../lib/components.ts';
import { h, replace } from '../lib/dom.ts';
import { S } from '../strings.ts';
import { statementSheet } from './documents.ts';
import { parseMemberNo } from '../../../shared/memberNo.ts';

const T = S.statementPage;

/** A member asks for their own statement: member number plus the phone on file. */
export function statementPage(): { title: string; node: HTMLElement } {
  const year = Number(nairobiDate(Date.now()).slice(0, 4));
  const out = h('div', { class: 'stack', 'aria-live': 'polite' });
  const form = buildForm({
    name: T.title,
    submitLabel: T.submit,
    fields: [
      {
        name: 'memberNo',
        label: T.memberNo,
        required: true,
        autocomplete: 'off',
        hint: 'Like M-0042-2, from your giving slip.',
        validate: (v) => {
          const p = parseMemberNo(v);
          return p.ok ? null : p.reason === 'check' ? S.errors.memberNoCheck : S.errors.memberNo;
        },
        enterkeyhint: 'next',
      },
      {
        name: 'phone',
        label: T.phone,
        kind: 'tel',
        required: true,
        autocomplete: 'tel',
        hint: 'The number you gave the church, like 0712 345 678.',
        enterkeyhint: 'next',
      },
      {
        name: 'year',
        label: T.year,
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
      const st = await api.post<Statement>('/api/public/statement', {
        memberNo: v.memberNo,
        phone: v.phone,
        year: Number(v.year),
      });
      form.el.hidden = true;
      replace(
        out,
        h(
          'div',
          { class: 'cluster no-print' },
          button(T.print, { kind: 'primary', onclick: () => window.print() }),
          button(T.download, { onclick: () => download(st) }),
          button(T.another, {
            onclick: () => (
              (form.el.hidden = false),
              replace(out),
              form.field('memberNo').input.focus()
            ),
          }),
        ),
        statementSheet(st),
        h('p', { class: 'hint no-print' }, T.consent),
      );
      const heading = out.querySelector('h2') as HTMLElement | null;
      heading?.setAttribute('tabindex', '-1');
      heading?.focus();
    },
  });
  return {
    title: T.title,
    node: h(
      'div',
      { class: 'stack-l' },
      pageHead(T.title, T.lead),
      notice('info', null, T.privacy),
      form.el,
      out,
    ),
  };
}

/** The statement as a file the member keeps, made in the page: nothing is sent anywhere. */
function download(st: Statement): void {
  const blob = new Blob([JSON.stringify(st, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: `giving-statement-${st.year}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
