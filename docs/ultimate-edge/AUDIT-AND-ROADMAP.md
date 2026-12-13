# GIZER ULTIMATE EDGE: audit and dependency-based roadmap

Date: 2026-12-12. Status: **decisions approved by the owner (D-055); M1 built (stored edge report).** This answers step 16 of the owner's specification ("Begin
with an audit of existing Gizer repositories and production services. Identify reusable components and conflicting
implementations. Create a dependency-based roadmap."). Every milestone below waits for the owner's go.

Read-only sources: `llamanftstaking-glitch/nba` at `4a7fe85` (production), `llamanftstaking-glitch/gizer-edge` at
`bdc0872` (last commit 2026-11-06), public health endpoints. No server was logged into and no setting was changed.

## 1. Bottom line

1. **Most of the plumbing exists, split across two systems.** `gizer-edge` already has multi-category Kalshi discovery,
   fee- and slippage-aware paper execution, a risk engine, a research gauntlet (chronological splits, embargo, one
   holdout) and a dashboard. GIZER NBA already has calibrated basketball models, a model registry with a promotion gate,
   simulation of correlated legs, a risk officer, a paper ledger, point-in-time editions and JARVIS.
2. **No system has demonstrated an edge.** BTC was stopped, weather's holdout confidence interval includes zero, and
   GIZER NBA's approved overs lost against their prices on 10 stored slates (section 5). More engines do not change this;
   measurement decides what gets built next.
3. **Recommendation:** do not build a third system. Make `gizer-edge` the universal research hub (it is already
   multi-category and fee-aware), keep GIZER NBA as the basketball specialist that publishes its forecasts to the hub
   through a read-only interface, and stop `gizer-edge`'s duplicate NBA player-prop division. First milestone: a stored,
   reproducible edge report, before any new model.

## 1b. Correction after reading `gizer-edge` main (`be38e07`, 2026-12-12)

The first version of this audit read `gizer-edge` as of 2026-11-06. Its `main` has since moved (work on 2026-12-11 and
12-12, release 0.6.0), and several milestones below already exist there:
* **Universal discovery (spec 02)**: every Kalshi series, event and market catalogued and routed by division, with a
  coverage report (17,881 series, 166,187 open markets on 2026-12-11) and dashboard pages.
* **Strategy registry (spec 03)** with statuses and evidence, wired into its risk engine as a gate; a **validation
  scorecard** (`validation.py`: one game or event is one observation, no verdict under 30, Bonferroni for many tests).
* **GIZER NBA scored against Kalshi** (`docs/research/NBA_VS_KALSHI.md`, 2026-12-11, from a production export):
  94 games, 29,589 contracts. Brier 0.1678 for the model vs 0.1616 for the Kalshi mid; per-game difference +0.0063
  (95% interval +0.0044 to +0.0081), so **the model is worse than the price**. A rule buying whenever the model beat
  the ask by more than the fee lost in every market type (-2.4 cents a bet). Points, rebounds, spread and PRA are
  individually worse than market; the rest are not distinguishable.
* Sports is research-only there since 2026-12-11; BTC and weather slices were cut back.

Consequences for the roadmap: M2 (registry) and the one-off half of M4 (Kalshi with costs) are done in `gizer-edge`;
M5 (the bridge) waits until GIZER NBA stops losing to the price; and the next GIZER NBA work is model improvement
aimed at the measured weaknesses, judged by M1 and by re-running that study. See section 9.

## 2. What exists

