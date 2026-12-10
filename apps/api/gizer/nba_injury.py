"""The NBA's official injury report (D-048): the league's own public PDF, the primary injury source.

Published at
  https://ak-static.cms.nba.com/referee/injury/Injury-Report_YYYY-MM-DD_HH_MMAM.pdf
several times a day in Eastern time. There is no index, so the newest release is found by trying the most recent
quarter-hour slots, newest first, and stopping at the first that exists. The probe is bounded (`MAX_PROBES`) so a
refresh costs a handful of requests, never a sweep of the day.

Text layout (poppler `pdftotext -layout`):

  Game Date    Game Time    Matchup   Team                 Player Name       Current Status   Reason
  12/08/2026   07:00 (ET)   BOS@ATL   Atlanta Hawks        Dort, Luguentz    Out              Injury/Illness - ...
                                                           Gueye, Mouhamed   Out              Injury/Illness - ...

Date, time, matchup and team carry forward over blank cells; a long reason wraps onto the line above and below its
player. The report covers only teams with a game today or tomorrow. A team shown as "NOT YET SUBMITTED" has published
nothing: that is recorded as such and never read as "everyone available".

Nothing here infers a status. A player is exactly what the league printed: Out, Doubtful, Questionable, Probable or
Available.
"""
from __future__ import annotations

import re
import shutil
import subprocess
import time
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import httpx

from .providers import TEAMS, BaseProvider, InjuryRec, ProviderDisabled, ProviderError

ET = ZoneInfo("America/New_York")
STATUSES = ("Out", "Doubtful", "Questionable", "Probable", "Available")
NOT_SUBMITTED = "Not Yet Submitted"
UNREADABLE = "Unreadable"  # a status line this parser could not read: the team is held back, nothing is guessed
TEAM_NAMES = tuple(sorted((name for _, _, name, _ in TEAMS), key=len, reverse=True))
MAX_PROBES = 12          # quarter-hour slots tried per refresh: three hours back from now
PROVIDER = "nba_official"

_HEADER = re.compile(r"Injury Report:\s*(\d{2}/\d{2}/\d{2})\s+(\d{1,2}:\d{2})\s*(AM|PM)")
_NOT_SUBMITTED = re.compile(r"NOT YET SUBMITTED")
_DATE = re.compile(r"(\d{2}/\d{2}/\d{4})")
_TIME = re.compile(r"(\d{2}:\d{2})\s*\(ET\)")
_MATCHUP = re.compile(r"\b([A-Z]{2,4}@[A-Z]{2,4})\b")
_STATUS_TOKEN = re.compile(r"\s{2,}(Out|Doubtful|Questionable|Probable|Available)(?:\s{2,}(.*))?$")
# Names are matched with Unicode letter classes (accents, apostrophes, hyphens). A surname may open with one or more
# lowercase particles ("de Larrea", "de la Cruz", "van der Berg") and may carry a suffix ("Pippen Jr.").
_UP = r"[^\W\d_a-z]"
_WORD = rf"{_UP}(?:[^\W\d_]|['.\-\u2019])*"
_PARTICLE = r"(?:de|del|della|van|der|den|da|di|dos|du|la|le|von|st\.?)"
_LAST = rf"(?:{_PARTICLE} )*{_WORD}(?: (?:{_PARTICLE} )*{_WORD})*"
_FIRST = rf"{_WORD}(?: {_WORD})*"
_PLAYER_TOKEN = re.compile(rf"({_LAST}(?:,? (?:Jr|Sr|II|III|IV|V)\.?)?,\s*{_FIRST})\s*$")
_REASON_START = re.compile(r"^(Injury/Illness|G League|Personal|Not With Team|League Suspension|Return to Competition"
                           r"|Trade Pending|Coach's Decision|Rest|Concussion)")


def report_url(d: str, slot: str) -> str:
    return f"https://ak-static.cms.nba.com/referee/injury/Injury-Report_{d}_{slot}.pdf"


def recent_slots(now_et: datetime, n: int = MAX_PROBES) -> list[tuple[str, str]]:
    """The last `n` quarter-hour release slots at or before `now_et`, newest first, as (YYYY-MM-DD, HH_MMAM)."""
    t = now_et.replace(minute=now_et.minute - now_et.minute % 15, second=0, microsecond=0)
    return [((t - timedelta(minutes=15 * i)).strftime("%Y-%m-%d"), (t - timedelta(minutes=15 * i)).strftime("%I_%M%p"))
            for i in range(n)]


