# Changelog

## Ticket legs show the price's chance beside the model's (D-055). 2026-12-12
`POST /parlay/ticket/build` and JARVIS `build_research_ticket`: every leg carries `price_chance` (the price's break-even,
book margin included) and `model_minus_price`, as a reference only (never a model input), with a note that on approved
lines the price has been the better forecast. JARVIS is told to report both chances. Pick rows and cards on the site
already mark the break-even. Test added to `tests/test_ticket_builder.py`.

## Experiment: recalibration at real lines (nothing to ship). 2026-12-12
Ultimate Edge step 5. On 49,775 real lines the player model is calibrated (a Platt fit is essentially the identity and
moves Brier by 0.0001 on a later window). Its error is a selection effect: on approved lines it overstates the chance by
about 5 points and the price forecasts better. No code change. Record: `docs/research/EXPERIMENT-RECALIBRATION.md`.

## Experiment: teammate-absence minutes adjustment (not shipped). 2026-12-12
Ultimate Edge step 4. Moving ruled-out players' projected minutes to their teammates improved minutes slightly but no
stat forecast, on the chronological backtest and on 97 games checked against the injury report as it stood before
tipoff. A first version looked strong only because it knew who actually played. `minutes_rate_nb` stays 1.1.0; no code
change. Record: `docs/research/EXPERIMENT-TEAMMATE-ABSENCE.md`; script: `scripts/research/teammate_absence_2026_12_12.py`.

## Ultimate Edge M1: stored edge report (D-055). 2026-12-12
How the pregame research did against final results and against the stored prices, kept for good.
* `gizer/edge_report.py`: for each settled date, every player line of the latest edition published before its game's
  tipoff (one record per line, Kalshi first), graded on the box score (did-not-play void, push excluded). Lines, hit rate,
  model estimate, price break-even, hit minus break-even, return per unit, Brier (model and price), log loss and
  calibration, by approval, side, stat, model-estimate band, classification and book.
* Append-only table `edge_reports` (migration 0013) with additive sums per segment and per game, so any range combines
  exactly; 95% game-cluster bootstrap intervals for all, approved, approved 80%+ and approved overs.
* Written after every settlement run; `GET /api/v1/edge-report` (READ ONLY), JARVIS `get_edge_report`, CLI
  `gizer edge-report [--date | --backfill-from | --show]`.
* Development copy, Nov 17 to Dec 11 (10 slates with pregame editions, 60 games, 49,775 lines): approved lines 2.0 points
  below break-even (interval -4.4 to +0.3), return -6.5% a unit; approved 80%+ lines 1.4 points above (interval -1.1 to
  +4.0), +1.6% a unit. No interval sits above zero. Matches an independent SQL recompute exactly.
* Tests: `tests/test_edge_report.py` (4); migration test updated.

## DvP + usage screen (D-054). 2026-12-12
The owner's `nba_dvp_usage_screener` strategy as an opt-in research filter (`docs/research/DVP-USAGE-SCREEN.md`).
* `gizer/dvp.py`: per-position-group allowances ranked 1-30, minutes-weighted usage (24-minute floor), injury vacuums
  with adjusted usage from the player's own games without the absent teammates, the three gates, the override and fade
  rules, and the owner's JSON contract. No probability, price or stake is produced.
* `GET /api/v1/parlay/screener/dvp-usage` (READ ONLY), ticket builder / JARVIS `screen: "dvp_usage"` (off by default;
  each leg carries `screen_tier`), CLI `gizer screen` and `gizer screen --check-from/--check-to`.
* Positions are G/F/C (five-position labels are not held). Replay on 10 stored slates: no improvement over the price.
* Tests: `tests/test_dvp_screen.py` (7).

## Ticket builder: four owner defaults (D-053). 2026-12-11
On by default, each changeable per request, in `POST /parlay/ticket/build` and JARVIS `build_research_ticket`:
* **Overs only** (`sides`, default `over`).
* **No lopsided games**: a game whose stored team-model margin is 10 points or more either way is skipped
  (`max_expected_margin`). The response lists every open game with its projected margin and whether it was skipped; a
  game without a stored projection is not judged.
* **Per-player cap**: a player already on two of the day's saved research slips or logged owner slips is skipped
  (`max_slips_per_player`); `exclude_player_ids` leaves named players out. Each leg carries `on_slips_today`.
* **Back from an absence**: a player who appeared in fewer than 3 of his team's last 5 completed games is skipped
  (`skip_returning`).
* On the 2026-12-10 slate (development copy, 13 legs asked at 70%): 6 legs returned; 519 unders, 92 lines of returning
  players and 41 lines in two games projected at 11 and 15 points were excluded. The model projected CLE @ MIA at 2
  points; it ended at 50, so this rule would not have caught that game.
* Tests: `tests/test_ticket_builder.py` (11). Backend suite 290 passed.

