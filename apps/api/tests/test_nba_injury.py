"""D-048: the NBA's official injury report as the injury source. The report text is a real one saved from the league's
public PDF (2026-12-08, 1:00 PM ET); nothing here contacts the league's site. Database rows are SYNTHETIC."""
from datetime import datetime
from pathlib import Path

import httpx
import pytest
from sqlalchemy import select

from gizer import db as gdb
from gizer import ingestion, nba_injury
from gizer.nba_injury import ET, NbaInjuryReportProvider, display_name, parse_report, recent_slots
from gizer.providers import InjuryRec, ProviderError

TEXT = (Path(__file__).parent / "fixtures" / "nba_injury_report_2026-12-08_0100PM.txt").read_text()


def test_real_report_is_parsed_as_printed():
    rep = parse_report(TEXT)
    assert rep["published_at"] == datetime(2026, 12, 8, 13, 0, tzinfo=ET)
    by = {e["player_name"]: e for e in rep["entries"]}
    assert len(rep["entries"]) >= 15
    assert {e["status"] for e in rep["entries"]} <= set(nba_injury.STATUSES)          # only the league's five words
    dort = by["Luguentz Dort"]
    assert (dort["status"], dort["team_name"], dort["matchup"], dort["game_date"]) == ("Out", "Atlanta Hawks", "BOS@ATL", "2026-12-08")
    assert dort["reason"] == "Injury/Illness - Left Shoulder AC Joint Sprain"          # wrapped above and below the player
    assert by["Tobias Harris"]["team_name"] == "San Antonio Spurs" and by["Tobias Harris"]["matchup"] == "SAS@MEM"
    assert by["Cedric Coward"]["status"] == "Questionable" and by["Cedric Coward"]["team_name"] == "Memphis Grizzlies"
    assert by["Scotty Pippen Jr."]["status"] == "Questionable"                           # "Pippen Jr., Scotty"
    assert by["Karim Lopez"]["reason"] == "G League - On Assignment"
    assert all(e["team_name"] for e in rep["entries"])


def test_names_and_slots():
    assert display_name("Dort, Luguentz") == "Luguentz Dort"
    assert display_name("Pippen Jr., Scotty") == "Scotty Pippen Jr."
    slots = recent_slots(datetime(2026, 12, 8, 13, 7, tzinfo=ET), 4)
    assert slots == [("2026-12-08", "01_00PM"), ("2026-12-08", "12_45PM"), ("2026-12-08", "12_30PM"), ("2026-12-08", "12_15PM")]
    assert recent_slots(datetime(2026, 12, 8, 0, 5, tzinfo=ET), 2) == [("2026-12-08", "12_00AM"), ("2026-12-07", "11_45PM")]
    assert nba_injury.NOT_SUBMITTED == ingestion.NOT_SUBMITTED


def test_not_yet_submitted_team_and_missing_header():
    text = ("Injury Report: 12/08/26 09:30 AM\n\n"
            "Game Date    Game Time    Matchup   Team                 Player Name       Current Status   Reason\n"
            "12/09/2026   07:00 (ET)   NYK@BKN   New York Knicks      NOT YET SUBMITTED\n"
            "                                    Brooklyn Nets        Doe, John         Probable         Injury/Illness - Left Knee Soreness\n")
    rep = parse_report(text)
    assert rep["not_submitted"] == ["New York Knicks"]
    assert [(e["player_name"], e["team_name"], e["status"]) for e in rep["entries"]] == [("John Doe", "Brooklyn Nets", "Probable")]
    with pytest.raises(ValueError):
        parse_report("not a report")


def _provider(handler, monkeypatch, when=datetime(2026, 12, 8, 13, 20, tzinfo=ET), enabled=True):
    p = NbaInjuryReportProvider(client=httpx.Client(transport=httpx.MockTransport(handler)), sleep=lambda s: None, now=lambda: when)
    p.settings = p.settings.model_copy(update={"nba_injury_report_enabled": enabled})
    monkeypatch.setattr(nba_injury, "pdf_text", lambda data: TEXT)
    return p


