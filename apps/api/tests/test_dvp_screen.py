"""D-054 DvP + usage screen (owner strategy). The three gates, the vacuum adjustment, the fade guardrail, the ticket
builder option and the read-only route. All players, games, usage and allowances here are SYNTHETIC test data."""
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select, text

from conftest import SLATE, add_injuries, seed_synthetic
from gizer import api_parlay as AP
from gizer import db as gdb
from gizer import dvp
from gizer.security import _ph

ST: dict = {}
NOON = datetime(SLATE.year, SLATE.month, SLATE.day, 17, 0, tzinfo=timezone.utc)
POS = ["G", "G", "F", "F", "C", "G", "F", "C"]


@pytest.fixture(scope="module")
def app(db):
    st = seed_synthetic(n_days=40)
    T, P = st["teams"], st["players"]
    soft_g, soft_g2, hard, star_team = T[1], T[3], T[5], T[2]
    with gdb.session_scope() as s:
        s.add(gdb.User(email="owner@test.local", password_hash=_ph.hash("correct horse battery"), role="owner"))
        for t in T:
            for i, pid in enumerate(P[t]):
                s.get(gdb.Player, pid).position = POS[i]
        idx = {pid: i for t in T for i, pid in enumerate(P[t])}
        for b in s.scalars(select(gdb.PlayerBox)):
            i = idx[b.player_id]
            b.usage = 30.0 if i == 0 else 18.0 if i == 1 else 15.0
            b.starter = i < 5
            if POS[i] == "G" and b.opp_team_id == soft_g:
                b.pts += 15                                     # the softest defence against guards
            if POS[i] == "G" and b.opp_team_id == soft_g2:
                b.pts += 10
            if POS[i] == "G" and b.opp_team_id == hard:
                b.pts, b.reb, b.ast, b.fg3m = 0, 0, 0, 0        # the toughest
        # vacuum: the star of `star_team` missed his team's last 4 games; his teammate's usage rose to 30 in them
        gids = list(s.scalars(select(gdb.PlayerBox.game_id).where(gdb.PlayerBox.team_id == star_team)
                              .group_by(gdb.PlayerBox.game_id).order_by(func.max(gdb.PlayerBox.game_date).desc()).limit(4)))
        star, mate = P[star_team][0], P[star_team][1]
        for b in s.scalars(select(gdb.PlayerBox).where(gdb.PlayerBox.game_id.in_(gids))):
            if b.player_id == star:
                s.delete(b)
            elif b.player_id == mate:
                b.usage = 30.0
        mv = gdb.ModelVersion(family="player_test", name="synthetic", version="t1", status="production", params={}, created_by="test")
        s.add(mv)
        s.flush()
        eid = s.scalar(text("select nextval('editions_id_seq')"))
        s.add(gdb.Edition(id=eid, game_date=SLATE, kind="morning", version=1, key=f"{SLATE:%Y%m%d}-v1-dvp", summary={},
                          changes=[], content_sha256="x"))
        sels = {}
        for name, pid, tid, market in (("target", P[T[0]][0], T[0], "player_pts"), ("off", P[T[0]][2], T[0], "player_reb")):
            x = gdb.Selection(edition_id=eid, game_id="S0", game_date=SLATE, key=f"S0:{market}:{pid}", market=market,
                              subject_type="player", subject_id=pid, subject_name=f"P{pid}", team_id=tid, side="over",
                              line=9.5, price_american=-300, book="Kalshi", model_version_id=mv.id, projection=14.0,
                              prob=0.85, prob_low=0.8, prob_high=0.88, breakeven=0.75, edge=0.1, sample_size=40,
                              evidence_score=85, classification="standard", rejection_reasons=[],
                              evidence={"main_line": True, "market_label": f"P{pid} over 9.5", "game_label": "S0",
                                        "origin": "provider", "components": [], "supporting": [], "opposing": [],
                                        "context": {"usage_l10": 30.0, "usage_n": 10, "proj_min": 34.0}})
            s.add(x)
            s.flush()
            sels[name] = x.id
        s.add(gdb.ProviderCall(provider="espn", endpoint="/x", status=200, ok=True, duration_ms=1, called_at=gdb.utcnow()))
    add_injuries([(star, "Synthetic Star", star_team, "Out"),
                  (P[T[6]][0], "Synthetic Questionable", T[6], "Questionable")])
    ST.update(T=T, P=P, star=star, mate=mate, sels=sels)
    from gizer.api import app as a_
    return a_


def run():
    with gdb.session_scope() as s:
        return dvp.screen(s, SLATE)


