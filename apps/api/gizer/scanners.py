"""Research scanners (Parlay Pro, 0.9.0).

Six deterministic scanners over STORED data only. None of them calls a provider, computes a probability or changes a
classification: probabilities come from the edition's Selection rows (registered, validated models), and every
scanner output is a new append-only row (`scanner_runs`, `scanner_records`) with the reason for inclusion or abstention.

01 master_leg       every evaluated player market of the latest edition per game (main lines recorded, all counted)
02 top_one          at most one record per game: the best-ranked selection eligible for top picks, else abstention
03 top_two          at most two per game; the second only if it shares no obvious dependency with the first
04 market_coverage  new / no longer listed markets, threshold and price changes from market_observations
05 availability     flags or invalidates scanner records from the existing availability / lineup change events
06 validation       re-checks the other scanners' included records; can only demote, never promote

They run after each edition and after material availability changes (bounded by the job queue's dedupe key).
"""
from __future__ import annotations

import time
from datetime import date, datetime, timedelta

from sqlalchemy import func, select

from .db import (Edition, Game, InjurySnapshot, KalshiMarket, MarketObservation, ModelEvaluation, ModelVersion, OddsSnapshot,
                 PaperTicket, ProviderCall, ResearchEvent, ScannerRecord, ScannerRun, Selection, Team, session_scope, utcnow)
from .research import MARKET_STAT, QUALIFIED, RISK_POLICY, _rank_key, is_ladder_quote, is_main_line, top_pick_eligible

SCANNERS = [
    {"id": "master_leg", "number": 1, "name": "Master leg scanner",
     "description": "Every evaluated player market of the latest edition, per game, with its classification."},
    {"id": "top_one", "number": 2, "name": "Top One",
     "description": "At most one record per game: the best-ranked qualified main-line player selection eligible for top picks."},
    {"id": "top_two", "number": 3, "name": "Top Two",
     "description": "At most two per game; the second only when it shares no obvious dependency with the first."},
    {"id": "market_coverage", "number": 4, "name": "Market coverage",
     "description": "New and no-longer-listed markets, threshold moves and price changes observed per provider."},
    {"id": "availability", "number": 5, "name": "Availability",
     "description": "Flags or invalidates scanner records from recorded availability and lineup changes."},
    {"id": "validation", "number": 6, "name": "Validation",
     "description": "Re-checks freshness, model eligibility, contract interpretation, evidence and uncertainty; can only demote."},
]
BY_ID = {x["id"]: x for x in SCANNERS}
MASTER_PER_GAME = 300          # recorded main-line rows per game; every evaluated market is counted in the summary
DEPENDENCY_RHO = 0.10          # |estimated residual correlation| at or above this is an "obvious dependency"
COVERAGE_DETAIL_PER_GAME = 30
AVAILABILITY_MAX_EVENTS = 200


def _key(a: str, b: str) -> str:
    return "|".join(sorted((a, b)))


# ---------------------------------------------------------------- shared inputs
class ScanContext:
    def __init__(self, s, d: date, now: datetime | None = None):
        self.s, self.date, self.now = s, d, now or utcnow()
        self.games = list(s.scalars(select(Game).where(Game.game_date == d).order_by(Game.tipoff_utc, Game.id)))
        self.teams = {t.id: t for t in s.scalars(select(Team))}
        self.edition_of: dict[str, int] = {}
        self.sels: dict[str, list[Selection]] = {}
        for g in self.games:
            eid = s.scalar(select(func.max(Selection.edition_id)).where(Selection.game_id == g.id, Selection.game_date == d))
            if eid is not None:
                self.edition_of[g.id] = eid
                self.sels[g.id] = list(s.scalars(select(Selection).where(Selection.game_id == g.id, Selection.edition_id == eid)))
        self.invalid = {int(r) for r in s.scalars(select(ResearchEvent.ref_id).where(
            ResearchEvent.kind == "invalidated", ResearchEvent.ref_type == "selection", ResearchEvent.game_date == d))}
        ce = s.scalar(select(ModelEvaluation).where(ModelEvaluation.kind == "correlation").order_by(ModelEvaluation.id.desc()).limit(1))
        self.corr = ce.metrics if ce else None

    def label(self, g: Game) -> str:
        return f"{self.teams[g.away_team_id].abbr} @ {self.teams[g.home_team_id].abbr}"

    def eligible(self, g: Game) -> list[Selection]:
        xs = [x for x in self.sels.get(g.id, []) if x.subject_type == "player" and x.market in MARKET_STAT
              and x.id not in self.invalid and top_pick_eligible(x)]
        return sorted(xs, key=_rank_key)

    def abstain_reason(self, g: Game) -> str:
        sels = self.sels.get(g.id)
        if g.id not in self.edition_of:
            return "No research edition has evaluated this game; nothing to scan."
        players = [x for x in sels if x.subject_type == "player" and x.market in MARKET_STAT]
        if not players:
            return "The latest edition evaluated no player market for this game (no usable player quotes)."
        q = [x for x in players if x.classification in QUALIFIED and x.id not in self.invalid]
        ml = [x for x in q if is_main_line(x)]
        fl = [x for x in ml if x.prob is not None and x.prob >= RISK_POLICY["top_picks"]["min_prob"]]
        return (f"{len(players)} player markets evaluated: {len(q)} qualified, {len(ml)} of them on a main line, {len(fl)} at or "
                f"above the {RISK_POLICY['top_picks']['min_prob']:.0%} model floor. None is eligible for top picks; abstaining "
                "is a valid outcome.")


