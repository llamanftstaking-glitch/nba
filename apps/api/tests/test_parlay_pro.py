"""Parlay Pro (0.9.0): market observations, DraftKings via ESPN public data, endpoints, slips, scanners, tracking.

The DraftKings payload is a trimmed REAL capture (tests/fixtures/espn_dk_propbets.json) served through httpx's mock
transport, so the real adapter code (pagination, provider-call log, schema checks) runs without network access.
All players, games and model outputs are SYNTHETIC test data."""
import copy
import json
from datetime import date, timedelta
from pathlib import Path
from types import SimpleNamespace as NS

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select, text

from conftest import SLATE, add_injuries, model_aware_quotes, seed_synthetic
from gizer import db as gdb
from gizer import ingestion
from gizer import markets as MK
from gizer import modeling as M
from gizer import research as R
from gizer import scanners as SC
from gizer.config import get_settings
from gizer.ledger import create_ticket, effective_n
from gizer.providers import EspnCoreProvider
from gizer.security import _ph

FX = json.loads((Path(__file__).parent / "fixtures" / "espn_dk_propbets.json").read_text())
EID = FX["event_id"]
ATH_A, ATH_B = "3062679", "4278039"     # A: has two colliding "Rebounds Milestones" ladders in the capture; B: clean
ST = {}


def items(pages=None):
    return [i for p in (pages or FX["pages"]) for i in p["items"]]


class Serve:
    """httpx transport serving the captured pages (or a 404 / broken payload)."""

    def __init__(self, pages=None, status=200, broken=False):
        self.pages, self.status, self.broken, self.calls = pages or FX["pages"], status, broken, 0

    def __call__(self, request: httpx.Request):
        self.calls += 1
        if self.status != 200:
            return httpx.Response(self.status, json={"error": "not found"})
        if self.broken:
            return httpx.Response(200, json={"unexpected": True})
        page = int(request.url.params.get("page", "1"))
        return httpx.Response(200, json=self.pages[page - 1])


def provider(serve: Serve) -> EspnCoreProvider:
    return EspnCoreProvider(client=httpx.Client(transport=httpx.MockTransport(serve)), sleep=lambda *_: None)