def test_dvp_ranks_are_a_full_ordering(app):
    T = ST["T"]
    with gdb.session_scope() as s:
        t = dvp.dvp_table(s, SLATE)
    assert sorted(t["ranks"][x]["G"]["pts"]["rank"] for x in T) == list(range(1, 31))
    assert t["ranks"][T[1]]["G"]["pts"]["rank"] == 1 and t["ranks"][T[3]]["G"]["pts"]["rank"] == 2
    assert t["ranks"][T[5]]["G"]["pra"]["rank"] == 30


def test_gates_and_contract(app):
    T, P = ST["T"], ST["P"]
    r = run()
    by = {c["player_id"]: c for c in r["candidates"]}
    c = by[P[T[0]][0]]                                       # 30% usage guard facing the softest guard defence
    assert c["matchup_pos"] == "G" and c["opp_dvp"]["pts"]["rank"] == 1 and "PTS_OVER" in c["target_markets"]
    assert c["tier"] == "TIER_1_CONFLUENCE" and c["status"] == "AVAILABLE" and c["usage_pct"]["adjusted"] is None
    assert set(c) >= {"player", "team", "opponent", "matchup_pos", "status", "usage_pct", "injury_catalyst", "opp_dvp",
                      "target_markets", "tier", "rationale"}
    assert set(c["opp_dvp"]) == {"pts", "reb", "ast", "three_pm", "pra"}
    assert all(c["usage_pct"]["baseline"] >= 25 or (c["usage_pct"]["adjusted"] or 0) >= 25 for c in r["candidates"])
    assert not any(P[t][i] in by for t in T for i in range(2, 8))   # 15% usage never passes Gate 2


def test_out_doubtful_dropped_questionable_flagged(app):
    T, P = ST["T"], ST["P"]
    r = run()
    ids = {c["player_id"] for c in r["candidates"]}
    assert ST["star"] not in ids and P[T[6]][0] not in ids
    assert [f["status"] for f in r["screen"]["flagged_questionable"]] == ["Questionable"]


def test_vacuum_adjusted_usage(app):
    r = run()
    c = next(c for c in r["candidates"] if c["player_id"] == ST["mate"])
    assert c["usage_pct"]["baseline"] < 25 and c["usage_pct"]["adjusted"] == 30.0   # unlocked only by the vacuum
    assert c["injury_catalyst"]["active"] and "4 games" in c["injury_catalyst"]["notes"]
    assert any(v["absent"][0]["player_id"] == ST["star"] for v in r["screen"]["vacuums"])
    assert c["opp_dvp"]["pts"]["rank"] == 2 and "PTS_OVER" in c["target_markets"]


def test_fade_zone_is_never_a_candidate(app):
    T, P = ST["T"], ST["P"]
    r = run()
    assert P[T[4]][0] not in {c["player_id"] for c in r["candidates"]}   # faces the rank-30 guard defence
    assert r["screen"]["rejected"].get("opponent rank outside every trigger", 0) >= 1


def test_builder_screen_option(app, monkeypatch):
    monkeypatch.setattr(AP, "utcnow", lambda: NOON)
    opts = dict(date=SLATE.isoformat(), legs=2, min_prob=0.8, max_per_game=2, max_expected_margin=None,
                max_slips_per_player=None, skip_returning=False, min_usage=None, min_minutes=None)
    with gdb.session_scope() as s:
        plain = AP.build_ticket(s, AP.TicketBody(**opts))
        screened = AP.build_ticket(s, AP.TicketBody(**opts, screen="dvp_usage"))
    assert {leg["selection_id"] for leg in plain["legs"]} == set(ST["sels"].values())
    assert [leg["selection_id"] for leg in screened["legs"]] == [ST["sels"]["target"]]
    assert screened["legs"][0]["screen_tier"] == "TIER_1_CONFLUENCE"
    assert screened["excluded"]["not a DvP + usage screen target"] == 1
    assert any("DvP + usage screen" in r for r in screened["rules"])


def test_route_is_read_only_and_history_check_runs(app):
    c = TestClient(app)
    r = c.post("/api/v1/auth/login", json={"email": "owner@test.local", "password": "correct horse battery"})
    c.headers["X-CSRF-Token"] = r.json()["csrf"]
    with gdb.session_scope() as s:
        before = s.scalar(select(func.count()).select_from(gdb.ScannerRecord))
    j = c.get(f"/api/v1/parlay/screener/dvp-usage?date={SLATE.isoformat()}").json()
    assert j["slate_date"] == SLATE.isoformat() and j["candidates"] and "screen" in j
    with gdb.session_scope() as s:
        assert s.scalar(select(func.count()).select_from(gdb.ScannerRecord)) == before
        h = dvp.history_check(s, SLATE - timedelta(days=3), SLATE - timedelta(days=1))
    assert set(h["groups"]) >= {"all_overs", "approved_overs_on_screen"} and h["notes"]