def _sel_detail(x: Selection) -> dict:
    ev = x.evidence or {}
    return {"label": ev.get("market_label"), "game_label": ev.get("game_label"), "market": x.market, "side": x.side,
            "line": x.line, "book": x.book, "price_american": x.price_american, "subject_id": x.subject_id,
            "subject_name": x.subject_name, "team_id": x.team_id, "prob": x.prob, "prob_low": x.prob_low,
            "prob_high": x.prob_high, "breakeven": x.breakeven, "projection": x.projection,
            "classification": x.classification, "evidence_score": x.evidence_score, "edition_id": x.edition_id,
            "main_line": ev.get("main_line"), "origin": ev.get("origin") or "provider"}


def _why(x: Selection) -> str:
    low = x.prob_low if x.prob_low is not None else x.prob
    return (f"{(x.evidence or {}).get('market_label')}: {x.classification}, main line, model {x.prob:.1%} (interval low "
            f"{low:.1%}) vs break-even {x.breakeven:.1%} at {x.price_american:+d} ({x.book}). Ranked by the risk policy order "
            "(margin of the interval's low end over break-even, then probability, then evidence).")


# ---------------------------------------------------------------- 01..03
def scan_master_leg(cx: ScanContext) -> tuple[list[dict], dict]:
    recs, stats = [], {"games": 0, "markets": 0, "qualified": 0, "rejected": 0, "missing_data": 0}
    for g in cx.games:
        stats["games"] += 1
        sels = [x for x in cx.sels.get(g.id, []) if x.subject_type == "player" and x.market in MARKET_STAT]
        if not sels:
            stats["missing_data"] += 1
            recs.append({"game_id": g.id, "kind": "abstention", "status": "abstained", "reason": cx.abstain_reason(g), "detail": {}})
            continue
        q = [x for x in sels if x.classification in QUALIFIED and x.id not in cx.invalid]
        stats["markets"] += len(sels)
        stats["qualified"] += len(q)
        stats["rejected"] += len(sels) - len(q)
        by_cls: dict[str, int] = {}
        for x in sels:
            c = "invalidated" if x.id in cx.invalid else x.classification
            by_cls[c] = by_cls.get(c, 0) + 1
        recs.append({"game_id": g.id, "kind": "summary", "status": "evaluated",
                     "reason": f"{cx.label(g)}: {len(sels)} player markets evaluated in edition {cx.edition_of[g.id]} "
                               f"({sum(1 for x in sels if is_main_line(x))} main lines).",
                     "detail": {"by_classification": by_cls, "edition_id": cx.edition_of[g.id]}})
        main = sorted([x for x in sels if is_main_line(x)], key=_rank_key)[:MASTER_PER_GAME]
        for i, x in enumerate(main, 1):
            status = "invalidated" if x.id in cx.invalid else x.classification
            reason = (_why(x) if x.classification in QUALIFIED and x.prob is not None and x.breakeven is not None
                      and x.price_american is not None else (x.rejection_reasons or ["no reason recorded"])[0])
            recs.append({"game_id": g.id, "selection_id": x.id, "kind": "record", "status": status[:16], "rank": i,
                         "reason": reason, "detail": _sel_detail(x)})
    return recs, stats


