# Experiment: teammate-absence minutes adjustment (2026-12-12). Result: not shipped

Ultimate Edge roadmap step 4 (`docs/ultimate-edge/AUDIT-AND-ROADMAP.md` section 9). Question: when rotation players
are ruled out, does moving their projected minutes to the teammates who play improve the player stat forecasts of
`minutes_rate_nb` 1.1.0? Development database, all stored box scores (2025-10-21 to 2026-12-10). Chronological
split as in the model cards: training < calibration < evaluation (evaluation from 2026-04-10).

## What was observed
Residual minutes (actual minus 1.1.0 projection) rise with the minutes of rotation teammates who did not play: about
-2.3 when none were missing, +2.0 when 80 or more were. Points follow (-1.2 to +1.1).

## Attempt 1: team minutes budget (rejected: depends on hindsight)
Rescale each team's projections toward its usual minutes total over the players who played. On the evaluation period it
looked strong (minutes MAE 5.19 to 4.97; points, PRA and every other stat better on MAE and Brier). But "the players who
played" is not known before tipoff. With the set restricted to what is known beforehand (recent rotation minus listed
absences), the gain disappeared (minutes MAE 5.19 to 5.22) and live rosters summed to 215-330 projected minutes, so the
rule would have cut minutes for healthy teams. Not used.

## Attempt 2: redistribute only ruled-out players' minutes (rejected: no gain)
Absent = recent rotation player (3 of the team's last 5 games, 10+ projected minutes) who sits. Fitted on training:
share 0.2 of the absent minutes, spread equally.

| Check | Minutes MAE | Points MAE | PRA MAE |
|---|---|---|---|
| Backtest evaluation period ("did not play" as the absence list) | 5.193 to 5.152 | 4.942 to 4.983 | 6.481 to 6.530 |
| Point-in-time: 97 games since 2026-11-24, absence = out or doubtful on the stored report 1 h before tipoff (1,908 rows) | 4.474 to 4.467 | 4.650 to 4.660 | 6.001 to 6.012 |

Minutes improve slightly; no stat forecast improves. The 539 rows with a listed absence: minutes bias +0.32 to -0.24.

## Conclusion
With the data held (box scores and the injury report; no play-by-play, lineups-on-court or tracking), a teammate-absence
minutes adjustment does not improve stat forecasts. `minutes_rate_nb` stays at 1.1.0; nothing was promoted on
production. A later attempt would need per-minute rate changes with a teammate out (usage redistribution), judged the
same way on point-in-time absences.

Reproduce: `scripts/research/teammate_absence_2026_12_12.py`.