| | GIZER NBA (`nba`) | Gizer Edge (`gizer-edge`) |
|---|---|---|
| Purpose | NBA research: player props, parlays, editions, JARVIS, CORTEX, live observations | Kalshi paper trading research across BTC, weather, sports, economics |
| Stack | FastAPI, PostgreSQL, SQLAlchemy ORM, Next.js 15; jobs, worker, scheduler, live process | Python service, SQLite (SQLAlchemy Core), FastAPI, Next.js 15 dashboard |
| Production | nba.gizergroup.com, Server M, deploys the `production` branch | edge.gizergroup.com, Server M, `deploy/deploy.sh` (dashboard answers behind sign-in) |
| Kalshi | Read-only market reference (`gizer/kalshi.py`); never authenticated | Discovery for BTC, weather, sports, economics series; locked demo/live adapter (PAPER mode, four locks) |
| Models | Minutes x per-minute-rate player models, team models, calibration, walk-forward backtest, registry with promotion gate | BTC SVI surface (stopped), weather NBM + market blend, sports = de-vigged DraftKings line |
| Risk | Risk officer classifies every record (standard, watchlist, rejected...); research guard; risk policy 1.5 | Risk engine is the only path to a paper order: caps, loss limits, kill switch, idempotency |
| Paper | Paper ledger of tickets graded on box scores; no fee model | Fill engine with fees, 1-cent slippage, executable side, settlement from Kalshi results |
| Research | Editions are point-in-time; walk-forward model evaluation; `gizer screen --check-from` replay | Gauntlet: integrity, baselines (market vs model vs simple), 60/20/20 split, 48 h embargo, one holdout |
| Assistant | JARVIS with bounded tools and a USD 100 lifetime budget | None (no LLM in the order path) |

Server M runs both, plus their databases, on 2 vCPU and 3.8 GB of RAM; the Mac's 2026-12-09 check found swap full.

## 3. The specification, section by section

| Spec section | Exists | Gap |
|---|---|---|
| 02 Universal market discovery | `gizer-edge` data collectors per Kalshi series; `nba` NBA contracts with rule-text interpretation | One catalogue of all Kalshi categories with a "supported / unsupported" status |
| 03 Strategy registry | `nba` model registry (versions, evaluations, promotion gate); `gizer-edge` domain flags + verdict files | One versioned registry with the 12 fields the spec lists |
| 04 Feature engineering | `nba` minutes, usage, lineup, injury, history, all point-in-time | Feature versioning and "does this feature help" ablation reports |
| 05 Model arena | `nba` champion/challenger with gate; `gizer-edge` baselines A/B/C | Logistic/GLM, Bayesian, boosting challengers; a common scorecard |
| 06 Probability engine | `nba` selections carry model version, time, interval, sample size, evidence | Same contract for non-NBA strategies (in `gizer-edge`) |
| 07 Market evaluation | `gizer-edge` fees, spread, slippage, executable side | `nba` evaluates against sportsbook-style prices with no fees; Kalshi NBA contracts not scored with fees |
| 08 Historical replay (CHRONOS) | `gizer-edge` weather/BTC datasets; `nba` stored editions + the D-054 replay | One reproducible replay command per strategy with a stored result |
| 09 Paper execution | `gizer-edge` fill engine and ledger; `nba` paper tickets | NBA research on Kalshi contracts through the fill engine |
| 10 Risk intelligence | `gizer-edge` risk engine + kill switch; `nba` exposure report, operations pause | A cross-system exposure and drawdown view |
| 11 Correlation | `nba` teammate/same-game dependency model; `gizer-edge` correlated-overweight check | Cross-category dependence (only where evidence exists) |
| 12 SENTINEL auditor | `nba` validation scanner (can only demote), research guard; `gizer-edge` integrity checks | **SENTINEL does not exist as a component.** Leakage, multiple-testing and sample-size checks are not automated |
| 13 Research laboratory (GENESIS) | `nba` settled-record forensics, model error history | An experiment log that records failed experiments too |
| 14 Performance terminal | `gizer-edge` Today/Bets/Research pages; `nba` paper results and data health | One mobile workspace with Brier, log loss, calibration, drawdown, by category and model |
| 15 JARVIS integration | `nba` JARVIS with bounded tools | Tools over the hub's research records |
| 16 Governance | Both repos: tests, CI, decisions logs, owner gates | This document |

ORACLE (simulation) maps to `nba/gizer/simulation.py`; CHRONOS (replay) to section 08; GENESIS (experiments) to 13;
SENTINEL (validation) to 12. They are names for components, not new services.

## 4. Conflicting implementations

1. **Two NBA prop systems.** `gizer-edge` began a "Sports Betting Intelligence Division" on 2026-11-06 (its own player
   schema, NBA injury PDF parser, prop models, parlay engine, paper sportsbook). GIZER NBA has since built all of that
   and more. Recommendation: stop that division in `gizer-edge`; keep its game-winner collectors.
