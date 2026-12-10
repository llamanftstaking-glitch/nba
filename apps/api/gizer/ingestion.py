"""Ingestion: normalise provider records into the warehouse. Idempotent; snapshots are append-only."""
from __future__ import annotations

import re
import uuid
from datetime import date, datetime, timedelta, timezone

from sqlalchemy import func, select

from .config import ET, get_settings
from .db import (Game, InjurySnapshot, OddsSnapshot, Player, PlayerAbsence, PlayerBox, ProviderCall, Season, Team,
                 session_scope, utcnow)
from .providers import (TEAMS, EspnProvider, GameRec, OddsApiProvider, OddsRec, PbpStatsProvider, ProviderDisabled,
                        ProviderError, name_key)


def today_et() -> date:
    return datetime.now(ET).date()


def seed_reference():
    with session_scope() as s:
        for tid, abbr, name, espn in TEAMS:
            if not s.get(Team, tid):
                s.add(Team(id=tid, abbr=abbr, name=name, espn_abbr=espn,
                           logo_url=f"https://a.espncdn.com/i/teamlogos/nba/500/{espn.lower()}.png"))
        for season in get_settings().season_list:
            if not s.get(Season, season):
                s.add(Season(id=season, start_year=int(season[:4])))


def upsert_game(s, rec: GameRec) -> Game:
    """Match on NBA id, ESPN id, or (date, home, away) so that both providers describe one row."""
    g = None
    if rec.nba_game_id:
        g = s.scalar(select(Game).where(Game.id == rec.nba_game_id))
    if g is None and rec.espn_event_id:
        g = s.scalar(select(Game).where(Game.espn_event_id == rec.espn_event_id))
    if g is None:
        # The same two teams on the same date first. A neighbouring date is the same game only when that game is not
        # finished (a reschedule): two teams can meet on consecutive days, and today's game must never be attached to
        # yesterday's final.
        same = (Game.home_team_id == rec.home_team_id, Game.away_team_id == rec.away_team_id)
        g = s.scalar(select(Game).where(*same, Game.game_date == rec.game_date).order_by(Game.id).limit(1))
        if g is None:
            g = s.scalar(select(Game).where(*same, Game.status != "final", Game.game_date.in_(
                [rec.game_date - timedelta(days=1), rec.game_date + timedelta(days=1)])).order_by(Game.game_date, Game.id).limit(1))
    existed = g is not None
    if g is None:
        if rec.nba_game_id:
            gid = rec.nba_game_id
        elif rec.espn_event_id:
            gid = f"E{rec.espn_event_id}"
        elif rec.source_id:
            gid = f"O{rec.source_id[:11]}"   # a game known only from the second schedule source (D-049)
        else:
            raise ValueError("a new game needs an id from its source")
        g = Game(id=gid, season=rec.season, game_date=rec.game_date, home_team_id=rec.home_team_id,
                 away_team_id=rec.away_team_id, provider=rec.provider, status=rec.status)
        s.add(g)
    if rec.espn_event_id:
        g.espn_event_id = rec.espn_event_id
    if rec.tipoff_utc:
        if g.tipoff_utc and g.tipoff_utc != rec.tipoff_utc and g.status == "scheduled":
            g.game_date = rec.game_date  # rescheduled
        g.tipoff_utc = rec.tipoff_utc
    if rec.venue:
        g.venue = rec.venue
    # never regress a final game back to scheduled; and the second schedule source knows only that a game exists, so it
    # never changes the status of a game that is already under way
    # ... nor of any game it did not create (a postponed game must not come back as scheduled).
    if not (g.status == "final" and rec.status != "final") and not (rec.provider == "oddsapi" and existed):
        g.status = rec.status
    if rec.status == "final" and rec.home_points is not None:
        g.home_points, g.away_points = rec.home_points, rec.away_points
    if rec.home_poss:
        g.home_poss, g.away_poss = rec.home_poss, rec.away_poss
    return g


def ingest_results(season: str, max_boxes: int | None = None, provider: PbpStatsProvider | None = None,
                   recent_for_teams: tuple[set[int], int] | None = None) -> dict:
    """Completed games + player box scores from PBP Stats. Safe to re-run; only missing boxes are fetched.

    Boxes are fetched newest first, so the most recent games (which lineups, minutes and current form depend on)
    arrive before older history. `recent_for_teams=(team_ids, n)` restricts the run to the latest n missing
    games of each listed team — used to get tonight's teams ready within minutes."""
    p = provider or PbpStatsProvider()
    recs = p.games(season)
    with session_scope() as s:
        pending = []
        for r in recs:
            g = upsert_game(s, r)
            s.flush()
            if g.box_ingested_at is None:
                pending.append((g.id, r.nba_game_id, r.game_date, r.home_team_id, r.away_team_id))
    pending.sort(key=lambda x: x[2], reverse=True)
    if recent_for_teams is not None:
        teams, n = recent_for_teams
        taken: dict[int, int] = {}
        keep = []
        for row in pending:
            mine = [t for t in (row[3], row[4]) if t in teams and taken.get(t, 0) < n]
            if mine:
                keep.append(row)
                for t in (row[3], row[4]):
                    if t in teams:
                        taken[t] = taken.get(t, 0) + 1
        pending = keep
    done, failed = 0, []
    for gid, nba_id, gdate, _h, _a in pending:
        if max_boxes is not None and done >= max_boxes:
            break
        try:
            rows = p.player_box(nba_id)
        except ProviderError as e:
            failed.append({"game_id": gid, "error": str(e)})
            continue
        with session_scope() as s:
            for r in rows:
                if not s.get(PlayerBox, (gid, r.player_id)):
                    s.add(PlayerBox(game_id=gid, player_id=r.player_id, team_id=r.team_id,
                                    opp_team_id=r.opp_team_id, game_date=gdate, season=season, is_home=r.is_home,
                                    minutes=r.minutes, pts=r.pts, reb=r.reb, ast=r.ast, fg3m=r.fg3m, stl=r.stl,
                                    blk=r.blk, tov=r.tov, fga=r.fga, fta=r.fta, usage=r.usage, provider=p.name))
                pl = s.get(Player, r.player_id)
                if pl is None:
                    pl = Player(id=r.player_id, name=r.name, name_key=name_key(r.name))
                    s.add(pl)
                if pl.last_game_date is None or gdate >= pl.last_game_date:
                    pl.last_game_date, pl.team_id = gdate, r.team_id
            s.get(Game, gid).box_ingested_at = utcnow()
        done += 1
    return {"season": season, "games_listed": len(recs), "boxes_ingested": done,
            "boxes_pending": len(pending) - done, "failed": failed[:20]}