## Ticket builder gate (audit B1, D-052 (1)). 2026-12-11
The ticket builder offered records the risk officer had not approved, and its value ranking put "implausible
difference vs market" records first.
* A ticket leg is now a record classified `standard` or `high_confidence` in the latest edition. `rejected`,
  `watchlist`, `stale`, `insufficient_evidence` and `invalidated` records are counted under `excluded` ("not approved
  by the risk officer (…)") and never offered, whatever the options. There is no opt-in for `watchlist`.
* Availability is read through `ingestion.Availability` for the game's date (D-050): a team whose injury report is
  not submitted or has an unreadable line is excluded; a player whose status is unknown is treated like a listed one.
  The two older lookups in `api_parlay.py` (game markets, player research) read the same way.
* An invalidated record stays invalidated by its `key` across editions.
* `evaluate_slip` (and so the slip, and JARVIS `evaluate_research_slip`) gives a joint estimate only when every leg
  is approved; otherwise it says which leg is not.
* Effect on the 2026-12-10 slate (development copy): 8,116 rejected and 1,685 watchlist lines excluded. A request for
  six legs at 90% or more returns two: most 90% lines are `watchlist` (the 15–85% price band of RISK-POLICY), including
  the da Silva 10+ PRA line at 95% that finished at 6.
* Tests: `tests/test_ticket_builder.py` (10; two new). Backend suite 289 passed.

## Read-cache warmer: memory. NOT released
Found on production on 2026-12-10 after the page-load releases: Server M has 3.8 GB of memory and its swap was full;
the API container (limit 1.46 GB, two processes) swung between 0.6 and 1.2 GB as both processes rebuilt their caches
every minute, and at 18:56 ET one API process was stopped by the memory limit and restarted by its parent.
* The warmer works only while the site is in use (a request from a signed-in page in the last ten minutes).
* One API process rebuilds at a time (a database advisory lock); the gap between rebuilds is 120 s (was 60) and a
  built result is served for up to 240 s (was 120) when newer rows exist. A person's own write still refreshes at once.
* The paper results report is no longer warmed (it reads the whole ledger and is already kept while it is unchanged).
* After a rebuild the process returns freed memory to the operating system.
* Backend suite 287 passed. NOT VERIFIED on production.

## Shared forbidden-vocabulary list (audit B18) and a slow-request log. NOT released
* `gizer/vocabulary.py`: one list and one whole-word check for research summaries, scanner reasons, JARVIS briefings
  and knowledge records. "lock", "locks" and "locked" are now caught in research and briefing text (they were only
  caught in knowledge records); "block", "clock" and "unlock" are not. Not covered: the assistant's streamed chat
  answers are still not checked (text already sent cannot be taken back; that needs its own design).
* The governance scan of the web source covers `components` and `lib` as well as `app`.
* The API logs one line for any request that takes a second or longer (method, path without query, status, seconds),
  so load times can be read from real traffic in the container log instead of by running a second copy of the app.
* Backend suite 287 passed.

## Page load time: Home and Parlay Builder. NOT released
Measured on production data on 2026-12-10 (server-side, one request at a time, while an edition was being built):
Home's data call 11 to 18 s, the Parlay Builder slate 8 to 9 s. Almost all of it was five queries.
* "Latest edition of this game" carried a redundant date condition that made the database read the game's rows
  instead of the last index entry: 0.7 s per game, 13 games on Home. Same query without it: under 1 ms.
* "Last observation per provider" and "last successful call per provider" were group-bys over tables of 4.4 million
  and more rows: now one index lookup per provider.
* "Open markets per game and book" read every observation of every game on each load: now per game on a new index,
  kept for one minute in the API process (cleared at once by a write in the same process).
* Migration `0012_page_load_indexes`: four indexes (`market_observations` x2, `provider_calls`, `odds_snapshots`).
  Writes to each table wait while its index is built.
* Second part: each game card asked for every stored quote of its game as objects to find the latest ones (about
  0.2 s per game); the database now returns only the latest per market, side, book and line. The ledger summary
  (a 2,000-sample interval, computed ten times per Results load and once per Home load) is kept for an unchanged set
  of tickets and settlements; the numbers are the same.
* Third part: Home read every paper ticket and settlement on each load to show one summary line; the summary is now
  kept while the ledger is unchanged (newest ids, counts and times of both append-only tables).
* Released so far: the first part only (`1d946e5`, 2026-12-10 16:06 ET). Measured after it on production, same
  method: Parlay Builder slate 8 to 9 s down to under 0.1 s (3 s on the first call after a restart); Home 11 to 18 s
  down to about 4.5 s, which the second and third parts address.
* Fourth part: the Player Props table read every stored player quote of every game as objects to find the latest
  (9 to 17 s whenever its cache was empty, which was every few minutes on a game day because any new price row
  empties it); the database now returns only the latest per player, market, book, line and side. A background
  warmer in each API process rebuilds today's selections and props table when the data changes, so a page load does
  not pay for it. The props cache keeps 6 data states instead of 24 (memory).
* Released 2026-12-10 16:49 ET (`6dd5d28`, parts 1 to 4). Measured after it on production, same method, second and
  third call: Home 1.5 to 2.1 s (was 11 to 18), Parlay Builder slate 0.1 s (was 8 to 9), Player Props 0.09 s once
  built and 3.9 s to build (was 9 to 17), Today's Games 0.9 to 1.3 s, Results 1.4 to 1.6 s.
* Fifth part, NOT released: the slate's game cards (Home, Today's Games) and the Results report are kept while the
  data they are built from is unchanged, and the warmer rebuilds them in the background when it changes.
* **Regression found after releasing the fifth part (2026-12-10 17:59 ET, `2e57ecd`), with games in progress.** New
  price rows arrive every few seconds during games, so "kept until the data changes" was never true then, and the
  warmer rebuilt everything back to back in both API processes: Home 6.7 s, Today's Games 3 to 4 s, Player Props 17
  to 31 s, measured on production. The earlier measurements were taken before tip-off.
* Sixth part, DEPLOYED 2026-12-10 18:41 ET (`eddeb5c`): in production a built result is served for up to 120 seconds even when newer rows
  exist; the warmer rebuilds at most once a minute; a signed-in person's own write (manual market, ticket, setting)
  moves a marker that makes every API process rebuild at once. What a page shows can be up to about two minutes
  behind the database; each price and score still carries its own observation time.
* Measured after the sixth part on production, games in progress: Home 9 to 11 s on the first call in a fresh
  process, then 0.7 to 0.8 s; Today's Games 1.3 to 1.6 s, then 0.1 to 0.2 s; the API container's processor idle
  between warm-ups. Results, the Parlay Builder slate and Player Props were NOT re-measured: the measuring script (a
  third copy of the application inside the API container) was stopped by the container's memory limit (1.46 GB, two
  API processes use about 0.72 GB). No API process was stopped. Do not measure that way again; time real requests.
* Backend suite 286 passed. Not yet looked at: the size of Home's answer (245 KB); times in a browser on a phone.

## 0.11.0 screens, first part, and the release gate in CI. DEPLOYED 2026-12-10 (`aecd7d1`)
* Parlay Builder: owner-only **"Fetch FanDuel for all games"** beside the per-game fetch. Shows games fetched, credits
  used and left, and the server's note; disabled with the reason in visible text while FanDuel is not connected.
  The "Build ticket" panel is not built: it waits for the ticket-builder gate (audit B1, cloud session).
* CI (audit O6): a browser job runs the whole smoke suite against the fixture API with a pinned Playwright; the web
  job runs eslint and the sign-in redirect check; a job runs the updater's own tests. The updater still requires
  only `api`, `web`, `secrets`, `images` by name, and any failed check on a commit blocks its release.

## Audit 2026-12-09 fixes, part 5: display and logic items (F1 to F13, B5, B6, B8, B10 to B12, B15 to B17, B19). DEPLOYED 2026-12-10 (`aecd7d1`)
Screens
* **Prop drawer (F1).** The model probability is shown with the side, line and book it is an estimate of, and is
  not shown when the evaluated record's line is not the line quoted on the row.
* **Parlay Builder (F2).** Choosing a game from a scanner view opens that game (two address changes in one tap no
  longer drop each other).
* **Slip (F3).** While a changed slip is being checked, the previous slip's answer is not used for the paper
  ticket, the joint estimate or JARVIS.
* **Player Props (F4, F5).** Lineup status and Model are filtered by the API over the whole slate; the page position
  and the chosen game are cleared when the date changes (Top Picks too).
* **Game centre (F6).** The score header sticks below the top bar on phones.
* **Process check (F7).** A slip that has just been logged is no longer reported as "also on logged slip #N".
* **Combination card (F8).** "Leg-price product (not a quote)" and "Model estimate" replace "Combined leg odds" and
  "Model hit chance".
* **Projected lineups (F9).** The short label reads "Projected (not official)" everywhere and wraps on narrow rows.
* **Phone (F10, F12).** Pinch-zoom no longer hides the tab bar. An installed app reopened on a new Eastern date, or
  after ten minutes away, reads everything again.
* **Live header (F11).** "Delayed — no answer from the server" after 90 seconds without an answer during a game.
* **My slips (F13).** The count is of every logged slip; "Show 50 more" reads the next page. Saved slips are read in
  full (200 is the most that can exist).
Rules and data
* **Quote freshness (B5).** A quote counts as looked at again only by a call that carries quotes (not the schedule
  list, a game summary or the injury page), and, for quotes stored through `store_odds` (ESPN game lines, The Odds
  API), only by a look at that game: `settings["quote_checks"]`, per provider and game. Not done: a Kalshi contract
  that stops being offered still leaves its last price in place when nothing else withdraws it.
* **Fetch then evaluate (B6).** A FanDuel fetch queues its own update edition (keyed by slate date and minute) instead
  of sharing the availability watch's ten-minute key; the note says which case happened.
