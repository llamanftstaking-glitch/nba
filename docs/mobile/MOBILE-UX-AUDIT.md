# Mobile UX audit — GIZER NBA before Project Pocket

Audited 2026-12-08 on `main` at `d264a7c` (the 0.11.0 in-progress snapshot; the frontend equals production 0.10.2).

## How it was measured

* A production build of `apps/web` served locally against `e2e/mock-api.mjs`. **All numbers and pictures show FIXTURE
  data**, not production data: real slates are longer (9 to 12 games against 3 here), so every page-length figure
  below understates production.
* Rendered in Chromium through Playwright 1.60 with touch, a phone user agent and device scale 2, signed in as the
  fixture owner. Script: `apps/web/e2e/mobile-audit.mjs`. Raw results: `docs/mobile/data/baseline-metrics.json`.
* 46 routes at six viewports: 320x568, 375x667, 390x844, 393x852, 430x932, 768x1024. 276 page loads, 0 console
  errors, 0 failed renders.
* Screenshots: `docs/mobile/screenshots/before/` (390x844, plus 320x568 for Home and JARVIS).
* A second, code-level audit (components, breakpoints, bundle sizes) was run in parallel; its findings are cited as
  "code audit" and were read from source, not rendered.

**Limits.** This is emulation. No physical iPhone or Android device was used, WebKit was not run for the baseline, the
on-screen keyboard cannot be emulated (keyboard findings come from the code), and landscape was not captured. Core
Web Vitals were not measured: the script and API weights below are transfer sizes, not LCP, INP or CLS.

## What the measurements say

The app is not broken on a phone in the ways a quick check looks for. The existing responsive work holds:

| Check | Result at the five phone widths |
|---|---|
| Horizontal page overflow | 0 of 230 page loads |
| Text below 13px | 0 elements on any route |
| Console errors, failed renders | 0 |
| Touch targets under 44px | 94 of 1,561 at 390px (6%); 139 of 1,561 at 320px (9%). Most are 16 to 20px checkboxes, inline name links at 20 to 24px tall, and narrow single-word tabs |

So the owner's complaint is not about clipped text or tiny type. It is about **structure**: where things are, how
much of the screen is spent before content starts, and how far the thumb travels. Those are the findings below.

At 768x1024 the picture changes: 711 targets under 44px (the tablet gets the phone shell with 36px desktop controls)
and the Parlay Builder is clipped by 52px with no way to scroll to it.

## Findings

Severity: **P0** blocks daily use, **P1** makes a core task slow or confusing, **P2** is friction.

### Navigation

| # | Sev | Finding | Evidence |
|---|---|---|---|
| N1 | P0 | The two workspaces the owner uses most, Parlay Builder and JARVIS, are not tabs. They are buttons in a top bar that is not sticky below 768px, so after the first scroll neither is reachable without scrolling back up. | `before/390x844-home.jpg`; `app-shell.tsx` (`md:sticky`) |
| N2 | P0 | The tab bar is Home, Games, Props, Parlays, More. Props and Parlays are two of five tabs for read-only lists, while the builder that uses them has none. | `lib/nav.ts` `MOBILE_NAV` |
| N3 | P1 | More opens a sheet of 36 links in two columns under the desktop's group names (Command Center, Player Intelligence, My Research, System, Also). Two-column lists are scanned in a Z and the labels wrap to two lines at 320px. | smoke screenshot `more-sheet` |
| N4 | P1 | `/parlay-builder` has no tab bar at all: it is a separate layout whose only way out is a back chevron to Home. On a phone it feels like leaving the app. | `before/390x844-parlay-builder.jpg`; `app/parlay-builder/layout.tsx` |
| N5 | P1 | A tab is lit only on its exact page. Open a game from Games and the Games tab goes dark and More lights up, so the bar stops saying where you are. | `app-shell.tsx` `mobileActive` |
| N6 | P2 | `/live/top-picks` is in no menu; it is reachable only from the tabs inside the live pages. | code audit |
| N7 | P2 | The account control is desktop only; on a phone, sign-out is at the bottom of More. Acceptable, but nothing says so. | `AccountMenu` `hidden lg:block` |

### Chrome before content