def scan_top_one(cx: ScanContext) -> tuple[list[dict], dict]:
    recs, stats = [], {"games": len(cx.games), "markets": 0, "qualified": 0, "rejected": 0, "missing_data": 0}
    for g in cx.games:
        el = cx.eligible(g)
        stats["markets"] += sum(1 for x in cx.sels.get(g.id, []) if x.subject_type == "player")
        if not el:
            stats["rejected" if g.id in cx.edition_of else "missing_data"] += 1
            recs.append({"game_id": g.id, "kind": "abstention", "status": "abstained", "reason": cx.abstain_reason(g), "detail": {}})
            continue
        x = el[0]
        stats["qualified"] += 1
        recs.append({"game_id": g.id, "selection_id": x.id, "kind": "record", "status": "included", "rank": 1,
                     "reason": "Top One. " + _why(x), "detail": {**_sel_detail(x), "candidates": len(el)}})
    return recs, stats


def dependency(a: Selection, b: Selection, corr: dict | None) -> tuple[bool | None, str, float | None]:
    """(passes, reason, rho). Same player: never. Same team: the stored teammate residual correlation for the two stats
    must be below DEPENDENCY_RHO in absolute value; without an estimate the check cannot be made (None)."""
    if a.subject_id == b.subject_id:
        return False, "Same player as the first record: the two outcomes depend on the same minutes and role.", None
    sa, sb = MARKET_STAT.get(a.market), MARKET_STAT.get(b.market)
    if a.team_id is not None and a.team_id == b.team_id:
        if corr is None or not isinstance(corr.get("teammate"), dict):
            return None, "Same team, and no stored correlation estimate exists: the dependency cannot be checked.", None
        rho = corr["teammate"].get(_key(sa, sb))
        if rho is None:
            return None, f"Same team, and no stored teammate correlation for {sa} and {sb}: the dependency cannot be checked.", None
        if abs(rho) >= DEPENDENCY_RHO:
            return False, (f"Same team: the stored teammate residual correlation between {sa} and {sb} is {rho:+.2f} "
                           f"(|ρ| ≥ {DEPENDENCY_RHO:.2f}), an obvious dependency."), rho
        return True, f"Same team; stored teammate residual correlation {rho:+.2f} for {sa} and {sb} is below {DEPENDENCY_RHO:.2f}.", rho
    rho = None
    if corr is not None and isinstance(corr.get("opponent"), dict):
        rho = corr["opponent"].get(_key(sa, sb))
    return True, ("Different teams in the same game" + (f" (stored opponent residual correlation {rho:+.2f})" if rho is not None else "")
                  + "; they still share the game script (pace, blowout, overtime)."), rho


def scan_top_two(cx: ScanContext) -> tuple[list[dict], dict]:
    recs, stats = [], {"games": len(cx.games), "markets": 0, "qualified": 0, "rejected": 0, "missing_data": 0}
    for g in cx.games:
        el = cx.eligible(g)
        stats["markets"] += sum(1 for x in cx.sels.get(g.id, []) if x.subject_type == "player")
        if not el:
            stats["rejected" if g.id in cx.edition_of else "missing_data"] += 1
            recs.append({"game_id": g.id, "kind": "abstention", "status": "abstained", "reason": cx.abstain_reason(g), "detail": {}})
            continue
        first = el[0]
        recs.append({"game_id": g.id, "selection_id": first.id, "kind": "record", "status": "included", "rank": 1,
                     "reason": "Top Two, first record. " + _why(first), "detail": {**_sel_detail(first), "candidates": len(el)}})
        stats["qualified"] += 1
        second, tried = None, []
        for x in el[1:]:
            ok, why, rho = dependency(first, x, cx.corr)
            tried.append({"selection_id": x.id, "label": (x.evidence or {}).get("market_label"), "passes": ok, "reason": why, "rho": rho})
            if ok:
                second = (x, why, rho)
                break
        if second is None:
            reason = ("Only one selection is eligible for top picks in this game; no second record." if len(el) == 1 else
                      "No second record: every other eligible selection failed or could not pass the dependency check ("
                      + "; ".join(f"{t['label']}: {t['reason']}" for t in tried[:3]) + ").")
            recs.append({"game_id": g.id, "kind": "abstention", "status": "abstained", "rank": 2, "reason": reason,
                         "detail": {"checked": tried[:10]}})
            continue
        x, why, rho = second
        stats["qualified"] += 1
        recs.append({"game_id": g.id, "selection_id": x.id, "kind": "record", "status": "included", "rank": 2,
                     "reason": "Top Two, second record. " + _why(x) + " Dependency check: " + why,
                     "detail": {**_sel_detail(x), "dependency_rho": rho, "paired_with": first.id, "checked": tried[:10]}})
    return recs, stats


