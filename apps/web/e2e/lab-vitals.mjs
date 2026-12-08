// Lab measurement of LCP and CLS on a phone profile (Chromium, 4x CPU slowdown, "Fast 4G"-like network).
// Usage: node vitals.mjs <baseUrl> <label>.  Lab numbers on fixture data; not field Core Web Vitals. INP needs real input and is not measured.
import { createRequire } from "node:module";
// Playwright is not a project dependency (see e2e/smoke.mjs): PLAYWRIGHT_DIR=<dir>/node_modules node e2e/lab-vitals.mjs <baseUrl> <label>
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_DIR ? `${process.env.PLAYWRIGHT_DIR}/playwright` : "playwright");
const BASE = process.argv[2];
const LABEL = process.argv[3] ?? BASE;
const ROUTES = ["/", "/picks", "/jarvis", "/parlay-builder", "/player-props", "/games"];
const RUNS = 3;
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: "block" });
const p = await ctx.newPage();
await p.goto(`${BASE}/login`);
await p.fill('input[name="email"]', "owner@fixture.test");
await p.fill('input[name="password"]', "fixture-password");
await Promise.all([p.waitForURL((u) => !u.pathname.startsWith("/login")), p.click('button[type="submit"]')]);
const cdp = await ctx.newCDPSession(p);
await cdp.send("Network.enable");
await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const out = [];
for (const route of ROUTES) {
  const lcp = [], cls = [], fcp = [], js = [];
  for (let i = 0; i < RUNS; i++) {
    await cdp.send("Network.clearBrowserCache");
    await p.goto("about:blank");
    await p.goto(`${BASE}${route}`, { waitUntil: "load" });
    await p.locator("h1").first().waitFor({ timeout: 30000 }).catch(() => {});
    await p.waitForTimeout(3500);
    const m = await p.evaluate(() => new Promise((res) => {
      let l = 0, c = 0;
      new PerformanceObserver((list) => { for (const e of list.getEntries()) l = Math.max(l, e.startTime); }).observe({ type: "largest-contentful-paint", buffered: true });
      new PerformanceObserver((list) => { for (const e of list.getEntries()) if (!e.hadRecentInput) c += e.value; }).observe({ type: "layout-shift", buffered: true });
      const f = performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0;
      const scripts = performance.getEntriesByType("resource").filter((r) => /\.js(\?|$)/.test(r.name)).reduce((s, r) => s + (r.encodedBodySize || 0), 0);
      setTimeout(() => res({ l, c, f, scripts }), 300);
    }));
    lcp.push(m.l); cls.push(m.c); fcp.push(m.f); js.push(m.scripts);
  }
  out.push({ label: LABEL, route, fcpMs: Math.round(med(fcp)), lcpMs: Math.round(med(lcp)), cls: +med(cls).toFixed(3), jsKB: Math.round(med(js) / 1024) });
  console.log(JSON.stringify(out.at(-1)));
}
await b.close();
