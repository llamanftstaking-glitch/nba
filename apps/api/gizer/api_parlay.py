"""Parlay Pro API (0.9.0): slate, per-game market board, player research, cross-book comparison, research slips and
scanners. Research and paper testing only.

Rules kept here, not only in documentation:
* Model numbers come only from the latest edition's Selection rows (the forecast of record). A market without a
  matching selection shows `model: null`; no probability is computed on the fly.
* `combined_quote` is always null with label "UNAVAILABLE": no verified combined price exists, and leg prices are
  never multiplied into one.
* DraftKings lines without a side label are shown as unlabelled pairs, never as over/under.
* Observations are polled by our server; nothing here is real-time.
* The ticket builder (0.11.0, D-046) only selects among selections the risk officer approved (D-052, audit B1) by the
  owner's written rules; it computes no probability, writes nothing and abstains when the injury report is stale.
"""
from __future__ import annotations

from datetime import date as date_cls
from datetime import timedelta

from fastapi import Depends, Query, Request
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import func, select, text

from . import history as H
from . import ingestion
from . import markets as MK
from . import modeling as M
from . import scanners as SC
from .api import ApiError, BuilderBody, View, _date, api, builder_evaluate, cfg, edition_ref
from .db import (Game, LiveGame, MarketObservation, ModelVersion, ParlaySlip, Player, Prediction, ProviderCall, Selection,
                 session_scope, utcnow)
from .lineups import lineup_status_map
from .research import MARKET_STAT, QUALIFIED, STAT_LABEL, STAT_NAME
from .security import Principal, audit, client_ip, current_user, require_owner

BOOKS = ("Kalshi", "DraftKings", "FanDuel", "Fanatics")
CATEGORIES = [
    ("popular", "Popular", ["pts", "reb", "ast", "fg3m", "pra"]),
    ("points", "Points", ["pts"]), ("rebounds", "Rebounds", ["reb"]), ("assists", "Assists", ["ast"]),
    ("threes", "Threes", ["fg3m"]), ("pra", "Points + rebounds + assists", ["pra"]),
    ("combos", "Combinations", ["pr", "pa", "ra", "pra"]),
    ("defense", "Steals, blocks, turnovers", ["stl", "blk", "tov"]),     # additive (not in the shared contract list)
    ("game", "Game lines", []),
    ("alternates", "Alternate lines", list(M.PLAYER_STATS)),
]
CAT = {c[0]: c for c in CATEGORIES}
UNAVAILABLE = "UNAVAILABLE"
NOT_REALTIME = "Observations come from our server polling each source on a schedule; they are not real-time."


def _odds_api_connected() -> bool:
    from .credentials import odds_api_configured
    return odds_api_configured()


def providers_status(s) -> list[dict]:
    # One index lookup per provider (ix_market_obs_provider_time, ix_provider_calls_provider_ok_time). A group-by
    # over these tables read every row: seconds on each Parlay Builder load once they held millions.
    names = ("kalshi", "espn_dk", "oddsapi")
    last_obs = {n: s.scalar(select(func.max(MarketObservation.observed_at)).where(MarketObservation.provider == n)) for n in names}
    last_ok = {n: s.scalar(select(func.max(ProviderCall.called_at)).where(ProviderCall.provider == n, ProviderCall.ok.is_(True)))
               for n in names}
    dk_on = cfg.espn_enabled and cfg.espn_dk_enabled
    oa = _odds_api_connected()
    return [
        {"name": "Kalshi", "provider": "kalshi", "connected": cfg.kalshi_enabled, "last_observed_at": last_obs.get("kalshi"),
         "last_success_at": last_ok.get("kalshi"),
         "note": "Public exchange market data, read-only. Polled every few minutes while games are upcoming."},
        {"name": "DraftKings (via ESPN public data)", "provider": "espn_dk", "connected": dk_on,
         "last_observed_at": last_obs.get("espn_dk"), "last_success_at": last_ok.get("espn_dk"),
         "note": "ESPN's public listing of DraftKings markets: unofficial, may change or stop without notice. Milestones "
                 "(N+) are one-sided; paired 'Total' lines carry no side label and are shown unlabelled."},
        {"name": "FanDuel", "provider": "oddsapi", "connected": oa, "last_observed_at": last_obs.get("oddsapi") if oa else None,
         "last_success_at": last_ok.get("oddsapi") if oa else None,
         "note": ("Via The Odds API free tier, fetched on demand per game within the monthly credit cap." if oa
                  else "Not connected: no Odds API key is configured.")},
        {"name": "Fanatics", "provider": None, "connected": False, "last_observed_at": None, "last_success_at": None,
         "note": "Not connected: no free source is available."},
    ]


_OPEN_COUNTS = MK.OPEN_COUNTS_CACHE
_OPEN_COUNTS_TTL = 60.0   # seconds; observations are polled every few minutes, so a minute-old count is still current


def _latest_open_counts(s, game_ids: list[str]) -> dict[tuple[str, str], int]:
    """Open markets per (game, book), from the latest observation of each market side. Read one game at a time so the
    index (game, provider, market, side, id) gives the rows already in order, and kept for a minute per game: this
    runs on every Parlay Builder load and a game holds tens of thousands of observations."""
    import time
    out: dict[tuple[str, str], int] = {}
    now = time.monotonic()
    for gid in game_ids:
        hit = _OPEN_COUNTS.get(gid)
        if hit is None or now - hit[0] > _OPEN_COUNTS_TTL:
            rows = s.execute(text(
                "select book, count(distinct provider_market_id) from ("
                " select distinct on (provider, provider_market_id, side) book, provider_market_id, status"
                " from market_observations where game_id = :g order by provider, provider_market_id, side, id desc) x"
                " where status = 'open' group by book"), {"g": gid}).all()
            hit = (now, {r[0]: int(r[1]) for r in rows})
            _OPEN_COUNTS[gid] = hit
            if len(_OPEN_COUNTS) > 400:
                for k in [k for k, v in _OPEN_COUNTS.items() if now - v[0] > _OPEN_COUNTS_TTL]:
                    _OPEN_COUNTS.pop(k, None)
        for book, n in hit[1].items():
            out[(gid, book)] = n
    return out


def _team(t) -> dict:
    return {"team_id": t.id, "abbr": t.abbr, "name": t.name, "logo_url": t.logo_url}


# ---------------------------------------------------------------- slate
@api.get("/parlay/slate")
def parlay_slate(date: str | None = None):
    d = _date(date)
    with session_scope() as s:
        v = View(s, d)
        lus = lineup_status_map(s, [g.id for g in v.games])
        live = {lg.game_id: lg for lg in s.scalars(select(LiveGame).where(LiveGame.game_id.in_([g.id for g in v.games])))} if v.games else {}
        counts = _latest_open_counts(s, [g.id for g in v.games])
        oa = _odds_api_connected()
        games = []
        for g in v.games:
            lg = live.get(g.id)
            sides = {}
            for side, tid, pts in (("home", g.home_team_id, g.home_points), ("away", g.away_team_id, g.away_points)):
                score = pts if pts is not None else (getattr(lg, f"{side}_score") if lg is not None else None)
                sides[side] = {**_team(v.teams[tid]), "score": score}
            games.append({
                "game_id": g.id, "label": v.game_label(g), "tipoff_utc": g.tipoff_utc,
                "status": (lg.status if lg is not None and g.status != "final" else g.status),
                "home": sides["home"], "away": sides["away"],
                "lineup_status": {side: (lus[(g.id, tid)].status if (g.id, tid) in lus else "unknown")
                                  for side, tid in (("home", g.home_team_id), ("away", g.away_team_id))},
                "providers": {"Kalshi": counts.get((g.id, "Kalshi"), 0), "DraftKings": counts.get((g.id, "DraftKings"), 0),
                              "FanDuel": counts.get((g.id, "FanDuel"), 0) if oa else None, "Fanatics": None},
                "observed_at": lg.observed_at if lg is not None else None})
        return {"date": d, "games": games, "providers": providers_status(s), "edition": edition_ref(v.latest),
                "notes": [NOT_REALTIME, "Provider counts are listed markets currently open in our latest observation."]}


