"""Kalshi market watch at slate scale: the SQL movement path (`kalshi.movement_many`) must equal the original Python
computation (`kalshi.movement` over every loaded observation) field by field, and `/kalshi/summary` must report the
same sync status and counts as `/kalshi/markets`. All data here is SYNTHETIC."""
import random
from datetime import date, datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from gizer import db as gdb
from gizer import ingestion, kalshi
from gizer.providers import ABBR_TO_ID
from gizer.security import _ph

D = date(2026, 12, 2)
NOW = datetime(2026, 12, 2, 23, 0, tzinfo=timezone.utc)  # 18:00 ET; ET midnight is 05:00 UTC
DAY0 = datetime(2026, 12, 2, 5, 0, tzinfo=timezone.utc)
TICKERS: list[str] = []


def _price(rng):
    """Prices on a 0.0001 grid, so midpoints land on exact 5th-decimal ties that exercise rounding."""
    return round(rng.randint(1, 9999) / 10000, 4)


def _snap(rng, tk, at):
    kind = rng.random()
    yb = ya = None
    if kind < 0.6:
        a, b = sorted((_price(rng), _price(rng)))
        yb, ya = a, b
    elif kind < 0.65:
        yb, ya = 0.0, rng.choice([0.99, 1.0, 0.995])  # empty book: no midpoint
    elif kind < 0.7:
        yb, ya = _price(rng), None
    elif kind < 0.75:
        yb, ya = 0.7, 0.6  # crossed: no midpoint
    last = None if rng.random() < 0.3 else _price(rng)
    return gdb.KalshiSnapshot(ticker=tk, observed_at=at, yes_bid=yb, yes_ask=ya, no_bid=None, no_ask=None, last_price=last,
                              yes_bid_size=None, yes_ask_size=None, volume=float(rng.randint(0, 5000)), volume_24h=None,
                              open_interest=None, status=rng.choice(["active", "active", "closed"]))


@pytest.fixture(scope="module", autouse=True)
def slate(db):
    ingestion.seed_reference()
    rng = random.Random(29)
    with gdb.session_scope() as s:
        for gid, away, home in (("KS1", "DAL", "DEN"), ("KS2", "DET", "ORL")):
            s.add(gdb.Game(id=gid, season="2026-27", game_date=D, home_team_id=ABBR_TO_ID[home], away_team_id=ABBR_TO_ID[away],
                           status="scheduled", provider="synthetic", tipoff_utc=NOW + timedelta(hours=2)))
        s.flush()
        for i in range(60):
            tk = f"KXSYN-{i:03d}"
            TICKERS.append(tk)
            interp = ["normalized", "unsupported", "unmatched"][i % 3]
            s.add(gdb.KalshiMarket(ticker=tk, event_ticker=f"KXSYN-E{i % 2}", series="KXSYN", game_id="KS1" if i % 2 else "KS2",
                                   kind="player", market="player_pts" if interp == "normalized" else None, stat="pts",
                                   player_name=f"Synthetic {i}", threshold=19.5, comparator=">= 20", interpretation=interp,
                                   protected=False, title=f"SYNTHETIC contract {i}", status="active", first_seen_at=NOW - timedelta(days=1),
                                   last_seen_at=NOW))
        s.flush()
        for i, tk in enumerate(TICKERS):
            if i == 0:
                continue  # a contract never observed
            if i == 1:  # observed only yesterday: today's view falls back to every observation
                times = [DAY0 - timedelta(minutes=30 * k) for k in range(1, 6)][::-1]
            elif i == 2:  # observed, never priced
                times = [NOW - timedelta(minutes=10 * k) for k in range(4)]
            else:
                n = rng.randint(1, 120)
                times = sorted(DAY0 - timedelta(hours=6) + timedelta(minutes=rng.uniform(0, 1080)) for _ in range(n))
                if i % 7 == 0 and n > 3:  # ids are not always in time order
                    times[-1], times[-2] = times[-2], times[-1]
            for at in times:
                snap = _snap(rng, tk, at)
                if i == 2:
                    snap.yes_bid, snap.yes_ask, snap.last_price = None, None, None
                s.add(snap)
        # exact cutoff instants (observed_at == now - window) must count as "at or before"
        s.add(_snap(rng, TICKERS[3], NOW - timedelta(minutes=15)))
        s.add(_snap(rng, TICKERS[3], NOW - timedelta(minutes=180)))
    yield


