"""Normalised multi-provider market observations (Parlay Pro, 0.9.0).

One append-only table, `market_observations`, holds what each source listed, side by side:
* Kalshi (read-only public exchange data), mirrored from `kalshi.observe()`; the Kalshi tables stay as they are.
* DraftKings via ESPN's public core API (`propBets` of provider 100). Unofficial, unauthenticated, no published
  contract: a 404 or a schema change is a provider error, recorded and skipped.
* The Odds API (FanDuel / DraftKings) only when a key is configured, fetched on demand per game.

Normalisation is conservative and never guesses:
* DraftKings "N+" milestones are one-sided: the player records N or more. Stored as contract `milestone`, side `over`,
  comparator `gte`, threshold N. Only these rows (supported stat, matched player, a ladder that passes the
  consistency checks) may become research quotes (`odds_snapshots`, book DraftKings, line N - 0.5, side over).
* DraftKings "Total X" lines arrive as two items with the same target and NO side label. They are stored with side
  `unlabelled` and are never quotes, never model input and never shown as over/under.
* Everything else (period markets, double-doubles, first basket, team totals...) is stored with its original wording
  as `unsupported`.

Change classification compares each row with the previous observation of the same (provider, provider_market_id,
side): `new`, `threshold`, `status`, `price`; unchanged rows are not re-inserted except a heartbeat (`same`) when the
last stored row is older than HEARTBEAT_HOURS. Observations are polled by our server: never "real-time".
"""
from __future__ import annotations

import re
from datetime import datetime, timedelta

from sqlalchemy import ARRAY, String, any_, bindparam, select
from sqlalchemy.dialects.postgresql import distinct_on

from .db import Game, MarketObservation, OddsSnapshot, Player, Team, utcnow

HEARTBEAT_HOURS = 6
COMPARE_FIELDS = ("threshold", "status", "price_american", "price_decimal")
BOOK_NAME = {"kalshi": "Kalshi", "espn_dk": "DraftKings", "oddsapi": None, "manual": "owner"}
PROVIDER_LABEL = {"kalshi": "Kalshi", "espn_dk": "DraftKings (via ESPN public data)", "oddsapi": "The Odds API"}

# DraftKings prop types (exact ESPN `type.name`) -> GIZER stat. Anything not listed is stored as unsupported.
DK_MILESTONES = {
    "Points Milestones": "pts", "Rebounds Milestones": "reb", "Assists Milestones": "ast",
    "3-Point Field Goals Milestones": "fg3m", "Steals Milestones": "stl", "Blocks Milestones": "blk",
    "Turnovers Milestones": "tov", "Points + Assists + Rebounds Milestones": "pra",
    "Points + Rebounds + Assists Milestones": "pra", "Points + Rebounds Milestones": "pr",
    "Points + Assists Milestones": "pa", "Assists + Rebounds Milestones": "ra", "Rebounds + Assists Milestones": "ra",
}
DK_TOTALS = {
    "Total Points": "pts", "Total Rebounds": "reb", "Total Assists": "ast", "Total 3-Point Field Goals": "fg3m",
    "Total Steals": "stl", "Total Blocks": "blk", "Total Turnovers": "tov",
    "Total Points, Rebounds, and Assists": "pra", "Total Points and Rebounds": "pr", "Total Points and Assists": "pa",
    "Total Assists and Rebounds": "ra", "Total Rebounds and Assists": "ra",
}
QUOTE_STATS = ("pts", "reb", "ast", "fg3m", "stl", "blk", "pra", "pr", "pa", "ra", "tov")
UNLABELLED_NOTE = ("DraftKings publishes this line as two prices with no side label; the side cannot be identified, so "
                   "it is not an over/under quote and is never used by the research pipeline.")
_ATH = re.compile(r"/athletes/(\d+)")
_TEAM = re.compile(r"/teams/(\d+)")


def _f(v):
    try:
        return None if v in (None, "") else float(v)
    except (TypeError, ValueError):
        return None


def _american(v) -> int | None:
    if v in (None, "", "OFF"):
        return None
    s = str(v).strip().upper()
    if s in ("EVEN", "EV"):
        return 100
    try:
        a = int(s.replace("+", ""))
    except ValueError:
        return None
    return a if abs(a) >= 100 else None


def _ts(v) -> datetime | None:
    if not v or not isinstance(v, str):
        return None
    try:
        return datetime.fromisoformat(v.replace("Z", "+00:00"))
    except ValueError:
        return None


def american_from_decimal(d: float | None) -> int | None:
    if d is None or d <= 1:
        return None
    return int(round((d - 1) * 100)) if d >= 2 else int(round(-100 / (d - 1)))


