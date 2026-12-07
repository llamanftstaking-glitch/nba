"""Owner-entered Odds API key (D-045): stored encrypted, verified before saving, never returned or logged."""
import json

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, text

from gizer import credentials as CR
from gizer import db as gdb
from gizer.security import _ph

KEY = "test" * 6  # placeholder, not a real key


@pytest.fixture(scope="module")
def app(db):
    with gdb.session_scope() as s:
        s.add(gdb.User(email="owner@test.local", password_hash=_ph.hash("correct horse battery"), role="owner"))
        s.add(gdb.User(email="viewer@test.local", password_hash=_ph.hash("viewer password 123"), role="viewer"))
    from gizer.api import app as a
    return a


def login(app, email="owner@test.local", pw="correct horse battery"):
    c = TestClient(app)
    r = c.post("/api/v1/auth/login", json={"email": email, "password": pw})
    assert r.status_code == 200, r.text
    c.headers["X-CSRF-Token"] = r.json()["csrf"]
    return c


@pytest.fixture(autouse=True)
def no_network_and_no_env(monkeypatch):
    from gizer.config import get_settings
    monkeypatch.setattr(get_settings(), "odds_api_key", "")
    calls = []
    monkeypatch.setattr(CR, "verify_odds_api_key", lambda k, client=None: (calls.append(k) or (k == KEY), "checked"))
    CR.clear_cache()
    yield calls
    CR.clear_cache()


def _everything_readable(c):
    """Every place the key could leak to a person: API responses, the stored row, the audit log."""
    blobs = [c.get("/api/v1/settings/providers/odds-api").text, c.get("/api/v1/settings").text]
    with gdb.session_scope() as s:
        blobs.append(json.dumps(gdb.get_setting(s, CR.SETTING_KEY)))
        blobs += [json.dumps(r.detail) + r.action for r in s.scalars(select(gdb.AuditLog))]
    return "\n".join(blobs)


def test_save_verify_encrypt_and_never_return(app, no_network_and_no_env):
    c = login(app)
    assert c.get("/api/v1/settings/providers/odds-api").json()["configured"] is False
    r = c.post("/api/v1/settings/providers/odds-api", json={"api_key": f"  {KEY}  "})
    assert r.status_code == 200 and r.json()["configured"] is True and r.json()["source"] == "settings"
    assert no_network_and_no_env == [KEY]                     # verified (stubbed) before saving
    assert KEY not in r.text and KEY not in _everything_readable(c)
    with gdb.session_scope() as s:
        row = gdb.get_setting(s, CR.SETTING_KEY)
    assert row["ct"] and KEY not in row["ct"] and row["set_by"] == "owner@test.local"
    assert CR.odds_api_key() == KEY and CR.odds_api_configured()
    from gizer.providers import OddsApiProvider
    assert OddsApiProvider().auth_params() == {"apiKey": KEY}  # the provider uses it server-side only
    assert c.get("/api/v1/settings").json()["providers_configured"]["oddsapi"] is True


def test_bad_or_rejected_keys_save_nothing(app):
    c = login(app)
    c.post("/api/v1/settings/providers/odds-api/delete")
    r = c.post("/api/v1/settings/providers/odds-api", json={"api_key": "no spaces allowed here!"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_key"
    r = c.post("/api/v1/settings/providers/odds-api", json={"api_key": "zzzzzzzzzzzzzzzzzzzzzzzz"})  # verifier says no
    assert r.status_code == 422 and "zzzzzzzzzzzzzzzzzzzzzzzz" not in r.text
    assert c.get("/api/v1/settings/providers/odds-api").json()["configured"] is False


def test_owner_only_and_csrf(app):
    assert TestClient(app).get("/api/v1/settings/providers/odds-api").status_code == 401
    v = login(app, "viewer@test.local", "viewer password 123")
    assert v.get("/api/v1/settings/providers/odds-api").status_code == 403
    assert v.post("/api/v1/settings/providers/odds-api", json={"api_key": KEY}).status_code == 403
    c = login(app)
    del c.headers["X-CSRF-Token"]
    assert c.post("/api/v1/settings/providers/odds-api", json={"api_key": KEY}).status_code == 403


def test_environment_wins_and_delete(app, monkeypatch):
    c = login(app)
    assert c.post("/api/v1/settings/providers/odds-api", json={"api_key": KEY}).status_code == 200
    from gizer.config import get_settings
    monkeypatch.setattr(get_settings(), "odds_api_key", "envKEY000000000000000000")
    CR.clear_cache()
    st = c.get("/api/v1/settings/providers/odds-api").json()
    assert st["source"] == "environment" and CR.odds_api_key() == "envKEY000000000000000000"
    assert "envKEY" not in json.dumps(st)
    monkeypatch.setattr(get_settings(), "odds_api_key", "")
    r = c.post("/api/v1/settings/providers/odds-api/delete")
    assert r.status_code == 200 and r.json()["configured"] is False and CR.odds_api_key() == ""
    with gdb.session_scope() as s:
        acts = [a for (a,) in s.execute(text("select action from audit_log where action like 'odds_api_key%' order by id"))]
    assert "odds_api_key_saved" in acts and "odds_api_key_removed" in acts and "odds_api_key_rejected" in acts


def test_unreadable_ciphertext_is_treated_as_not_configured(app):
    with gdb.session_scope() as s:
        gdb.set_setting(s, CR.SETTING_KEY, {"ct": "not-a-valid-token", "set_at": "x", "set_by": "x"})
    CR.clear_cache()
    assert CR.odds_api_key() == "" and CR.status()["configured"] is False and CR.status()["stored_readable"] is False


def test_jarvis_tools_cannot_reach_credentials():
    import inspect

    from gizer import jarvis_tools
    assert "credentials" not in inspect.getsource(jarvis_tools)