def test_provider_stops_at_the_newest_report_and_asks_little(db, monkeypatch):
    seen = []

    def handler(req):
        seen.append(req.url.path)
        if req.url.path.endswith("_01_00PM.pdf"):
            return httpx.Response(200, content=b"%PDF-1.7 fixture")
        return httpx.Response(403, text="<Error><Code>AccessDenied</Code></Error>")   # how the host answers a missing file

    p = _provider(handler, monkeypatch)
    recs = p.injuries()
    assert [x.rsplit("_", 2)[-2] + "_" + x.rsplit("_", 1)[-1] for x in seen] == ["01_15PM.pdf", "01_00PM.pdf"]
    assert all(r.provider == "nba_official" and r.team_id is None and r.team_name for r in recs)
    assert recs[0].source_id == "nba:2026-12-08_01_00PM" and recs[0].source_published_at == datetime(2026, 12, 8, 13, 0, tzinfo=ET)
    with gdb.session_scope() as s:   # a slot with no report is an expected answer, logged as such, not as a failure
        calls = list(s.scalars(select(gdb.ProviderCall).where(gdb.ProviderCall.provider == "nba_official").order_by(gdb.ProviderCall.id)))
    assert [(c.status, c.ok) for c in calls[-2:]] == [(403, True), (200, True)]


def test_provider_fails_clearly(db, monkeypatch):
    none = _provider(lambda r: httpx.Response(404), monkeypatch)
    with pytest.raises(ProviderError, match="no report was published"):
        none.injuries()
    down = _provider(lambda r: httpx.Response(503), monkeypatch)
    with pytest.raises(ProviderError, match="HTTP 503"):
        down.injuries()
    from gizer.providers import ProviderDisabled
    with pytest.raises(ProviderDisabled):
        _provider(lambda r: httpx.Response(200, content=b"%PDF"), monkeypatch, enabled=False).injuries()


class Official:
    name = "nba_official"
    last_skipped: list = []

    def __init__(self, rows, matchup=None):
        self.rows, self.matchup = rows, matchup

    def injuries(self):
        at = gdb.utcnow()
        return [InjuryRec(provider="nba_official", source_id="nba:test", player_name=n, team_id=None, team_name=t, status=st,
                          detail="Injury/Illness - Fixture", comment=self.matchup, source_published_at=at) for n, t, st in self.rows]


def _seed(s):
    for tid, abbr, name in ((9101, "FXA", "Fixture Aces"), (9102, "FXB", "Fixture Bears")):
        if not s.get(gdb.Team, tid):
            s.add(gdb.Team(id=tid, abbr=abbr, name=name))
    for pid, name, tid in ((99101, "Alpha Fixture", 9101), (99102, "Beta Fixture", 9102)):
        if not s.get(gdb.Player, pid):
            from gizer.providers import name_key
            s.add(gdb.Player(id=pid, name=name, name_key=name_key(name), team_id=tid))


def test_ingest_resolves_teams_by_name_and_keeps_not_submitted_as_unknown(db):
    with gdb.session_scope() as s:
        _seed(s)
    r = ingestion.ingest_injuries(Official([("Alpha Fixture", "Fixture Aces", "Available"), ("Nobody Known", "Fixture Aces", "Out"),
                                            ("Fixture Bears (injury report not yet submitted)", "Fixture Bears", ingestion.NOT_SUBMITTED)]))
    assert (r["rows"], r["unmatched_players"], r["teams_not_submitted"], r["source"]) == (3, 1, 1, "nba_official")
    with gdb.session_scope() as s:
        rows = {i.player_name: i for i in s.scalars(select(gdb.InjurySnapshot).where(gdb.InjurySnapshot.batch_id == r["batch_id"]))}
    a = rows["Alpha Fixture"]
    assert (a.player_id, a.team_id, a.status, a.quality) == (99101, 9101, "Available", "ok")
    assert rows["Nobody Known"].player_id is None and rows["Nobody Known"].quality == "unmatched"
    pend = rows["Fixture Bears (injury report not yet submitted)"]
    assert (pend.player_id, pend.team_id, pend.status, pend.quality) == (None, 9102, ingestion.NOT_SUBMITTED, "pending")
    assert ingestion.availability_class("Available") == "available"
    assert ingestion.availability_class(ingestion.NOT_SUBMITTED) == "unknown"          # never "available"
    assert ingestion.availability_class("Out") == "out" and ingestion.availability_class("Unavailable") == "unknown"


