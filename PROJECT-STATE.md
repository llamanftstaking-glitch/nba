# Project state

_Last updated: 2026-12-10. Production = `eddeb5c` since 2026-12-10 18:41 ET (audit fixes plus the page-load work in `CHANGELOG.md`): everything in the sections dated 2026-12-10 at the end is DEPLOYED. Handoff: `docs/operations/HANDOFF.md`._

## Status
| Area | Status |
|---|---|
| Research engine (ingestion, models, risk officer, combinations, editions, ledger, agents, scheduler, API) | IMPLEMENTED, TESTED (94 backend tests) |
| V3 player intelligence (history windows, distributions, thresholds, splits, game logs, missed games) | IMPLEMENTED, TESTED, VERIFIED on live data |
| V3 lineups (confirmed from box scores, labelled projections, snapshots, change detection) | IMPLEMENTED, TESTED, VERIFIED on live data (projected); confirmed-at-tipoff path NOT VERIFIED live |
| V3 player props (11 market types, origin, manual entry, props table) | IMPLEMENTED, TESTED. Provider quotes: key entered by the owner in Settings on 2026-12-07 (D-045); a fetch on production is NOT VERIFIED |
| V3 premium frontend (design system, 4-group navigation, 27 routes, mobile) | IMPLEMENTED, TESTED against mock and real API |
| Core Intelligence V1.0: Kalshi market intelligence (read-only), minutes and rotation intelligence, availability change events, watch jobs, update editions | IMPLEMENTED, TESTED (128 backend tests, 1,781 frontend smoke checks), VERIFIED against live Kalshi data locally. CI green on `89c7d3b`. **DEPLOYED to Server M on 2026-11-25** via `scripts/update.sh` (owner-run; owner reported success). Verified from outside: readiness (database, worker, scheduler), login page, and that the new Kalshi API route exists and requires sign-in. Authenticated pages on the server were not inspected by the build session |
| Page audit 2026-11-25 (bounded lists, pagination, collapsed diagnostics, non-blank defaults) | IMPLEMENTED, TESTED (128 backend tests, 2,103 frontend smoke checks), VERIFIED locally against a live-data slate; mobile screenshots at real volume not reviewed |
| JARVIS backend (budget controller, 39 tools at the time; 66 on 2026-12-10, conversation loop, memory, events, briefings, admin API) | IMPLEMENTED, TESTED with a scripted provider (143 backend tests). Real Claude API NOT VERIFIED: needs `ANTHROPIC_API_KEY` on Server M, then `gizer jarvis-verify --ping` |
| JARVIS interface (`/jarvis`, side panel with page context, `/admin/ai-budget`) | IMPLEMENTED, TESTED (2,315 frontend smoke checks against the mock); streaming through the web proxy VERIFIED locally against the real backend with a scripted provider. Mid-stream disconnect and very long conversations NOT VERIFIED |
| JARVIS image attachments and `evaluate_combination` (0.5.1) | IMPLEMENTED, TESTED, DEPLOYED. Real Claude API VERIFIED on Server M 2026-11-26 (key accepted, three model ids present, owner received answers). Cost accounting versus the Anthropic Console not yet compared |
| GIZER LIVE backend (ingestion, API, JARVIS live tools) | IMPLEMENTED, TESTED on real captured payloads (154 backend tests), VERIFIED against real games in progress on the development machine. NOT VERIFIED on Server M |
| GIZER LIVE interface (scoreboard strip, `/live`, game centre tabs, following, research tracker, installable app) | IMPLEMENTED, TESTED (2,894 smoke checks against the mock). VERIFIED locally against real games (in progress and finished) for rendering. Stream reconnect, stale state and browser notifications verified only against the mock |
| GIZER CORTEX (0.7.0): knowledge library (260 records, 14 sources), keyword retrieval, Player DNA / Team DNA with rotation tendencies, six JARVIS tools, benchmark (204 questions), Knowledge Center `/cortex` | IMPLEMENTED, TESTED (160 backend tests; smoke against the mock). Profiles and screens VERIFIED locally on real data. Knowledge text: 63 records checked against an opened source, 197 not checked. Retrieval MEASURED at 68.8% top-five on the 64 evaluable questions. Benchmark keys NOT REVIEWED by a person; JARVIS's benchmark score NOT RUN. Not built: semantic search, possession reconstruction, coach identities, film study |
| Player model 1.1.0: minutes uncertainty in the variance, multi-line prop calibration (D-040) | IMPLEMENTED, TESTED on development data (10/11 player families pass the unchanged gate; props back in top picks on the 2026-11-25 snapshot, 0 to 10). Production needs `gizer backtest` (or the weekly job) after deploy to register and promote 1.1.0. Forward accuracy NOT VERIFIED |
| Kalshi load fix (0.8.2): `/kalshi/summary` for sync and counts (home page), `/kalshi/markets` movement aggregated in SQL, index migration 0008 | IMPLEMENTED, TESTED (backend 171; SQL movement equals the Python computation field by field; smoke 3697/0). Bench on a development copy at 344,812 observations: 6.4 s / 869 MB → 0.7 s / 136 MB. NOT VERIFIED on Server M |
| Risk policy `gizer-risk-1.3` (D-041): top picks = main line per player and stat, model ≥ 55%, best margin first; board-style picks and parlay slips; page-load index (0.8.1) | IMPLEMENTED, TESTED (backend 165). Effect checked on the production 2026-11-27 edition (read-only query). NOT VERIFIED: deployed timings, forward hit rate |
| Risk policy `gizer-risk-1.2` (top picks need model probability ≥ 65%, most likely first; D-037) | IMPLEMENTED, TESTED (161 backend tests). Effect checked on the 2026-11-25 edition in the development database. Forward hit rate of 65%+ picks NOT VERIFIED: no settled record under 1.2 yet |
| Lineup projection without loaded history (last ESPN box score) and `gizer quickstart` | IMPLEMENTED, TESTED, rehearsed on an empty database; not yet run on Server M |
| Minutes model `minutes_blend 1.0.0` | Candidate — failed its gate (5.40 vs 5.34 minutes MAE for the best baseline) |
| Models | team_game, player_reb, player_ast, player_fg3m, player_stl, player_tov in production; per `MODEL-CARDS.md` the 1.1.0 versions of player_pts, player_pra, player_pr, player_pa and player_ra are in production too; player_blk and player_minutes are candidates |
| Docker Compose stack | TESTED on a local Docker engine (build, migrate 0001→0002 on existing data, smoke, restart recovery, backup + restore) |
| Deployment to Server M | **DEPLOYED 2026-11-24** at https://nba.gizergroup.com (owner ran `scripts/deploy.sh` and `scripts/connect-caddy.sh`). VERIFIED from outside: HTTPS, health/readiness (database, worker, scheduler), unauthenticated API rejected, owner sign-in. NOT VERIFIED yet: full smoke script, backup + restore on the server, reboot recovery, history load completion |
| Releases from registry images (0.6.1, D-032): CI publishes images to GHCR, updater pulls them with fallback to a local build, cleanup, `status` | IMPLEMENTED, TESTED with stubs (`scripts/test-auto-update.sh`, 80 checks; pretend docker, real git). VERIFIED 2026-11-26: the workflow ran on GitHub and pushed both images; their manifests are readable anonymously (the repository and its packages are **public**). VERIFIED on Server M 2026-11-26: release 3218164 was deployed from pulled images (`auto-update.sh status`: "last deploy used: pulled", registry pulls working, api container built by GitHub Actions from that commit); install took about two minutes. History load on Server M finished 2026-11-25T04:30Z per the updater log |
| Parlay Pro backend (0.9.0, D-042): `market_observations` (Kalshi mirror, DraftKings via ESPN public data, Odds API on demand), parlay slate/board/research/compare/slip routes, saved slips, six scanners, tracking categories with effective n, five JARVIS read-only tools | IN PROGRESS on `feature/parlay-pro-api`: IMPLEMENTED, TESTED (backend 205). VERIFIED live on the development database: 10 games, 11,326 DraftKings listings, 6,371 milestone quotes, 905 unlabelled pairs never quoted, 131/131 athletes matched. NOT VERIFIED: Server M, frontend, forward results |
| The Odds API adapter | NOT VERIFIED against the live service; fetched on demand (one game or all games, D-046) and, on `main`, once a day for two markets (D-051, not released) |
| Parlay Builder frontend `/parlay-builder` (Parlay Pro, branch `feature/parlay-pro-web`) | IMPLEMENTED, TESTED against the e2e mock (FIXTURE data), whose shapes follow `feature/parlay-pro-api` (read from source). NOT VERIFIED against a running real backend. Notes on the real API in `docs/design/parlay-builder/README.md` |
| Owner process checks + risk policy `gizer-risk-1.5` (0.10.0, D-044): `POST /process/check` (read-only), owner real-slip log (migration 0010, settlement, batches of 20), thin legs out of top picks, `slip_tiers` and `slip_ready`, two JARVIS tools | IN PROGRESS on `feature/process-check-api`: IMPLEMENTED, TESTED (full backend suite). Checked on a copy of the development database with the 2026-12-05 slate (2 games): process check on a 4-leg props slip and a 2-leg moneyline slip, eligible top-pick lines 34 → 29. NOT VERIFIED: frontend, Server M, forward results |
| High-confidence tier | Empty by design until ≥200 settled forward paper records exist |

