import type { GiftRequestView } from '../../../server/domain/giftRequests.ts';
import { SCENARIOS } from '../../../server/gateway/simulator.ts';
import {
  PROVIDER_LABEL,
  SANDBOX_CHARGE_KES,
  MOCK_GATEWAY_CAP_KES,
  type ProviderId,
} from '../../../shared/gateway.ts';
import { parseMemberNo } from '../../../shared/memberNo.ts';
import { parseKes } from '../../../shared/money.ts';
import { addDays, formatDateLong, weekdayIndex } from '../../../shared/time.ts';
import { api, ApiError, keyFor } from '../lib/api.ts';
import { announce } from '../lib/announce.ts';
import { button, copyText, notice, pageHead } from '../lib/components.ts';
import { append, h, nextId, replace } from '../lib/dom.ts';
import { formatKes } from '../lib/format.ts';
import { S } from '../strings.ts';

const G = S.give;
const PENDING_KEY = 'sadaka-demo:gift';
/** About 1.5 s at first, then easing off. The last value repeats. */
const BACKOFF_MS = [1_500, 1_500, 2_000, 3_000, 4_000, 5_000];

interface Info {
  church: string;
  today: string;
  funds: { id: number; code: string; name: string; description: string; restricted: boolean }[];
  providers: ProviderId[];
  allowScenarios: boolean;
}

const remember = (id: string | null): void => {
  try {
    if (id) sessionStorage.setItem(PENDING_KEY, id);
    else sessionStorage.removeItem(PENDING_KEY);
  } catch {
    /* a blocked storage only means a reload does not resume the gift */
  }
};
const remembered = (): string | null => {
  try {
    return sessionStorage.getItem(PENDING_KEY);
  } catch {
    return null;
  }
};