def test_a_change_of_source_or_a_team_off_the_report_is_not_a_status_change(db):
    with gdb.session_scope() as s:
        _seed(s)
    ingestion.ingest_injuries(Official([("Alpha Fixture", "Fixture Aces", "Questionable")]))     # the baseline official report
    with gdb.session_scope() as s:
        s.add(gdb.InjurySnapshot(batch_id="espnbatch", player_id=99102, player_name="Beta Fixture", team_id=9102, status="Out",
                                 provider="espn"))
    first = ingestion.ingest_injuries(Official([("Alpha Fixture", "Fixture Aces", "Questionable")]))
    assert first["changes"] == 0                      # ESPN listed Beta; the official report does not: not "Beta is back"
    second = ingestion.ingest_injuries(Official([("Alpha Fixture", "Fixture Aces", "Out")]))
    assert (second["changes"], second["material_changes"]) == (1, 1)                    # a real change on a team in both reports
    third = ingestion.ingest_injuries(Official([("Beta Fixture", "Fixture Bears", "Out")]))
    assert third["changes"] == 0                      # Aces are not on this report: nothing is known, nothing changed
    fourth = ingestion.ingest_injuries(Official([("Beta Fixture", "Fixture Bears", "Out"),
                                                 ("Fixture Aces (injury report not yet submitted)", "Fixture Aces", ingestion.NOT_SUBMITTED)]))
    assert fourth["changes"] == 0


def test_default_order_is_official_then_espn_with_the_reason_recorded(db, monkeypatch):
    class Down:
        name = "nba_official"

        def injuries(self):
            raise ProviderError("nba_official: no report was published in the last 180 minutes")

    class Espn:
        name = "espn"
        last_skipped: list = []

        def injuries(self):
            return [InjuryRec(provider="espn", source_id="1", player_name="Alpha Fixture", team_id=9101, status="Out")]

    monkeypatch.setattr(nba_injury, "NbaInjuryReportProvider", Down)
    monkeypatch.setattr(ingestion, "EspnProvider", Espn)
    r = ingestion.ingest_injuries()
    assert r["source"] == "espn" and "no report was published" in r["note"]

    class EspnDown(Espn):
        def injuries(self):
            raise ProviderError("espn /injuries: HTTP 403")

    monkeypatch.setattr(ingestion, "EspnProvider", EspnDown)
    with pytest.raises(ProviderError, match="No injury source answered.*no report was published.*HTTP 403"):
        ingestion.ingest_injuries()


def test_a_healthy_team_is_on_the_report_through_its_matchup(db):
    """Bears have nobody listed, but their game is on both reports (FXB@FXA), so a Bear who then appears as Out is a
    real change, not a team arriving on the report."""
    with gdb.session_scope() as s:
        _seed(s)
    ingestion.ingest_injuries(Official([("Alpha Fixture", "Fixture Aces", "Out")], matchup="FXB@FXA"))
    r = ingestion.ingest_injuries(Official([("Alpha Fixture", "Fixture Aces", "Out"), ("Beta Fixture", "Fixture Bears", "Out")], matchup="FXB@FXA"))
    assert (r["changes"], r["material_changes"]) == (1, 1)



