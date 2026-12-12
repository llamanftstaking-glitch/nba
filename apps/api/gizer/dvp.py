"""DvP + usage screener (owner strategy, D-054): a deterministic filter over STORED records.

It narrows the slate to players whose usage is high and whose opponent has allowed a lot to the player's position
group. It never computes a probability, prices a line, sizes a stake or changes a classification: the screener names
target markets, and only lines the risk officer already approved in the latest edition can be shown or used.

Adaptations of the owner's specification (each recorded in docs/research/DVP-USAGE-SCREEN.md):
  * Positions are the provider's three groups G, F and C. Five-position labels (PG/SG/SF/PF/C) are not available in
    our data, so ranks are "allowed to listed guards / forwards / centres", never PG/SG/SF/PF.
  * "Defence vs position" is a box-score aggregate by listed position, not matchup or tracking data.
  * The injury-adjusted usage is the player's own average usage in this season's games where at least one of the
    absent teammates did not play, shown with its game count; with fewer than VACUUM_MIN_GAMES it is null.
  * Kelly sizing and "verified closing-line edge" do not exist here: the 25-30 rank fade is therefore absolute.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date

from sqlalchemy import select

from . import ingestion
from .db import Game, Player, PlayerBox, Team

STATS = ("pts", "reb", "ast", "fg3m", "pra")
CONTRACT_STAT = {"pts": "pts", "reb": "reb", "ast": "ast", "fg3m": "three_pm", "pra": "pra"}
MARKET_OF = {"PTS_OVER": "pts", "PRA_OVER": "pra", "AST_OVER": "ast", "REB_OVER": "reb", "3PM_OVER": "fg3m"}
GROUP = {"PG": "G", "SG": "G", "G": "G", "SF": "F", "PF": "F", "F": "F", "C": "C", "G-F": "G", "F-G": "F",
         "F-C": "F", "C-F": "C"}

MIN_USAGE = 25.0              # Gate 2
VACUUM_USAGE = 24.0           # an absent player this high is a "high-usage" vacuum
USAGE_GAMES, USAGE_MIN_N = 10, 5
MIN_MINUTES = 24.0          # average minutes over the same games: the rotation, not garbage-time usage
VACUUM_MIN_GAMES = 3          # games needed for an injury-adjusted usage
ROLE_WINDOW, ROLE_MIN_PLAYED = 10, 3   # an absent player counts only if he appeared in 3 of his team's last 10 games
STARTER_MIN = 5               # started at least 5 of his last 10 appearances = rotation starter
ACTIVE_DAYS = 21              # a player whose last appearance is older than this is not on the active rotation
PRIMARY_INITIATOR_APG = 5.5
HIGH_REB_WING_RPG = 6.0
HIGH_VOLUME_3PM = 2.5
TIERS = {"TIER_1_CONFLUENCE": 1, "TIER_2_FAVORABLE": 2, "TIER_3_VACUUM_OVERRIDE": 3}


def matchup_tier(rank: int) -> str:
    return ("Tier 1: Smash Spot" if rank <= 5 else "Tier 2: Favorable" if rank <= 12
            else "Tier 3: Neutral" if rank <= 20 else "Tier 4: Fade Zone")


def _group(pos: str | None) -> str | None:
    return GROUP.get((pos or "").upper())


def _season(s, d: date) -> str | None:
    return s.scalar(select(Game.season).where(Game.game_date <= d).order_by(Game.game_date.desc()).limit(1))


def dvp_table(s, d: date) -> dict:
    """Per-game stats allowed by each team to each listed position group, this season, games before `d`.
    {"ranks": {team_id: {group: {stat: {"allowed", "rank"}}}}, "games": {team_id: n}}. Rank 1 = most allowed."""
    season = _season(s, d)
    pos = {p.id: _group(p.position) for p in s.scalars(select(Player))}
    rows = s.execute(select(PlayerBox.game_id, PlayerBox.player_id, PlayerBox.opp_team_id, PlayerBox.pts, PlayerBox.reb,
                            PlayerBox.ast, PlayerBox.fg3m).join(Game, Game.id == PlayerBox.game_id)
                     .where(Game.season == season, Game.status == "final", PlayerBox.game_date < d, PlayerBox.minutes > 0)).all()
    tot: dict = defaultdict(lambda: defaultdict(lambda: defaultdict(float)))
    games: dict[int, set] = defaultdict(set)
    unknown = 0
    for gid, pid, opp, pts, reb, ast, f3 in rows:
        games[opp].add(gid)
        g = pos.get(pid)
        if g is None:
            unknown += 1
            continue
        v = {"pts": pts, "reb": reb, "ast": ast, "fg3m": f3, "pra": pts + reb + ast}
        for k in STATS:
            tot[opp][g][k] += v[k]
    per = {t: {g: {k: tot[t][g][k] / len(games[t]) for k in STATS} for g in ("G", "F", "C")} for t in games}
    ranks: dict = {t: {g: {} for g in ("G", "F", "C")} for t in per}
    for g in ("G", "F", "C"):
        for k in STATS:
            order = sorted(per, key=lambda t: -per[t][g][k])
            for i, t in enumerate(order, 1):
                ranks[t][g][k] = {"allowed": round(per[t][g][k], 1), "rank": i}
    return {"season": season, "ranks": ranks, "games": {t: len(v) for t, v in games.items()},
            "unpositioned_rows": unknown}


class _Hist:
    """This season's box rows before `d`, grouped once."""

    def __init__(self, s, d: date):
        season = _season(s, d)
        self.by_player: dict[int, list] = defaultdict(list)
        self.team_games: dict[int, list] = defaultdict(list)
        seen = set()
        for b in s.scalars(select(PlayerBox).join(Game, Game.id == PlayerBox.game_id).where(
                Game.season == season, Game.status == "final", PlayerBox.game_date < d)
                .order_by(PlayerBox.game_date.desc(), PlayerBox.game_id.desc())):
            if b.minutes and b.minutes > 0:
                self.by_player[b.player_id].append(b)
            if (b.team_id, b.game_id) not in seen:
                seen.add((b.team_id, b.game_id))
                self.team_games[b.team_id].append(b.game_id)
        self.played = {(b.player_id, b.game_id) for rows in self.by_player.values() for b in rows}

    def last(self, pid: int, n: int = USAGE_GAMES) -> list:
        return self.by_player.get(pid, [])[:n]


