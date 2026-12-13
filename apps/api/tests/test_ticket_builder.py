"""0.11.0 ticket builder and Fetch-all (owner request): legs come only from evaluated selections, the owner's rules are
applied and reported, a stale injury report means no ticket, nothing is written, and the fetch-all refuses before
spending credits it does not have. All players, games, prices and model outputs here are SYNTHETIC test data."""
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select, text

from conftest import SLATE, add_injuries, seed_synthetic
from gizer import api_parlay as AP
from gizer import db as gdb
from gizer.security import _ph

ST: dict = {}
NOON = datetime(SLATE.year, SLATE.month, SLATE.day, 17, 0, tzinfo=timezone.utc)   # before the 23:30 UTC tip-offs


def login(app, email="owner@test.local", pw="correct horse battery"):
    c = TestClient(app)
    r = c.post("/api/v1/auth/login", json={"email": email, "password": pw})
    assert r.status_code == 200, r.text
    c.headers["X-CSRF-Token"] = r.json()["csrf"]
    return c


def _sel(s, eid, gid, market, pid, tid, side, line, prob, be, *, book="Kalshi", price=-200, usage=25.0, mins=30.0,
         cls="standard", mv=None, reasons=None):
    x = gdb.Selection(edition_id=eid, game_id=gid, game_date=SLATE, key=f"{gid}:{market}:{pid}:{side}:{book}:{line}"[:80],
                      market=market, subject_type="player", subject_id=pid, subject_name=f"P{pid}", team_id=tid, side=side,
                      line=line, price_american=price, book=book, model_version_id=mv or ST["mv"], projection=10.0, prob=prob,
                      prob_low=prob - 0.04, prob_high=min(0.99, prob + 0.03), breakeven=be, edge=prob - be, sample_size=40,
                      evidence_score=85, classification=cls, rejection_reasons=reasons or [],
                      evidence={"main_line": True, "market_label": f"P{pid} {side} {line}", "game_label": gid,
                                "origin": "provider", "components": [], "supporting": [], "opposing": [],
                                "context": {"usage_l10": usage, "usage_n": 10, "proj_min": mins}})
    s.add(x)
    s.flush()
    return x.id


