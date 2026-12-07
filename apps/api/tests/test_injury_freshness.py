"""0.10.2: the injury report cannot be lost to one bad entry, a failing refresh is visible, and a player-prop row never
shows another threshold's probability. All data is SYNTHETIC and lives only in the test database."""
from datetime import timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy import select

from gizer import db as gdb
from gizer import ingestion
from gizer.api_v3 import row_selection
from gizer.providers import EspnProvider, ProviderError

GOOD = {"id": "1", "status": "Out", "date": "2026-12-07T17:38Z", "shortComment": "Out tonight.",
        "details": {"side": "Left", "type": "Ankle", "detail": "Sprain"},
        "athlete": {"displayName": "Fixture Injured Player", "team": {"abbreviation": "TOR"}, "position": {"abbreviation": "F"}}}


class FakeEspn(EspnProvider):
    def __init__(self, payload):
        super().__init__()
        self.payload = payload

    def get_json(self, path, params=None, **kw):
        return self.payload


def test_one_malformed_entry_is_skipped_not_the_whole_report():
    bad = {"id": "2", "status": "Out", "athlete": {}}                       # no displayName
    worse = {"id": "3", "status": "Out", "date": "not-a-date", "athlete": {"displayName": "X"}}
    p = FakeEspn({"injuries": [{"injuries": [GOOD, bad]}, {"injuries": [worse]}, "junk"]})
    recs = p.injuries()
    assert [r.player_name for r in recs] == ["Fixture Injured Player"]
    assert len(p.last_skipped) == 2


def test_report_still_fails_when_nothing_is_readable_or_the_shape_changed():
    with pytest.raises(ProviderError):
        FakeEspn({"injuries": [{"injuries": [{"athlete": {}}]}]}).injuries()
    with pytest.raises(ProviderError):
        FakeEspn({"teams": []}).injuries()
    assert FakeEspn({"injuries": []}).injuries() == []                     # an empty report is a valid report


def test_long_text_is_shortened_instead_of_aborting_the_batch(db):
    long = {**GOOD, "id": "9", "status": "Out " + "x" * 60,
            "details": {"side": "Left", "type": "Ankle", "detail": "y" * 300},
            "athlete": {**GOOD["athlete"], "displayName": "Fixture Long Entry"}}
    r = ingestion.ingest_injuries(FakeEspn({"injuries": [{"injuries": [GOOD, long]}]}))
    assert r["rows"] == 2 and r["skipped_entries"] == 0
    with gdb.session_scope() as s:
        rows = {i.player_name: i for i in s.scalars(select(gdb.InjurySnapshot).where(gdb.InjurySnapshot.batch_id == r["batch_id"]))}
    assert len(rows["Fixture Long Entry"].status) <= 32 and rows["Fixture Long Entry"].status.endswith("…")
    assert len(rows["Fixture Long Entry"].detail) <= 160
    assert rows["Fixture Injured Player"].detail == "Left Ankle Sprain"     # normal entries untouched


def test_stale_report_and_failing_refresh_are_visible(db):
    from gizer.api import INJURY_AGENT, injury_refresh_status, injury_warning
    old = gdb.utcnow() - timedelta(days=5)
    with gdb.session_scope() as s:
        s.add(gdb.InjurySnapshot(batch_id="fixture-old", player_id=None, player_name="(fixture)", team_id=None,
                                 status="Out", provider="synthetic", ingested_at=old, quality="unmatched"))
        for _ in range(3):
            s.add(gdb.AgentExecution(agent=INJURY_AGENT, status="failed", started_at=gdb.utcnow(), finished_at=gdb.utcnow(),
                                     duration_ms=5, output={}, error="ProviderError: espn /injuries: HTTP 403"))
    with gdb.session_scope() as s:
        st = injury_refresh_status(s)
        assert st["last_attempt_status"] == "failed" and st["consecutive_failures"] >= 3
        assert "HTTP 403" in st["last_error"]
        w = injury_warning({**st, "fresh": False, "age_hours": 120.0})
        assert "Injury report is stale" in w and "120 hours old" in w and "HTTP 403" in w
        assert injury_warning({**st, "fresh": True}) is None
    with gdb.session_scope() as s:
        s.add(gdb.AgentExecution(agent=INJURY_AGENT, status="ok", started_at=gdb.utcnow(), finished_at=gdb.utcnow(),
                                 duration_ms=5, output={}, error=None))
    with gdb.session_scope() as s:
        st = injury_refresh_status(s)
        assert st["last_attempt_status"] == "ok" and st["last_error"] is None and st["consecutive_failures"] == 0


def test_fresh_report_gives_no_injury_warning(db):
    from gizer.api import View, _warnings
    ingestion.ingest_injuries(FakeEspn({"injuries": [{"injuries": [GOOD]}]}))
    with gdb.session_scope() as s:
        assert not any("Injury report" in x for x in _warnings(s, View(s, ingestion.today_et())))


def _sel(line, prob, book="DraftKings", side="over", rank=None):
    return SimpleNamespace(line=line, prob=prob, book=book, side=side, rank_in_game=rank)


def test_prop_row_shows_the_probability_of_its_own_line():
    """Regression: a 25.5 row showed the 84% that belonged to the 14.5 alternate line."""
    ladder = [_sel(14.5, 0.84), _sel(19.5, 0.65), _sel(25.5, 0.45), _sel(25.5, 0.55, side="under", book="Kalshi"),
              _sel(25.5, 0.44, book="Kalshi")]
    best = row_selection(ladder, {"line": 25.5, "book": "DraftKings"})
    assert best.line == 25.5 and best.prob == 0.45 and best.book == "DraftKings"
    best = row_selection(ladder, {"line": 25.5, "book": "FanDuel"})       # no FanDuel record: same line, any book
    assert best.line == 25.5 and best.side == "over"
    assert row_selection(ladder, {"line": 30.5, "book": "DraftKings"}) is None   # no record for that line: no number
    assert row_selection(ladder, None).line == 14.5                        # no quote: best record, shown with its own line