def pdf_text(data: bytes) -> str:
    """Layout-preserving text through poppler's pdftotext (a generic PDF text extractor scrambles these columns)."""
    exe = shutil.which("pdftotext")
    if exe is None:
        raise ProviderError("nba_official: pdftotext (poppler-utils) is not installed")
    try:
        out = subprocess.run([exe, "-layout", "-", "-"], input=data, capture_output=True, check=True, timeout=30)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as e:
        raise ProviderError(f"nba_official: the report could not be read ({type(e).__name__})") from e
    return out.stdout.decode("utf-8", errors="replace")


def display_name(listed: str) -> str:
    """'Pippen Jr., Scotty' -> 'Scotty Pippen Jr.'; 'Dort, Luguentz' -> 'Luguentz Dort'."""
    last, _, first = listed.rpartition(",")
    return f"{first.strip()} {last.strip().rstrip(',')}".strip() if last else listed.strip()


def _split_team(before: str) -> tuple[str | None, str]:
    """('Atlanta Hawks', 'Dort, Luguentz') from the text left of the status word. The team is recognised by name (one
    of the 30), so a single space between the two columns cannot glue the team onto the surname."""
    b = before.strip()
    for name in TEAM_NAMES:
        if b.startswith(name) and (len(b) == len(name) or b[len(name)].isspace()):
            return name, b[len(name):].strip()
    return None, b


def parse_report(text: str) -> dict:
    """{"published_at": aware datetime, "entries": [...], "not_submitted": [team names], "pending": [{team_name,
    game_date, matchup}], "unparsed": [{team_name, game_date, matchup, line}]}. Raises ValueError when the header is
    missing. Parsed by tokens, not columns: later pages drop the leading date column, so offsets drift.
    Per line: date / time / matchup by pattern (carried forward when absent); the status word; the "Last, First" name
    just before it; the team is the known team name before the player; the reason is the text after the status,
    joined with the fragments wrapped above and below.
    A line that carries a status word but no readable player (or an unknown team) is never folded into a neighbour's
    reason: it goes to `unparsed`, and the caller holds that team back."""
    head = _HEADER.search(text)
    if not head:
        raise ValueError("injury report header not found")
    published = datetime.strptime(f"{head.group(1)} {head.group(2)} {head.group(3)}", "%m/%d/%y %I:%M %p").replace(tzinfo=ET)
    entries: list[dict] = []
    pending_teams: list[dict] = []
    unparsed: list[dict] = []
    game_date = matchup = team = None
    pending: list[str] = []
    for raw in text.splitlines():
        line = raw.rstrip()
        stripped = line.strip()
        if not stripped or stripped.startswith(("Injury Report:", "Page ")) or ("Game Date" in line and "Player Name" in line):
            continue
        m_date, m_time, m_mu = _DATE.search(line), _TIME.search(line), _MATCHUP.search(line)
        if m_date:
            mm, dd, yyyy = m_date.group(1).split("/")
            game_date = f"{yyyy}-{mm}-{dd}"
        if m_mu:
            if m_mu.group(1) != matchup:
                team = None      # a new game: the team must be printed again, never carried over from the last game
            matchup = m_mu.group(1)
        rest = line[m_mu.end():] if m_mu else (line[m_time.end():] if m_time else line)
        if _NOT_SUBMITTED.search(line):
            tname = rest.split("NOT YET SUBMITTED")[0].strip()
            if tname:
                team = tname
            if team in TEAM_NAMES:
                pending_teams.append({"team_name": team, "game_date": game_date, "matchup": matchup})
            else:
                unparsed.append({"team_name": None, "game_date": game_date, "matchup": matchup, "line": stripped[:160]})
            pending = []
            continue
        st = _STATUS_TOKEN.search(rest)
        if st:
            tname, name_part = _split_team(rest[: st.start()])
            pl = _PLAYER_TOKEN.fullmatch(name_part) if name_part else None
            if tname:
                team = tname
            if pl and team:
                reason = (st.group(2) or "").strip()
                if pending:
                    reason = " ".join([*pending, reason]).strip()
                    pending = []
                entries.append({"game_date": game_date, "matchup": matchup, "team_name": team,
                                "listed_name": pl.group(1).strip(), "player_name": display_name(pl.group(1)),
                                "status": st.group(1), "reason": reason or None})
            else:
                unparsed.append({"team_name": team, "game_date": game_date, "matchup": matchup, "line": stripped[:160]})
                pending = []
            continue
        frag = rest.strip()
        if not frag:
            continue
        # Any other text is a wrapped piece of a reason: before its player when it opens one, after it otherwise.
        if _REASON_START.match(frag) or not entries or (entries[-1]["reason"] is None and pending):
            pending.append(frag)
        elif entries[-1]["reason"] is None:
            entries[-1]["reason"] = frag
        else:
            entries[-1]["reason"] = f"{entries[-1]['reason']} {frag}"
    return {"published_at": published, "entries": entries, "pending": pending_teams, "unparsed": unparsed,
            "not_submitted": [p["team_name"] for p in pending_teams]}


