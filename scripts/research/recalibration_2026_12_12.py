"""Experiment 2026-12-12 (no change shipped): recalibrate player probabilities at real market lines.
Run from apps/api with GIZER_DATABASE_URL set: PYTHONPATH=. .venv/bin/python ../../scripts/research/recalibration_2026_12_12.py
Record: docs/research/EXPERIMENT-RECALIBRATION.md"""
import numpy as np, pandas as pd
from datetime import date, timedelta
from sqlalchemy import select, func
from gizer.db import session_scope, Game, Edition, Selection, PlayerBox
from gizer.edge_report import _value
rows=[]
with session_scope() as s:
    d=date(2026,11,17)
    while d<=date(2026,12,11):
        for g in s.scalars(select(Game).where(Game.game_date==d, Game.status=="final", Game.box_ingested_at.is_not(None), Game.tipoff_utc.is_not(None))):
            eid=s.scalar(select(func.max(Selection.edition_id)).join(Edition,Edition.id==Selection.edition_id).where(Selection.game_id==g.id, Edition.published_at<g.tipoff_utc))
            if eid is None: continue
            box={b.player_id:b for b in s.scalars(select(PlayerBox).where(PlayerBox.game_id==g.id))}
            seen=set()
            for x in s.scalars(select(Selection).where(Selection.edition_id==eid, Selection.game_id==g.id, Selection.subject_type=="player").order_by(Selection.subject_id,Selection.market,Selection.line,Selection.side,(Selection.book=="Kalshi").desc(),Selection.id)):
                if x.prob is None or x.breakeven is None or x.line is None or x.price_american is None: continue
                k=(x.subject_id,x.market,x.line,x.side)
                if k in seen: continue
                seen.add(k); b=box.get(x.subject_id)
                if b is None or not b.minutes: continue
                v=_value(b,x.market.removeprefix("player_"))
                if v is None or v==x.line: continue
                win=int(v>x.line) if x.side=="over" else int(v<x.line)
                rows.append((d,g.id,x.prob,x.breakeven,win,x.side,x.classification in ("standard","high_confidence")))
        d+=timedelta(days=1)
df=pd.DataFrame(rows,columns=["d","g","p","be","y","side","ok"])
dates=sorted(df.d.unique()); cut=dates[len(dates)//2]
tr,te=df[df.d<cut],df[df.d>=cut]
print("fit dates",dates[0],"..",dates[len(dates)//2-1],len(tr),"| test",cut,"..",dates[-1],len(te))
lg=lambda p: np.log(np.clip(p,1e-4,1-1e-4)/(1-np.clip(p,1e-4,1-1e-4)))
from sklearn.linear_model import LogisticRegression
from sklearn.isotonic import IsotonicRegression
pl=LogisticRegression(C=1e6).fit(lg(tr.p.values).reshape(-1,1),tr.y)
iso=IsotonicRegression(out_of_bounds="clip",y_min=0.001,y_max=0.999).fit(tr.p,tr.y)
print("platt slope",round(pl.coef_[0][0],3),"intercept",round(pl.intercept_[0],3))
def br(p,y): return float(np.mean((p-y)**2))
for name,m in (("all",slice(None)),("approved",te.ok.values),("approved overs",(te.ok&(te.side=="over")).values)):
    t=te[m] if not isinstance(m,slice) else te
    pp=pl.predict_proba(lg(t.p.values).reshape(-1,1))[:,1]; pi=iso.predict(t.p)
    print(f"{name:15} n={len(t):6} Brier model {br(t.p,t.y):.4f} platt {br(pp,t.y):.4f} isotonic {br(pi,t.y):.4f} price {br(t.be,t.y):.4f} | hit {t.y.mean():.3f} model {t.p.mean():.3f} platt {pp.mean():.3f} be {t.be.mean():.3f}")