# ---------------------------------------------------------------- 04 market coverage
def _last_run(s, scanner: str, d: date) -> ScannerRun | None:
    return s.scalar(select(ScannerRun).where(ScannerRun.scanner == scanner, ScannerRun.game_date == d)
                    .order_by(ScannerRun.id.desc()).limit(1))


def scan_market_coverage(cx: ScanContext) -> tuple[list[dict], dict]:
    s = cx.s
    prev = _last_run(s, "market_coverage", cx.date)
    since = prev.finished_at if prev else cx.now - timedelta(hours=24)
    recs, stats = [], {"games": len(cx.games), "markets": 0, "qualified": 0, "rejected": 0, "missing_data": 0,
                       "since": since.isoformat()}
    for g in cx.games:
        rows = s.execute(select(MarketObservation.provider, MarketObservation.change, MarketObservation.status, func.count())
                         .where(MarketObservation.game_id == g.id, MarketObservation.observed_at > since,
                                MarketObservation.observed_at <= cx.now)
                         .group_by(MarketObservation.provider, MarketObservation.change, MarketObservation.status)).all()
        listed = s.execute(select(MarketObservation.provider, func.count(func.distinct(MarketObservation.provider_market_id)))
                           .where(MarketObservation.game_id == g.id).group_by(MarketObservation.provider)).all()
        if not listed:
            stats["missing_data"] += 1
            recs.append({"game_id": g.id, "kind": "abstention", "status": "abstained",
                         "reason": f"{cx.label(g)}: no market observation is stored for this game from any provider.", "detail": {}})
            continue
        by: dict[str, dict] = {}
        for prov, ch, st, n in rows:
            b = by.setdefault(prov, {"new": 0, "price": 0, "threshold": 0, "status": 0, "removed": 0, "heartbeat": 0})
            if ch == "status" and st in ("unknown", "closed"):
                b["removed"] += n
            elif ch == "same":
                b["heartbeat"] += n
            else:
                b[ch] = b.get(ch, 0) + n
        stats["markets"] += sum(n for _, n in listed)
        parts = [f"{p}: {v['new']} new, {v['price']} price changes, {v['threshold']} threshold moves, {v['removed']} no longer listed"
                 for p, v in sorted(by.items())]
        recs.append({"game_id": g.id, "kind": "summary", "status": "observed",
                     "reason": f"{cx.label(g)} since {since.isoformat(timespec='minutes')}: " + ("; ".join(parts) or "no change observed")
                               + ". Observations come from polling; they are not real-time.",
                     "detail": {"by_provider": by, "markets_listed": dict(listed)}})
        moves = list(s.scalars(select(MarketObservation).where(
            MarketObservation.game_id == g.id, MarketObservation.observed_at > since, MarketObservation.observed_at <= cx.now,
            MarketObservation.change == "threshold").order_by(MarketObservation.id.desc()).limit(COVERAGE_DETAIL_PER_GAME)))
        for o in moves:
            before = s.scalar(select(MarketObservation.threshold).where(
                MarketObservation.provider == o.provider, MarketObservation.provider_market_id == o.provider_market_id,
                MarketObservation.side == o.side, MarketObservation.id < o.id).order_by(MarketObservation.id.desc()).limit(1))
            recs.append({"game_id": g.id, "market_observation_id": o.id, "kind": "record", "status": "observed",
                         "reason": f"{o.book} {o.original_description or o.market}: threshold {before} → {o.threshold}.",
                         "detail": {"provider": o.provider, "from": before, "to": o.threshold, "side": o.side,
                                    "observed_at": o.observed_at.isoformat()}})
    return recs, stats