def test_schedule_falls_back_to_the_odds_api_events_when_espn_fails(db, monkeypatch):
    """D-049: a refusal by ESPN must not leave the day without games. The events list gives teams and tip-off only."""
    from datetime import date
    from gizer.providers import TEAMS, GameRec, OddsApiProvider, season_for_date
    from gizer import providers as P
    (h_id, _, h_name, _), (a_id, _, a_name, _) = TEAMS[0], TEAMS[1]
    with gdb.session_scope() as s:
        for tid, abbr, name, espn in (TEAMS[0], TEAMS[1]):
            if not s.get(gdb.Team, tid):
                s.add(gdb.Team(id=tid, abbr=abbr, name=name, espn_abbr=espn))
        if not s.get(gdb.Season, season_for_date(date(2026, 12, 9))):
            s.add(gdb.Season(id=season_for_date(date(2026, 12, 9)), start_year=2026))
    events = [{"id": "abcdef0123456789abcdef", "commence_time": "2026-12-10T00:30:00Z", "home_team": h_name, "away_team": a_name},
              {"id": "ffff", "commence_time": "2026-12-11T00:30:00Z", "home_team": h_name, "away_team": a_name},   # another day
              {"id": "eeee", "commence_time": "2026-12-10T01:00:00Z", "home_team": "Not A Team", "away_team": a_name},
              {"id": "dddd"}]                                                                                        # malformed

    class EspnDown:
        def scoreboard(self, d):
            raise ProviderError("espn /scoreboard: HTTP 403")

    monkeypatch.setattr(ingestion, "EspnProvider", EspnDown)
    monkeypatch.setattr(OddsApiProvider, "events", lambda self: events)
    r = ingestion.ingest_slate(date(2026, 12, 9))
    assert (r["games"], r["source"], r["odds_available"]) == (1, "oddsapi", False) and "HTTP 403" in r["note"]
    with gdb.session_scope() as s:
        g = s.scalar(select(gdb.Game).where(gdb.Game.id == "Oabcdef01234"))
        assert g is not None and (g.home_team_id, g.away_team_id, g.status, g.provider) == (h_id, a_id, "scheduled", "oddsapi")
        assert g.game_date == date(2026, 12, 9) and g.tipoff_utc is not None and g.espn_event_id is None
    # ESPN answering later describes the same row (matched on date and teams) and adds its own id; no duplicate game.
    with gdb.session_scope() as s:
        g2 = ingestion.upsert_game(s, GameRec(provider="espn", espn_event_id="401999", season=season_for_date(date(2026, 12, 9)),
                                              game_date=date(2026, 12, 9), home_team_id=h_id, away_team_id=a_id, status="scheduled"))
        assert g2.id == "Oabcdef01234" and g2.espn_event_id == "401999"
        n = len(list(s.scalars(select(gdb.Game).where(gdb.Game.game_date == date(2026, 12, 9), gdb.Game.home_team_id == h_id))))
        assert n == 1

    with gdb.session_scope() as s:   # a game under way is never set back to scheduled by the second source
        s.get(gdb.Game, "Oabcdef01234").status = "live"
    monkeypatch.setattr(OddsApiProvider, "events", lambda self: events)
    ingestion.ingest_slate(date(2026, 12, 9))
    with gdb.session_scope() as s:
        assert s.get(gdb.Game, "Oabcdef01234").status == "live"

    def no_key(self):
        raise P.ProviderDisabled("The Odds API key is not configured")

    monkeypatch.setattr(OddsApiProvider, "events", no_key)
    with pytest.raises(ProviderError, match="No schedule source answered.*HTTP 403.*not configured"):
        ingestion.ingest_slate(date(2026, 12, 9))


# ---------------------------------------------------------------- audit 2026-12-09: B2, B3, B4, B9
HEAD = ("Injury Report: 12/08/26 05:00 PM\n\n"
        "Game Date    Game Time    Matchup   Team                 Player Name       Current Status   Reason\n")


def test_real_report_has_no_unreadable_line_and_every_line_has_its_game():
    rep = parse_report(TEXT)
    assert rep["unparsed"] == [] and all(e["game_date"] and e["matchup"] for e in rep["entries"])


def test_names_with_accents_particles_and_a_single_space_after_the_team():
    rep = parse_report(HEAD +
                       "12/08/2026   07:00 (ET)   BOS@ATL   Atlanta Hawks        Dončić, Luka      Out              Injury/Illness - Left Knee\n"
                       "                                                        de la Cruz, Juan  Questionable     Injury/Illness - Illness\n"
                       "                                    Boston Celtics N'Diaye-O’Neal, Aly     Doubtful         Injury/Illness - Back\n"
                       "                                                        Pippen Jr., Scotty   Probable       Injury/Illness - Toe\n")
    assert [(e["player_name"], e["team_name"], e["status"]) for e in rep["entries"]] == [
        ("Luka Dončić", "Atlanta Hawks", "Out"), ("Juan de la Cruz", "Atlanta Hawks", "Questionable"),
        ("Aly N'Diaye-O’Neal", "Boston Celtics", "Doubtful"), ("Scotty Pippen Jr.", "Boston Celtics", "Probable")]
    assert rep["unparsed"] == []


def test_a_status_line_that_cannot_be_read_is_kept_as_unreadable_never_as_a_reason():
    rep = parse_report(HEAD +
                       "12/08/2026   07:00 (ET)   BOS@ATL   Atlanta Hawks        Dort, Luguentz    Out              Injury/Illness - Shoulder\n"
                       "                                                        ??? 12345         Out              Injury/Illness - Knee\n"
                       "12/09/2026   07:30 (ET)   NYK@BKN   Gotham Rogues        Doe, John         Out              Injury/Illness - Knee\n"
                       "                                    Brooklyn Nets        NOT YET SUBMITTED\n")
    assert [e["player_name"] for e in rep["entries"]] == ["Luguentz Dort"]
    assert rep["entries"][0]["reason"] == "Injury/Illness - Shoulder"             # the unread line did not leak into it
    assert [(u["team_name"], u["game_date"], u["matchup"]) for u in rep["unparsed"]] == [
        ("Atlanta Hawks", "2026-12-08", "BOS@ATL"), (None, "2026-12-09", "NYK@BKN")]   # an unknown team is not carried over
    assert rep["pending"] == [{"team_name": "Brooklyn Nets", "game_date": "2026-12-09", "matchup": "NYK@BKN"}]


