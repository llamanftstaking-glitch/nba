// Mobile UX baseline capture for GIZER NBA (Project Pocket audit).
// Usage: node e2e/mobile-audit.mjs <outDir> [engine=chromium|webkit] [viewports=all|core]
//        SHOTS=390x844,320x568 chooses the viewports that are screenshotted (SHOTS=none for metrics only).
// Requires the app on BASE_URL (default http://localhost:3100) backed by e2e/mock-api.mjs (FIXTURE data).
// Writes metrics-<engine>.json: page overflow, clipped elements, touch targets under 44px, text under 13px,
// page length in screens, fixed chrome, tables, script and API weight. Emulation, not a physical phone.
import { createRequire } from "node:module";
// Playwright is intentionally not a project dependency (see e2e/smoke.mjs). Point PLAYWRIGHT_DIR at an install that
// has both browsers:  npm i playwright && npx playwright install chromium webkit
const require = createRequire(import.meta.url);
const { chromium, webkit } = require(process.env.PLAYWRIGHT_DIR ? `${process.env.PLAYWRIGHT_DIR}/playwright` : "playwright");
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const OUT = process.argv[2];
const ENGINE = process.argv[3] ?? "chromium";
const VSET = process.argv[4] ?? "all";
const BASE = process.env.BASE_URL ?? "http://localhost:3100";
mkdirSync(OUT, { recursive: true });

const ALL = [
  [320, 568], [375, 667], [390, 844], [393, 852], [430, 932], [768, 1024],
];
const CORE = [[320, 568], [390, 844]];
const VIEWPORTS = VSET === "core" ? CORE : ALL;
const SHOT_AT = new Set((process.env.SHOTS ?? "390x844,320x568").split(","));

const ROUTES = [
  ["/", "home"], ["/live", "live"], ["/games", "games"], ["/games/FIX-G1", "game"],
  ["/games/FIX-G1?tab=boxscore", "game-boxscore"], ["/games/FIX-G1?tab=plays", "game-plays"],
  ["/games/FIX-G1?tab=rotations", "game-rotations"], ["/picks", "picks"], ["/player-props", "player-props"],
  ["/kalshi-intelligence", "kalshi"], ["/kalshi-intelligence/KXFIX-A-PTS25", "kalshi-detail"],
  ["/lineups", "lineups"], ["/parlays", "parlays"], ["/parlays/same-game", "parlays-sgp"],
  ["/parlay-builder", "parlay-builder"], ["/builder", "builder"], ["/tickets", "tickets"],
  ["/players", "players"], ["/players/9001", "player"], ["/players/compare?ids=9001,9005", "player-compare"],
  ["/players/history", "player-history"], ["/minutes", "minutes"], ["/matchups", "matchups"],
  ["/injuries", "injuries"], ["/teams", "teams"], ["/teams/1", "team"],
  ["/research/daily", "research-daily"], ["/results", "results"], ["/performance", "performance"],
  ["/research-lab", "research-lab"], ["/agents", "agents"], ["/models", "models"],
  ["/data-health", "data-health"], ["/settings", "settings"], ["/jarvis", "jarvis"],
  ["/cortex", "cortex"], ["/cortex?tab=player-dna&player=9001", "cortex-player"],
  ["/admin", "admin"], ["/admin/ai-budget", "ai-budget"], ["/exposure", "exposure"],
  ["/markets", "markets"], ["/simulations", "simulations"], ["/backtesting", "backtesting"],
  ["/live/following", "live-following"], ["/live/research-tracker", "live-tracker"], ["/live/top-picks", "live-top-picks"],
];