# ---------------------------------------------------------------- 05 availability
def _included(s, scanner: str, d: date) -> list[ScannerRecord]:
    run = _last_run(s, scanner, d)
    if run is None:
        return []
    return list(s.scalars(select(ScannerRecord).where(ScannerRecord.run_id == run.id, ScannerRecord.status == "included")))


def scan_availability(cx: ScanContext) -> tuple[list[dict], dict]:
    s = cx.s
    prev = _last_run(s, "availability", cx.date)
    since = prev.finished_at if prev else cx.now - timedelta(hours=36)
    gids = {g.id for g in cx.games}
    evs = [e for e in s.scalars(select(ResearchEvent).where(
        ResearchEvent.kind.in_(("availability_change", "lineup_change")), ResearchEvent.created_at > since,
        ResearchEvent.created_at <= cx.now).order_by(ResearchEvent.id).limit(AVAILABILITY_MAX_EVENTS))
        if (e.detail or {}).get("game_id") in gids or e.ref_id in gids]
    targets = _included(s, "top_one", cx.date) + _included(s, "top_two", cx.date)
    sel_ids = {r.selection_id for r in targets if r.selection_id}
    sels = {x.id: x for x in s.scalars(select(Selection).where(Selection.id.in_(sel_ids)))} if sel_ids else {}
    recs, stats = [], {"games": len(cx.games), "markets": len(targets), "qualified": 0, "rejected": 0, "missing_data": 0,
                       "events": len(evs), "since": since.isoformat()}
    for e in evs:
        d = e.detail or {}
        if e.kind == "availability_change" and not d.get("material"):
            continue
        gid = d.get("game_id") or e.ref_id
        hit = False
        for r in targets:
            x = sels.get(r.selection_id)
            if x is None or x.game_id != gid:
                continue
            if e.kind == "availability_change" and d.get("player_id") == x.subject_id and d.get("current_class") == "out":
                status, why = "invalidated", (f"{d.get('player_name')} is now listed {d.get('current_status')} (was "
                                              f"{d.get('previous_status') or 'not listed'}; source {d.get('source')}).")
            elif e.kind == "availability_change" and d.get("team_id") == x.team_id:
                status, why = "flagged", (f"Teammate {d.get('player_name')}: {d.get('previous_status') or 'not listed'} → "
                                          f"{d.get('current_status') or 'not listed'}. Minutes and role assumptions may change; the model "
                                          "does not adjust for absences.")
            elif e.kind == "lineup_change" and (d.get("team_id") in (None, x.team_id)):
                status, why = "flagged", f"Lineup change recorded for this game: {d.get('change') or d.get('text') or 'see lineup history'}."
            else:
                continue
            hit = True
            stats["rejected" if status == "invalidated" else "qualified"] += 1
            recs.append({"game_id": gid, "selection_id": x.id, "kind": "record", "status": status,
                         "reason": why + " Research is not edited: an update edition re-evaluates the game.",
                         "detail": {"event_id": e.id, "scanner_record_id": r.id, "scanner": r.scanner, **_sel_detail(x)}})
        if not hit:
            recs.append({"game_id": gid, "kind": "record", "status": "observed",
                         "reason": f"{e.kind.replace('_', ' ')}: {d.get('player_name') or ''} {d.get('previous_status') or ''} → "
                                   f"{d.get('current_status') or d.get('change') or ''}; no current Top One / Top Two record affected.".strip(),
                         "detail": {"event_id": e.id}})
    if not evs:
        recs.append({"game_id": None, "kind": "abstention", "status": "abstained",
                     "reason": f"No availability or lineup change recorded for this slate since {since.isoformat(timespec='minutes')}.",
                     "detail": {}})
    return recs, stats


