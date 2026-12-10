# Risk Policy — `gizer-risk-1.5`

The policy is the constant `RISK_POLICY` in `apps/api/gizer/research.py`, applied by `guard()` (Agent 16,
"GIZER GUARD"). It is version-controlled; there is no runtime switch, API or prompt that changes it.
`tests/test_governance.py` fails if this document and the code disagree on the version.

## Classifications

| Classification | Meaning |
|---|---|
| high_confidence | Strongest tier. May be empty; currently always empty (see gate below). |
| standard | Qualified research candidate. Eligible for ranked picks, combinations and paper testing. |
| watchlist | Point estimate above break-even but the uncertainty interval is not. Not qualified. |
| insufficient_evidence | Sample or calibration support too thin to state uncertainty. |
| rejected | Failed a hard rule or shows no positive difference versus the quoted price. |
| invalidated | Was qualified in an earlier edition; a later edition recorded a material change. The original is kept. |

## Hard rejection rules (any one rejects)

* No production model that passed the walk-forward gate for the market family.
* No verified market quote with a price, or the quote was not re-verified within 12 hours.
* No injury snapshot within 8 hours; box-score history more than 3 days behind completed games.
* The player is listed out / suspended / injured reserve.
* The team's injury report is not yet submitted (D-048), or a line of it could not be read or matched to one player
  (D-050): availability cannot be confirmed. Player records need their own team's report, game records both teams'.
* |model probability − break-even| > 10 percentage points — treated as model or data error, not opportunity.

* A record whose **only** failures are freshness failures (stale data, or a team report not submitted or unreadable)
  is classified `stale` rather than `rejected`.

## Qualifying price band (added in 1.1)

A selection whose break-even probability is below 15% or above 85% cannot rise above `watchlist`. Model tail
estimates are the least reliable part of a predictive distribution, and Kalshi lists many long-shot and
near-certain thresholds; this rule only ever removes qualified selections.

## Evidence quality score (0–100) — **not a probability**

| Component | Max | Rule |
|---|---|---|
| Model validation | 25 | production model that passed the gate |
| Data freshness | 20 | box scores current (10) + injury snapshot fresh (10) |
| Sample size | 20 | linear to 30 prior games |
| Calibration support | 15 | ≥200 out-of-sample observations in the probability bin (15), ≥30 (8) |
| Market quote | 10 | verified within 3h (10), within 12h (5) |
| Availability | 10 | reduced when a rotation player (≥24 projected minutes) is unavailable or uncertain |

## Tier thresholds

* **standard**: evidence ≥ 65 and the *lower* bound of the probability interval is above break-even.
* **watchlist**: evidence ≥ 50 and the point estimate is above break-even.
* **high_confidence**: evidence ≥ 85, lower bound ≥ break-even + 2 points, no availability concern, **and**
  forward paper evidence for the same market group and model version: ≥ 200 settled paper singles whose observed
  hit rate is within 4 points of the mean predicted probability. Backtests alone never unlock this tier.

Probability intervals are the Wilson interval of the observed out-of-sample frequency in the calibration bin
containing the model probability, re-centred by that bin's calibration error.

## Ranking (top five per game)

Qualified main-line selections with model probability ≥ 55% only (see 1.3 below), ordered by tier, then lower-bound
margin over break-even, then model probability, then evidence score.
One slot per underlying view (spread and moneyline share a slot). Fewer than five is normal; zero is normal.

## Combinations

Built only from ranked qualified selections (pool of at most 10). Conflicting or near-duplicate legs are
excluded. Joint probability comes from the correlation engine (see MODEL-CARDS.md). Six-leg combinations are
always experimental (never above watchlist). A combination is `paper_testing` only when it is cross-game with an
observed price on every leg (the reference price is the arithmetic product of leg prices and is labelled as
not a sportsbook quote); same-game combinations have no verified combined quote and are `research_only`
(hit rate is tracked, simulated return is not).

## Quote origin

Provider-sourced quotes are evaluated normally. Owner-entered prices are evaluated but can never reach
high-confidence, score at most 5/10 on the market-quote component, carry an explicit "not independently verified"
note, and are never auto-ticketed. Hypothetical thresholds are always rejected as selections (they exist for
descriptive history only). See `docs/data/PLAYER-PROPS.md`.

## Paper testing

Fixed virtual units (default 1). No stake scaling by confidence or by previous results, no martingale, no
loss chasing. Tickets cannot be created after tipoff. Auto-recorded: every newly qualified selection and the
top 3 qualified combinations per engine and structure. Settlement rules `gizer-v1`: postponed game or
player did-not-play → void; exact line → push; a pushed/void leg drops out of a combination.

## Prohibited

Real-money wagering, sportsbook credentials, account funding, automated bet submission — none of these exist
in the codebase, and adding any of them requires explicit owner approval and a constitution change.

## 1.2 — top picks by probability (owner decision D-037, 2026-11-26)
* The ranked "top picks" list contains only qualified selections whose **model probability is at least 65%**
  (`top_picks.min_prob`), at most five per game, one side per market. Combinations and automatic paper tickets are
  built only from that list.
* Order is most likely first: the lower end of the model's probability interval, then the margin over the price,
  then evidence. Before 1.2 the order was margin over the price alone, which put long shots at the top.
* Every other gate is unchanged and still applies: evidence score, a positive margin at the lower end of the interval,
  the maximum plausible edge of 10 points, the 15% to 85% break-even band, freshness, and candidate models staying research-only.
