import type { FundView } from '../../../server/domain/setup.ts';
import { CATEGORY_LABEL, EXPENSE_CATEGORIES } from '../../../shared/accounts.ts';
import { ROLES } from '../../../shared/permissions.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import { buildForm, dataTable, pageHead, sectionTitle, status } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { refresh } from '../lib/router.ts';
import { S } from '../strings.ts';

const T = S.setup;

export async function setupPage() {
  const d = await api.get<{
    church: { name: string; place: string; retentionYears: number };
    funds: FundView[];
    serviceDays: { id: number; name: string; weekday: number }[];
    users: {
      id: number;
      username: string;
      name: string;
      role: keyof typeof S.roles;
      active: number;
    }[];
  }>('/api/setup');
  const church = buildForm({
    name: T.church,
    submitLabel: T.save,
    fields: [
      { name: 'name', label: T.name, required: true, value: d.church.name, maxlength: 80 },
      { name: 'place', label: T.place, value: d.church.place, maxlength: 80 },
      {
        name: 'retentionYears',
        label: T.retention,
        kind: 'int',
        required: true,
        value: d.church.retentionYears,
        min: 1,
        max: 30,
        hint: T.retentionHint,
      },
    ],
    onSubmit: async (v) => {
      await api.put('/api/church', {
        name: v.name,
        place: v.place,
        retentionYears: Number(v.retentionYears),
      });
      toast(T.saved);
    },
  });
  const purposes = EXPENSE_CATEGORIES.map((c) => ({
    c,
    box: h('input', { type: 'checkbox', value: c, id: `cat-${c}` }) as HTMLInputElement,
  }));
  const purposeBox = h(
    'fieldset',
    { hidden: true },
    h('legend', null, T.purposes),
    ...purposes.map(({ c, box }) =>
      h('div', { class: 'check' }, box, h('label', { for: `cat-${c}` }, CATEGORY_LABEL[c])),
    ),
  );
  const fund = buildForm({
    name: T.addFund,
    submitLabel: T.addFundSubmit,
    extra: purposeBox,
    fields: [
      {
        name: 'code',
        label: T.code,
        required: true,
        hint: T.codeHint,
        maxlength: 12,
        autocomplete: 'off',
      },
      { name: 'name', label: T.fundName, required: true, maxlength: 60 },
      { name: 'description', label: T.fundDesc, maxlength: 200 },
      { name: 'restricted', label: T.restricted, kind: 'checkbox', hint: T.restrictedHint },
    ],
    onSubmit: async (v, key) => {
      await api.post(
        '/api/funds',
        {
          code: v.code,
          name: v.name,
          description: v.description ?? '',
          restricted: v.restricted === 'true',
          allowedCategories: purposes.filter((p) => p.box.checked).map((p) => p.c),
        },
        key,
      );
      toast(T.fundAdded);
      refresh();
    },
  });
  fund
    .field('restricted')
    .input.addEventListener(
      'change',
      () => (purposeBox.hidden = !(fund.field('restricted').input as HTMLInputElement).checked),
    );
  const service = buildForm({
    name: T.addService,
    submitLabel: T.addServiceSubmit,
    fields: [
      { name: 'name', label: T.serviceName, required: true, maxlength: 60 },
      {
        name: 'weekday',
        label: T.weekday,
        kind: 'select',
        required: true,
        value: '0',
        options: T.days.map((d, i) => ({ value: String(i), label: d })),
      },
    ],
    onSubmit: async (v, key) => {
      await api.post('/api/service-days', { name: v.name, weekday: Number(v.weekday) }, key);
      toast('Service added.');
      refresh();
    },
  });
  const user = buildForm({
    name: T.addUser,
    submitLabel: T.addUserSubmit,
    fields: [
      { name: 'username', label: T.username, required: true, maxlength: 40, autocomplete: 'off' },
      { name: 'name', label: T.userName, required: true, maxlength: 60 },
      {
        name: 'role',
        label: T.role,
        kind: 'select',
        required: true,
        value: 'counter',
        options: ROLES.map((r) => ({ value: r, label: S.roles[r] })),
      },
      {
        name: 'pin',
        label: T.pin,
        kind: 'password',
        required: true,
        hint: T.pinHint,
        inputmode: 'numeric',
        maxlength: 12,
        autocomplete: 'new-password',
      },
    ],
    onSubmit: async (v, key) => {
      await api.post(
        '/api/users',
        { username: v.username, name: v.name, role: v.role, pin: v.pin },
        key,
      );
      toast(T.userAdded);
      refresh();
    },
  });
  return {
    title: T.title,
    node: h(
      'div',
      { class: 'stack-l' },
      pageHead(T.title, T.lead),
      h('section', { class: 'stack-s' }, sectionTitle(T.church), church.el),
      h(
        'section',
        { class: 'stack' },
        sectionTitle(T.funds),
        dataTable({
          caption: T.funds,
          hideCaption: true,
          compact: true,
          columns: [
            {
              label: T.colCode,
              rowHeader: true,
              cell: (f: FundView) => h('span', { class: 'mono' }, f.code),
            },
            { label: T.colName, cell: (f) => f.name },
            {
              label: T.colKind,
              cell: (f) =>
                status(
                  f.restricted ? 'warn' : 'info',
                  f.restricted ? S.overview.restricted : S.overview.unrestricted,
                ),
            },
          ],
          rows: d.funds,
        }),
        h('h3', null, T.addFund),
        fund.el,
      ),
      h(
        'section',
        { class: 'stack' },
        sectionTitle(T.services),
        h(
          'ul',
          null,
          ...d.serviceDays.map((s) => h('li', null, `${s.name}, ${T.days[s.weekday]}`)),
        ),
        h('h3', null, T.addService),
        service.el,
      ),
      h(
        'section',
        { class: 'stack' },
        sectionTitle(T.staff),
        dataTable({
          caption: T.staff,
          hideCaption: true,
          compact: true,
          columns: [
            {
              label: T.colUser,
              rowHeader: true,
              cell: (u: (typeof d.users)[number]) => h('span', { class: 'mono' }, u.username),
            },
            { label: T.colName, cell: (u) => u.name },
            { label: T.colRole, cell: (u) => S.roles[u.role] },
          ],
          rows: d.users,
        }),
        h('h3', null, T.addUser),
        user.el,
      ),
    ),
  };
}
