# Runbook

All commands run in `/opt/gizer-nba` on Server M unless noted.

## Daily rhythm (America/New_York, DST-aware)
04:00 settlement · 06:00 historical refresh · 08:00 morning intelligence · 10:00 / 12:00 / 15:00 editions ·
pregame checkpoints ~90/60/30/10 min before each tipoff · live status every 30 min while games are in
progress · Monday 05:00 weekly evaluation · 1st of month 05:30 monthly review. A missed run is caught up if
the scheduler comes back within 2 hours; later than that it is skipped (never duplicated).

## Health
```bash
docker compose ps
curl -s localhost:3410/api/v1/health/ready           # database / worker / scheduler (HTTP 503 when one is down)
curl -s localhost:3410/api/v1/health/data            # injury report, edition, schedule source, jobs, disk (HTTP 503 when one fails)
docker compose exec api gizer status                  # heartbeats, schedule, recent jobs, dead-letter count
docker compose logs --tail 100 worker scheduler
```
UI: **Agent Operations** (per-agent last success), **Data health** (provider status, freshness), **Admin** (jobs).

## Common situations
| Symptom | Meaning | Action |
|---|---|---|
| Warning "No live worker heartbeat" | worker containers down | `docker compose up -d worker research-worker` |
| Everything "rejected: no fresh injury report" / "stale" | no injury snapshot is fresh: the official NBA injury report (primary, D-048) could not be read and the ESPN fallback failed too. When only some teams are held back, those teams have not submitted their report yet | the warning on the Command Center and `/data-health` (`freshness[].refresh.last_error`) shows the last refresh error (also Agents → agent-04); check `provider_calls` for provider `nba_official`, and for `espn` `/injuries`; ask JARVIS to refresh injuries after fixing; research correctly abstains until it recovers |
| No picks, "no verified market quotes" | odds not published yet / provider down | normal early in the day; otherwise check the market agent |
| Player props "unavailable" | no Odds API key is configured (neither `GIZER_ODDS_API_KEY` nor a key entered in Settings), or a stored key can no longer be read | the owner enters the key in Settings (D-045); Settings shows whether one is configured and where it came from. Quotes are fetched when the owner asks and, from the release that contains D-051, once a day at 14:40 ET (`fanduel_daily`), always within the monthly credit cap |
| Tickets stay "unresolved" | box scores not available yet | retried at 04:00 and 06:00; `gizer settle --date YYYY-MM-DD` |
| Dead-letter jobs > 0 | a job failed 4 times | read `jobs.error`, fix cause, `gizer run-job <name>` |
| Model shows "candidate" | failed the promotion gate | expected and safe: that family produces no qualified picks |

## Manual operations
```bash
docker compose exec worker gizer run-job edition --args '{"kind":"midday"}'
docker compose exec worker gizer run-job settlement --args '{"date":"2026-11-23"}'
docker compose exec worker gizer run-job weekly_evaluation
docker compose exec worker gizer backtest --no-register      # evaluate without touching the registry
```
Pause/resume all scheduled work: Admin page (owner) or `POST /api/v1/operations/pause`.

## Updates

**Automatic (recommended once installed).** A systemd timer runs `scripts/auto-update.sh` every 5 minutes. It
deploys the `production` branch — never `main`, which carries work in progress — and only when every GitHub
check on that exact commit passed. It is fast-forward only, refuses to overwrite local changes, waits for the
application to report ready, rebuilds the previous version if it does not, and never retries a release that
failed. It pauses and resumes the history load around a restart.

