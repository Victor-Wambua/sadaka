import { can, type Permission, type Role } from '../../shared/permissions.ts';
import type { Demo } from './runtime/runtime.ts';
import { S } from './strings.ts';
import { announce, mountLive } from './lib/announce.ts';
import { button, confirmDialog } from './lib/components.ts';
import { h } from './lib/dom.ts';
import { current, signOut } from './lib/session.ts';

interface NavItem {
  href: string;
  label: string;
  /** The permission that decides whether this item is shown. The server checks the same permission on every request. */
  needs?: Permission;
  /** Shown in the phone bottom bar. The rest sit under More. */
  primary?: boolean;
  match?: (path: string) => boolean;
}

const is =
  (...prefixes: string[]) =>
  (p: string) =>
    prefixes.some((x) => p === x || p.startsWith(`${x}/`));

/** Staff navigation by role. Phones get at most five items; the rest are reached from More. */
const NAV: Record<Role, NavItem[]> = {
  treasurer: [
    { href: '/staff', label: S.nav.overview, primary: true, match: (p) => p === '/staff' },
    { href: '/counts', label: S.nav.counts, primary: true, match: is('/counts', '/count') },
    { href: '/paybill', label: S.nav.paybill, primary: true, match: is('/paybill') },
    { href: '/funds', label: S.nav.funds, primary: true, match: is('/funds', '/fund') },
    {
      href: '/more',
      label: S.nav.more,
      primary: true,
      match: is(
        '/more',
        '/members',
        '/member',
        '/approvals',
        '/reports',
        '/months',
        '/records',
        '/setup',
      ),
    },
  ],
  counter: [
    {
      href: '/counts',
      label: S.nav.counts,
      primary: true,
      match: (p) => is('/counts', '/count')(p) || p === '/staff',
    },
  ],
  committee: [
    { href: '/staff', label: S.nav.overview, primary: true, match: (p) => p === '/staff' },
    { href: '/approvals', label: S.nav.approvals, primary: true, match: is('/approvals') },
    { href: '/funds', label: S.nav.funds, primary: true, match: is('/funds', '/fund') },
    { href: '/reports', label: S.nav.reports, primary: true, match: is('/reports') },
    {
      href: '/more',
      label: S.nav.more,
      primary: true,
      match: is('/more', '/months', '/counts', '/count'),
    },
  ],
  pastor: [
    { href: '/staff', label: S.nav.overview, primary: true, match: (p) => p === '/staff' },
    { href: '/funds', label: S.nav.funds, primary: true, match: is('/funds', '/fund') },
    { href: '/reports', label: S.nav.reports, primary: true, match: is('/reports') },
  ],
  auditor: [
    { href: '/staff', label: S.nav.overview, primary: true, match: (p) => p === '/staff' },
    { href: '/funds', label: S.nav.ledger, primary: true, match: is('/funds', '/fund') },
    { href: '/records', label: S.nav.records, primary: true, match: is('/records') },
    { href: '/reports', label: S.nav.reports, primary: true, match: is('/reports') },
    {
      href: '/more',
      label: S.nav.more,
      primary: true,
      match: is('/more', '/counts', '/count', '/months'),
    },
  ],
};

const PUBLIC_NAV: NavItem[] = [
  {
    href: '/',
    label: S.nav.give,
    primary: true,
    match: (p) => p === '/' || p.startsWith('/receipt'),
  },
  { href: '/statement', label: S.nav.statement, primary: true, match: is('/statement') },
  { href: '/signin', label: S.nav.staff, primary: true, match: is('/signin') },
];

export const navFor = (r: Role | null): NavItem[] => (r ? NAV[r] : PUBLIC_NAV);

export interface Shell {
  root: HTMLElement;
  outlet: HTMLElement;
  setActive: (path: string) => void;
  /** Rebuild the header and navigation for whoever is signed in (or nobody). */
  refresh: () => void;
}

