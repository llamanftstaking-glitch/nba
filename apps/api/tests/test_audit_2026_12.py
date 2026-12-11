"""Audit 2026-12-09, backend items B8, B11 (lookup rule) and B12. Pure functions on SYNTHETIC values; no database."""
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace as NS

from gizer import api_live
from gizer import research as R


def test_box_history_is_judged_for_the_teams_of_the_record():
    """B8. One team's fresh box score does not make another team's history current."""
    d = date(2026, 3, 20)
    limit = R.RISK_POLICY["max_box_staleness_days"]
    ctx = NS(last_box_date=d - timedelta(days=1), last_final_date=d - timedelta(days=1),
             team_last_final={1: d - timedelta(days=1), 2: d - timedelta(days=1), 3: d - timedelta(days=2)},
             team_last_box={1: d - timedelta(days=1), 2: d - timedelta(days=2 + limit), 3: d - timedelta(days=2)})
    game = NS(home_team_id=1, away_team_id=2)
    assert R.box_history_fresh(ctx, {"subject_type": "player", "team_id": 1, "game": game})
    assert not R.box_history_fresh(ctx, {"subject_type": "player", "team_id": 2, "game": game})        # its own box is behind
    assert not R.box_history_fresh(ctx, {"subject_type": "team", "team_id": 1, "game": game})          # a game line needs both
    assert R.box_history_fresh(ctx, {"subject_type": "team", "team_id": 1, "game": NS(home_team_id=1, away_team_id=3)})
    assert R.box_history_fresh(ctx, {"subject_type": "player", "team_id": 99, "game": game})           # no completed game yet
    ctx.team_last_box.pop(2)
    assert not R.box_history_fresh(ctx, {"subject_type": "player", "team_id": 2, "game": game})        # played, no box at all
    stale_league = NS(last_box_date=d - timedelta(days=9), last_final_date=d - timedelta(days=1), team_last_final={}, team_last_box={})
    assert not R.box_history_fresh(stale_league, {"subject_type": "player", "team_id": 1, "game": game})


def test_feed_that_stopped_before_tip_off_is_stale_once_tip_off_has_passed():
    """B12. Before this a game was stale only while its stored status was in play."""
    now = datetime(2026, 3, 20, 23, 30, tzinfo=timezone.utc)
    limit = api_live.cfg.live_stale_seconds
    sched = lambda mins: NS(status="scheduled", tipoff_utc=now - timedelta(minutes=mins))   # noqa: E731
    lg = lambda status, age: NS(status=status, observed_at=now - timedelta(seconds=age), provider_updated_at=None)   # noqa: E731
    f = api_live._fresh
    assert f(None, now, sched(-30)) == {"observed_at": None, "provider_updated_at": None, "age_s": None, "stale": False, "feed": "not_started"}
    assert f(None, now, sched(30))["stale"] and f(None, now, sched(30))["feed"] == "stale"            # tipped, never observed
    assert not f(lg("scheduled", limit + 60), now, sched(-30))["stale"]                                  # old row, not tipped yet
    assert f(lg("scheduled", limit + 60), now, sched(30))["stale"]                                       # tipped, feed silent
    assert not f(lg("scheduled", 20), now, sched(30))["stale"]                                           # late start, feed alive
    assert f(lg("live", limit + 1), now, sched(30))["stale"] and not f(lg("live", 5), now, sched(30))["stale"]
    assert not f(None, now, NS(status="postponed", tipoff_utc=now - timedelta(hours=2)))["stale"]
    assert not f(lg("final", 9999), now, NS(status="final", tipoff_utc=now - timedelta(hours=3)))["stale"]
    assert f(None, now)["feed"] == "not_started"                                                          # no game given: as before


def test_a_quote_is_verified_by_a_look_at_its_own_game():
    """B5. With a per-game record for the provider, another game's fetch (or a call that carries no quotes) does not
    re-verify this game's quote; a provider without a per-game record keeps its provider-wide time."""
    now = datetime(2026, 3, 20, 23, 0, tzinfo=timezone.utc)
    morning, evening = now - timedelta(hours=14), now - timedelta(minutes=5)
    ctx = NS(quote_checks={"oddsapi|G2": evening}, quote_check_providers={"oddsapi"},
             provider_checked={"oddsapi": evening, "kalshi": evening}, quote_checked_at=evening)
    q = NS(provider="oddsapi", ingested_at=morning)
    assert R.quote_verified_at(ctx, q, NS(id="G1")) == morning            # only G2 was fetched tonight
    assert R.quote_verified_at(ctx, q, NS(id="G2")) == evening
    assert R.quote_verified_at(ctx, NS(provider="kalshi", ingested_at=morning), NS(id="G1")) == evening
    old = NS(quote_checks={}, quote_check_providers=set(), provider_checked={"oddsapi": evening}, quote_checked_at=evening)
    assert R.quote_verified_at(old, q, NS(id="G1")) == evening            # before any per-game record exists: as before