def ingest_slate(d: date, provider: EspnProvider | None = None) -> dict:
    """Schedule + pregame game-level quotes for one ET date. Odds are appended only when they changed.

    ESPN is the schedule source. When it cannot be read, the day's games are taken from The Odds API's events list
    (teams and tip-off only, no credit cost) so that a refusal by ESPN never leaves the day without games (D-049).
    That path adds or updates game rows only: it never marks a game final and brings no quotes."""
    p = provider or EspnProvider()
    try:
        games, odds = p.scoreboard(d)
    except (ProviderError, ProviderDisabled) as e:
        if provider is not None:
            raise
        try:
            games = OddsApiProvider().schedule(d)
        except (ProviderError, ProviderDisabled) as e2:
            raise ProviderError(f"No schedule source answered. {e} | {e2}") from e
        with session_scope() as s:
            for r in games:
                upsert_game(s, r)
        return {"date": d.isoformat(), "games": len(games), "odds_rows_appended": 0, "odds_available": False,
                "source": "oddsapi", "note": f"Schedule from The Odds API events list because ESPN failed: {e}"}
    n_new_odds = 0
    with session_scope() as s:
        ids = {}
        for r in games:
            g = upsert_game(s, r)
            s.flush()
            ids[r.espn_event_id] = g.id
        n_new_odds = store_odds(s, odds, ids)
    return {"date": d.isoformat(), "games": len(games), "odds_rows_appended": n_new_odds,
            "odds_available": bool(odds)}


QUOTE_CHECKS_KEY = "quote_checks"   # settings row: {"<provider>|<game id>": ISO time the provider last answered with quotes for that game}


def record_quote_checks(s, seen: set[tuple[str, str]], now: datetime | None = None) -> None:
    """Remember that `provider` answered with quotes for `game` just now. An unchanged quote appends no row, so this is
    the only record that a price was looked at again; it is kept per game because a fetch for one game says nothing
    about another's. Entries older than three days are dropped."""
    if not seen:
        return
    from .db import get_setting, set_setting
    now = now or utcnow()
    cur = dict(get_setting(s, QUOTE_CHECKS_KEY, {}) or {})
    floor = (now - timedelta(days=3)).isoformat()
    cur = {k: v for k, v in cur.items() if isinstance(v, str) and v >= floor}
    for provider, gid in seen:
        cur[f"{provider}|{gid}"] = now.isoformat()
    set_setting(s, QUOTE_CHECKS_KEY, cur)


def quote_checks(s) -> dict[str, datetime]:
    from .db import get_setting
    out = {}
    for k, v in (get_setting(s, QUOTE_CHECKS_KEY, {}) or {}).items():
        try:
            out[k] = datetime.fromisoformat(v)
        except (TypeError, ValueError):
            continue
    return out


def store_odds(s, odds: list[OddsRec], espn_to_game: dict | None = None) -> int:
    n = 0
    seen: set[tuple[str, str]] = set()
    for o in odds:
        gid = (espn_to_game or {}).get(o.espn_event_id)
        if gid is None and o.home_team_id and o.game_date:
            gid = s.scalar(select(Game.id).where(Game.home_team_id == o.home_team_id,
                                                 Game.away_team_id == o.away_team_id,
                                                 Game.game_date == o.game_date))
        if gid is None:
            continue
        seen.add((o.provider, gid))
        subject_id = None
        if o.subject_type == "player":
            subject_id = match_player(s, o.subject_name, [o.home_team_id, o.away_team_id])
            if subject_id is None:
                continue  # unmatched players are not guessed
        elif o.subject_type == "team":
            subject_id = o.home_team_id if o.side == "home" else o.away_team_id
        last = s.scalar(select(OddsSnapshot).where(
            OddsSnapshot.game_id == gid, OddsSnapshot.market == o.market, OddsSnapshot.side == o.side,
            OddsSnapshot.book == o.book, OddsSnapshot.subject_id.is_not_distinct_from(subject_id),
        ).order_by(OddsSnapshot.id.desc()).limit(1))
        if last is not None and last.line == o.line and last.price_american == o.price_american:
            # unchanged quote: no new row; the look itself is recorded per game below
            continue
        s.add(OddsSnapshot(game_id=gid, market=o.market, subject_type=o.subject_type, subject_id=subject_id,
                           side=o.side, line=o.line, price_american=o.price_american, book=o.book,
                           provider=o.provider, source_published_at=o.source_published_at))
        n += 1
    record_quote_checks(s, seen)
    return n


