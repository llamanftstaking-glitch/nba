# Project Pocket — test report

## Milestone 1: phone shell (2026-12-08, branch `feature/project-pocket`)

Status: IMPLEMENTED, TESTED against the e2e mock (FIXTURE data) in emulation. NOT VERIFIED on a physical phone, NOT
VERIFIED against the real backend, NOT released. Baseline for comparison: `MOBILE-UX-AUDIT.md`.

### What was run

| Check | Command | Result |
|---|---|---|
| Typecheck | `npx tsc --noEmit` | exit 0 |
| Lint | `npx eslint .` | exit 0 |
| Production build | `npx next build` | exit 0 |
| Browser smoke suite (Chromium; desktop 1440x900, phone 390x844, viewer role, PWA, large slate, gallery at seven viewports) | `node e2e/smoke.mjs` | 3937 passed, 0 failed |
| Phone metrics, Chromium, 46 routes x 6 viewports | `node e2e/mobile-audit.mjs <dir> chromium all` | 276 page loads, 0 console errors |
| Phone metrics, WebKit, 46 routes x 6 viewports | `node e2e/mobile-audit.mjs <dir> webkit all` | 276 page loads; see "WebKit console" below |

Raw numbers: `data/baseline-metrics.json` (before) and `data/milestone1-metrics.json` (after, both engines).
Screenshots at identical viewports: `screenshots/before/` and `screenshots/after/`.

The smoke suite's navigation assertions were changed on purpose for D-047: the phone tabs are now asserted as
Home, Games, Builder, JARVIS, More; the More sheet must list each of the 33 non-tab destinations exactly once with
the menu's own labels, and all 33 are opened by tapping; on a phone the Parlay Builder is entered from its tab. The
desktop sidebar is still compared with `main`.

### Results against the acceptance rules in `CLAUDE.md`

| Rule | 320 | 375 | 390 | 393 | 430 | 768 |
|---|---|---|---|---|---|---|
| No horizontal page overflow (Chromium and WebKit) | pass | pass | pass | pass | pass | **fail: `/parlay-builder` 52px** |
| No text below 13px | pass | pass | pass | pass | pass | pass |
| Touch targets under 44px (of about 1,160) | 97 | 94 | 94 | 94 | 94 | 516 |
| Console errors | 0 | 0 | 0 | 0 | 0 | 0 |

* The 768px failure is baseline finding B5 (the Parlay Builder market grid between 768 and 1279px). Not introduced by
  this milestone and not fixed by it; scheduled for milestone 4.
* Touch targets under 44px are unchanged in kind (checkboxes, inline name links, short stat tabs): milestone 6. The
  total number of targets fell from 1,561 to 1,159 because the date control and scoreboard strip no longer repeat on
  every page. At 768px the count fell from 711 to 516 for the same reason; the tablet still gets 36px desktop
  controls (baseline finding T5).
* One element is 1px past the edge at 320px on `/lineups` (a truncated player name). No page overflow results.

### What changed for the owner

| Baseline finding | Before | After |
|---|---|---|
| N1, N2 Builder and JARVIS not tabs | buttons in a top bar that scrolled away | two of the five tabs; top bar sticky |
| N3 More | 36 links, two columns, desktop group names | 33 links, one column, seven groups, 48px rows |
| N4 Parlay Builder outside the app | no tab bar | tab bar present; slip bar sits above it |
| N5 Tab lit only on its exact page | Games goes dark inside a game | a tab stays lit across its section |
| C3 Date row and score strip everywhere | on all 46 routes | date row on the routes that read the date; strip on Home, Today's Games and live pages |
| C1 Chrome before content, 390x844, e.g. Top Picks | 287px (34%) | 172px (20%): top bar 57, date row 50, tab bar 65 |
| C1 on a page with no date, e.g. JARVIS, Settings | 287px (34%) | 122px (14%) |
| J1 JARVIS composer under the tab bar | cut off at 390x844 | fully visible at 320x568 and 390x844 |
| B6 Research Builder drawer under the tab bar | 8px hidden | sits on the bar |

Page length at 390x844 moved little (Top Picks 2.2 to 2.0 screens, Settings 2.4 to 2.1, JARVIS 1.3 to 1.2, Home 8.1
unchanged): this milestone removes chrome and fixes navigation; it does not yet rearrange page content. **Top Picks
still shows no pick on the first screen, and Home is still eight screens.** Those are milestone 3.

### A correction to the baseline at 320px

WebKit reported what Chromium's phone emulation had hidden: at 320px five things were wider than the screen (the
JARVIS page, the JARVIS composer row, the scoreboard strip's day buttons, the Live Games day buttons, the player page
status line). Chromium's emulation widens the layout to fit such content and scales the page down, so the baseline's
"0 overflows at 320px" was wrong and its 320px page lengths were measured on a wider layout. That is why some pages
read as *longer* at 320px after the fix (Home 13.6 to 15.6 screens): they are now laid out at a true 320px. All five
are fixed; both engines now report no page overflow at 320px. The audit script was tightened so a clipping ancestor
no longer hides cut-off content, and WebKit is part of every run from here on.

### WebKit console

On Home, WebKit logs "Fetch API cannot load … due to access control checks" for two API requests. This is how WebKit
reports a request cancelled by leaving the page (the script navigates as soon as the heading appears); the same
requests succeed when the page is left open, and Chromium logs nothing. Not counted as a failure; to be confirmed on
a physical iPhone.

### Not tested

* Any physical device. Everything above is emulation.
* The on-screen keyboard (the tab bar hiding and `data-kb` are implemented from the `visualViewport` API and have
  not been exercised by a real keyboard).
* Landscape orientation.
* Safe-area insets on a notched phone (the CSS uses `env()`; emulation reports zero insets).
* Browser back-button behaviour beyond what the smoke suite already covers.
* Slow network, offline, install to home screen: no service worker exists yet.
* Core Web Vitals.
* The real backend and production data volumes.

### Known defects left open by this milestone

| Where | Defect | Milestone |
|---|---|---|
| JARVIS, 320px | the Send button overlaps the composer's right border by a few pixels; the status word touches the history button; the fourth tab is cut at the edge with no hint that the row scrolls | 2 |
| JARVIS | Enter sends (no newline on a phone); streaming scrolls the reader to the bottom | 2 |
| Top Picks, Home | no research content on the first screen; long ledes | 3 |
| Parlay Builder | slip is full-screen only; market rows are tall; 768 to 1279px grid clipped | 4 |
| Scoreboard strip, under 360px | day names shortened to "Yest" and "Tmrw" to fit; acceptable but not pretty | 3 |
| Phone top bar | no notifications or account control (sign-out is at the end of More) | 3 |

### Owner acceptance

The ten screens of the visual acceptance gate at 390x844, before and after, are in `screenshots/`: Home, Games, game
details, player, Top Picks, Market Watch (Kalshi), Research Builder, Parlay Builder, JARVIS, More (after only: the
More sheet was not captured in the baseline run). The expanded research slip is unchanged in this milestone and is
part of milestone 4.

Not merged to `main` and not promoted until the owner approves these.