# ---------------------------------------------------------------- per-game market board
def _model(x: Selection | None, inv: dict) -> dict | None:
    if x is None or x.prob is None:
        return None
    return {"prob": x.prob, "prob_low": x.prob_low, "prob_high": x.prob_high, "projection": x.projection,
            "classification": "invalidated" if x.id in inv else x.classification, "side": x.side, "line": x.line,
            "book": x.book, "breakeven": x.breakeven, "evidence_score": x.evidence_score, "selection_id": x.id,
            "main_line": (x.evidence or {}).get("main_line")}


def _book_view(obs: list[MarketObservation]) -> dict:
    """Latest open observations of one book for one player and stat, as lines with side prices."""
    lines: dict[float, dict] = {}
    unl: dict[float, list] = {}
    observed = None
    for o in obs:
        observed = o.observed_at if observed is None or o.observed_at > observed else observed
        if o.status != "open":
            continue
        if o.side == "unlabelled":     # the two items of one pair share the id prefix (":u1" / ":u2")
            unl.setdefault(o.provider_market_id.rsplit(":", 1)[0], []).append(
                {"price_american": o.price_american, "observation_id": o.id, "threshold": o.threshold})
            continue
        if o.interpretation != "normalized":
            continue
        ln = MK.line_of(o)
        if ln is None:
            continue
        slot = lines.setdefault(ln, {"line": ln, "threshold": o.threshold, "comparator": o.comparator, "contract": o.contract,
                                     "over": None, "under": None, "observation_ids": {}})
        side = {"yes": "over", "no": "under"}.get(o.side, o.side)
        if side in ("over", "under"):
            slot[side] = o.price_american
            slot["observation_ids"][side] = o.id
    main = None
    priced = [x for x in lines.values() if x["over"] is not None]
    if priced:
        main = min(priced, key=lambda x: (abs(1 / MK.decimal_from_american(x["over"]) - 0.5), x["line"]))
    return {"main_line": main, "n_lines": len(lines), "lines": sorted(lines.values(), key=lambda x: x["line"]),
            "observed_at": observed,
            "unlabelled_pairs": [{"threshold": ths[0] if len(ths) == 1 else None, "thresholds": ths,
                                  "prices": [p["price_american"] for p in ps],
                                  "observation_ids": [p["observation_id"] for p in ps], "note": MK.UNLABELLED_NOTE}
                                 for ps in unl.values()
                                 for ths in [sorted({p["threshold"] for p in ps if p["threshold"] is not None})]]}


def game_markets_data(s, game_id: str, category: str = "popular") -> dict:
    if category not in CAT:
        raise ApiError(422, "invalid_request", f"category must be one of {[c[0] for c in CATEGORIES]}")
    g = s.get(Game, game_id)
    if g is None:
        raise ApiError(404, "not_found", "Game not found.")
    v = View(s, g.game_date)
    sels = [x for x in v.selections() if x.game_id == g.id]
    sel_by: dict[tuple, Selection] = {}
    for x in sels:
        if x.subject_type == "player":
            sel_by.setdefault((x.subject_id, x.market, x.book, x.line, x.side), x)
    obs = [o for o in MK.latest_for_game(s, g.id) if o.player_id is not None and o.stat in M.PLAYER_STATS]
    grouped: dict[tuple, dict[str, list]] = {}
    for o in obs:
        grouped.setdefault((o.player_id, o.stat), {}).setdefault(o.book, []).append(o)
    for x in sels:  # a selection whose quote has no observation row (e.g. owner-entered) still appears
        if x.subject_type == "player" and x.market in MARKET_STAT:
            grouped.setdefault((x.subject_id, MARKET_STAT[x.market]), {})
    counts = {c[0]: 0 for c in CATEGORIES}
    for (_, st) in grouped:
        for cid, _, stats in CATEGORIES:
            if st in stats:
                counts[cid] += 1
    n_game = len([x for x in sels if x.subject_type != "player"])
    counts["game"] = n_game
    out_players: dict[int, dict] = {}
    pids = {pid for pid, _ in grouped}
    players = {p.id: p for p in s.scalars(select(Player).where(Player.id.in_(pids)))} if pids else {}
    lus = lineup_status_map(s, [g.id])
    inj = ingestion.Availability(s, g.game_date).by_player      # the report lines for this game's date
    wanted = CAT[category][2]
    for (pid, st), books in grouped.items():
        if st not in wanted:
            continue
        pl = players.get(pid)
        if pl is None:
            continue
        market = f"player_{st}"
        bv = {b: _book_view(xs) for b, xs in books.items()}
        # main line: the edition's main-line selection (chosen from prices only), else the price closest to even
        main_sel = next((x for x in sorted((x for x in sels if x.subject_type == "player" and x.subject_id == pid
                                            and x.market == market and (x.evidence or {}).get("main_line")),
                                           key=lambda x: (x.side != "over", x.book != "DraftKings", x.id))), None)
        main = None
        if main_sel is not None:
            src = bv.get(main_sel.book, {}).get("lines", [])
            slot = next((ln for ln in src if ln["line"] == main_sel.line), None)
            main = {"threshold": main_sel.line, "book": main_sel.book,
                    "side_prices": {"over": slot["over"] if slot else (main_sel.price_american if main_sel.side == "over" else None),
                                    "under": slot["under"] if slot else (main_sel.price_american if main_sel.side == "under" else None)}}
        else:
            for b in ("DraftKings", "Kalshi", "FanDuel"):
                ml = (bv.get(b) or {}).get("main_line")
                if ml:
                    main = {"threshold": ml["line"], "book": b, "side_prices": {"over": ml["over"], "under": ml["under"]}}
                    break
        sel = None
        if main is not None:
            sel = (sel_by.get((pid, market, main["book"], main["threshold"], "over"))
                   or sel_by.get((pid, market, main["book"], main["threshold"], "under")))
        tid = pl.team_id if pl.team_id in (g.home_team_id, g.away_team_id) else None
        snap = lus.get((g.id, tid))
        role = None
        if snap is not None:
            role = next((("starter" if p_["role"] == "starter" else "bench") for p_ in snap.players
                         if p_["player_id"] == pid and p_["role"] != "unavailable"), None)
        entry = {"market": market, "stat": st, "label": STAT_NAME[st], "short": STAT_LABEL[st], "main_line": main,
                 "books": {b: {"provider_label": MK.PROVIDER_LABEL.get("espn_dk" if b == "DraftKings" else "kalshi" if b == "Kalshi"
                                                                         else "oddsapi", b),
                               "main_line": x["main_line"], "n_lines": x["n_lines"], "observed_at": x["observed_at"],
                               "unlabelled_pairs": x["unlabelled_pairs"]} for b, x in bv.items()},
                 "selection_id": sel.id if sel else None, "model": _model(sel, v.inv_sel)}
        if category == "alternates":
            ladder = []
            for b, x in bv.items():
                for ln in x["lines"]:
                    s_ = sel_by.get((pid, market, b, ln["line"], "over")) or sel_by.get((pid, market, b, ln["line"], "under"))
                    ladder.append({**{k: ln[k] for k in ("line", "threshold", "comparator", "over", "under", "observation_ids")},
                                   "book": b, "selection_id": s_.id if s_ else None, "model": _model(s_, v.inv_sel)})
            entry["ladder"] = sorted(ladder, key=lambda r: (r["line"], r["book"]))
        row = out_players.setdefault(pid, {
            "player_id": pid, "name": pl.name, "team_abbr": v.teams[tid].abbr if tid in v.teams else None,
            "headshot_url": pl.headshot_url, "lineup_status": {"status": snap.status if snap else "unknown", "role": role},
            "injury_status": inj[pid].status if pid in inj else None, "markets": []})
        row["markets"].append(entry)
    order = {st: i for i, st in enumerate(M.PLAYER_STATS)}
    plist = sorted(out_players.values(), key=lambda r: (r["team_abbr"] or "", -len(r["markets"]), r["name"]))
    for r in plist:
        r["markets"].sort(key=lambda m: order.get(m["stat"], 99))
    game_markets = None
    if category == "game":
        game_markets = []
        for x in sorted((x for x in sels if x.subject_type != "player" and (x.evidence or {}).get("main_line")),
                        key=lambda x: (x.market, x.book or "", x.side)):
            game_markets.append({"market": x.market, "side": x.side, "line": x.line, "price_american": x.price_american,
                                 "book": x.book, "label": (x.evidence or {}).get("market_label"), "selection_id": x.id,
                                 "model": _model(x, v.inv_sel)})
    return {"game_id": g.id, "label": v.game_label(g), "status": g.status, "tipoff_utc": g.tipoff_utc, "category": category,
            "categories": [{"id": c, "label": lab, "available": counts[c] > 0, "count": counts[c]} for c, lab, _ in CATEGORIES],
            "players": plist, "game_markets": game_markets, "edition_id": v.game_edition.get(g.id),
            "notes": [NOT_REALTIME,
                      "Model numbers are the latest edition's estimates for that exact line; a market without one shows none.",
                      "DraftKings milestones (N+) are one-sided; there is no under price for them.",
                      "Paper research only; nothing here is a wagering recommendation."]}