def test_provider_passes_on_game_dates_and_unreadable_lines(db, monkeypatch):
    p = _provider(lambda r: httpx.Response(200, content=b"%PDF-1.7 fixture"), monkeypatch)
    monkeypatch.setattr(nba_injury, "pdf_text", lambda data: HEAD +
                        "12/08/2026   07:00 (ET)   BOS@ATL   Atlanta Hawks        Dort, Luguentz    Out              Injury/Illness - Shoulder\n"
                        "                                                        ??? 12345         Out              Injury/Illness - Knee\n"
                        "12/09/2026   07:30 (ET)   NYK@BKN   Brooklyn Nets        NOT YET SUBMITTED\n")
    recs = p.injuries()
    from datetime import date
    assert [(r.status, r.team_name, r.game_date, r.comment) for r in recs] == [
        ("Out", "Atlanta Hawks", date(2026, 12, 8), "BOS@ATL"),
        (ingestion.NOT_SUBMITTED, "Brooklyn Nets", date(2026, 12, 9), "NYK@BKN"),
        (ingestion.UNREADABLE, "Atlanta Hawks", date(2026, 12, 8), "BOS@ATL")]
    assert p.last_skipped and nba_injury.UNREADABLE == ingestion.UNREADABLE


class Dated:
    """An official report given as (player, team, status, game date) lines."""
    name = "nba_official"
    last_skipped: list = []

    def __init__(self, rows, matchup="FXB@FXA"):
        self.rows, self.matchup = rows, matchup

    def injuries(self):
        at = gdb.utcnow()
        return [InjuryRec(provider="nba_official", source_id="nba:test", player_name=n, team_id=None, team_name=t, status=st,
                          comment=self.matchup, game_date=gd, source_published_at=at) for n, t, st, gd in self.rows]


def test_one_report_two_game_dates_each_date_reads_its_own_line(db):
    """B2. Out tonight and Questionable tomorrow in one release: tonight is Out. A team that submitted for tonight and
    not yet for tomorrow is held back tomorrow only."""
    from datetime import date
    d1, d2 = date(2026, 12, 7), date(2026, 12, 8)
    with gdb.session_scope() as s:
        _seed(s)
    r = ingestion.ingest_injuries(Dated([
        ("Alpha Fixture", "Fixture Aces", "Out", d1), ("Alpha Fixture", "Fixture Aces", "Questionable", d2),
        ("Beta Fixture", "Fixture Bears", "Probable", d1),
        ("Fixture Bears (injury report not yet submitted)", "Fixture Bears", ingestion.NOT_SUBMITTED, d2)]))
    assert r["rows"] == 4
    with gdb.session_scope() as s:
        one, two = ingestion.Availability(s, d1), ingestion.Availability(s, d2)
        assert (one.by_player[99101].status, two.by_player[99101].status) == ("Out", "Questionable")
        assert one.held(9102) is None and one.status(99102, 9102)["status"] == "Probable"
        assert "not been submitted" in two.held(9102) and two.status(99102, 9102)["class"] == "unknown"   # B9: not "available"
        assert two.held(9101) is None
        assert len(ingestion.latest_injuries(s, all_dates=True)) == 4
        # a date the report does not cover reads the team's next game on it
        assert ingestion.Availability(s, date(2026, 12, 6)).by_player[99101].status == "Out"


def test_listed_player_found_by_surname_and_an_ambiguous_one_holds_the_team(db):
    """B3. A listed name that does not match exactly is looked for by surname on that team: one fit is taken; several
    fits are nobody's (the team is held back); no fit is a player this database has never seen."""
    with gdb.session_scope() as s:
        _seed(s)
        from gizer.providers import name_key
        for pid, name in ((99103, "Gamma Twin"), (99104, "Delta Twin")):
            if not s.get(gdb.Player, pid):
                s.add(gdb.Player(id=pid, name=name, name_key=name_key(name), team_id=9102))
    r = ingestion.ingest_injuries(Dated([("Al Fixture", "Fixture Aces", "Out", None), ("G. Twin", "Fixture Bears", "Out", None),
                                         ("Never Seen", "Fixture Bears", "Out", None)]))
    assert (r["unmatched_players"], r["ambiguous_players"], r["unmatched_teams"]) == (2, 1, [])
    with gdb.session_scope() as s:
        rows = {i.player_name: i for i in s.scalars(select(gdb.InjurySnapshot).where(gdb.InjurySnapshot.batch_id == r["batch_id"]))}
        assert (rows["Al Fixture"].player_id, rows["Al Fixture"].quality) == (99101, "surname")
        assert (rows["G. Twin"].player_id, rows["G. Twin"].quality) == (None, "ambiguous")
        assert rows["Never Seen"].quality == "unmatched"
        av = ingestion.Availability(s)
        assert av.held(9101) is None and "could not be read or matched" in av.held(9102)
        assert av.status(99103, 9102)["class"] == "unknown"