* **Box-score history (B8)** is judged for the teams of the record, not league-wide only.
* **JARVIS (B10)** reads `current_status` from availability events (titles read "-> None" before) and reads a
  player's availability from the latest report for the game's date.
* **Live top picks (B11)** finds a pick's settlement by leg key, so a pick from a later edition is no longer
  "awaiting settlement" for ever. **Stale feed (B12):** a feed that stopped before tip-off is shown as stale once
  tip-off has passed.
* **Live cadence (B15):** a row left at "live" from yesterday no longer keeps the 60 s cadence after 04:00 ET.
  **Schedule (B16, B17):** a game is matched on its own date first and never attached to a finished game of a
  neighbouring date; the second schedule source never changes the status of a game it did not create; an ESPN answer
  with no events list is an error, not an empty day. **Forward evidence (B19):** a ticket with no stored
  probability is skipped instead of counted as 0%.
* Tests: backend 283 passed (new file `tests/test_audit_2026_12.py`); browser results in `docs/mobile/TEST-REPORT.md`.
* Not done from the audit: B18 (one shared forbidden-vocabulary list), F14 (the list of small items), F15 (owner
  decision on the disclaimer wording), S5 to S14, O3 to O5 and O8 (server and owner).

## Audit 2026-12-09 fixes, part 4: the updater's release gate. DEPLOYED 2026-12-10 (`aecd7d1`)
* `scripts/auto-update.sh` deploys a commit only when it is already on `main` and when this project's four named
  checks (`api`, `web`, `secrets`, `images`; `GIZER_AU_REQUIRED_CHECKS`) are all present with conclusion `success`.
  Before, any commit on `production` whose checks (whatever they were) had all passed was deployed. A re-run of a
  check replaces its earlier attempt. Names confirmed against the real check runs of `aff264e`.
* Updater tests: 92 passed in a Linux container (7 new). Protecting the `production` branch on GitHub is still the
  owner's action and is still needed: this script is the second safeguard, not the first.

## Audit 2026-12-09 fixes, part 3: sign-in redirect, page headers, AI budget count. DEPLOYED 2026-12-10 (`aecd7d1`)
* The destination after sign-in is parsed and must be a path on this site; backslash and control-character forms are
  refused (`apps/web/lib/safe-next.ts`, 18 cases in `e2e/safe-next.check.mjs`; checked in Chromium and WebKit).
* Every page now sends its own Content-Security-Policy, frame, sniff, referrer and permissions headers from the web
  application (`next.config.mjs`), whichever proxy is in front. All 46 routes rendered at 320 and 390 px in Chromium
  and WebKit against the fixture API with the policy on: no blocked resource, no console error from the policy.
* JARVIS budget: a request counts as started at the provider's first stream event (thinking and tool use come before
  text), and a provider error after that keeps the reservation as spent instead of freeing it. One new test.
* Backend suite 277 passed; frontend typecheck, lint and build clean.

## Audit 2026-12-09 fixes, part 2: something a monitor can read (O1, O2). DEPLOYED 2026-12-10 (`aecd7d1`)
* `/api/v1/health/ready` answers **503** (same body) unless the database answers and a worker and the scheduler have
  beaten within 120 s. It used to answer 200 "degraded". The body adds `processes` (live processes per role). The
  Operations Admin page reads the 503 body as an answer.
* `/api/v1/health/ready?since=<epoch seconds>` counts only heartbeats written at or after that moment.
  `scripts/auto-update.sh` passes the time a release (or a rollback) started, so a worker that dies on start cannot
  pass on a heartbeat left by the version it replaced. Updater tests: 85 passed in a Linux container (on macOS 55 of
  them fail before and after this change: the test script needs GNU tools).
* New `/api/v1/health/data` (no sign-in; yes or no per check only): injury report within 8 hours, an edition within
  26 hours when games are scheduled, schedule source answered within 26 hours, no dead-letter job in 24 hours, at
  least 10% disk free. 200 when all pass, 503 otherwise. The figures are on `/api/v1/admin/freshness` (owner only).
  Nothing calls these yet: pointing the uptime monitor on Server M at them is an owner action (unrelated system).
* The official injury source has a provider status line (`nba_official`) on Data Health.
* A 403 from the league's host that is not its "no such file" answer is now a failed call and an error ("refused by
  the host"), never "nothing published"; when no report is found in 180 minutes a failed call is logged so the status
  line shows it. Checked against the live host on 2026-12-10: a missing file answers 403 with `AccessDenied` XML.
* Tests: 4 new. Backend suite 276 passed, lint clean, frontend typecheck clean.

## Audit 2026-12-09 fixes, part 1: one availability model (B2, B3, B4, B7, B9, B13, B14; D-050). DEPLOYED 2026-12-10 (`aecd7d1`)
* **Game date kept (B2).** The official report prints today's and tomorrow's games together. Each stored line now
  carries its game date (migration `0011_injury_game_date`, a nullable column) and every reader asks for a date:
  `ingestion.latest_injuries(s, as_of, on=...)` and `ingestion.Availability`. Out tonight and Questionable tomorrow
  are two lines and tonight reads Out; a team not yet submitted for tomorrow is held back tomorrow only. The batch is
  read in stored order.
* **Unreadable lines (B4).** The parser recognises the 30 team names, reads names with accents, apostrophes and
  several particles, and never folds a status line it cannot read into a neighbour's reason: such a line is stored as
  `Unreadable` and its team is held back (a line with no team holds every team back). `skipped_entries` now counts them.
* **Unmatched players (B3).** A listed name that does not match exactly is looked for by surname on that team. One fit
  is taken (`quality="surname"`); several fits are stored `ambiguous` and hold the team back. No fit stays
  `unmatched` and holds nobody: see D-050 for why. The refresh reports `ambiguous_players`, `unmatched_teams`,
  `unparsed_lines`.
* **Guard.** New hard reason for an unreadable or ambiguous line; "report not submitted" and this reason are freshness
  failures, so a record whose only failures are these is `stale`, not `rejected` (RISK-POLICY 1.5 text updated; no
  threshold changed).
* **"Not on the report" (B9).** Player Props, Minutes, Lineups and process-check steps 14 and 15 read availability
  from `Availability.status`: `available` only when the player's team has a current, submitted, readable report;
  otherwise the reason is shown (step 15 flags it).
* **Changes (B7).** A new report is compared with the previous report from the same source within 24 hours, so a
  fallback batch in between no longer hides a change; coverage is per team and game date, and the schedule counts, so
  the first player listed for a previously healthy team is a change.
* **Injuries page (B13).** Names the real source and compares only reports from the same source.
* **Available (B14).** A player the league lists as Available is no longer an "unresolved availability" note.
  Probable still is: `uncertain_statuses` in the risk policy names it.
* Tests: 9 new (`tests/test_nba_injury.py`, `tests/test_pipeline.py`). Backend suite 272 passed, lint clean.
  NOT VERIFIED against a live two-date report on production.

## ESPN host and polling rate (D-049)
* The ESPN site API is read from `site.web.api.espn.com` (setting `GIZER_ESPN_SITE_BASE_URL`), an owner decision made
  knowing it steps around ESPN's refusal of the server on the other host.
* Live polling slowed about fourfold: 60 s in play (was 15), 120 s near tip-off and at halftime (was 45), 600 s for
  games later today (was 180); stale after 240 s (was 90). The page text that states the cadence follows the setting.
* Schedule fallback: when ESPN cannot be read, the day's games come from The Odds API's events list (no credit cost).
  It never marks a game final, never sets a live game back to scheduled, and brings no quotes.