def match_player(s, name: str | None, team_ids: list[int | None]) -> int | None:
    if not name:
        return None
    rows = s.scalars(select(Player).where(Player.name_key == name_key(name))).all()
    if len(rows) == 1:
        return rows[0].id
    rows = [r for r in rows if r.team_id in team_ids]
    return rows[0].id if len(rows) == 1 else None


def _clip(v: str | None, n: int) -> str | None:
    return v if v is None or len(v) <= n else v[: n - 1] + "\u2026"


def _injury_records(provider=None) -> tuple[list, list[str], str | None]:
    """(records, skipped entries, note). With no provider given, the NBA's official report is read first and ESPN's
    league injury page only when the official report cannot be read (D-048). One source per batch, never a mix."""
    if provider is not None:
        return provider.injuries(), list(getattr(provider, "last_skipped", []) or []), None
    from .nba_injury import NbaInjuryReportProvider
    errors: list[str] = []
    disabled: list[str] = []
    for make in (NbaInjuryReportProvider, EspnProvider):
        p = make()
        try:
            recs = p.injuries()
        except ProviderDisabled as e:
            disabled.append(str(e))     # switched off by configuration: not a failure worth a note
            continue
        except ProviderError as e:
            errors.append(str(e))
            continue
        note = f"Fell back to {p.name}: {errors[0]}" if errors else None
        return recs, list(getattr(p, "last_skipped", []) or []), note
    raise ProviderError("No injury source answered. " + " | ".join(errors + disabled))


def _team_ids_by_name(s) -> dict[str, int]:
    return {re.sub(r"[^a-z]", "", t.name.lower()): t.id for t in s.scalars(select(Team))}


def _surname_key(name: str | None) -> str:
    toks = [k for k in (name_key(x) for x in (name or "").replace(",", " ").split()) if k]
    return toks[-1] if toks else ""


def match_on_team(s, name: str | None, team_id: int | None) -> tuple[int | None, str]:
    """Second pass for a listed player the exact name did not find: the surname among that team's players.
    (player id, 'surname') when exactly one fits; (None, 'ambiguous') when several do, so nobody is guessed;
    (None, 'unmatched') when none does (a player this database has never seen in a box score)."""
    sur = _surname_key(name)
    if not sur or team_id is None:
        return None, "unmatched"
    hits = [p.id for p in s.scalars(select(Player).where(Player.team_id == team_id)) if _surname_key(p.name) == sur]
    if len(hits) == 1:
        return hits[0], "surname"
    return None, "ambiguous" if hits else "unmatched"


def ingest_injuries(provider=None) -> dict:
    """Snapshot the published injury report. Text longer than a column is shortened (marked with an ellipsis) rather
    than letting one long entry abort the whole batch; the full comment is kept (unbounded column)."""
    recs, skipped, note = _injury_records(provider)
    batch = uuid.uuid4().hex
    unmatched = ambiguous = pending_teams = unparsed = 0
    unmatched_teams: set[str] = set()
    with session_scope() as s:
        by_name = _team_ids_by_name(s) if any(r.team_id is None and r.team_name for r in recs) else {}
        for r in recs:
            team_id = r.team_id if r.team_id is not None else by_name.get(re.sub(r"[^a-z]", "", (r.team_name or "").lower()))
            if team_id is None and r.provider == "nba_official":
                unmatched_teams.add(r.team_name or "(no team)")
            if r.status in (NOT_SUBMITTED, UNREADABLE):
                # NOT_SUBMITTED: the team has published nothing yet. UNREADABLE: a line of the report could not be
                # read. Each is kept as its own row so research can hold that team back; neither is ever read as
                # "nobody is hurt".
                pending_teams += r.status == NOT_SUBMITTED
                unparsed += r.status == UNREADABLE
                s.add(InjurySnapshot(batch_id=batch, player_id=None, player_name=_clip(r.player_name, 96), team_id=team_id,
                                     status=r.status, detail=_clip(r.detail, 160), comment=r.comment, game_date=r.game_date,
                                     source_published_at=r.source_published_at, provider=_clip(r.provider, 24),
                                     source_id=_clip(r.source_id, 40),
                                     quality="pending" if r.status == NOT_SUBMITTED else "unparsed"))
                continue
            pid, quality = match_player(s, r.player_name, [team_id]), "ok"
            if pid is None:
                pid, quality = match_on_team(s, r.player_name, team_id)
                unmatched += pid is None
                ambiguous += quality == "ambiguous"
            if pid is not None and r.position:
                pl = s.get(Player, pid)
                if pl and not pl.position:
                    pl.position = _clip(r.position, 8)
            s.add(InjurySnapshot(batch_id=batch, player_id=pid, player_name=_clip(r.player_name, 96), team_id=team_id,
                                 status=_clip(r.status, 32), detail=_clip(r.detail, 160), comment=r.comment,
                                 game_date=r.game_date, source_published_at=r.source_published_at,
                                 provider=_clip(r.provider, 24), source_id=_clip(r.source_id, 40), quality=quality))
    changes = detect_availability_changes(batch)
    out = {"batch_id": batch, "rows": len(recs), "unmatched_players": unmatched, "ambiguous_players": ambiguous,
           "unmatched_teams": sorted(unmatched_teams), "unparsed_lines": unparsed,
           "skipped_entries": len(skipped), "skipped_examples": skipped[:3], "changes": len(changes),
           "material_changes": sum(1 for c in changes if c["material"]),
           "source": recs[0].provider if recs else None, "teams_not_submitted": pending_teams}
    if note:
        out["note"] = note
    return out


