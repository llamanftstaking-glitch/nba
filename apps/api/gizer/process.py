"""Owner process checks (0.10.0, D-044) and the owner's real-slip log.

The owner has a written process for building a slip (player props and moneylines). `process_check` runs that process
against stored data and reports each step as pass / flag / fail / not_available / not_supported / info, with the numbers
behind it. Rules kept here, not only in documentation (docs/research/PROCESS-CHECKS.md):

* Read-only. The check runs in a READ ONLY database transaction: it cannot write anything, by construction.
* A check never computes or changes a probability. Model numbers come only from stored Selection rows (the registered,
  validated models' output); a leg without one shows "not available" for every model-based step.
* Missing data is "not_available" with the reason; nothing passes silently.
* Historical counts are descriptive (appearances only, n shown); a hit rate is never presented as a probability.
* Nothing here places, sizes or recommends a wager. Stake and bankroll are compared with the owner's own 1-3% rule
  only when the owner typed both; they are never stored by the check.
* Live / halftime moneylines are not supported (GIZER LIVE gives no in-game probability or live wagering guidance).

The owner slip log (`owner_slips`, `owner_slip_results`) is append-only: the owner's own record of slips placed
elsewhere, graded from final box scores with the paper ledger's grading rules, summarised in batches of 20, and never
mixed into model performance statistics.
"""
from __future__ import annotations

from datetime import date, timedelta
from types import SimpleNamespace as NS

import pandas as pd
from sqlalchemy import func, select, text

from . import history as H
from . import markets as MK
from .db import (Game, KalshiMarket, KalshiSnapshot, MarketObservation, ModelEvaluation, ModelVersion, OddsSnapshot,
                 OwnerSlip, OwnerSlipResult, ParlaySlip, Player, PlayerBox, Prediction, Selection, Team, utcnow)
from .ingestion import Availability
from .lineups import lineup_status_map
from .modeling import COMBO_STATS
from .providers import season_for_date
from .research import (MARKET_STAT, RISK_POLICY, STAT_LABEL, is_backed, is_thin_leg, slip_tiers)

STATUSES = ("pass", "flag", "fail", "not_available", "not_supported", "info")
GAME_MARKETS = ("moneyline", "spread", "total")
# Documented thresholds (docs/research/PROCESS-CHECKS.md). Changing one is a documented change, not a tuning knob.
TH = {
    "l20_window": 20, "l20_min_n": 10,               # step 2: hit rate over the last 20 appearances, at least 10 needed
    "venue_min_n": 5, "venue_gap": 0.10,             # step 3: venue sample and the hit-rate gap that flags
    "rank_min_games": 10, "leader_rank": 5,          # step 4: league rank among players with 10+ games; top 5 = leader
    "top_defence_rank": 10, "def_min_games": 5,      # step 5: top-10 defence flags scoring/assist overs
    "defence_stats": ("pts", "ast", "pa", "pra"),
    "low_minutes": 20.0,                             # step 6: minutes band low end below this flags
    "blowout_margin": 10.0,                          # step 7: team projected to lose by this many or more
    "form_games": 10, "key_players": 3,              # step 8: last 10 games, top-3 minutes players
    "hot_wins": 7, "cold_wins": 3,                   # moneyline 3-5: hot = 7+ wins in last 10, cold = 3 or fewer
    "coin_flip": (0.45, 0.55),                       # moneyline 5: model probability inside this band = could go either way
    "thin_book_size": 100, "wide_spread": 0.05,      # step 11/12: contracts at the best ask, ask - bid spread (USD)
    "max_legs": 8,                                   # step 12/13: no 9+ leg slips
    "stake_pct": (0.01, 0.03),                       # step 16: owner's 1-3% of bankroll rule (recorded only)
    "summary_batch": 20,                             # step 17: judge in batches of 20+
}
KALSHI_FEE_NOTE = ("Estimated Kalshi trading fee 0.07 x price x (1 - price) per contract (docs/data/KALSHI.md); the exact "
                   "fee schedule per series was not verified.")


def _r(x, n=1):
    return None if x is None or (isinstance(x, float) and pd.isna(x)) else round(float(x), n)


def _pct(x):
    return None if x is None else f"{100 * x:.0f}%"


def check(step: int, name: str, status: str, detail: str, data: dict | None = None) -> dict:
    assert status in STATUSES
    return {"step": step, "name": name, "status": status, "detail": detail, "data": data or {}}


# ---------------------------------------------------------------- context
class Ctx:
    """Per-request lookups, all read from stored data."""

    def __init__(self, s):
        self.s = s
        self.teams = {t.id: t for t in s.scalars(select(Team))}
        self.avail = Availability(s, max_age_hours=RISK_POLICY["max_injury_age_hours"])
        self.injuries = self.avail.rows
        self.injury_at = self.avail.at
        self.inj = self.avail.by_player
        self._frames: dict = {}
        self._season_box: dict = {}
        self._defence: dict = {}
        self._form: dict = {}
        self._games: dict = {}
        self._lineups: dict = {}
        self._latest_edition: dict = {}

    def game(self, gid):
        if gid not in self._games:
            self._games[gid] = self.s.get(Game, gid)
        return self._games[gid]

    def abbr(self, tid):
        t = self.teams.get(tid)
        return t.abbr if t else str(tid)

    def frame(self, pid: int, d: date) -> pd.DataFrame:
        k = (pid, d)
        if k not in self._frames:
            self._frames[k] = H.player_frame(self.s, pid, before=d)
        return self._frames[k]

    def season_box(self, season: str, d: date) -> pd.DataFrame:
        """Every appearance in a season before d (one query per request), with combination stats."""
        k = (season, d)
        if k not in self._season_box:
            rows = self.s.execute(select(PlayerBox.player_id, PlayerBox.team_id, PlayerBox.opp_team_id, PlayerBox.game_id,
                                         PlayerBox.minutes, PlayerBox.pts, PlayerBox.reb, PlayerBox.ast, PlayerBox.fg3m,
                                         PlayerBox.stl, PlayerBox.blk, PlayerBox.tov)
                                  .where(PlayerBox.season == season, PlayerBox.game_date < d)).all()
            df = pd.DataFrame(rows, columns=["player_id", "team_id", "opp_team_id", "game_id", "min", "pts", "reb", "ast",
                                             "fg3m", "stl", "blk", "tov"])
            for c, parts in COMBO_STATS.items():
                df[c] = sum(df[p] for p in parts) if not df.empty else []
            self._season_box[k] = df
        return self._season_box[k]

    def lineup(self, gid, tid):
        if gid not in self._lineups:
            self._lineups[gid] = lineup_status_map(self.s, [gid])
        return self._lineups[gid].get((gid, tid))

    def latest_edition(self, gid):
        if gid not in self._latest_edition:
            self._latest_edition[gid] = self.s.scalar(select(func.max(Selection.edition_id)).where(Selection.game_id == gid))
        return self._latest_edition[gid]

    # ---- team defence (step 5)
    def defence(self, season: str, d: date, stat: str) -> dict:
        k = (season, d)
        if k not in self._defence:
            games = list(self.s.scalars(select(Game).where(Game.season == season, Game.status == "final", Game.game_date < d)))
            acc: dict[int, list] = {}
            for g in games:
                for tid, opp_pts, own_poss in ((g.home_team_id, g.away_points, g.home_poss), (g.away_team_id, g.home_points, g.away_poss)):
                    if opp_pts is not None and own_poss:
                        acc.setdefault(tid, []).append((own_poss, opp_pts))
            drtg = {t: 100 * sum(p for _, p in v) / sum(q for q, _ in v) for t, v in acc.items() if len(v) >= TH["def_min_games"]}
            self._defence[k] = {"drtg": drtg, "n": {t: len(v) for t, v in acc.items()}}
        base = self._defence[k]
        box = self.season_box(season, d)
        allowed = None
        if not box.empty:
            per = box.groupby(["opp_team_id", "game_id"])[stat].sum().reset_index()
            cnt = per.groupby("opp_team_id")["game_id"].nunique()
            allowed = per.groupby("opp_team_id")[stat].mean()[cnt >= TH["def_min_games"]]
        return {"drtg": base["drtg"], "n": base["n"], "allowed": allowed}

    # ---- team form (step 8, moneyline 3-8)
    def form(self, tid: int, d: date) -> dict:
        k = (tid, d)
        if k in self._form:
            return self._form[k]
        season = season_for_date(d)
        games = list(self.s.scalars(select(Game).where(
            Game.season == season, Game.status == "final", Game.game_date < d, Game.home_points.is_not(None),
            (Game.home_team_id == tid) | (Game.away_team_id == tid)).order_by(Game.game_date, Game.id)))
        mins = self.s.execute(select(PlayerBox.player_id, func.sum(PlayerBox.minutes)).where(
            PlayerBox.team_id == tid, PlayerBox.season == season, PlayerBox.game_date < d)
            .group_by(PlayerBox.player_id).order_by(func.sum(PlayerBox.minutes).desc()).limit(TH["key_players"])).all()
        key = [int(p) for p, _ in mins]
        names = {p.id: p.name for p in self.s.scalars(select(Player).where(Player.id.in_(key)))} if key else {}

        def won(g):
            mine, theirs = (g.home_points, g.away_points) if g.home_team_id == tid else (g.away_points, g.home_points)
            return mine > theirs
        last = games[-TH["form_games"]:]
        played = {}
        if last and key:
            for gid, pid in self.s.execute(select(PlayerBox.game_id, PlayerBox.player_id).where(
                    PlayerBox.game_id.in_([g.id for g in last]), PlayerBox.player_id.in_(key))).all():
                played.setdefault(gid, set()).add(int(pid))
        full = [g for g in last if len(key) == TH["key_players"] and played.get(g.id, set()) >= set(key)]
        streak = None
        if games:
            w0, n = won(games[-1]), 0
            for g in reversed(games):
                if won(g) != w0:
                    break
                n += 1
            streak = f"{'W' if w0 else 'L'}{n}"
        home = [g for g in games if g.home_team_id == tid]
        away = [g for g in games if g.away_team_id == tid]
        rec = lambda xs: {"wins": sum(won(g) for g in xs), "losses": sum(not won(g) for g in xs), "games": len(xs)}  # noqa: E731
        out = {"team_id": tid, "team": self.abbr(tid), "season": season, "season_record": rec(games), "last10": rec(last),
               "last10_full_strength": rec(full), "streak": streak, "home_record": rec(home), "away_record": rec(away),
               "key_players": [{"player_id": p, "name": names.get(p, str(p)),
                                "injury_status": self.inj[p].status if p in self.inj else None} for p in key]}
        self._form[k] = out
        return out


