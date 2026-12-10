"""Owner process checks (0.10.0, D-044): every check's pass/flag/fail/not_available paths on synthetic data, the read-only
guarantee, risk policy 1.5 (thin legs, slip tiers, slip_ready filters), the owner's real-slip log (append-only,
settlement from final boxes, batches of 20, never mixed into model performance) and authorisation.

All players, games, prices and model outputs here are SYNTHETIC test data."""
from datetime import timedelta
from types import SimpleNamespace as NS

import pandas as pd
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select, text

from conftest import SLATE, add_injuries, seed_synthetic
from gizer import db as gdb
from gizer import process as PC
from gizer import research as R
from gizer.security import _ph

ST: dict = {}
SEASON = "2025-26"


def login(app, email="owner@test.local", pw="correct horse battery"):
    c = TestClient(app)
    r = c.post("/api/v1/auth/login", json={"email": email, "password": pw})
    assert r.status_code == 200, r.text
    c.headers["X-CSRF-Token"] = r.json()["csrf"]
    return c


def _sel(s, eid, gid, market, pid, tid, side, line, prob, low, be, *, book="TestBook", ev=85, n=40, odds_id=None,
         subject_type="player", name=None, main=True):
    x = gdb.Selection(edition_id=eid, game_id=gid, game_date=SLATE, key=f"{gid}:{market}:{pid}:{side}:{book}:{line}"[:80],
                      market=market, subject_type=subject_type, subject_id=pid, subject_name=name or f"P{pid}", team_id=tid,
                      side=side, line=line, price_american=-150, book=book, odds_snapshot_id=odds_id,
                      model_version_id=ST["mv"], projection=10.0, prob=prob, prob_low=low, prob_high=min(0.99, prob + 0.03),
                      breakeven=be, edge=prob - be, sample_size=n, evidence_score=ev, classification="standard",
                      rejection_reasons=[], evidence={"main_line": main, "market_label": f"{name or pid} {side} {line}",
                                                      "game_label": gid, "origin": "provider", "components": [],
                                                      "supporting": [], "opposing": [],
                                                      "context": {"usage_l10": 25.0, "usage_n": 10}})
    s.add(x)
    s.flush()
    return x.id


@pytest.fixture(scope="module")
def app(db):
    st = seed_synthetic()
    now = gdb.utcnow()
    teams, players = st["teams"], st["players"]
    with gdb.session_scope() as s:
        s.add(gdb.User(email="owner@test.local", password_hash=_ph.hash("correct horse battery"), role="owner"))
        s.add(gdb.User(email="viewer@test.local", password_hash=_ph.hash("viewer password 123"), role="viewer"))
        mv = gdb.ModelVersion(family="player_test", name="synthetic", version="t1", status="production", params={}, created_by="test")
        tm = gdb.ModelVersion(family="team_game", name="synthetic_team", version="t1", status="production", params={}, created_by="test")
        s.add_all([mv, tm])
        s.flush()
        ST.update(mv=mv.id, tm=tm.id)
        eid = s.scalar(text("select nextval('editions_id_seq')"))
        s.add(gdb.Edition(id=eid, game_date=SLATE, kind="morning", version=1, key=f"{SLATE:%Y%m%d}-v1-pc", summary={},
                          changes=[], content_sha256="x"))
        g0, g1 = s.get(gdb.Game, "S0"), s.get(gdb.Game, "S1")
        h, a = players[g0.home_team_id], players[g0.away_team_id]
        h1 = players[g1.home_team_id]
        # a Kalshi contract with an order book observation for one leg
        s.add(gdb.KalshiMarket(ticker="KXTEST-PTS-1", event_ticker="KXTEST", series="KXNBAPTS", game_id="S0", kind="player",
                               market="player_pts", stat="pts", player_id=h[0], team_id=g0.home_team_id, threshold=4.5,
                               interpretation="normalized", title="synthetic", status="active"))
        s.add(gdb.KalshiSnapshot(ticker="KXTEST-PTS-1", yes_bid=0.80, yes_ask=0.82, no_bid=0.18, no_ask=0.20, yes_bid_size=30,
                                 yes_ask_size=500, status="active"))
        q = gdb.OddsSnapshot(game_id="S0", market="player_pts", subject_type="player", subject_id=h[0], side="over", line=4.5,
                             price_american=-450, book="Kalshi", provider="kalshi", source_ref="KXTEST-PTS-1")
        s.add(q)
        s.flush()
        ids = {
            "pts_kalshi": _sel(s, eid, "S0", "player_pts", h[0], g0.home_team_id, "over", 4.5, 0.83, 0.80, 0.70, book="Kalshi", odds_id=q.id),
            "reb_backed": _sel(s, eid, "S0", "player_reb", a[0], g0.away_team_id, "under", 12.5, 0.79, 0.76, 0.70),
            "reb_unbacked": _sel(s, eid, "S0", "player_reb", a[1], g0.away_team_id, "under", 12.5, 0.79, 0.72, 0.70),
            "stl_thin": _sel(s, eid, "S0", "player_stl", h[1], g0.home_team_id, "over", 0.5, 0.85, 0.80, 0.70),
            "fg3m_thin": _sel(s, eid, "S0", "player_fg3m", h[2], g0.home_team_id, "over", 0.5, 0.91, 0.88, 0.80),
            "ast_six": _sel(s, eid, "S1", "player_ast", h1[0], g1.home_team_id, "over", 1.5, 0.92, 0.90, 0.80),
            "same_player": _sel(s, eid, "S0", "player_ast", h[0], g0.home_team_id, "over", 1.5, 0.81, 0.78, 0.70),
            "ml_home": _sel(s, eid, "S0", "moneyline", g0.home_team_id, g0.home_team_id, "home", None, 0.70, 0.66, 0.60,
                            subject_type="team", name="Home"),
            "ml_s1": _sel(s, eid, "S1", "moneyline", g1.away_team_id, g1.away_team_id, "away", None, 0.52, 0.48, 0.50,
                          subject_type="team", name="Away"),
        }
        s.add(gdb.Prediction(game_id="S0", game_date=SLATE, subject_type="game", subject_id=None, stat="margin",
                             model_version_id=tm.id, mean=-12.0, dist={"family": "normal", "mu": -12.0, "sd": 12.0},
                             p10=-27, p50=-12, p90=3, features={}, data_cutoff=now, edition_key="pc"))
        s.add(gdb.LineupSnapshot(game_id="S0", team_id=g0.home_team_id, status="confirmed", source="synthetic", signature="x",
                                 players=[]))
        s.add(gdb.ProviderCall(provider="espn", endpoint="/x", status=200, ok=True, duration_ms=1, called_at=now))
    add_injuries([(a[1], "Synthetic Questionable", teams[1], "Questionable")], at=now)
    ST.update(st=st, ids=ids, h=h, a=a, g0=("S0", g0.home_team_id, g0.away_team_id), now=now)
    from gizer.api import app as a_
    return a_


