import AxeBuilder from '@axe-core/playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { expect, freshDemo, signInAs, signOut, test } from './fixtures.ts';

/**
 * Runs axe (WCAG 2.2 A and AA rules plus best practice) on every view at 320 and 1440 CSS px, in light and dark.
 * Zero serious or critical violations are allowed; minor and moderate ones are listed in the results file that
 * docs/ACCEPTANCE.md quotes.
 */
const WIDTHS = [320, 1440] as const;
const SCHEMES = ['light', 'dark'] as const;

const VIEWS: Record<string, string[]> = {
  public: ['/', '/statement', '/signin'],
  treasurer: [
    '/staff',
    '/counts',
    '/paybill',
    '/funds',
    '/fund/3',
    '/fund/1?period=2026-11',
    '/approvals',
    '/members',
    '/member/3',
    '/reports',
    '/months',
    '/records',
    '/records?tab=access',
    '/records?tab=books',
    '/setup',
    '/more',
  ],
  counter1: ['/counts'],
  chair: ['/staff', '/approvals', '/funds', '/fund/3', '/reports', '/months'],
  pastor: ['/staff', '/funds', '/fund/1', '/reports'],
  auditor: ['/staff', '/funds', '/fund/1', '/records', '/records?tab=access', '/reports'],
};

const results: {
  role: string;
  view: string;
  width: number;
  scheme: string;
  violations: { id: string; impact: string; nodes: number; help: string }[];
}[] = [];

for (const width of WIDTHS) {
  for (const scheme of SCHEMES) {
    test(`axe: every view at ${width}px, ${scheme}`, async ({ page }) => {
      test.setTimeout(480_000);
      await page.setViewportSize({ width, height: width < 500 ? 740 : 900 });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await freshDemo(page);
      const scan = async (role: string, view: string) => {
        const r = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
          .analyze();
        results.push({
          role,
          view,
          width,
          scheme,
          violations: r.violations.map((v) => ({
            id: v.id,
            impact: v.impact ?? 'minor',
            nodes: v.nodes.length,
            help: v.help,
          })),
        });
        const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
        expect(
          bad.map(
            (v) =>
              `${v.id} (${v.impact}) at ${role}${view}: ${v.nodes
                .map((n) => n.target.join(' '))
                .slice(0, 3)
                .join(' | ')}`,
          ),
        ).toEqual([]);
      };
      for (const [role, views] of Object.entries(VIEWS)) {
        if (role !== 'public') await signInAs(page, role);
        for (const v of views) {
          await page.goto(`/#${v}`);
          await expect(page.locator('#page-title')).toBeVisible({ timeout: 20_000 });
          await page.waitForTimeout(350);
          await scan(role, v);
        }
        if (role === 'treasurer') {
          await page.goto('/#/funds');
          await page.getByRole('button', { name: 'Propose an expense' }).click();
          await expect(page.getByRole('dialog')).toBeVisible();
          await scan(role, '/funds (expense dialog)');
          await page.keyboard.press('Escape');
        }
        if (role !== 'public') await signOut(page);
      }
      // the demo details panel, open
      await page.goto('/#/');
      await page.getByRole('button', { name: 'Details' }).click();
      await scan('public', '/ (demo details open)');
    });
  }
}

test.afterAll(() => {
  mkdirSync('docs/evidence', { recursive: true });
  const all = results.flatMap((r) =>
    r.violations.map((v) => ({ ...v, where: `${r.role}${r.view} ${r.width}px ${r.scheme}` })),
  );
  writeFileSync(
    'docs/evidence/axe-results.json',
    JSON.stringify({ runs: results.length, violations: all }, null, 2),
  );
});