@pytest.fixture(scope="module")
def app(db):
    st = seed_synthetic()
    players = st["players"]
    with gdb.session_scope() as s:
        s.add(gdb.User(email="owner@test.local", password_hash=_ph.hash("correct horse battery"), role="owner"))
        s.add(gdb.User(email="viewer@test.local", password_hash=_ph.hash("viewer password 123"), role="viewer"))
        mv = gdb.ModelVersion(family="player_test", name="synthetic", version="t1", status="production", params={}, created_by="test")
        cand = gdb.ModelVersion(family="player_cand", name="synthetic", version="c1", status="candidate", params={}, created_by="test")
        s.add_all([mv, cand])
        s.flush()
        ST.update(mv=mv.id)
        eid = s.scalar(text("select nextval('editions_id_seq')"))
        s.add(gdb.Edition(id=eid, game_date=SLATE, kind="morning", version=1, key=f"{SLATE:%Y%m%d}-v1-tb", summary={},
                          changes=[], content_sha256="x"))
        G = [s.get(gdb.Game, f"S{i}") for i in range(4)]
        H = [players[g.home_team_id] for g in G]
        A = [players[g.away_team_id] for g in G]
        ids = {
            # S0: two fine legs for one player (the better-value one must win), plus rule violations
            "s0_best": _sel(s, eid, "S0", "player_pts", H[0][0], G[0].home_team_id, "over", 9.5, 0.84, 0.70),
            "s0_same_player": _sel(s, eid, "S0", "player_reb", H[0][0], G[0].home_team_id, "over", 3.5, 0.86, 0.80),
            "s0_second": _sel(s, eid, "S0", "player_reb", H[0][1], G[0].home_team_id, "under", 9.5, 0.82, 0.74),
            "s0_thin": _sel(s, eid, "S0", "player_fg3m", H[0][2], G[0].home_team_id, "over", 0.5, 0.93, 0.70),
            "s0_low_usage": _sel(s, eid, "S0", "player_ast", H[0][3], G[0].home_team_id, "over", 1.5, 0.90, 0.70, usage=12.0),
            "s0_low_min": _sel(s, eid, "S0", "player_ast", H[0][4], G[0].home_team_id, "over", 1.5, 0.90, 0.70, mins=14.0),
            "s0_injured": _sel(s, eid, "S0", "player_pts", A[0][1], G[0].away_team_id, "over", 4.5, 0.92, 0.70),
            "s0_stale": _sel(s, eid, "S0", "player_pts", A[0][2], G[0].away_team_id, "over", 4.5, 0.92, 0.70, cls="stale"),
            "s0_candidate": _sel(s, eid, "S0", "player_pts", A[0][3], G[0].away_team_id, "over", 4.5, 0.92, 0.70, mv=cand.id),
            "s0_steep": _sel(s, eid, "S0", "player_pts", A[0][4], G[0].away_team_id, "over", 1.5, 0.97, 0.96, price=-2500),
            "s0_low_prob": _sel(s, eid, "S0", "player_pts", A[0][5], G[0].away_team_id, "over", 14.5, 0.61, 0.50),
            # S1: the home team's top-minutes player is out -> a teammate's points under is skipped, a rebounds under is not
            "s1_under_pts": _sel(s, eid, "S1", "player_pts", H[1][1], G[1].home_team_id, "under", 19.5, 0.90, 0.70),
            "s1_under_reb": _sel(s, eid, "S1", "player_reb", H[1][2], G[1].home_team_id, "under", 9.5, 0.83, 0.75),
            "s1_over": _sel(s, eid, "S1", "player_pts", H[1][3], G[1].home_team_id, "over", 7.5, 0.81, 0.76),
            # S2: FanDuel and Kalshi lines for the same player; S3: one leg
            "s2_fd": _sel(s, eid, "S2", "player_pts", H[2][0], G[2].home_team_id, "over", 10.5, 0.80, 0.72, book="FanDuel"),
            "s2_kalshi": _sel(s, eid, "S2", "player_pts", H[2][0], G[2].home_team_id, "over", 8.5, 0.88, 0.78),
            "s3_leg": _sel(s, eid, "S3", "player_ra", A[3][0], G[3].away_team_id, "over", 5.5, 0.85, 0.75),
            # audit B1: none of these may ever be offered, whatever the ranking says
            "s3_implausible": _sel(s, eid, "S3", "player_pts", A[3][1], G[3].away_team_id, "over", 24.5, 0.86, 0.45,
                                   price=124, cls="rejected",
                                   reasons=["Implausible difference vs market (+41.0%); treated as model or data error."]),
            "s3_watchlist": _sel(s, eid, "S3", "player_pts", A[3][2], G[3].away_team_id, "over", 4.5, 0.93, 0.88,
                                 price=-700, cls="watchlist"),
            "s3_not_submitted": _sel(s, eid, "S3", "player_pts", H[3][0], G[3].home_team_id, "over", 9.5, 0.90, 0.70),
            "s3_invalidated": _sel(s, eid, "S3", "player_ast", A[3][3], G[3].away_team_id, "over", 1.5, 0.91, 0.70),
        }
        s.add(gdb.ResearchEvent(kind="invalidated", actor="test", game_date=SLATE, ref_type="selection",
                                ref_id=str(ids["s3_invalidated"]), detail={"reason": "synthetic availability change"}))
        s.add(gdb.ProviderCall(provider="espn", endpoint="/x", status=200, ok=True, duration_ms=1, called_at=gdb.utcnow()))
    add_injuries([(A[0][1], "Synthetic Day-To-Day", G[0].away_team_id, "Day-To-Day"),
                  (H[1][0], "Synthetic Out", G[1].home_team_id, "Out"),
                  (None, "Synthetic Team (injury report not yet submitted)", G[3].home_team_id, "Not Yet Submitted")])
    ST.update(ids=ids, H=H, A=A)
    from gizer.api import app as a_
    return a_


