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

## Rules that cannot be switched off
* production model with a probability; not `stale`, `insufficient_evidence` or `invalidated`
* game still `scheduled` and before tip-off; one leg per player (the best-ranked one)
* player not listed out, doubtful, questionable or day-to-day in the latest injury batch
* no thin leg (risk policy 1.5); no leg priced beyond -1000
* no under on pts, fg3m, pra, pr, pa for a player whose key teammate is out. Key teammate: listed out, averaged 25+
  minutes over the last 10 appearances (5+ games), last appearance within 10 days (an older absence is already in the
  teammates' recent games). Overs on that team carry the note "Teammate recently ruled out".
* **Stale injury report (older than `max_injury_age_hours`) -> no ticket at all.**

## Response
`legs` (line, source, price, stored model estimate and interval, classification, usage, projected minutes, note),
`by_game`, `excluded` (reason -> count), `key_players_out`, `injury_report`, `joint`, `reason` when short or empty.
* `joint`: from the simulation engine (`builder_evaluate`) for 2 to 6 legs only; longer tickets say so. Leg estimates
  are never multiplied here.
* `combined_quote` is always null, label `UNAVAILABLE`: books price same-game legs together.
* A leg classified `rejected` or `watchlist` can appear (the owner's rules ask for chance, not price value); its
  classification is shown, and the builder changes no classification.

## Evidence so far (owner's hand-built tickets, same rules, 2026-12-05 to 12-07)
3-4 legs at 80-90% per leg: 8 of 11 tickets (the nine daily tickets went 6 of 9; two 4-leg tickets suggested on 12-07 both
finished past every line). 8-15 legs: 0 of 6, the owner's placed 8-leg FanDuel slip included. Three nights is a small sample.