def G(gid="S0"):
    return NS(id=gid, game_date=SLATE, home_team_id=ST["g0"][1], away_team_id=ST["g0"][2])


def frame(rows):
    """rows: list of (pts, is_home); season 2025-26, oldest first."""
    df = pd.DataFrame([{"season": SEASON, "is_home": h, "pts": v, "reb": 5, "ast": 3} for v, h in rows])
    return df


def leg(**kw):
    base = {"leg_id": 1, "player_id": 999001, "team_id": ST["g0"][1], "stat": "pts", "market": "player_pts", "side": "over",
            "line": 15.5, "label": "Synthetic leg", "selection": None, "book": "TestBook", "model_note": None}
    base.update(kw)
    return base


def ctx():
    s = gdb.get_engine()  # noqa: F841  (engine exists)
    sess = gdb._Session()
    return sess, PC.Ctx(sess)


# ---------------------------------------------------------------- per-check unit tests (synthetic frames injected)
def test_step2_last20(app):
    s, cx = ctx()
    try:
        cx._frames[(999001, SLATE)] = frame([(10, True)] * 30 + [(20, True)] * 20)      # hot: last 20 at 20, long-term 14
        r = PC.step2_recent_form(cx, leg(line=17.5), G())
        assert r["status"] == "flag" and "streak" in r["detail"] and r["data"]["hits"] == 20 and r["data"]["n"] == 20
        assert r["data"]["l20_avg"] == 20.0 and r["data"]["long_term_avg"] == 14.0
        assert PC.step2_recent_form(cx, leg(line=8.5), G())["status"] == "pass"           # line under the long-term average
        assert PC.step2_recent_form(cx, leg(line=25.5), G())["status"] == "flag"          # 0 of 20
        assert PC.step2_recent_form(cx, leg(line=25.5, side="under"), G())["status"] == "pass"
        cx._frames[(999001, SLATE)] = frame([(10, True)] * 6)
        r = PC.step2_recent_form(cx, leg(line=8.5), G())
        assert r["status"] == "not_available" and r["data"]["n"] == 6
    finally:
        s.close()


def test_step3_venue(app):
    s, cx = ctx()
    try:
        cx._frames[(999001, SLATE)] = frame([(5, True), (25, False)] * 10)               # weak at home, tonight is home
        r = PC.step3_venue(cx, leg(line=15.5), G())
        assert r["status"] == "flag" and r["data"]["venue_hit_rate"] == 0.0 and r["data"]["season_hit_rate"] == 0.5
        r = PC.step3_venue(cx, leg(line=15.5, team_id=ST["g0"][2]), G())                  # away team: strong away split
        assert r["status"] == "pass" and r["data"]["venue"] == "away"
        cx._frames[(999001, SLATE)] = frame([(5, True)] * 4 + [(25, False)] * 10)
        assert PC.step3_venue(cx, leg(line=15.5), G())["status"] == "not_available"
    finally:
        s.close()


def test_step4_league_rank(app):
    s, cx = ctx()
    try:
        rows = []
        for p in range(12):
            rows += [{"player_id": 100 + p, "opp_team_id": 1, "game_id": f"g{i}", "pts": 10 + p} for i in range(10)]
        rows += [{"player_id": 999001, "opp_team_id": 1, "game_id": f"g{i}", "pts": 40} for i in range(10)]
        rows += [{"player_id": 999002, "opp_team_id": 1, "game_id": f"g{i}", "pts": 50} for i in range(5)]
        cx._season_box[(SEASON, SLATE)] = pd.DataFrame(rows)
        r = PC.step4_league_rank(cx, leg(side="under"), G())
        assert r["status"] == "flag" and r["data"]["rank"] == 1 and "League leader" in r["detail"]
        assert PC.step4_league_rank(cx, leg(side="over"), G())["status"] == "pass"
        r = PC.step4_league_rank(cx, leg(player_id=110, side="under"), G())
        assert r["status"] == "flag" and r["data"]["rank"] == 3                          # top five
        r = PC.step4_league_rank(cx, leg(player_id=106, side="under"), G())
        assert r["status"] == "pass" and r["data"]["rank"] == 7
        assert PC.step4_league_rank(cx, leg(player_id=999002, side="under"), G())["status"] == "not_available"  # 5 games
        assert PC.step4_league_rank(cx, leg(player_id=1, side="under"), G())["status"] == "not_available"
    finally:
        s.close()


def test_step5_defence(app):
    s, cx = ctx()
    try:
        opp = ST["g0"][2]
        drtg = {opp: 105.0, **{9000 + i: 110.0 + i for i in range(29)}}
        cx._defence[(SEASON, SLATE)] = {"drtg": drtg, "n": {opp: 20}}
        rows = [{"player_id": 1, "opp_team_id": t, "game_id": f"{t}-{i}", "pts": 100 + (t % 7), "ast": 20, "reb": 40}
                for t in list(drtg) for i in range(6)]
        cx._season_box[(SEASON, SLATE)] = pd.DataFrame(rows)
        r = PC.step5_defence(cx, leg(), G())
        assert r["status"] == "flag" and r["data"]["measure"] == "team_defensive_rating" and r["data"]["defensive_rating_rank"] == 1
        assert "position-group" in r["data"]["positional_defence"] and r["data"]["stat_allowed_per_game"] is not None
        assert PC.step5_defence(cx, leg(side="under"), G())["status"] == "pass"
        assert PC.step5_defence(cx, leg(stat="reb", market="player_reb"), G())["status"] == "pass"   # not a scoring/assist leg
        cx._defence[(SEASON, SLATE)] = {"drtg": {}, "n": {}}
        r = PC.step5_defence(cx, leg(), G())
        assert r["data"]["measure"] == "team_allowed_per_game" and "allowed per game" in r["detail"]
        cx._season_box[(SEASON, SLATE)] = pd.DataFrame(columns=["player_id", "opp_team_id", "game_id", "pts"])
        assert PC.step5_defence(cx, leg(), G())["status"] == "not_available"
    finally:
        s.close()