def _fmt_rec(r: dict) -> str:
    return f"{r['wins']}-{r['losses']}"


# ---------------------------------------------------------------- legs
def _obs_side(o: MarketObservation) -> str:
    return {"yes": "over", "no": "under"}.get(o.side, o.side)


def resolve_leg(cx: Ctx, i: int, leg) -> dict:
    """A leg descriptor from a selection id or a market observation id. Raises LookupError when the id does not exist."""
    s = cx.s
    sel_id = getattr(leg, "selection_id", None) if not isinstance(leg, dict) else leg.get("selection_id")
    obs_id = getattr(leg, "market_observation_id", None) if not isinstance(leg, dict) else leg.get("market_observation_id")
    d = {"leg_id": i, "selection_id": None, "market_observation_id": obs_id, "selection": None, "observation": None,
         "model_note": None}
    if sel_id is not None:
        x = s.get(Selection, sel_id)
        if x is None:
            raise LookupError(f"Leg {i}: selection not found.")
        ev = x.evidence or {}
        d.update(selection=x, selection_id=x.id, label=ev.get("market_label") or x.subject_name, game_id=x.game_id,
                 market=x.market, side=x.side, line=x.line, book=x.book, price_american=x.price_american,
                 player_id=x.subject_id if x.subject_type == "player" else None,
                 team_id=x.team_id if x.subject_type in ("player", "team") else None)
        if x.edition_id != cx.latest_edition(x.game_id):
            d["model_note"] = "A later edition re-evaluated this game; this selection is not the forecast of record."
    else:
        o = s.get(MarketObservation, obs_id)
        if o is None:
            raise LookupError(f"Leg {i}: market observation not found.")
        side = _obs_side(o)
        line = MK.line_of(o)
        g = cx.game(o.game_id)
        tid = o.team_id
        if o.market in ("moneyline", "spread") and g is not None and side in ("home", "away"):
            tid = g.home_team_id if side == "home" else g.away_team_id
        d.update(observation=o, game_id=o.game_id, market=o.market, side=side, line=line, book=o.book,
                 price_american=o.price_american, player_id=o.player_id, team_id=tid)
        x, why = _selection_for_observation(cx, o, side, line)
        if x is not None:
            d.update(selection=x, selection_id=x.id)
        else:
            d["model_note"] = why
        pl = s.get(Player, o.player_id) if o.player_id else None
        stat = MARKET_STAT.get(o.market)
        if pl is not None and stat:
            d["label"] = f"{pl.name} {side.capitalize()} {line:g} {STAT_LABEL[stat]}" if line is not None else pl.name
        elif o.market == "moneyline" and tid:
            d["label"] = f"{cx.abbr(tid)} moneyline"
        else:
            d["label"] = o.original_description or o.market
    if d["player_id"] is not None and d.get("team_id") is None:
        pl = s.get(Player, d["player_id"])
        d["team_id"] = pl.team_id if pl else None
    d["stat"] = MARKET_STAT.get(d["market"])
    return d


def _selection_for_observation(cx: Ctx, o: MarketObservation, side: str, line) -> tuple:
    if o.side == "unlabelled":
        return None, "This line carries no side label from the source; no model estimate exists for it."
    if o.interpretation != "normalized":
        return None, f"This listing is not interpreted ({o.interpretation}); no model estimate exists for it."
    eid = cx.latest_edition(o.game_id)
    if eid is None:
        return None, "No edition has evaluated this game; no model probability is computed on the fly."
    q = select(Selection).where(Selection.game_id == o.game_id, Selection.edition_id == eid, Selection.market == o.market,
                                Selection.side == side, Selection.book == o.book)
    if o.market in MARKET_STAT:
        q = q.where(Selection.subject_id == o.player_id, Selection.line == line)
    elif o.market == "moneyline":
        pass
    else:
        q = q.where(Selection.line == line)
    x = cx.s.scalars(q.limit(1)).first()
    if x is None:
        return None, "No evaluated selection in the latest edition matches this observation; no model probability is computed on the fly."
    return x, None


def _hit(v: float, side: str, line: float) -> str:
    if v == line:
        return "push"
    return "hit" if (v > line) == (side == "over") else "miss"


def _rate(series: pd.Series, side: str, line: float) -> tuple[int, int, int]:
    res = [_hit(float(v), side, line) for v in series]
    return res.count("hit"), len(res), res.count("push")


