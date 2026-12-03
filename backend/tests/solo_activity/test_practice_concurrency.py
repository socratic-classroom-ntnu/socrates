"""Concurrent private practice writes using real PostgreSQL row locks."""

import asyncio
import os
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event, get_ident

import pytest
from sqlalchemy import event, select, text
from sqlalchemy.engine import make_url

from app.modules.ai_providers import classroom_gateway
from app.modules.identity_access.repositories import Account
from app.modules.platform import storage
from app.modules.platform.errors import DomainError
from app.modules.solo_activity import practice, service
from app.modules.solo_activity.contracts import SendMessageBody
from app.modules.solo_activity.repositories import SoloMessage
from tests.solo_activity.conftest import TAIPEI_LATE
from tests.solo_activity.test_solo_attempts_api import NOT_MET
from tests.solo_activity.test_practice_api import (
    listing,
    start,
)


@pytest.fixture
def postgres_student(request, monkeypatch):
    url = os.getenv("CLASSROOM_TEST_DATABASE_URL")
    if not url or make_url(url).get_backend_name() != "postgresql":
        pytest.skip("requires the explicitly selected disposable PostgreSQL test database")
    classroom_url = make_url(url)
    test_url = make_url(os.environ["DATABASE_URL"])
    database = test_url.database or ""
    if not database.endswith("_test") or classroom_url not in (
        test_url,
        test_url.set(database=database.removesuffix("_test")),
    ):
        pytest.fail("classroom row-lock tests require the root fixture's isolated test database")
    # CI gives both fixtures the same base URL. Use the database the root fixture created,
    # rather than letting the classroom fixture clear the base database.
    monkeypatch.setenv("CLASSROOM_TEST_DATABASE_URL", os.environ["DATABASE_URL"])
    monkeypatch.setenv("SOCRATES_PRACTICE_DAILY_LIMIT", "1")
    request.getfixturevalue("at")
    client = request.getfixturevalue("client")
    return client, request.getfixturevalue("student")["id"]


def race(account_id, *operations):
    ready = Barrier(len(operations), timeout=5)

    def run(operation):
        try:
            with storage.transaction() as db:
                db.execute(text("SET LOCAL statement_timeout = '5s'"))
                account = db.get(Account, account_id)
                ready.wait()
                return operation(db, account)
        except DomainError as error:
            return error.code

    with ThreadPoolExecutor(max_workers=len(operations)) as executor:
        pending = [executor.submit(run, operation) for operation in operations]
        return [result.result(timeout=10) for result in pending]


def send(attempt_id):
    def operation(db, account):
        service.begin_action(
            db,
            account,
            attempt_id,
            "send_message",
            SendMessageBody(text="不能主動害人"),
            TAIPEI_LATE,
        )
        return "accepted"

    return operation


def test_two_blank_attempts_compete_for_the_last_quota(postgres_student):
    client, account_id = postgres_student
    first = start(client).json()["attempt_id"]
    second = start(client, "ship-of-theseus").json()["attempt_id"]
    assert sorted(race(account_id, send(first), send(second))) == [
        "PRACTICE_DAILY_LIMIT",
        "accepted",
    ]
    result = listing(client)
    assert result["quota"]["used_today"] == 1
    (dialogue,) = result["dialogues"]
    assert dialogue["attempt_id"] in (first, second)


def test_same_blank_attempt_can_only_use_one_quota(postgres_student):
    client, account_id = postgres_student
    attempt_id = start(client).json()["attempt_id"]
    assert sorted(race(account_id, send(attempt_id), send(attempt_id))) == [
        "SOLO_ACTION_UNAVAILABLE",
        "accepted",
    ]
    assert listing(client)["quota"]["used_today"] == 1


def test_two_parallel_starts_reuse_the_same_empty_attempt(postgres_student):
    client, account_id = postgres_student

    def open_topic(db, account):
        return practice.start_practice(db, account, "trolley", TAIPEI_LATE)

    first, second = race(account_id, open_topic, open_topic)
    assert first == second
    assert first["resumed"] is False
    assert listing(client)["quota"]["used_today"] == 0


@pytest.mark.parametrize("delete_first", [True, False])
def test_first_message_and_delete_follow_course_lock_order(postgres_student, delete_first):
    client, account_id = postgres_student
    attempt_id = start(client).json()["attempt_id"]
    acquired = Event()

    def remove(db, account):
        practice.delete_practice(db, account, attempt_id)
        return "deleted"

    def first(db, account):
        operation = remove if delete_first else send(attempt_id)
        result = operation(db, account)
        acquired.set()
        return result

    def second(db, account):
        assert acquired.wait(timeout=5)
        operation = send(attempt_id) if delete_first else remove
        return operation(db, account)

    result = race(account_id, first, second)
    after = listing(client)
    assert after["dialogues"] == []
    if delete_first:
        assert result == ["deleted", "SOLO_ATTEMPT_NOT_FOUND"]
        assert after["quota"]["used_today"] == 0
    else:
        assert result == ["accepted", "deleted"]
        assert after["quota"]["used_today"] == 1
    with storage.transaction() as db:
        kept = db.scalars(
            select(SoloMessage.text).where(
                SoloMessage.attempt_id == attempt_id, SoloMessage.role == "student"
            )
        ).all()
        assert kept == ([] if delete_first else ["不能主動害人"])


def test_tutor_completion_rechecks_deletion_after_waiting_for_course_lock(
    postgres_student, monkeypatch
):
    client, account_id = postgres_student
    attempt_id = start(client).json()["attempt_id"]
    with storage.transaction() as db:
        account = db.get(Account, account_id)
        prepared = service.begin_action(
            db,
            account,
            attempt_id,
            "send_message",
            SendMessageBody(text="不能主動害人"),
            TAIPEI_LATE,
        )

    provider_started, allow_reply, completion_lock = Event(), Event(), Event()
    completing_thread = None

    async def generate(_binding, _messages, _schema, _on_delta):
        nonlocal completing_thread
        completing_thread = get_ident()
        provider_started.set()
        assert await asyncio.to_thread(allow_reply.wait, 5)
        return NOT_MET, {}

    def observe(_conn, _cursor, statement, _parameters, _context, _executemany):
        if (
            get_ident() == completing_thread
            and "FROM courses" in statement
            and "FOR UPDATE" in statement
        ):
            completion_lock.set()

    monkeypatch.setattr(classroom_gateway, "generate", generate)
    engine = storage.engine()
    event.listen(engine, "before_cursor_execute", observe)
    try:
        with ThreadPoolExecutor(max_workers=1) as executor:
            completion = executor.submit(asyncio.run, service.finish_action(prepared))
            try:
                assert provider_started.wait(timeout=5)
                with storage.transaction() as db:
                    account = db.get(Account, account_id)
                    practice.delete_practice(db, account, attempt_id)
                    allow_reply.set()
                    assert completion_lock.wait(timeout=5)
            finally:
                allow_reply.set()
            with pytest.raises(DomainError, match="SOLO_ATTEMPT_NOT_FOUND"):
                completion.result(timeout=10)
    finally:
        event.remove(engine, "before_cursor_execute", observe)
    with storage.transaction() as db:
        assert db.execute(select(SoloMessage.role, SoloMessage.text)).all() == [
            ("student", "不能主動害人")
        ]
    assert listing(client)["quota"]["used_today"] == 1
