# Provider setup

Credentials live in `/opt/gizer-nba/.env` on Server M (mode 600, git-ignored). One exception since 0.10.1 (D-045):
the owner can enter The Odds API key in Settings. It is checked with a no-cost request, stored encrypted and never
shown again; a key in `.env` takes precedence. No credential is ever displayed in the web application: Settings and
Data Health show only whether one is configured.

| Provider | Variable | Status | Enables |
|---|---|---|---|
| PBP Stats API | none (`GIZER_PBPSTATS_ENABLED=true`) | active | results, possessions, box scores |
| NBA official injury report | none (`GIZER_NBA_INJURY_REPORT_ENABLED=true`) | active, primary injury source since 2026-12-08 (D-048) | injury designations per player and game date |
| ESPN public site API | none (`GIZER_ESPN_ENABLED=true`; host `GIZER_ESPN_SITE_BASE_URL`, default `site.web.api.espn.com`, D-049) | active | schedule, game odds, live scores, confirmed starters, DNPs, player media; injuries as the fallback |
| ESPN core API (DraftKings listings) | none (`GIZER_ESPN_DK_ENABLED=true`) | active | DraftKings player-prop listings (D-042) |
| Kalshi public market data | none (`GIZER_KALSHI_ENABLED=true`) | active, read-only | event contracts and prices |
| The Odds API | `GIZER_ODDS_API_KEY` or the owner's entry in Settings (D-045); `GIZER_ODDS_API_MONTHLY_QUOTA`, `GIZER_ODDS_API_MONTHLY_COST_USD` | key entered by the owner in Settings on 2026-12-07 (`HANDOFF.md`); quote fetch on production NOT VERIFIED | provider player-prop quotes: fetched on demand by the owner, and once a day at 14:40 ET by the job `fanduel_daily` for the markets in `GIZER_ODDS_API_DAILY_MARKETS` (D-051; not released, NOT VERIFIED against the live service); events list as the schedule fallback (no credit cost) |

## Enabling prop quotes (after owner approval)
1. Obtain a key from the provider. Check the current plan limits and price on the provider's own pricing page —
   they were not verified during the build.
2. Enter the key in Settings (owner only; no restart needed), or add it to `.env`. The plan's monthly credit
   allowance (`GIZER_ODDS_API_MONTHLY_QUOTA`, default 500) and the plan price (`GIZER_ODDS_API_MONTHLY_COST_USD`,
   display only) are set in `.env` only.
3. After a change to `.env`: `docker compose up -d api worker research-worker scheduler`
4. Verify: Data Health → provider shows credential present and a successful call; Player Props rows show
   `Provider` as origin. Then mark the adapter VERIFIED in DATA-SOURCES.md.

Credit use: one request per game per refresh, costing one credit per requested market type. With 11 market
types, a 10-game slate costs about 110 credits per refresh, so the free allowance (500/month) covers only a
handful of refreshes: either reduce the market list or choose a paid plan sized to
`games × markets × refreshes per day × ~170 game days`. The cap in code stops calls at the configured quota and
marks price-dependent research unavailable.

## Lineups
No authorized pre-tipoff lineup feed is configured. If the owner licenses one, add an adapter that writes
`lineup_snapshots` with status `confirmed` only for officially confirmed starters and a distinct status for
"reported"; do not reuse `projected`.