* The Agents page names the real injury source and says when a team had not submitted its report.

## Official NBA injury report (D-048)
* Production outage found: since 2026-12-02 12:40 ET ESPN's CDN has refused every request from Server M to
  `site.api.espn.com` (HTTP 403, Access Denied; the same requests succeed from other addresses). No injury snapshot
  could be saved, so the guard held back every record. The same host serves the schedule, live scores and game
  summaries: those are still refused and are an open owner decision.
* New `gizer/nba_injury.py`: reads the NBA's official injury report PDF (public, reachable from Server M) and is now
  the first injury source; ESPN is the fallback. A refresh costs one or two requests.
* A team shown as "NOT YET SUBMITTED" is recorded as such and its players and games are held back; it is never read as
  "everyone available". `Available` is recognised. A change of source, or a team present on only one report, is not
  reported as a status change.
* The API image installs `poppler-utils`. Tests: `tests/test_nba_injury.py` (a real saved report), one pipeline test.
  Backend suite 262 passed. Checked once against the live report (2026-12-08 1:30 PM ET: 16 entries, three teams, all
  team names matched).

## Project Pocket — phone experience (D-047). DEPLOYED 2026-12-08 (`a89580c`)
Tested against the e2e mock in Chromium and WebKit emulation: smoke 3942 passed, 0 failed. Not verified on a physical
phone or against the real backend. Details, numbers and what is still open: `docs/mobile/TEST-REPORT.md`.
* **Navigation.** Phone and tablet tab bar is Home, Games, Builder (`/parlay-builder`), JARVIS, More
  (`components/shell/bottom-nav.tsx`, `lib/pocket-nav.ts`). A tab stays lit across its section. More lists the other 33
  pages in one column, grouped. The desktop sidebar and every URL are unchanged.
* **Less chrome.** Sticky top bar; the date control only on pages that read the date; the scoreboard strip only on
  Home, Today's Games and the live pages. At 390x844 the space used before a page's title went from 287px to 172px or
  122px.
* **JARVIS.** Fills the screen with the composer above the tab bar; on a touch keyboard Return is a new line and Send
  sends; the thread follows an answer only while the reader is at the bottom; fits a 320px screen.
* **Reading.** Page intros show two lines with "Read more" below 768px (`components/ui/clamp.tsx`); Home has a sticky
  jump bar to its sections; scrolling tab rows fade at the edge.
* **Builder.** The slip bar lists its legs in place (no dialog) with remove buttons, or opens the full review; the
  market grid scrolls inside its own region on tablets instead of being cut off; the bar and the Research Builder
  drawer sit above the tab bar.
* **Filters.** `components/ui/filter-sheet.tsx`: one Filters button, a sheet with Reset and Apply, removable labels.
  Used on Player Props.
* **Touch.** 44px hit areas for checkboxes, short name links and short tabs; touch sizing for shared controls up to
  1023px. Targets under 44px: 94 to 11 on phones, 711 to 98 at 768px.
* **Installable app.** `public/sw.js` keeps only the app's own versioned files and an offline page and never handles
  `/api/`; offline page; "Offline, not current" banner; install guide in Settings; the installed app opens on Home.
* **Performance (lab, fixture data).** Charts load on demand; the server sends the top bar instead of "Loading…";
  heights are reserved for late data. Home LCP 3.16 s to 2.35 s and CLS 0.30 to 0.00; Parlay Builder CLS 0.59 to 0.02;
  script per page about 410 KB to about 255 KB.
* **Fixed at 320px**, found in WebKit: the JARVIS page and composer, the scoreboard strip, the Live Games day buttons
  and the player status line each pushed the page wider than the screen.
* **Tooling and rules.** `apps/web/e2e/mobile-audit.mjs` and `lab-vitals.mjs`; `docs/mobile/`; "Mobile-first
  acceptance" in `CLAUDE.md`; the smoke suite asserts the new tabs, the More list, the slip bar and the service worker.
* **Documentation corrections.** `HANDOFF.md` diagnostics used a service named `db` (it is `postgres`); `DEPLOYMENT.md`
  still said NOT DEPLOYED.
* **Not built yet:** filter sheets on Kalshi, Minutes and Results; compact rows for wide tables; the slip outside the
  builder; a step-by-step builder; swipe between games; wider search; copy control and history review in JARVIS.

## 0.11.0 — IN PROGRESS (ticket builder, Fetch FanDuel for all games; backend only, NOT released)
* `POST /parlay/ticket/build` (signed-in, READ ONLY transaction): builds a research ticket from the latest edition's
  evaluated player selections with the owner's rules: minimum model estimate, one leg per player, legs per game
  (spread across games), games not started, nobody on the injury report, no thin legs, no leg priced beyond -1000,
  usage and projected-minutes minimums (each can be switched off), and no under on points-type statistics for a player
  whose key teammate (25+ minutes, last appearance within 10 days) is out. Optional source filter (FanDuel /
  DraftKings / Kalshi), statistic filter, and ranking by value or by chance. Returns legs grouped by game, what was
  excluded and why, the injury report age, and a joint estimate from the simulation engine for 2 to 6 legs. Abstains
  when the injury report is stale. No combined price. Rules: `docs/research/TICKET-BUILDER.md` (D-046).
* `POST /parlay/odds-api/refresh-all` (owner): one request per game still before tip-off; refuses before any credit is
  spent when the month's remaining credits do not cover all of them; queues one `update` edition so the new lines get
  model estimates. The single-game fetch now queues that edition too.
* JARVIS: read-only tool `build_research_ticket`.
* Tests: `tests/test_ticket_builder.py` (8). TESTED: backend 252 passed. Frontend NOT built. NOT VERIFIED against live FanDuel data.

## 0.10.2 — 2026-12-07 (injury report stale for five days; Player Props showed another line's probability)
* Found by JARVIS on production: the newest injury snapshot was from 2026-12-02 17:40 ET, so every record of the
  2026-12-07 editions was `stale` (RULE 17) and nothing qualified. ESPN's report is reachable and the same code ingests it
  in a development copy, so the production cause is NOT VERIFIED; the error of each failed attempt is in the Agents page
  (agent-04) and is now also shown where it is noticed:
  * `/data-health` → the injury freshness entry carries `refresh` (latest snapshot, age, last attempt, its error,
    consecutive failures, last success); the warnings list (Command Center, data health, JARVIS `get_data_provider_health`)
    says "Injury report is stale … the last N refresh attempt(s) failed: <error>".
  * One malformed entry in ESPN's report is skipped and counted (`skipped_entries`) instead of discarding the whole
    report; the report still fails when its shape changed or no entry is readable. Text longer than a column (status,
    detail, name, source id) is shortened with an ellipsis instead of aborting the batch; the comment is kept in full.
* Player Props rows (and JARVIS `get_player_markets`) showed the quoted main line beside the probability of the
  best-ranked record of any threshold for that stat: e.g. Scottie Barnes points 25.5 beside the 84% that belongs to the
  14.5 alternate. A row now shows only the model estimate for its own line (same book preferred), and none when no record
  exists for that line. The record also carries its `line` and `book`. Model numbers themselves were correct.
* Tests: `tests/test_injury_freshness.py` (6). TESTED: backend 244 passed.

