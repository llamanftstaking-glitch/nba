# Ticket builder (0.11.0, D-046)

`POST /api/v1/parlay/ticket/build` and the JARVIS tool `build_research_ticket`. Research and paper testing only: it lists
evaluated research records; it places nothing and gives no advice. Code: `gizer/api_parlay.py::build_ticket`.

## What it reads
Only the latest edition's `Selection` rows for the date (the forecast of record). It never computes a probability,
never calls a provider and runs in a READ ONLY transaction. A line gets a model estimate only when an edition has
evaluated that exact line and source; FanDuel lines appear after "Fetch FanDuel" and the `update` edition it queues.

## Request
| Field | Default | Meaning |
|---|---|---|
| `legs` | 4 | 2 to 15 |
| `min_prob` | 0.80 | minimum model estimate per leg (0.50 to 0.95) |
| `book` | any | `any`, `Kalshi`, `DraftKings`, `FanDuel` |
| `max_per_game` | 1 | 1 to 6; legs are dealt across games in rounds so the ticket spreads |
| `stats` | all eight | any of pts, reb, ast, fg3m, pra, pr, pa, ra (steals, blocks, turnovers are not offered) |
| `prefer` | value | `value`: largest (estimate - break-even) first, legs below break-even last; `chance`: highest estimate first |
| `min_usage` | 20 | last-10 usage %, needs 5+ measured games; `null` switches the rule off |
| `min_minutes` | 25 | projected minutes; `null` switches the rule off |
| `sides` | over | `over`: overs only; `any`: unders too (D-053) |
| `max_expected_margin` | 10 | skip a game the stored team-model margin projects at this many points or more either way; `null` off (D-053) |
| `max_slips_per_player` | 2 | skip a player already on this many of the day's saved research slips or logged owner slips; `null` off (D-053) |
| `skip_returning` | true | skip a player who appeared in fewer than 3 of his team's last 5 completed games (D-053) |
| `exclude_player_ids` | [] | players to leave out, e.g. those used on another ticket just built |

## Rules that cannot be switched off
* **Approved by the risk officer** (D-052 (1), audit B1): classification `standard` or `high_confidence` in the latest
  edition. `rejected` (including "Implausible difference vs market"), `watchlist`, `stale`, `insufficient_evidence` and
  `invalidated` records are never offered. Consequence: most lines at 90% or more are `watchlist` (RISK-POLICY's
  15–85% price band) and do not appear.
* production model with a probability
* game still `scheduled` and before tip-off; one leg per player (the best-ranked one)
* availability from `ingestion.Availability` for the game's date (D-050): the team's injury report is submitted and
  readable, and the player is not listed out, doubtful, questionable or day-to-day
* no thin leg (risk policy 1.5); no leg priced beyond -1000
* no under on pts, fg3m, pra, pr, pa for a player whose key teammate is out. Key teammate: listed out, averaged 25+
  minutes over the last 10 appearances (5+ games), last appearance within 10 days (an older absence is already in the
  teammates' recent games). Overs on that team carry the note "Teammate recently ruled out".
* **Stale injury report (older than `max_injury_age_hours`) -> no ticket at all.**

## Response
`legs` (line, source, price, stored model estimate and interval, classification, usage, projected minutes, note),
`by_game`, `games` (each open game with its projected home margin and whether it was skipped), `excluded` (reason -> count), `key_players_out`, `injury_report`, `joint`, `reason` when short or empty.
* `joint`: from the simulation engine (`builder_evaluate`) for 2 to 6 approved legs only; longer tickets say so. Leg estimates
  are never multiplied here.
* `combined_quote` is always null, label `UNAVAILABLE`: books price same-game legs together.
* Every leg's classification is shown; it is always `standard` or `high_confidence`. The builder changes no
  classification.

## Evidence so far (hand-built tickets, 2026-12-05 to 12-10; final box scores; small sample)
3-4 legs at 80-90% per leg: 11 of 17 tickets. Five or more legs: 1 of 17.
2026-12-10: one player (da Silva, lines the model put at 85-95%) was on eight tickets and finished far under every
line; a 50-point loss cut two Cleveland players' minutes. Since 2026-12-11 (D-053) the builder defaults to overs only, skips games projected at 10 points or more, caps a
player at two of the day's slips and skips players back from an absence. The margin rule depends on the team model:
it projected CLE @ MIA at 2 points.

## Optional screen (D-054)
`screen: "dvp_usage"` keeps only lines that are targets of the DvP + usage screen (`docs/research/DVP-USAGE-SCREEN.md`);
other lines are counted under `excluded` as "not a DvP + usage screen target". Off by default.

## Price's chance on every leg (D-055)
Each leg carries `price_chance` (the price's break-even, including the book's margin) and `model_minus_price`. They are a
reference only, never a model input. On approved lines the price has been the better forecast so far
(`docs/research/EXPERIMENT-RECALIBRATION.md`), so a large gap is more often model error than value.