NOT_SUBMITTED = "Not Yet Submitted"   # the official report's own words for a team that has published nothing
UNREADABLE = "Unreadable"             # a report line the parser could not read (never guessed at)

AVAILABILITY_CLASSES = ("available", "probable", "questionable", "doubtful", "out", "game_time_decision", "unknown")


def availability_class(status: str | None) -> str:
    """Map a source status string to a supported classification. Never infers beyond the published words."""
    if status is None:
        return "available"  # not listed on the report
    s = status.lower()
    if s == "available":
        return "available"  # the official report lists a cleared player as Available
    if s == NOT_SUBMITTED.lower():
        return "unknown"    # the team has published nothing: not available, not out, unknown
    if any(w in s for w in ("out", "suspension", "injured reserve")):
        return "out"
    if "doubt" in s:
        return "doubtful"
    if "question" in s:
        return "questionable"
    if "prob" in s:
        return "probable"
    if "game-time" in s or "game time" in s or "gtd" in s or "day-to-day" in s or "day to day" in s:
        return "game_time_decision"
    return "unknown"


def detect_availability_changes(batch_id: str, today: date | None = None) -> list[dict]:
    """Compare a new injury batch with the previous one and append one audit event per changed player.
    A change is 'material' when it crosses into or out of `out`, or between certain and uncertain availability."""
    from .db import ResearchEvent
    out = []
    with session_scope() as s:
        cur = list(s.scalars(select(InjurySnapshot).where(InjurySnapshot.batch_id == batch_id)))
        if not cur:
            return out
        first_id = min(i.id for i in cur)
        # Compared with the latest earlier batch from the SAME source. Two sources list different players (ESPN: every
        # team's long-term injuries; the official report: only teams playing today or tomorrow), so a batch is never
        # compared across sources; but a fallback batch in between must not hide a real change either.
        provider = cur[0].provider
        # A report older than a day is history, not "the previous report": comparing with it would announce a
        # week of changes at once after a long fallback.
        since = min(i.ingested_at for i in cur) - timedelta(hours=24)
        prev_batch = s.scalar(select(InjurySnapshot.batch_id).where(
            InjurySnapshot.id < first_id, InjurySnapshot.provider == provider, InjurySnapshot.ingested_at >= since)
            .order_by(InjurySnapshot.id.desc()).limit(1))
        if prev_batch is None:
            return out  # nothing to compare with: the first report is not a "change"
        prev_rows = list(s.scalars(select(InjurySnapshot).where(InjurySnapshot.batch_id == prev_batch).order_by(InjurySnapshot.id)))
        marker = (NOT_SUBMITTED, UNREADABLE)
        if provider == "nba_official":
            # Only a (team, game date) that both reports cover with a submitted, readable report is compared: a team
            # that is not on a report, or has not submitted, carries no information. A team with nobody hurt has no
            # line of its own, so coverage comes from the printed matchups and from the schedule of the dates the
            # report covers (the first player listed for a previously healthy team is a change).
            by_abbr = {t.abbr: t.id for t in s.scalars(select(Team))}

            def sub(rows):
                cov = {(tid, gd) for tid, dates in _matchup_teams(rows, by_abbr).items() for gd in dates}
                dates = {i.game_date for i in rows if i.game_date is not None}
                if dates:
                    for g in s.scalars(select(Game).where(Game.game_date.in_(dates))):
                        cov |= {(g.home_team_id, g.game_date), (g.away_team_id, g.game_date)}
                return cov - {(i.team_id, i.game_date) for i in rows if i.status in marker}

            both = sub(prev_rows) & sub(cur)
            prev_rows = [i for i in prev_rows if (i.team_id, i.game_date) in both]
            cur = [i for i in cur if (i.team_id, i.game_date) in both]
        prev = {(i.player_id or i.player_name, i.game_date): i for i in prev_rows if i.status not in marker}
        now = {(i.player_id or i.player_name, i.game_date): i for i in cur if i.status not in marker}
        today = today or today_et()
        games = {}
        by_day = {}
        for g in s.scalars(select(Game).where(Game.game_date >= today, Game.game_date <= today + timedelta(days=1),
                                              Game.status == "scheduled").order_by(Game.game_date.desc())):
            games[g.home_team_id] = games[g.away_team_id] = g
            by_day[(g.home_team_id, g.game_date)] = by_day[(g.away_team_id, g.game_date)] = g
        uncertain = {"questionable", "doubtful", "game_time_decision", "unknown"}
        for key in now.keys() | prev.keys():
            a, b = prev.get(key), now.get(key)
            ca, cb = availability_class(a.status if a else None), availability_class(b.status if b else None)
            if ca == cb and (a.status if a else None) == (b.status if b else None):
                continue
            ref = b or a
            material = ca != cb and ("out" in (ca, cb) or (ca in uncertain) != (cb in uncertain))
            g = by_day.get((ref.team_id, ref.game_date)) if ref.game_date else games.get(ref.team_id)
            d = {"player_id": ref.player_id, "player_name": ref.player_name, "team_id": ref.team_id,
                 "previous_status": a.status if a else None, "current_status": b.status if b else None,
                 "previous_class": ca, "current_class": cb, "material": material, "game_id": g.id if g else None,
                 "source": ref.provider, "source_published_at": (b.source_published_at.isoformat() if b and b.source_published_at else None),
                 "detail": b.detail if b else None}
            s.add(ResearchEvent(kind="availability_change", ref_type="player", ref_id=str(ref.player_id or ref.player_name)[:48],
                                game_date=g.game_date if g else None, actor="agent-04-injury-intelligence-analyst", detail=d))
            out.append(d)
    return out


