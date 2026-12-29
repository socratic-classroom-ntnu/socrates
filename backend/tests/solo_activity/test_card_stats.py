"""The teacher's activity list carries each open or ended activity's enrolled, started and done:
the same numbers as that activity's progress summary, in a fixed number of queries."""

from sqlalchemy import event, update

from app.modules.course_management import activities as activity_service
from app.modules.course_management.repositories import Activity, Course
from app.modules.platform import storage
from app.modules.solo_activity.repositories import SoloAttempt
from tests.course_management.conftest import client  # noqa: F401
from tests.course_management.conftest import switch
from tests.course_management.test_activities_api import act, create_activity
from tests.course_management.test_courses_api import create_course
from tests.solo_activity.test_solo_attempts_api import (
    join,
    ok,
    setup,
    start,
    start_and_answer,
)

KEYS = ("enrolled", "started", "done")


def cards(client, course_id, role="teacher"):  # noqa: F811
    items = ok(client.get(f"/api/v2/courses/{course_id}/activities?role={role}"))["items"]
    return {card["id"]: card for card in items}


def numbers(card):
    return tuple(card[key] for key in KEYS)


def summary(client, activity_id):  # noqa: F811
    found = ok(client.get(f"/api/v2/solo/activities/{activity_id}/progress"))["summary"]
    return numbers(found)


def set_state(attempt_id, state):
    with storage.transaction() as db:
        db.execute(update(SoloAttempt).where(SoloAttempt.id == attempt_id).values(state=state))


def test_list_numbers_equal_progress_summary(client, tutor):  # noqa: F811
    world = setup(client)
    activity_id, course_id = world["activity_id"], world["course"]["id"]
    done = start_and_answer(client, activity_id, tutor)
    set_state(done["id"], "talking_after_summary")
    join(client, world["course"], "talking")
    start_and_answer(client, activity_id, tutor)
    join(client, world["course"], "opened")
    opened = ok(start(client, activity_id))
    set_state(opened["id"], "completed")  # nothing said: not started, so not done either
    join(client, world["course"], "absent")

    switch(client, world["teacher"])
    assert (
        numbers(cards(client, course_id)[activity_id]) == (4, 2, 1) == summary(client, activity_id)
    )

    with storage.transaction() as db:
        db.execute(update(Activity).where(Activity.id == activity_id).values(ends_at=1.0))
    card = cards(client, course_id)[activity_id]
    assert (card["status"], numbers(card)) == ("ended", summary(client, activity_id))


def test_no_students_drafts_and_scheduled(client):  # noqa: F811
    world = setup(client)
    switch(client, world["teacher"])
    course_id = world["course"]["id"]
    draft = create_activity(client, course_id, title="草稿")
    scheduled = create_activity(
        client, course_id, title="排程", starts_at=4_000_000_000, ends_at=4_000_100_000
    )
    assert act(client, scheduled["id"], "publish").status_code == 200
    with storage.transaction() as db:
        db.execute(update(Activity).where(Activity.id == world["activity_id"]).values(ends_at=1.0))
    found = cards(client, course_id)
    for activity in (draft, scheduled):
        assert numbers(found[activity["id"]]) == (None, None, None)
    # One student is enrolled and has not begun.
    assert numbers(found[world["activity_id"]]) == (1, 0, 0)

    empty = create_course(client, name="沒有學生的課")
    open_one = create_activity(client, empty["id"], title="沒人")
    assert act(client, open_one["id"], "publish").status_code == 200
    assert numbers(cards(client, empty["id"])[open_one["id"]]) == (0, 0, 0)


def test_students_never_see_the_numbers(client):  # noqa: F811
    world = setup(client)
    card = cards(client, world["course"]["id"], role="student")[world["activity_id"]]
    assert not set(KEYS) & set(card)


def test_queries_do_not_grow_with_activities(client):  # noqa: F811
    world = setup(client)
    switch(client, world["teacher"])
    course_id = world["course"]["id"]

    def count() -> int:
        queries: list[str] = []

        def record(conn, cursor, statement, params, context, executemany):
            queries.append(statement)

        with storage.transaction() as db:
            course = db.get(Course, course_id)
            event.listen(storage.engine(), "before_cursor_execute", record)
            try:
                activity_service.teacher_cards(db, course, activity_service.now())
            finally:
                event.remove(storage.engine(), "before_cursor_execute", record)
        return len(queries)

    one = count()
    for index in range(5):
        created = create_activity(client, course_id, title=f"活動 {index}")
        assert act(client, created["id"], "publish").status_code == 200
    assert count() == one == 4
