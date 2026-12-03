"""Concurrent private practice writes using real PostgreSQL row locks."""

import os
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event

import pytest
from sqlalchemy import select, text
from sqlalchemy.engine import make_url

from app.modules.identity_access.repositories import Account
from app.modules.platform import storage
from app.modules.platform.errors import DomainError
from app.modules.solo_activity import practice, service
from app.modules.solo_activity.contracts import SendMessageBody
from app.modules.solo_activity.repositories import SoloMessage
from tests.solo_activity.conftest import TAIPEI_LATE
from tests.solo_activity.test_practice_api import (
    listing,
    start,
)


@pytest.fixture
def postgres_student(request, monkeypatch):
    url = os.getenv("CLASSROOM_TEST_DATABASE_URL")
    if not url or make_url(url).get_backend_name() != "postgresql":
        pytest.skip("requires the explicitly selected disposable PostgreSQL test database")
    if make_url(url) != make_url(os.environ["DATABASE_URL"]):
        pytest.fail("classroom row-lock tests require the root fixture's isolated test database")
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
