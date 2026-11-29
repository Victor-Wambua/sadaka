import { can, type Permission } from '../../../shared/permissions.ts';
import { current } from '../lib/session.ts';
import { pageHead } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { S } from '../strings.ts';

const LINKS: { href: string; label: string; needs: Permission; hint: string }[] = [
  {
    href: '/members',
    label: S.nav.members,
    needs: 'member.list',
    hint: 'First names and member numbers. Open one to see their giving: logged.',
  },
  {
    href: '/approvals',
    label: S.nav.approvals,
    needs: 'expense.view',
    hint: 'Spending and transfers waiting for, or given, a decision.',
  },
  { href: '/counts', label: S.nav.counts, needs: 'count.view', hint: 'The Sunday cash counts.' },
  {
    href: '/reports',
    label: S.nav.reports,
    needs: 'report.view',
    hint: 'The monthly report: totals only.',
  },
  {
    href: '/months',
    label: S.nav.months,
    needs: 'period.view',
    hint: 'Close a month, or reopen the latest one.',
  },
  {
    href: '/records',
    label: S.nav.records,
    needs: 'audit.view',
    hint: 'The audit log, who viewed giving, and the books check.',
  },
  {
    href: '/setup',
    label: S.nav.setup,
    needs: 'setup.manage',
    hint: 'The church, funds, services and staff.',
  },
];

export function morePage() {
  const role = current()?.user.role;
  const items = LINKS.filter((l) => role && can(role, l.needs));
  return {
    title: S.more.title,
    node: h(
      'div',
      { class: 'stack' },
      pageHead(S.more.title, S.more.lead),
      h(
        'ul',
        { class: 'link-list' },
        ...items.map((l) =>
          h(
            'li',
            null,
            h('a', { href: `#${l.href}` }, l.label),
            h('p', { class: 'muted' }, l.hint),
          ),
        ),
      ),
    ),
  };
}