2. **A market price as the model.** `gizer-edge` prices NBA game winners from the de-vigged DraftKings line. GIZER NBA's
   rule is that a market price is never a model input. In the hub, a de-vigged line should be a **baseline** to beat
   (as weather already uses "market mid" as baseline A), never "our probability". Needs an owner decision.
3. **Two Kalshi clients.** `gizer-edge` holds a locked, authenticated demo/live adapter; GIZER NBA must stay read-only.
   The shared research core should use read-only discovery only; the locked adapter stays out of it.
4. **Two risk notions.** `gizer-edge`'s engine limits paper orders; GIZER NBA's risk officer classifies research
   records. Both stay. The hub sends NBA forecasts through `gizer-edge`'s engine for anything it paper-trades.
5. **Two stacks.** SQLite vs PostgreSQL, two dashboards, two sign-ins. No merge is proposed; a read-only interface
   between them is enough.
6. **"NBA only".** GIZER NBA's rules say NBA only, which is right for that repo. Universal research belongs in the hub.

## 5. Evidence so far (stored records only)

| System | Test | Result |
|---|---|---|
| Gizer Edge, BTC | 60 days, 1,301 settlement events, one holdout | No edge after costs; stopped (2026-11-01) |
| Gizer Edge, weather | 1,500 city-day events; holdout 488 trades | +0.7 cents a contract, 95% interval -2.6 to +4.0: no demonstrated edge; forward paper test started. **Current paper results NOT VERIFIED** (the dashboard is behind sign-in) |
| GIZER NBA, Dec 3-8 | 18,320 lines, 196 players | Brier: model 0.1485, market 0.1469. Approved lines returned -2.0% a unit; claimed edges of 6-10 points did worst (-13.3%) |
| GIZER NBA, 10 slates Nov 24-Dec 10 | 23,296 overs from pregame editions | All overs: hit 3.4 points below break-even. Approved overs (2,785): 4.1 points below, -11.9% a unit. Approved overs at 80%+ (273): 1.2 points above, +1.4% a unit (within noise) |
| GIZER NBA, DvP + usage screen | Same 10 slates | Its targets: 3.8 points below break-even; no improvement (D-054) |

Lines of one player and game are strongly correlated, so effective samples are far smaller than the counts. The NBA
market-observation history only starts around 2026-11-24.

## 6. Candidate libraries (spec section 8)

Not installed and not yet license-checked against current releases; each gets that check at the milestone that needs it.

| Library | Fit now | Note |
|---|---|---|
| scikit-learn, NumPy, SciPy, pandas | Already in `nba` | Calibration, GLMs, metrics |
| statsmodels | Likely first addition | Logistic/GLM baselines with standard errors; light |
| XGBoost / LightGBM | Later, only if a simple challenger shows signal | Train off Server M |
| PyMC | Not on Server M | Heavy compile and memory |
| Optuna | Only with a sealed holdout | Hyperparameter search multiplies false discoveries |
| MLflow | Not needed | Both repos already store model versions and evaluations |
| River | Later | Drift monitoring once there is a live strategy |
| QuantStats | Not needed | Equity-curve oriented; our metrics are simple |
| Qlib | Not a fit | Equities research platform; heavy |

## 7. Roadmap (dependency order; each milestone isolated and reversible)