# ---------------------------------------------------------------- props checks
def step2_recent_form(cx: Ctx, leg: dict, g: Game) -> dict:
    name = "Last 20 games: rate past the line and averages"
    df = cx.frame(leg["player_id"], g.game_date)
    stat, side, line = leg["stat"], leg["side"], leg["line"]
    if df.empty or len(df) < TH["l20_min_n"]:
        return check(2, name, "not_available", f"Only {len(df)} appearances are held (at least {TH['l20_min_n']} needed).",
                     {"n": int(len(df))})
    l20 = df.tail(TH["l20_window"])
    hits, n, pushes = _rate(l20[stat], side, line)
    rate = hits / n
    l20_avg, lt_avg = float(l20[stat].mean()), float(df[stat].mean())
    data = {"n": n, "hits": hits, "pushes": pushes, "hit_rate": round(rate, 3), "line": line, "side": side,
            "l20_avg": _r(l20_avg), "long_term_avg": _r(lt_avg), "long_term_n": int(len(df)),
            "note": "Appearances only; a missed game is not a zero. A historical frequency is not a probability."}
    txt = (f"{side.capitalize()} {line:g} went past the line in {hits} of the last {n} appearances ({_pct(rate)}); last-{n} average "
           f"{l20_avg:.1f}, long-term average {lt_avg:.1f} over {len(df)} appearances.")
    if rate < 0.5:
        return check(2, name, "flag", txt + " Under half of recent games cleared this line.", data)
    hot = (side == "over" and line >= lt_avg and l20_avg > lt_avg) or (side == "under" and line <= lt_avg and l20_avg < lt_avg)
    if hot:
        return check(2, name, "flag", txt + (" The line sits beyond the long-term average: the leg leans on a recent "
                                             "streak, which tends to drift back toward the long-term average."), data)
    return check(2, name, "pass", txt, data)


def step3_venue(cx: Ctx, leg: dict, g: Game) -> dict:
    name = "Home / away split"
    df = cx.frame(leg["player_id"], g.game_date)
    home = leg.get("team_id") == g.home_team_id
    venue = "home" if home else "away"
    season = season_for_date(g.game_date)
    cur = df[df["season"] == season] if not df.empty else df
    v = cur[cur["is_home"] == home] if not cur.empty else cur
    if len(v) < TH["venue_min_n"]:
        return check(3, name, "not_available", f"Only {len(v)} {venue} appearances this season (at least "
                                               f"{TH['venue_min_n']} needed).", {"venue": venue, "venue_n": int(len(v))})
    stat, side, line = leg["stat"], leg["side"], leg["line"]
    vh, vn, _ = _rate(v[stat], side, line)
    oh, on, _ = _rate(cur[stat], side, line)
    vr, orr = vh / vn, oh / on
    data = {"venue": venue, "venue_n": vn, "venue_hits": vh, "venue_hit_rate": round(vr, 3), "venue_avg": _r(v[stat].mean()),
            "season_n": on, "season_hits": oh, "season_hit_rate": round(orr, 3), "season_avg": _r(cur[stat].mean()),
            "gap_threshold": TH["venue_gap"]}
    txt = (f"Tonight is {'an away' if venue == 'away' else 'a home'} game: {vh} of {vn} {venue} appearances this season cleared {line:g} ({_pct(vr)}, average "
           f"{v[stat].mean():.1f}) versus {oh} of {on} overall ({_pct(orr)}, average {cur[stat].mean():.1f}).")
    if vr <= orr - TH["venue_gap"]:
        return check(3, name, "flag", txt + f" The {venue} split is weaker than overall form by 10 points or more.", data)
    return check(3, name, "pass", txt, data)


def step4_league_rank(cx: Ctx, leg: dict, g: Game) -> dict:
    name = "Season average and league rank"
    season = season_for_date(g.game_date)
    box = cx.season_box(season, g.game_date)
    stat = leg["stat"]
    if box.empty:
        return check(4, name, "not_available", "No appearances are held for this season.")
    agg = box.groupby("player_id")[stat].agg(["mean", "count"])
    pool = agg[agg["count"] >= TH["rank_min_games"]]
    pid = leg["player_id"]
    if pid not in agg.index:
        return check(4, name, "not_available", "The player has no appearance this season.")
    avg, n = float(agg.loc[pid, "mean"]), int(agg.loc[pid, "count"])
    if pid not in pool.index:
        return check(4, name, "not_available", f"Season average {avg:.1f} over {n} games; fewer than "
                                               f"{TH['rank_min_games']} games, so not ranked.", {"season_avg": _r(avg), "games": n})
    rank = int((pool["mean"] > avg).sum()) + 1
    data = {"season_avg": _r(avg), "games": n, "rank": rank, "of_players": int(len(pool)),
            "rank_rule": f"players with at least {TH['rank_min_games']} games this season; rank 1 = highest average"}
    txt = f"Season average {avg:.1f} {STAT_LABEL[stat]} over {n} games: rank {rank} of {len(pool)} qualified players."
    if leg["side"] == "under" and rank <= TH["leader_rank"]:
        return check(4, name, "flag", txt + " League leader, under leg: the owner's rule is never to fade a league leader "
                                            "on a soft recent stretch.", data)
    return check(4, name, "pass", txt, data)


def step5_defence(cx: Ctx, leg: dict, g: Game) -> dict:
    name = "Opponent defence in this stat"
    opp = g.away_team_id if leg.get("team_id") == g.home_team_id else g.home_team_id
    season = season_for_date(g.game_date)
    stat = leg["stat"]
    dfc = cx.defence(season, g.game_date, stat)
    drtg, allowed = dfc["drtg"], dfc["allowed"]
    data = {"opponent": cx.abbr(opp), "positional_defence": "not available: no position-group defensive data is held"}
    if allowed is not None and opp in allowed.index:
        v = float(allowed.loc[opp])
        data.update(stat_allowed_per_game=_r(v), stat_allowed_rank=int((allowed < v).sum()) + 1, of_teams_allowed=int(len(allowed)))
    if opp in drtg:
        v = drtg[opp]
        data.update(measure="team_defensive_rating", defensive_rating=_r(v), defensive_rating_rank=int(sum(1 for x in drtg.values() if x < v)) + 1,
                    of_teams=len(drtg), games=dfc["n"].get(opp))
        rank, of, what = data["defensive_rating_rank"], data["of_teams"], f"defensive rating {v:.1f} (points allowed per 100 possessions)"
    elif "stat_allowed_rank" in data:
        data["measure"] = "team_allowed_per_game"
        rank, of, what = data["stat_allowed_rank"], data["of_teams_allowed"], f"{data['stat_allowed_per_game']} {STAT_LABEL[stat]} allowed per game"
    else:
        return check(5, name, "not_available", f"Not enough {season} games with possessions or box scores for {cx.abbr(opp)}.", data)
    txt = (f"{cx.abbr(opp)} {what}: rank {rank} of {of} (1 = best defence). Measure: "
           f"{'team defensive rating' if data['measure'] == 'team_defensive_rating' else 'team allowed per game in this stat'}; "
           "positional defence is not held.")
    if "stat_allowed_per_game" in data and data["measure"] == "team_defensive_rating":
        txt += f" They allow {data['stat_allowed_per_game']} {STAT_LABEL[stat]} per game (rank {data['stat_allowed_rank']})."
    if leg["side"] == "over" and stat in TH["defence_stats"] and rank <= TH["top_defence_rank"]:
        return check(5, name, "flag", txt + " A scoring or assist over against a top-10 defence is riskier.", data)
    return check(5, name, "pass", txt, data)