It does not compile the application: GitHub Actions builds the two images for every commit on `main` and the
updater pulls the pair for the exact commit it deploys (`ghcr.io/llamanftstaking-glitch/nba-api|nba-web:<commit>`).
If it cannot pull (server not signed in to the registry, registry unreachable, image missing) it says why in the
log and builds on the server as before. NOT VERIFIED on Server M yet; setup is in DEPLOYMENT.md, "Updates".
```bash
bash scripts/install-auto-update.sh          # switch on (root)
bash scripts/install-auto-update.sh off      # switch off
bash scripts/auto-update.sh status           # deployed commit, last failed release, whether registry pulls work,
                                             # which image the api container runs, recent log
systemctl list-timers gizer-nba-update.timer # next run
```
The updater also keeps the one-off history load alive: until `.auto-update/history.done` exists it starts the
loader (as its own systemd job, `gizer-nba-history`) whenever it is not running. Progress: `tail -n 5 history.log`;
state: `systemctl status gizer-nba-history`.

Promoting a release (from a development machine, after verification and green CI): `git push origin main:production`.
Database migrations are forward-only and are not reversed by a rollback. **A rollback across a release that added a
migration is not expected to start.** The `migrate` service runs `alembic upgrade head` from the image being
started (`docker-compose.yml`), and every other API service waits for it to finish successfully. After the new
release has migrated, the database is stamped with a revision the previous code does not contain, so the previous
image's `migrate` step stops with an error and the old `api`, `worker`, `scheduler` and `live` containers are not
started. The updater then logs `ROLLBACK DID NOT BECOME READY` and manual action is needed: fix forward with a new
release, or restore the database from a backup taken before the migration (destructive, owner approval). A rollback
across a release without a migration does not meet this. Status: read from `docker-compose.yml` and
`scripts/auto-update.sh`; **never rehearsed**, on Server M or locally. Read the log if a rollback is reported.

A failed release is remembered. The updater writes the commit id to `.auto-update/failed` when a check on that
commit concluded as failed, and when the release did not become ready. It then skips that commit on every run, even
if the check is later re-run and passes. The file is cleared only when a newer commit is deployed successfully. To
have the same commit considered again, remove the file (`rm .auto-update/failed`); the next run evaluates it from
the start. `bash scripts/auto-update.sh status` shows the remembered commit as `last failed`.
Migration 0008 (0.8.2) adds the index `ix_kalshi_snapshots_ticker_id` on `kalshi_snapshots (ticker, id)`; it is
additive (no row changes) and its build is a one-off scan of the observation table at the first start of 0.8.2.

**Manual.** `git pull && bash scripts/update.sh` — pull the images for that commit (or build if that is not
possible), wait for ready, fast first pass, resume the history load.

**Images: checks and troubleshooting.** The update log is `.auto-update/update.log`.
| What you see | Meaning | Action |
|---|---|---|
| `pulled images for abc1234; starting without a build` | normal release, nothing compiled on the server | none |
| `registry images unavailable (this machine is not signed in ...); building on this machine` | the packages are private and the server has no sign-in, or the token expired | one-time `docker login ghcr.io` as root (DEPLOYMENT.md); the release still installed |
| `... (no image published for commit ...)` | the commit never ran the `images` check on `main` (for example an old commit used for a rollback) | none; it was built on the server |
| `... (pulling ... took longer than 300s)` | registry or network slow | none; raise `GIZER_AU_PULL_TIMEOUT` only if it keeps happening |
| `... (... was built for amd64, this machine is ...)` | the server's processor type differs from the GitHub runner | none; builds on the server stay in use (tell the engineer) |
| `... (docker compose is pinned to a registry tag ...)` | `GIZER_API_IMAGE` / `GIZER_WEB_IMAGE` are set in the server's `.env` or override | remove them; the updater manages the image names itself |
| status: `registry pulls : NOT working` | as the matching log line above | as above |

```bash
touch .auto-update/no-pull                   # force every release to build on the server (remove the file to undo)
GIZER_AU_NO_PULL=1 bash scripts/update.sh    # force one manual update to build
docker image ls ghcr.io/llamanftstaking-glitch/nba-api   # release images kept here: the current and the previous one
bash scripts/test-auto-update.sh             # rehearsal of the updater with a pretend docker (safe anywhere)
```
The updater removes older tags of those two image repositories only. It never runs a prune and never touches
images of other projects on the server. Images left over from earlier builds on the server are not removed
automatically; `docker image ls --filter dangling=true` shows them, and removing them is an owner decision
because the list is shared with the other projects.