def test_unreadable_line_holds_its_team_and_a_line_with_no_team_holds_everyone(db):
    with gdb.session_scope() as s:
        _seed(s)
    ingestion.ingest_injuries(Dated([("Alpha Fixture", "Fixture Aces", "Available", None),
                                     ("(unreadable report line)", "Fixture Bears", ingestion.UNREADABLE, None)]))
    with gdb.session_scope() as s:
        av = ingestion.Availability(s)
        assert av.held(9101) is None and av.held(9102) and av.status(99101, 9101)["class"] == "available"
    r = ingestion.ingest_injuries(Dated([("(unreadable report line)", None, ingestion.UNREADABLE, None)]))
    assert r["unmatched_teams"] == ["(no team)"] and r["unparsed_lines"] == 1
    with gdb.session_scope() as s:
        av = ingestion.Availability(s)
        assert "could not be tied to a team" in av.held(9101) and av.held(9102)


def test_a_change_is_still_found_across_a_fallback_batch_from_another_source(db):
    """B7. official (Alpha Questionable) -> ESPN fallback -> official (Alpha Out): the change is reported."""
    with gdb.session_scope() as s:
        _seed(s)
    ingestion.ingest_injuries(Official([("Alpha Fixture", "Fixture Aces", "Questionable")]))
    with gdb.session_scope() as s:
        s.add(gdb.InjurySnapshot(batch_id="espnfallback", player_id=99102, player_name="Beta Fixture", team_id=9102, status="Out",
                                 provider="espn"))
    r = ingestion.ingest_injuries(Official([("Alpha Fixture", "Fixture Aces", "Out")]))
    assert (r["changes"], r["material_changes"]) == (1, 1)


def test_a_refusal_by_the_host_is_an_error_not_an_unpublished_report(db, monkeypatch):
    """Audit O1. A missing file is 404, or 403 with the file store's own AccessDenied document. Any other 403 is the
    host refusing the server (as ESPN's did): a failed call and an error, never "nothing published"."""
    p = _provider(lambda r: httpx.Response(403, text="<HTML><H1>Access Denied</H1>Reference #18.abc</HTML>"), monkeypatch)
    with pytest.raises(ProviderError, match="refused"):
        p.injuries()
    with gdb.session_scope() as s:
        last = s.scalar(select(gdb.ProviderCall).where(gdb.ProviderCall.provider == "nba_official").order_by(gdb.ProviderCall.id.desc()))
        assert (last.status, last.ok) == (403, False) and "refused" in last.error
    quiet = _provider(lambda r: httpx.Response(403, text="<Error><Code>AccessDenied</Code></Error>"), monkeypatch)
    with pytest.raises(ProviderError, match="no report was published"):
        quiet.injuries()
    with gdb.session_scope() as s:
        last = s.scalar(select(gdb.ProviderCall).where(gdb.ProviderCall.provider == "nba_official").order_by(gdb.ProviderCall.id.desc()))
        assert last.ok is False and "no report" in last.error        # the status line shows it
        assert "nba_official" in {x["provider"] for x in ingestion.provider_status(s)}


def test_storing_quotes_records_the_look_per_provider_and_game(db):
    """Audit B5: an unchanged quote appends no row, so the look is recorded per game; old entries are dropped."""
    from datetime import timedelta
    with gdb.session_scope() as s:
        now = gdb.utcnow()
        ingestion.record_quote_checks(s, {("oddsapi", "G1")}, now - timedelta(days=4))
        ingestion.record_quote_checks(s, {("oddsapi", "G2"), ("espn", "G2")}, now)
        got = ingestion.quote_checks(s)
        assert set(got) == {"oddsapi|G2", "espn|G2"} and got["oddsapi|G2"] == now
        ingestion.record_quote_checks(s, set())                           # nothing seen: nothing written
        assert set(ingestion.quote_checks(s)) == {"oddsapi|G2", "espn|G2"}
