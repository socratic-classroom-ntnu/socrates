"""Decoys that tell us someone is probing: fake paths, a fake login and a canary key.

Off until an admin turns the 後台 switch「探測誘餌」on, and inert while the deployment has no
CLASSROOM_DECEPTION_SECRET. A visitor who touches a decoy is logged and gets a signed cookie that
makes the real API answer "slow down" for a day; someone already signed in is only logged, because
a classroom shares one address and a curious student must not lock a class out. Turning the switch
off lifts every ban at once.
"""

import json
import logging
import time

import pytest
from fastapi.testclient import TestClient

from app.classroom_app import create_app
from app.modules.platform import deception, storage
from app.modules.platform.env import env_str
from app.modules.platform.toggles import set_toggle

LOGGER = "socrates.deception"
ADMIN_LOGIN = "/api/admin/login"
REAL_API = "/api/v2/public-config"


@pytest.fixture(autouse=True)
def _settings(monkeypatch):
    monkeypatch.setenv("CLASSROOM_COOKIE_SECURE", "false")  # TestClient talks plain http
    monkeypatch.setenv("SOCRATES_ALLOWED_ORIGINS", "http://testserver")
    monkeypatch.setenv("CLASSROOM_DECEPTION_SECRET", "test-secret")
    monkeypatch.setattr(deception, "SLOW_SECONDS", 0)


@pytest.fixture
def client():
    storage.configure(env_str("CLASSROOM_TEST_DATABASE_URL", "sqlite://"), create=True)
    storage.Base.metadata.drop_all(storage.engine())
    storage.Base.metadata.create_all(storage.engine())
    with TestClient(create_app(background=False)) as test_client:
        yield test_client


def switch(enabled: bool) -> None:
    with storage.transaction() as db:
        set_toggle(db, deception.TOGGLE, enabled, "admin-id", time.time())


@pytest.fixture
def on(client):
    switch(True)
    return client


def events(caplog) -> list[dict]:
    return [json.loads(r.getMessage()) for r in caplog.records if r.name == LOGGER]


def test_a_decoy_path_is_logged_and_hands_out_the_ban_cookie(on, caplog):
    with caplog.at_level(logging.INFO, logger=LOGGER):
        response = on.get("/.env", headers={"user-agent": "zgrab/0.x"})
    assert response.status_code == 200
    assert deception.BAN_COOKIE in response.cookies
    [event] = events(caplog)
    assert event["event"] == "decoy_hit"
    assert event["path"] == "/.env"
    assert event["user_agent"] == "zgrab/0.x"
    assert event["logged_in"] is False


def test_a_malformed_host_does_not_get_past_the_decoys(on):
    """Older Starlette rebuilt request.url from the Host, so `x?` hid the path from the decoys."""
    response = on.get("/.env", headers={"host": "x?"})
    assert response.status_code == 200
    assert deception.BAN_COOKIE in response.headers["set-cookie"]


def test_a_decoy_keeps_the_security_headers(on):
    assert on.get("/.env").headers["x-content-type-options"] == "nosniff"


def test_the_fake_env_file_carries_the_canary_key(on):
    assert deception.CANARY_KEY in on.get("/.env").text


def test_every_decoy_path_answers_and_none_is_a_real_route(client):
    for path in deception.DECOY_PATHS:
        assert client.get(path).status_code == 404, path
    switch(True)
    for path in deception.DECOY_PATHS:
        assert client.get(path).status_code == 200, path


def test_after_a_decoy_the_real_api_says_slow_down(on, caplog):
    assert on.get(REAL_API).status_code == 200
    on.get("/.env")
    caplog.clear()
    with caplog.at_level(logging.INFO, logger=LOGGER):
        response = on.get(REAL_API)
    assert response.status_code == 429
    assert response.json() == {"detail": "稍候即可再次送出。"}
    assert [e["event"] for e in events(caplog)] == ["banned_request"]


def test_probes_and_health_checks_still_work_for_a_banned_cookie(on):
    on.get("/.env")
    assert on.get("/api/v2/readiness").status_code == 200


def test_someone_signed_in_is_logged_but_not_banned(on, caplog):
    on.cookies.set("socrates_session", "some-session-token")
    with caplog.at_level(logging.INFO, logger=LOGGER):
        response = on.get("/.git/config")
    assert response.status_code == 200
    assert deception.BAN_COOKIE not in response.cookies
    assert events(caplog)[0]["logged_in"] is True
    assert on.get(REAL_API).status_code == 200