def step6_minutes(cx: Ctx, leg: dict, g: Game) -> dict:
    name = "Minutes projection"
    from .minutes import slate_minutes
    items = slate_minutes(cx.s, g.game_date, player_id=leg["player_id"]).get("items") or []
    row = items[0] if items else None
    if row is None or row.get("proj_min") is None:
        return check(6, name, "not_available", "No minutes projection: no recent appearances or the player is listed out.")
    lo, hi = row.get("proj_min_low"), row.get("proj_min_high")
    data = {"proj_min": row["proj_min"], "band_low": lo, "band_high": hi, "l10": row.get("l10"), "sd_l10": row.get("sd_l10"),
            "classification": row.get("classification_label")}
    if lo is None:
        return check(6, name, "info", f"Projected {row['proj_min']:.0f} minutes; no uncertainty band (the minutes model has "
                                      "not been evaluated).", data)
    txt = f"Projected {row['proj_min']:.0f} minutes (band {lo:.0f}-{hi:.0f}); last-10 average {row.get('l10')}."
    if lo < TH["low_minutes"]:
        return check(6, name, "flag", txt + f" The low end of the band is under {TH['low_minutes']:.0f} minutes.", data)
    return check(6, name, "info", txt, data)


def _margin_prediction(cx: Ctx, g: Game):
    return cx.s.scalar(select(Prediction).where(Prediction.game_id == g.id, Prediction.subject_type == "game",
                                                Prediction.stat == "margin").order_by(Prediction.id.desc()).limit(1))


def step7_blowout(cx: Ctx, leg: dict, g: Game) -> dict:
    name = "Blowout risk"
    p = _margin_prediction(cx, g)
    if p is None:
        return check(7, name, "not_available", "No stored team-model margin projection for this game.")
    mv = cx.s.get(ModelVersion, p.model_version_id)
    home = leg.get("team_id") == g.home_team_id
    margin = p.mean if home else -p.mean
    df = cx.frame(leg["player_id"], g.game_date)
    cur = df[df["season"] == season_for_date(g.game_date)] if not df.empty else df
    savg = float(cur[leg["stat"]].mean()) if len(cur) else None
    data = {"team": cx.abbr(leg.get("team_id")), "projected_margin": _r(margin), "season_avg": _r(savg), "line": leg["line"],
            "model": f"{mv.name} {mv.version} ({mv.status})" if mv else None, "prediction_id": p.id}
    txt = f"Team model projects {cx.abbr(leg.get('team_id'))} {margin:+.1f} points."
    if mv is not None and mv.status != "production":
        txt += " The team model is not a production model; read this as context."
    if leg["side"] == "over" and margin <= -TH["blowout_margin"] and savg is not None and leg["line"] >= savg:
        return check(7, name, "flag", txt + f" Over {leg['line']:g} is at or above his season average ({savg:.1f}) on a team "
                                            f"projected to lose by {TH['blowout_margin']:.0f}+: starters may sit late.", data)
    return check(7, name, "pass", txt, data)


def step8_momentum(cx: Ctx, tid: int, g: Game, step: int = 8) -> dict:
    name = "Team momentum with key players"
    f = cx.form(tid, g.game_date)
    if f["last10"]["games"] == 0:
        return check(step, name, "not_available", f"No completed {f['season']} games for {f['team']}.", f)
    keys = ", ".join(k["name"] for k in f["key_players"]) or "unknown"
    txt = (f"{f['team']} {_fmt_rec(f['last10'])} in the last {f['last10']['games']}; {_fmt_rec(f['last10_full_strength'])} in "
           f"the {f['last10_full_strength']['games']} of them with all of {keys} (top-3 minutes) playing. Only the second "
           "record counts as momentum.")
    return check(step, name, "info", txt, f)


def step9_floor(cx: Ctx, leg: dict, slip_size: int) -> dict:
    name = "Price floor for the slip size"
    x = leg.get("selection")
    if x is None or x.prob is None:
        return check(9, name, "not_available", leg.get("model_note") or "No stored model probability for this leg.")
    T = RISK_POLICY["slip_tiers"]
    data = {"prob": x.prob, "prob_low": x.prob_low, "breakeven": x.breakeven, "evidence_score": x.evidence_score,
            "sample_size": x.sample_size, "backed": is_backed(x), "slip_tiers": slip_tiers(x), "slip_size": slip_size,
            "classification": x.classification, "note": leg.get("model_note")}
    p = x.prob
    if 3 <= slip_size <= 4:
        data["floor"] = T["legs_3_4"]
        if p >= T["legs_3_4"]:
            return check(9, name, "pass", f"Model {_pct(p)} meets the 80% floor for a {slip_size}-leg slip.", data)
        if p >= T["legs_3_4_backed"] and data["backed"]:
            return check(9, name, "pass", f"Model {p:.1%} is in the 78-79% band and clearly backed (interval low "
                                          f"{x.prob_low:.1%} vs break-even {x.breakeven:.1%}, evidence {x.evidence_score}, "
                                          f"n {x.sample_size}).", data)
        return check(9, name, "fail", f"Model {p:.1%} is below the 80% floor for a {slip_size}-leg slip"
                                      + (" (78-79% counts only when clearly backed)." if p >= T["legs_3_4_backed"] else "."), data)
    if slip_size >= 6:
        data["floor"] = T["legs_6"]
        if p >= T["legs_6"]:
            return check(9, name, "pass", f"Model {_pct(p)} meets the 90% floor for a {slip_size}-leg slip.", data)
        return check(9, name, "fail", f"Model {p:.1%} is below the 90% floor for a {slip_size}-leg slip.", data)
    return check(9, name, "info", f"Model {p:.1%}. The owner's floors cover 3-4 leg slips (80%) and 6-leg slips (90%); "
                                  f"none is set for {slip_size} legs.", data)


def _kalshi_ticker(cx: Ctx, leg: dict) -> str | None:
    o = leg.get("observation")
    if o is not None and o.provider == "kalshi":
        return o.provider_market_id
    x = leg.get("selection")
    if x is not None and x.odds_snapshot_id:
        q = cx.s.get(OddsSnapshot, x.odds_snapshot_id)
        if q is not None and q.provider == "kalshi":
            return q.source_ref
    return None


def order_book(cx: Ctx, leg: dict, step: int) -> dict:
    name = "Order book depth and fees"
    book = leg.get("book") or ""
    if book != "Kalshi":
        return check(step, name, "info", f"{book or 'This source'} is a sportsbook: no order book. Its listed price is the "
                                         "only price; depth does not apply.", {"book": book or None})
    ticker = _kalshi_ticker(cx, leg)
    if not ticker:
        return check(step, name, "not_available", "The Kalshi contract for this leg could not be identified.", {"book": book})
    mk = cx.s.get(KalshiMarket, ticker)
    sn = cx.s.scalar(select(KalshiSnapshot).where(KalshiSnapshot.ticker == ticker).order_by(KalshiSnapshot.id.desc()).limit(1))
    if sn is None or mk is None:
        return check(step, name, "not_available", "No stored Kalshi order-book observation for this contract.", {"ticker": ticker})
    side = leg.get("side")
    if mk.kind in ("player", "total"):
        yes = side == "over"
    elif mk.kind == "spread":
        yes = mk.team_id == leg.get("team_id")
    else:
        yes = True
    if yes:
        ask, bid, size = sn.yes_ask, sn.yes_bid, sn.yes_ask_size
    else:  # buying NO at (1 - YES bid) matches the resting YES bids
        ask, bid, size = sn.no_ask, sn.no_bid, sn.yes_bid_size
    spread = None if ask is None or bid is None else round(ask - bid, 4)
    fee = None if ask is None else round(0.07 * ask * (1 - ask), 4)
    data = {"ticker": ticker, "contract_side": "yes" if yes else "no", "best_ask": ask, "best_bid": bid,
            "size_at_best_ask": size, "spread": spread, "estimated_fee_per_contract": fee, "fee_note": KALSHI_FEE_NOTE,
            "observed_at": sn.observed_at, "status": sn.status,
            "thresholds": {"thin_size_contracts": TH["thin_book_size"], "wide_spread": TH["wide_spread"]},
            "note": "Observed by our server's polling; not real-time."}
    if ask is None:
        return check(step, name, "not_available", "No ask is listed on this side of the contract.", data)
    txt = (f"Kalshi {'YES' if yes else 'NO'} ask ${ask:.2f}"
           + (f" with {size:.0f} contracts at that price" if size is not None else ", size not published")
           + (f", spread ${spread:.2f}" if spread is not None else "") + f"; estimated fee ${fee:.3f} per contract "
           f"(observed {sn.observed_at:%Y-%m-%d %H:%M} UTC).")
    if (size is not None and size < TH["thin_book_size"]) or (spread is not None and spread > TH["wide_spread"]):
        return check(step, name, "flag", txt + " Thin or wide book: the owner's rule is a smaller amount or pass.", data)
    if size is None:
        return check(step, name, "not_available", txt, data)
    return check(step, name, "pass", txt, data)