def repaged(its):
    half = max(1, len(its) // 2)
    return [{"count": len(its), "pageIndex": 1, "pageCount": 2, "items": its[:half]},
            {"count": len(its), "pageIndex": 2, "pageCount": 2, "items": its[half:]}]


@pytest.fixture(scope="module")
def app(db):
    st = seed_synthetic()
    M.run_all_backtests(register=True)
    now = gdb.utcnow()
    with gdb.session_scope() as s:
        for g in s.scalars(select(gdb.Game).where(gdb.Game.game_date == SLATE)):
            g.tipoff_utc = now + timedelta(hours=6)
        s.get(gdb.Game, "S0").espn_event_id = EID
        s.add(gdb.User(email="owner@test.local", password_hash=_ph.hash("correct horse battery"), role="owner"))
        s.add(gdb.User(email="viewer@test.local", password_hash=_ph.hash("viewer password 123"), role="viewer"))
        g0 = s.get(gdb.Game, "S0")
        pa, pb = st["players"][g0.home_team_id][0], st["players"][g0.away_team_id][0]
        s.get(gdb.Player, pa).espn_id, s.get(gdb.Player, pb).espn_id = ATH_A, ATH_B
    ST.update(st=st, pa=pa, pb=pb, now=now)
    model_aware_quotes([f"S{i}" for i in range(4)], now - timedelta(minutes=20))
    add_injuries([(st["players"][st["teams"][0]][7], "Synthetic Bench", st["teams"][0], "Day-To-Day")], at=now - timedelta(minutes=5))
    ST["dk"] = ingestion.ingest_draftkings(now=now - timedelta(minutes=2), provider=provider(Serve()), force=True)
    ST["edition"] = R.publish_edition(SLATE, "morning", now=now)
    from gizer.api import app as a
    return a


def login(app, email="owner@test.local", pw="correct horse battery"):
    c = TestClient(app)
    r = c.post("/api/v1/auth/login", json={"email": email, "password": pw})
    assert r.status_code == 200, r.text
    c.headers["X-CSRF-Token"] = r.json()["csrf"]
    return c


# ---------------------------------------------------------------- normalisation (pure)
def test_fixture_is_paged_and_parses_into_the_documented_contracts():
    assert [p["pageCount"] for p in FX["pages"]] == [2, 2]
    rows = MK.parse_dk_items(items(), EID)
    assert len(rows) == len(items())
    ms = [r for r in rows if r["contract"] == "milestone"]
    assert ms and all(r["side"] == "over" and r["comparator"] == "gte" and float(r["threshold"]).is_integer() for r in ms)
    assert all(r["original_description"].endswith(f"{r['threshold']:g}+") for r in ms)
    unl = [r for r in rows if r["side"] == "unlabelled"]
    tot = [r for r in unl if r["interpretation"] == "unlabelled"]
    assert tot and all(r["market"].startswith("player_") and r["contract"] == "over_under" and r["comparator"] is None for r in tot)
    pairs: dict = {}
    for r in tot:
        pairs.setdefault((r["espn_athlete_id"], r["type_id"]), []).append(r["threshold"])
    assert all(len(v) == 2 and v[0] == v[1] for v in pairs.values())          # paired, same target, no side label
    # Athlete A's two "Rebounds Milestones" ladders collide in the payload: the whole group is ambiguous, never quoted
    reb_a = [r for r in ms if r["espn_athlete_id"] == ATH_A and r["type_name"] == "Rebounds Milestones"]
    assert reb_a and all(r["interpretation"] == "ambiguous" for r in reb_a)
    reb_b = [r for r in ms if r["espn_athlete_id"] == ATH_B and r["stat"] == "reb"]
    assert reb_b and all(r["interpretation"] == "normalized" for r in reb_b)
    # game-level and period items are kept with their wording, not interpreted
    game = [r for r in rows if r["espn_athlete_id"] is None]
    assert game and all(r["interpretation"] == "unsupported" and r["market"] == "other" for r in game)
    assert len({(r["provider_market_id"], r["side"]) for r in rows}) == len(rows)   # identity is unique per payload


def test_parser_rejects_schema_changes_and_inconsistent_ladders():
    with pytest.raises(ValueError):
        MK.parse_dk_items([{"type": "Total Points"}], EID)
    base = next(i for i in items() if i["type"]["name"] == "Points Milestones" and ATH_B in i["athlete"]["$ref"])

    def rung(n, dec):
        x = copy.deepcopy(base)
        x["current"]["target"] = {"value": float(n), "displayValue": f"{n}+"}
        x["odds"]["decimal"]["value"] = str(dec)
        x["odds"]["american"]["value"] = str(MK.american_from_decimal(dec))
        return x
    ok = MK.parse_dk_items([rung(10, 1.5), rung(15, 2.2), rung(20, 4.0)], EID)
    assert {r["interpretation"] for r in ok} == {"normalized"}
    bad = MK.parse_dk_items([rung(10, 1.5), rung(15, 1.3), rung(20, 4.0)], EID)        # 15+ more likely than 10+
    assert {r["interpretation"] for r in bad} == {"ambiguous"}


def test_change_classification():
    base = {"threshold": 25.0, "status": "open", "price_american": -110, "price_decimal": 1.9091}
    assert MK.classify_change(None, base) == "new"
    assert MK.classify_change(base, dict(base)) == "same"
    assert MK.classify_change(base, {**base, "price_american": -120, "price_decimal": 1.8333}) == "price"
    assert MK.classify_change(base, {**base, "threshold": 26.0, "price_american": 105}) == "threshold"   # threshold wins
    assert MK.classify_change(base, {**base, "status": "unknown"}) == "status"
    assert MK.line_of({"threshold": 25.0, "comparator": "gte"}) == 24.5 and MK.line_of({"threshold": 221.5, "comparator": "gt"}) == 221.5


def test_kalshi_rows_are_yes_no_with_exchange_asks():
    mk = NS(kind="player", threshold=24.5, team_id=None, ticker="KX-T", player_id=7, market="player_pts", stat="pts",
            rules_primary="If X records 25+ points...", interpretation="normalized", interpretation_note=None, title="X: 25+",
            yes_sub_title="X: 25+")
    g = NS(id="G", home_team_id=1, away_team_id=2)
    rows = MK.kalshi_rows(mk, {"yes_ask": 0.56, "no_ask": 0.45, "status": "active"}, g)
    assert [(r["side"], r["contract"], r["threshold"], r["comparator"], r["status"]) for r in rows] == [
        ("yes", "yes_no", 25.0, "gte", "open"), ("no", "yes_no", 25.0, "gte", "open")]
    assert rows[0]["price_decimal"] == round(1 / 0.56, 4) and rows[0]["price_format"] == "exchange_ask"
    rows = MK.kalshi_rows(mk, {"yes_ask": None, "no_ask": 1.0, "status": "closed"}, g)
    assert all(r["price_american"] is None and r["price_format"] == "none" and r["status"] == "closed" for r in rows)


# ---------------------------------------------------------------- ingestion
def test_ingest_stores_observations_and_only_milestones_become_quotes(app):
    dk = ST["dk"]
    assert dk["games_fetched"] == 1 and dk["games_failed"] == [] and dk["items"] == len(items())
    assert dk["players_matched"] == 2 and dk["observations"]["new"] == len(items()) and dk["unlabelled_rows"] > 0
    with gdb.session_scope() as s:
        calls = list(s.scalars(select(gdb.ProviderCall).where(gdb.ProviderCall.provider == "espn_dk")))
        assert len(calls) == 2 and all(c.ok and f"/events/{EID}/" in c.endpoint for c in calls)   # both pages, logged
        obs = list(s.scalars(select(gdb.MarketObservation).where(gdb.MarketObservation.provider == "espn_dk")))
        assert {o.book for o in obs} == {"DraftKings"} and all(o.game_id == "S0" for o in obs)
        unl = [o for o in obs if o.side == "unlabelled"]
        assert unl and all(o.quote_snapshot_id is None for o in unl)
        quotes = list(s.scalars(select(gdb.OddsSnapshot).where(gdb.OddsSnapshot.provider == "espn_dk")))
        assert len(quotes) == dk["quotes_appended"] == dk["milestone_quotable"] > 0
        by_ref = {o.provider_market_id: o for o in obs}
        for q in quotes:
            o = by_ref[q.source_ref]
            assert (o.contract, o.side, o.interpretation) == ("milestone", "over", "normalized")
            assert q.side == "over" and q.line == o.threshold - 0.5 and q.book == "DraftKings" and q.origin == "provider"
            assert o.quote_snapshot_id == q.id
        # the colliding rebounds ladder of player A is never a quote
        assert not [q for q in quotes if q.subject_id == ST["pa"] and q.market == "player_reb"]
        assert not [q for q in quotes if "u1" in q.source_ref or "u2" in q.source_ref]
        assert {q.subject_id for q in quotes} == {ST["pa"], ST["pb"]}


def test_identical_pass_appends_nothing_then_heartbeat_then_changes(app):
    now = ST["now"]
    r = ingestion.ingest_draftkings(now=now + timedelta(minutes=1), provider=provider(Serve()), force=True)
    assert r["observations"]["unchanged"] == len(items()) and sum(v for k, v in r["observations"].items() if k != "unchanged") == 0
    assert r["quotes_appended"] == 0
    # within the minimum interval nothing is fetched at all
    srv = Serve()
    r = ingestion.ingest_draftkings(now=gdb.utcnow(), provider=provider(srv))
    assert r["games_skipped_recent"] == 1 and srv.calls == 0
    # one price move, one threshold move on an unlabelled line, one removed milestone
    its = copy.deepcopy(items())
    mil = sorted([i for i in its if i["type"]["name"] == "Points Milestones" and ATH_B in i["athlete"]["$ref"]],
                 key=lambda i: i["current"]["target"]["value"])
    moved, removed = mil[0], mil[-1]          # lowest rung re-priced (ladder stays consistent), highest rung withdrawn
    moved["odds"]["american"]["value"], moved["odds"]["decimal"]["value"] = "-999", "1.10"
    tot = next(i for i in its if i["type"]["name"] == "Total Points" and ATH_B in i["athlete"]["$ref"])
    tot["current"]["target"]["value"] += 1
    its.remove(removed)
    with gdb.session_scope() as s:
        before = s.scalar(select(func.count()).select_from(gdb.OddsSnapshot).where(gdb.OddsSnapshot.provider == "espn_dk"))
    r = ingestion.ingest_draftkings(now=now + timedelta(minutes=30), provider=provider(Serve(repaged(its))), force=True)
    ob = r["observations"]
    assert (ob["price"], ob["threshold"], ob["new"]) == (1, 1, 0) and r["removed"] == 1
    with gdb.session_scope() as s:
        last = {(o.provider_market_id): o for o in s.scalars(select(gdb.MarketObservation).where(
            gdb.MarketObservation.provider == "espn_dk").order_by(gdb.MarketObservation.id))}
        gone = [o for o in last.values() if o.status == "unknown"]
        assert len(gone) == 1 and "Not listed" in gone[0].interpretation_note and gone[0].change == "status"
        new_q = list(s.scalars(select(gdb.OddsSnapshot).where(gdb.OddsSnapshot.provider == "espn_dk",
                                                              gdb.OddsSnapshot.id > 0).order_by(gdb.OddsSnapshot.id.desc()).limit(2)))
        assert s.scalar(select(func.count()).select_from(gdb.OddsSnapshot).where(gdb.OddsSnapshot.provider == "espn_dk")) == before + 2
        assert sorted([q.price_american for q in new_q], key=lambda v: (v is None, v)) == [-999, None]   # moved; withdrawn rung
    # a heartbeat re-records an unchanged row only once the last stored row is HEARTBEAT_HOURS old
    row = {"book": "owner", "provider_market_id": "hb-test", "game_id": "S0", "market": "total", "contract": "over_under",
           "side": "over", "threshold": 221.5, "comparator": "gt", "price_american": -110, "price_decimal": 1.9091,
           "price_format": "american", "status": "open", "interpretation": "normalized"}
    with gdb.session_scope() as s:
        assert MK.record(s, "manual", [row], now)["counts"]["new"] == 1
        assert MK.record(s, "manual", [row], now + timedelta(hours=1))["counts"]["unchanged"] == 1
        assert MK.record(s, "manual", [row], now + timedelta(hours=MK.HEARTBEAT_HOURS, minutes=1))["counts"]["same"] == 1
        assert [o.change for o in s.scalars(select(gdb.MarketObservation).where(
            gdb.MarketObservation.provider_market_id == "hb-test").order_by(gdb.MarketObservation.id))] == ["new", "same"]


def test_provider_errors_are_recorded_never_raised(app):
    r = ingestion.ingest_draftkings(now=ST["now"], provider=provider(Serve(status=404)), force=True)
    assert r["games_fetched"] == 0 and r["games_failed"] and "404" in r["games_failed"][0]["error"]
    r = ingestion.ingest_draftkings(now=ST["now"], provider=provider(Serve(broken=True)), force=True)
    assert r["games_failed"] and "schema" in r["games_failed"][0]["error"]
    with gdb.session_scope() as s:
        assert s.scalar(select(func.count()).select_from(gdb.ProviderCall).where(gdb.ProviderCall.provider == "espn_dk",
                                                                                gdb.ProviderCall.ok.is_(False))) >= 1


@pytest.mark.parametrize("table", ["market_observations", "scanner_runs", "scanner_records"])
def test_new_history_tables_are_append_only(app, table):
    SC.run_scanners(SLATE, "manual", only=["master_leg"], auto_paper=False)
    for stmt in (f"update {table} set id = id", f"delete from {table}", f"truncate {table}"):
        with pytest.raises(Exception, match="immutable"):
            with gdb.get_engine().begin() as c:
                c.execute(text(stmt))


# ---------------------------------------------------------------- research pipeline
def test_draftkings_ladder_is_evaluated_like_kalshi_with_one_main_line(app):
    with gdb.session_scope() as s:
        eid = ST["edition"]["id"]
        dk = list(s.scalars(select(gdb.Selection).where(gdb.Selection.edition_id == eid, gdb.Selection.book == "DraftKings",
                                                        gdb.Selection.subject_type == "player")))
        assert dk and all(x.side == "over" and x.line % 1 == 0.5 for x in dk)
        assert len({x.key for x in dk}) == len(dk) and all(x.key.endswith(f":{x.line:g}") for x in dk)   # keyed per rung
        mains: dict = {}
        for x in dk:
            if x.evidence.get("main_line"):
                mains.setdefault((x.subject_id, x.market), set()).add(x.line)
        assert mains and all(len(v) == 1 for v in mains.values())
        assert all(x.evidence.get("contract") for x in dk)                      # provider market id kept for audit
        assert not [x for x in dk if x.subject_id == ST["pa"] and x.market == "player_reb"]
    assert R.RISK_POLICY["version"] == "gizer-risk-1.5"                         # DraftKings ingestion changed no risk rule (1.5 is D-044)


# ---------------------------------------------------------------- endpoints
NEW_GETS = ["/parlay/slate", "/parlay/games/S0/markets", "/parlay/compare?game_id=S0&stat=total", "/parlay/slips",
            "/scanners", "/scanners/top_one/results"]


@pytest.mark.parametrize("path", NEW_GETS)
def test_new_routes_require_authentication(app, path):
    assert TestClient(app).get("/api/v1" + path).status_code == 401


def test_slate_shape(app):
    c = login(app)
    r = c.get(f"/api/v1/parlay/slate?date={SLATE}").json()
    assert set(r) >= {"date", "games", "providers"} and len(r["games"]) == 4
    g = next(x for x in r["games"] if x["game_id"] == "S0")
    assert set(g) >= {"game_id", "label", "tipoff_utc", "status", "home", "away", "lineup_status", "providers"}
    assert set(g["home"]) >= {"team_id", "abbr", "name", "logo_url", "score"} and set(g["lineup_status"]) == {"home", "away"}
    assert g["providers"]["DraftKings"] > 0 and g["providers"]["Fanatics"] is None and g["providers"]["FanDuel"] is None
    names = {p["name"]: p for p in r["providers"]}
    assert names["Fanatics"]["connected"] is False and "Not connected" in names["Fanatics"]["note"]
    assert names["FanDuel"]["connected"] is False and "Not connected" in names["FanDuel"]["note"]
    assert names["DraftKings (via ESPN public data)"]["connected"] and names["DraftKings (via ESPN public data)"]["last_observed_at"]
    assert "real-time" in " ".join(r["notes"]) and "not real-time" in " ".join(r["notes"])


def test_game_markets_shape_and_unlabelled_pairs_are_never_over_under(app):
    c = login(app)
    r = c.get("/api/v1/parlay/games/S0/markets?category=points").json()
    assert set(r) >= {"game_id", "category", "categories", "players"}
    assert {x["id"] for x in r["categories"]} >= {"popular", "points", "rebounds", "assists", "threes", "pra", "combos", "game",
                                                   "alternates"}
    assert all(set(x) == {"id", "label", "available", "count"} for x in r["categories"])
    assert r["players"]
    for p in r["players"]:
        assert set(p) >= {"player_id", "name", "team_abbr", "headshot_url", "lineup_status", "injury_status", "markets"}
        for m in p["markets"]:
            assert set(m) >= {"market", "stat", "main_line", "books", "selection_id", "model"} and m["stat"] == "pts"
            dk = m["books"].get("DraftKings")
            if dk:
                for pair in dk["unlabelled_pairs"]:
                    assert len(pair["prices"]) == 2 and "no side label" in pair["note"]
                if dk["main_line"]:
                    assert dk["main_line"]["under"] is None                # milestones are one-sided
            if m["model"] is None:                                         # no probability computed on the fly
                if m["selection_id"] is not None:
                    with gdb.session_scope() as s:
                        assert s.get(gdb.Selection, m["selection_id"]).prob is None
            else:
                with gdb.session_scope() as s:
                    x = s.get(gdb.Selection, m["selection_id"])
                    assert x.prob == m["model"]["prob"] and x.edition_id == ST["edition"]["id"]
    with_pairs = [m for p in r["players"] for m in p["markets"] if (m["books"].get("DraftKings") or {}).get("unlabelled_pairs")]
    assert with_pairs
    alt = c.get("/api/v1/parlay/games/S0/markets?category=alternates").json()
    ladder = [x for p in alt["players"] for m in p["markets"] for x in m.get("ladder", [])]
    assert ladder and all(x["book"] in ("DraftKings", "Kalshi") for x in ladder)
    assert c.get("/api/v1/parlay/games/S0/markets?category=nope").status_code == 422
    assert c.get("/api/v1/parlay/games/NOPE/markets").status_code == 404
    gm = c.get("/api/v1/parlay/games/S0/markets?category=game").json()
    assert gm["players"] == [] and gm["game_markets"] is not None


def test_player_research_and_compare(app):
    c = login(app)
    r = c.get(f"/api/v1/parlay/players/{ST['pb']}/research?stat=pts").json()
    assert [w["window"] for w in r["averages"]] == ["L5", "L10", "L20", "season"] and all("n" in w for w in r["averages"])
    assert len(r["game_log"]) == 20 and r["market_history"] and all(o["stat"] == "pts" for o in r["market_history"])
    assert "missed" in r["definition"] and set(r) >= {"minutes", "usage", "availability", "lineup", "model", "selections"}
    assert c.get(f"/api/v1/parlay/players/{ST['pb']}/research?stat=xyz").status_code == 422
    cmp_ = c.get(f"/api/v1/parlay/compare?game_id=S0&player_id={ST['pb']}&stat=pts").json()
    books = {b["book"]: b for b in cmp_["books"]}
    assert set(books) == {"Kalshi", "DraftKings", "FanDuel", "Fanatics"}
    assert books["DraftKings"]["latest"] and books["Fanatics"]["connected"] is False and books["Fanatics"]["missing"]
    assert any("no side label" in m for m in books["DraftKings"]["missing"])
    assert cmp_["combined_quote"] is None and cmp_["combined_quote_label"] == "UNAVAILABLE"
    assert c.get("/api/v1/parlay/compare?game_id=S0&stat=pts").status_code == 422


def _ids(n=2, game=None):
    with gdb.session_scope() as s:
        q = select(gdb.Selection.id).where(gdb.Selection.edition_id == ST["edition"]["id"], gdb.Selection.prob.is_not(None))
        if game:
            q = q.where(gdb.Selection.game_id == game)
        rows = list(s.scalars(q.order_by(gdb.Selection.game_id, gdb.Selection.id)))
        by_game: dict = {}
        for i in rows:
            by_game.setdefault(s.get(gdb.Selection, i).game_id, i)
        return list(by_game.values())[:n]


def test_slip_evaluate_never_returns_a_combined_quote(app):
    c = login(app)
    ids = _ids(2)
    for legs in ([{"selection_id": ids[0]}], [{"selection_id": i} for i in ids]):
        r = c.post("/api/v1/parlay/slip/evaluate", json={"legs": legs})
        assert r.status_code == 200, r.text
        b = r.json()
        assert b["combined_quote"] is None and b["combined_quote_label"] == "UNAVAILABLE"
        assert set(b["shared_dependencies"]) == {"same_game", "same_team", "same_player"}
        assert "reference_price" not in b                                     # leg prices are never multiplied
    with gdb.session_scope() as s:
        unl = s.scalar(select(gdb.MarketObservation.id).where(gdb.MarketObservation.side == "unlabelled",
                                                             gdb.MarketObservation.interpretation == "unlabelled"))
        ms = s.scalar(select(gdb.MarketObservation.id).where(gdb.MarketObservation.provider == "espn_dk",
                                                            gdb.MarketObservation.quote_snapshot_id.is_not(None)))
    b = c.post("/api/v1/parlay/slip/evaluate", json={"legs": [{"selection_id": ids[0]}, {"market_observation_id": unl}]}).json()
    assert b["joint_available"] is False and b["joint_prob"] is None and b["legs"][1]["resolved"] is False
    assert "no side label" in b["legs"][1]["reason"] and b["combined_quote"] is None
    b = c.post("/api/v1/parlay/slip/evaluate", json={"legs": [{"market_observation_id": ms}]}).json()
    assert b["legs"][0]["resolved"] is True and b["legs"][0]["book"] == "DraftKings" and b["combined_quote_label"] == "UNAVAILABLE"
    assert c.post("/api/v1/parlay/slip/evaluate", json={"legs": [{"selection_id": 1, "market_observation_id": 1}]}).status_code == 422
    assert c.post("/api/v1/parlay/slip/evaluate", json={"legs": []}).status_code == 422
    assert c.post("/api/v1/parlay/slip/evaluate", json={"legs": [{"selection_id": 999999999}]}).status_code == 404


def test_slips_are_owner_only_and_create_no_paper_ticket(app):
    c = login(app)
    with gdb.session_scope() as s:
        n0 = s.scalar(select(func.count()).select_from(gdb.PaperTicket))
    ids = _ids(2)
    body = {"name": "Two-game research", "legs": [{"selection_id": i} for i in ids]}
    v = login(app, "viewer@test.local", "viewer password 123")
    assert v.post("/api/v1/parlay/slips", json=body).status_code == 403
    assert TestClient(app, cookies=dict(c.cookies)).post("/api/v1/parlay/slips", json=body).status_code == 403   # no CSRF token
    r = c.post("/api/v1/parlay/slips", json=body)
    assert r.status_code == 200 and r.json()["snapshot"]["combined_quote"] is None
    sid = r.json()["id"]
    assert [x["id"] for x in c.get("/api/v1/parlay/slips").json()["items"]] == [sid]
    assert v.get("/api/v1/parlay/slips").json()["items"] == []                    # private to the account that saved them
    assert v.post(f"/api/v1/parlay/slips/{sid}/delete").status_code == 403
    assert c.post(f"/api/v1/parlay/slips/{sid}/delete").json() == {"id": sid, "deleted": True}
    assert c.post(f"/api/v1/parlay/slips/{sid}/delete").status_code == 404
    assert c.get("/api/v1/parlay/slips").json()["items"] == []
    with gdb.session_scope() as s:
        assert s.scalar(select(func.count()).select_from(gdb.PaperTicket)) == n0
        acts = set(s.scalars(select(gdb.AuditLog.action)))
        assert {"parlay_slip_saved", "parlay_slip_deleted"} <= acts


def test_odds_api_is_on_demand_and_refuses_without_key_or_credits(app, monkeypatch):
    c = login(app)
    r = c.post("/api/v1/parlay/games/S0/odds-api/refresh").json()
    assert r["available"] is False and "not configured" in r["reason"]
    cfg = get_settings()
    monkeypatch.setattr(cfg, "odds_api_key", "test-key-not-real")
    with gdb.session_scope() as s:
        s.add(gdb.ProviderCall(provider="oddsapi", endpoint="/x", status=200, ok=True, duration_ms=1,
                               quota_cost=cfg.odds_api_monthly_quota - 5))

    class NoCalls(ingestion.OddsApiProvider):
        def get_json(self, *a, **k):
            raise AssertionError("no request may be sent when credits are insufficient")
    r = ingestion.fetch_oddsapi_game("S0", provider=NoCalls())
    assert r["available"] is False and "insufficient" in r["reason"] and r["remaining"] == 5
    v = login(app, "viewer@test.local", "viewer password 123")
    assert v.post("/api/v1/parlay/games/S0/odds-api/refresh").status_code == 403
    import inspect

    from gizer import jobs
    assert "ingest_player_props(" not in inspect.getsource(jobs)                 # the all-markets ingest is never scheduled
    # D-051: the only scheduled use of The Odds API is one daily fetch of the configured markets.
    assert [e[0] for e in jobs.SCHEDULE if "odds" in e[6].lower() or e[0] == "fanduel_daily"] == ["fanduel_daily"]
    assert sum(1 for e in jobs.SCHEDULE if e[0] == "fanduel_daily") == 1 and "fetch_oddsapi" not in inspect.getsource(jobs).replace(
        "ingestion.fetch_oddsapi_daily(d)", "")


def test_daily_fanduel_fetch_is_two_markets_all_or_nothing(app, monkeypatch):
    """D-051: the scheduled fetch asks for the configured markets only, for games not yet started, and asks for nothing
    when the month's credits do not cover every game."""
    from gizer import credentials
    monkeypatch.setattr(credentials, "odds_api_configured", lambda: True)
    asked = []

    class Fake:
        used = 0

        def month_usage(self):
            return self.used

        def events(self):
            asked.append("events")
            return []

        def player_props(self, event_id, markets=()):
            raise AssertionError("no event is listed in this fixture")

    with gdb.session_scope() as s:
        n = len([g for g in s.scalars(select(gdb.Game).where(gdb.Game.game_date == SLATE, gdb.Game.status == "scheduled"))
                 if g.tipoff_utc is None or g.tipoff_utc > gdb.utcnow()])
    p = Fake()
    r = ingestion.fetch_oddsapi_daily(SLATE, provider=p)
    if n == 0:
        assert r["ran"] is False and "before tip-off" in r["reason"]
    else:
        assert r["ran"] is True and r["markets"] == ["player_points", "player_rebounds"] and len(r["games"]) == n
        assert r["credits_estimated"] == 0 and all(g["reason"] == "The Odds API lists no event for this game." for g in r["games"])
        p.used = ingestion.get_settings().odds_api_monthly_quota - (2 * n - 1)      # one credit short of all games
        asked.clear()
        r = ingestion.fetch_oddsapi_daily(SLATE, provider=p)
        assert r["ran"] is False and "insufficient" in r["reason"] and r["credits_needed"] == 2 * n and asked == []
    monkeypatch.setattr(ingestion.get_settings(), "odds_api_daily_markets", "", raising=False)
    assert ingestion.fetch_oddsapi_daily(SLATE, provider=p)["ran"] is False


# ---------------------------------------------------------------- scanners
def test_scanners_abstain_on_an_empty_slate(app):
    empty = SLATE + timedelta(days=200)
    out = SC.run_scanners(empty, "manual")
    assert set(out) >= set(SC.ORDER)
    with gdb.session_scope() as s:
        for name in SC.ORDER:
            res = SC.results(s, name, empty)
            assert res["run"] is not None and res["run"]["games"] == 0
            assert all(r["status"] != "included" for r in res["records"])
        assert "nothing to validate" in SC.results(s, "validation", empty)["records"][0]["reason"]


def test_scanners_on_the_pipeline_slate_respect_their_limits(app):
    SC.run_scanners(SLATE, "edition", ST["edition"]["id"])
    with gdb.session_scope() as s:
        one = SC.results(s, "top_one", SLATE)["records"]
        two = SC.results(s, "top_two", SLATE)["records"]
        for g in ("S0", "S1", "S2", "S3"):
            inc1 = [r for r in one if r["game_id"] == g and r["status"] == "included"]
            ab1 = [r for r in one if r["game_id"] == g and r["kind"] == "abstention"]
            assert len(inc1) + len(ab1) == 1 and all(r["reason"] for r in one)
            inc2 = [r for r in two if r["game_id"] == g and r["status"] == "included"]
            assert len(inc2) <= 2
            if len(inc2) == 2:
                a, b = (s.get(gdb.Selection, r["selection_id"]) for r in inc2)
                assert a.subject_id != b.subject_id
            if len(inc2) < 2:
                assert [r for r in two if r["game_id"] == g and r["kind"] == "abstention"]   # abstention reason recorded
            for r in inc1 + inc2:
                x = s.get(gdb.Selection, r["selection_id"])
                assert R.top_pick_eligible(x) and x.subject_type == "player" and x.edition_id == ST["edition"]["id"]
        ml = SC.results(s, "master_leg", SLATE)
        assert ml["run"]["markets"] >= sum(1 for _ in s.scalars(select(gdb.Selection.id).where(
            gdb.Selection.edition_id == ST["edition"]["id"], gdb.Selection.subject_type == "player")))
        cov = SC.results(s, "market_coverage", SLATE)["records"]
        s0 = next(r for r in cov if r["game_id"] == "S0" and r["kind"] == "summary")
        assert s0["detail"]["markets_listed"]["espn_dk"] > 0 and "not real-time" in s0["reason"]
        assert [r for r in cov if r["game_id"] == "S1" and r["kind"] == "abstention"]   # no observation stored for S1


def test_dependency_check():
    corr = {"teammate": {"pts|pts": -0.12, "ast|reb": 0.03}, "opponent": {"pts|pts": 0.05}}
    a = NS(subject_id=1, team_id=10, market="player_pts")
    assert SC.dependency(a, NS(subject_id=1, team_id=10, market="player_reb"), corr)[0] is False          # same player
    ok, why, rho = SC.dependency(a, NS(subject_id=2, team_id=10, market="player_pts"), corr)
    assert ok is False and rho == -0.12 and "obvious dependency" in why                                  # same team, |rho| high
    assert SC.dependency(NS(subject_id=1, team_id=10, market="player_ast"), NS(subject_id=2, team_id=10, market="player_reb"),
                         corr)[0] is True
    assert SC.dependency(a, NS(subject_id=2, team_id=10, market="player_pts"), None)[0] is None          # cannot check: abstain
    assert SC.dependency(a, NS(subject_id=3, team_id=11, market="player_pts"), corr)[0] is True          # different teams


@pytest.fixture()
def synthetic_picks(app):
    """A separate synthetic slate with hand-made qualified main-line selections (immutable rows, test data only)."""
    ST["synthetic_n"] = ST.get("synthetic_n", 0) + 1
    d = SLATE + timedelta(days=60 + ST["synthetic_n"])       # one fresh slate per test
    now = gdb.utcnow()
    teams = ST["st"]["teams"]
    with gdb.session_scope() as s:
        mv = gdb.ModelVersion(family="player_test", name="synthetic", version=f"t{now.timestamp()}", status="production",
                              params={}, created_by="test")
        s.add(mv)
        s.flush()
        eid = s.scalar(text("select nextval('editions_id_seq')"))
        gid = f"P{ST['synthetic_n']:04d}"
        s.add(gdb.Game(id=gid, season="2025-26", game_date=d, home_team_id=teams[0], away_team_id=teams[1], status="scheduled",
                       provider="synthetic", tipoff_utc=now + timedelta(hours=5)))
        h, a = ST["st"]["players"][teams[0]], ST["st"]["players"][teams[1]]
        spec = [(h[0], teams[0], "player_pts", 0.62, 0.58), (h[0], teams[0], "player_reb", 0.61, 0.57),   # same player as #1
                (h[1], teams[0], "player_pts", 0.60, 0.56), (a[0], teams[1], "player_ast", 0.59, 0.55)]
        sels = []
        for i, (pid, tid, market, p, lo) in enumerate(spec):
            q = gdb.OddsSnapshot(game_id=gid, market=market, subject_type="player", subject_id=pid, side="over", line=10.5 + i,
                                 price_american=-110, book="TestBook", provider="synthetic", ingested_at=now)
            s.add(q)
            s.flush()
            x = gdb.Selection(edition_id=eid, game_id=gid, game_date=d, key=f"{gid}:{market}:{pid}:over:TestBook", market=market,
                              subject_type="player", subject_id=pid, subject_name=f"P{pid}", team_id=tid, side="over",
                              line=10.5 + i, price_american=-110, book="TestBook", odds_snapshot_id=q.id, model_version_id=mv.id,
                              projection=12.0, prob=p, prob_low=lo, prob_high=p + 0.04, breakeven=0.5238, edge=p - 0.5238,
                              sample_size=40, evidence_score=80, classification="standard", rejection_reasons=[],
                              evidence={"main_line": True, "market_label": f"P{pid} Over {10.5 + i:g}", "game_label": "T",
                                        "origin": "provider", "components": [], "supporting": [], "opposing": []})
            s.add(x)
            sels.append(x)
        s.add(gdb.Edition(id=eid, game_date=d, kind="morning", version=1, key=f"{d:%Y%m%d}-v1-test", summary={}, changes=[],
                          content_sha256="x"))
        s.add(gdb.ProviderCall(provider="synthetic", endpoint="/q", status=200, ok=True, duration_ms=1, called_at=now))
        s.flush()
        ids = [x.id for x in sels]
    add_injuries([], at=now)
    return {"date": d, "game": gid, "ids": ids, "corr": None}


def test_top_one_top_two_validation_and_tracking(synthetic_picks, monkeypatch):
    d, gid, ids = synthetic_picks["date"], synthetic_picks["game"], synthetic_picks["ids"]
    # make the dependency estimate explicit: teammates' points are strongly dependent, ast is not
    monkeypatch.setattr(SC.ScanContext, "__init__", _ctx_with_corr(SC.ScanContext.__init__,
                                                                  {"teammate": {"pts|pts": -0.2, "pts|reb": 0.3}, "opponent": {"ast|pts": 0.01}}))
    SC.run_scanners(d, "edition")
    with gdb.session_scope() as s:
        one = [r for r in SC.results(s, "top_one", d)["records"] if r["status"] == "included"]
        two = [r for r in SC.results(s, "top_two", d)["records"] if r["status"] == "included"]
        assert [r["selection_id"] for r in one] == [ids[0]]
        # #2 is the same player and #3 a teammate with |rho| >= 0.10: the second record is the opponent's assists
        assert [r["selection_id"] for r in two] == [ids[0], ids[3]]
        checked = two[1]["detail"]["checked"]
        assert [c["passes"] for c in checked] == [False, False, True] and "Same player" in checked[0]["reason"]
        val = SC.results(s, "validation", d)["records"]
        assert {r["status"] for r in val} == {"confirmed"} and {r["selection_id"] for r in val} == {ids[0], ids[3]}
        t1 = [t for t in s.scalars(select(gdb.PaperTicket).where(gdb.PaperTicket.game_date == d))]
        cats = sorted(t.category for t in t1)
        assert cats == ["top_one", "top_two"] and all(t.source == "auto" for t in t1)
    # re-running never duplicates tickets
    SC.run_scanners(d, "edition")
    with gdb.session_scope() as s:
        assert s.scalar(select(func.count()).select_from(gdb.PaperTicket).where(gdb.PaperTicket.game_date == d)) == 2
        # the top-one quote moves: validation demotes it (and nothing is promoted)
        x = s.get(gdb.Selection, ids[0])
        s.add(gdb.OddsSnapshot(game_id=gid, market=x.market, subject_type="player", subject_id=x.subject_id, side="over",
                               line=x.line, price_american=-150, book="TestBook", provider="synthetic"))
    SC.run_scanners(d, "manual", only=["validation"], auto_paper=False)
    with gdb.session_scope() as s:
        val = SC.results(s, "validation", d)["records"]
        assert {r["selection_id"]: r["status"] for r in val} == {ids[0]: "demoted", ids[3]: "confirmed"}
        assert "quote changed" in next(r for r in val if r["selection_id"] == ids[0])["reason"]
        inc = {r["selection_id"] for r in SC.results(s, "top_two", d)["records"] if r["status"] == "included"}
        assert {r["selection_id"] for r in val} <= inc                     # validation only sees what was already included
        res = SC.results(s, "top_one", d)
        assert res["records"][0]["effective_status"] == "demoted" and res["records"][0]["status"] == "included"


def _ctx_with_corr(orig, corr):
    def init(self, *a, **k):
        orig(self, *a, **k)
        self.corr = corr
    return init


def test_validation_can_only_demote(app, synthetic_picks):
    d = synthetic_picks["date"]
    SC.run_scanners(d, "edition", auto_paper=False)
    for _ in range(2):
        SC.run_scanners(d, "manual", only=["validation"], auto_paper=False)
    with gdb.session_scope() as s:
        for run in s.scalars(select(gdb.ScannerRun).where(gdb.ScannerRun.scanner == "validation")):
            st = set(s.scalars(select(gdb.ScannerRecord.status).where(gdb.ScannerRecord.run_id == run.id)))
            assert st <= {"confirmed", "demoted", "abstained"}
        for r in s.scalars(select(gdb.ScannerRecord).where(gdb.ScannerRecord.scanner == "validation", gdb.ScannerRecord.kind == "record")):
            src = s.get(gdb.ScannerRecord, r.detail["scanner_record_id"])
            assert src.status == "included" and src.selection_id == r.selection_id


def test_availability_scanner_invalidates_on_an_out_listing(app, synthetic_picks):
    d, gid, ids = synthetic_picks["date"], synthetic_picks["game"], synthetic_picks["ids"]
    SC.run_scanners(d, "edition", auto_paper=False)
    with gdb.session_scope() as s:
        x = s.get(gdb.Selection, ids[0])
        s.add(gdb.ResearchEvent(kind="availability_change", ref_type="player", ref_id=str(x.subject_id), game_date=d,
                                actor="test", detail={"player_id": x.subject_id, "player_name": x.subject_name, "team_id": x.team_id,
                                                      "previous_status": None, "current_status": "Out", "previous_class": "available",
                                                      "current_class": "out", "material": True, "game_id": gid, "source": "synthetic"}))
    SC.run_scanners(d, "availability", only=["availability", "validation"], auto_paper=False)
    with gdb.session_scope() as s:
        av = SC.results(s, "availability", d)["records"]
        assert any(r["selection_id"] == ids[0] and r["status"] == "invalidated" for r in av)
        val = {r["selection_id"]: r for r in SC.results(s, "validation", d)["records"]}
        assert val[ids[0]]["status"] == "demoted" and "Availability scanner" in val[ids[0]]["reason"]


def test_scanner_endpoints(app):
    c = login(app)
    r = c.get("/api/v1/scanners").json()
    assert [x["id"] for x in r["items"]] == SC.ORDER
    assert all(set(x) >= {"id", "name", "last_run", "runs_7d"} for x in r["items"])
    lr = next(x for x in r["items"] if x["id"] == "top_one")["last_run"]
    assert set(lr) >= {"at", "games", "markets", "qualified", "rejected", "missing_data", "duration_ms"}
    res = c.get(f"/api/v1/scanners/top_one/results?date={SLATE}").json()
    assert res["records"] and all(x["reason"] for x in res["records"])
    assert c.get("/api/v1/scanners/nope/results").status_code == 404


# ---------------------------------------------------------------- tracking
def test_effective_n_does_not_count_overlapping_tickets_as_independent():
    def t(i, keys, res):
        return (NS(id=i, game_date=date(2026, 1, 1), legs=[{"key": k} for k in keys]), NS(result=res))
    rows = [t(1, ["a"], "win"), t(2, ["a", "b"], "loss"), t(3, ["c"], "loss"), t(4, ["d"], "unresolved"), t(5, ["b"], "win")]
    e = effective_n(rows)
    assert e["decided"] == 4 and e["effective_n"] == 3 and e["distinct_selections"] == 3 and "not counted" in e["overlap_note"]


def test_strategies_report_categories_separately(app):
    c = login(app)
    with gdb.session_scope() as s:
        x = s.scalar(select(gdb.Selection).where(gdb.Selection.edition_id == ST["edition"]["id"], gdb.Selection.prob.is_not(None)))
        create_ticket(s, [x], source="owner", created_by="test", category="top_one")
    g = {x["key"]: x for x in c.get("/api/v1/performance/strategies").json()["groups"]}
    for k in ("category_single", "category_top_one", "category_top_two", "category_sgp", "category_cross",
              "legs_2", "legs_3", "legs_4", "legs_5"):
        assert k in g and "effective_n" in g[k] and "losses" in g[k]
    assert g["category_top_one"]["tickets"] >= 1
    t = c.get("/api/v1/paper/tickets").json()["items"]
    assert all(x["category"] in ("single", "top_one", "top_two", "sgp", "cross", "mixed") for x in t)
    with gdb.session_scope() as s:
        with pytest.raises(ValueError):
            create_ticket(s, [x], source="owner", created_by="test", category="anything")


# ---------------------------------------------------------------- JARVIS
def test_jarvis_parlay_tools_are_read_only_and_bounded(app, monkeypatch):
    from gizer import jarvis_tools as T
    monkeypatch.setattr(ingestion, "today_et", lambda: SLATE)
    names = {"get_parlay_slate", "get_game_markets", "compare_market_observations", "get_scanner_results", "evaluate_research_slip"}
    assert names <= set(T.BY_NAME) and not [n for n in names if T.BY_NAME[n].writes]
    with gdb.session_scope() as s:
        n0 = s.scalar(select(func.count()).select_from(gdb.ParlaySlip))
    ids = _ids(2)
    r = T.execute("evaluate_research_slip", {"legs": [{"selection_id": i} for i in ids]}, {})
    assert r["ok"], r["error"]
    out = json.loads(r["content"])
    assert out["combined_quote"] is None and out["combined_quote_label"] == "UNAVAILABLE" and "nothing is saved" in out["note"]
    assert T.execute("evaluate_research_slip", {"legs": [{"selection_id": 1, "market_observation_id": 2}]}, {})["ok"] is False
    assert T.execute("evaluate_research_slip", {"legs": [{"selection_id": i} for i in range(1, 9)]}, {})["ok"] is False
    assert T.execute("get_game_markets", {"game_id": "S0", "category": "points", "player_id": ST["pb"]}, {})["ok"]
    assert T.execute("get_game_markets", {"game_id": "S0", "category": "sql"}, {})["ok"] is False
    assert T.execute("get_scanner_results", {"scanner": "top_one", "date": SLATE.isoformat()}, {})["ok"]
    assert len(T.execute("get_parlay_slate", {}, {})["content"]) <= T.MAX_RESULT_CHARS
    with gdb.session_scope() as s:
        assert s.scalar(select(func.count()).select_from(gdb.ParlaySlip)) == n0