## 0.10.1 — 2026-12-07 (Settings: connect The Odds API from the phone)
* Settings → Data providers → The Odds API: the owner pastes the free key once; it is verified with a no-cost request,
  stored encrypted and never shown again (D-045). FanDuel prices then come from "Fetch FanDuel prices" in the Parlay
  Builder (on demand, about 11 of 500 free credits per game).
* Everything that checked `GIZER_ODDS_API_KEY` now uses `credentials.odds_api_key()` (environment first, then the stored key).
* New dependency `cryptography==50.0.2`. TESTED: backend 238 passed (6 new credential tests), browser smoke 3937 passed, 0 failed.

## 0.10.0 — 2026-12-07 (owner process check in the Parlay Builder, My slips, risk policy 1.5; owner approved)
* Owner decision D-044 ("Do both"). Risk policy `gizer-risk-1.5`: an over on 1+ steals or 1+ threes (line below 1) is a
  thin leg and is never a top pick (ranked list, by-stat boards, Top One / Top Two, combinations, automatic paper tickets).
  The owner's slip floors are tiers, not a top-pick floor: each selection has `slip_tiers` (`legs_3_4`: 80%+, or 78-79.9%
  when backed = interval low ≥ break-even + 5 points, evidence ≥ 80, ≥ 20 games; `legs_6`: 90%+); `/selections` and
  `/picks/by-stat` accept `slip_ready=3|6`. 2026-12-05 edition (development copy, 2 games): eligible lines 34 → 29, ranked
  top picks unchanged at 10.
* `POST /process/check`: the owner's written props and moneyline process, step by step, from stored data (last-20 hit rate,
  venue split, league rank, opponent defence by team defensive rating, minutes band, blowout risk from the stored team
  margin, momentum with key players, slip-size floor, Kalshi depth and estimated fee, thin legs, news, lineup confirmation;
  slip: leg count, one leg per game via the dependency analysis, one player per slip, overlap with other slips, stake 1-3%;
  moneyline: streaks, mismatch, both-hot / coin flip, model vs momentum ("owner override available", model number unchanged),
  venue records, key players; live / halftime moneylines "not supported"). Runs in a READ ONLY transaction; writes nothing.
  Rules: `docs/research/PROCESS-CHECKS.md`.
* Owner real-slip log: append-only `owner_slips` / `owner_slip_results` (migration 0010, immutability triggers);
  `POST /owner-slips`, `GET /owner-slips`, `POST /owner-slips/{id}/takeaway`, `GET /owner-slips/summary` (batches of 20;
  "not enough slips yet" under 20). The settlement job grades them from final box scores with the paper ledger's rules.
  Never a paper ticket, never in model performance.
* JARVIS: `run_process_check` and `get_owner_slip_summary` (read-only).
* Tests: backend suite with `tests/test_process_check.py` (every check's paths, read-only transaction, thin legs, slip tiers,
  owner-slip immutability, settlement, batching, auth). Frontend NOT built on this branch.

## 0.9.1 — 2026-11-30 (risk policy 1.4: high-usage players in top picks)
* Owner directive: top picks should be players with high usage. A player pick now needs a last-10 average usage rate of
  at least 20% (5+ games measured); game markets unaffected; everything else in 1.3 unchanged (D-043).
* Each selection's evidence now records `usage_l10` and `usage_n`.
* 2026-11-30 slate (development database): eligible player lines 210 → 110; the points board now starts with Brandon
  Miller, Coby White, Ajay Mitchell, Darius Acuff Jr., Mikel Brown Jr. and Jayson Tatum (usage 25–33%).

## 0.9.0 — 2026-11-29 (Parlay Pro: Parlay Builder, free DraftKings via ESPN, scanners; owner approved)
* Owner: free market sources only ("there has to be a way we do this for free"; D-042).
* New append-only `market_observations` (migration 0009, immutability trigger): one normalised row per side of each
  listed market with provider, book, contract (over_under | milestone | yes_no | spread | moneyline), side, threshold,
  comparator, prices, status, rules text, original wording, source and observation times, and a change class
  (new | threshold | status | price | same). Unchanged rows are not re-inserted (6-hour heartbeat); a market missing from a
  complete fetch gets a `status = unknown` row. Kalshi contracts are mirrored on every observation pass (Kalshi tables unchanged).
* DraftKings via ESPN's public core API (`EspnCoreProvider`, provider id 100, all pages), with the existing market watch and at
  most once per game per 10 minutes. "N+" milestones are one-sided (side over, gte N) and become research quotes (book DraftKings,
  line N - 0.5) only for the 11 supported stats, a matched player (ESPN athlete id) and a consistent ladder. Paired "Total" lines
  have no side label: stored `unlabelled`, never quoted, never modelled, never shown as over/under. Colliding ladders (two
  "Rebounds Milestones" ladders in one payload) and inconsistent ladders are `ambiguous`. A 404 or schema change is recorded and
  skipped. Real payload captured as `tests/fixtures/espn_dk_propbets.json` (trimmed).
* Research: DraftKings milestone ladders are keyed per rung like Kalshi (`research.is_ladder_quote`), so the unchanged main-line
  rule picks one line per player, stat and book from prices only. No risk rule changed (`gizer-risk-1.3`).
* The Odds API is no longer called by the edition job; it is fetched on demand for one game
  (`POST /parlay/games/{id}/odds-api/refresh`, owner) and refused before any credit-costing request when the month's credits
  are insufficient. Still NOT VERIFIED live (no key). Fanatics: not connected (no free source).
* New `gizer/api_parlay.py`: `GET /parlay/slate`, `GET /parlay/games/{id}/markets?category=`, `GET /parlay/players/{id}/research`,
  `GET /parlay/compare`, `POST /parlay/slip/evaluate` (reuses the builder evaluation; joint probability only when every leg has a
  validated model probability; `combined_quote` always null with label "UNAVAILABLE"; leg prices never multiplied),
  `POST /parlay/slips`, `GET /parlay/slips`, `POST /parlay/slips/{id}/delete` (owner, soft delete, no paper ticket),
  `GET /scanners`, `GET /scanners/{id}/results`. Contract in `docs/architecture/API-CONTRACT.md`.
* Six scanners (`gizer/scanners.py`, tables `scanner_runs`, `scanner_records`, append-only): master leg, Top One, Top Two (second
  record only when it passes the dependency check: never the same player; same team needs stored teammate |ρ| < 0.10, else
  abstain), market coverage, availability, validation (demote only). Run after each edition and after material availability
  changes (deduplicated). Confirmed Top One / Top Two records get paper tickets through the existing ledger (paper only).
* Tracking: `paper_tickets.category` (additive column); `/performance/strategies` reports single, top_one, top_two, sgp, cross and
  2–5-leg groups separately with an effective sample size that does not count overlapping tickets as independent.
* JARVIS: five read-only tools (get_parlay_slate, get_game_markets, compare_market_observations, get_scanner_results,
  evaluate_research_slip). `docs/jarvis/AI-PROVIDERS.md`: provider evaluation and interface sketch; no provider added, budget unchanged.
* TESTED: backend 205 passed (33 new in `tests/test_parlay_pro.py`, Kalshi mirror assertions in `test_core_intel.py`, governance
  route list, migration head 0009); `ruff --select E9,F` clean.
