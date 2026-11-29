import './styles/tokens.css';
import './styles/base.css';
import './styles/app.css';
import './styles/print.css';
import type { Demo } from './runtime/runtime.ts';
import { DEMO_PIN } from './demoAccounts.ts';
import { can, type Permission } from '../../shared/permissions.ts';
import { buildShell } from './shell.ts';
import { signInPage } from './pages/signin.ts';
import { givePage } from './pages/give.ts';
import { receiptPage } from './pages/documents.ts';
import { statementPage } from './pages/statement.ts';
import { overviewPage } from './pages/overview.ts';
import { countPage, countsPage } from './pages/counts.ts';
import { paybillPage } from './pages/paybill.ts';
import { fundPage, fundsPage } from './pages/funds.ts';
import { approvalsPage } from './pages/approvals.ts';
import { memberPage, membersPage } from './pages/members.ts';
import { reportsPage } from './pages/reports.ts';
import { monthsPage } from './pages/months.ts';
import { recordsPage } from './pages/records.ts';
import { setupPage } from './pages/setup.ts';
import { morePage } from './pages/more.ts';
import { ApiError, onSessionEnd } from './lib/api.ts';
import { h } from './lib/dom.ts';
import { route, start, type RenderResult } from './lib/router.ts';
import { clearLocal, current, restore } from './lib/session.ts';
import { showUpdateBanner, watchForUpdate } from './lib/swUpdate.ts';
import { S } from './strings.ts';
import { notice } from './lib/components.ts';
import { announce, clearToasts } from './lib/announce.ts';

const boot = document.getElementById('boot');
const mount = document.getElementById('app') as HTMLElement;

