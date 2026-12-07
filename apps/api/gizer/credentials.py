"""Owner-entered provider credentials (owner decision D-045).

The Odds API key can come from the server environment (GIZER_ODDS_API_KEY, as before) or be entered once by the
owner in Settings. An entered key is stored encrypted (Fernet: AES-128-CBC + HMAC-SHA256) in the `settings` table.
The encryption key is derived (HKDF-SHA256) from a server-side secret that is not stored in the database: the
database connection string in the server's environment. A database dump alone therefore does not reveal the key.

Rules enforced here and tested:
* the key is never returned by any API, never logged, never written to the audit log, never given to JARVIS tools;
* status shows only whether a key is configured, where it came from and when it was set;
* the environment variable, when set, wins (the owner's existing server configuration is never overridden).
"""
from __future__ import annotations

import base64
import re
import time

import httpx
from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from .config import get_settings
from .db import get_setting, session_scope, set_setting, utcnow

SETTING_KEY = "cred.odds_api"
KEY_RE = re.compile(r"^[A-Za-z0-9_-]{16,80}$")
_CACHE: dict = {"at": 0.0, "value": None}
CACHE_SECONDS = 30


class CredentialError(ValueError):
    pass


def _fernet() -> Fernet:
    secret = get_settings().database_url.encode()
    raw = HKDF(algorithm=hashes.SHA256(), length=32, salt=b"gizer-nba/provider-credentials/v1",
               info=b"odds_api").derive(secret)
    return Fernet(base64.urlsafe_b64encode(raw))


def _stored(s) -> dict | None:
    v = get_setting(s, SETTING_KEY)
    return v if isinstance(v, dict) and v.get("ct") else None


def odds_api_key() -> str:
    """The key to use for The Odds API: environment first, else the owner-entered one. Empty when neither exists."""
    env = (get_settings().odds_api_key or "").strip()
    if env:
        return env
    now = time.monotonic()
    if now - _CACHE["at"] < CACHE_SECONDS and _CACHE["value"] is not None:
        return _CACHE["value"]
    value = ""
    try:
        with session_scope() as s:
            row = _stored(s)
        if row:
            value = _fernet().decrypt(row["ct"].encode()).decode()
    except (InvalidToken, ValueError):
        value = ""   # undecryptable (for example the database password changed): treated as not configured
    except Exception:
        value = ""
    _CACHE.update(at=now, value=value)
    return value


def odds_api_configured() -> bool:
    return bool(odds_api_key())


def clear_cache() -> None:
    _CACHE.update(at=0.0, value=None)


def status() -> dict:
    env = bool((get_settings().odds_api_key or "").strip())
    with session_scope() as s:
        row = _stored(s)
    readable = False
    if row:
        try:
            _fernet().decrypt(row["ct"].encode())
            readable = True
        except (InvalidToken, ValueError):
            readable = False
    source = "environment" if env else ("settings" if row and readable else None)
    return {"provider": "oddsapi", "configured": bool(source), "source": source,
            "stored_in_settings": bool(row), "stored_readable": readable if row else None,
            "set_at": row.get("set_at") if row else None, "set_by": row.get("set_by") if row else None,
            "verified_at": row.get("verified_at") if row else None,
            "monthly_quota": get_settings().odds_api_monthly_quota,
            "note": ("The key is stored encrypted on the server and is never shown again. "
                     "A key in the server environment takes precedence.")}


def verify_odds_api_key(key: str, client: httpx.Client | None = None) -> tuple[bool, str]:
    """Check the key with The Odds API's /v4/sports endpoint, which the provider documents as costing no credits.
    The key is sent only to api.the-odds-api.com and never appears in the returned message."""
    c = client or httpx.Client(timeout=15.0, headers={"User-Agent": get_settings().user_agent})
    try:
        r = c.get("https://api.the-odds-api.com/v4/sports", params={"apiKey": key})
    except httpx.HTTPError as e:
        return False, f"Could not reach The Odds API ({type(e).__name__}). Nothing was saved."
    if r.status_code == 200:
        return True, "The Odds API accepted the key."
    if r.status_code in (401, 403):
        return False, "The Odds API rejected this key. Check it was copied completely. Nothing was saved."
    if r.status_code == 429:
        return False, "The Odds API is rate-limiting requests right now. Try again in a minute. Nothing was saved."
    return False, f"The Odds API answered HTTP {r.status_code}. Nothing was saved."


def save_odds_api_key(key: str, by: str, verify=None) -> dict:
    key = (key or "").strip()
    if not KEY_RE.match(key):
        raise CredentialError("That does not look like an Odds API key (letters and digits, 16 to 80 characters).")
    ok, msg = (verify or globals()["verify_odds_api_key"])(key)
    if not ok:
        raise CredentialError(msg)
    token = _fernet().encrypt(key.encode()).decode()
    with session_scope() as s:
        set_setting(s, SETTING_KEY, {"ct": token, "set_at": utcnow().isoformat(), "set_by": by,
                                     "verified_at": utcnow().isoformat()})
    clear_cache()
    return {**status(), "message": msg + " Saved."}


def delete_odds_api_key() -> dict:
    with session_scope() as s:
        set_setting(s, SETTING_KEY, {})
    clear_cache()
    return {**status(), "message": "The stored key was removed."}