def step13_thin(leg: dict) -> dict:
    name = "Thin leg (1+ steals, 1+ threes)"
    if is_thin_leg(NS(market=leg["market"], side=leg["side"], line=leg["line"])):
        return check(13, name, "fail", f"{leg['label']} is a thin leg: one steal or one three decides it. Skip (risk policy "
                                       "1.5: never a top pick).", {"thin": True})
    return check(13, name, "pass", "Not a 1+ steals or 1+ threes leg.", {"thin": False})


def step14_news(cx: Ctx, leg: dict) -> dict:
    i = cx.inj.get(leg.get("player_id")) if leg.get("player_id") else None
    st = cx.avail.status(leg.get("player_id"), leg.get("team_id"))
    known = st["class"] != "unknown" or i is not None
    at = f"{cx.injury_at:%Y-%m-%d %H:%M} UTC" if cx.injury_at else "never"
    return check(14, "News (X / beat reporters)", "info",
                 f"X / beat-reporter feed not connected; latest injury report at {at}."
                 + (f" Listed: {i.status}." if i else " The player is not on the latest report." if known
                    else f" Availability unknown: {st['status']}."),
                 {"news_feed": "not connected", "injury_report_at": cx.injury_at, "injury_status": i.status if i else (None if known else st["status"]),
                  "injury_detail": i.detail if i else None})


def step15_timing(cx: Ctx, leg: dict, g: Game) -> dict:
    name = "Timing: lineup and injury confirmation"
    snap = cx.lineup(g.id, leg.get("team_id"))
    lstat = snap.status if snap else "unknown"
    i = cx.inj.get(leg.get("player_id")) if leg.get("player_id") else None
    st = (i.status if i else "").lower()
    data = {"lineup_status": lstat, "lineup_at": snap.ingested_at if snap else None, "injury_status": i.status if i else None,
            "injury_report_at": cx.injury_at}
    if i and any(k in st for k in RISK_POLICY["unavailable_statuses"]):
        return check(15, name, "fail", f"Listed {i.status} on the latest injury report.", data)
    if i and any(k in st for k in RISK_POLICY["uncertain_statuses"]):
        return check(15, name, "flag", f"Listed {i.status}: wait for confirmation.", data)
    av = cx.avail.status(leg.get("player_id"), leg.get("team_id"))
    if i is None and av["class"] == "unknown":
        data["injury_status"] = av["status"]
        return check(15, name, "flag", f"Availability unknown ({av['status']}): wait for the team's injury report.", data)
    if lstat != "confirmed":
        return check(15, name, "flag", f"Starting lineup is {lstat}, not confirmed: the owner's rule is to wait for confirmation.", data)
    return check(15, name, "pass", "Starting lineup confirmed and not on the injury report.", data)


def props_leg_checks(cx: Ctx, leg: dict, g: Game, slip_size: int) -> list[dict]:
    if leg["market"] not in MARKET_STAT or leg.get("player_id") is None:
        return [check(0, "Leg type", "fail", "Not a player prop: the props process applies only to player statistics.")]
    if leg.get("line") is None or leg.get("side") not in ("over", "under"):
        return [check(0, "Leg type", "not_available", "This listing has no over/under side and line; the process cannot be applied.")]
    return [step2_recent_form(cx, leg, g), step3_venue(cx, leg, g), step4_league_rank(cx, leg, g), step5_defence(cx, leg, g),
            step6_minutes(cx, leg, g), step7_blowout(cx, leg, g), step8_momentum(cx, leg["team_id"], g),
            step9_floor(cx, leg, slip_size), order_book(cx, leg, 11), step13_thin(leg), step14_news(cx, leg),
            step15_timing(cx, leg, g)]


# ---------------------------------------------------------------- moneyline checks
def _hot(f: dict) -> bool:
    return f["last10"]["games"] >= TH["form_games"] and f["last10"]["wins"] >= TH["hot_wins"]


def _cold(f: dict) -> bool:
    return f["last10"]["games"] >= TH["form_games"] and f["last10"]["wins"] <= TH["cold_wins"]