* VERIFIED live (development database `gizer_props`, 2026-11-29 slate of 10 games): 19 ESPN requests, 0 failures, 11,326
  observations, 6,371 milestone quotes, 905 unlabelled pairs (1,810 rows), 958 ambiguous rows, 131 athletes matched, 0 unmatched;
  an update edition evaluated 12,582 selections in 36 s; Kalshi mirror 11,540 rows on the first pass, 667 on the next.
  NOT VERIFIED: Server M timings and memory, frontend integration, forward hit rate of scanner picks.
* Frontend `/parlay-builder` (same release):
* New full-screen workspace `/parlay-builder` (own layout, slim header with back link, date selector, Ask JARVIS),
  opened from a new "Parlay Builder" button in the top bar. The left sidebar menu is unchanged.
* Desktop: games with logos, tip-off (ET), observed scores and per-book market counts, book filters (FanDuel and
  Fanatics shown as not connected); the selected game's matchup header with lineup status; category tabs; compact
  player rows with prices per book and the model estimate (or "No model estimate"); expandable research (averages
  over appearances with sample sizes, game log, projected minutes, usage, availability, model forecast, books
  compared, observed market history); a persistent research slip (kept in this browser), the API's slip check,
  "Combined quote: UNAVAILABLE", saved slips (owner), save to paper ledger, Ask JARVIS about the slip.
* Scanner tabs: All player research, Top one per game, Top two per game, Market comparison; counts, latest run and
  per-game abstention reasons; zero results shown plainly.
* Phone: sticky date and game strip, category tabs, 44px price buttons, bottom "Slip · N legs" bar opening a
  full-screen dialog.
* Types, mock and UI follow the response shapes of the backend branch `feature/parlay-pro-api` (book summaries with
  observation ids, ladders, `game_markets`, `defense` category, research and evaluation shapes, scanner records);
  owner control "Fetch FanDuel prices" calls the on-demand Odds API refresh and shows the server's reason when it
  refuses. Player legs are sent as observations (the API matches them to selections), game lines as selections.
* `Tabs` primitive: optional `aria-controls` wiring (`idBase`), disabled tabs, tighter spacing.
* Mock API: FIXTURE implementations of the parlay-pro contract endpoints; smoke suite: new Parlay Builder section
  (`SMOKE_ONLY=parlay`), owner-review screenshots (`SMOKE_ONLY=parlay-shots`). Docs: `docs/design/parlay-builder/README.md`.

## 0.8.2 — 2026-11-29 (Kalshi load fix; top picks by stat; top picks live)
* Top Picks → "By stat" (owner: "different top picks per prop… points, steals, 3 points… to build better parlays"):
  `GET /picks/by-stat` groups the selections eligible for top picks (same rules: qualified, main line, model at or
  above the floor, not invalidated, same order) by prop type and game market, one side per player per stat, not
  capped at five per game.
* Live → "Top picks live" (owner: "see the picks while the games are live"): `GET /live/top-picks` lists the ranked
  picks with the observed statistic beside the line, minutes, clock and freshness; a result appears only from the
  settlement of the pick's automatic paper ticket. The left sidebar is unchanged (a Live sub-tab).
* Fix: live trackers now measure spread and moneyline legs as settlement grades them (the picked side's margin, plus
  the spread); the research tracker had compared the home margin directly with the line.
* Owner report: the home page stayed on "Loading the slate… The server has not answered yet" on a 10-game day.
  `/command-center` itself was fast; the home page also asked `/kalshi/markets?limit=1` just for the sync time and
  counts, and that endpoint loaded every stored Kalshi observation of the slate as ORM objects and computed movement
  in Python, rebuilt every minute and after every poll. On Server M this starved the API process.
* New `GET /kalshi/summary?date=` (`date`, `sync`, `counts`, `total`, `events`, `notes`): SQL counts on the slate's
  contracts plus the same sync status and notes; reads no observation. The home page uses it.
* `/kalshi/markets` rows now come from `kalshi.movement_many()`: per-contract aggregates in SQL (latest observation,
  observation counts, extremes, first priced observation today, the observation in force at each window cutoff) and
  only those referenced rows are read; prices are still derived by `price_of` in Python, so rounding and field
  names are unchanged. "First observed" stays our first observation, not an opening price; polling is not
  real-time. The one-contract detail endpoint still reads its own history.
* Migration 0008: index `ix_kalshi_snapshots_ticker_id` on `kalshi_snapshots (ticker, id)` (additive).
* Measured on a copy of the development database (5,664 contracts on the 2026-11-29 slate, 344,812 observations of
  them: the one real poll plus synthetic bench-only polls, every 5 minutes for about 8 hours): old row computation
  6.3–6.5 s and 869 MB peak process memory; new 0.63–0.75 s and 136 MB; `/kalshi/summary` 0.01–0.11 s. All 5,664
  movement results identical to the old computation. Bench copy only; nothing synthetic was written to a kept database.
* TESTED: backend 171 passed (new `test_kalshi_scale.py`: SQL movement equals the Python computation field by field
  over 60 synthetic contracts with more than 2,000 observations at five clock positions, plus summary = list counts); web
  typecheck, lint, build; browser smoke against the mock 3697 passed, 0 failed. NOT VERIFIED: timings on Server M.

## 0.8.1 — 2026-11-27 (picks read like a betting board; page load fix)
* Risk policy `gizer-risk-1.3` (owner decision D-041). Owner: "all we saw was a bunch of unders when there are
  clearly better picks"; picks should look like a sportsbook board and be broken down by combinations. Cause found on
  the production 2026-11-27 pregame edition: 1.2 ranked by probability, so on Kalshi ladders the farthest rung always
  won (24 of 35 top picks were unders, all priced -322 to -564 with 1–3 points of margin). Top picks now use one main
  line per player and stat (the rung priced closest to even, chosen from prices only), need model probability ≥ 55%,
  and rank by lower-bound margin over break-even. On the same edition: 261 qualified main lines, 139 under / 122 over.
  Combinations and paper tickets follow automatically (they are built from top picks).
* Picks show as board lines: player photo, name, stat, projection, model %, break-even, edge, and an Over/Under pill
  with the American price. Parlay cards list each leg the same way with the combined leg odds (labelled as the
  product of leg prices, not a sportsbook quote) and the model hit chance. Leg dicts gain `subject_id`,
  `subject_type`, `headshot_url`; selections gain `main_line` (additive API changes).
* Page load: every page request ran a group-by over all of the day's selection rows (about 149,000 across 23
  editions; 2.6 s on Server M) to find each game's latest edition. Now one index lookup per game on the new index
  `ix_selections_game_edition` (migration 0007). The API's selection cache is capped at 32 game blocks (was 96) to
  relieve memory on Server M, which was out of swap.
* TESTED: backend 165 passed; web typecheck, lint, build; browser smoke against the mock 3697 passed, 0 failed.
  NOT VERIFIED: production page timings after deploy, forward hit rate under 1.3.

## 0.8.0 — 2026-11-27 (Project Aesthetic stage one: "Courtside" design, owner approved)
* "Courtside" design applied to the real app: light theme, Archivo Variable. Owner condition: the left sidebar keeps
  the production menu exactly (same four groups, order, names and icons) and the phone bar keeps Home, Games, Props,
  Parlays and More. All 36 destinations keep their URLs; the smoke suite compares the menu with `main` entry by entry.
* Hand-redesigned: home, live board, game page, top picks, Kalshi markets, JARVIS, games list, login, shell. The other
  routes inherit the new tokens and primitives and are not yet redesigned.
