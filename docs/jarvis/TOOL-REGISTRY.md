# JARVIS — tool registry

`apps/api/gizer/jarvis_tools.py` is the complete list of what the assistant can do: 66 tools in the `TOOLS`
registry (counted 2026-12-10), 64 read-only and 2 that write (`remember`, `request_research_job`).
`GET /api/v1/jarvis/tools` returns it. A tool is a typed function over an existing application service; results are JSON bounded to 14,000
characters by shortening lists (never by cutting a value in half) and marked when shortened.

| Group | Tools |
|---|---|
| NBA | get_daily_slate, get_game_details, get_team_profile, find_player, get_player_profile, get_player_game_logs, get_player_rolling_averages, get_player_historical_splits, get_threshold_history, compare_player_statistics, get_opponent_defensive_context |
| Opportunity | get_projected_minutes, get_minutes_table, get_player_opportunity_profile (usage, shot volume, per-36, true shooting), get_teammate_availability_splits (with/without each main teammate) |
| Availability | get_current_injury_report, get_availability_changes, get_lineups, get_lineup_changes |
| Kalshi | get_available_kalshi_markets, get_kalshi_market (rules, snapshot, price/volume history, timeline) |
| Quantitative | get_player_markets (projection, p10/p90, readiness), get_model_readiness, get_existing_research_candidates, get_existing_parlay_research, inspect_research_validation (audit mode), evaluate_combination (joint probability for 2 to 6 evaluated selections; read-only), get_correlation_research, get_research_edition |
| Parlay Pro (0.9.0, read-only) | get_parlay_slate (games and listed-market counts per source), get_game_markets (one game's board by category; model only where the edition evaluated that exact line), compare_market_observations (per source: latest lines, history, threshold changes, rules, missing info; no combined price), get_scanner_results (latest run of one scanner with reasons and validation status), evaluate_research_slip (1 to 6 legs by selection or market observation id; nothing saved, combined price always unavailable) |
| Process checks (0.10.0, D-044, read-only) | run_process_check (the owner's written props or moneyline process for 1 to 12 legs by selection or market observation id: each step pass / flag / fail / not_available / not_supported / info with its numbers; READ ONLY transaction, nothing saved, no probability computed or changed, no stake or bankroll input), get_owner_slip_summary (the owner's own logged slips, settled from final box scores, in batches of 20; never part of model performance) |
| Ticket builder (0.11.0, D-046, read-only) | build_research_ticket (legs for a research ticket chosen from the latest edition's evaluated player selections by the owner's written rules, optionally one source such as FanDuel; grouped by game with what was excluded and why; READ ONLY transaction, no probability computed or changed, no combined price, joint estimate only from the simulation engine for 2 to 6 approved legs; risk-approved records only (D-052); defaults of D-053: overs only, no game projected at 10+ points, at most two of the day's slips per player, no player back from an absence; optional `screen: "dvp_usage"` keeps only DvP + usage screen targets (D-054, off by default); every leg also shows the price's chance beside the model's (D-055); abstains when the injury report is stale) |
| Learning | get_model_error_history, get_paper_testing_results, get_settled_research_records, get_edge_report (Ultimate Edge M1, D-055: stored pregame research vs results and prices by segment, with game-cluster intervals; read-only) |
| Operations | get_agent_status, get_data_provider_health, get_system_health, get_ai_budget_status, get_recent_events, get_briefings |
| Live | get_live_scoreboard, get_live_game_state, get_live_boxscore, get_live_player_statistics, get_live_play_by_play, get_live_rotation_history, get_live_team_statistics, get_followed_games, get_followed_players, get_pregame_projection_comparison, get_paper_research_progress |
| CORTEX (read-only) | search_basketball_knowledge (knowledge library search; short records with slugs), get_basketball_concept (one full knowledge record by slug, with sources and whether it was checked against one), get_player_dna (evidence-derived player profile with the rule behind each archetype), get_team_dna (evidence-derived team profile and rotation tendencies; coach identity is not held), get_knowledge_coverage (what CORTEX holds and what is not built), get_knowledge_sources (the source registry) |
| Memory | recall_memory, remember *(write: its own memory only)* |
| Jobs | request_research_job *(write: queues `availability_watch` or `market_watch`, at most once per 10 minutes each)* |

Names from the original specification map onto these: usage/usage history/efficiency → `get_player_opportunity_profile`;
minutes history → `get_projected_minutes`; projected/confirmed lineup → `get_lineups`; availability timeline and market
information timeline → `get_availability_changes` / `get_kalshi_market`; market snapshot/price/volume history and
contract rules → `get_kalshi_market`; model projection/distribution → `get_player_markets`; calibration → `get_model_readiness`;
agent latest report → `get_agent_status`; postgame analysis/findings/experiments → `get_paper_testing_results`,
`get_correlation_research`, `get_model_error_history`.

## Rules for adding a tool
1. It calls an existing service function; no new database logic in the tool.
2. Arguments are a pydantic model with `extra="forbid"`, bounded lengths and limits.
3. It is read-only unless there is an owner decision in `docs/DECISIONS.md`.
4. Never: SQL, shell, file access, HTTP fetch, settings, credentials, model promotion, risk policy, budgets,
   order/trade/bet anything. `tests/test_jarvis.py::test_registry_is_bounded_typed_and_has_no_dangerous_capability` guards this.
5. Add it to the table above and extend `test_every_read_tool_runs_against_stored_data`.

## Not available yet (reported as unavailable, never estimated)
Three-point attempts, touches, potential assists, rebound chances, per-possession rates, a validated usage
projection, positional defence splits.