@api.get("/parlay/games/{game_id}/markets")
def parlay_game_markets(game_id: str, category: str = "popular"):
    with session_scope() as s:
        return game_markets_data(s, game_id, category)


# ---------------------------------------------------------------- player research
def _stat(stat: str | None) -> str:
    st = stat or "pts"
    if st not in M.PLAYER_STATS:
        raise ApiError(422, "invalid_request", f"stat must be one of {list(M.PLAYER_STATS)}")
    return st


@api.get("/parlay/players/{player_id}/research")
def parlay_player_research(player_id: int, stat: str | None = None):
    st = _stat(stat)
    with session_scope() as s:
        pl = s.get(Player, player_id)
        if pl is None:
            raise ApiError(404, "not_found", "Player not found.")
        today = ingestion.today_et()
        from .db import Team
        teams = {t.id: t for t in s.scalars(select(Team))}
        df = H.player_frame(s, player_id)
        from .providers import season_for_date
        season = season_for_date(today)

        def win(sub, label):
            if not len(sub):
                return {"window": label, "mean": None, "n": 0}
            return {"window": label, "mean": round(float(sub[st].mean()), 2), "n": int(len(sub)),
                    "min": float(sub[st].min()), "max": float(sub[st].max())}
        windows = [win(df.tail(5), "L5"), win(df.tail(10), "L10"), win(df.tail(20), "L20"),
                   win(df[df["season"] == season] if len(df) else df, "season")] if len(df) else \
            [{"window": w, "mean": None, "n": 0} for w in ("L5", "L10", "L20", "season")]
        log = []
        for r in (df.iloc[::-1].head(20).itertuples() if len(df) else []):
            log.append({"game_id": r.game_id, "date": r.date, "opp_abbr": teams[r.opp_team_id].abbr if r.opp_team_id in teams else None,
                        "is_home": bool(r.is_home), "min": r.min, "value": int(getattr(r, st)),
                        "starter": None if r.starter is None or r.starter != r.starter else bool(r.starter)})
        usage = None
        if len(df) and "usage" in df and df["usage"].tail(10).notna().any():
            usage = {"l10_mean": round(float(df["usage"].tail(10).dropna().mean()), 1), "n": int(df["usage"].tail(10).notna().sum())}
        g = s.scalar(select(Game).where(Game.game_date >= today, Game.status.in_(("scheduled", "live")),
                                        (Game.home_team_id == pl.team_id) | (Game.away_team_id == pl.team_id))
                     .order_by(Game.game_date, Game.tipoff_utc).limit(1)) if pl.team_id else None
        minutes = None
        if g is not None:
            try:
                from .minutes import slate_minutes
                mm = slate_minutes(s, g.game_date, player_id=player_id)
                if mm["items"]:
                    it = mm["items"][0]
                    minutes = {k: it.get(k) for k in ("proj_min", "classification", "tier", "l5", "l10") if k in it} | {
                        # minutes rows name the band proj_min_low/high; published under both names
                        "band_low": it.get("proj_min_low"), "band_high": it.get("proj_min_high"),
                        "proj_min_low": it.get("proj_min_low"), "proj_min_high": it.get("proj_min_high"),
                        "model": mm.get("model"), "uncertainty": mm.get("uncertainty")}
            except Exception:
                minutes = None
        inj = ingestion.Availability(s, g.game_date if g is not None else None).by_player.get(player_id)
        lineup = None
        model = None
        sels_out = []
        if g is not None:
            snap = lineup_status_map(s, [g.id]).get((g.id, pl.team_id))
            if snap is not None:
                role = next((p_["role"] for p_ in snap.players if p_["player_id"] == player_id), None)
                lineup = {"status": snap.status, "role": role, "verified_at": snap.verified_at,
                          "note": None if snap.status == "confirmed" else "Projected lineups are not official."}
            pred = s.scalar(select(Prediction).where(Prediction.game_id == g.id, Prediction.subject_type == "player",
                                                     Prediction.subject_id == player_id, Prediction.stat == st)
                            .order_by(Prediction.id.desc()).limit(1))
            if pred is not None:
                mv = s.get(ModelVersion, pred.model_version_id)
                model = {"projection": round(pred.mean, 2), "p10": pred.p10, "p50": pred.p50, "p90": pred.p90,
                         "interval": "80% predictive interval (10th to 90th percentile)", "edition_key": pred.edition_key,
                         "created_at": pred.created_at,
                         "model": {"name": mv.name, "version": mv.version, "status": mv.status} if mv else None,
                         "note": None if mv and mv.status == "production" else
                         "This model family is a candidate (did not pass the promotion gate): research only, cannot qualify."}
            v = View(s, g.game_date)
            for x in v.selections():
                if x.game_id == g.id and x.subject_id == player_id and x.market == f"player_{st}":
                    sels_out.append({"selection_id": x.id, "side": x.side, "line": x.line, "book": x.book,
                                     "price_american": x.price_american, **(_model(x, v.inv_sel) or {"prob": None})})
            sels_out.sort(key=lambda r: (r["line"] or 0, r["book"] or "", r["side"]))
        hist = list(s.scalars(select(MarketObservation).where(MarketObservation.player_id == player_id,
                                                              MarketObservation.stat == st)
                              .order_by(MarketObservation.id.desc()).limit(200)))
        missed = H.missed_games(s, player_id, limit=20)
        return {"player": {"player_id": pl.id, "name": pl.name, "team_abbr": teams[pl.team_id].abbr if pl.team_id in teams else None,
                           "headshot_url": pl.headshot_url, "position": pl.position},
                "stat": st, "label": STAT_NAME[st], "averages": windows,
                "definition": H.DEFINITION, "missed_games": {"n_listed": len(missed), "recent": missed[:5]},
                "game_log": log, "next_game": None if g is None else {"game_id": g.id, "date": g.game_date, "tipoff_utc": g.tipoff_utc},
                "minutes": minutes, "usage": usage,
                "usage_note": None if usage else "No usage rate is held for this player's recent games.",
                "availability": None if inj is None else {"status": inj.status, "detail": inj.detail, "source": inj.provider,
                                                          "source_published_at": inj.source_published_at, "ingested_at": inj.ingested_at},
                "lineup": lineup, "model": model, "selections": sels_out,
                "market_history": [MK.obs_dict(o) for o in hist],
                "notes": [H.CAVEAT, NOT_REALTIME]}