class NbaInjuryReportProvider(BaseProvider):
    """Reads the newest official report. `injuries()` returns the same records the ESPN provider does, with the
    team given by name (`team_name`); a team that has not submitted yet is one record with status `NOT_SUBMITTED`
    and no player."""
    name = PROVIDER
    base_url = "https://ak-static.cms.nba.com/referee/injury"

    def __init__(self, client: httpx.Client | None = None, sleep=time.sleep, now=None):
        super().__init__(client, sleep)
        self._now = now or (lambda: datetime.now(ET))
        self.last_report: dict | None = None

    def _fetch(self, d: str, slot: str) -> bytes | None:
        """The PDF for one slot, or None when the league published nothing at that time (the host answers 403 or
        404 for a file that does not exist)."""
        url = report_url(d, slot)
        self._throttle()
        t0 = time.monotonic()
        try:
            r = self.client.get(url)
        except httpx.HTTPError as e:
            self._log(f"/Injury-Report_{d}_{slot}", 0, False, int((time.monotonic() - t0) * 1000), 0, 0, repr(e))
            raise ProviderError(f"{self.name}: {type(e).__name__}") from e
        ms = int((time.monotonic() - t0) * 1000)
        found = r.status_code == 200 and r.content.startswith(b"%PDF")
        # A slot with no report is an expected answer, not a failure: it is logged as a successful probe. The file
        # store answers a missing file with 404, or with 403 and its own "AccessDenied" document. Any other 403 is the
        # host refusing us (as ESPN's did), and that must read as a failure, never as "nothing published".
        missing = r.status_code == 404 or (r.status_code == 403 and b"AccessDenied" in r.content[:2000])
        self._log(f"/Injury-Report_{d}_{slot}", r.status_code, found or missing, ms, len(r.content), 0,
                  None if found or missing else f"HTTP {r.status_code}" + (" (refused by the host)" if r.status_code == 403 else ""))
        if found:
            return r.content
        if missing:
            return None
        if r.status_code == 403:
            raise ProviderError(f"{self.name}: the host refused the request (HTTP 403)")
        raise ProviderError(f"{self.name}: HTTP {r.status_code}")

    def injuries(self) -> list[InjuryRec]:
        if not self.settings.nba_injury_report_enabled:
            raise ProviderDisabled("nba_official disabled")
        for d, slot in recent_slots(self._now()):
            data = self._fetch(d, slot)
            if data is None:
                continue
            try:
                rep = parse_report(pdf_text(data))
            except ValueError as e:
                raise ProviderError(f"{self.name}: {e}") from e
            rep["url"] = report_url(d, slot)
            self.last_report = rep
            rid = f"nba:{d}_{slot}"
            pub = rep["published_at"]
            def gd(v):
                return datetime.strptime(v, "%Y-%m-%d").date() if v else None

            out = [InjuryRec(provider=self.name, source_id=rid, player_name=e["player_name"], team_id=None,
                             team_name=e["team_name"] or None, status=e["status"], detail=e["reason"],
                             comment=e["matchup"], game_date=gd(e["game_date"]), source_published_at=pub)
                   for e in rep["entries"]]
            seen = set()
            for t in rep["pending"]:
                k = (t["team_name"], t["game_date"])
                if k in seen:
                    continue
                seen.add(k)
                out.append(InjuryRec(provider=self.name, source_id=rid, player_name=f"{t['team_name']} (injury report not yet submitted)",
                                     team_id=None, team_name=t["team_name"], status=NOT_SUBMITTED, comment=t["matchup"],
                                     game_date=gd(t["game_date"]), source_published_at=pub))
            # A line that could not be read is kept as a line, with whatever team and game it belongs to, so research
            # holds that team (or, with no team, the whole report) back instead of reading it as "nobody listed".
            out += [InjuryRec(provider=self.name, source_id=rid, player_name="(unreadable report line)", team_id=None,
                              team_name=u["team_name"], status=UNREADABLE, detail=u["line"], comment=u["matchup"],
                              game_date=gd(u["game_date"]), source_published_at=pub) for u in rep["unparsed"]]
            self.last_skipped = [u["line"] for u in rep["unparsed"]]
            if not out:
                raise ProviderError(f"{self.name}: the report at {slot} ET lists no team")
            return out
        # Every probe answered "no such file". Logged as a failed call so the provider's status line shows it.
        self._log("/Injury-Report (latest)", 0, False, 0, 0, 0, f"no report in the last {MAX_PROBES * 15} minutes")
        raise ProviderError(f"{self.name}: no report was published in the last {MAX_PROBES * 15} minutes")
