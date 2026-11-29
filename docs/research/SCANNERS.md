# Research scanners (Parlay Pro, 0.9.0)

Code: `apps/api/gizer/scanners.py`. Tables: `scanner_runs` (one row per run) and `scanner_records` (one row per
included record, abstention or summary, always with a reason). Both are append-only (immutability triggers).

Scanners read **stored data only**. They never call a provider, never compute a probability and never change a
classification. Every probability they show is a model estimate from the latest edition's `Selection` rows (the
forecast of record); it is not an observed hit rate.

## When they run
* After every published edition (`job_edition`, all six, in order).
* After a material availability or lineup change (`job_availability_watch` enqueues `scanners` with
  `availability` + `validation` only, deduplicated to once per 10 minutes).
* A scanner failure is recorded in the job result and never fails the edition or watch job.

## The six scanners
| # | Id | What it records |
|---|---|---|
| 01 | `master_leg` | Every evaluated player market of the latest edition per game, counted by classification; the main lines (up to 300 per game, risk-policy order) are recorded individually with their classification and first reason. |
| 02 | `top_one` | At most one record per game: the best-ranked selection eligible for top picks (`research.top_pick_eligible`: qualified, main line, model probability ≥ the top-pick floor; not invalidated), ordered by `research._rank_key`. Otherwise one abstention stating the counts (evaluated, qualified, on a main line, above the floor). |
| 03 | `top_two` | The Top One record, plus a second record only if it passes the dependency check against the first. Otherwise an abstention with the reasons for the candidates checked. |
| 04 | `market_coverage` | Per game, since the previous coverage run: new markets, markets no longer listed, threshold moves and price changes per provider from `market_observations`; individual threshold moves (up to 30 per game). Abstains for a game with no stored observation. |
| 05 | `availability` | For each material availability change (and lineup change) recorded since the previous run: a Top One / Top Two record whose player is now listed Out is `invalidated`; one whose teammate's status changed is `flagged`; other events are `observed`. Research is never edited: the update edition re-evaluates the game. |
| 06 | `validation` | Re-checks every included Top One / Top Two record: invalidation events, classification, evidence ≥ 65, interval low end above break-even, model still production, quote still listed at the same price and line, quote re-verified within 12 hours, injury snapshot within 8 hours, Kalshi contract still `normalized`, DraftKings milestone still listed and `normalized`, and the availability scanner's invalidations. Outcome is `confirmed` or `demoted`. **It can only demote**: it reads only records another scanner already included and has no path that adds or promotes one. |

### Dependency check (Top Two)
* Same player as the first record: rejected (same minutes and role).
* Same team: uses the stored teammate residual correlation for the two statistics from the latest correlation
  evaluation (`simulation.estimate_correlations`). |ρ| ≥ 0.10 is treated as an obvious dependency and rejected. If no
  estimate exists, the check cannot be made and the candidate is not used (the reason is recorded).
* Different teams: passes; the stored opponent correlation is shown when available, and the shared game script is noted.
The threshold 0.10 is a scanner convention, not a risk-policy rule.

## Paper tickets
After the validation scanner, `scanners.auto_tickets` records fixed-unit **paper** tickets (existing ledger functions,
`source = auto`) for confirmed records only: one single per game with `category = top_one`, and one two-leg ticket per
game with `category = top_two` when both records are confirmed. Never for owner-entered prices, never after tipoff,
never duplicated. These tickets overlap the edition's own automatic singles; the tracking report therefore gives an
effective sample size per category (see below).

## Tracking categories
`/performance/strategies` adds groups of kind `category` (single, top_one, top_two, sgp, cross) and `legs`
(2, 3, 4, 5-leg). Each group carries the usual record, hit rate, losses and simulated return, plus
`effective_n` (decided tickets after greedily dropping any ticket that shares a selection with one already counted),
`decided`, `distinct_selections` and an overlap note. Tickets created before 0.9.0 have no stored category and are
categorised from their structure. Unfavourable results are reported like any other.

## Endpoints
`GET /scanners` (last run with games, markets, qualified, rejected, missing data, duration; runs in the last 7 days)
and `GET /scanners/{id}/results?date=` (the latest run's records; Top One / Top Two records carry the latest
validation status and an `effective_status`).

## Measured on the development database, 2026-11-29
After an update edition with fresh injuries: Top One 10 records (one per game), Top Two 20, validation 30 confirmed,
0 demoted; all six scanners together 7.2 s. With a stale injury report the same slate produced 10 abstentions per
scanner ("0 qualified"). Forward hit rate NOT VERIFIED.