export function buildShell(demo: Demo, onSignedOut: () => void): Shell {
  const root = h('div', { class: 'app' });
  const outlet = h('main', { id: 'main', tabindex: '-1' });
  const nav = h('nav', { class: 'nav no-print', 'aria-label': S.nav.label });
  const who = h('div', { class: 'who' });
  const frame = h('div', { class: 'frame' }, nav, outlet);

  // One line on a phone. The details (what is simulated, the guided path, Reset demo, the source) sit behind a button.
  const details = h(
    'div',
    { id: 'demo-details', class: 'demo-details', hidden: true },
    h('p', null, S.demo.statement),
    h('h2', { class: 'demo-h' }, S.demo.tryTitle),
    h('ol', null, ...S.demo.steps.map((s) => h('li', null, s))),
    h(
      'div',
      { class: 'cluster' },
      button(S.demo.reset, {
        small: true,
        onclick: () =>
          confirmDialog(
            S.demo.resetConfirmTitle,
            [h('p', null, S.demo.resetConfirmBody)],
            S.demo.reset,
            () => demo.reset(),
            true,
          ),
      }),
      h('a', { href: 'https://github.com/Victor-Wambua/sadaka' }, S.footer.source),
    ),
  );
  const detailsToggle = h(
    'button',
    {
      type: 'button',
      class: 'btn btn--small',
      'aria-expanded': 'false',
      'aria-controls': 'demo-details',
      onclick: () => {
        const open = detailsToggle.getAttribute('aria-expanded') !== 'true';
        detailsToggle.setAttribute('aria-expanded', String(open));
        details.hidden = !open;
      },
    },
    S.demo.details,
  );
  const demoBar = h(
    'aside',
    { class: 'demo-bar no-print', 'aria-label': 'About this demo' },
    h(
      'div',
      { class: 'demo-line' },
      h('p', null, h('strong', null, 'Demo'), ' · ', S.demo.short),
      detailsToggle,
    ),
    details,
  );

  const top = h(
    'header',
    { class: 'top' },
    h('a', { class: 'wordmark', href: '#/' }, 'Sad', h('span', null, 'aka')),
    who,
  );
  const foot = h(
    'footer',
    { class: 'foot' },
    h('p', null, S.footer.line),
    h('p', null, S.footer.privacy),
    h('p', { class: 'no-print' }, h('span', { id: 'persist-note' }, '')),
  );
  root.append(
    h(
      'a',
      { class: 'skip', href: '#main', onclick: (e: Event) => (e.preventDefault(), outlet.focus()) },
      'Skip to content',
    ),
    demoBar,
    top,
    frame,
    foot,
  );
  mountLive(root);

  const note = foot.querySelector('#persist-note') as HTMLElement;
  setInterval(() => {
    note.textContent = demo.persistence() === 'memory' ? S.demo.notSaved : '';
  }, 4000);

  // The phone navigation bar can grow (large text wraps its items), so the page keeps clear of it by its real height.
  if (typeof ResizeObserver !== 'undefined') {
    // Applied on the next frame: changing layout inside the observer's own callback makes WebKit report a resize loop.
    new ResizeObserver(() =>
      requestAnimationFrame(() => {
        const fixed = getComputedStyle(nav).position === 'fixed';
        document.documentElement.style.setProperty(
          '--nav-h',
          fixed ? `${nav.offsetHeight}px` : '0px',
        );
      }),
    ).observe(nav);
  }

  function refresh(): void {
    const me = current();
    const role = me?.user.role ?? null;
    who.replaceChildren(
      ...(me
        ? [
            h('span', null, h('strong', null, me.user.name), ' · ', S.roles[me.user.role]),
            h('a', { href: '#/', class: 'no-print' }, S.top.givingPage),
            button(S.top.signOut, {
              small: true,
              onclick: async () => {
                await signOut();
                announce('Signed out.');
                onSignedOut();
              },
            }),
          ]
        : [h('span', { class: 'muted' }, 'A giver or a member? You need no account.')]),
    );
    const list = h('ul', null);
    for (const i of navFor(role)) {
      if (i.needs && me && !can(me.user.role, i.needs)) continue;
      list.append(h('li', null, h('a', { href: `#${i.href}`, 'data-path': i.href }, i.label)));
    }
    nav.replaceChildren(list);
  }

  function setActive(path: string): void {
    const role = current()?.user.role ?? null;
    for (const a of nav.querySelectorAll('a')) {
      const href = a.getAttribute('data-path') ?? '';
      const item = navFor(role).find((i) => i.href === href);
      if (item?.match?.(path)) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
  }

  return { root, outlet, setActive, refresh };
}