* Consequence of the unchanged gates: a 65%+ selection qualifies only when the market prices it at roughly 55% to 85%
  (favourite-priced contracts). The list is shorter, and a slate can have none.
* A model probability of 65% is the model's estimate, not an observed hit rate. The models are not yet validated
  against market prices; the forward paper record is what will show whether 65% means 65%.


## 1.3 — main lines, best value first (owner decision D-041, 2026-11-27; supersedes the floor and order of 1.2)
* Owner: picks should read like a sportsbook board (one O/U line per player and stat) and be broken down into
  combinations. On 2026-11-27 the 1.2 list was 24 unders and 11 overs, every one priced -322 to -564 with a 1 to 3
  point margin: ordering by probability on Kalshi ladders always chose the farthest rung.
* **Main line**: a Kalshi ladder keeps one line per player and stat, the threshold whose break-even is closest to 50%
  (over side when priced, else under; ties to the lower line). Game markets and single-line books are their own main
  line. The choice uses market prices only, never the model. Stored as `evidence.main_line`.
* Top picks: qualified, main line, model probability ≥ 55% (`top_picks.min_prob`), at most five per game, one side
  per market. Order: margin of the interval's lower end over break-even, then probability, then evidence.
* Combinations and automatic paper tickets are built from that list, as before.
* Other ladder rungs are still evaluated and stored with their classification; they never enter top picks.
* Every other gate is unchanged: evidence, positive lower-bound margin, 10-point maximum plausible edge, 15%–85%
  break-even band, freshness, candidate models research-only.
* Effect measured on the 2026-11-27 pregame edition (v23) in production: 261 qualified main-line selections
  (139 under, 122 over), 148 at ≥ 55%. Forward hit rate under 1.3 NOT VERIFIED.

## 1.4 — high-usage players only (owner decision D-043, 2026-11-30; adds to 1.3)
* Owner: "we need to see players that have high usage. This way they are more likely to have a chance to hit the leg."
* A player selection can be a top pick only when the player's usage rate averaged **at least 20%** over his last 10
  appearances, measured on at least 5 games (`top_picks.min_usage_l10`, `min_usage_games`). A missing usage rate never
  passes. Game markets (spread, total, moneyline) are not affected.
* Usage rate is the share of team possessions a player uses while on the floor, as published per game by the box-score
  provider (league median this season about 19%; top fifth about 25%). It is stored with each selection's evidence
  (`context.usage_l10`, `usage_n`).
* It applies everywhere top picks are used: the ranked list (five per game), Top Picks by stat, the Top One / Top Two
  scanners, combinations and automatic paper tickets. Other lines are still evaluated and kept with their classification.
* Nothing else changed: 55% floor, main lines only, best value first, evidence, margin, plausible-edge, price-band and
  freshness gates.
* Not shown by this change: that high-usage picks hit more often. That needs the forward paper record; the 2026-11-30
  slate had 210 eligible player lines under 1.3 and 110 under 1.4 (81 at 22%, 52 at 25%).

## 1.5 — thin legs out of top picks; slip tiers (owner decision D-044, 2026-12-05; adds to 1.4)
* Owner: "Do both" — apply process step 13 (skip thin legs) to Top Picks, and step 9 (slip price floors) as tiers.
* **Thin legs are never top picks**: an over on steals or three-pointers made with a line below 1 (1+ steals, 1+ threes;
  `top_picks.thin_legs`). One event decides such a leg. Applied in `research.top_pick_eligible`, so it covers the ranked
  list, Top Picks by stat, the Top One / Top Two scanners, combinations and automatic paper tickets. Other lines (an under
  0.5, an over 1.5) are unaffected; thin legs are still evaluated and stored with their classification.
* **Slip tiers, not a top-pick floor.** Each selection carries `slip_tiers`:
  * `legs_3_4` — usable in a 3–4 leg slip under the owner's rule: model probability ≥ 80%, or 78–79.9% when **backed**;
  * `legs_6` — usable in a 6-leg slip: model probability ≥ 90%.
  * **Backed** = the interval's low end ≥ break-even + 5 points, evidence score ≥ 80 and at least 20 prior games
    (`slip_tiers.backed`). A missing value never passes.
  * `/selections` and `/picks/by-stat` accept `slip_ready=3` or `slip_ready=6`.
* Why not a floor: a hard 80% floor would leave Top Picks empty on most days (the floor is 55%; favourite-priced main lines
  rarely reach 80% while passing the 10-point plausible-edge gate). The owner applies the floors when building a slip,
  so they are shown there (tiers, filters and process-check step 9).
* Nothing else changed: 55% floor, main lines, best value first, usage ≥ 20%, evidence, margin, plausible-edge,
  price-band and freshness gates.
* Effect on the 2026-12-05 update edition (a copy of the development database; only 2 games on the slate): lines eligible
  for top picks 34 under 1.4 → 29 under 1.5 (five 1+ steals overs removed: Daniss Jenkins and Isaiah Joe on two books each,
  Jayson Tatum); the steals board went from 3 players to none; the ranked top five per game was unchanged (10 picks, none
  was a thin leg). Slip tiers on that edition: 53 of 429 qualified lines reach `legs_3_4`, 2 reach `legs_6`; of the 10
  ranked top picks, 1 reaches `legs_3_4` (80.2%) and none `legs_6`. Forward hit rate under 1.5 NOT VERIFIED.