def ingest_player_props(d: date, provider: OddsApiProvider | None = None) -> dict:
    """Player-prop quotes via The Odds API. Abstains (does not fabricate) when no key is configured."""
    p = provider or OddsApiProvider()
    try:
        events = p.events()
    except ProviderDisabled as e:
        return {"available": False, "reason": str(e)}
    n = 0
    for ev in events:
        tip = datetime.fromisoformat(ev["commence_time"].replace("Z", "+00:00"))
        if tip.astimezone(ET).date() != d or tip < datetime.now(timezone.utc):
            continue
        recs = p.player_props(ev["id"])
        with session_scope() as s:
            n += store_odds(s, recs)
    return {"available": True, "odds_rows_appended": n}


def _matchup_teams(rows, by_abbr: dict[str, int]) -> dict[int, set]:
    """team id -> game dates (None for an undated line) the batch covers for it: its own dated lines, plus every game whose matchup ("BOS@ATL")
    is printed on anybody's line. A team with nobody hurt has no line of its own but its game is on the report."""
    cov: dict[int, set] = {}
    for i in rows:
        if i.team_id is not None:
            cov.setdefault(i.team_id, set()).add(i.game_date)
        for ab in (i.comment or "").split("@") if i.comment and "@" in i.comment else ():
            if ab in by_abbr:
                cov.setdefault(by_abbr[ab], set()).add(i.game_date)
    return cov


def injuries_for_date(s, rows: list[InjurySnapshot], on: date) -> list[InjurySnapshot]:
    """The lines of one batch that apply to games on `on`. The official report prints today's and tomorrow's games
    together, so a player can be Out tonight and Questionable tomorrow in the same release: a lookup by player alone
    would let one overwrite the other. Per team: the lines for `on` when the report covers that team on `on`;
    otherwise the lines for its next covered game (else its last), which is the best the report says about a team
    with no game on `on`. Lines not tied to a game (ESPN, rows stored before game dates were kept) always apply."""
    if not any(i.game_date is not None for i in rows):
        return rows
    cov = _matchup_teams(rows, {t.abbr: t.id for t in s.scalars(select(Team))})
    target: dict[int | None, date] = {}
    for tid, dates in cov.items():
        dates = {x for x in dates if x is not None}
        if not dates:
            continue
        target[tid] = on if on in dates else min((x for x in dates if x > on), default=max(dates))
    return [i for i in rows if i.game_date is None or i.team_id is None or i.game_date == target.get(i.team_id)]


def latest_injuries(s, as_of: datetime | None = None, on: date | None = None, all_dates: bool = False) -> list[InjurySnapshot]:
    """Rows of the most recent injury batch ingested at or before `as_of` (point-in-time), in the order stored, as they
    apply to games on `on` (default: the ET date of `as_of`, else today). `all_dates=True` returns the whole batch."""
    q = select(InjurySnapshot.batch_id).order_by(InjurySnapshot.id.desc()).limit(1)
    if as_of:
        q = q.where(InjurySnapshot.ingested_at <= as_of)
    batch = s.scalar(q)
    if not batch:
        return []
    rows = list(s.scalars(select(InjurySnapshot).where(InjurySnapshot.batch_id == batch).order_by(InjurySnapshot.id)))
    if all_dates:
        return rows
    if on is None:
        on = (as_of if as_of.tzinfo else as_of.replace(tzinfo=timezone.utc)).astimezone(ET).date() if as_of else today_et()
    return injuries_for_date(s, rows, on)


class Availability:
    """One answer to "what does the latest injury report say about this player for games on this date". Every
    surface that shows or uses availability reads it here, so "not on the report" is only ever called available
    when the player's team actually has a readable, submitted report.

    `held(team_id)` is the reason a team's availability is unknown (None when it is known):
      * the team's report is NOT YET SUBMITTED;
      * a line of the team's report could not be read, or a listed player could be one of several on the team;
      * a line could not be tied to any team (then every team is held: the line could be anyone's)."""

    def __init__(self, s, on: date | None = None, as_of: datetime | None = None, max_age_hours: float | None = None):
        self.rows = latest_injuries(s, as_of, on)
        self.at = max((i.ingested_at for i in self.rows), default=None)
        now = as_of or utcnow()
        self.stale = self.at is None or (max_age_hours is not None and (now - self.at).total_seconds() > max_age_hours * 3600)
        self.by_player = {i.player_id: i for i in self.rows if i.player_id}
        self.pending_teams = {i.team_id for i in self.rows if i.status == NOT_SUBMITTED and i.team_id}
        official = [i for i in self.rows if i.provider == "nba_official"]
        self.unread_teams = {i.team_id for i in official if i.team_id and (
            i.status == UNREADABLE or (i.quality == "ambiguous" and availability_class(i.status) not in ("available", "probable")))}
        self.unread_report = any(i.team_id is None and (i.status in (UNREADABLE, NOT_SUBMITTED)
                                                         or availability_class(i.status) not in ("available", "probable"))
                                 for i in official)

    def held(self, team_id: int | None) -> str | None:
        if team_id in self.pending_teams:
            return "The team's injury report has not been submitted yet; availability cannot be confirmed (RULE 17)."
        if team_id in self.unread_teams:
            return "A line of the team's injury report could not be read or matched to one player; availability cannot be confirmed (RULE 17)."
        if self.unread_report:
            return "A line of the injury report could not be tied to a team; availability cannot be confirmed (RULE 17)."
        return None

    def status(self, player_id: int | None, team_id: int | None) -> dict:
        """{"status": the source's words or a plain reason, "class": availability class, "detail", "listed": bool}.
        A player with no line is `available` only when his team's report is known; otherwise `unknown`."""
        i = self.by_player.get(player_id) if player_id else None
        if i is not None:
            return {"status": i.status, "class": availability_class(i.status), "detail": i.detail or i.comment, "listed": True}
        if self.stale:
            return {"status": "Unknown (no current injury report)", "class": "unknown", "detail": None, "listed": False}
        if team_id in self.pending_teams:
            return {"status": NOT_SUBMITTED, "class": "unknown", "detail": None, "listed": False}
        if self.held(team_id):
            return {"status": "Unknown (injury report line unreadable)", "class": "unknown", "detail": None, "listed": False}
        return {"status": "available", "class": "available", "detail": None, "listed": False}