* Owner request on approval: keep team logos and player photos. All existing logos and photos are kept; picks now
  also show the player's photo or the team logo (selections carry `team_logo_url` and `headshot_url`, an additive
  API change), with the existing letters/initials fallback.
* TESTED on the fixture API: typecheck, lint, build, `npm audit` (0 high), browser smoke 3697 passed, 0 failed, backend 164 passed. NOT VERIFIED:
  production data, real devices, Safari/Firefox, screen readers.
* Decisions D-038 (typeface) and D-039 (Radix Dialog). Details: `docs/design/aesthetic/07-APP-INTEGRATION.md`.

## 0.7.3 — 2026-11-27 (player props back in top picks: player model 1.1.0)
* Owner report: top picks had become team bets only. Cause: under the 65% rule (D-037) almost no prop could qualify,
  because (1) the points, PTS+REB+AST, PTS+REB, PTS+AST and REB+AST models failed validation (overconfident: their
  80% range caught about 73% of outcomes), and (2) prop calibration was measured at one line near the player's
  average, so no prop above about 70% could be given an uncertainty interval.
* Player model `minutes_rate_nb` 1.1.0 (D-040): variance includes the player's own minutes volatility (fitted on the
  calibration period only); prop intervals use over and under calibration at seven pseudo-lines. Gate unchanged.
* Development data, walk-forward evaluation: 10 of 11 player families pass the unchanged gate (was 5); blocks still
  fails on accuracy. Coverage gaps for points-type stats fell from about 0.10 to 0.01–0.02; ECE improved in every
  family except blocks (0.0070 to 0.0087, still within 0.04).
* Same 2026-11-25 slate snapshot (21:45 UTC, two games still open), policy 1.2 unchanged: props qualified at 65%+
  went from 0 to 75 and props in top picks from 0 to 10 (7 of them three-pointers; all Kalshi contracts).
* NOT VERIFIED: that these probabilities hold forward. The record under 1.1.0 starts with the next settled slate.

## 0.7.2 — 2026-11-26 (risk policy 1.2: top picks by probability)
* Top picks now require a model probability of at least 65% and are ordered most likely first (was: ordered by margin
  over the price, which favoured long shots). Combinations and automatic paper tickets are built only from them.
* Unchanged: evidence score, positive margin at the low end of the interval, 10-point plausible-edge cap, 15% to 85%
  break-even band, freshness, candidate models research-only.
* On the 2026-11-25 slate (development database): 45 ranked picks averaging 42% under 1.1; 14 qualified selections at
  65%+ averaging 75.5% across 7 games under 1.2, mostly favourite-priced totals and spreads.
* Not shown by this change: that 65% model probability means a 65% hit rate. That needs the forward paper record.

## 0.7.1 — 2026-11-26 (JARVIS cost)
* "Quick answers" switch in the JARVIS composer (remembered per browser): ordinary questions go to the Haiku model
  with the same tools; Deep review still overrides it for one message.
* Tool results are bounded at 9,000 characters (was 14,000): each result is re-sent on every later step of a turn.
* First real cost observation: one heavy analytical question cost USD 0.11 on Sonnet (owner report, 2026-11-26).

## 0.7.0 — 2026-11-26 (GIZER CORTEX)
* Knowledge library: 20 departments of original basketball knowledge records with sources and verification status,
  loaded from versioned files; local keyword retrieval with a retrieval log.
* Player DNA and Team DNA: profiles computed from stored box scores with rule-based archetypes (rule shown) and
  rotation tendencies; tactical identity and coach identity reported as not available.
* JARVIS: six CORTEX tools and a reasoning protocol that separates verified records, calculations, model output,
  interpretation and unknowns.
* Benchmark: first tranche of questions with deterministic grading, a free retrieval check (`gizer cortex-eval`)
  and an owner-triggered answer run inside the AI budget (`gizer cortex-benchmark`).
* Knowledge Center at `/cortex`. Migration `0006_cortex`.
* Not built: semantic search, possession reconstruction, coach identities, film study (docs/cortex/ARCHITECTURE.md).

## 0.6.2 — 2026-11-26 (JARVIS analysis depth)
* New read-only tools: `get_teammate_availability_splits` (minutes, usage and production with and without each main
  teammate, with sample sizes and small-sample flags) and `get_opponent_defensive_context` (what a team allows per game
  with league rank). Both are descriptive and are not model inputs.
* JARVIS's instructions gain an analyst framework: opportunity before production, distributions around a threshold,
  shared dependence between legs, regression toward the longer record.
* First real answers from the Claude API confirmed by the owner on Server M (2026-11-26).

## 0.6.1 — 2026-11-26 (releases without building on the server)
* CI: the `images` check builds both images with Buildx and, on pushes to `main`, publishes them to the GitHub
  Container Registry tagged with the full commit id (layer cache, source and revision labels). Pull requests build only.
* `scripts/auto-update.sh` pulls the two images for the commit it deploys and starts without a build; if they cannot
  be pulled it logs why and builds on the server as before. Rollback does the same for the previous commit. Old
  release tags of this project are removed (current and previous kept). `status` shows whether pulls work and which
  image the api container runs. The release gate is unchanged.
* `scripts/update.sh` uses the same pull-or-build logic (new shared file `scripts/lib-images.sh`); `scripts/deploy.sh`
  still builds. `docker-compose.yml` image names can be overridden (`GIZER_API_IMAGE`, `GIZER_WEB_IMAGE`); defaults unchanged.
* `scripts/test-auto-update.sh`: rehearsal with a pretend docker (80 checks). Decision D-032.
* NOT VERIFIED on Server M, with a real Docker engine or against the real registry. The first release that carries
  this change is still built on the server (the updater running at that moment is the old one).

## 0.6.0 — 2026-11-26 (GIZER LIVE)
* Live game data: a dedicated `live` service polls scoreboard, box score and play-by-play (about every 15 s during
  games) and stores observations with timestamps, corrections and freshness.
* Game centre data: line scores, team statistics, sortable player box with pregame projection beside it, play-by-play
  with filters, rotations and on-court status derived from substitutions (only when consistent), observed score
  progression, deterministic end-of-quarter / halftime / final summaries.
* Watchlist (games, players, teams), tracking thresholds with events when reached, paper research tracker.
* Ten JARVIS live tools; JARVIS describes observed games and gives no in-game probability.
* Interface: scoreboard strip on every page, `/live`, game centre tabs (Overview, Box Score, Plays, Rotations, Research,
  JARVIS) with a streaming score header, `/live/following`, `/live/research-tracker`, player "Live now" block, optional
  browser notifications for reached thresholds, installable web app manifest (no offline cache).
* A late game still in progress after midnight ET stays on the default scoreboard.
* Migration `0005_live`. Evidence and limits: docs/operations/LIVE-VALIDATION.md.

## 0.5.1 — 2026-11-26 (JARVIS images)
* JARVIS accepts up to three images per message (attach, paste, drag-and-drop; downsized in the browser), reads a
  parlay or pick slip, and checks each leg against stored records. New read-only tool `evaluate_combination`
  (simulation-engine joint probability for 2 to 6 already-evaluated selections; nothing stored).