async function main(): Promise<void> {
  // The page is painted first. The database engine (SQLite as WebAssembly, the biggest thing here) and the server code
  // are a separate chunk, fetched while the shell is already on screen, so the first paint never waits for them.
  const demoReady: Promise<Demo> = import('./runtime/runtime.ts').then((m) => m.startDemo());
  demoReady.catch(() => undefined);
  let real: Demo | null = null;
  const demo: Demo = {
    persistence: () => real?.persistence() ?? 'saved',
    seededOn: '',
    pin: DEMO_PIN,
    reset: async () => (await demoReady).reset(),
  };
  const shell = buildShell(demo, () => {
    clearToasts();
    location.hash = '#/signin';
  });
  mount.replaceChildren(shell.root);
  boot?.remove();
  shell.refresh();
  shell.outlet.replaceChildren(
    h(
      'div',
      { class: 'stack' },
      h('h1', { id: 'page-title', tabindex: '-1' }, S.app),
      h('p', { class: 'muted' }, 'Church giving by fund.'),
      h('div', { class: 'skeleton', role: 'status' }, S.demo.preparing),
    ),
  );
  real = await demoReady;
  await restore();
  shell.refresh();

  let endedBecause: 'locked' | 'signed_out' | null = null;
  onSessionEnd((reason) => {
    // Several requests can fail together when a session ends. The first one names the reason; the rest are ignored.
    if (!current()) return;
    endedBecause = reason;
    clearLocal();
    clearToasts();
    shell.refresh();
    announce(reason === 'locked' ? S.signin.locked : S.signin.signedOut);
    location.hash = '#/signin';
  });

  const wrap =
    (fn: (q: URLSearchParams, p: Record<string, string>) => Promise<RenderResult> | RenderResult) =>
    async (c: {
      query: URLSearchParams;
      params: Record<string, string>;
    }): Promise<RenderResult | null> => {
      try {
        return await fn(c.query, c.params);
      } catch (e) {
        // The session ended while loading: the sign-in page is already showing, so leave it alone.
        if (e instanceof ApiError && e.status === 401) return null;
        return {
          title: 'Problem',
          node: h(
            'div',
            { class: 'stack' },
            h('h1', { id: 'page-title', tabindex: '-1' }, S.errors.loadFailed),
            notice('bad', null, e instanceof Error ? e.message : S.errors.loadFailedHint),
            h(
              'button',
              { class: 'btn', type: 'button', onclick: () => location.reload() },
              S.common.retry,
            ),
          ),
        };
      }
    };
  const denied = (): RenderResult => ({
    title: 'Not allowed',
    node: h(
      'div',
      { class: 'stack' },
      h('h1', { id: 'page-title', tabindex: '-1' }, S.errors.forbidden),
      h('a', { href: '#/staff' }, 'Go to the start'),
    ),
  });
  /** A staff screen: checked here for the screen, and again by the server for every request it makes. */
  const needs = (
    p: Permission,
    fn: (
      q: URLSearchParams,
      params: Record<string, string>,
    ) => Promise<RenderResult> | RenderResult,
  ) =>
    wrap(async (q, params) => {
      const me = current();
      if (!me) {
        location.replace('#/signin');
        throw new ApiError(401, 'unauthorized', 'Sign in to continue.');
      }
      return can(me.user.role, p) ? await fn(q, params) : denied();
    });

  route(
    '/',
    wrap(() => givePage()),
  );
  route(
    '/receipt/:id',
    wrap((_q, p) => receiptPage(p.id as string)),
  );
  route(
    '/statement',
    wrap(() => statementPage()),
  );
  route(
    '/signin',
    wrap(() => {
      if (current()) {
        location.replace(current()?.user.role === 'counter' ? '#/counts' : '#/staff');
        throw new ApiError(401, 'redirect', '');
      }
      const reason = endedBecause;
      endedBecause = null;
      return {
        title: S.signin.title,
        node: signInPage(
          demo,
          async () => {
            await restore();
            shell.refresh();
            location.hash = current()?.user.role === 'counter' ? '#/counts' : '#/staff';
          },
          reason,
          Promise.resolve(),
        ),
      };
    }),
  );
  route(
    '/staff',
    needs('overview.view', () => {
      if (current()?.user.role === 'counter') {
        location.replace('#/counts');
        throw new ApiError(401, 'redirect', '');
      }
      return overviewPage();
    }),
  );
  route(
    '/counts',
    needs('count.view', () => countsPage()),
  );
  route(
    '/count/:id',
    needs('count.view', (_q, p) => countPage(Number(p.id))),
  );
  route(
    '/paybill',
    needs('exception.view', () => paybillPage()),
  );
  route(
    '/funds',
    needs('fund.view', () => fundsPage()),
  );
  route(
    '/fund/:id',
    needs('fund.view', (q, p) => fundPage(Number(p.id), q)),
  );
  route(
    '/approvals',
    needs('expense.view', () => approvalsPage()),
  );
  route(
    '/members',
    needs('member.list', () => membersPage()),
  );
  route(
    '/member/:id',
    needs('member.list', (_q, p) => memberPage(Number(p.id))),
  );
  route(
    '/reports',
    needs('report.view', (q) => reportsPage(q)),
  );
  route(
    '/months',
    needs('period.view', () => monthsPage()),
  );
  route(
    '/records',
    needs('audit.view', (q) => recordsPage(q)),
  );
  route(
    '/setup',
    needs('setup.manage', () => setupPage()),
  );
  route(
    '/more',
    needs('overview.view', () => morePage()),
  );

  start(shell.outlet, {
    notFound: () => ({
      title: 'Not found',
      node: h(
        'div',
        { class: 'stack' },
        h('h1', { id: 'page-title', tabindex: '-1' }, S.errors.notFound),
        h('a', { href: '#/' }, 'Go to the giving page'),
      ),
    }),
    after: (path) => {
      shell.refresh();
      shell.setActive(path);
      const heading = document.getElementById('page-title');
      (heading ?? shell.outlet).focus();
      window.scrollTo(0, 0);
    },
  });

  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    // The page may have finished loading while the demo database was starting, so do not wait for a `load` that already happened.
    const register = () =>
      navigator.serviceWorker
        .register(`${import.meta.env.BASE_URL}sw.js`)
        .then((registration) =>
          watchForUpdate(navigator.serviceWorker, registration, () => showUpdateBanner(document)),
        )
        .catch(() => undefined);
    if (document.readyState === 'complete') void register();
    else window.addEventListener('load', () => void register());
  }
}

main().catch((err: unknown) => {
  console.error(err);
  const message = `The demo could not start in this browser (${err instanceof Error ? err.message : 'unknown error'}). It needs a recent browser with WebAssembly. Try a private window if storage is blocked.`;
  mount.replaceChildren(
    h('div', { class: 'boot', role: 'alert' }, h('h1', null, S.app), h('p', null, message)),
  );
  boot?.remove();
});