def moneyline_leg_checks(cx: Ctx, leg: dict, g: Game) -> list[dict]:
    if leg["market"] != "moneyline" or leg.get("team_id") not in (g.home_team_id, g.away_team_id):
        return [check(0, "Leg type", "fail", "Not a moneyline: the moneyline process applies only to moneyline legs.")]
    tid = leg["team_id"]
    opp = g.away_team_id if tid == g.home_team_id else g.home_team_id
    me, them = cx.form(tid, g.game_date), cx.form(opp, g.game_date)
    out = []
    data = {"team": me, "opponent": them}
    if me["last10"]["games"] == 0 or them["last10"]["games"] == 0:
        out.append(check(3, "Pregame streaks", "not_available", "No completed games this season for one of the teams.", data))
    else:
        out.append(check(3, "Pregame streaks", "info",
                         f"{me['team']} {_fmt_rec(me['last10'])} last 10 (streak {me['streak']}); {them['team']} "
                         f"{_fmt_rec(them['last10'])} last 10 (streak {them['streak']}).", data))
    hot_me, cold_me, hot_them, cold_them = _hot(me), _cold(me), _hot(them), _cold(them)
    rule = {"hot": f"{TH['hot_wins']}+ wins in the last {TH['form_games']}", "cold": f"{TH['cold_wins']} or fewer wins"}
    if me["last10"]["games"] < TH["form_games"] or them["last10"]["games"] < TH["form_games"]:
        out.append(check(4, "Clear mismatch (hot vs cold)", "not_available", "Fewer than 10 completed games for a team.", rule))
    elif hot_me and cold_them:
        out.append(check(4, "Clear mismatch (hot vs cold)", "pass", f"{me['team']} is hot and {them['team']} is cold.", rule))
    elif cold_me and hot_them:
        out.append(check(4, "Clear mismatch (hot vs cold)", "fail", f"The mismatch runs the other way: {me['team']} is cold, "
                                                                     f"{them['team']} is hot.", rule))
    else:
        out.append(check(4, "Clear mismatch (hot vs cold)", "flag", "No clear hot-versus-cold mismatch: the owner plays clear "
                                                                     "mismatches only.", rule))
    x = leg.get("selection")
    p = x.prob if x is not None else None
    lo, hi = TH["coin_flip"]
    d5 = {"both_hot": hot_me and hot_them, "model_prob": p, "coin_flip_band": [lo, hi]}
    if hot_me and hot_them:
        out.append(check(5, "Skip: both hot or a coin flip", "flag", "Both teams are hot: the owner skips these.", d5))
    elif p is None:
        out.append(check(5, "Skip: both hot or a coin flip", "not_available",
                         (leg.get("model_note") or "No stored model probability") + "; a coin-flip game cannot be judged.", d5))
    elif lo <= p <= hi:
        out.append(check(5, "Skip: both hot or a coin flip", "flag", f"Model {p:.1%} for {me['team']}: the game could go either way.", d5))
    else:
        out.append(check(5, "Skip: both hot or a coin flip", "pass", f"Not both hot; model {p:.1%} for {me['team']}.", d5))
    # 6: model vs momentum, both shown; the model number is never replaced
    mw, tw = me["last10"]["wins"], them["last10"]["wins"]
    mom = me["team"] if mw > tw else them["team"] if tw > mw else None
    model_side = None if p is None else (me["team"] if p > 0.5 else them["team"] if p < 0.5 else None)
    d6 = {"model_prob_for_pick": p, "model_side": model_side, "momentum_side": mom, "owner_override_available": False,
          "note": "The model number is shown unchanged; an owner override is the owner's call and is labelled as such."}
    if p is None:
        out.append(check(6, "Model vs momentum", "not_available", "No stored model probability to compare with momentum.", d6))
    elif mom is not None and model_side is not None and mom != model_side:
        d6["owner_override_available"] = True
        out.append(check(6, "Model vs momentum", "info", f"Model favours {model_side} ({p:.1%} for {me['team']}); momentum "
                                                          f"favours {mom} (last 10: {me['team']} {_fmt_rec(me['last10'])}, {them['team']} {_fmt_rec(them['last10'])}). "
                                                          "Owner override available; the model number stays as shown.", d6))
    else:
        out.append(check(6, "Model vs momentum", "info", f"Model ({p:.1%} for {me['team']}) and momentum do not disagree.", d6))
    # 7: venue records for both teams
    home = tid == g.home_team_id
    mv_ = me["home_record"] if home else me["away_record"]
    tv_ = them["away_record"] if home else them["home_record"]
    d7 = {"team_venue": "home" if home else "away", "team_venue_record": mv_, "opponent_venue_record": tv_}
    txt = (f"{me['team']} {_fmt_rec(mv_)} {'at home' if home else 'on the road'}; {them['team']} {_fmt_rec(tv_)} "
           f"{'on the road' if home else 'at home'} this season.")
    if mv_["games"] < TH["venue_min_n"]:
        out.append(check(7, "Venue records", "not_available", txt + f" Fewer than {TH['venue_min_n']} venue games.", d7))
    elif mv_["wins"] < mv_["losses"]:
        out.append(check(7, "Venue records", "flag", txt + f" {me['team']} has a losing record at tonight's venue.", d7))
    else:
        out.append(check(7, "Venue records", "pass", txt, d7))
    # 8: key players in
    def listed(f):
        return [f"{k['name']} ({k['injury_status']})" for k in f["key_players"] if k["injury_status"]]
    d8 = {"team_key_players": me["key_players"], "opponent_key_players": them["key_players"], "injury_report_at": cx.injury_at}
    if not me["key_players"]:
        out.append(check(8, "Key players in", "not_available", "No minutes held for this team this season.", d8))
    elif listed(me):
        out.append(check(8, "Key players in", "flag", f"{me['team']} key players on the injury report: {', '.join(listed(me))}.", d8))
    else:
        opp_txt = f" {them['team']} listed: {', '.join(listed(them))}." if listed(them) else ""
        out.append(check(8, "Key players in", "pass", f"{me['team']}'s top-3 minutes players are not on the latest injury report."
                         + opp_txt, d8))
    out.append(order_book(cx, leg, 12))
    return out


# ---------------------------------------------------------------- slip checks
def _slip_players_and_games(cx: Ctx, ids: list[int]) -> tuple[dict, dict]:
    """(player_id -> slip labels, game_id -> slip labels) for saved research slips."""
    players, games = {}, {}
    for sl in cx.s.scalars(select(ParlaySlip).where(ParlaySlip.id.in_(ids or [-1]), ParlaySlip.deleted_at.is_(None))):
        for leg in sl.legs or []:
            try:
                d = resolve_leg(cx, 0, leg)
            except LookupError:
                continue
            if d.get("player_id"):
                players.setdefault(d["player_id"], set()).add(f"saved slip '{sl.name}'")
            games.setdefault(d["game_id"], set()).add(f"saved slip '{sl.name}'")
    return players, games


def _leg_signature(legs: list[dict]) -> frozenset:
    return frozenset((x.get("game_id"), x.get("player_id"), x.get("market"), x.get("side"),
                      None if x.get("line") is None else round(float(x["line"]), 2)) for x in legs)


def _owner_slip_overlap(cx: Ctx, owner_ids: list[int], game_ids: set, owner: str | None, current: frozenset | None = None) -> tuple[dict, dict]:
    """Logged owner slips: the ids given, plus any logged slip by this owner on the same games that is not settled.
    A logged slip with exactly the legs being checked is this slip, already logged: it is not "another slip"."""
    q = select(OwnerSlip).where(OwnerSlip.id.in_(owner_ids or [-1]))
    rows = list(cx.s.scalars(q))
    if owner:
        settled = set(cx.s.scalars(select(OwnerSlipResult.slip_id).where(
            OwnerSlipResult.kind == "settlement", OwnerSlipResult.result.in_(("win", "loss", "push", "void")))))
        for sl in cx.s.scalars(select(OwnerSlip).where(OwnerSlip.created_by == owner)):
            if sl.id not in settled and any(leg.get("game_id") in game_ids for leg in sl.legs or []) and sl not in rows:
                rows.append(sl)
    players, games = {}, {}
    for sl in rows:
        if current and sl.id not in owner_ids and _leg_signature(sl.legs or []) == current:
            continue
        for leg in sl.legs or []:
            if leg.get("player_id"):
                players.setdefault(leg["player_id"], set()).add(f"logged slip #{sl.id}")
            if leg.get("game_id"):
                games.setdefault(leg["game_id"], set()).add(f"logged slip #{sl.id}")
    return players, games