* Images are reserved at a flat 8,000 input tokens each in the AI budget.
* Provider errors are shown with the provider's own wording; stray whitespace around the API key is ignored.
* Not verified against the real Claude API (the server's key was rejected by the provider on 2026-11-26).

## 0.5.0 — 2026-11-26 (JARVIS)
* JARVIS assistant: `/jarvis` conversations with streaming answers, 39 typed read-only tools over the existing
  research services, page-context awareness, sourced memory, deterministic events and scheduled briefings.
* AI budget controller: USD 100 cumulative lifetime cap enforced by reserve-before-spend, $95 suspend line, daily
  ceiling, per-model allocations, per-request caps, emergency pause, checkpoints; `/admin/ai-budget`.
* Player opportunity profile (usage, shot volume, per-36 production, true shooting) from stored box scores.
* Migration `0004_jarvis` (reversible). New dependency: official `anthropic` SDK 2.14.0.
* `gizer jarvis-verify [--ping]` checks the key, the model ids and (optionally) one accounted paid request.
* Interface: `/jarvis` (history, streaming conversation with live tool activity, sources, memory, briefings, events),
  a global side panel (Ctrl/Cmd+J) that knows the current game, player, market or research record, and `/admin/ai-budget`.
* The real Claude API has NOT been exercised from the build environment (no key); see docs/jarvis/VALIDATION-REPORT.md.

## 0.4.6 — 2026-11-25 (page speed)
* API: evaluated selections are immutable, so each game's block is read from the database once per process
  instead of on every request (about 5,800 rows per page request before). Player-prop rows, minutes, exposure and
  the Kalshi market list are reused until the underlying data changes (`data_stamp`: highest ids of the
  append-only tables; Kalshi list at most one minute). Measured locally on a real slate, warm: selections
  0.39 s -> 0.04 s, player props 2.9 s -> 0.04 s, exposure 1.6 s -> 0.01 s, minutes 0.74 s -> 0.01 s,
  Kalshi markets 0.55 s -> 0.02 s. Not measured on Server M.
* Web: an open tab reloads itself once when the server has been updated (`/build-id.txt`), so old page code is
  never left running against a newer API.
* Updater log states after each deploy whether the history load had finished or is being resumed.

## 0.4.5 — 2026-11-25
* History load (`scripts/deploy.sh history`): models are validated and an edition is published from whatever
  history is already loaded, at the start and again after the current season, instead of only once at the very
  end. Until validation ran no model was in production, so research pages on a fresh server stayed empty for the
  whole load. Reproduced locally on a partial copy (1,281 games): validation takes seconds; six models pass.

## 0.4.4 — 2026-11-25 (page audit)
* Every page audited against a real slate (9 games, ~5,800 evaluated contracts). No page errors, but several were
  unusable at real volume: Daily Editions rendered every selection (1.9M px), Top Picks, Builder, Model Registry,
  Backtesting and Research Lab ran to tens of thousands of pixels; Player Comparison and Historical Performance
  opened blank; Same-Game Research was empty; prop pages said no provider was configured although Kalshi was.
* API: `/selections` is paginated and filterable; edition and game detail return bounded lists with counts;
  one main line per market on game cards; per-game same-game combinations; accurate prop-source messages;
  schedule ingested seven days ahead.
* Web: paged and grouped selection lists, collapsed metric details, slate-player defaults on comparison and
  history, per-game collapsible injury feed. Largest page is now 8,080 px at 1440 wide on the same data.
* Smoke suite gained a large-slate guardrail (page-height limits, bounded requests): 2,103 checks.

## 0.4.3 — 2026-11-25
* Updater: the history load is started as an independent systemd job (it was being stopped when the update job
  ended) and is restarted automatically until it has finished once.
* Confirmed lineups carry position, jersey and photo from the box score.

## 0.4.2 — 2026-11-25
* Unattended server updates (`scripts/auto-update.sh`, `scripts/install-auto-update.sh`): deploys the
  `production` branch after its checks pass, with health check and rollback.
* `scripts/update.sh` for manual updates (the earlier one-line command stopped itself before doing anything).

## 0.4.1 — 2026-11-24
* Dashboard: Kalshi Market Watch and market detail, Minutes Intelligence, injury change centre, game-page
  minutes and Kalshi sections, player minutes block and contract ladder.
* History load fetches newest games first, current season first. `gizer quickstart` gives a fresh server
  today's slate, injuries, projected lineups, Kalshi markets and an edition within about a minute.
* Lineup projection falls back to a team's last ESPN box score when its history is not loaded yet.

## 0.4.0 — 2026-11-24 (Core Intelligence V1.0)
* Kalshi market intelligence (read-only): contract discovery, conservative interpretation with verbatim rules,
  append-only price observations, descriptive movement, market detail with event timeline. Kalshi quotes feed
  the research engine as book `Kalshi`.
* Minutes and rotation intelligence: profiles, projection with empirical band, tiers, rotation classes,
  evaluated minutes model (candidate) and a measured tier study.
* Availability change events; `availability_watch` and `market_watch` jobs; change-triggered `update` editions.
* Risk policy 1.1: qualifying price band, `stale` classification. Migration 0003. 33 new backend tests.

## 0.3.1 — 2026-11-24
* Starting Lineups: new default "Lineup board" view — one compact card per game with both teams side by side,
  five starters with position, availability tags (Q / D / DTD / OUT), a "May not play" list and the game line.
  The previous table with projected and recent minutes remains as the "Detailed (minutes)" view.
* Server scripts: `deploy.sh`, `connect-caddy.sh`, `reset-owner.sh`. First production deployment recorded.

## 0.3.0 — 2026-11-24 (V3)
* Player intelligence: appearance-based history windows (L3–L30, season, previous season), distributions,
  descriptive threshold comparison, splits with small-sample flags, game logs, missed games.
* Lineup intelligence: confirmed starters and did-not-play records from box scores, labelled projections,
  append-only snapshots, change detection wired into editions and pregame checkpoints.
* Player props: eleven market types with per-family models and gates; quote origin; owner-entered and
  hypothetical markets with audit trail; props table; provider configuration centre; strategy performance.
* Premium redesign: design system, four-group navigation, Overview, Player Props, Starting Lineups, player
  profile with history chart, comparison, matchups, mobile bottom navigation Home/Games/Props/Parlays/More.
* Reversible migration 0002; model cards generated from stored evaluations; dependency upgrades after CI audit.

## 0.1.0 — 2026-11-24
Initial build (Phase 1 foundation + Phase 2 parlay-first command center, combined).

* Warehouse schema with append-only snapshot, prediction and ledger tables enforced by database triggers; Alembic baseline.
* Provider adapters: PBP Stats (results, box scores), ESPN (schedule, game odds, injuries), The Odds API (props; needs a key).
* Modeling: point-in-time features, three baselines, minutes-rate negative-binomial player model, gradient-boosting
  challenger, efficiency-based team model, walk-forward evaluation, registry with independent promotion gate.
* Correlation lab: empirical residual correlations, Gaussian-copula joint simulation, joint-frequency validation.
* Research: GIZER GUARD risk officer, ranked top-five per game, combination engines (2–6 legs, same-game, cross-game),
  immutable versioned editions with change tracking and invalidation events.
* Paper ledger: fixed-unit virtual tickets, settlement (win/loss/push/void/unresolved), superseding corrections,
  forensic reports, per-engine results with confidence intervals, exposure/shared-risk simulation.
* Operations: 18 agent workflows, PostgreSQL job queue, DST-aware scheduler, pregame checkpoints, heartbeats, pause switch.
* API v1 with owner authentication, CSRF, roles, rate limiting, audit log. Next.js command center.
* Docker Compose stack, backup + restore test, smoke test, CI workflow, governance documents.
