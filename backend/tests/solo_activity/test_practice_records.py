"""Private practice lists and quota derive from the first student message."""

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from app.modules.course_management import practice as course_practice
from app.modules.course_management.repositories import Activity
from app.modules.platform import storage
from app.modules.solo_activity.repositories import SoloMessage
from tests.solo_activity.test_practice_api import (
    listing,
    record_message,
    start,
)
from tests.solo_activity.test_solo_attempts_api import setup, start as start_course_attempt


def test_opening_without_student_message_is_not_listed_or_counted(client, student, at):
    opened = start(client).json()
    result = listing(client)
    assert result["dialogues"] == []
    assert result["quota"]["used_today"] == 0
    assert client.get(f"/api/v2/solo/attempts/{opened['attempt_id']}").status_code == 200


def test_first_student_time_ignores_tutor_and_later_messages(client, student, at):
    opened = start(client).json()
    first = at["now"] + 30
    record_message(opened["attempt_id"], first - 10, role="tutor")
    record_message(opened["attempt_id"], first)
    record_message(opened["attempt_id"], first + 10)
    result = listing(client)
    assert result["quota"]["used_today"] == 1
    (row,) = result["dialogues"]
    assert (row["attempt_id"], row["created_at"]) == (opened["attempt_id"], first)


def test_deleted_started_practice_still_counts(client, student, at):
    opened = start(client).json()
    record_message(opened["attempt_id"], at["now"])
    with storage.transaction() as db:
        db.get(Activity, opened["activity_id"]).deleted = True
    result = listing(client)
    assert result["dialogues"] == []
    assert result["quota"]["used_today"] == 1
    with storage.transaction() as db:
        assert (
            db.query(SoloMessage).filter_by(attempt_id=opened["attempt_id"], role="student").count()
            == 1
        )


def test_course_answers_do_not_count_as_practice(client):
    course = setup(client, ai=False)
    response = start_course_attempt(client, course["activity_id"])
    assert response.status_code == 200, response.text
    attempt_id = response.json()["id"]
    record_message(attempt_id, datetime.now().timestamp())
    result = listing(client)
    assert result["dialogues"] == []
    assert result["quota"]["used_today"] == 0


def test_usage_uses_first_student_day_not_activity_creation(client, student, at):
    zone = ZoneInfo("Asia/Taipei")
    at["now"] = datetime(2026, 12, 3, 23, tzinfo=zone).timestamp()
    opened = start(client).json()
    first = datetime(2026, 12, 4, 0, 30, tzinfo=zone).timestamp()
    record_message(opened["attempt_id"], first)
    assert listing(client)["quota"]["used_today"] == 0
    at["now"] = first
    assert listing(client)["quota"]["used_today"] == 1


@pytest.mark.parametrize(("month", "day", "hours"), [(3, 8, 23), (11, 1, 25)])
def test_local_day_bounds_across_dst(monkeypatch, month, day, hours):
    monkeypatch.setenv("SOCRATES_PRACTICE_TIMEZONE", "America/New_York")
    zone = ZoneInfo("America/New_York")
    noon = datetime(2026, month, day, 12, tzinfo=zone).timestamp()
    start_at, end_at = course_practice.day_bounds(noon)
    assert start_at == datetime(2026, month, day, tzinfo=zone).timestamp()
    assert end_at == datetime(2026, month, day + 1, tzinfo=zone).timestamp()
    assert end_at - start_at == hours * 3600


def test_list_created_at_is_first_student_time(client, student, at):
    opened = start(client).json()
    first = at["now"] + 60
    record_message(opened["attempt_id"], first)
    (row,) = listing(client)["dialogues"]
    assert row["created_at"] == first
