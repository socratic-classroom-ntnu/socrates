"""Tests for HTTP conditional GET (ETag / 304) and reduced DB round-trips."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event

from app.classroom_app import create_app
from app.modules.identity_access.repositories import Account
from app.modules.platform import etag, storage, toggles
from app.modules.platform.env import env_str
from app.modules.platform.storage import engine, transaction


@pytest.fixture(autouse=True)
def _settings(monkeypatch):
    monkeypatch.setenv("CLASSROOM_COOKIE_SECURE", "false")
    monkeypatch.setenv("SOCRATES_ALLOWED_ORIGINS", "http://testserver")


@pytest.fixture
def client():
    storage.configure(env_str("CLASSROOM_TEST_DATABASE_URL", "sqlite://"), create=True)
    storage.Base.metadata.drop_all(storage.engine())
    storage.Base.metadata.create_all(storage.engine())
    with TestClient(create_app(background=False)) as test_client:
        yield test_client


def _register_and_verify(client: TestClient, username: str, *, role: str) -> str:
    reg = client.post(
        "/api/v2/auth/register",
        json={
            "username": username,
            "email": f"{username}@example.com",
            "password": "Password123!",
            "account_role": role,
        },
        headers={"Origin": "http://testserver"},
    )
    assert reg.status_code == 200, reg.text
    csrf = reg.json()["csrf_token"]
    account_id = reg.json()["id"]
    with transaction() as db:
        acc = db.get(Account, account_id)
        assert acc is not None
        acc.verified = True
    return csrf


def _count_queries(fn):
    queries: list[str] = []
    eng = engine()

    def _before(_conn, _cursor, statement, _params, _context, _executemany):
        queries.append(statement)

    event.listen(eng, "before_cursor_execute", _before)
    try:
        result = fn()
    finally:
        event.remove(eng, "before_cursor_execute", _before)
    return result, queries


def test_unauthenticated_auth_me_skips_database(client):
    response, queries = _count_queries(lambda: client.get("/api/v2/auth/me"))
    assert response.status_code == 401
    assert queries == []


def test_public_config_reads_toggles_in_single_query_and_supports_304(client):
    first, queries = _count_queries(lambda: client.get("/api/v2/public-config"))
    assert first.status_code == 200
    assert len(queries) == 1
    assert first.headers["cache-control"] == "private, no-cache"
    tag = first.headers["etag"]
    assert tag.startswith('W/"')

    second = client.get("/api/v2/public-config", headers={"If-None-Match": tag})
    assert second.status_code == 304
    assert second.content == b""
    assert second.headers["etag"] == tag
    assert second.headers["cache-control"] == "private, no-cache"
    assert second.headers["x-content-type-options"] == "nosniff"
    assert second.headers["referrer-policy"] == "same-origin"

    # Flip a toggle: ETag changes immediately and returns 200 with updated value.
    flipped = not first.json()["features"]["group_mode"]
    with transaction() as db:
        toggles.set_toggle(db, "group_mode", flipped, by="test-admin", now=1.0)
    third = client.get("/api/v2/public-config", headers={"If-None-Match": tag})
    assert third.status_code == 200
    assert third.json()["features"]["group_mode"] is flipped
    assert third.headers["etag"] != tag


def test_authenticated_identity_uses_single_join_query(client):
    csrf = _register_and_verify(client, "etag_teacher", role="teacher")
    created = client.post(
        "/api/v2/courses",
        json={"name": "Ethics", "teacher_name": "Prof"},
        headers={"Origin": "http://testserver", "X-CSRF-Token": csrf},
    )
    assert created.status_code == 201, created.text
    course_id = created.json()["id"]

    resp, queries = _count_queries(lambda: client.get(f"/api/v2/courses/{course_id}?role=teacher"))
    assert resp.status_code == 200
    assert any("JOIN accounts" in q for q in queries)
    count_queries = [q for q in queries if "count(*)" in q.lower()]
    assert len(count_queries) == 1


def test_practice_bank_etag_304_and_locale_change(client):
    csrf = _register_and_verify(client, "etag_student", role="student")

    first = client.get("/api/v2/solo/practice/bank")
    assert first.status_code == 200
    assert first.headers["cache-control"] == "private, no-cache"
    tag_zh = first.headers["etag"]
    assert len(first.json()) > 0

    hit = client.get("/api/v2/solo/practice/bank", headers={"If-None-Match": tag_zh})
    assert hit.status_code == 304
    assert hit.content == b""
    assert hit.headers["etag"] == tag_zh
    assert hit.headers["cache-control"] == "private, no-cache"

    # Switching locale changes ETag so browser never sees stale language.
    switched = client.put(
        "/api/v2/account/locale",
        json={"locale": "en"},
        headers={"Origin": "http://testserver", "X-CSRF-Token": csrf},
    )
    assert switched.status_code == 200, switched.text
    after = client.get("/api/v2/solo/practice/bank", headers={"If-None-Match": tag_zh})
    assert after.status_code == 200
    assert after.headers["etag"] != tag_zh


def test_courses_lists_skips_unused_summaries_for_student(client):
    _register_and_verify(client, "etag_only_student", role="student")
    first, queries = _count_queries(lambda: client.get("/api/v2/courses"))
    assert first.status_code == 200
    assert first.headers["cache-control"] == "private, no-cache"
    assert not any("FROM activities" in q for q in queries)

    tag = first.headers["etag"]
    hit = client.get("/api/v2/courses", headers={"If-None-Match": tag})
    assert hit.status_code == 304
    assert hit.content == b""


def test_etag_matches_rfc_weak_and_list():
    tag = etag.weak_etag(b'{"ok":true}')
    assert etag.matches(tag, tag)
    assert etag.matches(tag[2:], tag)
    assert etag.matches(f'W/"other", {tag}', tag)
    assert etag.matches("*", tag)
    assert not etag.matches('W/"other"', tag)
    assert not etag.matches(None, tag)


def test_idle_pre_ping_helper_skips_hot_connection_and_pings_stale(monkeypatch):
    now = [100.0]
    monkeypatch.setattr(storage.time, "monotonic", lambda: now[0])

    pings: list[float] = []

    def fake_ping(_conn):
        pings.append(now[0])
        return True

    eng = storage.create_engine("sqlite:///:memory:")
    eng.dialect.do_ping = fake_ping  # type: ignore[method-assign]
    storage._attach_idle_pre_ping(eng, idle_seconds=30.0)

    # Initial checkout + checkin (hot)
    with eng.connect():
        pass
    assert pings == []

    # Checkout 5s later (< 30s idle): no ping
    now[0] = 105.0
    with eng.connect():
        pass
    assert pings == []

    # Checkout 35s later (>= 30s idle): pings once and succeeds
    now[0] = 140.0
    with eng.connect():
        pass
    assert pings == [140.0]
    eng.dispose()