@pytest.fixture()
def pregame(monkeypatch):
    monkeypatch.setattr(AP, "utcnow", lambda: NOON)


OLD = dict(sides="any", max_expected_margin=None, max_slips_per_player=None, skip_returning=False)


def build(**kw):
    """The rules as they were before D-053 unless a test sets them; `build_default` uses the real defaults."""
    with gdb.session_scope() as s:
        return AP.build_ticket(s, AP.TicketBody(date=SLATE.isoformat(), **{**OLD, **kw}))


def build_default(**kw):
    with gdb.session_scope() as s:
        return AP.build_ticket(s, AP.TicketBody(date=SLATE.isoformat(), **kw))


def test_rules_are_applied_and_reported(app, pregame):
    r = build(legs=8, min_prob=0.8, max_per_game=2)
    got = {leg["selection_id"] for leg in r["legs"]}
    I = ST["ids"]
    assert got == {I["s0_best"], I["s0_second"], I["s1_under_reb"], I["s1_over"], I["s2_kalshi"], I["s3_leg"]}
    assert r["available"] and r["found"] == 6 and r["short_by"] == 2 and "Only 6 of 8" in r["reason"]
    ex = r["excluded"]
    for why in ("thin leg (1+ steals or 1+ threes)", "usage below the minimum or not measured",
                "projected minutes below the minimum", "player on the injury report", "not approved by the risk officer (stale)",
                "not approved by the risk officer (rejected)", "not approved by the risk officer (watchlist)",
                "not approved by the risk officer (invalidated)", "team's injury report not submitted or not readable",
                "no validated model estimate", "priced beyond -1000", "model estimate below the minimum",
                "under on a player whose key teammate was ruled out recently"):
        assert ex.get(why, 0) >= 1, why
    assert len({leg["player_id"] for leg in r["legs"]}) == len(r["legs"])              # one leg per player
    assert r["key_players_out"] and r["key_players_out"][0]["players"] == ["Synthetic Out"]
    over = next(leg for leg in r["legs"] if leg["selection_id"] == I["s1_over"])
    assert over["note"] == "Teammate recently ruled out: Synthetic Out"
    assert [g["game_id"] for g in r["by_game"]] == ["S0", "S1", "S2", "S3"]
    assert r["combined_quote"] is None and r["combined_quote_label"] == "UNAVAILABLE"   # leg prices are never multiplied
    for leg in r["legs"]:                       # D-055: the price's chance is shown beside the model's, as a reference
        assert leg["price_chance"] == leg["breakeven"] and leg["model_minus_price"] == round(leg["prob"] - leg["breakeven"], 4)
    for leg in r["legs"]:                                                               # the stored estimate, unchanged
        with gdb.session_scope() as s:
            assert leg["prob"] == s.get(gdb.Selection, leg["selection_id"]).prob


def test_one_per_game_spreads_and_options_relax_rules(app, pregame):
    r = build(legs=4, min_prob=0.8)
    assert [leg["game_id"] for leg in r["legs"]] == ["S0", "S1", "S2", "S3"] and r["short_by"] == 0
    assert r["legs"][0]["selection_id"] == ST["ids"]["s0_best"]                         # value first: 14 points over break-even
    assert build(legs=4, min_prob=0.8, prefer="chance")["legs"][0]["selection_id"] == ST["ids"]["s0_same_player"]
    relaxed = {leg["selection_id"] for leg in build(legs=15, min_prob=0.8, max_per_game=6, min_usage=None, min_minutes=None)["legs"]}
    assert {ST["ids"]["s0_low_usage"], ST["ids"]["s0_low_min"]} <= relaxed
    assert ST["ids"]["s0_thin"] not in relaxed and ST["ids"]["s0_injured"] not in relaxed   # never optional
    assert {leg["stat"] for leg in build(legs=6, min_prob=0.8, max_per_game=3, stats=["reb"])["legs"]} == {"reb"}