def decimal_from_american(a: int | None) -> float | None:
    if a is None:
        return None
    return round(1 + (a / 100 if a > 0 else 100 / -a), 4)


# ---------------------------------------------------------------- change classification
def classify_change(prev: MarketObservation | dict | None, row: dict) -> str:
    """new | threshold | status | price | same, comparing one row with the previous observation of the same key."""
    if prev is None:
        return "new"
    g = (lambda k: prev[k]) if isinstance(prev, dict) else (lambda k: getattr(prev, k))
    if g("threshold") != row.get("threshold"):
        return "threshold"
    if g("status") != row.get("status"):
        return "status"
    if g("price_american") != row.get("price_american") or g("price_decimal") != row.get("price_decimal"):
        return "price"
    return "same"


def latest_by_key(s, provider: str, market_ids: list[str]) -> dict[tuple[str, str], MarketObservation]:
    """Latest stored observation per (provider_market_id, side) for one provider (one indexed query)."""
    out: dict[tuple[str, str], MarketObservation] = {}
    if not market_ids:
        return out
    ids = sorted(set(market_ids))
    q = (select(MarketObservation).where(MarketObservation.provider == provider,
                                         MarketObservation.provider_market_id == any_(bindparam("ids", ids, type_=ARRAY(String))))
         .order_by(MarketObservation.provider_market_id, MarketObservation.side, MarketObservation.id.desc())
         .ext(distinct_on(MarketObservation.provider_market_id, MarketObservation.side)))
    for r in s.scalars(q):
        out[(r.provider_market_id, r.side)] = r
    return out


# Open-market counts per game for the Parlay Builder slate: game id -> (monotonic time, {book: count}). Kept for a
# minute in the API process (see api_parlay._latest_open_counts); a write in this process clears the game at once.
OPEN_COUNTS_CACHE: dict[str, tuple[float, dict]] = {}


def record(s, provider: str, rows: list[dict], now: datetime | None = None,
           heartbeat_hours: float = HEARTBEAT_HOURS) -> dict:
    """Append the rows that are new or changed (or due a heartbeat). Returns counts per change class and the
    stored rows keyed by (provider_market_id, side)."""
    now = now or utcnow()
    for gid in {r.get("game_id") for r in rows}:
        OPEN_COUNTS_CACHE.pop(gid, None)
    prev = latest_by_key(s, provider, [r["provider_market_id"] for r in rows])
    counts = {"new": 0, "price": 0, "threshold": 0, "status": 0, "same": 0, "unchanged": 0}
    stored: dict[tuple[str, str], MarketObservation] = {}
    seen = set()
    for r in rows:
        k = (r["provider_market_id"], r["side"])
        if k in seen:
            continue  # one observation per key per pass
        seen.add(k)
        p = prev.get(k)
        ch = classify_change(p, r)
        if ch == "same" and p is not None and (now - p.observed_at) < timedelta(hours=heartbeat_hours):
            counts["unchanged"] += 1
            stored[k] = p
            continue
        obs = MarketObservation(provider=provider, observed_at=now, change=ch,
                                **{f: r.get(f) for f in OBS_FIELDS if f in r})
        s.add(obs)
        counts[ch] += 1
        stored[k] = obs
    s.flush()
    return {"counts": counts, "stored": stored, "previous": prev}


OBS_FIELDS = ("book", "provider_market_id", "game_id", "player_id", "team_id", "opponent_team_id", "market", "stat",
              "contract", "side", "threshold", "comparator", "price_american", "price_decimal", "price_format", "status",
              "rules_text", "original_description", "source_updated_at", "interpretation", "interpretation_note",
              "source_ref", "quote_snapshot_id")


def absent_rows(prev_open: list[MarketObservation], present: set[tuple[str, str]]) -> list[dict]:
    """Rows previously listed as open that a complete fetch no longer lists: recorded with status `unknown`
    (we do not know whether the book closed, suspended or removed them)."""
    out = []
    for p in prev_open:
        if (p.provider_market_id, p.side) in present or p.status != "open":
            continue
        row = {f: getattr(p, f) for f in OBS_FIELDS if f != "quote_snapshot_id"}
        row.update(status="unknown", interpretation_note=("Not listed in the latest complete fetch. "
                                                          + (p.interpretation_note or ""))[:300])
        out.append(row)
    return out


# ---------------------------------------------------------------- Kalshi mirror
def _kalshi_status(st: str | None) -> str:
    st = (st or "").lower()
    if st in ("active", "open", "initialized"):
        return "open"
    if st in ("closed", "settled", "finalized", "determined"):
        return "closed"
    if st in ("paused", "inactive"):
        return "suspended"
    return "unknown"