# ---------------------------------------------------------------- 06 validation (demote only)
def validate_selection(s, x: Selection, now: datetime, game: Game | None, flagged: dict[int, str]) -> list[str]:
    """Reasons to demote one included record; empty means it still passes every check."""
    P = RISK_POLICY
    out = []
    if x.id in flagged:
        out.append(flagged[x.id])
    if s.scalar(select(ResearchEvent.id).where(ResearchEvent.kind == "invalidated", ResearchEvent.ref_type == "selection",
                                               ResearchEvent.ref_id == str(x.id)).limit(1)):
        out.append("Invalidated by a later edition (material change).")
    if x.classification not in QUALIFIED:
        out.append(f"Classification is {x.classification}, not qualified.")
    if (x.evidence_score or 0) < P["standard"]["min_evidence"]:
        out.append(f"Evidence quality {x.evidence_score}/100 is below {P['standard']['min_evidence']}.")
    if x.prob_low is None or x.breakeven is None or x.prob_low <= x.breakeven:
        out.append("The uncertainty interval's low end is not above break-even (or no interval exists).")
    mv = s.get(ModelVersion, x.model_version_id) if x.model_version_id else None
    if mv is None or mv.status != "production":
        out.append("The model that produced this probability is no longer a production model.")
    q = s.get(OddsSnapshot, x.odds_snapshot_id) if x.odds_snapshot_id else None
    if q is None:
        out.append("No stored quote behind this selection.")
    elif game is not None and game.status == "scheduled" and (game.tipoff_utc is None or game.tipoff_utc > now):
        cur = s.scalar(select(OddsSnapshot).where(
            OddsSnapshot.game_id == q.game_id, OddsSnapshot.market == q.market, OddsSnapshot.side == q.side,
            OddsSnapshot.book == q.book, OddsSnapshot.subject_id.is_not_distinct_from(q.subject_id),
            *( [OddsSnapshot.line.is_not_distinct_from(q.line)] if is_ladder_quote(q) else [] ),
            OddsSnapshot.ingested_at <= now).order_by(OddsSnapshot.id.desc()).limit(1))
        if cur is None or cur.price_american is None:
            out.append("The quote is no longer listed by the provider.")
        elif cur.price_american != x.price_american or cur.line != x.line:
            out.append(f"The quote changed since evaluation ({x.price_american:+d} at {x.line:g} → {cur.price_american:+d} at {cur.line:g}).")
        checked = s.scalar(select(func.max(ProviderCall.called_at)).where(ProviderCall.provider == q.provider, ProviderCall.ok.is_(True)))
        ref = max([t for t in (checked, cur.ingested_at if cur else None) if t is not None], default=None)
        if ref is None or (now - ref).total_seconds() > P["max_quote_age_hours"] * 3600:
            out.append(f"The quote has not been re-verified within {P['max_quote_age_hours']} hours.")
        inj = s.scalar(select(func.max(InjurySnapshot.ingested_at)))
        if inj is None or (now - inj).total_seconds() > P["max_injury_age_hours"] * 3600:
            out.append(f"No injury report snapshot within {P['max_injury_age_hours']} hours.")
        contract = (x.evidence or {}).get("contract")
        if q.book == "Kalshi" and contract:
            mk = s.get(KalshiMarket, contract)
            if mk is None or mk.interpretation != "normalized":
                out.append("The Kalshi contract is no longer interpreted as a simple threshold.")
        elif q.provider == "espn_dk" and contract:
            o = s.scalar(select(MarketObservation).where(MarketObservation.provider == "espn_dk",
                                                         MarketObservation.provider_market_id == contract)
                         .order_by(MarketObservation.id.desc()).limit(1))
            if o is None or o.interpretation != "normalized" or o.status != "open":
                out.append("The DraftKings milestone is no longer listed or no longer interpretable.")
    return out


def scan_validation(cx: ScanContext) -> tuple[list[dict], dict]:
    s = cx.s
    targets = _included(s, "top_one", cx.date) + _included(s, "top_two", cx.date)
    av = _last_run(s, "availability", cx.date)
    flagged: dict[int, str] = {}
    if av is not None:
        for r in s.scalars(select(ScannerRecord).where(ScannerRecord.run_id == av.id, ScannerRecord.status == "invalidated")):
            if r.selection_id:
                flagged[r.selection_id] = "Availability scanner: " + r.reason
    games = {g.id: g for g in cx.games}
    recs, stats = [], {"games": len(cx.games), "markets": len(targets), "qualified": 0, "rejected": 0, "missing_data": 0}
    for r in targets:
        x = s.get(Selection, r.selection_id) if r.selection_id else None
        if x is None:
            continue
        why = validate_selection(s, x, cx.now, games.get(x.game_id), flagged)
        status = "demoted" if why else "confirmed"        # the only two outcomes: nothing is ever promoted
        stats["rejected" if why else "qualified"] += 1
        recs.append({"game_id": x.game_id, "selection_id": x.id, "kind": "record", "status": status, "rank": r.rank,
                     "reason": ("; ".join(why) if why else "Passed every re-check (freshness, model eligibility, contract "
                                "interpretation, evidence, uncertainty)."),
                     "detail": {"scanner": r.scanner, "scanner_record_id": r.id, "checks_failed": why}})
    if not targets:
        recs.append({"game_id": None, "kind": "abstention", "status": "abstained",
                     "reason": "No Top One or Top Two record exists for this slate; nothing to validate.", "detail": {}})
    return recs, stats