def slip_checks(cx: Ctx, kind: str, legs: list[dict], body, owner: str | None) -> list[dict]:
    out = []
    n = len(legs)
    gids = {x["game_id"] for x in legs}
    sp, sg = _slip_players_and_games(cx, list(getattr(body, "other_slip_ids", None) or []))
    op, og = _owner_slip_overlap(cx, list(getattr(body, "other_owner_slip_ids", None) or []), gids, owner, _leg_signature(legs))
    other_p = {k: sp.get(k, set()) | op.get(k, set()) for k in set(sp) | set(op)}
    other_g = {k: sg.get(k, set()) | og.get(k, set()) for k in set(sg) | set(og)}
    compared = bool(getattr(body, "other_slip_ids", None) or getattr(body, "other_owner_slip_ids", None) or owner)
    count_step = 12 if kind == "props" else 13
    if n > TH["max_legs"]:
        out.append(check(count_step, "Leg count", "fail", f"{n} legs: the owner's rule is no 9+ leg slips.", {"legs": n}))
    else:
        out.append(check(count_step, "Leg count", "pass", f"{n} legs (8 or fewer).", {"legs": n}))
    if kind == "props":
        from .scanners import dependency
        ce = cx.s.scalar(select(ModelEvaluation).where(ModelEvaluation.kind == "correlation").order_by(ModelEvaluation.id.desc()).limit(1))
        corr = ce.metrics if ce else None
        by_game: dict = {}
        for x in legs:
            by_game.setdefault(x["game_id"], []).append(x)
        worst, notes = "pass", []
        for gid, xs in by_game.items():
            for i in range(len(xs)):
                for j in range(i + 1, len(xs)):
                    a, b = xs[i], xs[j]
                    if a["market"] not in MARKET_STAT or b["market"] not in MARKET_STAT:
                        ok, why = False, "A game market and a player prop from the same game share the game script."
                    else:
                        ok, why, _ = dependency(NS(subject_id=a["player_id"], team_id=a["team_id"], market=a["market"]),
                                                NS(subject_id=b["player_id"], team_id=b["team_id"], market=b["market"]), corr)
                    notes.append(f"{a['label']} + {b['label']}: {why}")
                    worst = "fail" if ok is False else ("flag" if ok is None and worst != "fail" else worst)
        if not notes:
            out.append(check(12, "One leg per game", "pass", "Every leg is from a different game.", {"games": len(by_game)}))
        else:
            out.append(check(12, "One leg per game", worst,
                             ("Legs share a game and are not clearly independent. " if worst != "pass" else
                              "Legs share a game; the stored dependency analysis finds them independent enough. ") + " ".join(notes),
                             {"pairs": notes}))
        pids = [x["player_id"] for x in legs if x.get("player_id")]
        dup = {p for p in pids if pids.count(p) > 1}
        if dup:
            names = sorted({x["label"] for x in legs if x.get("player_id") in dup})
            out.append(check(12, "One player per slip", "fail", "The same player appears more than once: " + "; ".join(names), {"players": sorted(dup)}))
        else:
            out.append(check(12, "One player per slip", "pass", "Each player appears once.", {}))
        hits = {p: sorted(other_p[p]) for p in pids if p in other_p}
        if hits:
            lab = {x["player_id"]: x["label"] for x in legs if x.get("player_id")}
            out.append(check(12, "Player not on two slips", "fail", "A late scratch would affect two slips: " + "; ".join(
                f"{lab[p]} is also on {', '.join(v)}" for p, v in hits.items()), {"overlap": {str(k): v for k, v in hits.items()}}))
        elif compared:
            out.append(check(12, "Player not on two slips", "pass", "No player is on another slip compared.", {}))
        else:
            out.append(check(12, "Player not on two slips", "not_available", "No other slips were given to compare.", {}))
    else:
        bad = [x["label"] for x in legs if x["market"] != "moneyline"]
        out.append(check(2, "Moneylines only", "fail" if bad else "pass",
                         ("Not moneylines: " + "; ".join(bad)) if bad else "Every leg is a moneyline.", {}))
        hits = {g: sorted(other_g[g]) for g in gids if g in other_g}
        if hits:
            out.append(check(13, "Game not on two slips", "fail", "A late scratch would affect two slips: " + "; ".join(
                f"game {g} is also on {', '.join(v)}" for g, v in hits.items()), {"overlap": hits}))
        elif compared:
            out.append(check(13, "Game not on two slips", "pass", "No game is on another slip compared.", {}))
        else:
            out.append(check(13, "Game not on two slips", "not_available", "No other slips were given to compare.", {}))
        out.append(check(14, "Live / halftime moneylines", "not_supported",
                         "Not supported: GIZER gives no in-game probabilities and no live wagering guidance (GIZER LIVE rules).", {}))
    stake, bank = getattr(body, "stake", None), getattr(body, "bankroll", None)
    if stake is not None and bank is not None and bank > 0:
        pct = stake / bank
        lo, hi = TH["stake_pct"]
        inside = lo <= pct <= hi
        out.append(check(16, "Amount 1-3% of bankroll", "info",
                         f"Amount is {pct:.1%} of the bankroll you entered: {'within' if inside else 'outside'} your 1-3% rule. "
                         "Recorded only; GIZER does not size stakes.", {"stake_pct": round(pct, 4), "within_rule": inside}))
    return out


# ---------------------------------------------------------------- entry point
def process_check(s, body, owner: str | None = None) -> dict:
    """Run the owner's process on a slip. `s` must be a session; the transaction is switched to READ ONLY first."""
    s.execute(text("SET TRANSACTION READ ONLY"))
    cx = Ctx(s)
    legs = [resolve_leg(cx, i, leg) for i, leg in enumerate(body.legs, 1)]
    slip_size = body.slip_size or len(legs)
    out_legs = []
    for leg in legs:
        g = cx.game(leg["game_id"])
        if g is None:
            checks = [check(0, "Game", "not_available", "The game for this leg is not held.")]
        elif body.kind == "props":
            checks = props_leg_checks(cx, leg, g, slip_size)
        else:
            checks = moneyline_leg_checks(cx, leg, g)
        out_legs.append({"leg_id": leg["leg_id"], "label": leg.get("label"), "player_id": leg.get("player_id"),
                         "game_id": leg["game_id"], "selection_id": leg.get("selection_id"),
                         "market_observation_id": leg.get("market_observation_id"), "market": leg["market"],
                         "side": leg.get("side"), "line": leg.get("line"), "book": leg.get("book"),
                         "game_label": (f"{cx.abbr(g.away_team_id)} @ {cx.abbr(g.home_team_id)}" if g else None),
                         "model": ({"prob": leg["selection"].prob, "prob_low": leg["selection"].prob_low,
                                    "prob_high": leg["selection"].prob_high, "classification": leg["selection"].classification}
                                   if leg.get("selection") is not None else None),
                         "model_note": leg.get("model_note"), "checks": checks})
    sc = slip_checks(cx, body.kind, legs, body, owner)
    summary = {k: 0 for k in STATUSES}
    for c in [c for x in out_legs for c in x["checks"]] + sc:
        summary[c["status"]] += 1
    s.rollback()  # nothing was written; end the read-only transaction explicitly
    return {"kind": body.kind, "slip_size": slip_size, "legs": out_legs, "slip_checks": sc, "summary": summary,
            "policy": RISK_POLICY["version"], "generated_at": utcnow(), "injury_report_at": cx.injury_at,
            "thresholds": {k: v for k, v in TH.items()},
            "notes": ["Your process, checked against stored data. A flag or fail never blocks anything and never changes a "
                      "model probability; model numbers come only from the stored research edition.",
                      "Historical rates past the line count appearances only and are descriptive, not probabilities.",
                      "Research and paper testing only. GIZER does not place, size or recommend wagers."]}


# ---------------------------------------------------------------- owner slip log
VALID_SIDES = {"moneyline": ("home", "away"), "spread": ("home", "away"), "total": ("over", "under")}