def kalshi_rows(mk, snap: dict, game: Game) -> list[dict]:
    """Two observations (YES and NO side) for one Kalshi contract, from its definition and latest snapshot.
    Price = the side's ask, shown as odds; Kalshi's trading fee is NOT included here (the research quote in
    odds_snapshots carries an estimated fee)."""
    import math
    threshold = comparator = None
    if mk.kind == "player" and mk.threshold is not None:
        threshold, comparator = float(math.ceil(mk.threshold)), "gte"   # "25+" is stored as strike 24.5
    elif mk.kind in ("total", "spread") and mk.threshold is not None:
        threshold, comparator = float(mk.threshold), "gt"
    team = mk.team_id
    opp = None
    if team in (game.home_team_id, game.away_team_id):
        opp = game.away_team_id if team == game.home_team_id else game.home_team_id
    out = []
    for side, ask in (("yes", snap.get("yes_ask")), ("no", snap.get("no_ask"))):
        ok = ask is not None and 0 < ask < 1
        dec = round(1 / ask, 4) if ok else None
        out.append({"book": "Kalshi", "provider_market_id": mk.ticker, "game_id": game.id, "player_id": mk.player_id,
                    "team_id": team, "opponent_team_id": opp, "market": mk.market or "other", "stat": mk.stat,
                    "contract": "yes_no", "side": side, "threshold": threshold, "comparator": comparator,
                    "price_american": american_from_decimal(dec), "price_decimal": dec,
                    "price_format": "exchange_ask" if ok else "none", "status": _kalshi_status(snap.get("status")),
                    "rules_text": mk.rules_primary, "interpretation": mk.interpretation,
                    "interpretation_note": (mk.interpretation_note or None) and mk.interpretation_note[:300],
                    "original_description": " — ".join(x for x in (mk.title, mk.yes_sub_title) if x)[:300] or None,
                    "source_updated_at": None, "source_ref": mk.ticker})
    return out


# ---------------------------------------------------------------- DraftKings via ESPN public data
def parse_dk_items(items: list[dict], event_id: str) -> list[dict]:
    """Pure: ESPN propBets items -> normalised rows (game/player/team resolution happens later).

    Raises ValueError when an item does not have the documented shape (the caller turns it into a provider error)."""
    rows: list[dict] = []
    occ: dict[tuple, int] = {}
    for it in items:
        if not isinstance(it, dict) or not isinstance(it.get("type"), dict) or not isinstance(it.get("odds"), dict):
            raise ValueError("propBets item without type/odds objects")
        tname = str(it["type"].get("name") or "").strip()
        tid = str(it["type"].get("id") or "")
        if not tname or not tid:
            raise ValueError("propBets item without a type name or id")
        am = _american((it["odds"].get("american") or {}).get("value"))
        dec = _f((it["odds"].get("decimal") or {}).get("value"))
        cur = ((it.get("current") or {}).get("target") or {})
        target, disp = _f(cur.get("value")), cur.get("displayValue")
        ath = _ATH.search(((it.get("athlete") or {}).get("$ref")) or "")
        team = _TEAM.search(((it.get("team") or {}).get("$ref")) or "")
        subject = f"a{ath.group(1)}" if ath else f"t{team.group(1)}" if team else "game"
        base = {"espn_athlete_id": ath.group(1) if ath else None, "espn_team_id": team.group(1) if team else None,
                "type_id": tid, "type_name": tname, "price_american": am, "price_decimal": dec,
                "price_format": "american" if am is not None else "none", "status": "open",
                "source_updated_at": _ts(it.get("lastUpdated")), "rules_text": None}
        if tname in DK_MILESTONES or tname.endswith("Milestones"):
            stat = DK_MILESTONES.get(tname)
            n_ok = target is not None and float(target).is_integer() and str(disp or "").endswith("+")
            k = (tid, subject, target)
            occ[k] = occ.get(k, 0) + 1
            pmid = f"{event_id}:{tid}:{subject}:{target:g}+" if target is not None else f"{event_id}:{tid}:{subject}:?"
            if occ[k] > 1:
                pmid += f"#{occ[k]}"
            interp = "normalized" if stat and n_ok and ath else "unsupported"
            note = None
            if not stat:
                note = "Milestone type without a supported full-game statistic (period or other variant); stored as published."
            elif not n_ok:
                note = "Milestone target is not a whole number with '+'; not interpreted."
            elif not ath:
                note = "Milestone without an athlete reference; not interpreted."
            rows.append({**base, "provider_market_id": pmid, "market": f"player_{stat}" if stat else "other", "stat": stat,
                         "contract": "milestone", "side": "over", "threshold": target, "comparator": "gte",
                         "interpretation": interp, "interpretation_note": note,
                         "original_description": f"DraftKings {tname}: {disp or target}"[:300]})
        else:
            k = (tid, subject)
            occ[k] = occ.get(k, 0) + 1
            pmid = f"{event_id}:{tid}:{subject}:u{occ[k]}"
            stat = DK_TOTALS.get(tname) if ath else None
            contract = ("moneyline" if "moneyline" in tname.lower() else "spread" if "spread" in tname.lower()
                        else "over_under" if "total" in tname.lower() else "yes_no")
            rows.append({**base, "provider_market_id": pmid, "market": f"player_{stat}" if stat else "other", "stat": stat,
                         "contract": contract, "side": "unlabelled", "threshold": target, "comparator": None,
                         "interpretation": "unlabelled" if stat else "unsupported",
                         "interpretation_note": UNLABELLED_NOTE if stat else
                         "Market type not interpreted (no side label, no supported model or settlement mapping).",
                         "original_description": f"DraftKings {tname}" + (f": {disp}" if disp else "")})
    validate_ladders(rows)
    return rows