# ---------------------------------------------------------------- compare across books
@api.get("/parlay/compare")
def parlay_compare(game_id: str, stat: str, player_id: int | None = None, history: int = Query(60, ge=0, le=300)):
    history = history if isinstance(history, int) else 60      # also called as a plain function (JARVIS tools)
    with session_scope() as s:
        g = s.get(Game, game_id)
        if g is None:
            raise ApiError(404, "not_found", "Game not found.")
        game_market = stat in ("spread", "total", "moneyline")
        if not game_market:
            _stat(stat)
            if player_id is None:
                raise ApiError(422, "invalid_request", "player_id is required for a player statistic.")
            q = select(MarketObservation).where(MarketObservation.game_id == g.id, MarketObservation.player_id == player_id,
                                                MarketObservation.stat == stat)
        else:
            q = select(MarketObservation).where(MarketObservation.game_id == g.id, MarketObservation.market == stat,
                                                MarketObservation.player_id.is_(None))
        rows = list(s.scalars(q.order_by(MarketObservation.id)))
        prov = {p["name"].split(" (")[0]: p for p in providers_status(s)}
        books = []
        for b in BOOKS:
            xs = [o for o in rows if o.book == b]
            latest: dict[tuple, MarketObservation] = {}
            for o in xs:
                latest[(o.provider_market_id, o.side)] = o
            cur = sorted((o for o in latest.values() if o.status == "open"),
                         key=lambda o: (MK.line_of(o) is None, MK.line_of(o) or 0, o.side))
            missing = []
            p = prov.get(b) or {}
            if not p.get("connected"):
                missing.append(p.get("note") or f"{b}: not connected.")
            elif not xs:
                missing.append(f"No {b} observation stored for this market.")
            if any(o.side == "unlabelled" for o in cur):
                missing.append("Some lines carry no side label; they are not shown as over or under.")
            if b == "DraftKings" and cur and all(o.contract == "milestone" or o.side == "unlabelled" for o in cur):
                missing.append("DraftKings milestones are one-sided (N or more); no under price exists for them.")
            books.append({"book": b, "provider_label": p.get("name", b), "connected": bool(p.get("connected")),
                          "latest": [MK.obs_dict(o) for o in cur],
                          "observed_at": max((o.observed_at for o in xs), default=None),
                          "history": [MK.obs_dict(o) for o in xs[-history:]] if history else [],
                          "threshold_changes": [MK.obs_dict(o) for o in xs if o.change == "threshold"][-50:],
                          "rules_text": sorted({o.rules_text for o in xs if o.rules_text})[:3],
                          "availability": "connected" if p.get("connected") else "not connected",
                          "missing": missing})
        return {"game_id": g.id, "player_id": player_id, "stat": stat, "books": books,
                "combined_quote": None, "combined_quote_label": UNAVAILABLE,
                "notes": [NOT_REALTIME, "Each book's prices are shown separately; no combined or averaged price is computed.",
                          "Prices are what each source listed; GIZER's model never reads them as inputs."]}


# ---------------------------------------------------------------- slip evaluation
class SlipLeg(BaseModel):
    selection_id: int | None = Field(default=None, ge=1)
    market_observation_id: int | None = Field(default=None, ge=1)

    @model_validator(mode="after")
    def _one(self):
        if (self.selection_id is None) == (self.market_observation_id is None):
            raise ValueError("each leg needs exactly one of selection_id or market_observation_id")
        return self


class SlipBody(BaseModel):
    legs: list[SlipLeg] = Field(min_length=1, max_length=6)


def _resolve_observation(s, o: MarketObservation, cache: dict) -> tuple[Selection | None, str | None]:
    if o.side == "unlabelled":
        return None, "This line carries no side label from the source; it cannot be evaluated as over or under."
    if o.interpretation != "normalized":
        return None, f"This listing is not interpreted ({o.interpretation}); it cannot be evaluated."
    if o.stat is None or o.player_id is None:
        return None, "Only player-statistic observations can be matched to an evaluated selection here; use selection_id for game markets."
    side = {"yes": "over", "no": "under"}.get(o.side, o.side)
    line = MK.line_of(o)
    market = f"player_{o.stat}"
    if o.game_id not in cache:
        g = s.get(Game, o.game_id)
        eid = s.scalar(select(func.max(Selection.edition_id)).where(Selection.game_id == o.game_id)) if g else None
        cache[o.game_id] = list(s.scalars(select(Selection).where(Selection.game_id == o.game_id, Selection.edition_id == eid))) if eid else []
    x = next((x for x in cache[o.game_id] if x.market == market and x.subject_id == o.player_id and x.side == side
              and x.line == line and x.book == o.book), None)
    if x is None:
        return None, ("No evaluated selection in the latest edition matches this observation; no model probability is "
                      "computed on the fly.")
    return x, None


