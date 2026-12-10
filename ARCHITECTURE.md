# Architecture

A modular monolith on one server. Deliberately few moving parts: one Python package, one database, one web app.

```
                    existing host reverse proxy (TLS)  ──►  web (Next.js, 127.0.0.1:3410)
                                                             │  /api/v1/* rewrite
                                                             ▼
   scheduler ──enqueue──►  PostgreSQL  ◄──claim── worker, research-worker        api (FastAPI)
   (ET schedule,           (warehouse, ledger,     (agents: ingest → model →       │
    pregame checkpoints)    durable job queue)      guard → combos → edition)  ────┘
                                  ▲
                              backup (daily pg_dump, retention, restore test)
```

Not drawn: `live`, a separate small process (`gizer live`) that polls the public game feed and stores observations
in the same database.

## Layers (`apps/api/gizer/`)

All 33 modules of the package (listed 2026-12-10), one line each, from each module's own description.

| Module | Responsibility |
|---|---|
| `config.py` | Runtime configuration (`GIZER_*` settings). Secrets come from the environment. |
| `db.py` | Database schema and session helpers; the append-only triggers (`IMMUTABLE_TABLES`). |
| `providers.py` | Adapters (PBP Stats, ESPN site API, ESPN core API for DraftKings listings, The Odds API): rate limiting, retries with backoff, schema validation, usage log, source attribution. Fail → `ProviderError`, never substitute data. |
| `nba_injury.py` | The NBA's official injury report PDF, the primary injury source (D-048). A status is exactly what the league printed. |
| `kalshi.py` | Kalshi public market data, read-only: which contracts exist and what they cost. No authentication, order or trading call. |
| `credentials.py` | The owner-entered Odds API key (D-045): stored encrypted, never returned or logged; the environment variable wins. |
| `ingestion.py` | Idempotent normalisation into the warehouse; append-only injury/odds snapshots; cross-provider game matching. |
| `markets.py` | Normalised multi-provider `market_observations` (Kalshi mirror, DraftKings via ESPN public data, The Odds API). See `docs/data/MARKET-OBSERVATIONS.md`. |
| `history.py` | Player historical intelligence: descriptive statistics from stored game logs. A frequency is never a probability. |
| `lineups.py` | Lineup intelligence: `confirmed` (box score only), `projected` (not official), `unknown`; append-only snapshots with change detection. |
| `minutes.py` | Minutes and rotation intelligence: projected minutes from the validated minutes model, with an empirical uncertainty band. Context, not a qualification rule. |
| `modeling.py` | Point-in-time features, baselines, probabilistic models, walk-forward evaluation, model registry and the independent promotion gate. |
| `modelcards.py` | Renders `MODEL-CARDS.md` from the registry and stored evaluations. |
| `simulation.py` | Empirical residual correlations, Gaussian-copula joint simulation with seeds and MC error. |
| `research.py` | `guard` (risk officer), ranked selections, combination engines, immutable versioned editions, invalidation events. |
| `scanners.py` | Six deterministic research scanners over stored data. See `docs/research/SCANNERS.md`. |
| `process.py` | The owner's process checks (read-only) and the owner's real-slip log (append-only). See `docs/research/PROCESS-CHECKS.md`. |
| `ledger.py` | Paper tickets, settlement, forensic reports, results statistics, exposure/shared-risk simulation. |
| `jobs.py` | 18 agent workflows, durable queue, worker, scheduler, operations status. |
| `security.py` | Authentication, sessions, CSRF, roles, rate limiting, audit log. |
| `api.py` | Versioned HTTP API (`docs/architecture/API-CONTRACT.md`): health, sign-in, research, paper tickets, settings, operations. |
| `api_v3.py` | Player intelligence, player props (including controlled manual entry), lineups, provider centre, strategy performance. |
| `api_core.py` | Kalshi market watch, minutes intelligence, availability change events. |
| `api_parlay.py` | Parlay Pro: slate, per-game market board, player research, cross-book comparison, research slips, scanners, ticket builder (D-046). |
| `api_process.py` | Routes for the owner process check and the owner's slip log (D-044). |
| `ai_budget.py` | AI spending control for JARVIS: reserve → call → settle, for every paid request. |
| `jarvis_tools.py` | JARVIS tool registry: the only things the assistant can do. See `docs/jarvis/TOOL-REGISTRY.md`. |
| `jarvis.py` | JARVIS, the assistant layer: retrieves, compares and explains verified records through the tool registry. It produces no probability. |
| `api_jarvis.py` | JARVIS routes: conversations (SSE streaming), memory, briefings, events, AI budget administration. |
| `live.py` | GIZER LIVE: server-side polling of observed game state (scoreboard, box score, play-by-play). Own process (`gizer live`); writes no research table; does not import the modelling stack. |
| `api_live.py` | GIZER LIVE routes: scoreboard, game centre, box score, plays, rotations, momentum, stream, watchlist, milestones, paper research tracker. Read from stored observations. |
| `cortex.py` | GIZER CORTEX: the basketball knowledge library (`cortex_data/`) and evidence-derived player and team profiles. Local full-text search; no model call. |
| `api_cortex.py` | CORTEX routes: knowledge library, sources, player and team profiles, coverage, benchmark. |
| `cli.py` | Operator CLI: `gizer <command>`. |

