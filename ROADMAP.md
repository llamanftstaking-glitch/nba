# Roadmap

Status words: VERIFIED · IMPLEMENTED · TESTED · DEPLOYED · IN PROGRESS · BLOCKED · NOT VERIFIED.
Current state and blockers live in PROJECT-STATE.md; this file is the plan.

## Next (unblocks the most)
1. **Deploy to Server M** — DEPLOYED 2026-11-24 (https://nba.gizergroup.com). Still open: the verification checklist
   in DEPLOYMENT.md; backup and restore and recovery after a reboot on the server are NOT VERIFIED.
2. **Server M inventory** — partly done during deployment (proxy, containers, paths: `docs/operations/SERVER-M-INVENTORY.md`). CPU, RAM, disk and GPU were not inspected.
3. **Re-test data sources from Server M**: the official NBA injury report PDF is done, IMPLEMENTED as the primary
   injury source (D-048). stats.nba.com via `nba_api`: NOT VERIFIED (as of 2026-12-10).
4. **Prop odds provider** — decided in steps: Kalshi public market data (read-only), DraftKings listings through
   ESPN's public data (D-042), and The Odds API with a key the owner enters in Settings (D-045; one scheduled fetch a
   day, D-051, not released). The Odds API against the live service on production: NOT VERIFIED. No licensed feed.
5. **Run CI on GitHub** — runs on every push; the four checks (`api`, `web`, `secrets`, `images`) were green on the
   production commit `aff264e` (audit 2026-12-09). Still open: the browser smoke suite is not part of CI.

## Research
* Historical odds acquisition (licensed) → market-anchored blend: the model earns weight against the no-vig
  price only if it improves out-of-sample Brier; closing-line-value tracking; de-vig method comparison.
* Minutes model reacting to teammate absences (injury-driven role changes); opponent adjustment for player stats.
* More markets: steals, blocks, turnovers and combined stats now have model families (status per family in
  MODEL-CARDS.md). Still open: playoffs data.
* Team model: rest/travel features only if they pass a feature-admission gate (positive lift in every fold).
* Correlation: player-pair-specific estimates with shrinkage; blowout/overtime scenario conditioning.
* Hierarchical / Bayesian player models as challengers.

## Platform
* Second factor (TOTP) or proxy-level access control; off-host encrypted backups.
* Lineup combinations; pre-tipoff confirmed lineups (needs an authorized provider). Lineup snapshots (confirmed from
  box scores, projected otherwise) and observed live play-by-play (GIZER LIVE) exist.
* LLM assistant: built as JARVIS under an owner-authorised lifetime budget (D-024); it explains stored records and
  produces no probability.
* Load test; alerting (email/push) on dead-letter jobs and stale heartbeats. `/api/v1/health/ready` and
  `/api/v1/health/data` give a monitor something to read (not released as of 2026-12-10); nothing calls them yet.

## Milestone 9 — forward validation (starts at deployment)
Operate in paper-testing mode. Review weekly. Do not claim an advantage before the forward sample supports it;
the high-confidence tier unlocks only through the gate in RISK-POLICY.md.
