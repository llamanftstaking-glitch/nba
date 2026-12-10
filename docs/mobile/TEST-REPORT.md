# Project Pocket — test report

Final build of `feature/project-pocket`, 2026-12-08. Baseline for every comparison: `main` at `d264a7c`, described in
`MOBILE-UX-AUDIT.md`.

Status: IMPLEMENTED and TESTED against the e2e mock (FIXTURE data) in emulation, Chromium and WebKit.
**NOT VERIFIED on a physical phone. NOT VERIFIED against the real backend or production data volumes. NOT released.**

## What was run on the final build

| Check | Command | Result |
|---|---|---|
| Typecheck | `npx tsc --noEmit` | exit 0 |
| Lint | `npx eslint .` | exit 0 |
| Production build | `npx next build` | exit 0 |
| Browser smoke suite (Chromium: desktop 1440x900, phone 390x844, viewer role, installable app, large slate, gallery at seven viewports) | `node e2e/smoke.mjs` on a freshly started fixture API | **3942 passed, 0 failed** |
| Phone metrics, Chromium, 46 routes x 6 viewports | `node e2e/mobile-audit.mjs <dir> chromium all` | 276 page loads, 0 console errors |
| Phone metrics, WebKit, 46 routes x 6 viewports | `node e2e/mobile-audit.mjs <dir> webkit all` | 276 page loads; see "WebKit console" |
| Lab performance, old build and new build side by side | `node e2e/lab-vitals.mjs <url> <label>` | table below |
| Service worker and offline behaviour | scripted probe (Chromium) | table below |
| JARVIS touch keyboard behaviour | scripted probe, both engines, 320 and 390 | table below |

Raw data: `data/baseline-metrics.json`, `data/final-metrics.json`, `data/lab-performance.json`.
Screenshots at 390x844: `screenshots/before/` (Chromium) and `screenshots/final/` (WebKit).

Earlier full smoke runs during the work: 3937 / 0 after the shell; 3937 / 0 after the JARVIS changes; 3935 / 2 once,
both explained (the manifest was edited on disk during that run; the fixture API had accumulated paper tickets from
earlier runs, which made one page longer than its cap). The fixture API is restarted before a full run now.

The smoke suite was changed on purpose where D-047 changes behaviour: phone tabs are Home, Games, Builder, JARVIS,
More; the More sheet must list each of the 33 non-tab destinations once and all 33 are opened by tapping; on a phone
the Parlay Builder is entered from its tab and JARVIS is sent with the Send button; the manifest starts on Home; a
service worker is expected and must not handle `/api/`; three new checks cover the slip bar's leg list. The desktop
sidebar is still compared with `main`. Net: 3932 checks before Pocket, 3942 now.

## Results against the acceptance rules in `CLAUDE.md`

Identical in Chromium and WebKit unless noted.

| Rule | 320 | 375 | 390 | 393 | 430 | 768 |
|---|---|---|---|---|---|---|
| No horizontal page overflow | pass | pass | pass | pass | pass | pass (baseline: 52px on `/parlay-builder`) |
| No text below 13px | pass | pass | pass | pass | pass | pass |
| Touch targets under 44px, baseline | 139 | 139 | 94 | 94 | 94 | 711 |
| Touch targets under 44px, now | 14 | 11 | 11 | 11 | 11 | 98 |
| Console errors (Chromium) | 0 | 0 | 0 | 0 | 0 | 0 |

* The remaining 11 on phones: five small links on Starting Lineups, two on a player page, two on Player Comparison,
  one on a Kalshi contract page, one on Operations Admin. The remaining 98 on the tablet are mostly desktop-density
  controls inside the Parlay Builder and the player pages.
* Counting is fairer than in the baseline in two ways, both in the script: a checkbox is measured by its label (the
  thing a finger hits), and hidden file inputs are not counted. The baseline figures above are as first measured.
* One element is 1px past the edge at 320px on `/lineups` (a truncated name). No page overflow results.

## What changed for the owner