def provider_status(s) -> list[dict]:
    """Freshness per provider from the actual call log."""
    out = []
    month = utcnow().replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    cfg = get_settings()
    for name, configured, quota, cost in (
            ("kalshi", cfg.kalshi_enabled, None, 0.0), ("pbpstats", cfg.pbpstats_enabled, None, 0.0), ("espn", cfg.espn_enabled, None, 0.0),
            ("nba_official", cfg.nba_injury_report_enabled, None, 0.0),
            ("espn_dk", cfg.espn_enabled and cfg.espn_dk_enabled, None, 0.0),
            ("oddsapi", _odds_cfg(), cfg.odds_api_monthly_quota, cfg.odds_api_monthly_cost_usd)):
        last_ok = s.scalar(select(func.max(ProviderCall.called_at)).where(ProviderCall.provider == name,
                                                                          ProviderCall.ok.is_(True)))
        last_err = s.scalar(select(func.max(ProviderCall.called_at)).where(ProviderCall.provider == name,
                                                                           ProviderCall.ok.is_(False)))
        calls = s.scalar(select(func.count()).where(ProviderCall.provider == name, ProviderCall.called_at >= month))
        used = s.scalar(select(func.coalesce(func.sum(ProviderCall.quota_cost), 0)).where(
            ProviderCall.provider == name, ProviderCall.called_at >= month))
        out.append({"provider": name, "configured": configured, "last_success_at": last_ok,
                    "last_error_at": last_err, "calls_this_month": calls, "quota_used": int(used or 0),
                    "quota_limit": quota, "monthly_cost_usd": cost,
                    "status": "not_configured" if not configured else "never_called" if not last_ok
                    else "degraded" if last_err and last_err > last_ok else "ok"})
    return out


def ingest_confirmed_starters(since: date, until: date | None = None, max_games: int | None = None,
                              provider: EspnProvider | None = None) -> dict:
    """Confirmed starters, did-not-play records and player identity media from ESPN box scores for final games
    in [since, until]. Links ESPN event ids first (one scoreboard call per date that needs it). Idempotent."""
    p = provider or EspnProvider()
    until = until or today_et()
    with session_scope() as s:
        need_link = sorted(set(s.scalars(select(Game.game_date).where(
            Game.game_date >= since, Game.game_date <= until, Game.status == "final", Game.espn_event_id.is_(None)))))
    linked = 0
    for d in need_link:
        try:
            ingest_slate(d, provider=p); linked += 1
        except ProviderError:
            continue
    with session_scope() as s:
        todo = [(g.id, g.espn_event_id, g.game_date) for g in s.scalars(select(Game).where(
            Game.game_date >= since, Game.game_date <= until, Game.status == "final", Game.box_ingested_at.is_not(None),
            Game.espn_event_id.is_not(None), Game.lineup_ingested_at.is_(None)).order_by(Game.game_date.desc()))]
    done, failed, unmatched = 0, 0, 0
    for gid, eid, gdate in todo[:max_games]:
        try:
            rows = p.summary_box(eid)
        except ProviderError:
            failed += 1
            continue
        if sum(1 for r in rows if r["starter"]) != 10:
            failed += 1  # an incomplete starter list is not stored as a confirmed lineup
            continue
        with session_scope() as s:
            box = {b.player_id: b for b in s.scalars(select(PlayerBox).where(PlayerBox.game_id == gid))}
            for r in rows:
                pl = s.scalar(select(Player).where(Player.espn_id == r["espn_id"]))
                pid = pl.id if pl else match_player(s, r["name"], [r["team_id"]])
                if pid is None:
                    unmatched += 1
                    continue
                pl = pl or s.get(Player, pid)
                pl.espn_id = r["espn_id"]
                pl.jersey = r["jersey"] or pl.jersey
                pl.headshot_url = r["headshot_url"] or pl.headshot_url
                pl.position = r["position"] or pl.position
                if pid in box:
                    box[pid].starter = r["starter"]
                elif r["dnp"] and r["team_id"] and not s.get(PlayerAbsence, (gid, pid)):
                    s.add(PlayerAbsence(game_id=gid, player_id=pid, team_id=r["team_id"], game_date=gdate,
                                        reason=(r["reason"] or "Did not play")[:160], provider=p.name))
            s.get(Game, gid).lineup_ingested_at = utcnow()
        done += 1
    return {"dates_linked": linked, "games_done": done, "games_failed": failed, "games_pending": max(0, len(todo) - done - failed),
            "unmatched_player_rows": unmatched}


