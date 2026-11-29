# Parlay Builder (Project Parlay Pro) — frontend

Status: IMPLEMENTED in `apps/web`, TESTED against the e2e mock API only (FIXTURE data). NOT VERIFIED against the real
backend: the `/parlay/*` and `/scanners*` endpoints are being built in parallel to the shared build contract.
Research and paper testing only: a slip is a list of observations to study; nothing places or submits anything.

Route: `/parlay-builder` (own layout, outside the app shell). Opened from the **Parlay Builder** button in the top bar
next to Ask JARVIS; it is an ordinary link, so it also works opened in its own browser tab. The left sidebar menu is
unchanged (the smoke suite compares it with `main` and checks it again after leaving the builder).

## Layout

| Width | Layout |
|---|---|
| ≥ 1280px | Slim header, then three columns that scroll independently: games and books (272px, 304px from 1536px) · workspace · research slip (352px, 400px from 1536px) |
| < 1280px | Slim header; a sticky bar with the date control (phones) and a game strip that scrolls sideways; the workspace; book filters in a disclosure below the rows; a fixed bottom bar "Slip · N legs" that opens the slip as a Radix Dialog (full screen on phones, a 440px drawer from 768px) |

Header: back link (chevron + GIZER NBA wordmark, to `/`), the page's only `h1` "Parlay Builder", the date selector
(from 768px; on phones it sits in the sticky bar), a Research Builder link (≥1024px), Ask JARVIS.

## Components (`apps/web/components/parlay/`)

| File | What it shows | Data |
|---|---|---|
| `builder.tsx` | Layout, URL state (`?date`, `?game`, `?view`, `?cat`), workspace tabs, Market comparison, slip bar and dialog | `GET /parlay/slate` |
| `games.tsx` | Slate rows (team-colour bar, logos, scores or tip-off ET, LIVE / Final), phone game strip, book filters, matchup header with lineup status | slate `games[]`, `providers[]` |
| `markets.tsx` | Category tabs' panel: one compact row per market (headshot, name, team, lineup and injury words, line, price buttons per book, model estimate) and the expandable research | `GET /parlay/games/{id}/markets?category=`, `GET /parlay/players/{id}/research?stat=`, `GET /parlay/compare` |
| `slip.tsx`, `slip-store.tsx` | Research slip: legs (player, side and line, book, price, observation time, remove), clear all, slip check, saved slips, save to paper ledger, Ask JARVIS; the live region | `POST /parlay/slip/evaluate`, `GET/POST /parlay/slips`, `POST /parlay/slips/{id}/delete`, `POST /paper/tickets` |
| `scanners.tsx` | A scanner's latest run (games analysed, markets evaluated, qualified, rejected, missing data, run time) and its records grouped by game, with abstention reasons | `GET /scanners`, `GET /scanners/{id}/results?date=` |
| `model.ts` | Pure helpers: reading a book quote in any of its shapes, price text, side text, leg construction | — |

Workspace tabs: Game markets · All player research (`master_leg`) · Top one per game (`top_one`) · Top two per game
(`top_two`) · Market comparison (book-by-book table of the selected game plus the `market_coverage` scanner). The
Research Builder is a link to `/builder`, not a tab.

## What each number is

* **Prices** are observations as the book published them: American odds, or cents for a Kalshi contract. Each slip
  leg carries its `observed_at`. Prices are never combined: the slip shows "Combined quote: UNAVAILABLE" unless the
  API returns a verified combined quote.
* **Model estimates** (orange) come only from the API (`model` on a market, `model` in research, `joint_prob` from the
  evaluation). A market without one says "No model estimate". The browser computes no probability.
* A leg carries a `selection_id` only when the edition's selection has exactly this quote's side and threshold;
  otherwise the slip sends the `market_observation_id` and the API reports that the leg has no model probability.
  Kalshi "25+" against a selection at "Over 24.5" is not matched in the browser: interpreting a contract is the
  backend's job.
* **History** is descriptive: averages count appearances, a game not played is never a zero ("Did not play" column),
  sample sizes are shown ("5 of 5"), and the page says that past results are not a probability.