def test_step6_minutes(app, monkeypatch):
    from gizer import minutes
    s, cx = ctx()
    try:
        monkeypatch.setattr(minutes, "slate_minutes", lambda *a, **k: {"items": [{"proj_min": 31.0, "proj_min_low": 18.0, "proj_min_high": 36.0, "l10": 30.0}]})
        assert PC.step6_minutes(cx, leg(), G())["status"] == "flag"
        monkeypatch.setattr(minutes, "slate_minutes", lambda *a, **k: {"items": [{"proj_min": 34.0, "proj_min_low": 27.0, "proj_min_high": 39.0}]})
        assert PC.step6_minutes(cx, leg(), G())["status"] == "info"
        monkeypatch.setattr(minutes, "slate_minutes", lambda *a, **k: {"items": [{"proj_min": 34.0, "proj_min_low": None}]})
        r = PC.step6_minutes(cx, leg(), G())
        assert r["status"] == "info" and "no uncertainty band" in r["detail"]
        monkeypatch.setattr(minutes, "slate_minutes", lambda *a, **k: {"items": []})
        assert PC.step6_minutes(cx, leg(), G())["status"] == "not_available"
    finally:
        s.close()


def test_step7_blowout(app):
    s, cx = ctx()
    try:
        cx._frames[(999001, SLATE)] = frame([(15, True)] * 20)
        r = PC.step7_blowout(cx, leg(line=15.5), G())                                   # home projected -12
        assert r["status"] == "flag" and r["data"]["projected_margin"] == -12.0
        assert PC.step7_blowout(cx, leg(line=12.5), G())["status"] == "pass"             # under his season average
        assert PC.step7_blowout(cx, leg(line=15.5, side="under"), G())["status"] == "pass"
        r = PC.step7_blowout(cx, leg(line=15.5, team_id=ST["g0"][2]), G())               # the favourite's player
        assert r["status"] == "pass" and r["data"]["projected_margin"] == 12.0
        assert PC.step7_blowout(cx, leg(), G("S3"))["status"] == "not_available"         # no stored margin projection
    finally:
        s.close()


def _form(team, w10, full=(0, 0), home=(5, 5), away=(5, 5), keys=None, streak="W1"):
    rec = lambda w, n: {"wins": w, "losses": n - w, "games": n}  # noqa: E731
    return {"team_id": 0, "team": team, "season": SEASON, "season_record": rec(w10, 10), "last10": rec(w10, 10),
            "last10_full_strength": rec(*full), "streak": streak, "home_record": rec(home[0], home[0] + home[1]),
            "away_record": rec(away[0], away[0] + away[1]), "key_players": keys or []}


def test_step8_momentum_counts_full_strength_games(app):
    s, cx = ctx()
    try:
        g = G()
        cx._form[(g.home_team_id, SLATE)] = _form("HOM", 7, full=(3, 5), keys=[{"player_id": 1, "name": "A", "injury_status": None}])
        r = PC.step8_momentum(cx, g.home_team_id, g)
        assert r["status"] == "info" and "7-3" in r["detail"] and "3-2" in r["detail"]
        real = PC.Ctx(s).form(g.home_team_id, SLATE)                                     # real seeded data
        assert real["last10"]["games"] == 10 and len(real["key_players"]) == 3
        assert real["last10_full_strength"]["games"] <= 10
    finally:
        s.close()


def test_step9_floors_and_backed():
    T = lambda p, low=0.7, be=0.7, ev=85, n=40: NS(prob=p, prob_low=low, breakeven=be, evidence_score=ev, sample_size=n,  # noqa: E731
                                                     classification="standard")
    assert PC.step9_floor(None, {"selection": T(0.81)}, 4)["status"] == "pass"
    assert PC.step9_floor(None, {"selection": T(0.79, low=0.76)}, 3)["status"] == "pass"           # backed 78-79%
    assert PC.step9_floor(None, {"selection": T(0.79, low=0.74)}, 3)["status"] == "fail"           # not backed
    assert PC.step9_floor(None, {"selection": T(0.79, low=0.76, ev=79)}, 3)["status"] == "fail"    # evidence < 80
    assert PC.step9_floor(None, {"selection": T(0.79, low=0.76, n=19)}, 3)["status"] == "fail"     # sample < 20
    assert PC.step9_floor(None, {"selection": T(0.77, low=0.76)}, 3)["status"] == "fail"           # below 78%
    assert PC.step9_floor(None, {"selection": T(0.91)}, 6)["status"] == "pass"
    assert PC.step9_floor(None, {"selection": T(0.89)}, 6)["status"] == "fail"
    assert PC.step9_floor(None, {"selection": T(0.60)}, 2)["status"] == "info"
    assert PC.step9_floor(None, {"selection": None, "model_note": "no model"}, 3)["status"] == "not_available"


