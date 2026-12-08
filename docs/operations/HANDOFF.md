# GIZER NBA — handoff (2026-12-08)

For the Claude Code session on the owner's Mac taking over this build. Read `CLAUDE.md` first (its rules are not
repeated here), then `PROJECT-STATE.md`. Status words are used as defined in `CLAUDE.md`.

## 1. Where things are

| Item | Status |
|---|---|
| `production` (Server M, https://nba.gizergroup.com) | `357370a` = 0.10.2. Pushed with all four GitHub checks green. **Deployment NOT VERIFIED** by the cloud session (it cannot sign in); `/api/v1/health/ready` answered ready |
| `main` | `production` plus the 0.11.0 backend snapshot (ticket builder, fetch-all). IN PROGRESS: do not promote until the frontend exists and the smoke suite passes |
| Injury report on production | **Stale since 2026-12-02 17:40 ET. Root cause NOT VERIFIED.** Every 12-07 record was `stale`, nothing qualified, Top Picks empty. See section 2 |
| The Odds API key | Entered by the owner in Settings on 12-07 (0.10.1, D-045). FanDuel fetch on production NOT VERIFIED by us |
| Repository | Still public. Owner decided to make it private: follow `RUNBOOK.md` → "Private repository" BEFORE flipping it |

## 2. First job on the Mac: why production stopped saving the injury report

This blocks everything (the risk officer holds every record back, the ticket builder abstains).

What is known:
* ESPN's `/injuries` answers normally (92 rows on 12-07) and the same code ingests it into a development database.
* No code that touches injury ingestion changed between 11-30 and 12-07.
* Editions kept publishing, so the worker and scheduler run. `job_edition` → `_refresh_inputs` swallows the agent-04
  error on purpose (fail safe); `availability_watch` raises it.
* 0.10.2 made the failure visible and removed two ways a single entry could drop a whole report (one malformed entry;
  text longer than a column). Whether either was the cause is unknown.

How to find it (owner signed in, or on the server):
1. Home page warnings or `GET /api/v1/data-health` → `freshness[0].refresh.last_error` and `consecutive_failures`.
2. Agents page → "Injury Intelligence Analyst" → Summary / error.
3. On the server:
   ```bash
   cd /opt/gizer-nba && docker compose exec postgres psql -U gizer -d gizer_nba -c "select started_at, status, left(error,200) from agent_executions where agent like 'agent-04%' order by id desc limit 10"
   ```
   ```bash
   cd /opt/gizer-nba && docker compose exec postgres psql -U gizer -d gizer_nba -c "select called_at, status, ok, left(error,120) from provider_calls where endpoint='/injuries' order by id desc limit 10"
   ```
   ```bash
   cd /opt/gizer-nba && docker compose exec worker gizer run-job availability_watch
   ```
Read the error before changing anything. If ESPN refuses the server's address (HTTP 403), that is a provider access
restriction: do not work around it without an owner decision (`CLAUDE.md`, GIZER LIVE rules apply in spirit).

## 3. The build in progress: 0.11.0 (D-046)

Owner's request: one tap to fetch FanDuel for every game, and a "Build ticket" that applies his rules.

DONE (backend, on `main`, TESTED: see `CHANGELOG.md` for the suite count):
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
