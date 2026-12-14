"""Decoys that tell us someone is probing: fake paths, a fake login and a canary key.

Off unless CLASSROOM_DECEPTION is on, so local development and CI never see them. A visitor who
touches a decoy is logged and gets a signed cookie that makes the real API answer "slow down" for a
day; someone already signed in is only logged, because a classroom shares one address and a curious
student must not lock a class out.
"""

import json
import logging
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.modules.platform import deception

LOGGER = "socrates.deception"
ADMIN_LOGIN = "/api/admin/login"


@pytest.fixture(autouse=True)
def _settings(monkeypatch):
    monkeypatch.setenv("CLASSROOM_COOKIE_SECURE", "false")  # TestClient talks plain http
    monkeypatch.setenv("CLASSROOM_DECEPTION_SECRET", "test-secret")
    monkeypatch.setattr(deception, "SLOW_SECONDS", 0)


def build_app(monkeypatch, *, on: bool = True) -> FastAPI:
    monkeypatch.setenv("CLASSROOM_DECEPTION", "on" if on else "off")
    app = FastAPI()

    @app.get("/api/health")
    def health():
        return {"status": "ok"}

    @app.get("/api/v2/ping")
    def ping():
        return {"pong": True}

    deception.install_if_enabled(app)
    return app


def events(caplog) -> list[dict]:
    return [json.loads(r.getMessage()) for r in caplog.records if r.name == LOGGER]


def test_a_decoy_path_is_logged_and_hands_out_the_ban_cookie(monkeypatch, caplog):
    client = TestClient(build_app(monkeypatch))
    with caplog.at_level(logging.INFO, logger=LOGGER):
        response = client.get("/.env", headers={"user-agent": "zgrab/0.x"})
    assert response.status_code == 200
    assert deception.BAN_COOKIE in response.cookies
    [event] = events(caplog)
    assert event["event"] == "decoy_hit"
    assert event["path"] == "/.env"
    assert event["user_agent"] == "zgrab/0.x"
    assert event["logged_in"] is False


def test_the_fake_env_file_carries_the_canary_key(monkeypatch):
    client = TestClient(build_app(monkeypatch))
    assert deception.CANARY_KEY in client.get("/.env").text


def test_every_decoy_path_answers_and_none_is_a_real_route(monkeypatch):
    client = TestClient(build_app(monkeypatch))
    for path in deception.DECOY_PATHS:
        assert client.get(path).status_code == 200, path


def test_after_a_decoy_the_real_api_says_slow_down(monkeypatch, caplog):
    client = TestClient(build_app(monkeypatch))
    assert client.get("/api/v2/ping").status_code == 200
    client.get("/.env")
    caplog.clear()
    with caplog.at_level(logging.INFO, logger=LOGGER):
        response = client.get("/api/v2/ping")
    assert response.status_code == 429
    assert response.json() == {"detail": "稍候即可再次送出。"}
    assert [e["event"] for e in events(caplog)] == ["banned_request"]


def test_probes_and_health_checks_still_work_for_a_banned_cookie(monkeypatch):
    client = TestClient(build_app(monkeypatch))
    client.get("/.env")
    assert client.get("/api/health").status_code == 200


def test_someone_signed_in_is_logged_but_not_banned(monkeypatch, caplog):
    client = TestClient(build_app(monkeypatch))
    client.cookies.set("socrates_session", "some-session-token")
    with caplog.at_level(logging.INFO, logger=LOGGER):
        response = client.get("/.git/config")
    assert response.status_code == 200
    assert deception.BAN_COOKIE not in response.cookies
    assert events(caplog)[0]["logged_in"] is True
    assert client.get("/api/v2/ping").status_code == 200


def test_a_forged_or_expired_ban_cookie_is_not_honoured(monkeypatch):
    client = TestClient(build_app(monkeypatch))
    client.cookies.set(deception.BAN_COOKIE, "v1.9999999999.abc.deadbeef")
    assert client.get("/api/v2/ping").status_code == 200
    client.cookies.clear()
    expired = deception.make_ban_token(now=time.time() - 3 * 86400)
    client.cookies.set(deception.BAN_COOKIE, expired)
    assert client.get("/api/v2/ping").status_code == 200


def test_the_ban_is_for_a_day(monkeypatch):
    now = time.time()
    token = deception.make_ban_token(now=now)
    assert deception.ban_id(token, now=now + 23 * 3600) is not None
    assert deception.ban_id(token, now=now + 25 * 3600) is None


def test_using_the_canary_key_is_logged_and_banned(monkeypatch, caplog):
    client = TestClient(build_app(monkeypatch))
    with caplog.at_level(logging.INFO, logger=LOGGER):
        response = client.get(
            "/api/v2/ping", headers={"authorization": "Bearer " + deception.CANARY_KEY}
        )
    assert response.status_code == 401
    assert deception.BAN_COOKIE in response.cookies
    assert events(caplog)[0]["event"] == "canary_used"


def test_the_fake_admin_login_fails_and_logs_the_name_but_never_the_password(monkeypatch, caplog):
    client = TestClient(build_app(monkeypatch))
    with caplog.at_level(logging.INFO, logger=LOGGER):
        response = client.post(ADMIN_LOGIN, json={"username": "root", "password": "hunter2"})
    assert response.status_code == 401
    [event] = events(caplog)
    assert event["username"] == "root"
    assert "hunter2" not in json.dumps(event)


def test_the_fake_login_survives_a_body_that_is_not_json(monkeypatch):
    client = TestClient(build_app(monkeypatch))
    assert client.post(ADMIN_LOGIN, content=b"\xff\xfe not json").status_code == 401


def test_nothing_is_there_when_the_switch_is_off(monkeypatch, caplog):
    client = TestClient(build_app(monkeypatch, on=False))
    with caplog.at_level(logging.INFO, logger=LOGGER):
        assert client.get("/.env").status_code == 404
        assert client.get("/api/v2/ping").status_code == 200
    assert events(caplog) == []


def test_the_switch_is_off_by_default(monkeypatch):
    monkeypatch.delenv("CLASSROOM_DECEPTION", raising=False)
    assert deception.enabled() is False