def test_book_filter_and_missing_book(app, pregame):
    r = build(legs=2, min_prob=0.8, book="FanDuel")
    assert [leg["selection_id"] for leg in r["legs"]] == [ST["ids"]["s2_fd"]] and r["legs"][0]["line"] == 10.5
    r = build(legs=2, book="DraftKings")
    assert not r["available"] and "no evaluated DraftKings lines" in r["reason"]


def test_joint_estimate_only_from_the_engine(app, pregame):
    assert build(legs=15, min_prob=0.5, max_per_game=6, min_usage=None, min_minutes=None)["joint"]["available"] is False
    j = build(legs=2, min_prob=0.8)["joint"]
    assert j is not None and (j["available"] is False or 0 < j["joint_prob"] < 1)


def test_abstains_when_injuries_are_stale_or_games_started(app, pregame, monkeypatch):
    from gizer import api as A
    monkeypatch.setattr(A, "utcnow", lambda: gdb.utcnow() + timedelta(hours=9))
    r = build(legs=4)
    assert not r["available"] and not r["legs"] and "injury report is stale" in r["reason"]
    monkeypatch.undo()
    r = build(legs=4)                                                    # real clock: the synthetic slate tipped off long ago
    assert not r["available"] and "started or finished" in r["reason"]


def test_endpoint_is_read_only_and_needs_sign_in(app, pregame):
    def counts():
        with gdb.session_scope() as s:
            return [s.scalar(select(func.count()).select_from(t)) for t in (gdb.Selection, gdb.ParlaySlip, gdb.PaperTicket, gdb.AuditLog, gdb.Job)]
    c = login(app, "viewer@test.local", "viewer password 123")       # signing in writes its own audit row
    before = counts()
    r = c.post("/api/v1/parlay/ticket/build", json={"date": SLATE.isoformat(), "legs": 4, "min_prob": 0.8})
    assert r.status_code == 200 and r.json()["found"] == 4
    assert counts() == before
    assert TestClient(app).post("/api/v1/parlay/ticket/build", json={"legs": 4}).status_code in (401, 403)
    for bad in ({"legs": 16}, {"legs": 1}, {"min_prob": 0.99}, {"book": "Bet365"}, {"stats": ["stl"]}, {"stats": []}):
        assert c.post("/api/v1/parlay/ticket/build", json=bad).status_code == 422, bad


def test_jarvis_tool_is_read_only(app, pregame):
    import json
    from gizer import jarvis_tools as T
    assert not T.BY_NAME["build_research_ticket"].writes
    r = T.execute("build_research_ticket", {"date": SLATE.isoformat(), "legs": 4, "min_prob": 0.8}, {})
    assert r["ok"] and json.loads(r["content"])["found"] == 4
    assert T.execute("build_research_ticket", {"legs": 40}, {})["ok"] is False