def build_owner_slip(s, body, owner: str) -> OwnerSlip:
    """Resolve legs (stored references fill missing fields; the owner's typed values win, since the slip is what they
    placed) and append one owner slip row."""
    cx = Ctx(s)
    legs = []
    for i, leg in enumerate(body.legs, 1):
        base: dict = {}
        if leg.selection_id is not None or leg.market_observation_id is not None:
            d = resolve_leg(cx, i, leg)
            base = {"label": d.get("label"), "player_id": d.get("player_id"), "team_id": d.get("team_id"), "game_id": d["game_id"],
                    "market": d["market"], "side": d.get("side"), "line": d.get("line"), "book": d.get("book"),
                    "selection_id": d.get("selection_id"), "market_observation_id": d.get("market_observation_id")}
        typed = {k: v for k, v in leg.model_dump().items() if v is not None and k not in ("selection_id", "market_observation_id")}
        x = {**base, **typed}
        g = cx.game(x.get("game_id")) if x.get("game_id") else None
        if g is None:
            raise ValueError(f"Leg {i}: game not found.")
        m, side = x.get("market"), x.get("side")
        if m not in MARKET_STAT and m not in VALID_SIDES:
            raise ValueError(f"Leg {i}: unsupported market '{m}'.")
        if side not in VALID_SIDES.get(m, ("over", "under")):
            raise ValueError(f"Leg {i}: side '{side}' does not fit market '{m}'.")
        if m != "moneyline" and x.get("line") is None:
            raise ValueError(f"Leg {i}: a line is needed for '{m}'.")
        if m in MARKET_STAT and x.get("player_id") is None:
            raise ValueError(f"Leg {i}: a player is needed for a player prop.")
        if m in ("moneyline", "spread"):
            x["team_id"] = g.home_team_id if side == "home" else g.away_team_id
        if not x.get("label"):
            if m in MARKET_STAT:
                pl = s.get(Player, x["player_id"])
                x["label"] = f"{pl.name if pl else x['player_id']} {side.capitalize()} {x['line']:g} {STAT_LABEL[MARKET_STAT[m]]}"
            elif m == "moneyline":
                x["label"] = f"{cx.abbr(x['team_id'])} moneyline"
            else:
                x["label"] = f"{m} {side} {x['line']:g}"
        x["game_date"] = g.game_date.isoformat()
        legs.append({k: x.get(k) for k in ("label", "player_id", "team_id", "game_id", "game_date", "market", "side", "line",
                                            "price_paid", "book", "selection_id", "market_observation_id")})
    dates = [date.fromisoformat(x["game_date"]) for x in legs]
    return OwnerSlip(created_by=owner, kind=body.kind, book=body.book, stake=body.stake, bankroll=body.bankroll, price=body.price,
                     game_date=max(dates), legs=legs, notes=body.notes)


def _latest(s, slip_ids: list[int], kind: str) -> dict[int, OwnerSlipResult]:
    if not slip_ids:
        return {}
    sub = select(func.max(OwnerSlipResult.id)).where(OwnerSlipResult.slip_id.in_(slip_ids), OwnerSlipResult.kind == kind
                                                     ).group_by(OwnerSlipResult.slip_id)
    return {r.slip_id: r for r in s.scalars(select(OwnerSlipResult).where(OwnerSlipResult.id.in_(sub)))}


def owner_slip_dict(x: OwnerSlip, st: OwnerSlipResult | None, tk: OwnerSlipResult | None) -> dict:
    return {"id": x.id, "created_at": x.created_at, "kind": x.kind, "book": x.book, "stake": x.stake, "bankroll": x.bankroll,
            "price": x.price, "game_date": x.game_date, "legs": x.legs, "notes": x.notes,
            "result": st.result if st else "open", "settled_at": st.settled_at if st else None,
            "leg_results": st.legs if st else [], "takeaway": tk.takeaway if tk else None,
            "takeaway_at": tk.settled_at if tk else None,
            "label": "Your record, not a GIZER pick"}


def _aggregate(res: list[str]) -> str:
    if "unresolved" in res:
        return "unresolved"
    if "loss" in res:
        return "loss"
    if all(r == "void" for r in res):
        return "void"
    if all(r in ("push", "void") for r in res):
        return "push"
    return "win"


def settle_owner_slips(s, d: date | None = None) -> dict:
    """Grade owner slips (all on date d, or every slip not yet settled) from final scores and box scores with the paper
    ledger's grading rules (gizer-v1). Appends a settlement row only when the result changed (idempotent). Writes only
    `owner_slip_results`: the paper ledger and model performance tables are never touched."""
    from .ledger import grade_leg
    q = select(OwnerSlip)
    if d is not None:
        q = q.where(OwnerSlip.game_date == d)
    slips = list(s.scalars(q.order_by(OwnerSlip.id)))
    cur = _latest(s, [x.id for x in slips], "settlement")
    out = {"settled": 0, "unresolved": 0, "unchanged": 0}
    for sl in slips:
        prev = cur.get(sl.id)
        if d is None and prev is not None and prev.result != "unresolved":
            continue
        graded = []
        for i, leg in enumerate(sl.legs or []):
            g = s.get(Game, leg["game_id"])
            r = grade_leg(s, {"label": leg["label"], "key": f"owner:{sl.id}:{i}", "market": leg["market"], "side": leg["side"],
                              "line": leg.get("line") if leg["market"] != "moneyline" else 0.0,
                              "subject_id": leg.get("player_id"), "game_id": leg["game_id"]}, g)
            graded.append({"label": leg["label"], "result": r["result"], "actual": r.get("actual"),
                           "minutes": r.get("minutes"), "note": r.get("note")})
        res = [x["result"] for x in graded]
        result = _aggregate(res)
        if prev is not None and prev.result == result and [x["result"] for x in prev.legs] == res \
                and [x.get("actual") for x in prev.legs] == [x["actual"] for x in graded]:
            out["unchanged"] += 1
            continue
        s.add(OwnerSlipResult(slip_id=sl.id, kind="settlement", result=result, legs=graded, created_by="settlement"))
        out["unresolved" if result == "unresolved" else "settled"] += 1
    return out


def owner_slip_summary(s, owner: str | None) -> dict:
    """Batches of 20 settled slips in the order they were logged, with slip and leg hit rates. Under 20: not enough yet."""
    q = select(OwnerSlip).order_by(OwnerSlip.created_at, OwnerSlip.id)
    if owner:
        q = q.where(OwnerSlip.created_by == owner)
    slips = list(s.scalars(q))
    st = _latest(s, [x.id for x in slips], "settlement")
    done = [(x, st[x.id]) for x in slips if x.id in st and st[x.id].result in ("win", "loss", "push", "void")]
    size = TH["summary_batch"]

    def batch(i, rows, complete):
        res = [r.result for _, r in rows]
        legs = [leg["result"] for _, r in rows for leg in r.legs]
        w, l_ = res.count("win"), res.count("loss")
        lw, ll = legs.count("win"), legs.count("loss")
        return {"batch": i, "complete": complete, "slips": len(rows), "from": rows[0][0].created_at, "to": rows[-1][0].created_at,
                "wins": w, "losses": l_, "pushes": res.count("push"), "voids": res.count("void"),
                "slip_hit_rate": round(w / (w + l_), 4) if w + l_ else None,
                "legs": len(legs), "leg_wins": lw, "leg_losses": ll, "leg_pushes": legs.count("push"), "leg_voids": legs.count("void"),
                "leg_hit_rate": round(lw / (lw + ll), 4) if lw + ll else None,
                "by_kind": {k: sum(1 for x, _ in rows if x.kind == k) for k in sorted({x.kind for x, _ in rows})}}
    full = [done[i:i + size] for i in range(0, len(done) - len(done) % size, size)]
    rest = done[len(full) * size:]
    enough = len(done) >= size
    return {"batch_size": size, "logged": len(slips), "settled": len(done), "open": len(slips) - len(done),
            "enough": enough,
            "message": None if enough else f"Not enough slips yet: {len(done)} of {size} settled. Judge the process in batches of {size}+.",
            "batches": [batch(i + 1, rows, True) for i, rows in enumerate(full)],
            "current": batch(len(full) + 1, rest, False) if rest else None,
            "notes": ["Your own record of slips placed elsewhere: not GIZER picks and never part of model performance statistics.",
                      f"Even a batch of {size} is a small sample; a rate here is a record, not a probability."]}


__all__ = ["process_check", "build_owner_slip", "settle_owner_slips", "owner_slip_summary", "owner_slip_dict", "TH", "timedelta"]