## Data model

Reference: `seasons`, `teams`, `players`, `games`, `player_box`. Snapshots (append-only): `injury_snapshots`,
`odds_snapshots`, `raw_payloads`. Research (append-only): `predictions`, `selections`, `combos`, `editions`,
`research_events`, `model_evaluations`, `prediction_outcomes`. Ledger (append-only): `paper_tickets`,
`paper_settlements`. Markets and scanners (append-only, 0.9.0): `market_observations`, `scanner_runs`, `scanner_records`; owner state: `parlay_slips`. Registry: `model_versions`. Operations: `jobs`, `agent_executions`, `heartbeats`,
`provider_calls`, `settings`, `users`, `sessions`, `audit_log`, `research_findings`.

The list above predates the Kalshi, lineup, JARVIS, LIVE, CORTEX and owner-slip tables. `gizer/db.py` is the
reference: 54 tables on 2026-12-10.

Append-only is enforced by PostgreSQL triggers that reject `UPDATE`, `DELETE` and `TRUNCATE`
(`db.IMMUTABLE_TABLES`). Time-sensitive rows carry provider, ingestion time, and source publication time when
the source provides one. Point-in-time reads use `ingested_at <= as_of`.

Not yet modelled (see ROADMAP): play-by-play events, lineup combinations, tracking data, coaches, venues as
entities, historical roster table (rosters are currently derived from box scores).

## Key design decisions (full history in `docs/DECISIONS.md`)

* **PostgreSQL-backed job queue instead of Celery + Redis.** `FOR UPDATE SKIP LOCKED`, unique dedupe keys,
  retries with exponential backoff, dead-letter state, stale-lock recovery, heartbeats, per-job timeout. One
  fewer stateful service to operate and back up; job history lives next to the research it produced.
  Redis is therefore not deployed.
* **No LLM in any decision path.** Narratives are deterministic templates over structured results.
* **One forecast of record per game**: the latest edition published before tipoff. Started games are never
  re-evaluated; the API resolves each game to its frozen edition.
* **Editions are inserted once, complete** (id reserved from the sequence first) so the immutable row never
  needs an update.
* **Registry over MLflow**: models are small parameter sets stored in `model_versions`; evaluations are rows.
* **scikit-learn gradient boosting as challenger** instead of LightGBM/XGBoost: same model class, no extra
  native dependency; results are recorded whether or not it beats the baselines.

## Frontend

Next.js App Router, parlay-first information architecture — see `docs/architecture/FRONTEND-IA.md` and the
API contract in `docs/architecture/API-CONTRACT.md`. The browser only ever talks to the same origin.

## Capacity

Measured locally: API image 788 MB, idle stack well under 1 GB RAM; a full walk-forward evaluation of two
seasons takes seconds; an edition for a typical slate takes a few seconds. Compose limits total ~11 GB RAM
ceiling across services (postgres 2g, api 1.5g, workers 3g each, scheduler 0.5g, live 0.25g, web 0.75g, backup 0.5g);
these are ceilings, not reservations. No GPU is needed.