| # | Sev | Finding | Evidence |
|---|---|---|---|
| C1 | P0 | Every page starts with three stacked bars: top bar (56px), date row (50px), scoreboard strip (about 117px open). With the 64px tab bar, **287 of 844px (34%) is chrome at 390x844 and 287 of 568px (51%) at 320x568** before the page's own title. | `before/390x844-picks.jpg`, `before/320x568-home.jpg` |
| C2 | P0 | Top Picks shows **zero picks on the first screen** at 390x844: chrome, then a five-line description, a status line, a tab row, a "Slip-ready" control and a five-line note about it. | `before/390x844-picks.jpg` |
| C3 | P1 | The date row and the scoreboard strip appear on every page, including JARVIS, CORTEX, Settings, Agents and Model Registry, where neither does anything. | `before/390x844-jarvis.jpg` |
| C4 | P1 | Page ledes are written for a wide screen. On a phone a 40-word explanation above the content is a screen of reading before the first number. Seen on Top Picks, JARVIS, Player Props, Parlay Builder. | screenshots |

### Page length

Screens of scrolling at 390x844 (fixture data; production is longer):

| Route | Screens at 390 | at 320 |
|---|---|---|
| `/players/9001` | 10.9 | 14.7 |
| `/games/FIX-G1` | 10.7 | 15.7 |
| `/` Home | 8.1 | 13.6 |
| `/results` | 7.9 | |
| `/admin/ai-budget` | 6.6 | |
| `/research/daily` | 6.2 | |
| `/parlay-builder` | 5.5 | 8.4 |
| median of all 46 routes | 2.6 | 3.6 |

| # | Sev | Finding |
|---|---|---|
| L1 | P0 | Home is 8 screens with a 3-game fixture slate. It stacks a hero scoreboard, every game, editions, picks, warnings and system status in one column with no way to jump between them. |
| L2 | P1 | The game page and the player page are each over 10 screens. Their tabs exist but the default tab renders most sections at once. |
| L3 | P1 | Tables with 9 to 13 columns become stacked label/value blocks below 1024px (`ui/data-table.tsx`), 3 to 5 lines per row, with no sorting and no column priority. Only 5 of 18 uses cap the row count (code audit). |

### JARVIS

| # | Sev | Finding | Evidence |
|---|---|---|---|
| J1 | P0 | The conversation is a fixed-height box inside a scrolling page: `min-h-[560px]` overrides the `100dvh` height on any phone with less than about 890px of height, so the composer starts below the fold and the page and the thread both scroll. At 390x844 the composer is cut by the tab bar. | `before/390x844-jarvis.jpg`; `app/(app)/jarvis/page.tsx:344` |
| J2 | P0 | No keyboard handling anywhere: no `visualViewport`, no `enterKeyHint`. Enter always sends, so a phone cannot type a second line. | code audit, `components/jarvis/conversation.tsx:275-280`. Not rendered: the keyboard cannot be emulated |
| J3 | P1 | `scrollIntoView` runs on every streamed chunk, pulling the reader to the bottom while they read up the thread. | `conversation.tsx:219-221` |
| J4 | P1 | In one 320x568 capture the JARVIS page was scrolled sideways (text cut at the right edge, header cut at the top). The metrics run did not reproduce a page overflow, and `body { overflow-x: hidden }` would hide one. Treated as unconfirmed; to be re-tested after the composer work. | `before/320x568-jarvis.jpg` |
| J5 | P2 | The panel composer has no bottom safe-area padding. | code audit, `panel.tsx:52` |

### Parlay Builder and research slip

| # | Sev | Finding | Evidence |
|---|---|---|---|
| B1 | P0 | The slip opens only as a full-screen dialog. There is no way to glance at the legs while browsing markets; opening it hides the page, closing it loses your place in the list. | `builder.tsx:386-411` |
| B2 | P1 | A market row stacks one full-width line per book: about five lines per player and stat with four books. A game's Popular list (20 rows) is several screens. | code audit, `components/parlay/markets.tsx:161` |
| B3 | P1 | Three scrolling tab rows stacked (games, views, stat categories) with hidden scrollbars and words cut mid-letter at the edge ("Top", "A"). Nothing shows there is more. | `before/390x844-parlay-builder.jpg` |
| B4 | P1 | The slip lives only on `/parlay-builder` (`SlipProvider` is scoped to that route). A pick seen on Top Picks or a player page cannot be added from there. | code audit |
| B5 | P1 | At 768 to 1279px the market grid needs 800 to 1,125px, has no scroll wrapper and is cut by the body rule: 52px clipped at 768x1024 including the expand button. | measured: `pageOverflow` 52 |
| B6 | P2 | The older Research Builder's drawer sits at `bottom-14` (56px) over a 64px tab bar, so 8px of it is under the bar, more with a home-indicator inset. | measured: drawer top 743, nav top 779, drawer height 45 |

