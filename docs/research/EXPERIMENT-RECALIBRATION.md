# Experiment: recalibrating player probabilities (2026-12-12). Result: nothing to recalibrate

Ultimate Edge roadmap step 5. `gizer-edge`'s audit of GIZER NBA read the model cards as showing overconfident tails
(0.7-0.8 predicted 73%, observed 56%), but that bin held 34 rows at pseudo-lines. This checks real market lines.
Development database; every player line of the latest edition published before tipoff, graded on the box score
(the edge report's rules), 2026-11-24 to 2026-12-10, 49,775 lines.

## Calibration at real lines (all lines)
| Model says | 5% | 15% | 25% | 35% | 45% | 55% | 65% | 75% | 85% | 93% |
|---|---|---|---|---|---|---|---|---|---|---|
| Happened | 3.8% | 12.7% | 24.0% | 34.1% | 45.4% | 54.8% | 65.5% | 75.5% | 85.7% | 93.4% |

Only the lowest bands run a little high. The tails are not overconfident.

## Controlled test
Platt and isotonic recalibration fitted on the first five slates (24,184 lines), scored on the last five (25,591):

| Set | Lines | Brier model | Platt | Isotonic | Price | Hit rate | Model average | Break-even |
|---|---|---|---|---|---|---|---|---|
| All | 25,591 | 0.1499 | 0.1498 | 0.1498 | 0.1482 | 41.7% | 42.4% | 44.8% |
| Approved | 3,865 | 0.2024 | 0.2020 | 0.2026 | 0.1984 | 46.9% | 51.8% | 47.8% |
| Approved overs | 2,621 | 0.2016 | 0.2011 | 0.2018 | 0.1959 | 43.0% | 49.5% | 45.5% |

Fitted Platt slope 1.036, intercept -0.013: essentially the identity.

## Conclusion
The model is calibrated on lines in general. Its error is concentrated in the lines it disagrees with the price on,
which are exactly the lines the risk officer approves (model above break-even): there the model overstates the chance
by about 5 points and the price is the better forecast. That is a selection effect, not a calibration error, and no
probability recalibration removes it. No change shipped; `minutes_rate_nb` 1.1.0 is unchanged.

Reproduce: `scripts/research/recalibration_2026_12_12.py`.