def test_a_forged_or_expired_ban_cookie_is_not_honoured(on):
    on.cookies.set(deception.BAN_COOKIE, "v1.9999999999.abc.deadbeef")
    assert on.get(REAL_API).status_code == 200
    on.cookies.clear()
    expired = deception.make_ban_token(now=time.time() - 3 * 86400)
    on.cookies.set(deception.BAN_COOKIE, expired)
    assert on.get(REAL_API).status_code == 200


def test_a_ban_cookie_that_is_not_ascii_is_ignored_not_an_error(client):
    """A tampered cookie (the header is latin-1) must not turn a real request into a 500, whether
    the switch is on or off."""
    tampered = {"cookie": b"_cl_b=v1.9999999999.abc.\xe9"}
    assert client.get(REAL_API, headers=tampered).status_code == 200
    switch(True)
    assert client.get(REAL_API, headers=tampered).status_code == 200


def test_the_ban_is_for_a_day():
    now = time.time()
    token = deception.make_ban_token(now=now)
    assert deception.ban_id(token, now=now + 23 * 3600) is not None
    assert deception.ban_id(token, now=now + 25 * 3600) is None


def test_using_the_canary_key_is_logged_and_banned(on, caplog):
    with caplog.at_level(logging.INFO, logger=LOGGER):
        response = on.get(REAL_API, headers={"authorization": "Bearer " + deception.CANARY_KEY})
    assert response.status_code == 401
    assert deception.BAN_COOKIE in response.cookies
    assert events(caplog)[0]["event"] == "canary_used"


def test_the_fake_admin_login_fails_and_logs_the_name_but_never_the_password(on, caplog):
    with caplog.at_level(logging.INFO, logger=LOGGER):
        response = on.post(ADMIN_LOGIN, json={"username": "root", "password": "hunter2"})
    assert response.status_code == 401
    [event] = events(caplog)
    assert event["username"] == "root"
    assert "hunter2" not in json.dumps(event)


def test_the_fake_login_survives_a_body_that_is_not_json(on):
    assert on.post(ADMIN_LOGIN, content=b"\xff\xfe not json").status_code == 401


# The 後台 switch


def test_the_switch_is_off_by_default_and_then_nothing_is_there(client, caplog):
    client.cookies.set(deception.BAN_COOKIE, deception.make_ban_token())
    with caplog.at_level(logging.INFO, logger=LOGGER):
        assert client.get("/.env").status_code == 404
        assert client.post(ADMIN_LOGIN, json={"username": "root"}).status_code == 404
        assert client.get(REAL_API).status_code == 200
        canary = {"authorization": "Bearer " + deception.CANARY_KEY}
        assert client.get(REAL_API, headers=canary).status_code == 200
    assert events(caplog) == []


def test_turning_the_switch_off_lifts_every_ban_until_it_is_on_again(on):
    on.get("/.env")
    assert on.get(REAL_API).status_code == 429
    switch(False)
    assert on.get(REAL_API).status_code == 200
    # Decided: a cookie still within its day holds again once the switch is back on.
    switch(True)
    assert on.get(REAL_API).status_code == 429


def test_without_the_deployment_secret_the_switch_does_nothing(on, monkeypatch, caplog):
    monkeypatch.delenv("CLASSROOM_DECEPTION_SECRET")
    with caplog.at_level(logging.INFO, logger=LOGGER):
        response = on.get("/.env")
    assert response.status_code == 404
    assert deception.BAN_COOKIE not in response.cookies
    assert events(caplog) == []


def test_an_ordinary_request_never_reads_the_switch(on, monkeypatch):
    def unexpected() -> bool:
        raise AssertionError("an ordinary request read the switch")

    monkeypatch.setattr(deception, "_active", unexpected)
    assert on.get(REAL_API).status_code == 200
    assert on.post("/api/v2/auth/login", json={"login": "x", "password": "y"}).status_code != 429


def test_a_switch_that_cannot_be_read_counts_as_off(on, monkeypatch):
    def broken(db, key):
        raise RuntimeError("database is down")

    monkeypatch.setattr(deception, "toggle_enabled", broken)
    assert on.get("/.env").status_code == 404


def test_the_public_config_does_not_tell_whether_the_decoys_are_on(on):
    assert "deception" not in on.get(REAL_API).text