def evaluate_slip(s, body: SlipBody) -> dict:
    cache: dict = {}
    legs, sels, reasons = [], [], []
    for i, leg in enumerate(body.legs, 1):
        x, why = None, None
        if leg.selection_id is not None:
            x = s.get(Selection, leg.selection_id)
            if x is None:
                raise ApiError(404, "not_found", f"Leg {i}: selection not found.")
        else:
            o = s.get(MarketObservation, leg.market_observation_id)
            if o is None:
                raise ApiError(404, "not_found", f"Leg {i}: market observation not found.")
            x, why = _resolve_observation(s, o, cache)
        info = {"leg": i, "input": leg.model_dump(exclude_none=True), "resolved": x is not None, "reason": why}
        if x is not None:
            latest = s.scalar(select(func.max(Selection.edition_id)).where(Selection.game_id == x.game_id))
            mv = s.get(ModelVersion, x.model_version_id) if x.model_version_id else None
            ev = x.evidence or {}
            info.update(selection_id=x.id, label=ev.get("market_label"), game_id=x.game_id, game_label=ev.get("game_label"),
                        market=x.market, subject_id=x.subject_id, subject_name=x.subject_name, team_id=x.team_id,
                        side=x.side, line=x.line, book=x.book, price_american=x.price_american, prob=x.prob,
                        prob_low=x.prob_low, prob_high=x.prob_high, classification=x.classification,
                        model_status=mv.status if mv else None, superseded=x.edition_id != latest)
            if x.edition_id != latest:
                info["reason"] = "A later edition has re-evaluated this game; this selection is not the forecast of record."
            if x.prob is None:
                reasons.append(f"Leg {i} has no model probability.")
            elif mv is None or mv.status != "production":
                reasons.append(f"Leg {i}'s model is not a validated production model.")
            elif x.classification not in QUALIFIED:
                reasons.append(f"Leg {i} is classified {x.classification.replace('_', ' ')} by the risk officer; a joint "
                               "estimate is given only when every leg is approved.")
            sels.append(x)
        else:
            reasons.append(f"Leg {i}: {why}")
        legs.append(info)
    if len({x.id for x in sels}) != len(sels):
        raise ApiError(422, "invalid_request", "The same selection appears twice.")
    ev = None
    if sels:
        ev = builder_evaluate(BuilderBody(selection_ids=[x.id for x in sels]))
        if not ev.get("reliable"):
            reasons.append("The dependency model does not apply reliably to these legs (see warnings).")
    dep = {"same_game": [], "same_team": [], "same_player": []}
    for key, fn in (("same_game", lambda x: x.game_id), ("same_team", lambda x: x.team_id),
                    ("same_player", lambda x: x.subject_id if x.subject_type == "player" else None)):
        groups: dict = {}
        for x in sels:
            k = fn(x)
            if k is not None:
                groups.setdefault(k, []).append(x.id)
        dep[key] = [{"key": str(k), "selection_ids": ids} for k, ids in groups.items() if len(ids) > 1]
    joint_ok = not reasons and ev is not None and len(sels) == len(body.legs)
    return {"n_legs": len(body.legs), "legs": legs, "all_resolved": len(sels) == len(body.legs),
            "joint_available": joint_ok,
            "joint_prob": ev["joint_prob"] if joint_ok else None, "joint_low": ev["joint_low"] if joint_ok else None,
            "joint_high": ev["joint_high"] if joint_ok else None,
            "independent_prob": ev["independent_prob"] if joint_ok else None,
            "joint_unavailable_reasons": reasons,
            "structure": ev["structure"] if ev else None, "correlation": ev["correlation"] if ev else None,
            "classification": ev["classification"] if ev else "insufficient_evidence",
            "warnings": ev["warnings"] if ev else [], "shared_dependencies": dep,
            "combined_quote": None, "combined_quote_label": UNAVAILABLE,
            "combined_quote_note": "No verified combined price exists for this slip; leg prices are not multiplied into one.",
            "notes": ["Joint probability comes from the simulation engine with estimated dependence, only when every leg has "
                      "a validated model probability. It is a model estimate, not an observed hit rate.",
                      "Paper research only. Saving a slip does not create a paper ticket."]}


@api.post("/parlay/slip/evaluate")
def parlay_slip_evaluate(body: SlipBody):
    with session_scope() as s:
        return evaluate_slip(s, body)


class SaveSlipBody(SlipBody):
    name: str = Field(min_length=1, max_length=120)


def _slip_dict(x: ParlaySlip) -> dict:
    return {"id": x.id, "name": x.name, "legs": x.legs, "snapshot": x.snapshot, "created_at": x.created_at}


MAX_SLIPS = 200


@api.post("/parlay/slips")
def parlay_slip_save(body: SaveSlipBody, request: Request, p: Principal = Depends(require_owner)):
    with session_scope() as s:
        n = s.scalar(select(func.count()).select_from(ParlaySlip).where(ParlaySlip.owner == p.email, ParlaySlip.deleted_at.is_(None)))
        if (n or 0) >= MAX_SLIPS:
            raise ApiError(409, "not_allowed", f"At most {MAX_SLIPS} saved slips; delete one first.")
        snap = evaluate_slip(s, body)
        import json
        x = ParlaySlip(owner=p.email, name=body.name.strip(), legs=[leg.model_dump(exclude_none=True) for leg in body.legs],
                       snapshot=json.loads(json.dumps(snap, default=str)))
        s.add(x)
        s.flush()
        out = _slip_dict(x)
    audit(p.email, "parlay_slip_saved", {"slip_id": out["id"], "legs": len(body.legs)}, client_ip(request))
    return out


@api.get("/parlay/slips")
def parlay_slip_list(limit: int = Query(50, ge=1, le=200), p: Principal = Depends(current_user)):
    with session_scope() as s:
        rows = list(s.scalars(select(ParlaySlip).where(ParlaySlip.owner == p.email, ParlaySlip.deleted_at.is_(None))
                              .order_by(ParlaySlip.id.desc()).limit(limit)))
        return {"items": [_slip_dict(x) for x in rows], "total": len(rows),
                "note": "Saved slips are research notes. To paper-test one, create a paper ticket from its selections."}


@api.post("/parlay/slips/{slip_id}/delete")
def parlay_slip_delete(slip_id: int, request: Request, p: Principal = Depends(require_owner)):
    with session_scope() as s:
        x = s.get(ParlaySlip, slip_id)
        if x is None or x.owner != p.email or x.deleted_at is not None:
            raise ApiError(404, "not_found", "Slip not found.")
        x.deleted_at = utcnow()
    audit(p.email, "parlay_slip_deleted", {"slip_id": slip_id}, client_ip(request))
    return {"id": slip_id, "deleted": True}


# ---------------------------------------------------------------- The Odds API: on demand only
def _queue_update_edition(d: date_cls) -> bool:
    """New quotes become model-evaluated selections only through an edition (the forecast of record). A fetch gets
    its own `update` edition, keyed by slate date and minute: it used to share the availability watch's ten-minute
    key, so a fetch (which costs credits) made after that bucket's edition had already run was never evaluated."""
    from .jobs import enqueue
    now = utcnow()
    return enqueue("edition", {"kind": "update", "date": d.isoformat()}, f"edition:update:fetch:{d.isoformat()}:{now:%Y%m%dT%H%M}")


@api.post("/parlay/games/{game_id}/odds-api/refresh")
def parlay_odds_api_refresh(game_id: str, request: Request, p: Principal = Depends(require_owner)):
    """Owner-triggered, one game, within the monthly free-tier credit cap. Never scheduled."""
    out = ingestion.fetch_oddsapi_game(game_id)
    if out.get("available") and out.get("odds_rows_appended"):
        with session_scope() as s:
            g = s.get(Game, game_id)
            gd = g.game_date if g else None
        out["edition_queued"] = _queue_update_edition(gd) if gd else False
    audit(p.email, "odds_api_refresh", {"game_id": game_id, "available": out.get("available"),
                                        "reason": out.get("reason")}, client_ip(request))
    return out


class RefreshAllBody(BaseModel):
    date: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")