@pytest.mark.parametrize("now", [NOW, NOW + timedelta(minutes=7), DAY0 + timedelta(minutes=2), NOW + timedelta(days=1),
                                 DAY0 - timedelta(hours=3)])
def test_sql_movement_equals_python_movement_field_by_field(now):
    with gdb.session_scope() as s:
        old = kalshi.snapshots_for(s, TICKERS)
        new = kalshi.movement_many(s, TICKERS, now)
        assert set(new) == set(TICKERS)
        assert sum(len(v) for v in old.values()) > 2000
        for tk in TICKERS:
            mv, cur = new[tk]
            ref = kalshi.movement(old[tk], now)
            assert mv == ref, tk
            assert list(mv) == list(ref) and list(mv["windows"]) == list(ref["windows"])
            if old[tk]:
                assert cur.id == old[tk][-1].id
            else:
                assert cur is None


def _norm(row):
    """Compare timestamps as instants (the API serialises them; the reference holds datetimes)."""
    out = {}
    for k, v in row.items():
        if isinstance(v, str) and len(v) >= 19 and v[4] == "-" and v[10] == "T":
            v = datetime.fromisoformat(v.replace("Z", "+00:00"))
        out[k] = v
    return out


def test_markets_rows_equal_the_python_rows_and_summary_matches_counts():
    from gizer import api_core
    from gizer.api import app, clear_caches
    clear_caches()
    with gdb.session_scope() as s:
        s.add(gdb.User(email="scale@test.local", password_hash=_ph.hash("correct horse battery"), role="owner"))
    c = TestClient(app)
    c.post("/api/v1/auth/login", json={"email": "scale@test.local", "password": "correct horse battery"})
    assert TestClient(app).get(f"/api/v1/kalshi/summary?date={D}").status_code == 401  # signed-in only, like /kalshi/markets
    r = c.get(f"/api/v1/kalshi/markets?date={D}&limit=500")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["total"] == 60
    with gdb.session_scope() as s:
        teams = {t.id: t for t in s.scalars(select(gdb.Team))}
        games = {g.id: g for g in s.scalars(select(gdb.Game).where(gdb.Game.game_date == D))}
        snaps = kalshi.snapshots_for(s, TICKERS)
        mks = {m.ticker: m for m in s.scalars(select(gdb.KalshiMarket).where(gdb.KalshiMarket.ticker.in_(TICKERS)))}
        now = gdb.utcnow()
        ref = {tk: api_core._market_row(mks[tk], kalshi.movement(snaps[tk], now), snaps[tk][-1] if snaps[tk] else None, teams, games)
               for tk in TICKERS}
    assert len(body["items"]) == 60
    for row in body["items"]:
        exp = {k: (v.isoformat().replace("+00:00", "Z") if hasattr(v, "isoformat") else v) for k, v in ref[row["ticker"]].items()}
        assert _norm(row) == _norm(exp), row["ticker"]
    one = c.get(f"/api/v1/kalshi/markets/{TICKERS[5]}").json()["market"]
    assert _norm(one) == _norm(next(x for x in body["items"] if x["ticker"] == TICKERS[5]))
    summ = c.get(f"/api/v1/kalshi/summary?date={D}")
    assert summ.status_code == 200, summ.text
    sb = summ.json()
    assert set(sb) == {"date", "sync", "counts", "total", "events", "notes"}
    for k in ("date", "counts", "total", "events", "notes"):
        assert sb[k] == body[k], k
    assert sb["sync"]["note"] == body["sync"]["note"] and "not a real-time feed" in sb["sync"]["note"]
    assert sb["counts"] == {"total": 60, "normalized": 20, "unsupported": 20, "unmatched": 20}
    assert [e["label"] for e in sb["events"]] == ["DAL @ DEN", "DET @ ORL"]
    empty = c.get("/api/v1/kalshi/summary?date=2026-12-09").json()
    assert empty["total"] == 0 and empty["events"] == [] and empty["counts"]["total"] == 0