## Backups
Daily `pg_dump -Fc` into the `backups` volume, 14-day retention.
```bash
docker compose exec backup sh /scripts/backup-once.sh
docker compose exec backup sh /scripts/restore-test.sh     # restores into a scratch DB, verifies, drops it
```
Full restore (destructive — owner approval required): stop `api worker research-worker scheduler`, create an
empty database, `pg_restore --no-owner` the chosen dump into it, start services, run the smoke test.

## Model changes
Never edit a production model in place. Register a new version (candidate) → walk-forward evaluation →
auditor gate → promotion; the previous version becomes `retired` and can be restored by promoting it again
through the same gate. Do not retrain or promote because of one bad night (RULE 24).

## Corrections
Never update or delete ledger rows (the database will refuse). A wrong settlement is fixed by correcting the
underlying game data and re-running settlement, which appends a superseding row and an audit event.

## Regenerating `apps/api/requirements.lock`
`uv pip compile pyproject.toml -o requirements.lock` omits `setuptools`, which the API image needs to install the
package (`--no-build-isolation`). After regenerating, append the pinned line `setuptools==<current pin>` again and
let the `images` check on GitHub confirm the build (it failed on 2026-11-26 when this line was dropped).


## Private repository (owner decision 2026-11-27)

The server reads three things from GitHub: the `production` branch (git fetch), the check results of a commit (GitHub
API) and the two images (GHCR). While the repository is public none of them needs a login. Before switching it to
private, give the server read-only access; otherwise updates stop (the site keeps running the deployed version and the
updater logs `fetch failed`).

1. On GitHub: Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate. Repository
   access: only `llamanftstaking-glitch/nba`. Permissions: Contents **read-only**, Checks **read-only**, Metadata read-only (automatic).
   Expiry: up to one year; note the date.
2. Same page, **Tokens (classic)** → Generate, scope `read:packages` only (GHCR does not accept fine-grained tokens).
3. On Server M, store the first token in a root-only file (paste it at the hidden prompt, nothing is echoed):
   ```bash
   sudo install -d -m 700 /etc/gizer-nba && read -rs T && printf '%s' "$T" | sudo tee /etc/gizer-nba/github-token >/dev/null && sudo chmod 600 /etc/gizer-nba/github-token && unset T
   ```
4. Sign the server in to the image registry with the second token (hidden prompt again):
   ```bash
   read -rs T && printf '%s' "$T" | sudo docker login ghcr.io -u llamanftstaking-glitch --password-stdin; unset T
   ```
5. Switch the repository to private (Settings → General → Danger Zone → Change visibility), then set both packages
   `nba-api` and `nba-web` to private (Packages → package settings → Change visibility).
6. Check on the server: `cd /opt/gizer-nba && sudo bash scripts/auto-update.sh` then `bash scripts/auto-update.sh status`.
   Expect no `fetch failed` line and `registry pulls  : working`.

The git remote of `/opt/gizer-nba` stays `https://github.com/llamanftstaking-glitch/nba.git`; the token is added at
fetch time only. A manual `git pull` on the server then needs the same token (or use the updater). Rotate a token by
repeating step 3 or 4. Never paste a token in chat, a screenshot, the repository or `.env`.

## The Odds API key (D-045)
The owner enters it in Settings → Data providers (stored encrypted in `settings`, key `cred.odds_api`). A value in the
server `.env` (`GIZER_ODDS_API_KEY`) takes precedence. If the database password in `GIZER_DATABASE_URL` changes, the
stored key can no longer be decrypted: Settings shows "Not connected"; paste the key again. Remove it from Settings.