def test_fetch_all_owner_only_and_refuses_without_key_or_credits(app, pregame, monkeypatch):
    from gizer import credentials, ingestion
    from gizer.providers import PROP_MARKETS, OddsApiProvider
    body = {"date": SLATE.isoformat()}
    assert login(app, "viewer@test.local", "viewer password 123").post("/api/v1/parlay/odds-api/refresh-all", json=body).status_code == 403
    c = login(app)
    calls = []
    monkeypatch.setattr(ingestion, "fetch_oddsapi_game", lambda gid, provider=None: calls.append(gid) or
                        {"available": True, "odds_rows_appended": 3, "observations": {"new": 3}})
    monkeypatch.setattr(credentials, "odds_api_configured", lambda: False)
    r = c.post("/api/v1/parlay/odds-api/refresh-all", json=body).json()
    assert r["available"] is False and "not configured" in r["reason"] and not calls
    monkeypatch.setattr(credentials, "odds_api_configured", lambda: True)
    monkeypatch.setattr(OddsApiProvider, "month_usage", lambda self: AP.cfg.odds_api_monthly_quota - 4 * len(PROP_MARKETS) + 1)
    r = c.post("/api/v1/parlay/odds-api/refresh-all", json=body).json()
    assert r["available"] is False and "insufficient" in r["reason"] and not calls      # nothing spent on a partial slate
    monkeypatch.setattr(OddsApiProvider, "month_usage", lambda self: 0)
    r = c.post("/api/v1/parlay/odds-api/refresh-all", json=body).json()
    assert r["available"] and r["games_fetched"] == 4 and calls == ["S0", "S1", "S2", "S3"]
    assert r["credits_estimated"] == 4 * len(PROP_MARKETS) and r["edition_queued"] is True
    with gdb.session_scope() as s:
        j = s.execute(text("select name, args from jobs order by id desc limit 1")).one()
        assert j[0] == "edition" and j[1]["kind"] == "update" and j[1]["date"] == SLATE.isoformat()


def test_only_risk_approved_records_are_ever_offered(app, pregame):
    """Audit B1 / D-052 (1): whatever the options, a leg is a record the risk officer approved, on a team whose
    injury report is known. The value ranking would otherwise put the 'implausible difference' record first."""
    I = ST["ids"]
    never = {I["s3_implausible"], I["s3_watchlist"], I["s3_not_submitted"], I["s3_invalidated"], I["s0_stale"], I["s0_candidate"]}
    for kw in (dict(prefer="value"), dict(prefer="chance"), dict(min_prob=0.5), dict(min_usage=None, min_minutes=None),
               dict(stats=["pts"]), dict(book="Kalshi")):
        r = build(**{"legs": 15, "max_per_game": 6, **kw})
        got = {leg["selection_id"] for leg in r["legs"]}
        assert not (got & never), (kw, got & never)
        assert all(leg["classification"] in ("standard", "high_confidence") for leg in r["legs"])
    r = build(legs=4, min_prob=0.8, prefer="value")
    assert next(leg for leg in r["legs"] if leg["game_id"] == "S3")["selection_id"] == I["s3_leg"]
    assert any("Approved by the risk officer" in x for x in r["rules"])


def test_slip_joint_estimate_needs_every_leg_approved(app, pregame):
    I = ST["ids"]
    with gdb.session_scope() as s:
        ok = AP.evaluate_slip(s, AP.SlipBody(legs=[{"selection_id": I["s0_best"]}, {"selection_id": I["s3_leg"]}]))
        bad = AP.evaluate_slip(s, AP.SlipBody(legs=[{"selection_id": I["s0_best"]}, {"selection_id": I["s3_implausible"]}]))
    assert bad["joint_available"] is False and bad["joint_prob"] is None
    assert any("only when every leg is approved" in x for x in bad["joint_unavailable_reasons"])
    assert not any("only when every leg is approved" in x for x in ok["joint_unavailable_reasons"])


RET = 990777  # a synthetic player who appeared in only 2 of his team's last 5 games