def _mean(xs):
    xs = [x for x in xs if x is not None]
    return (sum(xs) / len(xs)) if xs else None


def _wusage(rows) -> float | None:
    """Minutes-weighted usage % over box rows (a 6-minute stint does not count as much as a 36-minute game)."""
    rs = [b for b in rows if b.usage is not None and b.minutes]
    m = sum(b.minutes for b in rs)
    return sum(b.usage * b.minutes for b in rs) / m if m else None


def screen(s, d: date, as_of=None) -> dict:
    """Run the three gates for every game on `d`. Returns the owner's handoff contract plus provenance.
    `as_of` (UTC datetime) reads the injury report as it stood then; the history check passes the first tipoff."""
    teams = {t.id: t for t in s.scalars(select(Team))}
    games = list(s.scalars(select(Game).where(Game.game_date == d).order_by(Game.tipoff_utc, Game.id)))
    players = {p.id: p for p in s.scalars(select(Player))}
    dvp = dvp_table(s, d)
    h = _Hist(s, d)
    avail = ingestion.Availability(s, d, as_of=as_of)
    out = {"slate_date": d.isoformat(), "candidates": []}
    meta = {"position_basis": "Provider position groups G, F, C (five-position labels are not available).",
            "dvp_basis": f"Box-score totals allowed per game to listed position groups, season {dvp['season']}, games "
                         f"before {d.isoformat()}; rank 1 = most allowed of 30.",
            "dvp_games_min": min(dvp["games"].values(), default=0), "flagged_questionable": [], "held_teams": [],
            "vacuums": [], "rejected": defaultdict(int),
            "injury_report_at": avail.at.isoformat() if avail.at else None,
            "notes": ["A screen, not a probability: candidates still need a risk-approved line from a validated model.",
                      "Historical allowances are descriptive; a rank is never a forecast.",
                      "No stake sizing: GIZER has no Kelly module and the risk policy owns every limit."]}
    for g in games:
        if as_of is None and g.status != "scheduled":
            continue
        for tid, oid in ((g.home_team_id, g.away_team_id), (g.away_team_id, g.home_team_id)):
            held = avail.held(tid)
            if held:
                meta["held_teams"].append({"team": teams[tid].abbr, "reason": held})
                continue
            tg = h.team_games.get(tid, [])[:ROLE_WINDOW]
            roster = [pid for pid, rows in h.by_player.items() if rows and rows[0].team_id == tid
                      and (d - rows[0].game_date).days <= ACTIVE_DAYS]
            # Gate 1: vacuum = absent today (out/doubtful) and part of the recent rotation
            absent = []
            for pid in roster:
                st = avail.status(pid, tid)
                if st["class"] not in ("out", "doubtful"):
                    continue
                rows = h.last(pid)
                in_recent = sum(1 for gid in tg if (pid, gid) in h.played)
                if in_recent < ROLE_MIN_PLAYED:
                    continue
                starts = sum(1 for b in rows if b.starter)
                us = _wusage(rows)
                if starts >= STARTER_MIN or (us or 0) >= VACUUM_USAGE:
                    absent.append({"player_id": pid, "name": players[pid].name if pid in players else str(pid),
                                   "starter": starts >= STARTER_MIN, "usage_l10": round(us, 1) if us else None,
                                   "status": st["status"]})
            if absent:
                meta["vacuums"].append({"team": teams[tid].abbr, "absent": absent})
            starters_out = sum(1 for a in absent if a["starter"])
            opp = dvp["ranks"].get(oid)
            for pid in roster:
                st = avail.status(pid, tid)
                cls = st["class"]
                if cls in ("out", "doubtful"):
                    continue
                rows = h.last(pid)
                us = [b for b in rows if b.usage is not None]
                if len(us) < USAGE_MIN_N:
                    meta["rejected"]["usage not measured (fewer than 5 recent games)"] += 1
                    continue
                if sum(b.minutes for b in rows) / len(rows) < MIN_MINUTES:
                    meta["rejected"][f"under {MIN_MINUTES:g} minutes a game"] += 1
                    continue
                base = _wusage(us)
                adj, adj_n = None, 0
                if absent:
                    ids = {a["player_id"] for a in absent}
                    split = [b for b in h.by_player[pid] if b.team_id == tid and b.usage is not None
                             and any((a, b.game_id) not in h.played and any(x.team_id == tid for x in h.by_player.get(a, []))
                                     for a in ids)]
                    adj_n = len(split)
                    if adj_n >= VACUUM_MIN_GAMES:
                        adj = _wusage(split)
                use = max(base, adj or 0)
                if use < MIN_USAGE:
                    meta["rejected"]["usage below 25%"] += 1
                    continue
                if cls in ("questionable", "game_time_decision", "unknown"):
                    meta["flagged_questionable"].append({"player": players[pid].name, "team": teams[tid].abbr,
                                                         "status": st["status"]})
                    continue
                grp = _group(players[pid].position if pid in players else None)
                if grp is None or opp is None:
                    meta["rejected"]["no position group or no opponent allowances"] += 1
                    continue
                r = opp[grp]
                apg, rpg, tpm = (_mean([getattr(b, k) for b in rows]) for k in ("ast", "reb", "fg3m"))
                markets, best = [], 99
                if r["pra"]["rank"] <= 12:
                    markets.append("PRA_OVER")
                if r["pts"]["rank"] <= 12:
                    markets.append("PTS_OVER")
                if (apg or 0) >= PRIMARY_INITIATOR_APG and r["ast"]["rank"] <= 10:
                    markets.append("AST_OVER")
                if (grp in ("F", "C") or (rpg or 0) >= HIGH_REB_WING_RPG) and r["reb"]["rank"] <= 8:
                    markets.append("REB_OVER")
                if (tpm or 0) >= HIGH_VOLUME_3PM and r["fg3m"]["rank"] <= 8:
                    markets.append("3PM_OVER")
                score_rank = min(r["pts"]["rank"], r["pra"]["rank"])
                tier = None
                if markets:
                    best = min(r[MARKET_OF[m]]["rank"] for m in markets)
                    clean = cls == "available" and not st["listed"] and len(rows) >= USAGE_MIN_N
                    tier = "TIER_1_CONFLUENCE" if best <= 10 and clean else "TIER_2_FAVORABLE"
                elif absent and (13 <= score_rank <= 22 or (23 <= score_rank <= 24 and starters_out >= 2)):
                    # Vacuum override: scoring markets only; 25-30 is never allowed (no closing-line check exists)
                    markets = [m for m, k in (("PRA_OVER", "pra"), ("PTS_OVER", "pts")) if r[k]["rank"] == score_rank]
                    tier, best = "TIER_3_VACUUM_OVERRIDE", score_rank
                if not tier:
                    meta["rejected"]["opponent rank outside every trigger"] += 1
                    continue
                names = ", ".join(a["name"] for a in absent)
                top = min(markets, key=lambda m: r[MARKET_OF[m]]["rank"])
                k = MARKET_OF[top]
                rat = (f"{base:.1f}% usage (last {len(us)} games, minutes-weighted)"
                       + (f", {adj:.1f}% in {adj_n} games without {names}" if adj is not None else "")
                       + f"; {teams[oid].abbr} allows {r[k]['allowed']} {k.upper().replace('FG3M', '3PM')} per game to "
                         f"listed {grp}s (rank {r[k]['rank']} of 30: {matchup_tier(r[k]['rank']).split(': ')[1]}).")
                out["candidates"].append({
                    "player": players[pid].name, "player_id": pid, "team": teams[tid].abbr, "opponent": teams[oid].abbr,
                    "game_id": g.id, "matchup_pos": grp,
                    "status": "PROBABLE" if cls == "probable" else "AVAILABLE",
                    "usage_pct": {"baseline": round(base, 1), "adjusted": None if adj is None else round(adj, 1)},
                    "injury_catalyst": {"active": bool(absent),
                                        "notes": (f"Out or doubtful: {names}. Adjusted usage from {adj_n} games without "
                                                  "them." + ("" if adj is not None else " Too few games for an adjustment."))
                                        if absent else "No rotation player out."},
                    "opp_dvp": {CONTRACT_STAT[k]: r[k] for k in STATS},
                    "target_markets": markets, "tier": tier, "rationale": rat})
    out["candidates"].sort(key=lambda c: (TIERS[c["tier"]], -max(c["usage_pct"]["baseline"], c["usage_pct"]["adjusted"] or 0)))
    meta["rejected"] = dict(meta["rejected"])
    return {**out, "screen": meta}