| Baseline finding | Before | Now |
|---|---|---|
| N1, N2 Builder and JARVIS not tabs | buttons in a top bar that scrolled away | two of the five tabs; top bar sticky |
| N3 More | 36 links, two columns | 33 links, one column, seven groups, 48px rows |
| N4 Parlay Builder outside the app | no tab bar | tab bar present; slip bar above it |
| N5 Tab lit only on its exact page | Games goes dark inside a game | a tab stays lit across its section |
| C1 Chrome before content at 390x844 | 287px (34%) on every page | 172px (20%) on slate pages, 122px (14%) elsewhere |
| C2 Top Picks: no pick on the first screen | 0 picks visible | the first game's picks begin on the first screen |
| C3 Date row and score strip everywhere | all 46 routes | only where a page uses them |
| C4 Long intros | up to five lines before content | two lines and "Read more" below 768px, on all 35 pages with an intro |
| L1 Home is eight screens | no way to jump | sticky jump bar: Top picks, Briefing, Injuries, Games, Props and parlays |
| J1 JARVIS composer under the tab bar | cut off | fully visible at 320x568 and 390x844 |
| J2 Enter always sends | no way to type a second line | on a touch keyboard Return is a new line; Send sends |
| J3 Streaming pulls the reader down | always | only while the reader is at the bottom |
| B1 Slip is full-screen only | one state | three: the bar, the legs listed above the bar while browsing (remove in place), full review |
| B3 Cut-off tab labels | no hint | scrolling tab rows fade at the edge |
| B5 Builder grid cut off on tablets | 52px clipped | scrolls inside its own labelled region; no page overflow |
| B6 Research Builder drawer under the tab bar | 8px hidden | sits on the bar |
| T1 Small checkboxes | 13 to 20px, no hit area | 20px box, 44px label |
| T2 Small name links | 20 to 24px | 44px hit area on the lists found by the audit |
| T3 Narrow stat tabs | 17 to 31px wide | at least 44px wide on touch layouts |
| T5 Tablet got desktop control sizes | 711 small targets | 98 |
| Filters fill the first screen (Player Props) | seven controls, about 600px | search, one "Filters" button with a count, removable labels; the five selects in a sheet with Reset and Apply |
| Installable app | manifest only | service worker (app files and an offline page only), offline page, offline banner, install guide in Settings, opens on Home |

### JARVIS probe (both engines, 320x568 and 390x844)

Typed "line one", Return, "line two": the field held two lines and nothing was sent; tapping Send produced an answer.
Send button right edge 295px, composer 304px, viewport 320px. Composer bottom 3px above the tab bar. Page overflow 0.

### Installable app probe (Chromium)

| Check | Result |
|---|---|
| Worker registers with scope `/` and activates | yes |
| Cache contents after loading Home twice | `gizer-shell-v1`: `/offline.html`, `/icons/icon-192.png`. `gizer-static-v1`: 33 files, all under `/_next/static/` |
| API responses in any cache | 0 |
| Connection dropped on an open page | banner: "Offline. No connection since 10:47 AM ET. Scores, prices and research on this screen were loaded earlier and are not current." |
| Navigation while offline | the offline page ("You are offline"); nothing cached is shown as content |
| Connection restored | the requested page loads |
| `/sw.js` and `/offline.html` without a session | 200, `Cache-Control: no-cache` |

Install to a home screen, the iOS standalone window and safe-area behaviour were not exercised: they need a device.

## Lab performance

Chromium, phone profile 390x844, 4x CPU slowdown, 150 ms latency, 1.6 Mbps down, cold cache, service worker blocked,
median of three loads, FIXTURE data. **Lab numbers, not field Core Web Vitals. INP needs real input and was not
measured.** Targets: LCP at or below 2.5 s, CLS at or below 0.1.

| Page | LCP before | LCP now | CLS before | CLS now | Script before | Script now |
|---|---|---|---|---|---|---|
| Home | 3.16 s | 2.35 s | 0.302 | 0.001 | 419 KB | 278 KB |
| Top Picks | 1.80 s | 1.86 s | 0.054 | 0.002 | 413 KB | 254 KB |
| JARVIS | 1.75 s | 1.76 s | 0.045 | 0.000 | 414 KB | 247 KB |
| Parlay Builder | 1.84 s | 2.18 s | 0.587 | 0.015 | 392 KB | 247 KB |
| Player Props | 2.82 s | 1.82 s | 0.071 | 0.086 | 405 KB | 253 KB |
| Today's Games | 2.69 s | 2.12 s | 0.302 | 0.001 | 405 KB | 254 KB |

Before, four of the six pages missed a target (Home on both; Today's Games on both; Parlay Builder on layout shift;
Player Props on LCP). Now all six are inside both.

What moved the numbers: the chart library (129 KB compressed) is loaded only when a chart is opened; the server sends
the app's top bar instead of the single word "Loading…"; the page keeps its footer below the first screen while data
loads; the score strip, the Top Picks edition line, the Player Props quote status and the Parlay Builder's game strip
reserve their height.