### Touch

| # | Sev | Finding |
|---|---|---|
| T1 | P1 | Checkboxes are 13 to 20px with no enlarged hit area: Player Props (quoted only), Injuries (material only), Research Builder (watchlist), My Following, Parlay Builder book filters. |
| T2 | P1 | Player and team name links in lists are 20 to 24px tall: Lineups, Minutes, Teams (8 on one screen), Markets, Injuries. |
| T3 | P2 | Short tab labels are 17 to 31px wide at 44px tall on the player and comparison pages (stat tabs such as "3s"). |
| T4 | P2 | 126 or more `title` attributes hold explanations that touch cannot open (code audit). |
| T5 | P2 | Three different breakpoints decide "mobile": the shell and `DataTable` at 1024px, several tables at 1280px, touch sizing at 768px. A tablet gets the phone shell with 36px controls: 711 targets under 44px at 768x1024. |

### Performance (transfer sizes, not vitals)

| # | Sev | Finding | Evidence |
|---|---|---|---|
| P1 | P1 | Every signed-in route prerenders as the single word "Loading…": the whole shell sits under one `Suspense` because it reads `useSearchParams`. Nothing paints until the script bundle has run. This is the largest Core Web Vitals item. | code audit, `app/(app)/layout.tsx` |
| P2 | P1 | About 390 to 450 KB of script transferred on every route measured (uncompressed sizes are larger). The chart library is one 129 KB gzip chunk on nine routes; Home loads it for a single shared row component. | measured `jsKB`; code audit build output |
| P3 | P2 | 4 to 12 API calls per page, no duplicates found. Polling pauses when the tab is hidden, except the game page's event stream and its 15 s fallback. | measured `apiCalls`, `apiDup`; code audit |
| P4 | P2 | No route-level code splitting (`next/dynamic` is not used anywhere). | code audit |

### Installable app

Manifest, icons and iOS head tags exist (`display: standalone`, `start_url: /live`). There is no service worker, by
an earlier written rule that D-047 now lifts, so there is no offline screen, no install guidance and no "you are
offline, this is the last verified state" treatment.

### Back button and state

Not measured in this pass. From the code: tabs and filters on most pages are in the URL, so back restores them; the
Results filters are not (`PROJECT-STATE.md`, known limitation); the Parlay Builder keeps its game and view in the URL
and its slip in local storage. To be tested per milestone in `TEST-REPORT.md`.

## Where the existing design already works

Worth keeping, so the redesign does not undo it: nothing below 13px; no horizontal page scroll on phones; one
overlay primitive with correct focus handling; honest status wording on every score and estimate; 44px controls on
most buttons; a bottom tab bar and a More sheet that already exist and only need the right contents.

## What Pocket did about it

| Findings | State after the work (see `TEST-REPORT.md`) |
|---|---|
| N1 to N5, C1, C3, B6 | Fixed (shell) |
| C2, C4 | Fixed (two-line intros; Top Picks shows picks on the first screen) |
| L1 | Eased with a jump bar; Home is still long |
| J1, J2, J4 | Fixed and probed in both engines |
| J3, J5 | Implemented; not verified by a rendered test |
| B1, B3, B5 | Fixed (slip bar with three states; tab-row fade; grid scrolls in its own region) |
| B2, B4 | Open |
| T1, T2, T3, T5 | Fixed for what the audit found (94 to 11 small targets on phones, 711 to 98 on a tablet) |
| T4 | Open (`title` attributes) |
| L2, L3, N6, N7 | Open |
| P1 | Eased: the server now sends the top bar; pages still render in the browser |
| P2, P4 | Charts load on demand; lab LCP and CLS inside target on six pages |
| P3 | Unchanged |
| Installable app | Service worker, offline page, offline banner, install guide; not verified on a device |