def test_scoreboard_answer_without_an_events_list_is_an_error_not_an_empty_day(monkeypatch):
    """B17. An empty list is a day without games; no list at all is an answer this code does not understand."""
    import pytest
    from gizer.providers import EspnProvider, ProviderError
    p = EspnProvider()
    p.settings = p.settings.model_copy(update={"espn_enabled": True})
    monkeypatch.setattr(p, "get_json", lambda *a, **k: {"events": []})
    assert p.scoreboard(date(2026, 3, 20)) == ([], [])
    for bad in ({}, {"events": None}, {"code": 403}, []):
        monkeypatch.setattr(p, "get_json", lambda *a, _b=bad, **k: _b)
        with pytest.raises(ProviderError, match="no events list"):
            p.scoreboard(date(2026, 3, 20))


def test_espn_host_and_live_cadence_are_settings_with_the_decided_defaults():
    """D-049 was recorded as tested with no test naming these settings."""
    from gizer.config import Settings
    from gizer.providers import EspnProvider
    cfg = Settings()
    assert cfg.espn_site_base_url == "https://site.web.api.espn.com/apis/site/v2/sports/basketball/nba"
    assert (cfg.live_poll_seconds, cfg.live_pregame_poll_seconds, cfg.live_idle_poll_seconds, cfg.live_stale_seconds) == (60, 120, 600, 240)
    p = EspnProvider()
    assert p.base_url == p.settings.espn_site_base_url
    p.settings = p.settings.model_copy(update={"espn_site_base_url": "https://example.invalid/nba"})
    assert p.base_url == "https://example.invalid/nba"                    # changed on the server without a release


def test_read_cache_warmer_builds_once_per_data_state(monkeypatch):
    """Load time 2026-12-10: the warmer rebuilds today's cached results only when the data stamp changed."""
    from gizer import api, api_v3
    calls = []
    stamp = {"v": (1,)}
    lock = {"free": True}

    class Scope:
        def __enter__(self):
            return NS(execute=lambda *a, **k: NS(scalar=lambda: lock["free"]))

        def __exit__(self, *a):
            return False

    monkeypatch.setattr(api, "session_scope", lambda: Scope())
    monkeypatch.setattr(api, "data_stamp", lambda s: stamp["v"])
    monkeypatch.setattr(api, "View", lambda s, d: NS(selections=lambda: calls.append("sel")))
    monkeypatch.setattr(api_v3, "prop_rows", lambda s, v: calls.append("props"))
    api._WARM.clear()
    assert api.warm_read_caches() is False and calls == []                       # nobody is using the site: no work
    import time
    api._WARM["used_at"] = time.monotonic()
    assert api.warm_read_caches() is True and calls == ["sel", "props"]
    assert api.warm_read_caches() is False and calls == ["sel", "props"]          # nothing changed: nothing rebuilt
    stamp["v"] = (2,)
    lock["free"] = False
    assert api.warm_read_caches() is False and len(calls) == 2                   # the other API process is rebuilding
    lock["free"] = True
    assert api.warm_read_caches() is True and len(calls) == 4
    api._WARM["used_at"] = time.monotonic() - api.WARM_WHILE_USED_S - 1
    stamp["v"] = (3,)
    assert api.warm_read_caches() is False and len(calls) == 4                   # quiet for ten minutes: stops


def test_read_cache_floor_serves_a_built_result_until_the_floor_a_write_or_the_warmer(monkeypatch):
    """Load time 2026-12-10. During games a price row arrives every few seconds: a built result is served for a time
    floor in production. A person's own write (the marker, last element of the stamp) and the warmer still rebuild."""
    from gizer import api
    cache = {}
    monkeypatch.setattr(api, "CACHE_FLOOR_S", 240.0)
    api.cache_put(cache, ("k",), (1, "m1"), "v1", 4)
    assert api.cache_get(cache, ("k",), (1, "m1"))[2] == "v1"              # same data
    assert api.cache_get(cache, ("k",), (2, "m1"))[2] == "v1"              # newer price rows, inside the floor
    assert api.cache_get(cache, ("k",), (2, "m2")) is None                 # the owner wrote something: rebuild now
    api._REBUILD.force = True
    try:
        assert api.cache_get(cache, ("k",), (2, "m1")) is None             # the warmer rebuilds despite the floor
        assert api.cache_get(cache, ("k",), (1, "m1"))[2] == "v1"          # ... but not when nothing changed
    finally:
        api._REBUILD.force = False
    monkeypatch.setattr(api, "CACHE_FLOOR_S", 0.0)
    assert api.cache_get(cache, ("k",), (2, "m1")) is None                 # no floor outside production
    for i in range(6):
        api.cache_put(cache, ("k", i), (1, "m1"), i, 4)
    assert len(cache) == 4