def validate_ladders(rows: list[dict]) -> None:
    """A milestone ladder (one player, one type) is usable only when every threshold is listed once and the implied
    probability does not rise with the threshold. ESPN lists some period ladders under the same type name; when two
    ladders collide, the whole group is marked `ambiguous` and nothing in it becomes a quote."""
    groups: dict[tuple, list[dict]] = {}
    for r in rows:
        if r["contract"] == "milestone" and r["interpretation"] == "normalized":
            groups.setdefault((r["type_id"], r["espn_athlete_id"]), []).append(r)
    for xs in groups.values():
        ths = [x["threshold"] for x in xs]
        reason = None
        if len(set(ths)) != len(ths):
            reason = ("Two ladders with identical labels appear in one payload (period markets can share the type name); "
                      "the rung cannot be attributed, so the ladder is not interpreted.")
        else:
            ordered = sorted(xs, key=lambda x: x["threshold"])
            imp = [1 / x["price_decimal"] if x["price_decimal"] else None for x in ordered]
            if any(v is None for v in imp):
                reason = "A rung has no price; the ladder is not interpreted."
            elif any(b > a + 0.005 for a, b in zip(imp, imp[1:])):
                reason = "Implied probability rises with the threshold; the ladder is inconsistent and not interpreted."
        if reason:
            for x in xs:
                x["interpretation"], x["interpretation_note"] = "ambiguous", reason


def resolve_dk_rows(s, rows: list[dict], game: Game) -> dict:
    """Attach game, player and team ids. Players are matched only by the stored ESPN athlete id and must be on one of
    the two teams; anything else is `unmatched` (never guessed)."""
    ath_ids = sorted({r["espn_athlete_id"] for r in rows if r["espn_athlete_id"]})
    players = {p.espn_id: p for p in s.scalars(select(Player).where(Player.espn_id.in_(ath_ids)))} if ath_ids else {}
    teams = {t.espn_id: t.id for t in s.scalars(select(Team)) if t.espn_id}
    matched, unmatched = set(), set()
    for r in rows:
        r["book"], r["game_id"] = "DraftKings", game.id
        r["source_ref"] = r["espn_athlete_id"] and f"espn_athlete:{r['espn_athlete_id']}"
        tid = pid = None
        if r["espn_athlete_id"]:
            pl = players.get(r["espn_athlete_id"])
            if pl is not None and pl.team_id in (game.home_team_id, game.away_team_id):
                pid, tid = pl.id, pl.team_id
                matched.add(r["espn_athlete_id"])
            else:
                unmatched.add(r["espn_athlete_id"])
                if r["interpretation"] in ("normalized", "ambiguous"):
                    r["interpretation"] = "unmatched"
                    r["interpretation_note"] = ("ESPN athlete id not linked to a player on these two teams; not guessed."
                                                if pl is None else "Linked player's current team is not in this game.")
        elif r["espn_team_id"]:
            tid = teams.get(r["espn_team_id"])
        r["player_id"], r["team_id"] = pid, tid
        r["opponent_team_id"] = (game.away_team_id if tid == game.home_team_id else game.home_team_id
                                 if tid in (game.home_team_id, game.away_team_id) else None)
    return {"players_matched": len(matched), "players_unmatched": len(unmatched)}