def quickstart() -> dict:
    """Fast first pass for a server whose history is still loading: today's and tomorrow's schedule with game
    quotes, and the injury report. Uses only the fast schedule provider; box-score history loads separately."""
    d = today_et()
    out: dict = {"date": d.isoformat()}
    for dd in (d, d + timedelta(days=1)):
        try:
            out[f"slate_{dd}"] = ingest_slate(dd)
        except ProviderError as e:
            out[f"slate_{dd}"] = {"error": str(e)}
    try:
        out["injuries"] = ingest_injuries()
    except ProviderError as e:
        out["injuries"] = {"error": str(e)}
    return out


# ---------------------------------------------------------------- Parlay Pro: DraftKings via ESPN public data
def ingest_draftkings(now: datetime | None = None, provider=None, game_ids: list[str] | None = None,
                      force: bool = False) -> dict:
    """DraftKings prop listings for upcoming games (ESPN core API, provider 100) into `market_observations`, and the
    usable milestone rungs into `odds_snapshots` (book DraftKings, provider espn_dk).

    One fetch per game per `espn_dk_min_interval_minutes` (dedupe on the provider call log), only for scheduled games
    tipping off within `watch_hours_before_tipoff`. Runs with the existing market watch; there is no separate poller.
    A failing game is recorded (ProviderCall) and skipped; nothing is substituted."""
    from . import markets as MK
    from .providers import EspnCoreProvider
    cfg = get_settings()
    now = now or utcnow()
    p = provider or EspnCoreProvider()
    out = {"games_considered": 0, "games_fetched": 0, "games_skipped_recent": 0, "games_failed": [], "items": 0,
           "observations": {"new": 0, "price": 0, "threshold": 0, "status": 0, "same": 0, "unchanged": 0},
           "milestone_rows": 0, "milestone_quotable": 0, "unlabelled_rows": 0, "ambiguous_rows": 0, "unsupported_rows": 0,
           "unmatched_rows": 0, "quotes_appended": 0, "players_matched": 0, "players_unmatched": 0, "removed": 0}
    if not (cfg.espn_enabled and cfg.espn_dk_enabled):
        out["disabled"] = True
        return out
    with session_scope() as s:
        q = select(Game).where(Game.status == "scheduled", Game.espn_event_id.is_not(None), Game.tipoff_utc.is_not(None),
                               Game.tipoff_utc > now)
        if game_ids:
            q = q.where(Game.id.in_(game_ids))
        else:
            q = q.where(Game.tipoff_utc <= now + timedelta(hours=cfg.watch_hours_before_tipoff))
        games = [(g.id, g.espn_event_id) for g in s.scalars(q.order_by(Game.tipoff_utc))]
        recent = {}
        if not force:
            since = now - timedelta(minutes=max(0, cfg.espn_dk_min_interval_minutes))
            for gid, eid in games:
                recent[gid] = bool(s.scalar(select(ProviderCall.id).where(
                    ProviderCall.provider == p.name, ProviderCall.ok.is_(True), ProviderCall.called_at >= since,
                    ProviderCall.endpoint.like(f"/events/{eid}/%")).limit(1)))
    for gid, eid in games:
        out["games_considered"] += 1
        if recent.get(gid):
            out["games_skipped_recent"] += 1
            continue
        try:
            items, complete = p.prop_bets(eid)
            rows = MK.parse_dk_items(items, eid)
        except (ProviderError, ValueError) as e:
            out["games_failed"].append({"game_id": gid, "error": str(e)[:160]})
            continue
        with session_scope() as s:
            g = s.get(Game, gid)
            res = MK.resolve_dk_rows(s, rows, g)
            n_q, link = MK.append_quotes(s, g, rows, p.name, "DraftKings", now)
            for r in rows:
                r["quote_snapshot_id"] = link.get(r["provider_market_id"])
            rec = MK.record(s, p.name, rows, now)
            removed = 0
            if complete:
                present = {(r["provider_market_id"], r["side"]) for r in rows}
                prev_open = [o for o in MK.latest_for_game(s, gid, provider=p.name) if o.status == "open"]
                gone = MK.absent_rows(prev_open, present)
                if gone:
                    removed = MK.record(s, p.name, gone, now)["counts"]["status"]
        out["games_fetched"] += 1
        out["items"] += len(items)
        out["quotes_appended"] += n_q
        out["removed"] += removed
        out["players_matched"] += res["players_matched"]
        out["players_unmatched"] += res["players_unmatched"]
        for k, v in rec["counts"].items():
            out["observations"][k] += v
        out["milestone_rows"] += sum(1 for r in rows if r["contract"] == "milestone")
        out["milestone_quotable"] += len(MK.quote_rows_from(rows))
        for k in ("unlabelled", "ambiguous", "unsupported", "unmatched"):
            out[f"{k}_rows"] += sum(1 for r in rows if r["interpretation"] == k)
    return out