## Data held (development database; Server M starts empty)
Regular seasons 2025-26 (1,221 games) and 2026-27 (256 games through 2026-11-23): box scores for all, confirmed
starters for 1,444. No playoffs, no historical odds, no play-by-play. See DATA-SOURCES.md.

## Blockers needing the owner
1. **Post-deployment checks** — after the history load finishes: `scripts/smoke.sh`, backup + restore test, one reboot test (DEPLOYMENT.md checklist).
2. **Auto-update working**: release `3ed2441` was published to `production` on 2026-11-25 and the owner confirmed the server installed it without manual action (the build session verified only external readiness afterwards). Details: the server deploys the `production` branch after green checks. After the history load finishes, run `gizer backtest` on the server (the history script does this) so models are validated there; until then model-based picks are rejected.
3. Prop quotes now come from Kalshi (free, public). A sportsbook prop odds key is optional.
4. **Registry sign-in on Server M (optional, one time)** — only if `bash scripts/auto-update.sh status` shows `registry pulls : NOT working` after the first 0.6.1+ release: `docker login ghcr.io` as root with a `read:packages` token (DEPLOYMENT.md, "Updates"). Until then releases keep building on the server.
3. **Data licensing review** before any use beyond private research (ESPN endpoint is unofficial).

## Known limitations (see MODEL-CARDS.md, docs/operations/P0-ISSUE-REGISTER.md)
* No model is validated against market prices; qualified selections are paper-testing candidates, not evidence of an edge.
* Points and combination-stat models fail interval coverage; hypothesis: stale player state across the off-season.
* Minutes projections do not react to a teammate being ruled out (flagged as opposing evidence instead).
* No pre-tipoff confirmed lineups; no playoff data; teammate-availability splits not implemented.
* Builder evaluates from two legs; Results filters are not in the URL; edition diff is computed client-side.