Honest notes: Parlay Builder's LCP is 0.34 s slower in this measurement (inside the target; with its height
reserved, a later and larger element becomes the "largest" paint). First Load JS reported by the build: Home 329 to
178 kB, Player Props 303 to 152 kB; the game, player, results and Kalshi pages still carry the chart library (297 to
358 kB) because they draw charts on arrival. During the work a first version of the "Read more" control and the phone
filter button made layout shift worse on two pages (0.42 and 0.52); this measurement found it and it was fixed before
the final numbers.

## A correction to the baseline at 320px

WebKit reported what Chromium's phone emulation had hidden: at 320px five things were wider than the screen (the
JARVIS page, the JARVIS composer row, the scoreboard strip's day buttons, the Live Games day buttons, the player page
status line). Chromium's emulation widens the layout to fit such content and scales the page down, so the baseline's
"0 overflows at 320px" was wrong, and its 320px page lengths were measured on a wider layout. All five are fixed.
The audit script no longer lets a clipping ancestor hide cut-off content, and WebKit is part of every run.

## WebKit console

On Home, WebKit logs "Fetch API cannot load … due to access control checks" for requests that are cancelled when the
script leaves the page as soon as the heading appears. Chromium logs nothing and the same requests succeed when the
page stays open. Not counted as a failure; to be confirmed on a physical iPhone.

## Not tested

* Any physical device. Everything above is emulation.
* The on-screen keyboard itself: the tab bar stepping aside and the composer sitting on the keyboard are implemented
  from the `visualViewport` API and have not been exercised by a real keyboard.
* Scroll-following in JARVIS during a slow stream (the mock answers too fast to scroll mid-answer).
* The Home jump bar's landing positions.
* Landscape orientation.
* Safe-area insets on a notched phone (emulation reports none).
* Install to the home screen on iOS and Android.
* Browser back-button behaviour beyond what the smoke suite already covers.
* The real backend, production data volumes, and Server M.
* Field Core Web Vitals and INP.

## Not built (still open from the Pocket directive)

| Item | State |
|---|---|
| Filters in a sheet on Kalshi Markets, Minutes Intelligence and Results | only Player Props converted; the component (`ui/filter-sheet.tsx`) is ready for the others |
| Wide tables as compact expandable rows (`ui/data-table.tsx`, 18 uses) | not started |
| The slip available outside `/parlay-builder` (add a leg from Top Picks or a player page) | not started |
| Parlay Builder as a step flow with compact market rows | not started; rows are still one line per book |
| Game page: swipe between games; default tab renders fewer sections | not started (the sticky score header already existed) |
| Home: compact slate and edition status above the hero; expandable pick rows | not started |
| Universal search across research records, knowledge and JARVIS conversations | not started (search covers pages and players, as before) |
| Notifications and account control in the phone top bar | not started (sign-out is at the end of More) |
| JARVIS: conversation history drawer review, copy-response control, tables inside answers | not started |
| Page transitions | none added, by choice (`DESIGN-SYSTEM.md` section 5) |

## Owner acceptance

The screens of the visual acceptance gate at 390x844 are in `screenshots/before/` and `screenshots/final/`: Home,
Games, game details, player, Top Picks, Market Watch (Kalshi), Research Builder, Parlay Builder, the slip (in place
and full review), JARVIS, More, plus the Player Props filter sheet, the offline page and the install guide.

## 2026-12-10: after the audit fixes (frontend items F1 to F13, page security headers)

Checked in emulation, FIXTURE data. Not a physical phone.

| Check | Result |
|---|---|
| Browser smoke suite, fresh fixture API (Chromium) | 3942 passed, 0 failed. The focus check the cloud session saw fail on 12-09 (audit F0) passed here |
| 46 routes x 6 widths (320 to 768), Chromium | 276 page loads, 0 with horizontal overflow, 0 console errors (Content-Security-Policy on) |
| 46 routes x 6 widths, WebKit | 276 page loads, 0 with horizontal overflow; 8 "Fetch API cannot load" messages on Home, the same cancelled-request messages described under "WebKit console" above |
| Sign-in redirect, Chromium and WebKit | backslash, double-slash and tab forms land on Home; a normal path is kept |

Found and fixed during this run: the longer label "Projected (not official)" widened two phone pages (a game page
and the Research Builder drawer); the label now wraps. Not exercised by any test: the live "Delayed" state after 90
seconds of silence, the refresh on reopening an installed app, pinch-zoom with the tab bar, "Show 50 more" on My slips
beyond the fixture's few slips.