def test_order_book(app):
    s, cx = ctx()
    try:
        with gdb.session_scope() as ss:
            oid = ss.get(gdb.Selection, ST["ids"]["pts_kalshi"]).odds_snapshot_id
        x = NS(odds_snapshot_id=oid)
        r = PC.order_book(cx, leg(book="Kalshi", selection=x, side="over"), 11)
        assert r["status"] == "pass" and r["data"]["size_at_best_ask"] == 500 and r["data"]["spread"] == 0.02
        assert r["data"]["estimated_fee_per_contract"] == round(0.07 * 0.82 * 0.18, 4) and "not verified" in r["data"]["fee_note"]
        r = PC.order_book(cx, leg(book="Kalshi", selection=x, side="under"), 11)            # NO side: depth is the YES bid size
        assert r["status"] == "flag" and r["data"]["contract_side"] == "no" and r["data"]["size_at_best_ask"] == 30
        r = PC.order_book(cx, leg(book="DraftKings"), 11)
        assert r["status"] == "info" and "no order book" in r["detail"]
        assert PC.order_book(cx, leg(book="Kalshi", selection=None), 11)["status"] == "not_available"
    finally:
        s.close()


def test_thin_leg_news_and_timing(app):
    s, cx = ctx()
    try:
        assert PC.step13_thin(leg(market="player_stl", stat="stl", line=0.5))["status"] == "fail"
        assert PC.step13_thin(leg(market="player_fg3m", stat="fg3m", line=0.5))["status"] == "fail"
        assert PC.step13_thin(leg(market="player_fg3m", stat="fg3m", line=1.5))["status"] == "pass"
        assert PC.step13_thin(leg(market="player_stl", stat="stl", line=0.5, side="under"))["status"] == "pass"
        r = PC.step14_news(cx, leg())
        assert r["status"] == "info" and "not connected" in r["detail"] and "latest injury report at" in r["detail"]
        g = G()
        assert PC.step15_timing(cx, leg(), g)["status"] == "pass"                       # S0 home lineup confirmed in fixture
        assert PC.step15_timing(cx, leg(team_id=ST["g0"][2]), g)["status"] == "flag"    # away lineup unknown
        cx.inj[999001] = NS(status="Questionable", detail=None)
        assert PC.step15_timing(cx, leg(), g)["status"] == "flag"
        cx.inj[999001] = NS(status="Out", detail=None)
        assert PC.step15_timing(cx, leg(), g)["status"] == "fail"
    finally:
        s.close()


def test_moneyline_checks(app):
    s, cx = ctx()
    try:
        g = G()
        hm, aw = g.home_team_id, g.away_team_id
        sel = NS(prob=0.70)
        mlleg = leg(market="moneyline", stat=None, side="home", line=None, player_id=None, team_id=hm, selection=sel)
        cx._form[(hm, SLATE)] = _form("HOM", 8, home=(8, 2), keys=[{"player_id": 1, "name": "A", "injury_status": None}])
        cx._form[(aw, SLATE)] = _form("AWY", 2, away=(2, 8), keys=[{"player_id": 2, "name": "B", "injury_status": "Out"}])
        out = {c["step"]: c for c in PC.moneyline_leg_checks(cx, mlleg, g)}
        assert [3, 4, 5, 6, 7, 8, 12] == sorted(out)
        assert out[3]["status"] == "info" and out[4]["status"] == "pass" and out[5]["status"] == "pass"
        assert out[6]["status"] == "info" and out[6]["data"]["owner_override_available"] is False
        assert out[7]["status"] == "pass" and out[8]["status"] == "pass" and "B (Out)" in out[8]["detail"]
        # both hot; momentum disagrees with the model; weak venue record; a key player listed
        cx._form[(aw, SLATE)] = _form("AWY", 9, away=(7, 3))
        cx._form[(hm, SLATE)] = _form("HOM", 7, home=(3, 6), keys=[{"player_id": 1, "name": "A", "injury_status": "Questionable"}])
        out = {c["step"]: c for c in PC.moneyline_leg_checks(cx, mlleg, g)}
        assert out[4]["status"] == "flag" and out[5]["status"] == "flag" and "Both teams are hot" in out[5]["detail"]
        assert out[6]["data"]["owner_override_available"] is True and "Owner override available" in out[6]["detail"]
        assert out[6]["data"]["model_prob_for_pick"] == 0.70                                # the model number is unchanged
        assert out[7]["status"] == "flag" and out[8]["status"] == "flag"
        # mismatch the wrong way; a coin flip by the model
        cx._form[(hm, SLATE)] = _form("HOM", 2)
        out = {c["step"]: c for c in PC.moneyline_leg_checks(cx, {**mlleg, "selection": NS(prob=0.5)}, g)}
        assert out[4]["status"] == "fail" and out[5]["status"] == "flag" and "either way" in out[5]["detail"]
        out = {c["step"]: c for c in PC.moneyline_leg_checks(cx, {**mlleg, "selection": None, "model_note": "none"}, g)}
        assert out[6]["status"] == "not_available"
        assert PC.moneyline_leg_checks(cx, leg(), g)[0]["status"] == "fail"               # a prop in a moneyline check
    finally:
        s.close()


def _sleg(pid, tid, gid, market="player_pts", label=None):
    return {"player_id": pid, "team_id": tid, "game_id": gid, "market": market, "label": label or f"P{pid}"}


