# Parlay Builder (Project Parlay Pro) — frontend

Status: IMPLEMENTED in `apps/web`, TESTED against the e2e mock API (FIXTURE data). The types, the mock and the UI
follow the response shapes of the backend branch `feature/parlay-pro-api` (`apps/api/gizer/api_parlay.py`, 0.9.0),
read from its source. NOT VERIFIED against a running real backend.
Research and paper testing only: a slip is a list of observations to study; nothing places or submits anything.

Route: `/parlay-builder` (own layout, outside the app shell). Opened from the **Parlay Builder** button in the top bar
next to Ask JARVIS; it is an ordinary link, so it also works opened in its own browser tab. The left sidebar menu is
unchanged (the smoke suite compares it with `main` and checks it again after leaving the builder).

## Layout

| Width | Layout |
|---|---|
| ≥ 1280px | Slim header, then three columns that scroll independently: games and books (272px, 304px from 1536px), workspace, research slip (352px, 400px from 1536px) |
| < 1280px | Slim header; a sticky bar with the date control (phones) and a game strip that scrolls sideways; the workspace; book filters in a disclosure below the rows; a fixed bottom bar "Slip · N legs" that opens the slip as a Radix Dialog (full screen on phones, a 440px drawer from 768px) |

Header: back link (chevron + GIZER NBA wordmark, to `/`), the page's only `h1` "Parlay Builder", the date selector
(from 768px; on phones it sits in the sticky bar), a Research Builder link (≥1024px), Ask JARVIS.

## Components (`apps/web/components/parlay/`)

| File | What it shows | Data |
|---|---|---|
| `builder.tsx` | Layout, URL state (`?date`, `?game`, `?view`, `?cat`), workspace tabs, Market comparison, "Fetch FanDuel prices" (owner), slip bar and dialog | `GET /parlay/slate`, `POST /parlay/games/{id}/odds-api/refresh` |
| `games.tsx` | Slate rows (team-colour bar, logos, scores or tip-off ET, LIVE / Final), phone game strip, book filters, matchup header with lineup status | slate `games[]`, `providers[]` |
| `markets.tsx` | Category tabs' panel: one compact row per player market (headshot, name, team, lineup status and role, injury, line, over/under buttons per book from `books.<book>.main_line`, unlabelled pairs stated, model estimate); Alternates: one row per ladder line; Game lines from `game_markets`; expandable research | `GET /parlay/games/{id}/markets?category=`, `GET /parlay/players/{id}/research?stat=`, `GET /parlay/compare` |
| `slip.tsx`, `slip-store.tsx` | Research slip: legs (player, side and line, book, price, observation time, remove), clear all, slip check, saved slips, save to paper ledger, Ask JARVIS; the live region | `POST /parlay/slip/evaluate`, `GET/POST /parlay/slips`, `POST /parlay/slips/{id}/delete`, `POST /paper/tickets` |
| `scanners.tsx` | A scanner's latest run (games analysed, markets evaluated, qualified, rejected, missing data, run time, trigger) and its records grouped by game: records, summaries and abstentions with their reasons; validation demotions | `GET /scanners`, `GET /scanners/{id}/results?date=` |
| `model.ts` | Pure helpers: leg construction, leg and observation text | — |

Workspace tabs: Game markets · All player research (`master_leg`) · Top one per game (`top_one`) · Top two per game
(`top_two`) · Market comparison (book-by-book table of the selected game plus the `market_coverage` scanner). The
Research Builder is a link to `/builder`, not a tab. Categories come from the API, including the additive `defense`.

## What each number is

* **Prices** are observations as the book published them, in American odds (the API converts Kalshi cents; Kalshi
  YES is the over and NO the under of the equivalent half-point line). Each player leg carries its book's
  `observed_at`. Prices are never combined: the slip shows "Combined quote: UNAVAILABLE" with the API's note.
* **Model estimates** (orange) come only from the API (`model` on a market or ladder line, `selections` and the
  projection interval in research, `joint_prob` from the evaluation). A market without one says "No model estimate".
  The browser computes no probability.
* A player leg is sent as its `market_observation_id`; the API matches it to the edition's selection (same book,
  line and side) or says why it cannot. A game line is sent as its `selection_id`. A paper ticket is offered only
  when the evaluation matched every leg to a selection, and is built from those selection ids.
* **History** is descriptive: averages count appearances, games not played are listed separately ("Did not play:
  N team games listed", with the most recent reason), sample sizes are shown, and the API's caveat that a historical
  frequency is not a probability is printed under the table.
* DraftKings "Total X" pairs without a side label are stated ("2 prices, side not labelled — not shown as over or
  under") and have no add button.

## FIXTURE data (mock only)

Everything in `apps/web/e2e/mock-api.mjs` under "Parlay Pro (FIXTURE)": the three fixture games, the fixture players
(plus Players G, H, I and K that exist only in this section), every price, the Kalshi rule text, the provider list
(Kalshi and "DraftKings (via ESPN public data)" connected; FanDuel "Not connected (needs the free Odds API key)";
Fanatics "Not connected (no free source)"), saved slips, scanner runs and records, and the FanDuel refusal ("The
Odds API is not configured (no key)."). Model numbers are the existing fixture selections. Two FIXTURE conventions
exist only in the mock: the fixture book "FIXTUREBOOK" stands for DraftKings, and the two fixture models are treated
as validated in the slip evaluation so the joint-probability path renders.

## Notes on the real API (from reading `feature/parlay-pro-api`)

* `GET /parlay/players/{id}/research` → `minutes` keeps only the keys `proj_min, band_low, band_high, classification,
  tier, l5, l10`, but `slate_minutes` rows name the band `proj_min_low` / `proj_min_high`; the band will therefore be
  missing. The page reads either name and says "band not available" otherwise.
* `usage.l10_mean` is rounded to one decimal; if the stored usage is a fraction (0.28) that loses the value. The page
  shows a value ≤ 1 as a fraction times 100, otherwise as a percentage.
* `JarvisContextInput` carries one `selection_id`, so "Ask JARVIS about this slip" passes `game_id`, `player_id` and
  the first matched selection id, and pre-fills the question with every leg and its observation or selection id.
* `/performance/strategies` gained new groups (single, top_one, top_two, sgp, cross, 2–5 legs, effective n); the
  Strategy Performance page was not changed in this branch.

## Accessibility notes

* Tabs (workspace and categories) are the tabs pattern: roving tabindex, arrow keys and Home/End, `aria-controls`
  pointing at a `tabpanel` labelled by the selected tab; a category the game lacks stays visible with
  `aria-disabled` and is skipped by the arrow keys. The shared `Tabs` primitive gained `idBase`, `disabled` and
  `tight`; existing callers are unchanged. Tab buttons are now positioned, so a visually hidden hint inside a
  scrolling tab row cannot widen the page.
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

* Phone rows are tall (three lines plus a line per book); a game with many players needs a lot of scrolling.
* "Projected — not official" is repeated on every row of a team whose lineup is projected; it is required wording but
  visually loud.
* Model intervals wrap under the estimate in the desktop model column.
* Expanded research on a phone is long (averages, game log, minutes, model, books, history in one column).
* The workspace tab row is cut at the right edge on phones (it scrolls sideways; there is no scroll hint).
* A slip loaded from a saved slip has no observation times (the API stores leg references and an evaluation snapshot).
* No real-backend run, no screen-reader pass, no forced-colours check.
