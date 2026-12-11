# GIZER NBA — handoff (2026-12-09)

For the Claude Code session on the owner's Mac taking over this build. Read `CLAUDE.md` first (its rules are not
repeated here), then `PROJECT-STATE.md`. Status words are used as defined in `CLAUDE.md`.

## 1. Where things are (updated 2026-12-09 02:30 ET by the cloud session)

| Item | Status |
|---|---|
| `production` = `main` | `aff264e`. All four GitHub checks green. Includes Project Pocket (D-047), the official NBA injury report (D-048), the ESPN host change and slower polling (D-049) and the 0.11.0 backend (ticket builder, fetch-all; no screens yet) |
| Verified by the cloud session on `aff264e` | Backend 263 passed, lint clean, frontend typecheck and build clean. From a development machine: ESPN scoreboard answers on `site.web.api.espn.com`; the official injury report is read and stored. Production from outside: `/api/v1/health/ready` ready (database, worker, scheduler), `/login`, `/sw.js`, `/manifest.webmanifest` 200. Signed-in pages NOT VERIFIED by the cloud session |
| Injury report | FIXED (D-048). Cause was ESPN's CDN refusing Server M on `site.api.espn.com` since 2026-12-02 |
| The Odds API key | Entered by the owner in Settings on 12-07 (D-045). FanDuel fetch on production NOT VERIFIED |
| Repository | Still public. Owner decided to make it private: follow `RUNBOOK.md` → "Private repository" BEFORE flipping it |

## 1a. Mac session, 2026-12-10: audit fixes on `main`, NOT released (for the cloud session doing B1)

Done from `AUDIT-2026-12-09.md` section 7, in order, each with tests: B2 B3 B4 B7 B9 B13 B14 (D-050); O1 O2; S1
(updater half) S2 S3 S4; F1 to F13; B5 B6 B8 B10 B11 B12 B15 B16 B17 B19; O6; the documentation pass. Also D-051
(daily two-market Odds API fetch) and the "Fetch FanDuel for all games" button. Details: `CHANGELOG.md`.
Backend 284 passed; browser smoke 3942 passed, 0 failed (plus two new checks since).

What B1 should know:
* Decision numbers D-050, D-051 and D-052 are taken. D-052 (1) records the owner's answer for B1: tickets use
  risk-approved records only.
* A team that has not submitted its report, or has an unreadable report line, now makes its records `stale` (they
  were `rejected`), so `HELD_BACK` in `api_parlay.py` already drops them. The other B1 cases are untouched.