def test_slip_checks(app):
    s, cx = ctx()
    try:
        _, hm, aw = ST["g0"]
        body = NS(other_slip_ids=[], other_owner_slip_ids=[], stake=None, bankroll=None)
        legs = [_sleg(1, hm, "S0"), _sleg(2, aw, "S0"), _sleg(3, 77, "S1")]
        out = {c["name"]: c for c in PC.slip_checks(cx, "props", legs, body, None)}
        assert out["Leg count"]["status"] == "pass" and out["One leg per game"]["status"] == "pass"   # different teams
        assert out["One player per slip"]["status"] == "pass" and out["Player not on two slips"]["status"] == "not_available"
        assert "Amount 1-3% of bankroll" not in out
        legs = [_sleg(1, hm, "S0"), _sleg(2, hm, "S0")]                                     # teammates, no stored correlation
        assert {c["name"]: c for c in PC.slip_checks(cx, "props", legs, body, None)}["One leg per game"]["status"] == "flag"
        legs = [_sleg(1, hm, "S0"), _sleg(1, hm, "S0", "player_reb")]
        out = {c["name"]: c for c in PC.slip_checks(cx, "props", legs, body, None)}
        assert out["One leg per game"]["status"] == "fail" and out["One player per slip"]["status"] == "fail"
        legs = [_sleg(i, 1000 + i, f"G{i}") for i in range(9)]
        assert {c["name"]: c for c in PC.slip_checks(cx, "props", legs, body, None)}["Leg count"]["status"] == "fail"
        body = NS(other_slip_ids=[], other_owner_slip_ids=[], stake=50.0, bankroll=1000.0)
        st = next(c for c in PC.slip_checks(cx, "props", [_sleg(1, hm, "S0")], body, None) if c["step"] == 16)
        assert st["status"] == "info" and "outside" in st["detail"] and st["data"]["stake_pct"] == 0.05
        body.stake = 20.0
        st = next(c for c in PC.slip_checks(cx, "props", [_sleg(1, hm, "S0")], body, None) if c["step"] == 16)
        assert "within" in st["detail"]
        ml = [{"player_id": None, "team_id": hm, "game_id": "S0", "market": "moneyline", "label": "HOM ML"},
              {"player_id": 5, "team_id": 9, "game_id": "S1", "market": "player_pts", "label": "a prop"}]
        out = {c["step"]: c for c in PC.slip_checks(cx, "moneyline", ml, NS(other_slip_ids=[], other_owner_slip_ids=[], stake=None,
                                                                               bankroll=None), None)}
        assert out[2]["status"] == "fail" and out[13]["status"] in ("pass", "not_available") and out[14]["status"] == "not_supported"
    finally:
        s.close()


def test_slip_overlap_with_saved_and_logged_slips(app):
    ids = ST["ids"]
    with gdb.session_scope() as s:
        sl = gdb.ParlaySlip(owner="owner@test.local", name="earlier", legs=[{"selection_id": ids["pts_kalshi"]}], snapshot={})
        s.add(sl)
        s.flush()
        ST["saved_slip"] = sl.id
    s, cx = ctx()
    try:
        legs = [PC.resolve_leg(cx, 1, {"selection_id": ids["same_player"]})]
        out = {c["name"]: c for c in PC.slip_checks(cx, "props", legs, NS(other_slip_ids=[ST["saved_slip"]], other_owner_slip_ids=[],
                                                                           stake=None, bankroll=None), None)}
        assert out["Player not on two slips"]["status"] == "fail" and "earlier" in out["Player not on two slips"]["detail"]
        legs = [PC.resolve_leg(cx, 1, {"selection_id": ids["ml_home"]})]
        out = {c["step"]: c for c in PC.slip_checks(cx, "moneyline", legs, NS(other_slip_ids=[ST["saved_slip"]],
                                                                             other_owner_slip_ids=[], stake=None, bankroll=None), None)}
        assert out[13]["status"] == "fail"                                                  # same game on another slip
        # Audit F7: the slip being checked, once logged, is not "another slip". A different logged slip on the same
        # player still is.
        legs = [PC.resolve_leg(cx, 1, {"selection_id": ids["same_player"]})]
        me = gdb.OwnerSlip(created_by="owner@test.local", kind="props", book="FIXTURE", legs=[
            {k: legs[0].get(k) for k in ("game_id", "player_id", "market", "side", "line")}])
        s.add(me); s.flush()
        body = NS(other_slip_ids=[], other_owner_slip_ids=[], stake=None, bankroll=None)
        out = {c["name"]: c for c in PC.slip_checks(cx, "props", legs, body, "owner@test.local")}
        assert out["Player not on two slips"]["status"] != "fail", out["Player not on two slips"]["detail"]
        other = gdb.OwnerSlip(created_by="owner@test.local", kind="props", book="FIXTURE", legs=[
            {**{k: legs[0].get(k) for k in ("game_id", "player_id", "market", "side")}, "line": (legs[0].get("line") or 0) + 3}])
        s.add(other); s.flush()
        out = {c["name"]: c for c in PC.slip_checks(cx, "props", legs, body, "owner@test.local")}
        assert out["Player not on two slips"]["status"] == "fail" and f"#{other.id}" in out["Player not on two slips"]["detail"]
        s.rollback()
    finally:
        s.close()


# ---------------------------------------------------------------- end to end through the API
def _row_counts():
    with gdb.session_scope() as s:
        return {t: s.execute(text(f"select count(*) from {t}")).scalar() for t in gdb.Base.metadata.tables}


def test_process_check_props_end_to_end_writes_nothing(app):
    c = login(app)
    ids = ST["ids"]
    before = _row_counts()
    body = {"kind": "props", "slip_size": 4, "bankroll": 1000, "stake": 20,
            "legs": [{"selection_id": ids["pts_kalshi"]}, {"selection_id": ids["reb_backed"]},
                     {"selection_id": ids["stl_thin"]}, {"selection_id": ids["ast_six"]}]}
    r = c.post("/api/v1/process/check", json=body)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["kind"] == "props" and len(out["legs"]) == 4 and out["policy"] == "gizer-risk-1.5"
    assert set(out) >= {"kind", "legs", "slip_checks", "summary"}
    for x in out["legs"]:
        assert set(x) >= {"leg_id", "label", "player_id", "game_id", "checks"}
        assert [c_["step"] for c_ in x["checks"]] == [2, 3, 4, 5, 6, 7, 8, 9, 11, 13, 14, 15]
        assert all(set(c_) == {"step", "name", "status", "detail", "data"} and c_["status"] in PC.STATUSES for c_ in x["checks"])
    by = {x["selection_id"]: {c_["step"]: c_ for c_ in x["checks"]} for x in out["legs"]}
    assert by[ids["stl_thin"]][13]["status"] == "fail" and by[ids["pts_kalshi"]][13]["status"] == "pass"
    assert by[ids["pts_kalshi"]][11]["status"] == "pass" and by[ids["reb_backed"]][11]["status"] == "info"
    assert by[ids["pts_kalshi"]][9]["status"] == "pass" and by[ids["reb_backed"]][9]["status"] == "pass"   # backed 79%
    assert by[ids["reb_backed"]][15]["status"] == "flag"
    assert by[ids["pts_kalshi"]][7]["data"]["projected_margin"] == -12.0
    sc = {x["name"]: x for x in out["slip_checks"]}
    assert sc["One leg per game"]["status"] == "flag" and sc["Amount 1-3% of bankroll"]["status"] == "info"   # teammates, no stored correlation
    total = sum(len(x["checks"]) for x in out["legs"]) + len(out["slip_checks"])
    assert sum(out["summary"].values()) == total and set(out["summary"]) >= {"pass", "flag", "fail", "not_available"}
    assert _row_counts() == before                                                  # writes nothing (not even an audit row)