@api.post("/parlay/odds-api/refresh-all")
def parlay_odds_api_refresh_all(body: RefreshAllBody, request: Request, p: Principal = Depends(require_owner)):
    """Owner-triggered: every game of the date that has not started, one request each. Refuses before spending any
    credit when the month's remaining credits do not cover all of them. Never scheduled."""
    from .credentials import odds_api_configured
    from .providers import PROP_MARKETS, OddsApiProvider
    d = _date(body.date)
    if not odds_api_configured():
        return {"available": False, "reason": "The Odds API is not configured (no key).", "games": []}
    now = utcnow()
    with session_scope() as s:
        v = View(s, d)
        todo = [(g.id, v.game_label(g)) for g in v.games if g.status == "scheduled" and (g.tipoff_utc is None or g.tipoff_utc > now)]
    per = len(PROP_MARKETS)
    remaining = cfg.odds_api_monthly_quota - OddsApiProvider().month_usage()
    if not todo:
        return {"available": False, "reason": "No game on this date is still before tip-off.", "games": [],
                "credits_remaining": remaining}
    if remaining < per * len(todo):
        return {"available": False, "games": [], "credits_remaining": remaining, "credits_needed": per * len(todo),
                "reason": f"Monthly credit budget insufficient: {remaining} remaining, {per * len(todo)} needed "
                          f"for {len(todo)} games. Fetch single games instead."}
    games, rows = [], 0
    for gid, label in todo:
        r = ingestion.fetch_oddsapi_game(gid)
        rows += int(r.get("odds_rows_appended") or 0)
        games.append({"game_id": gid, "label": label, "available": bool(r.get("available")), "reason": r.get("reason"),
                      "odds_rows_appended": r.get("odds_rows_appended"), "observations": r.get("observations")})
    queued = _queue_update_edition(d) if rows else False
    ok = sum(1 for g in games if g["available"])
    audit(p.email, "odds_api_refresh_all", {"date": d.isoformat(), "games": len(games), "ok": ok}, client_ip(request))
    return {"available": ok > 0, "reason": None if ok else "No game could be fetched (see each game).", "games": games,
            "games_fetched": ok, "odds_rows_appended": rows, "credits_estimated": per * ok,
            "credits_remaining": max(0, remaining - per * ok), "edition_queued": queued,
            "note": ("New lines get a model estimate when the queued update edition is published (usually a few "
                     "minutes). Fetched on demand; not real-time." if rows and queued else
                     "New lines were stored; an update edition for this minute was already queued and will evaluate "
                     "them. Fetched on demand; not real-time." if rows else
                     "No new or changed quotes were stored.")}


# ---------------------------------------------------------------- ticket builder (read-only)
TICKET_STATS = ("pts", "reb", "ast", "fg3m", "pra", "pr", "pa", "ra")
USAGE_GAIN_STATS = ("pts", "fg3m", "pra", "pr", "pa")   # unders on these are skipped when a key teammate is out
TICKET_MIN_PRICE = -1000        # a leg priced beyond this adds almost nothing and many books will not take it
KEY_PLAYER_MINUTES = 25.0       # an absent player who averaged this many minutes (last 10) changes teammates' roles
KEY_PLAYER_RECENT_DAYS = 10     # ...and whose last appearance was within this many days
# Owner decision D-052 (1), audit B1: a ticket leg must be a record the risk officer approved (QUALIFIED). Everything
# else (rejected, watchlist, stale, insufficient evidence, invalidated) is counted under `excluded`, never offered.
SIT_OUT = ("out", "doubtful", "questionable", "game_time_decision", "unknown")
# Owner decision D-053 (2026-12-11), after the 2026-12-10 slate: four defaults, each of which can be changed per request.
TICKET_MAX_MARGIN = 10.0        # skip a game the team model projects to be decided by this many points or more
TICKET_PLAYER_CAP = 2           # a player already on this many of the day's saved or logged slips is skipped
RETURN_WINDOW, RETURN_MIN_PLAYED = 5, 3   # played fewer than 3 of the team's last 5 games = just back from an absence


class TicketBody(BaseModel):
    date: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    legs: int = Field(default=4, ge=2, le=15)
    min_prob: float = Field(default=0.8, ge=0.5, le=0.95)
    book: str = Field(default="any", pattern=r"^(any|Kalshi|DraftKings|FanDuel)$")
    max_per_game: int = Field(default=1, ge=1, le=6)
    stats: list[str] | None = Field(default=None, max_length=8)
    prefer: str = Field(default="value", pattern=r"^(value|chance)$")
    min_usage: float | None = Field(default=20, ge=0, le=45)
    min_minutes: float | None = Field(default=25, ge=0, le=42)
    sides: str = Field(default="over", pattern=r"^(over|any)$")
    max_expected_margin: float | None = Field(default=TICKET_MAX_MARGIN, ge=3, le=30)
    max_slips_per_player: int | None = Field(default=TICKET_PLAYER_CAP, ge=1, le=10)
    skip_returning: bool = True
    exclude_player_ids: list[int] = Field(default_factory=list, max_length=80)
    screen: str | None = Field(default=None, pattern=r"^dvp_usage$")    # D-054: only the DvP + usage screen's targets

    @model_validator(mode="after")
    def _stats(self):
        if self.stats is not None and (not self.stats or any(x not in TICKET_STATS for x in self.stats)):
            raise ValueError(f"stats must be chosen from {', '.join(TICKET_STATS)}")
        return self


def player_slip_counts(s, game_ids: set[str]) -> dict[int, int]:
    """How many of the saved research slips and the owner's logged slips already carry each player in these games.
    One slip counts a player once."""
    from .db import OwnerSlip
    n: dict[int, int] = {}
    for sl in s.scalars(select(ParlaySlip).where(ParlaySlip.deleted_at.is_(None)).order_by(ParlaySlip.id.desc()).limit(400)):
        legs = (sl.snapshot or {}).get("legs") or []
        for pid in {int(leg["subject_id"]) for leg in legs if isinstance(leg, dict) and leg.get("game_id") in game_ids
                    and leg.get("subject_id") is not None and leg.get("market", "").startswith("player_")}:
            n[pid] = n.get(pid, 0) + 1
    for sl in s.scalars(select(OwnerSlip).order_by(OwnerSlip.id.desc()).limit(400)):
        for pid in {int(leg["player_id"]) for leg in (sl.legs or []) if isinstance(leg, dict) and leg.get("game_id") in game_ids
                    and leg.get("player_id") is not None}:
            n[pid] = n.get(pid, 0) + 1
    return n


def returning_players(s, d, player_team: dict[int, int]) -> set[int]:
    """Players (id -> team id) who appeared in fewer than RETURN_MIN_PLAYED of their team's last RETURN_WINDOW
    completed games before `d`: back from an absence, so recent minutes and role are not yet known. A team with fewer
    than RETURN_WINDOW completed games is not judged."""
    from .db import PlayerBox
    out: set[int] = set()
    for tid in {t for t in player_team.values() if t}:
        gids = list(s.scalars(select(Game.id).where(Game.status == "final", Game.game_date < d,
                                                    (Game.home_team_id == tid) | (Game.away_team_id == tid))
                              .order_by(Game.game_date.desc(), Game.id.desc()).limit(RETURN_WINDOW)))
        if len(gids) < RETURN_WINDOW:
            continue
        mine = {pid for pid, t in player_team.items() if t == tid}
        played = dict(s.execute(select(PlayerBox.player_id, func.count()).where(
            PlayerBox.game_id.in_(gids), PlayerBox.team_id == tid, PlayerBox.minutes > 0,
            PlayerBox.player_id.in_(mine)).group_by(PlayerBox.player_id)).all())
        out |= {pid for pid in mine if played.get(pid, 0) < RETURN_MIN_PLAYED}
    return out