* Lines that ESPN publishes without a side label are stated ("2 prices, side not labelled — not shown as over or
  under") and have no add button.

## FIXTURE data (mock only)

Everything in `apps/web/e2e/mock-api.mjs` under "Parlay Pro (FIXTURE)": the three fixture games, the fixture players
(plus Players G, H, I and K that exist only in this section), every price, the Kalshi rule text, the provider list
(Kalshi and "DraftKings (via ESPN public data)" connected; FanDuel "Not connected (needs the free Odds API key)";
Fanatics "Not connected (no free source)"), saved slips, scanner runs and records. Model numbers are the existing
fixture selections; nothing new was invented for them.

## Not yet backed by the real API / deviations from the contract

* The real `/parlay/*` and `/scanners*` endpoints were not available to this build; the page is verified only against
  the mock.
* `books` per market: the contract writes `books: {Kalshi: {…obs}}`, which cannot hold both sides of an over/under.
  The client accepts a single observation, a list of observations, or `{sides: {over, under, yes, unlabelled}}`
  (the mock uses `sides` for DraftKings and a single observation for Kalshi).
* `model.side` and `model.threshold` were added (optional) so the estimate can say what it is for ("Model, Over
  24.5"); without them the side is not shown and no selection is attached to a leg.
* Optional fields the contract does not list: `record` on a team (shown only when present), `label` on a market and
  on a scanner record, `definition` and `notes` on research.
* The evaluate response shape is not fixed in the contract; the client reads `valid`, `validation[]`, `legs[]`
  (`eligible`, `reason`), `joint_prob/low/high`, `joint_unavailable_reason`, `shared_dependencies[]`, `combined_quote`,
  `combined_quote_label`, `warnings[]`.
* `GET /scanners` and `GET /parlay/slips` are accepted as a bare array or as `{items: [...]}`.
* The Game category puts game lines in `players[]` with `player_id: null`.
* JARVIS context: `JarvisContextInput` carries one `selection_id`, so "Ask JARVIS about this slip" passes `game_id`,
  `player_id` and the first selection id, and pre-fills the question with every leg and its selection or observation
  id. Passing all ids as structured context needs a backend change (not made).

## Accessibility notes

* Tabs (workspace and categories) are the tabs pattern: roving tabindex, arrow keys and Home/End, `aria-controls`
  pointing at a `tabpanel` labelled by the selected tab; a category the game lacks stays visible with
  `aria-disabled` and is skipped by the arrow keys. The shared `Tabs` primitive gained `idBase`, `disabled` and
  `tight`; existing callers are unchanged.
* Price buttons are toggle buttons (`aria-pressed`) with a full name ("Add FIXTURE Player A Over 24.5 PTS, DraftKings
  -115 to the slip"); ≥ 44px tall on phones. The expand control has `aria-expanded` and `aria-controls`.
* A polite live region announces every slip change ("Added …. Slip has 3 legs.").
* The phone slip is a Radix Dialog: focus moves in, is trapped, Escape closes it and focus returns to the slip bar.
* One `h1`; `h2` for Games, the game, the slip and scanner titles; `h3`/`h4` inside. Skip link first.
* Nothing renders below 13px; no page overflow at 320, 390 and 430px (asserted by the smoke test).
* Storage (`gizer.parlay.slip.v1`, `gizer.parlay.books.v1`) is wrapped in try/catch; without it the slip lasts for the
  visit.

## Screenshots (`screenshots/`, deviceScaleFactor 2, FIXTURE data, DET @ ORL set live by the mock)

`desktop-1440-slip.png`, `desktop-1440-player-expanded.png`, `desktop-1440-top-one.png`,
`desktop-1440-market-comparison.png`, the same four at 1920, and `mobile-390-games.png`,
`mobile-390-category-rows.png`, `mobile-390-player-expanded.png`, `mobile-390-slip.png`.
Regenerate: mock API and app running, then `SMOKE_ONLY=parlay-shots node e2e/smoke.mjs`.

## Remaining weaknesses

* Phone rows are tall (three lines plus a line per book); with many players a game needs a lot of scrolling. A
  denser phone row (books side by side) was not tried.
* "Projected — not official" is repeated on every row of a team whose lineup is projected; it is required wording but
  it is visually loud.
* Model intervals wrap under the estimate in the 116px desktop column.
* Expanded research on a phone is long (averages, game log, minutes, model, books, history in one column).
* The workspace tab row is cut at the right edge on phones (it scrolls sideways; there is no scroll hint).
* No real-API verification, no screen-reader pass, no forced-colours check.