def test_process_check_moneyline_end_to_end(app):
    c = login(app)
    ids = ST["ids"]
    r = c.post("/api/v1/process/check", json={"kind": "moneyline", "legs": [{"selection_id": ids["ml_home"]},
                                                                           {"selection_id": ids["ml_s1"]}]})
    assert r.status_code == 200, r.text
    out = r.json()
    for x in out["legs"]:
        assert [c_["step"] for c_ in x["checks"]] == [3, 4, 5, 6, 7, 8, 12]
    sc = {x["step"]: x for x in out["slip_checks"]}
    assert sc[2]["status"] == "pass" and sc[14]["status"] == "not_supported" and sc[13]["name"] == "Game not on two slips"
    s1 = next(x for x in out["legs"] if x["selection_id"] == ids["ml_s1"])
    assert {c_["step"]: c_ for c_ in s1["checks"]}[5]["status"] == "flag"                # 52%: could go either way
    # a props leg sent as a moneyline slip, and the reverse
    r = c.post("/api/v1/process/check", json={"kind": "moneyline", "legs": [{"selection_id": ids["pts_kalshi"]}]}).json()
    assert r["legs"][0]["checks"][0]["status"] == "fail" and r["slip_checks"][1]["status"] == "fail"
    r = c.post("/api/v1/process/check", json={"kind": "props", "legs": [{"selection_id": ids["ml_home"]}]}).json()
    assert r["legs"][0]["checks"][0]["name"] == "Leg type" and r["legs"][0]["checks"][0]["status"] == "fail"


def test_process_check_validation_and_auth(app):
    c = login(app)
    assert c.post("/api/v1/process/check", json={"kind": "props", "legs": []}).status_code == 422
    assert c.post("/api/v1/process/check", json={"kind": "parlay", "legs": [{"selection_id": 1}]}).status_code == 422
    assert c.post("/api/v1/process/check", json={"kind": "props", "legs": [{"selection_id": 1, "market_observation_id": 2}]}).status_code == 422
    assert c.post("/api/v1/process/check", json={"kind": "props", "legs": [{"selection_id": 99999999}]}).status_code == 404
    assert c.post("/api/v1/process/check", json={"kind": "props", "legs": [{"selection_id": ST["ids"]["pts_kalshi"]}],
                                                 "extra": 1}).status_code == 422
    assert TestClient(app).post("/api/v1/process/check", json={"kind": "props", "legs": [{"selection_id": 1}]}).status_code == 401
    nocsrf = login(app)
    del nocsrf.headers["X-CSRF-Token"]
    assert nocsrf.post("/api/v1/process/check", json={"kind": "props", "legs": [{"selection_id": 1}]}).status_code == 403
    viewer = login(app, "viewer@test.local", "viewer password 123")                 # read-only computation: viewers may run it
    assert viewer.post("/api/v1/process/check", json={"kind": "props", "legs": [{"selection_id": ST["ids"]["pts_kalshi"]}]}).status_code == 200


def test_process_check_transaction_is_read_only(app, monkeypatch):
    """Even a buggy step cannot write: the transaction is READ ONLY."""
    from gizer.api_process import ProcessCheckBody

    def writer(cx, leg):
        cx.s.add(gdb.ResearchEvent(kind="x", ref_type="x", ref_id="x", game_date=SLATE, actor="x", detail={}))
        cx.s.flush()
    monkeypatch.setattr(PC, "step14_news", writer)
    body = ProcessCheckBody(kind="props", legs=[{"selection_id": ST["ids"]["pts_kalshi"]}])
    with pytest.raises(Exception, match="read-only"):
        with gdb.session_scope() as s:
            PC.process_check(s, body)


# ---------------------------------------------------------------- risk policy 1.5
def test_thin_legs_are_never_top_picks(monkeypatch):
    from gizer import research as R_
    monkeypatch.setitem(R_.RISK_POLICY["top_picks"], "min_prob", 0.55)
    assert R_.RISK_POLICY["version"] == "gizer-risk-1.5" and R_.RISK_POLICY["top_picks"]["thin_legs"] == {"player_stl": 1.0, "player_fg3m": 1.0}

    def sel(market, side, line):
        return NS(prob=0.85, prob_low=0.80, breakeven=0.70, classification="standard", evidence_score=85, subject_type="player",
                  market=market, side=side, line=line, evidence={"main_line": True, "context": {"usage_l10": 25.0, "usage_n": 10}})
    xs = [sel("player_stl", "over", 0.5), sel("player_fg3m", "over", 0.5), sel("player_fg3m", "over", 1.5),
          sel("player_stl", "under", 0.5), sel("player_pts", "over", 0.5), sel("player_stl", "over", 1.5)]
    assert [R_.top_pick_eligible(x) for x in xs] == [False, False, True, True, True, True]


def test_slip_tiers_rule():
    def x(p, low=0.70, be=0.70, ev=85, n=40):
        return NS(prob=p, prob_low=low, breakeven=be, evidence_score=ev, sample_size=n)
    assert R.slip_tiers(x(0.80)) == {"legs_3_4": True, "legs_6": False}
    assert R.slip_tiers(x(0.90)) == {"legs_3_4": True, "legs_6": True}
    assert R.slip_tiers(x(0.785, low=0.75)) == {"legs_3_4": True, "legs_6": False}       # backed: low >= be + 0.05
    assert R.slip_tiers(x(0.785, low=0.749))["legs_3_4"] is False
    assert R.slip_tiers(x(0.785, low=0.76, ev=79))["legs_3_4"] is False
    assert R.slip_tiers(x(0.785, low=0.76, n=19))["legs_3_4"] is False
    assert R.slip_tiers(x(0.775, low=0.76))["legs_3_4"] is False
    assert R.slip_tiers(x(None)) == {"legs_3_4": False, "legs_6": False}
    assert R.slip_tiers(x(0.79, low=None))["legs_3_4"] is False