const measure = () => {
  const vw = window.innerWidth, vh = window.innerHeight;
  const de = document.documentElement;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.01;
  };
  const sel = (el) => {
    const t = el.getAttribute("data-testid");
    const c = typeof el.className === "string" ? el.className.trim().split(/\s+/).slice(0, 3).join(".") : "";
    return `${el.tagName.toLowerCase()}${t ? `[data-testid=${t}]` : ""}${c ? `.${c}` : ""}`.slice(0, 110);
  };
  const inScroller = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const ox = getComputedStyle(p).overflowX;
      if (ox === "auto" || ox === "scroll") return true; // a clipping (hidden) ancestor does not excuse cut-off content
    }
    return false;
  };
  const all = [...document.body.querySelectorAll("*")];
  // Page-level horizontal overflow and the elements that cause it.
  const pageOverflow = Math.max(de.scrollWidth, document.body.scrollWidth) - vw;
  const culprits = [];
  for (const el of all) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > vw + 1 && !inScroller(el)) culprits.push(`${sel(el)} right=${Math.round(r.right)}`);
    if (culprits.length >= 6) break;
  }
  // Inner horizontal scrollers (tables etc.): how many and how wide their content is.
  const scrollers = [];
  for (const el of all) {
    const ox = getComputedStyle(el).overflowX;
    if ((ox === "auto" || ox === "scroll") && el.scrollWidth > el.clientWidth + 8 && visible(el)) {
      scrollers.push(`${sel(el)} content=${el.scrollWidth}/${el.clientWidth}`);
    }
  }
  // Touch targets.
  const targets = [...document.querySelectorAll('a[href], button, input:not([type=hidden]):not(.sr-only), select, textarea, summary, [role=button], [role=tab], [role=switch], [role=checkbox]')].filter(visible);
  let small44 = 0, small32 = 0; const smallExamples = [];
  for (const el of targets) {
    // A checkbox or radio is tapped through its label: measure the label when there is one.
    const box = el.tagName === "INPUT" && (el.type === "checkbox" || el.type === "radio") ? (el.closest("label") ?? el) : el;
    const r = box.getBoundingClientRect();
    const inlineLink = el.tagName === "A" && getComputedStyle(el).display === "inline";
    if (inlineLink) continue; // inline text links are exempt (WCAG 2.5.8)
    if (r.width < 44 || r.height < 44) {
      small44++;
      if (r.width < 32 || r.height < 32) { small32++; if (smallExamples.length < 5) smallExamples.push(`${sel(el)} ${Math.round(r.width)}x${Math.round(r.height)}`); }
    }
  }
  // Text size.
  let textEls = 0, small13 = 0, small11 = 0; let minFont = 99;
  for (const el of all) {
    if (!visible(el)) continue;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1);
    if (!own) continue;
    textEls++;
    const fs = parseFloat(getComputedStyle(el).fontSize);
    if (fs < 13) small13++;
    if (fs < 11.5) small11++;
    if (fs < minFont) minFont = fs;
  }
  // Fixed / sticky chrome.
  const chrome = [];
  let fixedPx = 0;
  for (const el of all) {
    const s = getComputedStyle(el);
    if ((s.position === "fixed" || s.position === "sticky") && visible(el)) {
      const r = el.getBoundingClientRect();
      if (r.width >= vw * 0.6 && r.height < vh * 0.6) {
        chrome.push(`${s.position} ${sel(el)} h=${Math.round(r.height)} top=${Math.round(r.top)}`);
        if (s.position === "fixed") fixedPx += r.height;
      }
    }
  }
  const tables = [...document.querySelectorAll("table")].filter(visible).map((t) => ({ cols: t.querySelectorAll("thead th").length || (t.rows[0]?.cells.length ?? 0), rows: t.rows.length, w: Math.round(t.getBoundingClientRect().width) }));
  return {
    vw, vh, pageOverflow, culprits, scrollers: scrollers.slice(0, 8), scrollerCount: scrollers.length,
    targets: targets.length, small44, small32, smallExamples,
    textEls, small13, small11, minFont,
    screens: +(de.scrollHeight / vh).toFixed(1), docHeight: de.scrollHeight,
    chrome: chrome.slice(0, 6), fixedShare: +(fixedPx / vh).toFixed(2),
    tables, h1: document.querySelector("h1")?.innerText?.slice(0, 60) ?? null,
    links: document.querySelectorAll("a[href]").length,
  };
};

const engine = ENGINE === "webkit" ? webkit : chromium;
const browser = await engine.launch();
const results = [];
for (const [w, h] of VIEWPORTS) {
  const key = `${w}x${h}`;
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: ENGINE !== "webkit" ? w < 768 : undefined, hasTouch: true, userAgent: w < 768 ? "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" : undefined });
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 160)); });
  page.on("pageerror", (e) => errors.push(`pageerror ${String(e).slice(0, 160)}`));
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('input[name="email"]');
  await page.fill('input[name="email"]', "owner@fixture.test");
  await page.fill('input[name="password"]', "fixture-password");
  await Promise.all([page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 15000 }), page.click('button[type="submit"]')]);
  for (const [route, name] of ROUTES) {
    errors.length = 0;
    const t0 = Date.now();
    let status = 0;
    try {
      const resp = await page.goto(`${BASE}${route}`, { waitUntil: "domcontentloaded", timeout: 30000 });
      await page.locator("main h1, h1").first().waitFor({ state: "attached", timeout: 8000 }).catch(() => {});
      await page.waitForLoadState("networkidle", { timeout: 2500 }).catch(() => {});
      status = resp?.status() ?? 0;
    } catch (e) { errors.push(`nav ${String(e).slice(0, 120)}`); }
    await page.waitForTimeout(350);
    const loadMs = Date.now() - t0;
    let m = null;
    try { m = await page.evaluate(measure); } catch (e) { errors.push(`measure ${String(e).slice(0, 120)}`); }
    const perf = await page.evaluate(() => {
      const res = performance.getEntriesByType("resource");
      const js = res.filter((r) => r.initiatorType === "script" || /\.js(\?|$)/.test(r.name));
      const api = res.filter((r) => r.name.includes("/api/v1/"));
      const seen = {}; let dup = 0;
      for (const a of api) { const k = a.name.split("?")[0] + "?" + (a.name.split("?")[1] ?? ""); seen[k] = (seen[k] ?? 0) + 1; }
      for (const k in seen) if (seen[k] > 1) dup += seen[k] - 1;
      return { jsKB: Math.round(js.reduce((s, r) => s + (r.encodedBodySize || r.transferSize || 0), 0) / 1024), apiCalls: api.length, apiDup: dup, apiKB: Math.round(api.reduce((s, r) => s + (r.encodedBodySize || 0), 0) / 1024) };
    }).catch(() => null);
    if (SHOT_AT.has(key)) {
      await page.screenshot({ path: join(OUT, `${ENGINE}-${key}-${name}.jpg`), type: "jpeg", quality: 72 }).catch(() => {});
    }
    results.push({ engine: ENGINE, viewport: key, route, name, status, loadMs, errors: [...errors].slice(0, 4), ...m, perf });
    process.stdout.write(`${key} ${route} ovf=${m?.pageOverflow} small44=${m?.small44}/${m?.targets} txt<13=${m?.small13}/${m?.textEls} screens=${m?.screens}\n`);
  }
  await ctx.close();
}
await browser.close();
writeFileSync(join(OUT, `metrics-${ENGINE}.json`), JSON.stringify(results, null, 1));
console.log(`wrote ${results.length} rows`);