STAT_SQL = {"player_pts": "pts", "player_reb": "reb", "player_ast": "ast", "player_fg3m": "fg3m", "player_pra": "pra"}


def history_check(s, start: date, end: date) -> dict:
    """Replay the screen on past slates and grade the lines it would have pointed at, against what the same pregame
    editions approved without it. Reads stored records only; nothing is written. For each game: the latest edition
    published before tipoff; the injury report as it stood at the slate's first tipoff; box scores before the date.
    Returns counts, hit rate, average model estimate, average break-even and return per 1-unit stake at the stored
    price, for (a) every approved over and (b) approved overs on screen targets, plus (c) screen targets on any line."""
    from sqlalchemy import func
    from .db import Edition, Selection
    from .research import QUALIFIED
    groups: dict[str, list] = {k: [] for k in (
        "all_overs", "all_overs_on_screen", "all_overs_not_on_screen", "approved_overs", "approved_overs_on_screen",
        "approved_overs_not_on_screen", "approved_80_on_screen", "approved_80_not_on_screen")}
    by_tier: dict[str, list] = defaultdict(list)
    dates, d = [], start
    while d <= end:
        games = list(s.scalars(select(Game).where(Game.game_date == d, Game.status == "final",
                                                  Game.box_ingested_at.is_not(None), Game.tipoff_utc.is_not(None))))
        if games:
            first = min(g.tipoff_utc for g in games)
            res = screen(s, d, as_of=first)
            tg = targets(res)
            if res["screen"]["injury_report_at"] is None:
                tg = {}
            n_sel = 0
            for g in games:
                eid = s.scalar(select(func.max(Selection.edition_id)).join(Edition, Edition.id == Selection.edition_id)
                               .where(Selection.game_id == g.id, Edition.published_at < g.tipoff_utc))
                if eid is None:
                    continue
                box = {b.player_id: b for b in s.scalars(select(PlayerBox).where(PlayerBox.game_id == g.id, PlayerBox.minutes > 0))}
                seen = set()
                for x in s.scalars(select(Selection).where(Selection.edition_id == eid, Selection.game_id == g.id,
                                                           Selection.subject_type == "player", Selection.side == "over",
                                                           Selection.market.in_(list(STAT_SQL)))):
                    stat = STAT_SQL[x.market]
                    b = box.get(x.subject_id)
                    k = (x.subject_id, x.market, x.line)
                    if b is None or x.prob is None or x.price_american is None or x.line is None or k in seen:
                        continue
                    seen.add(k)
                    val = b.pts + b.reb + b.ast if stat == "pra" else getattr(b, stat)
                    if val == x.line:
                        continue
                    pay = x.price_american / 100 if x.price_american > 0 else 100 / -x.price_american
                    row = (int(val > x.line), x.prob, 1 / (1 + pay), pay)
                    on = (x.subject_id, stat) in tg
                    ok = x.classification in QUALIFIED
                    n_sel += 1
                    side = "on_screen" if on else "not_on_screen"
                    groups["all_overs"].append(row)
                    groups[f"all_overs_{side}"].append(row)
                    if ok:
                        groups["approved_overs"].append(row)
                        groups[f"approved_overs_{side}"].append(row)
                        if x.prob >= 0.8:
                            groups[f"approved_80_{side}"].append(row)
                        if on:
                            by_tier[tg[(x.subject_id, stat)]].append(row)
            dates.append({"date": d.isoformat(), "games": len(games), "candidates": len(res["candidates"]),
                          "injury_report": res["screen"]["injury_report_at"], "lines": n_sel})
        d = d.fromordinal(d.toordinal() + 1)

    def summ(rows):
        if not rows:
            return {"n": 0}
        n = len(rows)
        return {"n": n, "hit_rate": round(sum(r[0] for r in rows) / n, 3),
                "avg_model": round(sum(r[1] for r in rows) / n, 3),
                "avg_breakeven": round(sum(r[2] for r in rows) / n, 3),
                "hit_minus_breakeven": round(sum(r[0] - r[2] for r in rows) / n, 3),
                "return_per_unit": round(sum(r[3] if r[0] else -1 for r in rows) / n, 3)}
    return {"start": start.isoformat(), "end": end.isoformat(), "dates": dates,
            "groups": {k: summ(v) for k, v in groups.items()}, "by_tier": {k: summ(v) for k, v in by_tier.items()},
            "notes": ["Lines of one player and game are strongly correlated; the effective sample is far smaller than n.",
                      "A date without a stored injury report has no screen targets (the screen cannot run without one).",
                      "Prices are the stored pregame quotes; a real book's prices differ."]}


def targets(result: dict) -> dict[tuple[int, str], str]:
    """(player_id, stat) -> tier for every candidate's target markets."""
    return {(c["player_id"], MARKET_OF[m]): c["tier"] for c in result["candidates"] for m in c["target_markets"]}


__all__ = ["screen", "dvp_table", "targets", "matchup_tier", "history_check"]
