// Opens the app as a list of phones and tablets (screen size, pixel density, touch, user agent) and reports page errors,
// sideways overflow and small tap targets, with a screenshot of each page. Chrome engine only: it matches Android well
// and gives iPhone and iPad sizes, but it is not Safari.
//
// Usage: node scripts/device-matrix.mjs [baseUrl] [outDir] [path ...]
//   PLAYWRIGHT=/path/to/playwright/index.mjs  CHROME=/usr/bin/google-chrome
//   LOGIN_EMAIL / LOGIN_PASSWORD: sign in first (use a local dev account only, never a real password)
const base = process.argv[2] || 'http://localhost:3001';
const outDir = process.argv[3] || '/tmp/device-matrix';
const paths = process.argv.slice(4).length ? process.argv.slice(4) : ['/'];
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
import { mkdirSync, writeFileSync } from 'node:fs';
mkdirSync(outDir, { recursive: true });

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
const DEVICES = [
  { name: 'iphone-se', w: 375, h: 667, dpr: 2, ua: IPHONE },
  { name: 'iphone-15', w: 393, h: 852, dpr: 3, ua: IPHONE },
  { name: 'iphone-15-pro-max', w: 430, h: 932, dpr: 3, ua: IPHONE },
  { name: 'pixel-8', w: 412, h: 915, dpr: 2.6, ua: ANDROID },
  { name: 'galaxy-s23', w: 360, h: 780, dpr: 3, ua: ANDROID },
  { name: 'ipad-mini', w: 744, h: 1133, dpr: 2, ua: IPAD },
  { name: 'ipad-air-11', w: 834, h: 1194, dpr: 2, ua: IPAD },
  { name: 'ipad-pro-13', w: 1032, h: 1376, dpr: 2, ua: IPAD },
  { name: 'galaxy-tab-s9', w: 800, h: 1280, dpr: 2, ua: ANDROID },
];

const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const results = [];
for (const d of DEVICES) {
  for (const landscape of [false, true]) {
    const viewport = landscape ? { width: d.h, height: d.w } : { width: d.w, height: d.h };
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: d.dpr, isMobile: true, hasTouch: true, userAgent: d.ua });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => m.type() === 'error' && !/favicon|403|401/.test(m.text()) && errors.push(m.text()));
    if (process.env.LOGIN_EMAIL) {
      await page.goto(base + '/');
      await page.evaluate(
        async ([email, password]) => {
          await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
        },
        [process.env.LOGIN_EMAIL, process.env.LOGIN_PASSWORD],
      );
    }
    for (const path of paths) {
      await page.goto(base + path, { waitUntil: 'networkidle' }).catch(() => undefined);
      await page.waitForTimeout(800);
      const m = await page.evaluate(() => {
        const small = [];
        for (const el of document.querySelectorAll('a[href], button, [role="button"], select, input:not([type="hidden"]), textarea')) {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          const label = el.closest('label');
          const lr = label ? label.getBoundingClientRect() : r;
          const w = Math.max(r.width, el.type === 'checkbox' || el.type === 'radio' ? lr.width : 0);
          const h = Math.max(r.height, el.type === 'checkbox' || el.type === 'radio' ? lr.height : 0);
          if (w < 44 || h < 44) small.push(`${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.textContent || el.value || '').trim().slice(0, 30)}" ${Math.round(w)}x${Math.round(h)}`);
        }
        return { overflow: document.documentElement.scrollWidth - window.innerWidth, small: small.slice(0, 12), smallCount: small.length };
      });
      const shot = `${d.name}${landscape ? '-landscape' : ''}${path.replace(/[^a-z0-9]+/gi, '_')}.png`;
      await page.screenshot({ path: `${outDir}/${shot}`, fullPage: false });
      results.push({ device: d.name, landscape, path, overflow: m.overflow, smallTargets: m.smallCount, examples: m.small, errors, shot });
    }
    await ctx.close();
  }
}
await browser.close();
writeFileSync(`${outDir}/report.json`, JSON.stringify(results, null, 2));
const bad = results.filter((r) => r.overflow > 0 || r.errors.length);
for (const r of results) {
  console.log(`${r.device}${r.landscape ? ' (sideways)' : ''} ${r.path}: overflow ${r.overflow}px, small taps ${r.smallTargets}, errors ${r.errors.length}`);
}
console.log(bad.length ? `\n${bad.length} page(s) with overflow or errors. See ${outDir}/report.json` : `\nNo overflow or errors. Screenshots in ${outDir}`);
