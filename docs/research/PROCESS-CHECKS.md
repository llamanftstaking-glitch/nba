# Owner process checks (0.10.0, D-044)

The owner builds slips with a written process (2026-12-05). GIZER runs that process against stored data and reports
each step, with the numbers behind it, as **pass**, **flag**, **fail**, **not_available**, **not_supported** or **info**.
Research and paper testing only: GIZER never places, funds, sizes or recommends a wager, and a flag or fail never blocks
anything in the builder.

Code: `apps/api/gizer/process.py` (checks, owner slip log), `apps/api/gizer/api_process.py` (routes). Thresholds are the
constant `process.TH`; changing one is a documented change.

## Guarantees
* **Read-only.** `POST /api/v1/process/check` runs in a PostgreSQL `READ ONLY` transaction, so it cannot write any row
  (tested: a step that tries to write raises). It is a POST only because it takes a body. It writes no audit row.
* **No probability is computed or changed.** Model numbers come only from stored `Selection` rows (the registered,
  validated models' output in the research edition). A leg given as a market observation uses the selection that the
  latest edition evaluated for that exact line; without one, every model-based step says `not_available`.
* **Missing data is `not_available`** with the reason. Nothing passes silently.
* **Descriptive history.** Hit rates count appearances only (a missed game is never a zero) and always show n. A
  historical frequency is never presented as a probability.
* Stake and bankroll are only compared with the owner's own 1–3% rule when the owner typed both; the check does not store them.

## Request and response
`POST /api/v1/process/check` (any signed-in user; CSRF required)
`{kind: "props"|"moneyline", legs: [{selection_id} | {market_observation_id}] (1–12), slip_size?, bankroll?, stake?,
other_slip_ids?: [saved research slip ids], other_owner_slip_ids?: [logged owner slip ids]}`

→ `{kind, slip_size, legs: [{leg_id, label, player_id, game_id, selection_id, market_observation_id, market, side, line,
book, game_label, model, model_note, checks: [{step, name, status, detail, data}]}], slip_checks: [{step, name, status,
detail, data}], summary: {pass, flag, fail, not_available, not_supported, info}, policy, generated_at, injury_report_at,
thresholds, notes}`. `leg_id` is the leg's 1-based position in the request.

## Player props: per-leg steps
| Step | Check | Data used | Rule |
|---|---|---|---|
| 2 | Last 20 games | `player_box` appearances before the game date | n < 10 → not_available. Flag when fewer than half of the last 20 cleared the exact line, or when the line sits beyond the long-term average (all ingested appearances) in the direction of a recent streak (over: line ≥ long-term average and L20 average above it; under: the mirror). Shows hits, n, pushes, L20 average, long-term average. |
| 3 | Home / away split | current-season appearances at tonight's venue vs all current-season appearances | Venue n < 5 → not_available. Flag when the venue hit rate at the line is 10+ points below the season hit rate. |
| 4 | Season average and league rank | current-season appearances of every player with ≥ 10 games | Fewer than 10 games → not_available (not ranked). Flag "league leader, under leg" for a top-5 player on an under. |
| 5 | Opponent defence | **Measure used: team defensive rating** (points allowed per 100 of the team's own possessions, ≥ 5 games with possessions; same definition as Team DNA). When possessions are missing: **team allowed per game in that stat** (sum of the stat by all opponents per game, ≥ 5 games). The stat allowed per game and its rank are shown either way. | Flag an over on pts / ast / pa / pra against a top-10 defence. **Positional defence is not held** (no position-group defensive data), so it is never used; the response says so. |
| 6 | Minutes projection | `minutes.slate_minutes` (the stat models' projection; band = 10th–90th percentile of out-of-sample error for the tier) | Info; flag when the band's low end is under 20 minutes; info without a band when the minutes model has not been evaluated; not_available when no projection exists. |
| 7 | Blowout risk | latest stored team-model `margin` prediction for the game | Flag an over whose line is at or above the player's season average on a team projected to lose by 10+. Not_available without a stored margin. A non-production team model is labelled. |
| 8 | Team momentum with key players | last 10 completed games of the player's team; key players = top 3 by total minutes this season | Info: both records (all games, and only games where all three key players played). Only the second counts as momentum. |
| 9 | Price floor for the slip size | stored model probability, interval low, break-even, evidence score, sample size | 3–4 legs: pass at ≥ 80%, or 78–79.9% when **backed** (interval low ≥ break-even + 5 points, evidence ≥ 80, ≥ 20 games), else fail. 6+ legs: pass at ≥ 90%, else fail. Other sizes: info. No stored probability → not_available. |
| 11 | Order book depth and fees | latest `kalshi_snapshots` row for the leg's contract (ticker from the quote's `source_ref` or the observation) | Kalshi only. YES side: ask, ask size, ask − bid. NO side: NO ask, depth = resting YES bid size, NO ask − NO bid. Flag when fewer than 100 contracts sit at the best ask or the spread is above $0.05 ("thin book: smaller or pass"). Estimated fee `0.07 × p × (1 − p)` per contract (docs/data/KALSHI.md; exact schedule per series not verified). Sportsbooks: info "no order book (sportsbook)". Observations are polled, not real-time. |
| 13 | Thin leg | market, side, line | Fail for an over on steals or threes with a line below 1 (1+ steals, 1+ threes). Same rule as risk policy 1.5. |
| 14 | News | latest injury report time | Info: "X/beat-reporter feed not connected; latest injury report at <time>". **No X or beat-reporter feed is connected**: no free, authorised source exists and adding one needs an owner decision. |
| 15 | Timing | latest lineup snapshot for the player's team, latest injury report | Fail when listed out; flag when listed questionable / doubtful / day-to-day / probable / GTD, or when the starting lineup is not `confirmed` (confirmed comes only from a box score, so before tipoff this normally flags: wait for confirmation). |

A non-prop leg in a props check gets one `step 0 "Leg type"` fail.

## Player props: slip steps
| Step | Check | Rule |
|---|---|---|
| 12 | Leg count | Fail at 9+ legs. |
| 12 | One leg per game | Pairs from the same game use the stored dependency analysis (`scanners.dependency`): same player → fail; teammates need a stored residual correlation below 0.10 (else fail; no estimate → flag "cannot be checked"); different teams → pass with the shared-game-script note. A game market plus a prop from the same game → fail. |
| 12 | One player per slip | Fail when a player appears twice. |
| 12 | Player not on two slips | Fail when a player is also on a compared slip: the saved research slips in `other_slip_ids`, the logged owner slips in `other_owner_slip_ids`, and automatically the signed-in owner's unsettled logged slips on the same games. Not_available when nothing was compared. |
| 16 | Stake 1–3% of bankroll | Only when both stake and bankroll are given: info "within / outside your 1–3% rule". Recorded only; GIZER does not size stakes. |

## Moneylines
Per leg (moneyline legs; a non-moneyline leg gets a `step 0` fail):

| Step | Check | Rule |
|---|---|---|
| 3 | Pregame streaks | Info: last-10 record and current streak for both teams. |
| 4 | Clear mismatch | Hot = 7+ wins in the last 10, cold = 3 or fewer. Pass when the pick is hot and the opponent cold; fail when the reverse; flag otherwise ("clear mismatches only"). Not_available with fewer than 10 games. |
| 5 | Skip: both hot or a coin flip | Flag when both teams are hot, or when the stored model probability for the pick is 45–55%. Not_available without a model probability (unless both are hot). |
| 6 | Model vs momentum | Info. When the model's side and the momentum side (more wins in the last 10) disagree: "owner override available". The model number is shown unchanged and is never replaced; an override is the owner's call, labelled as such. |
| 7 | Venue records | Picked team's record at tonight's venue and the opponent's at theirs. Flag a losing record at the venue; not_available under 5 venue games. |
| 8 | Key players in | Top-3 minutes players of both teams with their latest injury status. Flag when one of the picked team's is listed. |
| 12 | Order book | As props step 11. |

Slip: **2** moneylines only (fail otherwise); **13** leg count (no 9+) and "game not on two slips" (same comparison as
the player overlap); **14** live / halftime moneylines → **not_supported** (GIZER LIVE rules: no in-game probabilities,
no live wagering guidance); **16** stake as above.

## What is not available, and why
* **X / beat-reporter news** — no feed is connected; the latest stored injury report time is shown instead.
* **Live / halftime moneylines** — not supported by design (D-030).
* **Positional defence** — no position-group defensive data is held; team defensive rating or team allowed per game is used and named.
* **Minutes restrictions** — no authorised source publishes them; none are assumed.
* **Pre-tipoff confirmed lineups** — confirmed comes only from a box score (D-012), so step 15 normally flags until then.

## Owner real-slip log (steps 17 and 18)
* `POST /api/v1/owner-slips` (owner, CSRF) `{kind, book?, stake?, bankroll?, price? (American odds of the slip as paid),
  legs: [{selection_id? | market_observation_id? | game_id + market + side, label?, player_id?, line?, price_paid?, book?}],
  notes?}`. Referenced legs are filled from the stored record; values the owner types win, because the slip is what the
  owner placed. Labelled "Your record, not a GIZER pick".
* Tables `owner_slips` and `owner_slip_results` (migration 0010) are append-only (immutability triggers). A settlement
  correction or a takeaway is a new `owner_slip_results` row (`kind = settlement | takeaway`).
* Settlement: the settlement job grades owner slips on the dates it settles (last 7 days) with the paper ledger's
  `grade_leg` (gizer-v1: postponed game or player who did not play → void; exact line → push), recording result, actual
  and minutes per leg. Idempotent. It writes only `owner_slip_results`.
* `POST /api/v1/owner-slips/{id}/takeaway` (owner) appends a written review. `GET /api/v1/owner-slips` lists the
  signed-in user's own slips with the current result and latest takeaway.
* `GET /api/v1/owner-slips/summary`: settled slips in the order logged, in batches of 20 (slip and leg wins, losses,
  pushes, voids, hit rates, kinds); the incomplete batch is shown separately; under 20 settled: "Not enough slips yet".
* Never mixed into model performance: owner slips are not paper tickets and are read by no results, calibration,
  forward-validation or strategy report (tested: `/results` is unchanged after owner slips settle).

## JARVIS
`run_process_check` (same input without stake or bankroll; read-only) and `get_owner_slip_summary` (read-only).