def test_slip_ready_filters_and_thin_legs_off_boards(app):
    c = login(app)
    ids = ST["ids"]
    items = c.get(f"/api/v1/selections?date={SLATE}").json()["items"]
    assert all("slip_tiers" in x for x in items)
    got3 = {x["id"] for x in c.get(f"/api/v1/selections?date={SLATE}&slip_ready=3").json()["items"]}
    got6 = {x["id"] for x in c.get(f"/api/v1/selections?date={SLATE}&slip_ready=6").json()["items"]}
    assert {ids["pts_kalshi"], ids["reb_backed"], ids["stl_thin"], ids["ast_six"]} <= got3 and ids["reb_unbacked"] not in got3
    assert ids["ast_six"] in got6 and ids["fg3m_thin"] in got6 and ids["pts_kalshi"] not in got6
    assert c.get(f"/api/v1/selections?date={SLATE}&slip_ready=5").status_code == 422
    b = c.get(f"/api/v1/picks/by-stat?date={SLATE}").json()
    on = {x["id"] for bd in b["boards"] for x in bd["items"]}
    assert ids["stl_thin"] not in on and ids["fg3m_thin"] not in on and ids["pts_kalshi"] in on      # 1.5: thin legs excluded
    b6 = c.get(f"/api/v1/picks/by-stat?date={SLATE}&slip_ready=6").json()
    assert {x["id"] for bd in b6["boards"] for x in bd["items"]} == {ids["ast_six"]} and b6["slip_ready"] == 6
    assert c.get(f"/api/v1/picks/by-stat?date={SLATE}&slip_ready=4").status_code == 422


# ---------------------------------------------------------------- owner slip log
def _final_game_with(pid):
    with gdb.session_scope() as s:
        b = s.scalar(select(gdb.PlayerBox).where(gdb.PlayerBox.player_id == pid).order_by(gdb.PlayerBox.game_date.desc()).limit(1))
        g = s.get(gdb.Game, b.game_id)
        other = s.scalar(select(gdb.PlayerBox.player_id).where(gdb.PlayerBox.game_id != g.id,
                                                               gdb.PlayerBox.team_id.notin_([g.home_team_id, g.away_team_id])).limit(1))
        return g.id, g.game_date, b.pts, b.minutes, g.home_points > g.away_points, other


def test_owner_slip_log_settle_takeaway_and_immutability(app):
    c = login(app)
    pid = ST["h"][0]
    gid, gd, pts, mins, home_won, other = _final_game_with(pid)
    before_results = c.get("/api/v1/results").json()
    with gdb.session_scope() as s:
        n_tickets = s.scalar(select(func.count()).select_from(gdb.PaperTicket))
    body = {"kind": "props", "book": "DraftKings", "stake": 20, "bankroll": 1000, "price": 350, "notes": "synthetic",
            "legs": [{"game_id": gid, "market": "player_pts", "side": "over", "line": pts - 0.5, "player_id": pid, "price_paid": -150},
                     {"game_id": gid, "market": "player_pts", "side": "under", "line": pts - 0.5, "player_id": pid},
                     {"game_id": gid, "market": "player_reb", "side": "over", "line": 2.5, "player_id": other},     # did not play
                     {"game_id": gid, "market": "moneyline", "side": "home"}]}
    r = c.post("/api/v1/owner-slips", json=body)
    assert r.status_code == 200, r.text
    slip = r.json()
    assert slip["result"] == "open" and slip["label"] == "Your record, not a GIZER pick" and slip["legs"][3]["label"].endswith("moneyline")
    # append-only at the database level
    with gdb.session_scope() as s:
        with pytest.raises(Exception, match="immutable"):
            s.execute(text("update owner_slips set stake = 1 where id = :i"), {"i": slip["id"]})
    with gdb.session_scope() as s:
        with pytest.raises(Exception, match="immutable"):
            s.execute(text("delete from owner_slips where id = :i"), {"i": slip["id"]})
    with gdb.session_scope() as s:
        out = PC.settle_owner_slips(s, gd)
        assert out["settled"] >= 1
    with gdb.session_scope() as s:
        assert PC.settle_owner_slips(s, gd)["settled"] == 0                              # idempotent
    item = next(x for x in c.get("/api/v1/owner-slips").json()["items"] if x["id"] == slip["id"])
    res = [x["result"] for x in item["leg_results"]]
    assert res == ["win", "loss", "void", "win" if home_won else "loss"] and item["result"] == "loss"
    assert item["leg_results"][0]["actual"] == pts and item["leg_results"][0]["minutes"] == mins
    with gdb.session_scope() as s:
        with pytest.raises(Exception, match="immutable"):
            s.execute(text("update owner_slip_results set result = 'win'"))
    r = c.post(f"/api/v1/owner-slips/{slip['id']}/takeaway", json={"text": "Under on the same player was a mistake."})
    assert r.status_code == 200
    c.post(f"/api/v1/owner-slips/{slip['id']}/takeaway", json={"text": "Second thought."})
    item = next(x for x in c.get("/api/v1/owner-slips").json()["items"] if x["id"] == slip["id"])
    assert item["takeaway"] == "Second thought." and item["result"] == "loss"           # takeaways append; result kept
    with gdb.session_scope() as s:
        assert s.scalar(select(func.count()).select_from(gdb.OwnerSlipResult).where(
            gdb.OwnerSlipResult.slip_id == slip["id"], gdb.OwnerSlipResult.kind == "takeaway")) == 2
        assert s.scalar(select(func.count()).select_from(gdb.PaperTicket)) == n_tickets   # never a paper ticket
    assert c.get("/api/v1/results").json() == before_results                            # never in model performance
    assert c.post("/api/v1/owner-slips/999999/takeaway", json={"text": "x"}).status_code == 404
    # validation
    assert c.post("/api/v1/owner-slips", json={**body, "legs": [{"game_id": gid, "market": "player_pts", "side": "home",
                                                                 "line": 1.5, "player_id": pid}]}).status_code == 422
    assert c.post("/api/v1/owner-slips", json={**body, "legs": [{"game_id": "NOPE", "market": "moneyline", "side": "home"}]}).status_code == 422
    assert c.post("/api/v1/owner-slips", json={**body, "price": 50}).status_code == 422
    assert c.post("/api/v1/owner-slips", json={**body, "legs": [{"market": "moneyline"}]}).status_code == 422