def test_owner_rules_of_d053_are_on_by_default(app, pregame):
    I, H, A = ST["ids"], ST["H"], ST["A"]
    with gdb.session_scope() as s:
        g3 = s.get(gdb.Game, "S3")
        tid = g3.away_team_id
        s.add(gdb.Player(id=RET, name="Fixture Returning", name_key="fixturereturning", team_id=tid))
        last5 = list(s.scalars(select(gdb.Game).where(gdb.Game.status == "final", gdb.Game.game_date < SLATE,
                                                      (gdb.Game.home_team_id == tid) | (gdb.Game.away_team_id == tid))
                               .order_by(gdb.Game.game_date.desc(), gdb.Game.id.desc()).limit(5)))
        for g in last5[:2]:
            home = g.home_team_id == tid
            s.add(gdb.PlayerBox(game_id=g.id, player_id=RET, team_id=tid, opp_team_id=g.away_team_id if home else g.home_team_id,
                                game_date=g.game_date, season="2025-26", is_home=home, minutes=30.0, pts=20, reb=5, ast=4, fg3m=2,
                                stl=1, blk=0, tov=2, fga=15, fta=4, provider="synthetic"))
        eid = s.scalar(select(func.max(gdb.Edition.id)))
        ST["ids"]["s3_returning"] = _sel(s, eid, "S3", "player_pts", RET, tid, "over", 9.5, 0.95, 0.70)
        s.add(gdb.Prediction(game_id="S2", game_date=SLATE, subject_type="game", subject_id=None, stat="margin",
                             model_version_id=ST["mv"], mean=-14.0, dist={"family": "normal", "mu": -14.0, "sd": 12.0},
                             p10=-29, p50=-14, p90=1, features={}, data_cutoff=gdb.utcnow(), edition_key="tb"))
        for _ in range(2):      # the S0 home star is already on two logged slips for this game
            s.add(gdb.OwnerSlip(created_by="owner@test.local", kind="props", game_date=SLATE,
                                legs=[{"label": "x", "player_id": H[0][0], "game_id": "S0", "market": "player_pts",
                                       "side": "over", "line": 9.5}]))
    from gizer import api as A_
    A_._SEL_CACHE.clear()       # selections of an edition are immutable in production; this test added one afterwards
    r = build_default(legs=15, max_per_game=6, min_prob=0.8)
    got = {leg["selection_id"] for leg in r["legs"]}
    ex = r["excluded"]
    assert all(leg["side"] == "over" for leg in r["legs"]) and ex.get("not an over", 0) >= 2            # overs only
    assert not any(leg["game_id"] == "S2" for leg in r["legs"]) and ex.get("game projected to be lopsided", 0) >= 1
    assert next(g for g in r["games"] if g["game_id"] == "S2") == {"game_id": "S2", "game_label": r["games"][2]["game_label"],
                                                                   "projected_margin_home": -14.0, "skipped_as_lopsided": True}
    assert I["s0_best"] not in got and I["s0_same_player"] not in got and ex.get("player already on the day's slips", 0) >= 1
    assert I["s3_returning"] not in got and ex.get("player back from an absence", 0) == 1
    assert I["s1_over"] in got and I["s3_leg"] in got                                                   # ordinary legs remain
    for needle in ("Overs only", "decided by 10 points or more", "saved or logged slips", "fewer than 3 of his team's last 5"):
        assert any(needle in x for x in r["rules"]), needle
    # each rule can be changed per request, and nothing else moves
    assert I["s1_under_reb"] in {leg["selection_id"] for leg in build_default(legs=15, max_per_game=6, sides="any")["legs"]}
    assert any(leg["game_id"] == "S2" for leg in build_default(legs=15, max_per_game=6, max_expected_margin=None)["legs"])
    assert any(leg["game_id"] == "S2" for leg in build_default(legs=15, max_per_game=6, max_expected_margin=20)["legs"])
    assert I["s0_best"] in {leg["selection_id"] for leg in build_default(legs=15, max_per_game=6, max_slips_per_player=3)["legs"]}
    assert I["s3_returning"] in {leg["selection_id"] for leg in build_default(legs=15, max_per_game=6, skip_returning=False)["legs"]}
    r = build_default(legs=15, max_per_game=6, exclude_player_ids=[A[3][0]])
    assert I["s3_leg"] not in {leg["selection_id"] for leg in r["legs"]} and r["excluded"].get("player excluded in the request") == 1
    c = login(app, "viewer@test.local", "viewer password 123")
    for bad in ({"sides": "under"}, {"max_expected_margin": 1}, {"max_slips_per_player": 0}, {"exclude_player_ids": list(range(1, 90))}):
        assert c.post("/api/v1/parlay/ticket/build", json=bad).status_code == 422, bad