FUNCS = {"master_leg": scan_master_leg, "top_one": scan_top_one, "top_two": scan_top_two,
         "market_coverage": scan_market_coverage, "availability": scan_availability, "validation": scan_validation}
ORDER = ["master_leg", "top_one", "top_two", "market_coverage", "availability", "validation"]


def _store(s, scanner: str, d: date, trigger: str, edition_id, started: datetime, t0: float, recs, stats) -> ScannerRun:
    run = ScannerRun(scanner=scanner, game_date=d, trigger=trigger, edition_id=edition_id, started_at=started,
                     finished_at=utcnow(), duration_ms=int((time.monotonic() - t0) * 1000),
                     games=int(stats.get("games", 0)), markets=int(stats.get("markets", 0)),
                     qualified=int(stats.get("qualified", 0)), rejected=int(stats.get("rejected", 0)),
                     missing_data=int(stats.get("missing_data", 0)),
                     summary={k: v for k, v in stats.items() if k not in ("games", "markets", "qualified", "rejected", "missing_data")}
                     | {"records": len(recs)})
    s.add(run)
    s.flush()
    s.add_all([ScannerRecord(run_id=run.id, scanner=scanner, game_date=d, game_id=r.get("game_id"),
                             selection_id=r.get("selection_id"), market_observation_id=r.get("market_observation_id"),
                             kind=r["kind"], status=r["status"], rank=r.get("rank"), reason=r["reason"], detail=r.get("detail") or {})
               for r in recs])
    s.flush()
    return run


def run_scanners(d: date, trigger: str = "edition", edition_id: int | None = None, only: list[str] | None = None,
                 now: datetime | None = None, auto_paper: bool = True) -> dict:
    """Run the scanners in order (each sees the runs stored before it). Returns a compact summary per scanner."""
    from .research import assert_no_forbidden_language
    out = {}
    names = [n for n in ORDER if only is None or n in only]
    for name in names:
        t0, started = time.monotonic(), utcnow()
        with session_scope() as s:
            cx = ScanContext(s, d, now)
            recs, stats = FUNCS[name](cx)
            for r in recs:
                assert_no_forbidden_language(r["reason"])
            run = _store(s, name, d, trigger, edition_id, started, t0, recs, stats)
            out[name] = {"run_id": run.id, "records": len(recs), "qualified": run.qualified, "rejected": run.rejected,
                         "missing_data": run.missing_data, "duration_ms": run.duration_ms}
    if auto_paper and "validation" in names:
        out["paper_tickets"] = auto_tickets(d, now)
    return out


def auto_tickets(d: date, now: datetime | None = None) -> dict:
    """Paper tickets (fixed virtual unit, paper only) for Top One and Top Two records the validation scanner confirmed.
    Provider-sourced quotes only; never for owner-entered prices; never after tipoff; never duplicated."""
    from .ledger import LedgerError, create_ticket
    made = {"top_one": 0, "top_two": 0, "skipped": 0}
    with session_scope() as s:
        val = _last_run(s, "validation", d)
        ok = set()
        if val is not None:
            ok = {r.selection_id for r in s.scalars(select(ScannerRecord).where(ScannerRecord.run_id == val.id,
                                                                                 ScannerRecord.status == "confirmed"))}
        existing = {(t.category, tuple(sorted(leg["key"] for leg in t.legs))) for t in s.scalars(
            select(PaperTicket).where(PaperTicket.game_date == d, PaperTicket.category.in_(("top_one", "top_two"))))}
        for cat in ("top_one", "top_two"):
            by_game: dict[str, list] = {}
            for r in _included(s, cat, d):
                by_game.setdefault(r.game_id, []).append(r)
            for gid, rs in by_game.items():
                rs = sorted(rs, key=lambda r: r.rank or 9)
                if cat == "top_two" and len(rs) < 2:
                    continue
                sels = [s.get(Selection, r.selection_id) for r in rs[:1 if cat == "top_one" else 2]]
                if any(x is None or x.id not in ok or (x.evidence or {}).get("origin", "provider") != "provider" for x in sels):
                    made["skipped"] += 1
                    continue
                key = (cat, tuple(sorted(x.key for x in sels)))
                if key in existing:
                    continue
                try:
                    create_ticket(s, sels, source="auto", created_by=f"scanner-{cat.replace('_', '-')}", category=cat,
                                  edition_id=sels[0].edition_id, now=now)
                    existing.add(key)
                    made[cat] += 1
                except LedgerError:
                    made["skipped"] += 1
    return made