## 2026-12-12: DvP + usage screen (D-054), IMPLEMENTED and TESTED, not released
The owner's strategy is an opt-in screen (`gizer/dvp.py`, `GET /parlay/screener/dvp-usage`, ticket builder and JARVIS
`screen: "dvp_usage"`, `gizer screen`). Positions are G/F/C only. Replay on 10 stored slates: no improvement over the
price, so it stays off by default and must be re-measured on new slates (`docs/research/DVP-USAGE-SCREEN.md`).

## Next priorities
1. Deploy and complete the DEPLOYMENT.md checklist; run the one-off history load on the server.
2. Decide on the prop odds provider; verify the adapter live.
3. Challenger player model with season-boundary carry-over, judged on data after 2026-11-23.
4. Teammate-absence minutes adjustment; playoff ingestion; official NBA injury report from Server M.
5. Second factor and off-host encrypted backups.
6. **GIZER ULTIMATE EDGE: owner approved the six decisions (D-055). M1 edge report IMPLEMENTED and TESTED 2026-12-12. `gizer-edge` main already holds discovery, the strategy registry and a study showing GIZER NBA is worse than the Kalshi price over 94 games; teammate-absence adjustment tried 2026-12-12 and not shipped (no gain on point-in-time data, `docs/research/EXPERIMENT-TEAMMATE-ABSENCE.md`); recalibration tested 2026-12-12: calibrated at real lines, the loss is a selection effect (`docs/research/EXPERIMENT-RECALIBRATION.md`). Per the stop rule, new NBA model work pauses; the edge report keeps measuring and the Kalshi study is re-run after 30 more games (`docs/ultimate-edge/AUDIT-AND-ROADMAP.md` sections 1b and 9).** History: The owner's specification asks for a
   shared quantitative research engine across Kalshi categories, paper testing only. Its own first step is an audit
   and a dependency-based roadmap. Audit status: IN PROGRESS, not written up. Done so far: survey of this repo and a
   read-only read of `gizer-edge` (already a Kalshi paper system with feeds, risk engine, paper execution, ledger and
   dashboard; BTC stopped with no edge; weather in a forward paper test as of 2026-11-06, current state NOT VERIFIED).
   Measured here on 5 slates (Dec 3-8, 18 games, correlated lines, small sample): risk-approved lines returned about
   -2% per unit and the largest claimed edges did worst; no demonstrated edge. To resume: write the audit and roadmap,
   then Phase 1 only (a stored, reproducible edge report). Owner decisions needed before any build: "NBA only",
   whether a market price may ever be a model input, new libraries, where training runs (Server M has 3.8 GB RAM),
   any paid data.

