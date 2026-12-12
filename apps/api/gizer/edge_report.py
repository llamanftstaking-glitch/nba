"""Edge report (Ultimate Edge milestone 1, D-055): how the pregame research did against results AND against prices.

For each settled date: every player line evaluated in the latest edition published before its game's tipoff, graded on
the final box score. Stored as one append-only `edge_reports` row per run with additive sums per segment and per game,
so any date range is combined exactly and the interval comes from a game-cluster bootstrap (lines of one game are not
independent). Reads stored records only: no provider call, no model, no paid service.

Metrics per segment: lines, hit rate, average model estimate, average price break-even (the price's implied chance,
vig included), hit minus break-even, return per 1-unit stake at the stored price, Brier score of the model and of the
price, model log loss, and calibration by model-estimate decile. A did-not-play is void; a push is excluded.
"""
from __future__ import annotations

import math
from collections import defaultdict
from datetime import date, timedelta

import numpy as np
from sqlalchemy import func, select

from .db import Edition, EdgeReport, Game, PlayerBox, Selection, session_scope

METHOD = "edge-1.0"
QUALIFIED = ("standard", "high_confidence")
BOOTSTRAP_GROUPS = ("all", "approved", "approved_80", "approved_over")
SUMS = ("n", "hits", "prob", "be", "ret", "brier_model", "brier_price", "logloss")
BANDS = ((0.0, 0.5, "under 50%"), (0.5, 0.65, "50-65%"), (0.65, 0.8, "65-80%"), (0.8, 1.01, "80% and up"))


def _value(b: PlayerBox, stat: str) -> float | None:
    if stat in ("pts", "reb", "ast", "fg3m", "stl", "blk", "tov"):
        return getattr(b, stat)
    return {"pra": b.pts + b.reb + b.ast, "pr": b.pts + b.reb, "pa": b.pts + b.ast, "ra": b.reb + b.ast}.get(stat)


def _payout(price: int) -> float:
    return price / 100 if price > 0 else 100 / -price


def _add(acc: dict, win: int, prob: float, be: float, pay: float):
    p = min(max(prob, 1e-6), 1 - 1e-6)
    acc["n"] += 1
    acc["hits"] += win
    acc["prob"] += prob
    acc["be"] += be
    acc["ret"] += pay if win else -1.0
    acc["brier_model"] += (prob - win) ** 2
    acc["brier_price"] += (be - win) ** 2
    acc["logloss"] += -(math.log(p) if win else math.log(1 - p))


def _new():
    return {k: 0.0 for k in SUMS}


def build(s, d: date) -> dict | None:
    """The report content for one date, or None when no game of that date is final with a box score."""
    games = list(s.scalars(select(Game).where(Game.game_date == d, Game.status == "final",
                                              Game.box_ingested_at.is_not(None), Game.tipoff_utc.is_not(None))))
    if not games:
        return None
    seg: dict = defaultdict(_new)
    calib: dict = {g: [[0, 0.0, 0] for _ in range(10)] for g in ("all", "approved")}
    per_game: dict = {}
    editions, counts = set(), {"lines": 0, "void_dnp": 0, "push": 0, "no_box": 0, "games_without_pregame_edition": 0}
    for g in games:
        eid = s.scalar(select(func.max(Selection.edition_id)).join(Edition, Edition.id == Selection.edition_id)
                       .where(Selection.game_id == g.id, Edition.published_at < g.tipoff_utc))
        if eid is None:
            counts["games_without_pregame_edition"] += 1
            continue
        editions.add(int(eid))
        box = {b.player_id: b for b in s.scalars(select(PlayerBox).where(PlayerBox.game_id == g.id))}
        rows = s.scalars(select(Selection).where(Selection.edition_id == eid, Selection.game_id == g.id,
                                                 Selection.subject_type == "player")
                         .order_by(Selection.subject_id, Selection.market, Selection.line, Selection.side,
                                   (Selection.book == "Kalshi").desc(), Selection.id))
        seen, pg = set(), defaultdict(_new)
        for x in rows:
            if x.prob is None or x.price_american is None or x.line is None or x.breakeven is None:
                continue
            k = (x.subject_id, x.market, x.line, x.side)      # one record per line: Kalshi first, then the oldest row
            if k in seen:
                continue
            seen.add(k)
            b = box.get(x.subject_id)
            if b is None:
                counts["no_box"] += 1
                continue
            if not b.minutes:
                counts["void_dnp"] += 1
                continue
            stat = x.market.removeprefix("player_")
            val = _value(b, stat)
            if val is None:
                continue
            if val == x.line:
                counts["push"] += 1
                continue
            win = int(val > x.line) if x.side == "over" else int(val < x.line)
            ok = x.classification in QUALIFIED
            band = next(lbl for lo, hi, lbl in BANDS if lo <= x.prob < hi)
            keys = ["all", "approved" if ok else "not_approved", f"side:{x.side}", f"stat:{stat}", f"band:{band}",
                    f"class:{x.classification}", f"book:{x.book}"]
            if ok:
                keys += [f"approved_band:{band}", f"approved_side:{x.side}"]
                if x.prob >= 0.8:
                    keys.append("approved_80")
                if x.side == "over":
                    keys.append("approved_over")
            pay = _payout(x.price_american)
            for key in keys:
                _add(seg[key], win, x.prob, x.breakeven, pay)
                if key in BOOTSTRAP_GROUPS:
                    _add(pg[key], win, x.prob, x.breakeven, pay)
            i = min(int(x.prob * 10), 9)
            for grp in ("all",) + (("approved",) if ok else ()):
                c = calib[grp][i]
                c[0] += 1
                c[1] += x.prob
                c[2] += win
            counts["lines"] += 1
        if pg:
            per_game[g.id] = dict(pg)
    return {"game_date": d, "games": len(games), "edition_ids": sorted(editions), "lines": counts["lines"],
            "segments": dict(seg), "per_game": per_game, "calibration": calib, "counts": counts}


