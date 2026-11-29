// Renders the app icons (192 and 512) and the 1280x640 social preview from small SVG/HTML sources with
// the Chromium that Playwright drives. Run: CHROME_PATH=... node scripts/make-images.mjs
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';

const exe = process.env.CHROME_PATH;
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const icon = readFileSync(new URL('../web/public/favicon.svg', import.meta.url), 'utf8');

async function render(html, width, height, out) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await page.setContent(html);
  await page.screenshot({ path: out });
  await page.close();
}

for (const size of [192, 512]) {
  await render(
    `<body style="margin:0">${icon.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body>`,
    size,
    size,
    new URL(`../web/public/icon-${size}.png`, import.meta.url).pathname,
  );
}

const row = (name, tag, kes, bold = false) =>
  `<tr><td style="padding:9px 0;border-bottom:1px solid #d9cfbd">${name}${tag ? `<span style="margin-left:10px;font:600 14px system-ui;letter-spacing:.05em;text-transform:uppercase;color:#7a4a00;border:1.5px solid #7a4a00;padding:1px 6px">${tag}</span>` : ''}</td><td style="text-align:right;padding:9px 0;border-bottom:1px solid #d9cfbd;${bold ? 'font-weight:700' : ''}">${kes}</td></tr>`;
const social = `<!doctype html><html><body style="margin:0;width:1280px;height:640px;background:#f6f1e8;font-family:'Iowan Old Style','Palatino Linotype',Palatino,Georgia,serif;color:#1f1a14;position:relative;overflow:hidden">
<div style="position:absolute;left:0;top:0;bottom:0;width:6px;background:#a07f2c"></div>
<div style="position:absolute;left:72px;top:60px;display:flex;align-items:center;gap:20px">
  ${icon.replace('<svg ', '<svg width="84" height="84" ')}
  <div style="font-size:66px;font-weight:700;letter-spacing:-0.02em">Sad<span style="color:#2b3f87">aka</span></div>
</div>
<div style="position:absolute;left:72px;top:190px;width:640px;font-size:56px;line-height:1.12;font-weight:600">Counted by two. Spent by purpose. Private by design.</div>
<div style="position:absolute;left:72px;top:440px;width:620px;font-family:system-ui,sans-serif;font-size:26px;line-height:1.4;color:#51473b">Church giving by fund: M-Pesa gifts, a two-counter cash count, restricted funds, and reports that never name a giver. A demo with invented data.</div>
<div style="position:absolute;left:72px;bottom:44px;font-family:ui-monospace,Menlo,monospace;font-size:22px;color:#51473b">TypeScript · Hono · SQLite in the browser · M-Pesa prompt</div>
<div style="position:absolute;right:72px;top:96px;width:470px;font-family:system-ui,sans-serif;font-variant-numeric:tabular-nums">
  <div style="font-size:18px;letter-spacing:.06em;text-transform:uppercase;color:#51473b;border-bottom:2px solid #1f1a14;padding-bottom:8px">Fund balances, KES</div>
  <table style="width:100%;border-collapse:collapse;font-size:23px;margin-top:6px">
    ${row('General fund', '', '48,200')}${row('Tithe', '', '112,500')}${row('Building fund', 'Restricted', '64,300')}${row('Mission trip', 'Restricted', '21,000')}${row('Benevolence', 'Restricted', '9,500', true)}
  </table>
  <div style="margin-top:26px;border:2px solid #1f1a14;padding:14px 16px;font-size:20px;line-height:1.35;background:#fffdf8"><b>Building fund</b> cannot pay <b>electricity</b>. Refused, with the reason.</div>
  <div style="margin-top:16px;display:flex;gap:12px;font-size:19px;color:#51473b"><span style="border:2px solid #2b3f87;padding:6px 12px;color:#2b3f87;font-weight:700">Counter 1: 8,000</span><span style="border:2px solid #2b3f87;padding:6px 12px;color:#2b3f87;font-weight:700">Counter 2: 8,000</span></div>
</div>
</body></html>`;
mkdirSync(new URL('../docs', import.meta.url).pathname, { recursive: true });
await render(social, 1280, 640, new URL('../docs/social-preview.png', import.meta.url).pathname);
await browser.close();