def test_owner_slip_from_selection_and_auth(app):
    c = login(app)
    r = c.post("/api/v1/owner-slips", json={"kind": "props", "book": "Kalshi",
                                            "legs": [{"selection_id": ST["ids"]["pts_kalshi"], "price_paid": -400}]})
    assert r.status_code == 200, r.text
    leg_ = r.json()["legs"][0]
    assert leg_["player_id"] == ST["h"][0] and leg_["line"] == 4.5 and leg_["side"] == "over" and leg_["selection_id"] == ST["ids"]["pts_kalshi"]
    viewer = login(app, "viewer@test.local", "viewer password 123")
    assert viewer.post("/api/v1/owner-slips", json={"kind": "props", "legs": [{"selection_id": 1}]}).status_code == 403
    assert viewer.post(f"/api/v1/owner-slips/{r.json()['id']}/takeaway", json={"text": "x"}).status_code == 403
    assert viewer.get("/api/v1/owner-slips").json()["items"] == []                       # the owner's own record only
    nocsrf = login(app)
    del nocsrf.headers["X-CSRF-Token"]
    assert nocsrf.post("/api/v1/owner-slips", json={"kind": "props", "legs": [{"selection_id": 1}]}).status_code == 403
    assert TestClient(app).get("/api/v1/owner-slips/summary").status_code == 401
    # the logged slip is found automatically by a later process check on the same game
    out = c.post("/api/v1/process/check", json={"kind": "props", "legs": [{"selection_id": ST["ids"]["same_player"]}]}).json()
    chk = next(x for x in out["slip_checks"] if x["name"] == "Player not on two slips")
    assert chk["status"] == "fail" and "logged slip" in chk["detail"]


def test_owner_slip_summary_batches_of_20(app):
    owner = "batch@test.local"
    with gdb.session_scope() as s:
        assert PC.owner_slip_summary(s, owner)["enough"] is False
        for i in range(45):
            sl = gdb.OwnerSlip(created_by=owner, kind="props" if i % 3 else "moneyline", legs=[{"label": "x", "game_id": "S0"}] * 2)
            s.add(sl)
            s.flush()
            if i < 43:   # two stay open
                res = "win" if i % 4 == 0 else "loss"
                s.add(gdb.OwnerSlipResult(slip_id=sl.id, kind="settlement", result=res, created_by="settlement",
                                          legs=[{"result": "win"}, {"result": res}]))
    with gdb.session_scope() as s:
        out = PC.owner_slip_summary(s, owner)
    assert out["logged"] == 45 and out["settled"] == 43 and out["open"] == 2 and out["enough"] is True
    assert [b["slips"] for b in out["batches"]] == [20, 20] and out["current"]["slips"] == 3 and out["current"]["complete"] is False
    b1 = out["batches"][0]
    assert b1["wins"] == 5 and b1["losses"] == 15 and b1["slip_hit_rate"] == 0.25 and b1["legs"] == 40
    assert b1["leg_wins"] == 25 and b1["leg_hit_rate"] == round(25 / 40, 4)
    with gdb.session_scope() as s:
        small = PC.owner_slip_summary(s, "nobody@test.local")
    assert small["enough"] is False and "Not enough slips yet" in small["message"] and small["batches"] == []


def test_settlement_job_grades_owner_slips(app, monkeypatch):
    from gizer import ingestion, jobs
    pid = ST["h"][0]
    gid, gd, pts, *_ = _final_game_with(pid)
    with gdb.session_scope() as s:
        sl = gdb.OwnerSlip(created_by="job@test.local", kind="props", game_date=gd,
                           legs=[{"label": "job leg", "game_id": gid, "market": "player_pts", "side": "over", "line": pts + 100.5,
                                  "player_id": pid}])
        s.add(sl)
        s.flush()
        sid = sl.id
    monkeypatch.setattr(ingestion, "ingest_slate", lambda d: None)
    monkeypatch.setattr(ingestion, "today_et", lambda: gd + timedelta(days=1))
    monkeypatch.setattr(jobs, "run_agent", lambda n, fn, job_id=None: fn() if n == 17 else {"data": {"quality": {}}})
    jobs.job_settlement({})
    with gdb.session_scope() as s:
        r = s.scalar(select(gdb.OwnerSlipResult).where(gdb.OwnerSlipResult.slip_id == sid))
        assert r.kind == "settlement" and r.result == "loss" and r.legs[0]["actual"] == pts


# ---------------------------------------------------------------- JARVIS
def test_jarvis_process_tools_are_read_only(app):
    import json

    from gizer import jarvis_tools as T
    assert not T.BY_NAME["run_process_check"].writes and not T.BY_NAME["get_owner_slip_summary"].writes
    before = _row_counts()
    r = T.execute("run_process_check", {"kind": "props", "legs": [{"selection_id": ST["ids"]["pts_kalshi"]}]}, {"owner": "owner@test.local"})
    assert r["ok"], r["error"]
    out = json.loads(r["content"])
    assert out["legs"][0]["checks"] and "nothing is saved" in out["note"]
    assert T.execute("run_process_check", {"kind": "props", "legs": [{"selection_id": 1}], "stake": 10}, {})["ok"] is False  # no stake input
    r = T.execute("get_owner_slip_summary", {}, {"owner": "batch@test.local"})
    assert r["ok"] and json.loads(r["content"])["batch_size"] == 20
    after = _row_counts()
    after["jarvis_tool_calls"] -= 3                                                  # the registry's own call log only
    assert after == before
