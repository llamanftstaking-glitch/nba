# Market observations (Parlay Pro, 0.9.0)

One append-only table, `market_observations` (migration 0009), holds what each market source listed, normalised
side by side. Code: `apps/api/gizer/markets.py` (normalisation, change classification, reading),
`providers.EspnCoreProvider` (DraftKings adapter), `ingestion.ingest_draftkings` / `ingestion.fetch_oddsapi_game`,
and the Kalshi mirror inside `kalshi.observe()`. Decision: D-042 (free sources only).

Every observation is something **our server polled**. Nothing here is real-time, and "first observed" is our first
observation, never an opening price.

## Sources

| Source | Book shown | How | Cadence | Status |
|---|---|---|---|---|
| Kalshi public market data | Kalshi | Mirrored from the existing read-only observation pass (`kalshi.observe`); the Kalshi tables are unchanged | Every market watch (default 5 minutes while a game tips within 14 hours) | VERIFIED live 2026-11-29 (5,770 contracts, 11,540 YES/NO observations on the first pass, 667 changed rows on the next) |
| DraftKings via ESPN's public core API | DraftKings (UI: "DraftKings (via ESPN public data)") | `sports.core.api.espn.com/v2/sports/basketball/leagues/nba/events/{id}/competitions/{id}/odds/100/propBets?limit=1000&page=N` (ESPN provider id 100 = DraftKings; other provider ids returned 404 for props) | With the market watch, at most once per game per `GIZER_ESPN_DK_MIN_INTERVAL_MINUTES` (default 10), only scheduled games tipping within 14 hours; no separate poller | VERIFIED live 2026-11-29 (numbers below) |
| The Odds API (FanDuel, DraftKings) | FanDuel / DraftKings | Only when `GIZER_ODDS_API_KEY` is configured; **on demand**, per game (`POST /parlay/games/{id}/odds-api/refresh`) or for every game still before tip-off (`POST /parlay/odds-api/refresh-all`, refused unless the remaining credits cover all of them), owner only; a fetch that stores new quotes queues one `update` edition | Never polled automatically; refused before any credit-costing request when the month's remaining credits (free tier 500) do not cover the 11-market request | NOT VERIFIED live (no key) |
| The Odds API, daily job (D-051) | FanDuel / DraftKings | Same key. **Scheduled once a day** at 14:40 ET (job `fanduel_daily`): only the markets in `GIZER_ODDS_API_DAILY_MARKETS` (default points and rebounds), every game not yet started, all or nothing against the monthly credit cap | Once a day (scheduled, not real-time) | IMPLEMENTED, TESTED with a scripted provider; NOT VERIFIED against the live service |
| Fanatics | — | No free source exists | — | Shown as "Not connected" |

Game lines (spread, total, moneyline) continue to come from the ESPN scoreboard odds already ingested into
`odds_snapshots` (the scoreboard attributes them to DraftKings).

## Row fields
`provider, book, provider_market_id, game_id, player_id, team_id, opponent_team_id, market, stat, contract
(over_under | milestone | yes_no | spread | moneyline), side (over | under | yes | no | home | away | unlabelled),
threshold, comparator (gt | gte | lt | lte), price_american, price_decimal, price_format, status
(open | suspended | closed | unknown), rules_text, original_description, source_updated_at, observed_at, change`
plus additive fields `interpretation` (normalized | unlabelled | ambiguous | unsupported | unmatched),
`interpretation_note`, `source_ref`, `quote_snapshot_id` (the `odds_snapshots` row written from it, if any).

## Change classification and dedupe
Each row is compared with the previous observation of the same `(provider, provider_market_id, side)`:
`new` (first seen) → `threshold` (line moved; takes precedence) → `status` → `price` → `same`.
Unchanged rows are not re-inserted, except a heartbeat row (`change = same`) when the last stored row is older
than 6 hours (`markets.HEARTBEAT_HOURS`). After a **complete** DraftKings fetch (every page read), a market that was
open and is no longer listed gets a `status = unknown` row ("not listed in the latest complete fetch"): we do not
know whether the book closed, suspended or removed it. The table has immutability triggers (no UPDATE, DELETE or
TRUNCATE); corrections are new rows.