First-deployment commands and the daily rhythm are in DEPLOYMENT.md and RUNBOOK.md.

## Project Aesthetic (2026-11-27) — owner approved, releasing as 0.8.0
The "Courtside" redesign was approved by the owner with two conditions, both met: the sidebar menu stays exactly as on
production (asserted by the smoke suite against `main`), and team logos and player photos stay (picks now show them
too). Remaining weaknesses and the unverified list are in `docs/design/aesthetic/07-APP-INTEGRATION.md`.

## 2026-11-29: 0.8.2
Top picks by stat and Top picks live IMPLEMENTED, TESTED on fixtures (backend and browser smoke). Kalshi load fix TESTED (171 backend, smoke 3697/0, 6.3 s to 0.7 s on a synthetic 345k-observation slate). Server M timing NOT VERIFIED until deployed.

## 2026-11-29: 0.9.0 Parlay Pro, owner approved
Parlay Builder `/parlay-builder`, market observations (Kalshi mirror, DraftKings via ESPN public data), six scanners, saved slips, separate Top One / Top Two tracking. TESTED: backend 205 passed; browser smoke 3858 passed, 0 failed; checked on the real 2026-11-29 slate in the development database (10 games, about 11,400 DraftKings listings, 131 of 131 players matched). NOT VERIFIED: Server M timing and memory with about twice the selections per edition; FanDuel (no key); Fanatics (no free source).

## 2026-12-07: 0.10.0 owner process check (owner approved, released)
Process check in the Parlay Builder slip (props and moneyline steps, slip rules), owner real-slip log and My slips, risk policy 1.5 (thin legs out of top picks, slip-ready tiers). TESTED: backend 232 passed; browser smoke 3932 passed, 0 failed; checked on the real 2026-12-05 slate in a development copy. NOT VERIFIED on Server M.

## 2026-12-07: 0.10.1 Odds API key in Settings
Owner-only Settings box to enter The Odds API key from the phone (encrypted, never shown). TESTED locally; The owner saved the key on 2026-12-07; a FanDuel fetch on production is still NOT VERIFIED.