def store(d: date) -> dict:
    """Append one report row for `d` (a re-run appends a new row; readers use the newest per date)."""
    with session_scope() as s:
        r = build(s, d)
        if r is None:
            return {"date": d.isoformat(), "stored": False, "reason": "No final game with a box score on this date."}
        row = EdgeReport(game_date=d, method=METHOD, games=r["games"], lines=r["lines"], edition_ids=r["edition_ids"],
                         segments=r["segments"], per_game=r["per_game"], calibration=r["calibration"], counts=r["counts"])
        s.add(row)
        s.flush()
        return {"date": d.isoformat(), "stored": True, "id": row.id, "lines": r["lines"], "games": r["games"]}


def latest_rows(s, start: date, end: date) -> list[EdgeReport]:
    sub = (select(EdgeReport.game_date, func.max(EdgeReport.id).label("mid"))
           .where(EdgeReport.game_date >= start, EdgeReport.game_date <= end).group_by(EdgeReport.game_date).subquery())
    return list(s.scalars(select(EdgeReport).join(sub, EdgeReport.id == sub.c.mid).order_by(EdgeReport.game_date)))


def _metrics(a: dict) -> dict:
    n = a["n"]
    if not n:
        return {"lines": 0}
    return {"lines": int(n), "hit_rate": round(a["hits"] / n, 4), "avg_model": round(a["prob"] / n, 4),
            "avg_breakeven": round(a["be"] / n, 4), "hit_minus_breakeven": round((a["hits"] - a["be"]) / n, 4),
            "model_minus_breakeven": round((a["prob"] - a["be"]) / n, 4), "return_per_unit": round(a["ret"] / n, 4),
            "brier_model": round(a["brier_model"] / n, 4), "brier_price": round(a["brier_price"] / n, 4),
            "logloss_model": round(a["logloss"] / n, 4)}


def _interval(games: list[dict], key: str, seed: int, draws: int = 2000) -> dict | None:
    """95% game-cluster bootstrap interval for return per unit and hit minus break-even."""
    xs = [g[key] for g in games if key in g and g[key]["n"]]
    if len(xs) < 10:
        return None
    n = np.array([x["n"] for x in xs])
    ret = np.array([x["ret"] for x in xs])
    hm = np.array([x["hits"] - x["be"] for x in xs])
    rng = np.random.default_rng(seed)
    idx = rng.integers(0, len(xs), size=(draws, len(xs)))
    r = ret[idx].sum(1) / n[idx].sum(1)
    h = hm[idx].sum(1) / n[idx].sum(1)
    q = lambda v: [round(float(np.quantile(v, 0.025)), 4), round(float(np.quantile(v, 0.975)), 4)]  # noqa: E731
    return {"games": len(xs), "return_per_unit_95": q(r), "hit_minus_breakeven_95": q(h)}


def report(s, start: date | None = None, end: date | None = None, days: int = 30) -> dict:
    """Combine the newest stored report of each date in [start, end]. Everything shown comes from stored rows."""
    from .ingestion import today_et
    end = end or (today_et() - timedelta(days=1))
    start = start or (end - timedelta(days=days - 1))
    rows = latest_rows(s, start, end)
    seg: dict = defaultdict(_new)
    calib = {g: [[0, 0.0, 0] for _ in range(10)] for g in ("all", "approved")}
    games: list[dict] = []
    for r in rows:
        for k, v in (r.segments or {}).items():
            for f in SUMS:
                seg[k][f] += v.get(f, 0.0)
        for grp in calib:
            for i, c in enumerate((r.calibration or {}).get(grp, [])):
                for j in range(3):
                    calib[grp][i][j] += c[j]
        games.extend((r.per_game or {}).values())
    out = {"start": start.isoformat(), "end": end.isoformat(), "method": METHOD, "dates": len(rows),
           "games": sum(r.games for r in rows), "lines": sum(r.lines for r in rows),
           "report_ids": [r.id for r in rows],
           "segments": {k: _metrics(v) for k, v in sorted(seg.items())},
           "intervals": {k: _interval(games, k, seed=7 + i) for i, k in enumerate(BOOTSTRAP_GROUPS)},
           "calibration": {grp: [{"bin": f"{i * 10}-{i * 10 + 10}%", "lines": int(c[0]),
                                  "avg_model": round(c[1] / c[0], 4) if c[0] else None,
                                  "hit_rate": round(c[2] / c[0], 4) if c[0] else None} for i, c in enumerate(cs)]
                           for grp, cs in calib.items()},
           "notes": ["Pregame research only: the latest edition published before each game's tipoff.",
                     "Break-even is the price's implied chance including the book's margin; a positive 'hit minus "
                     "break-even' with an interval above zero is the evidence of an edge.",
                     "Lines of one player and game move together; intervals resample whole games.",
                     "Prices are the stored quotes (Kalshi preferred); a book's real price differs. Paper research only."]}
    if not rows:
        out["notes"].insert(0, "No stored edge report in this range.")
    return out


def backfill(start: date, end: date) -> list[dict]:
    out, d = [], start
    while d <= end:
        out.append(store(d))
        d += timedelta(days=1)
    return out


__all__ = ["build", "store", "report", "backfill", "latest_rows", "METHOD"]