def build_ticket(s, body: TicketBody) -> dict:
    """Choose legs for a research ticket from the latest edition's evaluated selections, applying the owner's written
    rules. Reads stored records only: it never computes a probability, calls a provider or writes anything. When the
    injury report is stale it abstains (availability cannot be checked)."""
    from .api import injury_refresh_status
    from .db import PlayerBox
    from .research import is_thin_leg
    d = _date(body.date)
    v = View(s, d)
    now = utcnow()
    stats = tuple(body.stats or TICKET_STATS)
    rules = ["Approved by the risk officer in the latest edition (standard or high confidence)",
             f"Model estimate of at least {body.min_prob:.0%} for the exact line and book shown",
             "One leg per player", f"At most {body.max_per_game} per game", "Only games that have not started",
             "No player listed out, doubtful, questionable or day-to-day, and no team whose injury report is "
             "not submitted or not readable",
             "No over on 1+ steals or 1+ threes (thin legs)",
             f"No leg priced beyond {TICKET_MIN_PRICE}",
             "No under on points, threes or points combinations for a player whose key teammate was ruled out recently"]
    if body.min_usage is not None:
        rules.append(f"Usage of at least {body.min_usage:g}% over the last 10 games")
    if body.min_minutes is not None:
        rules.append(f"At least {body.min_minutes:g} projected minutes")
    if body.sides == "over":
        rules.append("Overs only")
    if body.max_expected_margin is not None:
        rules.append(f"No game the team model projects to be decided by {body.max_expected_margin:g} points or more")
    if body.max_slips_per_player is not None:
        rules.append(f"No player already on {body.max_slips_per_player} or more of the day's saved or logged slips")
    if body.skip_returning:
        rules.append(f"No player who appeared in fewer than {RETURN_MIN_PLAYED} of his team's last {RETURN_WINDOW} games")
    if body.screen == "dvp_usage":
        rules.append("Only the DvP + usage screen's target markets (usage of at least 25% and a soft opponent for the "
                     "player's listed position group; see docs/research/DVP-USAGE-SCREEN.md)")
    base = {"date": d.isoformat(), "request": body.model_dump(), "rules": rules, "legs": [], "by_game": [], "games": [],
            "requested": body.legs, "found": 0, "short_by": body.legs, "excluded": {}, "key_players_out": [],
            "joint": None, "combined_quote": None, "combined_quote_label": UNAVAILABLE,
            "edition": edition_ref(v.latest) if v.latest else None,
            "notes": ["Legs are evaluated research records, not betting advice; no outcome is certain.",
                      "Each leg shows the price's own chance (its break-even, including the book's margin) beside the "
                      "model's. On approved lines the price has been the better forecast so far; a large gap is more "
                      "often model error than value.",
                      "No combined price is shown: leg prices are never multiplied into one, and books price same-game "
                      "legs together.", NOT_REALTIME]}
    ir = injury_refresh_status(s)
    base["injury_report"] = {"latest_snapshot_at": ir["latest_snapshot_at"], "age_hours": ir["age_hours"], "fresh": ir["fresh"]}
    if v.latest is None:
        return {**base, "available": False, "reason": "No research edition has been published for this date."}
    if not ir["fresh"]:
        return {**base, "available": False,
                "reason": "The injury report is stale, so availability cannot be checked. No ticket is built until it refreshes."}
    open_games = {g.id: g for g in v.games if g.status == "scheduled" and (g.tipoff_utc is None or g.tipoff_utc > now)}
    if not open_games:
        return {**base, "available": False, "reason": "Every game on this date has started or finished."}
    avail = ingestion.Availability(s, d)                # the report lines that apply to games on this date
    inj = avail.by_player
    team_ids = {t for g in open_games.values() for t in (g.home_team_id, g.away_team_id)}
    out_ids = [pid for pid, i in inj.items() if ingestion.availability_class(i.status) == "out" and i.team_id in team_ids]
    key_out: dict[int, list[str]] = {}
    for pid in out_ids:
        rows = s.execute(select(PlayerBox.minutes, PlayerBox.game_date).where(PlayerBox.player_id == pid, PlayerBox.minutes > 0)
                         .order_by(PlayerBox.game_date.desc()).limit(10)).all()
        mins = [r[0] for r in rows]
        # Only a recent absence changes roles: after KEY_PLAYER_RECENT_DAYS the teammates' own recent games already
        # reflect it, so it is neither a reason to skip an under nor a note on an over.
        recent = bool(rows) and (d - rows[0][1]).days <= KEY_PLAYER_RECENT_DAYS
        if recent and len(mins) >= 5 and sum(mins) / len(mins) >= KEY_PLAYER_MINUTES:
            key_out.setdefault(inj[pid].team_id, []).append(inj[pid].player_name)
    base["key_players_out"] = [{"team_abbr": v.teams[t].abbr if t in v.teams else None, "players": names}
                               for t, names in key_out.items()]
    # D-053: expected margin per game (stored team-model projection; a game without one is not judged and is listed)
    margins: dict[str, float | None] = {}
    for gid in open_games:
        pm = s.scalar(select(Prediction).where(Prediction.game_id == gid, Prediction.subject_type == "game",
                                               Prediction.stat == "margin").order_by(Prediction.id.desc()).limit(1))
        margins[gid] = None if pm is None or pm.mean is None else float(pm.mean)
    lopsided = {gid for gid, m in margins.items() if body.max_expected_margin is not None and m is not None
                and abs(m) >= body.max_expected_margin}
    base["games"] = [{"game_id": gid, "game_label": v.game_label(g), "projected_margin_home": None if margins[gid] is None
                      else round(margins[gid], 1), "skipped_as_lopsided": gid in lopsided} for gid, g in open_games.items()]
    slip_n = player_slip_counts(s, set(open_games)) if body.max_slips_per_player is not None else {}
    barred = set(body.exclude_player_ids)
    pool = {x.subject_id: x.team_id for x in v.selections() if x.subject_type == "player" and x.game_id in open_games
            and x.subject_id and x.classification in QUALIFIED}
    returning = returning_players(s, d, pool) if body.skip_returning else set()
    screen_tg: dict[tuple[int, str], str] = {}
    if body.screen == "dvp_usage":
        from . import dvp
        screen_tg = dvp.targets(dvp.screen(s, d))
    excl: dict[str, int] = {}

    def drop(why: str):
        excl[why] = excl.get(why, 0) + 1

    # An invalidation names the selection id of the edition it happened in; the same record (same key) in a later
    # edition stays invalidated here even if that edition's row was written before the event.
    inv_keys = {x.key for x in v.selections() if x.id in v.inv_sel}
    if v.inv_sel:
        inv_keys |= set(s.scalars(select(Selection.key).where(Selection.id.in_(list(v.inv_sel)))))
    cands, book_seen = [], False
    for x in v.selections():
        if x.subject_type != "player" or x.game_id not in open_games or x.market.removeprefix("player_") not in stats:
            continue
        if body.book != "any" and x.book != body.book:
            continue
        book_seen = True
        cls = "invalidated" if (x.id in v.inv_sel or x.key in inv_keys) else x.classification
        m = v.models.get(x.model_version_id)
        ctx = (x.evidence or {}).get("context") or {}
        stat = x.market.removeprefix("player_")
        if x.prob is None or m is None or m.status != "production":
            drop("no validated model estimate")
        elif cls not in QUALIFIED:
            drop(f"not approved by the risk officer ({cls.replace('_', ' ')})")
        elif body.sides == "over" and x.side != "over":
            drop("not an over")
        elif x.game_id in lopsided:
            drop("game projected to be lopsided")
        elif x.subject_id in barred:
            drop("player excluded in the request")
        elif body.max_slips_per_player is not None and slip_n.get(x.subject_id, 0) >= body.max_slips_per_player:
            drop("player already on the day's slips")
        elif x.subject_id in returning:
            drop("player back from an absence")
        elif body.screen and (x.subject_id, stat) not in screen_tg:
            drop("not a DvP + usage screen target")
        elif avail.held(x.team_id):
            drop("team's injury report not submitted or not readable")
        elif x.prob < body.min_prob:
            drop("model estimate below the minimum")
        elif is_thin_leg(x):
            drop("thin leg (1+ steals or 1+ threes)")
        elif x.price_american is None or x.price_american < TICKET_MIN_PRICE:
            drop(f"priced beyond {TICKET_MIN_PRICE}")
        elif avail.status(x.subject_id, x.team_id)["class"] in SIT_OUT:
            drop("player on the injury report")
        elif x.side == "under" and stat in USAGE_GAIN_STATS and key_out.get(x.team_id):
            drop("under on a player whose key teammate was ruled out recently")
        elif body.min_usage is not None and (ctx.get("usage_l10") is None or (ctx.get("usage_n") or 0) < 5
                                             or ctx["usage_l10"] < body.min_usage):
            drop("usage below the minimum or not measured")
        elif body.min_minutes is not None and (ctx.get("proj_min") is None or ctx["proj_min"] < body.min_minutes):
            drop("projected minutes below the minimum")
        else:
            cands.append(x)
    base["excluded"] = dict(sorted(excl.items(), key=lambda kv: -kv[1]))
    if not book_seen:
        why = (f"The latest edition has no evaluated {body.book} lines for games that have not started. Fetch "
               f"{body.book} prices, then wait for the update edition." if body.book != "any"
               else "The latest edition has no evaluated player lines for games that have not started.")
        return {**base, "available": False, "reason": why}

    def rank(x):
        edge = (x.prob - x.breakeven) if x.breakeven is not None else -1.0
        return (-(x.prob), -edge) if body.prefer == "chance" else (edge < 0, -edge, -x.prob)

    per_game: dict[str, list] = {}
    best_by_player: dict[int, Selection] = {}
    for x in sorted(cands, key=rank):
        best_by_player.setdefault(x.subject_id, x)          # one leg per player: the best-ranked one
    for x in sorted(best_by_player.values(), key=rank):
        per_game.setdefault(x.game_id, []).append(x)
    order = [g.id for g in v.games if g.id in per_game]
    chosen: list[Selection] = []
    for rnd in range(body.max_per_game):                    # round-robin so the ticket spreads across games
        for gid in order:
            if len(chosen) < body.legs and rnd < len(per_game[gid]):
                chosen.append(per_game[gid][rnd])
    chosen.sort(key=lambda x: (order.index(x.game_id), -x.prob))
    legs = []
    for i, x in enumerate(chosen, 1):
        ctx = (x.evidence or {}).get("context") or {}
        t = v.teams.get(x.team_id)
        helped = [n for n in key_out.get(x.team_id, [])] if x.side == "over" else []
        legs.append({"leg": i, "selection_id": x.id, "game_id": x.game_id, "game_label": v.game_label(open_games[x.game_id]),
                     "tipoff_utc": open_games[x.game_id].tipoff_utc, "player_id": x.subject_id, "player_name": x.subject_name,
                     "team_abbr": t.abbr if t else None, "headshot_url": v.headshot(x.subject_id),
                     "market": x.market, "stat": x.market.removeprefix("player_"), "side": x.side, "line": x.line,
                     "book": x.book, "price_american": x.price_american, "prob": x.prob, "prob_low": x.prob_low,
                     "prob_high": x.prob_high, "breakeven": x.breakeven,
                     # D-055 reference only, never a model input: the price's own chance (its break-even, book margin
                     # included) and how far the model sits above it. On approved lines the price has been the better
                     # forecast (docs/research/EXPERIMENT-RECALIBRATION.md).
                     "price_chance": x.breakeven,
                     "model_minus_price": None if x.breakeven is None else round(x.prob - x.breakeven, 4),
                     "projection": x.projection,
                     "classification": x.classification, "usage_l10": ctx.get("usage_l10"), "proj_min": ctx.get("proj_min"),
                     "main_line": bool((x.evidence or {}).get("main_line")),
                     "on_slips_today": slip_n.get(x.subject_id, 0),
                     "screen_tier": screen_tg.get((x.subject_id, x.market.removeprefix("player_"))),
                     "note": f"Teammate recently ruled out: {', '.join(helped)}" if helped else None})
    by_game = [{"game_id": gid, "game_label": v.game_label(open_games[gid]), "tipoff_utc": open_games[gid].tipoff_utc,
                "legs": [leg["leg"] for leg in legs if leg["game_id"] == gid]} for gid in order
               if any(leg["game_id"] == gid for leg in legs)]
    joint = None
    if 2 <= len(chosen) <= 6:
        ev = builder_evaluate(BuilderBody(selection_ids=[x.id for x in chosen]))
        if ev.get("reliable") and ev.get("joint_prob") is not None and all(x.classification in QUALIFIED for x in chosen):
            joint = {"available": True, "joint_prob": ev["joint_prob"], "joint_low": ev["joint_low"],
                     "joint_high": ev["joint_high"], "independent_prob": ev["independent_prob"], "reason": None}
        else:
            joint = {"available": False, "reason": "The dependency model does not apply reliably to these legs."}
    elif len(chosen) > 6:
        joint = {"available": False, "reason": "The simulation engine evaluates up to 6 legs; no joint estimate for a longer ticket."}
    reason = None
    if len(chosen) < body.legs:
        reason = (f"Only {len(chosen)} of {body.legs} legs meet every rule. Lower the minimum chance, allow more legs "
                  "per game, or relax the usage, minutes, margin or overs-only rule." if chosen else
                  "No approved leg meets every rule. See what was excluded and why.")
    return {**base, "available": bool(chosen), "reason": reason, "legs": legs, "by_game": by_game, "found": len(chosen),
            "short_by": body.legs - len(chosen), "joint": joint}