## 2026-12-07: 0.10.2 injury report and Player Props fix
Production injury report stale since 2026-12-02 17:40 ET (found by JARVIS): every 2026-12-07 record `stale`, none
qualified. Root cause on Server M NOT VERIFIED (code ingests ESPN's report in a development copy); failures are now shown
with their error in warnings, data health and JARVIS, and one bad entry or over-long text can no longer drop a whole
report. Player Props showed another threshold's probability beside the quoted line; fixed. TESTED: backend 244 passed.
Next: read the agent-04 error on production (Agents page or JARVIS data health) and fix the cause if it is not one of these.

## 2026-12-08: 0.11.0 ticket builder and fetch-all (IN PROGRESS, D-046)
Backend IMPLEMENTED and TESTED (252 passed): `POST /parlay/ticket/build` (read-only, owner's rules, abstains on a stale
injury report), `POST /parlay/odds-api/refresh-all` (owner, credit pre-check, queues an update edition), JARVIS
`build_research_ticket`. Frontend NOT built; NOT VERIFIED on live FanDuel data; NOT released. BLOCKED for real use by the
stale injury report on production (cause found on 2026-12-08: see the D-048 section below). Open owner decision: automatic FanDuel fetching within the
500-credit free tier. Work continues on the owner's Mac: `docs/operations/HANDOFF.md`.

## 2026-12-08: Project Pocket (phone experience), D-047: DEPLOYED
IMPLEMENTED and TESTED against the e2e mock in Chromium and WebKit emulation (smoke 3942 passed, 0 failed; no page
overflow from 320 to 768px; lab LCP and CLS inside target on the six pages measured). What changed, the numbers and
the list of what is not built yet: `docs/mobile/TEST-REPORT.md`; the audit that motivated it:
`docs/mobile/MOBILE-UX-AUDIT.md`. NOT VERIFIED on a physical phone, against the real backend, or on Server M.
DEPLOYED 2026-12-08 on the owner's instruction ("ship it"): `production` = `a89580c` at the time (now `aff264e`), all four GitHub checks green.
Verified from outside about six minutes after the push: a new build id, `/api/v1/health/ready` ready (database,
worker, scheduler, live), `/sw.js` and `/offline.html` served, manifest `start_url` `/`. Signed-in screens on the
server were NOT inspected by the build session. The same release carries the 0.11.0 ticket-builder backend (no
screens for it yet; the audit's finding that it admits risk-rejected selections is still an open owner decision).

## 2026-12-08: project audit
Security, backend, infrastructure and frontend audits were run on `main` at `d264a7c`. The reports are held outside
this repository while it is public (the security report describes the server). Backend suite re-run: 252 passed.
Production injury outage: cause still NOT VERIFIED (no server access in the audit session).

## 2026-12-08: production outage cause found; injury source replaced (D-048)
Cause VERIFIED on Server M: ESPN's CDN refuses the server's address on `site.api.espn.com` (HTTP 403 since 2026-12-02
12:40 ET; 200 from elsewhere). Effects: no injury snapshot (every record held back), and from 2026-12-08 no schedule
rows either (the games table ends at 2026-12-07), so nothing can be researched for today.
Injuries: the NBA's official report is now the primary source (IMPLEMENTED, TESTED, backend 262 passed; checked once
against the live report). Schedule, live scores and game summaries: by owner decision D-049 the ESPN site API is read from a second ESPN
host and polled about four times less often. IMPLEMENTED, TESTED. Whether ESPN keeps answering that host is NOT
VERIFIED over time. Schedule fallback from The Odds API events list: IMPLEMENTED, TESTED (backend 263 passed), NOT
VERIFIED against the live service.
DEPLOYED 2026-12-08 14:02 ET (`e0a7e74`) and VERIFIED on Server M: two games for the day and the week's schedule
loaded, 16 players from the 2:00 PM official injury report, ESPN scoreboard answering 200 on the new host, update
edition v3 with 3,169 evaluated lines (413 standard, 462 watchlist, 2,294 rejected, none stale).


## 2026-12-09: full audit of `124a4d2` (= production `aff264e` plus one docs commit)
Report: `docs/operations/AUDIT-2026-12-09.md` (security and operations sections held outside the repository while it
is public). Run and observed: backend 263 passed, lint clean, pip-audit and npm audit clean, frontend typecheck and
build clean, browser smoke 3941 passed and 1 failed twice (JARVIS panel focus containment on the phone layout; the
Mac's run on 12-08 recorded 0 failed). No critical finding. Fix first: the ticket builder admits risk-rejected and
not-submitted legs (B1, live); the official injury report's game date is dropped and unmatched rows are ignored
(B2-B4); quote freshness is per provider (B5). Nothing in the audit has been fixed yet.

## 2026-12-10: audit fixes, part 1 (Mac session) — IMPLEMENTED, TESTED, NOT released
B2, B3, B4, B7, B9, B13, B14 from `docs/operations/AUDIT-2026-12-09.md` (D-050; `CHANGELOG.md`). Backend 272 passed.
Includes migration `0011_injury_game_date`. B1 (ticket builder) is with the cloud session. Next in the audit's order:
O1 and O2, then S2 to S4, then the frontend items.

## 2026-12-10: audit fixes, part 2 (Mac session) — IMPLEMENTED, TESTED, NOT released
O1 and O2: readiness answers 503 when a worker or the scheduler is down; `/health/data` for a monitor and
`/admin/freshness` for the owner; the updater counts only heartbeats written after a release started; the official
injury source has a status line and a host refusal is an error. Backend 276 passed. Owner action still open: point the
uptime monitor on Server M at `/api/v1/health/ready` and `/api/v1/health/data` (needs explicit approval: it is another
system on that server).

## 2026-12-10: audit fixes, part 3 (Mac session) — IMPLEMENTED, TESTED, NOT released
Sign-in redirect guard, page security headers set by the web application, JARVIS budget counts a started stream that
then fails. The policy has NOT been checked against production data (real image hosts): check the browser console on
the first signed-in page load after release. The updater item from the same group waits for the owner to protect the
`production` branch on GitHub.

## 2026-12-10: audit fixes, part 4 (Mac session) — IMPLEMENTED, TESTED, NOT released
The updater refuses a commit that is not on `main` and requires the four named checks. Owner action still needed:
protect the `production` branch on GitHub.

## 2026-12-10: uptime monitors (owner: "go")
Two monitors added to the uptime monitor on Server M, alerting to the owner's existing Telegram channel:
"GIZER NBA: services ready" (`/api/v1/health/ready`, every 2 minutes, active; VERIFIED up) and "GIZER NBA: data
fresh" (`/api/v1/health/data`, every 5 minutes, PAUSED: the route is not on production until the audit fixes are
released; resume it in the monitor's screen after that release). On the released version `ready` still answers 200
when a worker is down; it answers 503 only after the release.

## 2026-12-10 15:15 ET: audit fixes DEPLOYED (`aecd7d1`, owner: "ship it")
All six GitHub checks green before promotion. VERIFIED on Server M after the deploy: health ready and data fresh
(both 200); migration at `0011_injury_game_date`; a new injury batch from the official report stored with game dates
(12-10 and 12-11 lines kept apart, one team pending for 12-11); page security headers served on `/login`;
`scripts/smoke.sh` passed; the first scheduled Odds API fetch ran (catch-up of the 14:40 job, all games fetched; 92
credits used this month in total) and an update edition was published after it; both uptime monitors up.
NOT VERIFIED: signed-in pages in a browser on production (images under the new page policy), a physical phone, the
ticket builder gate (B1, cloud session, not in this release).


## 2026-12-11: ticket builder gate (audit B1)
IMPLEMENTED, TESTED (backend 289 passed; checked on the 2026-12-10 slate in a development copy): the ticket builder
and the slip's joint estimate use risk-approved records only (D-052 (1)); availability through `Availability`
(D-050). This closes the last "fix first" item of `docs/operations/AUDIT-2026-12-09.md`. The "Build ticket" panel, the
results page and the builder options can now be built on it (Mac session). NOT VERIFIED on production data.

## 2026-12-11: ticket builder defaults (D-053)
IMPLEMENTED, TESTED (backend 290 passed; checked on the 2026-12-10 slate in a development copy): overs only, no game
projected at 10 points or more, at most two of the day's slips per player, no player back from an absence; each
changeable per request. NOT VERIFIED on production data. The panel (Mac session) should expose the five options and
show `games` and `excluded`.
