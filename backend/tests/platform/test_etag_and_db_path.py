"""Tests for reduced DB round-trips and /solo/practice/bank ETag / 304."""

from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient
from pydantic import TypeAdapter
from sqlalchemy import event

from app.classroom_app import create_app
from app.modules.identity_access.repositories import Account
from app.modules.platform import etag, storage, toggles
from app.modules.platform.env import env_str
from app.modules.platform.storage import engine, transaction
from app.modules.solo_activity import practice
from app.modules.solo_activity.contracts import PracticeTopic

_TOPIC_LIST = TypeAdapter(list[PracticeTopic])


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


def test_public_config_reads_toggles_in_single_query_without_etag(client):
    first, queries = _count_queries(lambda: client.get("/api/v2/public-config"))
    assert first.status_code == 200
    assert len(queries) == 1
    assert "etag" not in first.headers
    assert "cache-control" not in first.headers

    flipped = not first.json()["features"]["group_mode"]
    with transaction() as db:
        toggles.set_toggle(db, "group_mode", flipped, by="test-admin", now=1.0)
    second = client.get("/api/v2/public-config")
    assert second.status_code == 200
    assert second.json()["features"]["group_mode"] is flipped


def test_authenticated_identity_uses_single_join_query_and_combined_counts(client):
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
    assert "etag" not in resp.headers
    assert "cache-control" not in resp.headers
    assert any("JOIN accounts" in q for q in queries)
    count_queries = [q for q in queries if "count(*)" in q.lower()]
    assert len(count_queries) == 1


def test_practice_bank_etag_304_and_locale_change(client):
    csrf = _register_and_verify(client, "etag_student", role="student")

    first = client.get("/api/v2/solo/practice/bank")
    assert first.status_code == 200
    assert first.headers["cache-control"] == "private, no-cache"
    tag_zh = first.headers["etag"]
    assert tag_zh.startswith('W/"')
    assert len(first.json()) > 0

    hit = client.get("/api/v2/solo/practice/bank", headers={"If-None-Match": tag_zh})
    assert hit.status_code == 304
    assert hit.content == b""
    assert hit.headers["etag"] == tag_zh
    assert hit.headers["cache-control"] == "private, no-cache"
    assert hit.headers["x-content-type-options"] == "nosniff"
    assert hit.headers["referrer-policy"] == "same-origin"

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


def test_practice_bank_preencoded_matches_schema_for_all_locales_and_guest(client):
    csrf = _register_and_verify(client, "bank_locales_student", role="student")

    for locale in ("zh-Hant", "zh-Hans", "en", "es"):
        upd = client.put(
            "/api/v2/account/locale",
            json={"locale": locale},
            headers={"Origin": "http://testserver", "X-CSRF-Token": csrf},
        )
        assert upd.status_code == 200, upd.text
        resp = client.get("/api/v2/solo/practice/bank")
        assert resp.status_code == 200
        # Validate pre-encoded bytes directly against PracticeTopic (replaces FastAPI response_model).
        validated = _TOPIC_LIST.validate_json(resp.content)
        expected = _TOPIC_LIST.dump_python(
            _TOPIC_LIST.validate_python(practice.bank_view(Account(username="u", locale=locale))),
            mode="json",
        )
        assert json.loads(resp.content) == expected
        assert _TOPIC_LIST.dump_python(validated, mode="json") == expected

    # Default (locale=None) pre-encoded bytes also match PracticeTopic and bank_view.
    raw_default, _ = practice.bank_payload(Account(username="u", locale=None))
    expected_default = _TOPIC_LIST.dump_python(
        _TOPIC_LIST.validate_python(practice.bank_view(Account(username="u", locale=None))),
        mode="json",
    )
    assert json.loads(raw_default) == expected_default
    assert (
        _TOPIC_LIST.dump_python(_TOPIC_LIST.validate_json(raw_default), mode="json")
        == expected_default
    )

    # Guest account: verify both 200 payload equivalence and 304 conditional hit.
    guest_client = TestClient(client.app)
    guest_join = guest_client.post(
        "/api/v2/auth/guest",
        json={"nickname": "Visitor", "locale": "en"},
        headers={"Origin": "http://testserver"},
    )
    assert guest_join.status_code == 200, guest_join.text
    guest_resp = guest_client.get("/api/v2/solo/practice/bank")
    assert guest_resp.status_code == 200
    guest_validated = _TOPIC_LIST.validate_json(guest_resp.content)
    guest_expected = _TOPIC_LIST.dump_python(
        _TOPIC_LIST.validate_python(
            practice.bank_view(Account(username="g", kind="guest", locale="en"))
        ),
        mode="json",
    )
    assert json.loads(guest_resp.content) == guest_expected
    assert _TOPIC_LIST.dump_python(guest_validated, mode="json") == guest_expected
    guest_304 = guest_client.get(
        "/api/v2/solo/practice/bank", headers={"If-None-Match": guest_resp.headers["etag"]}
    )
    assert guest_304.status_code == 304
    assert guest_304.content == b""


def test_courses_lists_skips_unused_summaries_for_student_without_etag(client):
    _register_and_verify(client, "etag_only_student", role="student")
    first, queries = _count_queries(lambda: client.get("/api/v2/courses"))
    assert first.status_code == 200
    assert "etag" not in first.headers
    assert "cache-control" not in first.headers
    assert not any("FROM activities" in q for q in queries)


def test_etag_matches_rfc_weak_and_list():
    tag = etag.weak_etag(b'{"ok":true}')
    assert etag.matches(tag, tag)
    assert etag.matches(tag[2:], tag)  # strong form matches weak
    assert etag.matches(f'W/"other", {tag}', tag)
    assert etag.matches("*", tag)
    assert not etag.matches('W/"other"', tag)
    assert not etag.matches(None, tag)