def quote_rows_from(rows: list[dict]) -> list[dict]:
    """Only normalised milestone rows for a supported stat with a matched player and a price may become quotes."""
    return [r for r in rows if r["contract"] == "milestone" and r["side"] == "over" and r["interpretation"] == "normalized"
            and r["stat"] in QUOTE_STATS and r.get("player_id") and r["price_american"] is not None
            and r["threshold"] is not None]


def append_quotes(s, game: Game, rows: list[dict], provider: str, book: str, now: datetime) -> tuple[int, dict]:
    """Research quotes (odds_snapshots) from usable milestone rows: line N - 0.5, side over. Appended only when the
    price changed for that (player, market, line). A rung that is no longer listed (or no longer interpretable) gets
    a price-less row, so the research engine never treats an old price as current. Returns (rows appended,
    {provider_market_id: odds_snapshots id in force}) so each observation can carry its quote link."""
    n, link = 0, {}
    usable = quote_rows_from(rows)
    want = {(r["player_id"], r["market"], r["threshold"] - 0.5): r for r in usable}
    last: dict[tuple, OddsSnapshot] = {}
    for q in s.scalars(select(OddsSnapshot).where(OddsSnapshot.game_id == game.id, OddsSnapshot.provider == provider,
                                                  OddsSnapshot.book == book, OddsSnapshot.subject_type == "player")
                       .order_by(OddsSnapshot.id.desc())):
        last.setdefault((q.subject_id, q.market, q.line), q)
    for k, r in want.items():
        prev = last.get(k)
        if prev is not None and prev.price_american == r["price_american"]:
            link[r["provider_market_id"]] = prev.id
            continue
        q = OddsSnapshot(game_id=game.id, market=r["market"], subject_type="player", subject_id=r["player_id"], side="over",
                         line=k[2], price_american=r["price_american"], book=book, provider=provider, origin="provider",
                         source_published_at=None, ingested_at=now, source_ref=r["provider_market_id"][:300],
                         note=f"{book} milestone {r['threshold']:g}+ (one-sided: records {r['threshold']:g} or more) via ESPN public data")
        s.add(q)
        s.flush()
        link[r["provider_market_id"]] = q.id
        n += 1
    for k, prev in last.items():
        if k not in want and prev.price_american is not None:
            s.add(OddsSnapshot(game_id=game.id, market=prev.market, subject_type="player", subject_id=prev.subject_id,
                               side="over", line=prev.line, price_american=None, book=book, provider=provider,
                               origin="provider", ingested_at=now, source_ref=prev.source_ref,
                               note="No longer listed (or no longer interpretable) in the latest complete fetch"))
            n += 1
    return n, link


# ---------------------------------------------------------------- reading
def latest_for_game(s, game_id: str, provider: str | None = None, player_id: int | None = None,
                    stat: str | None = None) -> list[MarketObservation]:
    """Latest observation per (provider, provider_market_id, side) for a game."""
    q = select(MarketObservation).where(MarketObservation.game_id == game_id)
    if provider:
        q = q.where(MarketObservation.provider == provider)
    if player_id is not None:
        q = q.where(MarketObservation.player_id == player_id)
    if stat is not None:
        q = q.where(MarketObservation.stat == stat)
    q = (q.order_by(MarketObservation.provider, MarketObservation.provider_market_id, MarketObservation.side,
                    MarketObservation.id.desc())
         .ext(distinct_on(MarketObservation.provider, MarketObservation.provider_market_id, MarketObservation.side)))
    return list(s.scalars(q))


def line_of(o) -> float | None:
    """The equivalent half-point line: "N or more" (gte N) is over N - 0.5; "more than N" (gt N) is over N."""
    th, cmp_ = (o["threshold"], o["comparator"]) if isinstance(o, dict) else (o.threshold, o.comparator)
    if th is None:
        return None
    return th - 0.5 if cmp_ == "gte" else th


def obs_dict(o: MarketObservation) -> dict:
    return {"id": o.id, "provider": o.provider, "provider_label": PROVIDER_LABEL.get(o.provider, o.provider), "book": o.book,
            "provider_market_id": o.provider_market_id, "game_id": o.game_id, "player_id": o.player_id,
            "team_id": o.team_id, "opponent_team_id": o.opponent_team_id, "market": o.market, "stat": o.stat,
            "contract": o.contract, "side": o.side, "threshold": o.threshold, "comparator": o.comparator,
            "line": line_of(o),
            "price_american": o.price_american, "price_decimal": o.price_decimal, "price_format": o.price_format,
            "status": o.status, "rules_text": o.rules_text, "original_description": o.original_description,
            "source_updated_at": o.source_updated_at, "observed_at": o.observed_at, "change": o.change,
            "interpretation": o.interpretation, "interpretation_note": o.interpretation_note}