| # | Milestone | Depends on | Size | Gate to pass before the next |
|---|---|---|---|---|
| M0 | Owner decisions (section 8) | - | - | Decisions recorded in both decision logs |
| M1 | **Edge report** in GIZER NBA: a nightly, stored, reproducible report of every pregame edition vs results vs price (Brier, log loss, calibration, hit minus break-even, return per unit) by market, stat, line band, classification and strategy; one page and one JARVIS tool | M0 | 1-2 weeks | Runs on every slate; numbers match a manual recompute |
| M2 | **Strategy registry** (03) as a table in each repo with the 12 required fields; register what exists (NBA props model, top picks, DvP screen; weather blend, BTC stopped, sports collect-only) | M0 | 3-5 days | Every live strategy has a record and a status |
| M3 | **Replay** (08, CHRONOS): one command per strategy that rebuilds its decisions point-in-time and stores the result; extends `gizer screen --check-from` and `gizer-edge`'s gauntlet | M1, M2 | 1-2 weeks | Two runs give identical output |
| M4 | **Kalshi NBA contracts with costs** (07, 09): score GIZER NBA probabilities against Kalshi NBA contracts with the real fee schedule, spread and slippage, using `gizer-edge`'s fill rules; paper only | M1 | 1-2 weeks | Net result per contract with an interval |
| M5 | **Read-only bridge**: GIZER NBA publishes forecasts (model version, time, inputs, calibration, interval) on an authenticated read-only endpoint; `gizer-edge` consumes them as one strategy through its risk engine | M2, M4 | 1 week | Security review; no write path between systems |
| M6 | **SENTINEL checks** (12): deterministic leakage, stale-data, duplicate, sample-size and multiple-testing checks over M1-M5 records; can only demote | M3 | 1-2 weeks | Each check has a failing test case |
| M7 | **Model arena challengers** (05): logistic/GLM first, boosting only if M1-M3 show a calibrated baseline and a held-out gain | M3, M6 | 2-4 weeks each | Beats the champion on a sealed holdout, after costs |
| M8 | **Performance terminal** (14) in one dashboard, from stored records | M1, M4 | 1-2 weeks | Every figure traceable to a record |
| M9 | **JARVIS research tools** (15), bounded and read-only | M1, M8 | 1 week | Tool tests; budget rules unchanged |
| M10 | **New categories** (02, section 6 of the spec), one at a time through the gauntlet; economics has too few events for a statistical claim | M2, M3, M6 | per category | Pre-registered holdout verdict |

Stop rule: if M1 and M4 still show no positive net result with an interval above zero after 60 more NBA slates, the
recommendation becomes to keep GIZER NBA as a research and explanation tool and not to build M7 onward for NBA.

## 8. Owner decisions needed before M1

1. **Where Ultimate Edge lives**: recommended `gizer-edge` as the hub, GIZER NBA as the specialist (vs a new repo).
2. **Stop `gizer-edge`'s NBA player-prop division** in favour of GIZER NBA.
3. **Market prices**: allowed as baselines and as the price to beat, never as a model input (recommended), or otherwise.
4. **Compute**: Server M is full; heavy training (M7) runs on the Mac or in CI, or a larger server is approved (paid).
5. **Data**: free sources only (current), or a budget for paid data (`gizer-edge` priced balldontlie at USD 39.99 a
   month and The Odds API at USD 30-59 a month on 2026-11-06; prices not re-verified).
6. **Libraries**: approve statsmodels for M7's first challengers; defer the rest.


## 9. Revised order after the correction (2026-12-12)

| # | Step | Where | Status |
|---|---|---|---|
| 1 | M1 stored edge report, nightly after settlement | `nba` | **Done** (D-055) |
| 2 | Strategy registry, discovery, validation scorecard | `gizer-edge` | **Done** (0.6.0, not yet deployed there per its roadmap) |
| 3 | GIZER NBA vs Kalshi with fees, one-off | `gizer-edge` | **Done**: worse than market |
| 4 | Teammate-absence and injury adjustment for player minutes and usage (already a GIZER NBA priority) | `nba` | **Tried 2026-12-12: no gain on point-in-time data; not shipped** (`docs/research/EXPERIMENT-TEAMMATE-ABSENCE.md`) |
| 5 | Recalibrate the tails (above 70%, below 30%), judged on a sealed later window | `nba` | **Tested 2026-12-12: calibrated at real lines; the error is a selection effect on approved lines; nothing to ship** (`docs/research/EXPERIMENT-RECALIBRATION.md`) |
| 6 | Re-run the Kalshi study and M1 on slates after steps 4-5 | both | After 30+ new games |
| 7 | Only if no longer worse than market: read-only predictions endpoint and provider registration (M5) | both | Waiting |
| 8 | Replay (M3), SENTINEL checks (M6), challengers (M7), terminal (M8), JARVIS research tools (M9) | per the table above | Waiting |

The stop rule in section 7 still applies.

### Where this leaves NBA model work (2026-12-12)
Both model fixes the evidence pointed to were tested and neither improves on the price. GIZER NBA's probabilities are
calibrated in general and lose to the price exactly where they disagree with it. Under the stop rule, new NBA model work
pauses; the edge report keeps measuring every slate, and the Kalshi study is re-run after 30 more games. Research effort
moves to categories where a non-price reference exists (the `gizer-edge` divisions), and GIZER NBA stays the
basketball research and explanation tool.
