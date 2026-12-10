# Data sources

Reachability below was checked from the development sandbox on 2026-11-24 unless a row gives another date.
"VERIFIED" means a live call succeeded and its payload was parsed by the adapter. Rows for ESPN, The Odds API and
the official injury report were corrected on 2026-12-10 (D-045, D-048, D-049).

| Source | Used for | Access | Status | Rights / risk |
|---|---|---|---|---|
| Kalshi public market data (`api.elections.kalshi.com/trade-api/v2/markets`) | NBA event contracts: player thresholds, game winner, total, spread; bid/ask, volume, open interest, rules | Public, no key, read-only | VERIFIED (live, 2026-11-24) | Official exchange API. Polled, not streamed. Terms of use for redistribution were not reviewed; private research use only. No trading. See `docs/data/KALSHI.md`. |
| PBP Stats API (`api.pbpstats.com`) | Completed games, possessions, per-game player totals | Public, no key | VERIFIED | Public API by the author of `pbpstats`; data derives from NBA play-by-play. No published commercial licence was reviewed. Rate-limited aggressively (HTTP 503 on bursts): the adapter spaces requests and backs off. **Owner review required before any public or commercial use.** |
| ESPN site API (`site.web.api.espn.com` since 2026-12-08, setting `GIZER_ESPN_SITE_BASE_URL`, D-049; before that `site.api.espn.com`) | Schedule, tipoff times, final scores, live scores and game summaries, game-level odds shown by ESPN (book attributed, e.g. DraftKings), confirmed starters and did-not-play records from box scores, player headshots/jersey/position. Injury list: **fallback only** since 2026-12-08 (D-048) | Public, no key, **unofficial** | VERIFIED on the old host (2026-11-24). Current host: scoreboard answered from a development machine (audit 2026-12-09). How long ESPN keeps answering Server M on it: NOT VERIFIED | Undocumented endpoint with no contract; may change or be withdrawn; terms not reviewed. Acceptable only for private research. Replace with a licensed feed before any external use. |
| ESPN core API, DraftKings listings (`sports.core.api.espn.com/.../odds/100/propBets`) | DraftKings player props (milestones N+, unlabelled "Total" pairs, period and special markets) into `market_observations`; usable milestones into `odds_snapshots` (book DraftKings, provider `espn_dk`) | Public, no key, **unofficial** | VERIFIED (live, 2026-11-29: 10 games, 11,326 listings, 131/131 athletes matched) | Undocumented; ESPN's presentation of DraftKings prices, terms not reviewed; private research only. Fetched at most once per game per 10 minutes with the market watch. See `docs/data/MARKET-OBSERVATIONS.md` (D-042). |
| The Odds API (`api.the-odds-api.com`) | Player-prop quotes (FanDuel, DraftKings), fetched by the owner for one game or for all open games (D-046). Events list as the schedule fallback when ESPN cannot be read (teams and tip-off only, no credit cost, D-049) | API key: `GIZER_ODDS_API_KEY` in the server environment, or entered by the owner in Settings and stored encrypted (D-045); the environment wins | Key entered by the owner in Settings on 2026-12-07 (`docs/operations/HANDOFF.md`). Quote fetch on production: NOT VERIFIED. Schedule fallback against the live API: NOT VERIFIED (tested with a recorded shape only). | Free tier 500 credits/month; hard cap enforced in code. Owner-triggered fetches (one game or all open games, all 11 markets) are refused when the remaining credits are insufficient. One scheduled job, `fanduel_daily` at 14:40 ET (D-051): the markets in `GIZER_ODDS_API_DAILY_MARKETS` (default `player_points,player_rebounds`) for every game not yet started, all or nothing against the cap; IMPLEMENTED, TESTED with a scripted provider, NOT VERIFIED against the live service, not released. Never polled through the day. |
| Fanatics | — | — | NOT CONNECTED | No free source exists; the UI shows "Not connected". |
| Official NBA injury report (PDF, `ak-static.cms.nba.com/referee/injury/`) | Injury designations: **primary injury source** since 2026-12-08 (D-048), provider name `nba_official`, read by `gizer/nba_injury.py` | Public, no key | IMPLEMENTED, TESTED. Read live and stored (audit 2026-12-09: three real reports parsed). The game-date handling of D-050 is NOT VERIFIED against a live two-date report on production. | The league's public report; private research use only. Covers only teams playing today or tomorrow. See "NBA official injury report" below. |
| `stats.nba.com` / `cdn.nba.com` | Official stats, play-by-play | Public | BLOCKED from the sandbox (timeout / 403 — datacenter IP filtering) | Do not bypass. Test from Server M; subject to NBA.com Terms of Use. |
| `data.nba.com` legacy feeds | Schedule | Public | Reachable for 2024/2025 only; 2026 returns 403 | Not used. |
| Basketball Reference | — | — | NOT USED | Site terms prohibit automated collection. |

## What is and is not held

* Box scores: regular season 2025-26 and 2026-27 (see PROJECT-STATE.md for exact coverage). No playoffs yet.
* **No historical odds.** Therefore no model here has been validated against market prices, no historical
  betting simulation exists, and no closing-line-value analysis is possible. Backtests are forecasting tests.
  Quote snapshots accumulate from the first day of operation.
* Confirmed starters and did-not-play records for 1,444 of 1,477 games (ESPN box scores). **No pre-tipoff confirmed lineups, no play-by-play, no tracking data.**
* Injuries: the NBA's official injury report (status and reason per player and game date; a team that has not
  submitted is stored as unknown), snapshotted on every refresh. ESPN's list (status, body part, comment,
  publication time) is stored instead when the official report cannot be read. One source per batch, never a mix.

## Adapter contract

Every adapter: authentication hook, per-provider throttle, retries with exponential backoff (not for 4xx),
pydantic-validated normalised records, a `provider_calls` row per request (status, latency, bytes, quota cost),
and attribution fields on every stored row. Team logos are hot-linked from ESPN's CDN for the private
dashboard only; nothing is redistributed.

## Cost

Current monthly provider cost: **$0** (no paid provider enabled). The Data Health page shows calls, quota
used and configured cost per provider from the real call log.

## NBA official injury report (D-048)
Public PDF, `https://ak-static.cms.nba.com/referee/injury/Injury-Report_YYYY-MM-DD_HH_MMAM.pdf`, released through the
day in Eastern time; no index and no key. Read by `gizer/nba_injury.py` with `pdftotext -layout`. Primary injury
source since 2026-12-08; ESPN's injury page is the fallback. Covers only teams with a game today or tomorrow. A team
may be shown as "NOT YET SUBMITTED": stored as unknown, never as available. Licensing: the league's public report;
private research use only, same review as the other sources before any other use.
One release lists today's and tomorrow's games: each stored line keeps its game date and is read per date (D-050). A
line the parser cannot read is stored as `Unreadable` and holds its team back; it is never guessed at.

## ESPN access from Server M (2026-12-08)
`site.api.espn.com` has answered Server M with HTTP 403 since 2026-12-02 12:40 ET (address-level refusal by the CDN).
Affected: schedule and pregame game lines (`/scoreboard`), live scores, game summaries, the ESPN injury page. Not
affected from Server M on 2026-12-08: `sports.core.api.espn.com` (DraftKings listings, D-042), Kalshi, pbpstats, The
Odds API, the NBA injury report. D-049 (owner, 2026-12-08): the site API is now read from `site.web.api.espn.com` and polled about four
times less often. When ESPN cannot be read the day's games come from
The Odds API's events list (teams and tip-off only, no credit cost).

