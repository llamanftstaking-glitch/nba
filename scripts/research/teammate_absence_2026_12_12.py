"""Experiment 2026-12-12 (failed, not shipped): redistribute the projected minutes of ruled-out rotation players.
Run from apps/api with GIZER_DATABASE_URL set: PYTHONPATH=. .venv/bin/python ../../scripts/research/teammate_absence_2026_12_12.py
Record: docs/research/EXPERIMENT-TEAMMATE-ABSENCE.md"""
import numpy as np, pandas as pd
from gizer import modeling as M
from gizer.db import session_scope, InjurySnapshot, Game
from gizer import ingestion
from sqlalchemy import select
with session_scope() as s:
    pf = M.load_player_frame(s)
    games = {g.id: g for g in s.scalars(select(Game).where(Game.game_date >= pd.Timestamp("2026-11-24").date(), Game.status=="final"))}
    # point-in-time out/doubtful per game from the report as of 1 hour before tipoff
    pit = {}
    for gid, g in games.items():
        if g.tipoff_utc is None: continue
        av = ingestion.Availability(s, g.game_date, as_of=g.tipoff_utc - pd.Timedelta(hours=1))
        if av.at is None: continue
        pit[gid] = {pid for pid, i in av.by_player.items() if ingestion.availability_class(i.status) in ("out","doubtful")}
played = pf[pf.minutes > 0]
tg = pf[["game_id","team_id","game_date"]].drop_duplicates().sort_values(["team_id","game_date","game_id"])
tg["tidx"] = tg.groupby("team_id").cumcount()
post = M.player_post_state(pf); post["proj"] = 0.6*post.min_ewm + 0.4*post.min_l10
plt = played.merge(tg, on=["game_id","team_id","game_date"])
rows = []
for tid, g in tg.groupby("team_id"):
    app = {p: np.sort(h.tidx.to_numpy()) for p, h in plt[plt.team_id==tid].groupby("player_id")}
    for r in g.itertuples():
        rot = [p for p, arr in app.items() if np.searchsorted(arr, r.tidx) - np.searchsorted(arr, r.tidx-5) >= 3]
        for p in rot: rows.append((r.game_id, tid, p, r.game_date))
rot = pd.DataFrame(rows, columns=["game_id","team_id","player_id","game_date"])
# pre-game projection for every rotation player (incl. those who sit)
ps = post.sort_values("game_date")[["player_id","game_date","proj","n_games"]].rename(columns={"game_date":"gd"})
rot = rot.sort_values("game_date")
rot = pd.merge_asof(rot, ps.sort_values("gd"), left_on="game_date", right_on="gd", by="player_id", allow_exact_matches=False)
pset = set(zip(played.game_id, played.player_id))
rot["played"] = [ (g,p) in pset for g,p in zip(rot.game_id, rot.player_id)]
rot["listed_out"] = [ (p in pit.get(g, set())) if g in pit else None for g,p in zip(rot.game_id, rot.player_id)]
f = M.build_player_backtest_frame(pf)
def absent_minutes(rot, flag):
    a = rot[rot[flag] & (rot.proj >= M.MIN_PROJ_MINUTES)]
    return a.groupby(["game_id","team_id"]).proj.sum().rename("M")
def apply(f, Mser, g, de):
    x = f.merge(Mser, on=["game_id","team_id"], how="left"); x["M"] = x.M.fillna(0)
    w = x.proj_min**de; W = w.groupby([x.game_id, x.team_id]).transform("sum")
    x["adj"] = np.clip(x.proj_min + g*x.M*w/W, 0, 44); return x
rot["absent_proxy"] = ~rot.played
Mp = absent_minutes(rot, "absent_proxy")
t1, t2 = M._split_dates(f.game_date)
tr = f[f.game_date < t1]
cands = []
for g in np.arange(0,1.01,0.1):
    for de in (0,0.5,1,1.5,2):
        x = apply(tr,Mp,g,de); cands.append((g,de,float(np.mean(np.abs(x.minutes-x.adj)))))
best = min(cands, key=lambda r:r[2])
g, de = best[0], best[1]; print("fit gamma", round(g,1), "delta", de, "train MAE", round(best[2],3), "base", round(np.mean(np.abs(tr.minutes-tr.proj_min)),3))
ev = apply(f[f.game_date >= t2], Mp, g, de)
print("backtest eval minutes MAE", round(np.mean(np.abs(ev.minutes-ev.proj_min)),3), "->", round(np.mean(np.abs(ev.minutes-ev.adj)),3))
for st in ("pts","reb","ast","pra"): print("  ", st, round(np.mean(np.abs(ev[st]-ev[f"mu_{st}"])),3), "->", round(np.mean(np.abs(ev[st]-ev[f"rate_{st}"]*ev.adj)),3))
# strict point-in-time check on games with a stored pre-tip report
rot2 = rot[rot.game_id.isin(pit.keys())].copy(); rot2["listed"] = rot2.listed_out.astype(bool)
Ml = absent_minutes(rot2, "listed")
pt = apply(f[f.game_id.isin(pit.keys())], Ml, g, de)
print("point-in-time games", pt.game_id.nunique(), "rows", len(pt), "minutes MAE", round(np.mean(np.abs(pt.minutes-pt.proj_min)),3), "->", round(np.mean(np.abs(pt.minutes-pt.adj)),3))
for st in ("pts","reb","ast","pra"): print("  ", st, round(np.mean(np.abs(pt[st]-pt[f"mu_{st}"])),3), "->", round(np.mean(np.abs(pt[st]-pt[f"rate_{st}"]*pt.adj)),3))
aff = pt[pt.M>0]; print("rows with a listed absence", len(aff), "minutes MAE", round(np.mean(np.abs(aff.minutes-aff.proj_min)),3), "->", round(np.mean(np.abs(aff.minutes-aff.adj)),3), "bias", round((aff.minutes-aff.proj_min).mean(),2), "->", round((aff.minutes-aff.adj).mean(),2))