* Read availability through `ingestion.Availability(s, game_date)` (`.by_player`, `.held(team_id)`,
  `.status(player_id, team_id)`), not `latest_injuries(s)` keyed by player: one report now holds two game dates.
  `api_parlay.py:201, 339, 728` still use the old form (they read today's lines by default, which is right for
  today's slate) and were left for you.
* I changed two small places in `api_parlay.py`, both above the ticket builder: `_queue_update_edition` (own dedupe
  key, B6) and the note text in `parlay_odds_api_refresh_all`. Nothing inside `build_ticket` or `evaluate_slip`.
* Migration `0011_injury_game_date` is new: a release containing it cannot be rolled back automatically (audit O3).
* Waiting on B1 before they are built: the "Build ticket" panel, the results (receipt) page for built tickets, the
  builder options (overs only, one leg per game, long-absence exclusion) and the per-leg nearby-lines view. They all
  sit on `build_ticket`.
* Not done from the audit: F14, F15 (owner decision), S5 to S14, O3 to O5, O8, and the Kalshi half of B5.

## 1b. Cloud session, 2026-12-11: B1 done
`build_ticket` offers only `standard` / `high_confidence` records, reads availability through
`ingestion.Availability(s, date)` (a held team is excluded; an unknown status counts as listed), keeps a record
invalidated by `key`, and `evaluate_slip` gives a joint only when every leg is approved. Excluded reasons are now
"not approved by the risk officer (…)" and "team's injury report not submitted or not readable". No `watchlist`
opt-in exists: most 90%+ lines are `watchlist`, so "six legs at 90%" usually returns one or two; the panel should say
why (the `excluded` counts) rather than look broken. Rules and evidence: `docs/research/TICKET-BUILDER.md`.
Since then (D-053, owner "Yes add"): four defaults in `build_ticket`, each a request field: `sides` (over),
`max_expected_margin` (10), `max_slips_per_player` (2, counted from saved research slips and logged owner slips for
the day's games), `skip_returning` (true), plus `exclude_player_ids`. The response has `games` (projected margin,
skipped or not) and each leg `on_slips_today`. The panel should offer these five and, when building several tickets
in a row without saving, pass the players already used as `exclude_player_ids`.

## 2. Things to watch (found 2026-12-09)

**Full audit: `docs/operations/AUDIT-2026-12-09.md`; start with its section 7 (order of work). The complete report
with the security and operations sections is with the owner.**

* **Overnight the official report lists every team as "NOT YET SUBMITTED"** (02:00 ET on 12-09: 26 teams, 0 players).
  By D-048 those teams' players and games are held back until the team submits. Check what the 10:00 ET edition can
  qualify; if morning editions are routinely empty, that is an owner decision (wait for submissions, or use ESPN's list
  for teams that have not submitted), not something to loosen quietly.
* **Ticket builder accepts legs the risk officer rejected as "Implausible difference vs market"** (seen on 12-08:
  Champagnie PRA over 14.5 at +124). Such legs are probably model or data errors and should be excluded (hard rule) and
  counted under `excluded`. `gizer/api_parlay.py::build_ticket`; add a test.
* `/health/ready` lists `live` only when the live process beat within 120 s; with the 600 s idle poll (D-049) it is
  usually absent between games. Cosmetic: nothing reads it as a failure.
* Whether ESPN keeps answering the second host is NOT VERIFIED over time (D-049).

## 3. The build in progress: 0.11.0 (D-046)

Owner's request: one tap to fetch FanDuel for every game, and a "Build ticket" that applies his rules.

DONE (backend, DEPLOYED with `aff264e`, TESTED: see `CHANGELOG.md` for the suite count):
* `POST /api/v1/parlay/ticket/build` — `gizer/api_parlay.py::build_ticket`. Contract and rules:
  `docs/research/TICKET-BUILDER.md`.
* `POST /api/v1/parlay/odds-api/refresh-all` — owner only; refuses before spending when credits do not cover every open
  game; queues one `update` edition. The single-game fetch queues it too.
* JARVIS tool `build_research_ticket` (read-only).
* Tests `apps/api/tests/test_ticket_builder.py`; both routes are in `tests/test_api.py::test_no_real_money_surface`.

NOT DONE:
1. **Frontend** (`apps/web`, read the two design skills and `docs/design/aesthetic/04-COMPONENT-ARCHITECTURE.md` first):
   * Parlay Builder (`components/parlay/builder.tsx`, `games.tsx`): an owner-only "Fetch FanDuel for all games" button
     next to the per-game one, showing games fetched, credits used / remaining, and "model estimates arrive with the
     next update edition". Disabled with the reason when not connected.
   * A "Build ticket" panel: legs (2-15), minimum chance, source, per game, statistics, value / chance, usage and
     minutes switches; result grouped by game (player, line, source, price, model estimate with interval, note),
     the "excluded and why" list, injury report age, joint estimate or the reason there is none, "Add all to slip"
     (existing `slip-store.tsx`; the slip holds 6, say so when the ticket is longer). Empty and abstain states show the
     `reason`. No combined payout anywhere.
   * `lib/api.ts`, `lib/types.ts`, `e2e/mock-api.mjs` (fixtures clearly labelled), `e2e/smoke.mjs`.
   * A shareable view: the owner shares tickets as images from his phone. A print-friendly ticket view that a phone
     screenshot captures cleanly is enough; do not add an image-rendering dependency without a `docs/DECISIONS.md` entry.
2. **Verify on production data** once the injury report is fresh: fetch FanDuel, wait for the update edition, build
   with `book=FanDuel`, compare three lines by eye with the FanDuel app.
3. Release: frontend build + typecheck, backend suite, browser smoke, `CHANGELOG.md` / `PROJECT-STATE.md`, then
   `git push origin <sha>:production` only with green checks.

## 4. Open owner decision: fetching FanDuel automatically

The owner asked (12-08) for FanDuel lines to arrive without tapping. Today The Odds API is never polled (D-042;
`tests/test_parlay_pro.py` asserts `ingest_player_props(` is not in `jobs.py`). The limit is credits, not code:

* Cost per request = number of markets x regions. All 11 prop markets for one game = 11 credits.
* Free tier: 500 credits a month. A month has about 215 NBA games.
* So the free tier covers about **2 statistics per game, once a day** (about 430 credits), with almost nothing left
  for manual fetches. All 11 statistics once a day needs about 2,400 credits a month.

Options to put to the owner (do not choose for him; a paid plan needs explicit approval per `CLAUDE.md`):
1. Free: fetch once a day shortly before the 3 PM ET edition, FanDuel only, 2 statistics (his choice, e.g. points and
   rebounds). Hard monthly cap stays in code; the job skips when credits would run out.
2. Free: keep the button (now one tap for all games).
3. Paid Odds API plan: all statistics, several times a day. Check the provider's current price before quoting one.

If he picks 1 or 3: new scheduled job, `OddsApiProvider.player_props(markets=...)` already takes the market list, add
`bookmakers=fanduel` only if the provider documents it as not changing cost, keep the credit pre-check, update the test
above deliberately, record the decision (the next free number; D-047 is Project Pocket) and update `docs/data/MARKET-OBSERVATIONS.md`. Call it scheduled or
polled, never real-time.

## 5. What happened 2026-12-05 to 12-08 (details in `CHANGELOG.md`, `docs/DECISIONS.md`)

* 0.10.0 (D-044): owner process check in the Parlay Builder, owner real-slip log ("My slips"), risk policy 1.5.
* 0.10.1 (D-045): The Odds API key entered in Settings, stored encrypted; new dependency `cryptography`.
* 0.10.2: injury-refresh failures visible and tolerant; Player Props rows showed another threshold's probability
  beside the quoted line (e.g. 84% for a 14.5 line shown beside 25.5) — fixed; model numbers were correct.
* JARVIS on production correctly refused to build a ticket on stale data. That is the intended behaviour.

## 6. The owner's ticket workflow (context for product decisions)

Each game day the owner asks for hand-built tickets and shareable images, then for grading ("receipt mode").
Rules used by hand, now encoded in the ticket builder: every leg 80%+ (owner process step 9), usage 20%+, 25+ projected
minutes, no 1+ steals / 1+ threes, one leg per game, one player per ticket and no player on two tickets, no unders on
players who gain usage from a missing teammate, only games not yet started, the latest injury batch
(`ingestion.latest_injuries`, never "latest row ever"), publish time on every image.

Results so far (final box scores; small sample): 3-4 legs at 80-90% per leg went 8 of 11; tickets of 8 to 15 legs
went 0 of 6, including the owner's own 8-leg FanDuel slip on 12-07 (4 of 8 legs). Lessons recorded: FanDuel's main
lines are tighter than Kalshi alternates, so a ticket must be judged at the book's own line; one player on many
tickets ties them together; a teammate's absence did not lift the expected players on 12-07.

Not built, offered and unanswered: adding the extra hand rules to the process check
(`docs/research/PROCESS-CHECKS.md`); a results / receipt page on the site.

## 7. Owner actions still open

1. Read the injury error (section 2).
2. Make the repository private, following `RUNBOOK.md` first.
3. Reboot Server M after games (never tested; watch it), change the site password
   (`bash scripts/reset-owner.sh` on the server), delete the old Anthropic API key in the Console.
4. Log placed slips in Parlay Builder → My slips so the 20-slip review has data.

## 8. Working on the Mac

```bash
git clone https://github.com/llamanftstaking-glitch/nba.git
```
```bash
cd nba && git checkout main && git pull
```
Backend: local PostgreSQL 16 with a `gizer` role and `gizer_nba` / `gizer_nba_test` (see `README.md`), then
```bash
cd apps/api && uv venv .venv && uv pip install -e ".[dev]" && .venv/bin/pytest -q
```
Frontend:
```bash
cd apps/web && npm ci && npm run typecheck && npm run build
```
Never put `.env`, API keys or passwords in the repository or in chat; keys go in the server `.env` or the Settings box.
Kill test servers by PID, not by name pattern. CI's secret scan flags key-looking test strings: use obvious
placeholders such as `"test" * 6`; never change the scanner configuration to get a commit through.