/** The public giving page: amounts per fund, a prompt, and the honest "confirming" state until the gateway says succeeded. */
export async function givePage(): Promise<{ title: string; node: HTMLElement }> {
  const info = await api.get<Info>('/api/public/info');
  const stage = h('div', { class: 'stack', 'aria-live': 'polite' });
  const keys = new Map<string, string>();
  const root = h('div', { class: 'stack-l' });

  // ---- progress and result --------------------------------------------------------------------------------------
  function showProgress(first: GiftRequestView): void {
    let view = first;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const panel = h('div', { class: 'progress', role: 'group', 'aria-label': 'Gift progress' });
    const draw = (): void => {
      const done = view.status === 'succeeded';
      const bad =
        view.status === 'failed' || view.status === 'cancelled' || view.status === 'timed_out';
      const review = view.status === 'needs_review';
      const title = done
        ? view.isTest
          ? 'The test succeeded'
          : G.paid
        : review
          ? G.needsPerson
          : bad
            ? G.failed
            : view.status === 'creating'
              ? G.sendingTitle
              : G.confirming;
      replace(
        panel,
        h(
          'h3',
          null,
          !done && !bad && !review ? h('span', { class: 'pulse', 'aria-hidden': 'true' }) : null,
          !done && !bad && !review ? ' ' : '',
          title,
        ),
        h(
          'p',
          null,
          done && view.receiptNo
            ? view.isTest
              ? G.testLine(view.receiptNo)
              : G.paidLine(formatKes(view.chargedKes), view.receiptNo)
            : view.message,
        ),
        done && view.attributionNote ? h('p', null, view.attributionNote) : null,
        done && view.recordedLate ? h('p', { class: 'hint' }, S.receipt.recordedLate) : null,
        h(
          'p',
          { class: 'hint' },
          `${G.reference}: ${view.id} · ${PROVIDER_LABEL[view.provider]} · ${formatKes(view.chargedKes)}${view.phoneMasked ? ` · ${view.phoneMasked}` : ''}`,
        ),
        done
          ? h(
              'div',
              { class: 'cluster' },
              h('a', { class: 'btn btn--primary', href: `#/receipt/${view.id}` }, G.receipt),
              button(G.reminder, { onclick: () => reminder(info) }),
              button(G.giveAgain, { onclick: () => (remember(null), location.reload()) }),
            )
          : null,
        bad || review
          ? h(
              'div',
              { class: 'cluster' },
              button(G.tryAgain, {
                kind: 'primary',
                onclick: () => (remember(null), location.reload()),
              }),
            )
          : null,
      );
      announce(title);
      // The outcome is what the giver is waiting for: bring it into view whenever it changes to a final one.
      if (done || bad || review) panel.scrollIntoView({ block: 'center', behavior: 'auto' });
    };
    const settled = () =>
      ['succeeded', 'failed', 'cancelled', 'timed_out', 'needs_review', 'creating'].includes(
        view.status,
      );
    const tick = async (): Promise<void> => {
      if (!document.contains(panel)) return;
      if (document.hidden) {
        document.addEventListener('visibilitychange', () => void tick(), { once: true });
        return;
      }
      try {
        view = await api.get<GiftRequestView>(`/api/public/gifts/${view.id}`);
        draw();
      } catch (e) {
        const wait = e instanceof ApiError ? (e.retryAfterSeconds ?? 0) : 0;
        if (wait > 0) await new Promise((r) => setTimeout(r, wait * 1000));
      }
      // A timed-out prompt is watched a little longer: a late success moves it to "needs a person", never to recorded.
      if (view.status === 'timed_out' && Date.now() > view.expiresAt + 45_000) return;
      if (view.status !== 'timed_out' && settled()) return;
      attempt += 1;
      timer = setTimeout(() => void tick(), BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]);
    };
    replace(stage, panel);
    draw();
    panel.setAttribute('tabindex', '-1');
    panel.focus();
    if (!settled() || view.status === 'timed_out') timer = setTimeout(() => void tick(), 1_200);
    window.addEventListener('hashchange', () => timer && clearTimeout(timer), { once: true });
  }

  // ---- the form ----------------------------------------------------------------------------------------------------
  const ids = {
    phone: nextId('ph'),
    member: nextId('mem'),
    me: nextId('me'),
    scn: nextId('scn'),
    ack: nextId('ack'),
  };
  let provider: ProviderId = 'simulator';

  const lineBox = h('div', { class: 'stack' });
  interface Line {
    root: HTMLElement;
    fund: HTMLSelectElement;
    amount: HTMLInputElement;
    err: HTMLElement;
    note: HTMLElement;
  }
  const lines: Line[] = [];
  const totalEl = h('p', { class: 'total-line', 'aria-live': 'polite' });
  const addBtn = button(G.add, { small: true });

  const renumber = (): void => {
    lines.forEach((l, i) => {
      const n = i + 1;
      l.fund.setAttribute('aria-label', G.fundN(n));
      l.amount.setAttribute('aria-label', G.amountN(n));
      const rm = l.root.querySelector('button');
      if (rm) {
        rm.hidden = lines.length === 1;
        rm.setAttribute('aria-label', G.remove(n));
      }
    });
    addBtn.disabled = lines.length >= Math.min(6, info.funds.length);
  };
  const sumTotal = (): number => lines.reduce((s, l) => s + (parseKes(l.amount.value) ?? 0), 0);
  const refreshTotal = (): void => {
    totalEl.textContent = G.total(formatKes(sumTotal()));
  };
  const noteFor = (l: Line): void => {
    const f = info.funds.find((x) => String(x.id) === l.fund.value);
    l.note.textContent = f
      ? f.restricted
        ? `${G.restrictedNote(f.name)} ${f.description}`
        : f.description
      : '';
  };

  function addLine(initial?: { fundCode: string; amount: string }): void {
    const taken = new Set(lines.map((l) => l.fund.value));
    const fund = h(
      'select',
      { name: `fund${lines.length}`, onchange: () => noteFor(line) },
      ...info.funds.map((f) =>
        h('option', { value: String(f.id) }, f.restricted ? `${f.name} (${G.restricted})` : f.name),
      ),
    );
    const preferred = initial
      ? info.funds.find((f) => f.code === initial.fundCode)
      : info.funds.find((f) => !taken.has(String(f.id)));
    if (preferred) fund.value = String(preferred.id);
    const amount = h('input', {
      name: `amount${lines.length}`,
      type: 'text',
      inputmode: 'numeric',
      autocomplete: 'off',
      enterkeyhint: 'next',
      value: initial?.amount ?? '',
      oninput: refreshTotal,
    });
    const err = h('p', { class: 'field-error', hidden: true, role: 'alert' });
    const note = h('p', { class: 'hint' });
    const rm = button('Remove', {
      small: true,
      onclick: () => {
        lines.splice(lines.indexOf(line), 1);
        line.root.remove();
        renumber();
        refreshTotal();
        (lines[0]?.fund as HTMLElement | undefined)?.focus();
      },
    });
    const root = h(
      'div',
      { class: 'gift-line' },
      h('div', { class: 'field' }, h('label', null, 'Fund', fund)),
      h(
        'div',
        { class: 'field' },
        h(
          'label',
          null,
          'Amount',
          h('div', { class: 'input-prefix' }, h('span', { 'aria-hidden': 'true' }, 'KES'), amount),
        ),
      ),
      h('div', { class: 'gift-line-remove' }, rm),
      h('div', { class: 'gift-line-notes' }, note, err),
    );
    const line: Line = { root, fund, amount, err, note };
    lines.push(line);
    lineBox.append(root);
    noteFor(line);
    renumber();
    refreshTotal();
  }
  addBtn.addEventListener('click', () => {
    addLine();
    (lines.at(-1)?.fund as HTMLElement).focus();
  });
  addLine({ fundCode: 'TITHE', amount: '' });

  const phoneInput = h('input', {
    id: ids.phone,
    name: 'phone',
    type: 'tel',
    inputmode: 'tel',
    autocomplete: 'tel',
    enterkeyhint: 'go',
    'aria-describedby': `${ids.phone}-hint ${ids.phone}-err`,
  });
  const phoneErr = h('p', { id: `${ids.phone}-err`, class: 'field-error', hidden: true });
  const memberInput = h('input', {
    id: ids.member,
    name: 'member',
    type: 'text',
    inputmode: 'text',
    autocomplete: 'off',
    autocapitalize: 'characters',
    spellcheck: 'false',
    enterkeyhint: 'next',
    'aria-describedby': `${ids.member}-hint ${ids.member}-err`,
  });
  const memberErr = h('p', { id: `${ids.member}-err`, class: 'field-error', hidden: true });
  const recordToMe = h('input', { id: ids.me, type: 'checkbox', name: 'recordToMe' });
  const scenario = h(
    'select',
    { id: ids.scn, name: 'scenario' },
    ...SCENARIOS.map((s) => h('option', { value: s }, G.scenarios[s] ?? s)),
  );
  const scenarioBox = h(
    'div',
    { class: 'field' },
    h('label', { for: ids.scn }, G.outcome),
    h('p', { class: 'hint' }, G.outcomeHint),
    scenario,
  );
  const ack = h('input', { id: ids.ack, type: 'checkbox', 'aria-describedby': `${ids.ack}-err` });
  const ackErr = h('p', { class: 'field-error', hidden: true, id: `${ids.ack}-err` });
  const ackBox = h(
    'div',
    { class: 'stack-s', hidden: true },
    notice('warn', G.sandboxWarn, G.sandboxWarnBody),
    h('div', { class: 'check' }, ack, h('label', { for: ids.ack }, G.sandboxAck)),
    ackErr,
  );
  const sandboxNote = h('p', { class: 'hint', hidden: true });
  const summary = h('div', { 'aria-live': 'assertive' });
  const submit = button(G.send, { kind: 'primary', type: 'submit', block: true });

  const setErr = (el: HTMLElement, input: HTMLElement | null, msg: string | null) => {
    el.textContent = msg ?? '';
    el.hidden = msg === null;
    if (input) {
      if (msg) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }
  };
  const syncProvider = () => {
    ackBox.hidden = provider !== 'sandbox';
    scenarioBox.hidden = !info.allowScenarios || provider === 'sandbox';
    sandboxNote.hidden = provider !== 'sandbox';
    sandboxNote.textContent =
      provider === 'sandbox' ? G.sandboxCharge(formatKes(SANDBOX_CHARGE_KES)) : '';
  };
  const providerText: Record<ProviderId, [string, string]> = {
    simulator: [G.simulator, G.simulatorHint],
    gateway: [G.gateway, G.gatewayHint],
    sandbox: [G.sandbox, G.sandboxHint],
  };
  const radio = (p: ProviderId) =>
    h(
      'div',
      { class: 'check' },
      h('input', {
        type: 'radio',
        name: 'provider',
        value: p,
        id: `${ids.ack}-prov-${p}`,
        checked: p === 'simulator',
        onchange: () => ((provider = p), syncProvider()),
      }),
      h(
        'label',
        { for: `${ids.ack}-prov-${p}` },
        h('strong', null, providerText[p][0]),
        h('br'),
        h('span', { class: 'muted' }, providerText[p][1]),
      ),
    );
  const others = info.providers.filter((p) => p !== 'simulator');
  const providerBox = h(
    'fieldset',
    null,
    h('legend', null, G.how),
    info.providers.includes('simulator') ? radio('simulator') : null,
    others.length
      ? h('details', { class: 'fold' }, h('summary', null, G.more), ...others.map(radio))
      : null,
  );

  const form = h(
    'form',
    { class: 'form give-form', novalidate: true, 'aria-label': G.title },
    summary,
    h(
      'fieldset',
      null,
      h('legend', null, 'What to give'),
      lineBox,
      h('div', { class: 'cluster no-print' }, addBtn),
      totalEl,
    ),
    h(
      'div',
      { class: 'field' },
      h('label', { for: ids.phone }, G.phone),
      h('p', { class: 'hint', id: `${ids.phone}-hint` }, G.phoneHint),
      phoneInput,
      phoneErr,
    ),
    h(
      'div',
      { class: 'field' },
      h('label', { for: ids.member }, G.member, h('span', { class: 'muted' }, ' (optional)')),
      h('p', { class: 'hint', id: `${ids.member}-hint` }, G.memberHint),
      memberInput,
      memberErr,
    ),
    h(
      'div',
      { class: 'field' },
      h('div', { class: 'check' }, recordToMe, h('label', { for: ids.me }, G.recordToMe)),
      h('p', { class: 'hint' }, G.recordToMeHint),
    ),
    providerBox,
    sandboxNote,
    ackBox,
    info.allowScenarios ? scenarioBox : null,
    submit,
  );

  memberInput.addEventListener('blur', () => {
    const v = memberInput.value.trim();
    if (!v) return setErr(memberErr, memberInput, null);
    const p = parseMemberNo(v);
    setErr(
      memberErr,
      memberInput,
      p.ok ? null : p.reason === 'check' ? S.errors.memberNoCheck : S.errors.memberNo,
    );
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    replace(summary);
    let first: HTMLElement | null = null;
    let problems = 0;
    const body: { lines: { fundId: number; amountKes: number }[] } = { lines: [] };
    for (const l of lines) {
      const kes = parseKes(l.amount.value);
      setErr(l.err, l.amount, null);
      if (kes === null || kes < 1) {
        setErr(l.err, l.amount, S.errors.wholeShillings);
        first ??= l.amount;
        problems += 1;
      } else body.lines.push({ fundId: Number(l.fund.value), amountKes: kes });
    }
    if (new Set(lines.map((l) => l.fund.value)).size !== lines.length) {
      replace(
        summary,
        notice('bad', S.errors.fixCount(1), 'Each fund can appear once. Add the amounts together.'),
      );
      lines[0]?.fund.focus();
      return;
    }
    const total = sumTotal();
    if (provider === 'gateway' && total > MOCK_GATEWAY_CAP_KES) {
      replace(
        summary,
        notice(
          'bad',
          S.errors.fixCount(1),
          `The mock gateway takes up to ${formatKes(MOCK_GATEWAY_CAP_KES)} a gift. Give part now, or use the simulator.`,
        ),
      );
      return;
    }
    setErr(phoneErr, phoneInput, null);
    if (phoneInput.value.trim() === '') {
      setErr(phoneErr, phoneInput, S.errors.phone);
      first ??= phoneInput;
      problems += 1;
    }
    const mv = memberInput.value.trim();
    setErr(memberErr, memberInput, null);
    if (mv) {
      const p = parseMemberNo(mv);
      if (!p.ok) {
        setErr(
          memberErr,
          memberInput,
          p.reason === 'check' ? S.errors.memberNoCheck : S.errors.memberNo,
        );
        first ??= memberInput;
        problems += 1;
      }
    }
    ackErr.hidden = true;
    if (provider === 'sandbox' && !ack.checked) {
      ackErr.textContent = S.errors.tick;
      ackErr.hidden = false;
      first ??= ack;
      problems += 1;
    }
    if (problems > 0) {
      replace(summary, notice('bad', S.errors.fixCount(problems)));
      announce(S.errors.fixCount(problems));
      first?.focus();
      return;
    }
    submit.disabled = true;
    submit.textContent = G.sending;
    try {
      const payload = {
        lines: body.lines,
        phone: phoneInput.value,
        memberNo: mv,
        recordToMe: recordToMe.checked,
        provider,
        ...(info.allowScenarios && provider !== 'sandbox' ? { scenario: scenario.value } : {}),
        sandboxAcknowledged: provider === 'sandbox' && ack.checked,
      };
      // One key per distinct gift: a double tap or a retry after a lost answer cannot create a second prompt.
      const view = await api.post<GiftRequestView>(
        '/api/public/gifts',
        payload,
        keyFor(keys, 'gift', { ...payload, phone: '' }),
      );
      remember(view.id);
      form.hidden = true;
      showProgress(view);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (err instanceof ApiError && err.field === 'phone') {
        setErr(phoneErr, phoneInput, msg);
        phoneInput.focus();
      } else if (err instanceof ApiError && err.field === 'memberNo') {
        setErr(memberErr, memberInput, msg);
        memberInput.focus();
      } else {
        const n = notice('bad', G.failed, msg);
        n.setAttribute('tabindex', '-1');
        replace(summary, n);
        n.focus();
      }
      submit.disabled = false;
      submit.textContent = G.send;
    }
  });
  syncProvider();

  const pending = remembered();
  let resumed: GiftRequestView | null = null;
  if (pending) {
    try {
      resumed = await api.get<GiftRequestView>(`/api/public/gifts/${pending}`);
    } catch {
      remember(null);
    }
  }

  append(root, [
    pageHead(`${G.title} · ${info.church}`, G.lead),
    !navigator.onLine ? notice('warn', null, G.offline) : null,
    resumed ? notice('info', null, G.resumed) : null,
    stage,
    resumed ? null : form,
    h(
      'div',
      { class: 'stack-s' },
      h('p', { class: 'hint' }, G.noPressure),
      h('p', { class: 'hint' }, G.private),
      h('p', { class: 'hint' }, G.simulated),
    ),
  ]);
  if (resumed) showProgress(resumed);
  return { title: G.title, node: root };
}

function reminder(info: Info): void {
  const next = addDays(info.today, (7 - weekdayIndex(info.today) + 6) % 7 || 7);
  const text = G.reminderText(info.church, formatDateLong(next));
  const dlg = h('dialog', { 'aria-labelledby': 'rem-title' });
  const opener = document.activeElement as HTMLElement | null;
  const status = h('p', { role: 'status', class: 'hint' });
  dlg.append(
    h(
      'div',
      { class: 'dialog-body' },
      h('h2', { id: 'rem-title' }, G.reminderTitle),
      h('pre', { class: 'draft' }, text),
      h('p', { class: 'hint' }, G.reminderNote),
      status,
      h(
        'div',
        { class: 'dialog-actions' },
        button(G.copy, {
          onclick: async () =>
            (status.textContent = (await copyText(text))
              ? G.copied
              : 'Select the text and copy it.'),
        }),
        button(S.common.close, { kind: 'primary', onclick: () => dlg.close() }),
      ),
    ),
  );
  dlg.addEventListener('close', () => (dlg.remove(), opener?.focus?.()));
  document.body.append(dlg);
  dlg.showModal();
}