@api.post("/parlay/ticket/build")
def parlay_ticket_build(body: TicketBody, p: Principal = Depends(current_user)):
    """Read-only (POST only because it takes a body): writes nothing, calls no provider."""
    with session_scope() as s:
        s.execute(text("SET TRANSACTION READ ONLY"))
        return build_ticket(s, body)


@api.get("/edge-report")
def edge_report_view(start: str | None = None, end: str | None = None, days: int = Query(30, ge=1, le=366)):
    """Ultimate Edge M1 (D-055): pregame research against results and prices, from stored edge_reports rows only."""
    from . import edge_report
    days = days if isinstance(days, int) else 30
    with session_scope() as s:
        s.execute(text("SET TRANSACTION READ ONLY"))
        return edge_report.report(s, _date(start) if start else None, _date(end) if end else None, days)


@api.get("/parlay/screener/dvp-usage")
def parlay_screener_dvp_usage(date: str | None = None):
    """D-054: the owner's DvP + usage screen for a date (stored records only; no probability, price or stake)."""
    from . import dvp
    d = _date(date)
    with session_scope() as s:
        s.execute(text("SET TRANSACTION READ ONLY"))
        return dvp.screen(s, d)


# ---------------------------------------------------------------- scanners
@api.get("/scanners")
def scanners_list():
    with session_scope() as s:
        return {"items": SC.scanner_list(s),
                "notes": ["Scanners read stored research only and never call a provider.",
                          "Validation can only demote a record; nothing is ever promoted by a scanner."]}


@api.get("/scanners/{scanner_id}/results")
def scanner_results(scanner_id: str, date: str | None = None, limit: int = Query(500, ge=1, le=2000)):
    if scanner_id not in SC.BY_ID:
        raise ApiError(404, "not_found", "Scanner not found.")
    limit = limit if isinstance(limit, int) else 500
    d = _date(date)
    with session_scope() as s:
        return SC.results(s, scanner_id, d, limit)


__all__ = ["parlay_slate", "game_markets_data", "evaluate_slip", "date_cls", "timedelta", "QUALIFIED"]
