# DvP + usage screen (D-054)

Owner strategy, received 2026-12-12 as the `nba_dvp_usage_screener` 2.0 module: keep only **overs** for players whose
usage is high and whose opponent has allowed a lot to the player's position, with injury absences able to unlock a
player. Implemented in `gizer/dvp.py` as a **screen**: a deterministic filter over stored records. It computes no
probability, prices nothing, sizes nothing and changes no classification. Only lines the risk officer already
approved can be shown or used.

## Where it is
* `GET /api/v1/parlay/screener/dvp-usage?date=YYYY-MM-DD` (READ ONLY transaction): the owner's handoff contract
  (`slate_date`, `candidates[]`) plus a `screen` block with provenance, flagged and rejected counts and vacuums.
* Ticket builder and JARVIS `build_research_ticket`: `screen: "dvp_usage"` keeps only lines whose player and stat are
  a screen target. Off by default. Each leg carries `screen_tier`.
* CLI: `gizer screen --date D` and `gizer screen --check-from A --check-to B` (the history check below).

## The gates as built
1. **Availability.** The official report through `ingestion.Availability`. Out or doubtful: dropped. Questionable,
   game-time decision or unknown: listed under `flagged_questionable`, not a candidate. A team whose report is not
   submitted or not readable is held (no candidates).
2. **Vacuum.** An absent (out or doubtful) player counts when he appeared in at least 3 of his team's last 10 games and
   either started 5 of his last 10 appearances or had a minutes-weighted usage of at least 24%.
3. **Usage.** Minutes-weighted usage over the last 10 appearances (at least 5 measured), and at least **24 minutes a
   game** over the same games. Adjusted usage: the player's minutes-weighted usage in this season's games where at least
   one of the absent players did not play, with at least 3 such games; otherwise `null` (never a guess). A candidate
   needs baseline or adjusted usage of at least 25%.
4. **Allowances.** For each team, per game this season before the date: points, rebounds, assists, threes and PRA
   scored by opponents' players of each listed position group. Rank 1 = most allowed of 30.
5. **Targets.** PRA or points when that rank is 12 or better; assists for a player averaging 5.5+ when the assists rank
   is 10 or better; rebounds for a forward or centre (or a guard averaging 6+) when the rebounds rank is 8 or better;
   threes for a player averaging 2.5+ when that rank is 8 or better.
6. **Tiers.** `TIER_1_CONFLUENCE`: a target ranked 10 or better and the player not on the report at all.
   `TIER_2_FAVORABLE`: other triggered targets. `TIER_3_VACUUM_OVERRIDE`: no trigger, but a vacuum and a points/PRA
   rank of 13 to 22 (23 to 24 only with two or more starters out); scoring markets only. Ranks 25 to 30 never pass.

## Where it differs from the specification, and why
* **Three position groups, not five.** Our player records hold the provider's G, F and C. PG/SG/SF/PF labels do not
  exist in our data, so ranks are "allowed to listed guards / forwards / centres". Not available stays not available.
* **Not matchup data.** Allowances are box-score totals by listed position, not who guarded whom.
* **Minutes floor (24) and minutes weighting** are additions: without them the usage gate selected bench players with
  high usage in short stints.
* **No stake sizing, no "verified closing-line edge".** GIZER has no Kelly module and the risk policy owns every limit,
  so "top sizing tier" has no effect and the 25-30 fade is absolute.
* **"Opponent missing key defenders"** (assists trigger) is not implemented: we hold no defender data.
* **`usage_pct.adjusted` may be null**, and `status` uses the report's words mapped to AVAILABLE or PROBABLE.

## History check (development copy, 2026-12-12)
`gizer screen --check-from 2026-11-24 --check-to 2026-12-11`: the screen replayed on each slate with the injury report
as it stood at the first tipoff and box scores before the date, against the latest edition published before each
tipoff. 10 slates had pregame editions. Lines of one player and game are strongly correlated, so the effective sample
is far smaller than the counts.

| Group | Lines | Hit rate | Price break-even | Hit minus break-even | Return per unit |
|---|---|---|---|---|---|
| All overs | 23,296 | 36.9% | 40.3% | -3.4 pts | -19.4% |
| All overs on screen targets | 1,545 | 42.7% | 46.4% | -3.8 pts | -17.8% |
| Approved overs | 2,785 | 40.5% | 44.5% | -4.1 pts | -11.9% |
| Approved overs on screen targets | 74 | 16.2% | 30.6% | -14.4 pts | -43.9% |
| Approved overs at 80%+, on screen | 0 | | | | |
| Approved overs at 80%+, not on screen | 273 | 81.7% | 80.5% | +1.2 pts | +1.4% |

Reading: on stored history the screen did **not** pick lines that beat their prices; its targets did about as well as
every other over, and the few approved lines on its targets did worse (tiny sample). None of the 80%+ legs used for
the owner's tickets was a screen target, because the screen points at stars' points and PRA lines, while the 80%+
legs are mostly low milestones. It is kept as an opt-in research filter and must be re-measured on new slates before
anyone relies on it.