# ---------------------------------------------------------------- reading
def scanner_list(s) -> list[dict]:
    week = utcnow() - timedelta(days=7)
    out = []
    for sc in SCANNERS:
        last = s.scalar(select(ScannerRun).where(ScannerRun.scanner == sc["id"]).order_by(ScannerRun.id.desc()).limit(1))
        n7 = s.scalar(select(func.count()).select_from(ScannerRun).where(ScannerRun.scanner == sc["id"], ScannerRun.created_at >= week))
        out.append({"id": sc["id"], "number": sc["number"], "name": sc["name"], "description": sc["description"],
                    "last_run": None if last is None else {
                        "id": last.id, "at": last.finished_at, "date": last.game_date, "trigger": last.trigger,
                        "games": last.games, "markets": last.markets, "qualified": last.qualified, "rejected": last.rejected,
                        "missing_data": last.missing_data, "duration_ms": last.duration_ms},
                    "runs_7d": int(n7 or 0)})
    return out


def record_dict(r: ScannerRecord) -> dict:
    return {"id": r.id, "run_id": r.run_id, "scanner": r.scanner, "game_id": r.game_id, "selection_id": r.selection_id,
            "market_observation_id": r.market_observation_id, "kind": r.kind, "status": r.status, "rank": r.rank,
            "reason": r.reason, "detail": r.detail, "created_at": r.created_at}


def results(s, scanner: str, d: date, limit: int = 500) -> dict:
    run = _last_run(s, scanner, d)
    if run is None:
        return {"scanner": scanner, "date": d, "run": None, "records": [], "total": 0,
                "notes": ["This scanner has not run for this date."]}
    rows = list(s.scalars(select(ScannerRecord).where(ScannerRecord.run_id == run.id).order_by(ScannerRecord.game_id, ScannerRecord.rank, ScannerRecord.id)))
    val = {}
    if scanner in ("top_one", "top_two"):
        vr = _last_run(s, "validation", d)
        if vr is not None and vr.id > run.id:
            for v in s.scalars(select(ScannerRecord).where(ScannerRecord.run_id == vr.id, ScannerRecord.kind == "record")):
                if (v.detail or {}).get("scanner_record_id") is not None:
                    val[v.detail["scanner_record_id"]] = {"status": v.status, "reason": v.reason, "validated_at": v.created_at}
    items = []
    for r in rows[:limit]:
        d_ = record_dict(r)
        if scanner in ("top_one", "top_two") and r.kind == "record":
            d_["validation"] = val.get(r.id)
            d_["effective_status"] = "demoted" if (val.get(r.id) or {}).get("status") == "demoted" else r.status
        items.append(d_)
    return {"scanner": scanner, "date": d, "run": {"id": run.id, "at": run.finished_at, "trigger": run.trigger,
                                                     "edition_id": run.edition_id, "games": run.games, "markets": run.markets,
                                                     "qualified": run.qualified, "rejected": run.rejected,
                                                     "missing_data": run.missing_data, "duration_ms": run.duration_ms,
                                                     "summary": run.summary},
            "records": items, "total": len(rows),
            "notes": ["Scanners read stored research only; probabilities are the edition's model estimates, not observed hit rates.",
                      "Paper research only; nothing here is a wagering recommendation."]}


__all__ = ["SCANNERS", "run_scanners", "scanner_list", "results", "dependency", "Edition"]
