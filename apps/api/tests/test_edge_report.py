"""Ultimate Edge M1 (D-055): the stored edge report. Pregame editions only, DNP void, push excluded, one record per line,
append-only rows, newest row per date, exact combination across dates. All games, players, prices and model outputs
here are SYNTHETIC test data."""
import json
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, text

from conftest import seed_synthetic
from gizer import db as gdb
from gizer import edge_report as ER
from gizer import jarvis_tools as T
from gizer.security import _ph

ST: dict = {}


def _sel(s, eid, g, pid, tid, market, side, line, prob, price, *, book="Kalshi", cls="standard"):
    be = 100 / (100 + price) if price > 0 else -price / (-price + 100)
    s.add(gdb.Selection(edition_id=eid, game_id=g.id, game_date=g.game_date, key=f"{g.id}:{market}:{pid}:{side}:{book}:{line}:{eid}",
                        market=market, subject_type="player", subject_id=pid, subject_name=f"P{pid}", team_id=tid,
                        side=side, line=line, price_american=price, book=book, projection=10.0, prob=prob,
                        breakeven=be, edge=prob - be, sample_size=30, evidence_score=80, classification=cls,
                        rejection_reasons=[], evidence={}))


@pytest.fixture(scope="module")
def app(db):
    seed_synthetic(n_days=12)
    with gdb.session_scope() as s:
        s.add(gdb.User(email="owner@test.local", password_hash=_ph.hash("correct horse battery"), role="owner"))
        g = s.scalars(select(gdb.Game).where(gdb.Game.status == "final").order_by(gdb.Game.game_date.desc(), gdb.Game.id)).first()
        d = g.game_date
        box = {b.player_id: b for b in s.scalars(select(gdb.PlayerBox).where(gdb.PlayerBox.game_id == g.id))}
        home = [p for p, b in box.items() if b.team_id == g.home_team_id]
        p1, p2, p3 = home[0], home[1], home[2]
        box[p3].minutes = 0.0                                                   # did not play: void
        pts1 = box[p1].pts
        mk = lambda kind, ver, at: gdb.Edition(game_date=d, kind=kind, version=ver, key=f"{d:%Y%m%d}-v{ver}-er",  # noqa: E731
                                                summary={}, changes=[], content_sha256="x", published_at=at)
        pre, late = mk("morning", 1, g.tipoff_utc - timedelta(hours=3)), mk("update", 2, g.tipoff_utc + timedelta(minutes=5))
        s.add_all([pre, late])
        s.flush()
        _sel(s, pre.id, g, p1, g.home_team_id, "player_pts", "over", pts1 - 0.5, 0.80, -300)            # win
        _sel(s, pre.id, g, p1, g.home_team_id, "player_pts", "over", pts1 - 0.5, 0.80, -400, book="DraftKings")  # same line: dropped
        _sel(s, pre.id, g, p1, g.home_team_id, "player_pts", "over", pts1 + 0.5, 0.40, 150)              # loss
        _sel(s, pre.id, g, p1, g.home_team_id, "player_pts", "under", float(pts1), 0.5, -110)             # push: excluded
        _sel(s, pre.id, g, p2, g.home_team_id, "player_reb", "under", box[p2].reb + 0.5, 0.60, -150, cls="rejected")  # win
        _sel(s, pre.id, g, p3, g.home_team_id, "player_pts", "over", 0.5, 0.9, -500)                      # DNP: void
        _sel(s, late.id, g, p1, g.home_team_id, "player_pts", "over", pts1 - 0.5, 0.99, -300)            # after tipoff: ignored
        ST.update(d=d, g=g.id, pre=pre.id)
    from gizer.api import app as a_
    return a_


def test_build_counts_and_sums(app):
    with gdb.session_scope() as s:
        r = ER.build(s, ST["d"])
    assert r["edition_ids"] == [ST["pre"]]                           # the edition after tipoff is never read
    assert r["counts"]["void_dnp"] == 1 and r["counts"]["push"] == 1 and r["lines"] == 3
    a = r["segments"]["all"]
    assert a["n"] == 3 and a["hits"] == 2
    assert a["ret"] == pytest.approx(100 / 300 - 1 + 100 / 150)       # Kalshi -300 win, +150 loss, -150 win
    assert r["segments"]["approved"]["n"] == 2 and r["segments"]["not_approved"]["n"] == 1
    assert r["segments"]["approved_80"]["n"] == 1 and r["segments"]["approved_80"]["hits"] == 1
    assert r["per_game"][ST["g"]]["all"]["n"] == 3


def test_store_is_append_only_and_newest_wins(app):
    first = ER.store(ST["d"])
    second = ER.store(ST["d"])
    assert first["stored"] and second["stored"] and second["id"] > first["id"]
    with gdb.session_scope() as s:
        assert [r.id for r in ER.latest_rows(s, ST["d"], ST["d"])] == [second["id"]]
    with pytest.raises(Exception, match="immutable"):
        with gdb.session_scope() as s:
            s.execute(text("update edge_reports set lines = 0"))


def test_report_combines_and_states_limits(app):
    with gdb.session_scope() as s:
        r = ER.report(s, ST["d"] - timedelta(days=1), ST["d"])
    assert r["dates"] == 1 and r["lines"] == 3
    a = r["segments"]["all"]
    assert a["hit_rate"] == round(2 / 3, 4) and a["lines"] == 3
    assert r["intervals"]["all"] is None                              # fewer than 10 games: no interval is claimed
    assert any("break-even" in n for n in r["notes"])
    assert ER.store(ST["d"] + timedelta(days=400))["stored"] is False


def test_route_and_jarvis_tool_are_read_only(app):
    c = TestClient(app)
    r = c.post("/api/v1/auth/login", json={"email": "owner@test.local", "password": "correct horse battery"})
    c.headers["X-CSRF-Token"] = r.json()["csrf"]
    j = c.get(f"/api/v1/edge-report?start={ST['d']}&end={ST['d']}").json()
    assert j["lines"] == 3 and j["segments"]["all"]["lines"] == 3
    assert not T.BY_NAME["get_edge_report"].writes
    t = T.execute("get_edge_report", {"start": ST["d"].isoformat(), "end": ST["d"].isoformat()}, {})
    body = json.loads(t["content"])
    assert t["ok"] and "approved" in body["segments"] and "report_ids" not in body
    assert T.execute("get_edge_report", {"days": 5000}, {})["ok"] is False