## DraftKings normalisation (conservative)
* **Milestones ("N+")** are one-sided: the player records N or more. Stored as `contract = milestone`,
  `side = over`, `comparator = gte`, `threshold = N`. Each rung is its own market (`{event}:{type}:{athlete}:{N}+`).
* **"Total X" lines** arrive as two items with the same target and **no side label**. They are stored with
  `side = unlabelled`, `interpretation = unlabelled`, and are **never** quotes, never model input and never shown as
  over or under (the board shows them as an unlabelled pair of prices). Their identity is the type and athlete plus
  the item's order in the payload (`:u1`, `:u2`), so a line move is a `threshold` change.
* **Ladder checks.** A milestone ladder (one athlete, one type) is used only when every threshold appears once and the
  implied probability never rises with the threshold. On 2026-11-29 ESPN listed two different ladders under
  "Rebounds Milestones" for several players (for example 4+ at +334 and 4+ at -2300 in one payload, almost certainly a
  period market sharing the name). Such groups are stored as `ambiguous` and nothing in them becomes a quote.
* Period, first-basket, double-double, team-total and game-period items are stored with their wording as `unsupported`.
* **Players** are matched only by the stored ESPN athlete id (`players.espn_id`) and must be on one of the two teams;
  otherwise `unmatched`, never guessed.
* **Quotes for research.** Only normalised milestone rows for the 11 supported stats (pts, reb, ast, fg3m, stl, blk,
  tov, pra, pr, pa, ra) with a matched player and a price become `odds_snapshots` rows: book `DraftKings`, provider
  `espn_dk`, side `over`, line `N - 0.5`, origin `provider`. A rung that disappears (or stops being interpretable)
  gets a price-less row so the research engine never keeps using an old price.
* **Research handling.** DraftKings milestone ladders are handled exactly like Kalshi ladders: quotes are kept per
  line (`research.is_ladder_quote`), each rung is evaluated by the unchanged risk officer, and `mark_main_lines`
  picks one main line per player, stat and book from prices only (break-even closest to 50% on the over side).
  No risk rule, threshold or gate changed (`gizer-risk-1.3`).
* `lastUpdated` is stored as `source_updated_at` exactly as published. On 2026-11-29 it was observed up to about two
  hours **ahead** of our clock, so it is not used for freshness; freshness uses our observation time and the provider
  call log.

## Unofficial-feed risk
ESPN's core API is undocumented and unauthenticated. It can change shape, be rate-limited or disappear without
notice. A 404, a non-JSON body or a missing `items` list is a provider error: it is recorded in `provider_calls`, the
game is skipped and nothing is substituted. The listing is ESPN's presentation of DraftKings prices, not a
DraftKings feed; its terms were not reviewed. Private research only (see DATA-SOURCES.md).

## Live smoke, 2026-11-29 (development database `gizer_props`, 10-game slate)
* 10 games fetched, 19 page requests, 0 failures, 16.4 s.
* 11,326 observations stored (all `new`): 7,409 milestone rows, of which **6,371 normalised quotes**
  (`odds_snapshots` rows appended) and 958 `ambiguous` (colliding rebounds ladders); **1,810 unlabelled rows
  (905 pairs)**; 2,187 unsupported (period, game, special markets).
* **131 athletes matched to players, 0 unmatched.**
* An update edition on the same database then evaluated 12,582 selections (6,431 DraftKings, 6,151 Kalshi) in 36 s:
  763 DraftKings selections `standard`, 1,014 DraftKings main lines, 28 of the 50 ranked top picks from DraftKings.
  Forward accuracy NOT VERIFIED. Timing on Server M NOT VERIFIED.

## Not available
No FanDuel or Fanatics data without a configured key (FanDuel) or any free source (Fanatics); no historical prices
before our first observation; no WebSocket or streaming source.
