"""A student's activity cards say whether they have begun or finished each activity, so the page
does not offer to start what is already under way."""

import pytest
from sqlalchemy import update

from app.modules.platform import storage
from app.modules.solo_activity.repositories import SoloAttempt
from tests.course_management.conftest import client  # noqa: F401
from tests.course_management.conftest import switch
from tests.solo_activity.test_solo_attempts_api import join, ok, setup, start


def progress_shown(client, world):  # noqa: F811 — the pytest fixture
    course_id, activity_id = world["course"]["id"], world["activity_id"]
    highlight = ok(client.get("/api/v2/courses"))["learning"][0]["highlight"]
    cards = ok(client.get(f"/api/v2/courses/{course_id}/activities?role=student"))["items"]
    preview = ok(client.get(f"/api/v2/activities/{activity_id}/join-preview"))
    return [highlight["progress"], cards[0]["progress"], preview["progress"]]


@pytest.mark.parametrize(
    ("state", "expected"),
    [
        ("in_dialogue", "in_progress"),
        ("reflecting", "in_progress"),
        ("completed", "completed"),
        ("talking_after_summary", "completed"),
    ],
)
def test_cards_follow_the_students_own_attempt(client, state, expected):  # noqa: F811
    world = setup(client)
    assert progress_shown(client, world) == ["not_started"] * 3

    ok(start(client, world["activity_id"]))
    with storage.transaction() as db:
        db.execute(update(SoloAttempt).values(state=state))
    assert progress_shown(client, world) == [expected] * 3

    # Someone else's attempt says nothing about this student.
    join(client, world["course"], "another")
    assert progress_shown(client, world) == ["not_started"] * 3
    switch(client, world["student"])
    assert progress_shown(client, world) == [expected] * 3