def fetch_oddsapi_game(game_id: str, provider: OddsApiProvider | None = None, markets: tuple[str, ...] | None = None) -> dict:
    """Player props for ONE game from The Odds API: owner-triggered (all markets), or the once-a-day scheduled fetch
    of the markets in `odds_api_daily_markets` (D-051). Never polled through the day.

    Refuses without a key, and refuses before any credit-costing call when the month's remaining credits do not cover
    the request (11 markets x 1 region = at most 11 credits; the events listing costs nothing)."""
    from . import markets as MK
    from .providers import PROP_MARKETS, QuotaExceeded, name_to_team
    cfg = get_settings()
    from .credentials import odds_api_configured
    if not odds_api_configured():
        return {"available": False, "reason": "The Odds API is not configured (no key)."}
    p = provider or OddsApiProvider()
    markets = tuple(m for m in (markets or tuple(PROP_MARKETS)) if m in PROP_MARKETS)
    if not markets:
        return {"available": False, "reason": "No supported market was requested."}
    cost = len(markets)
    remaining = cfg.odds_api_monthly_quota - p.month_usage()
    if remaining < cost:
        return {"available": False, "reason": f"Monthly credit budget insufficient: {remaining} remaining, {cost} needed.",
                "remaining": remaining, "cost": cost}
    with session_scope() as s:
        g = s.get(Game, game_id)
        if g is None:
            return {"available": False, "reason": "Game not found."}
        home, away, tip = g.home_team_id, g.away_team_id, g.tipoff_utc
        if g.status != "scheduled" or (tip and tip <= utcnow()):
            return {"available": False, "reason": "Game already started: pregame quotes only."}
    try:
        ev = next((e for e in p.events() if name_to_team(e.get("home_team", "")) == home
                   and name_to_team(e.get("away_team", "")) == away), None)
        if ev is None:
            return {"available": False, "reason": "The Odds API lists no event for this game."}
        recs = p.player_props(ev["id"], markets=markets)
    except QuotaExceeded as e:
        return {"available": False, "reason": str(e)}
    except ProviderError as e:
        return {"available": False, "reason": str(e)[:160]}
    now = utcnow()
    with session_scope() as s:
        n = store_odds(s, recs)
        rows = []
        for o in recs:
            pid = match_player(s, o.subject_name, [home, away])
            if pid is None or o.line is None:
                continue  # unmatched players are not guessed
            pl = s.get(Player, pid)
            tid = pl.team_id if pl and pl.team_id in (home, away) else None
            rows.append({"book": o.book[:16], "provider_market_id": f"{ev['id']}:{o.book}:{o.market}:{pid}"[:160],
                         "game_id": game_id, "player_id": pid, "team_id": tid,
                         "opponent_team_id": (away if tid == home else home) if tid else None, "market": o.market,
                         "stat": o.market.removeprefix("player_"), "contract": "over_under", "side": o.side,
                         "threshold": o.line, "comparator": "gt" if o.side == "over" else "lt",
                         "price_american": o.price_american, "price_decimal": MK.decimal_from_american(o.price_american),
                         "price_format": "american", "status": "open", "rules_text": None,
                         "original_description": f"{o.book} {o.subject_name} {o.side} {o.line:g}"[:300],
                         "source_updated_at": o.source_published_at, "interpretation": "normalized",
                         "source_ref": str(ev["id"])[:120]})
        rec = MK.record(s, "oddsapi", rows, now)
    return {"available": True, "odds_rows_appended": n, "observations": rec["counts"], "credits_estimated": cost}


def fetch_oddsapi_daily(d: date | None = None, provider: OddsApiProvider | None = None) -> dict:
    """The scheduled daily fetch (D-051): the configured markets for every game of `d` that has not started. All or
    nothing: when the month's remaining credits do not cover every such game, nothing is requested and the reason is
    returned, so the owner's manual fetches are never starved by a half-run."""
    from .credentials import odds_api_configured
    from .providers import PROP_MARKETS
    cfg = get_settings()
    d = d or today_et()
    markets = tuple(m.strip() for m in cfg.odds_api_daily_markets.split(",") if m.strip() in PROP_MARKETS)
    if not markets:
        return {"ran": False, "reason": "No daily market is configured (GIZER_ODDS_API_DAILY_MARKETS is empty)."}
    if not odds_api_configured():
        return {"ran": False, "reason": "The Odds API is not configured (no key)."}
    now = utcnow()
    with session_scope() as s:
        todo = [g.id for g in s.scalars(select(Game).where(Game.game_date == d, Game.status == "scheduled").order_by(Game.tipoff_utc, Game.id))
                if g.tipoff_utc is None or g.tipoff_utc > now]
    if not todo:
        return {"ran": False, "reason": "No game on this date is still before tip-off.", "date": d.isoformat()}
    p = provider or OddsApiProvider()
    need, remaining = len(markets) * len(todo), cfg.odds_api_monthly_quota - p.month_usage()
    if remaining < need:
        return {"ran": False, "date": d.isoformat(), "credits_remaining": remaining, "credits_needed": need,
                "reason": f"Monthly credit budget insufficient: {remaining} remaining, {need} needed for {len(todo)} games."}
    games, rows = [], 0
    for gid in todo:
        r = fetch_oddsapi_game(gid, provider=p, markets=markets)
        rows += int(r.get("odds_rows_appended") or 0)
        games.append({"game_id": gid, "available": bool(r.get("available")), "reason": r.get("reason")})
    ok = sum(1 for g in games if g["available"])
    return {"ran": True, "date": d.isoformat(), "markets": list(markets), "games": games, "games_fetched": ok,
            "odds_rows_appended": rows, "credits_estimated": len(markets) * ok,
            "credits_remaining": max(0, remaining - len(markets) * ok)}


def _odds_cfg() -> bool:
    from .credentials import odds_api_configured
    return odds_api_configured()
