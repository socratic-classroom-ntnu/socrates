import threading
import time

import pytest
from sqlalchemy import event, func, select
from sqlalchemy.engine import make_url

from app.modules.course_management.contracts import ActivityDraft
from app.modules.course_management.repositories import (
    Activity,
    ActivityRevision,
    Course,
    Enrollment,
)
from app.modules.course_management import activities as activity_service
from app.modules.platform.env import env_str
from app.modules.platform.errors import DomainError
from app.modules.platform import storage as storage
from tests.course_management.conftest import switch, user
from tests.course_management.test_courses_api import create_course

TEST_DIALECT = make_url(env_str("CLASSROOM_TEST_DATABASE_URL", "sqlite://")).get_backend_name()


def draft(**overrides):
    body = {
        "title": "第三週倫理討論",
        "scenario": "一輛失控的電車正駛向五名工人，你站在拉桿旁。",
        "ends_at": time.time() + 3600,
    }
    body.update(overrides)
    return body


def teacher_with_course(client):
    teacher = user(client, "owner", account_role="teacher")
    course = create_course(client)
    return teacher, course


def create_activity(client, course_id, **overrides):
    response = client.post(f"/api/v2/courses/{course_id}/activities", json=draft(**overrides))
    assert response.status_code == 201, response.text
    return response.json()


def act(client, activity_id, action):
    return client.post(f"/api/v2/activities/{activity_id}/{action}")


def count(model):
    with storage.transaction() as db:
        return db.scalar(select(func.count()).select_from(model))


def student_items(client, course_id):
    response = client.get(f"/api/v2/courses/{course_id}/activities")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["role"] == "student"
    return body["items"]


def enrolled_student(client, course, name="student"):
    account = user(client, name)
    assert (
        client.post(
            "/api/v2/courses/join", json={"code": course["code"], "display_name": "學生"}
        ).status_code
        == 200
    )
    return account


def test_draft_hidden_from_students(client):
    teacher, course = teacher_with_course(client)
    create_activity(client, course["id"])
    enrolled_student(client, course)

    assert student_items(client, course["id"]) == []


@pytest.mark.parametrize(
    "broken",
    [
        {"title": ""},
        {"title": "字" * 41},  # Chinese: 40
        {"title": "x" * 101},  # anything else: 100
        {"scenario": ""},
        {"scenario": None},
        {"scenario": "字" * 301},  # Chinese: 300
        {"scenario": "x" * 1501},  # anything else: 1500
        {"ends_at": None},
        {"questions": [{"id": "q1", "title": "多題", "scenario": "x", "options": []}]},
        {"topic_direction": "已移除的欄位"},
    ],
)
def test_save_requires_complete_activity(client, broken):
    teacher, course = teacher_with_course(client)
    saved = create_activity(client, course["id"])

    created = client.post(f"/api/v2/courses/{course['id']}/activities", json=draft(**broken))
    updated = client.put(f"/api/v2/activities/{saved['id']}", json=draft(**broken))

    assert created.status_code == updated.status_code == 422
    assert count(Activity) == 1
    assert client.get(f"/api/v2/activities/{saved['id']}").json()["draft"] == saved["draft"]
    assert count(ActivityRevision) == 0


def test_saved_draft_roundtrip(client):
    teacher, course = teacher_with_course(client)
    body = draft()

    created = client.post(f"/api/v2/courses/{course['id']}/activities", json=body).json()
    fetched = client.get(f"/api/v2/activities/{created['id']}").json()

    assert created["status"] == "draft"
    assert created["revision"] is None
    assert created["available_actions"] == ["update", "publish", "copy", "delete"]
    assert fetched["draft"] == {**body, "starts_at": None}


def test_publish_immediately_opens(client):
    teacher, course = teacher_with_course(client)
    activity = create_activity(client, course["id"])

    before = time.time()
    published = act(client, activity["id"], "publish")
    after = time.time()

    assert published.status_code == 200, published.text
    assert published.json()["status"] == "open"
    assert published.json()["revision"] == 1
    assert before <= published.json()["starts_at"] <= after


@pytest.mark.parametrize(
    "window",
    [
        {"starts_at": time.time() + 7200, "ends_at": time.time() + 3600},
        {"ends_at": time.time() - 60},
    ],
)
def test_publish_rejects_bad_window(client, window):
    teacher, course = teacher_with_course(client)
    activity = create_activity(client, course["id"], **window)

    response = act(client, activity["id"], "publish")

    assert response.status_code == 422
    assert response.json() == {"detail": "ACTIVITY_TIME_INVALID"}
    assert client.get(f"/api/v2/activities/{activity['id']}").json()["revision"] is None
    assert count(ActivityRevision) == 0


def test_republish_before_lock_creates_revision_2(client):
    teacher, course = teacher_with_course(client)
    activity = create_activity(client, course["id"])
    act(client, activity["id"], "publish")

    client.put(f"/api/v2/activities/{activity['id']}", json=draft(title="改過的標題"))
    republished = act(client, activity["id"], "publish")

    assert republished.status_code == 200
    assert republished.json()["revision"] == 2
    assert count(ActivityRevision) == 2


def test_scheduled_update_can_republish_revision_2(client):
    teacher, course = teacher_with_course(client)
    activity = create_activity(client, course["id"], starts_at=time.time() + 600)
    scheduled = act(client, activity["id"], "publish").json()
    assert scheduled["status"] == "scheduled"

    updated = client.put(
        f"/api/v2/activities/{activity['id']}",
        json=draft(starts_at=time.time() + 900, title="改期"),
    ).json()

    assert "publish" in updated["available_actions"]
    assert act(client, activity["id"], "publish").json()["revision"] == 2


def test_locked_activity_rejects_update_and_publish(client):
    teacher, course = teacher_with_course(client)
    activity = create_activity(client, course["id"])
    act(client, activity["id"], "publish")
    with storage.transaction() as db:
        activity_service.lock_current_revision(db, activity["id"])

    view = client.get(f"/api/v2/activities/{activity['id']}").json()
    put = client.put(f"/api/v2/activities/{activity['id']}", json=draft(title="偷改"))
    publish = act(client, activity["id"], "publish")
    copied = act(client, activity["id"], "copy")

    assert view["locked"] is True
    assert view["available_actions"] == ["update_details", "end_now", "copy", "delete"]
    assert put.status_code == 409 and put.json() == {"detail": "ACTIVITY_LOCKED"}
    assert publish.status_code == 409
    assert publish.json() == {"detail": "ACTIVITY_ACTION_UNAVAILABLE"}
    assert copied.status_code == 201
    copy = copied.json()
    assert copy["id"] != activity["id"]
    assert copy["status"] == "draft" and copy["locked"] is False
    assert copy["draft"] == view["draft"]


@pytest.mark.skipif(TEST_DIALECT != "postgresql", reason="requires PostgreSQL row locks")
def test_lock_current_revision_wins_race_with_republish(client):
    teacher, course = teacher_with_course(client)
    activity = create_activity(client, course["id"])
    act(client, activity["id"], "publish")
    locked = threading.Event()
    release = threading.Event()
    outcome: dict = {}

    def first_student_starts():
        with storage.transaction() as db:
            activity_service.lock_current_revision(db, activity["id"])
            locked.set()
            release.wait(timeout=5)

    def teacher_republishes():
        try:
            with storage.transaction() as db:
                row = db.get(Activity, activity["id"])
                activity_service.publish(db, row, time.time())
            outcome["result"] = "published"
        except DomainError as error:
            outcome["result"] = error.code

    starter = threading.Thread(target=first_student_starts)
    starter.start()
    assert locked.wait(timeout=5)
    publisher = threading.Thread(target=teacher_republishes)
    publisher.start()
    publisher.join(timeout=0.5)
    assert publisher.is_alive(), "publish must wait for the activity row lock"
    release.set()
    starter.join(timeout=5)
    publisher.join(timeout=5)

    assert outcome["result"] == "ACTIVITY_LOCKED"
    assert count(ActivityRevision) == 1


def scheduled_activity(client, course_id):
    activity = create_activity(client, course_id, starts_at=time.time() + 1800)
    assert act(client, activity["id"], "publish").status_code == 200
    return activity


def test_start_now_twice_second_is_unavailable(client):
    teacher, course = teacher_with_course(client)
    activity = scheduled_activity(client, course["id"])

    first = act(client, activity["id"], "start_now")
    second = act(client, activity["id"], "start_now")

    assert first.status_code == 200
    assert second.status_code == 409
    assert second.json() == {"detail": "ACTIVITY_ACTION_UNAVAILABLE"}
    with storage.transaction() as db:
        assert db.get(Activity, activity["id"]).starts_at == first.json()["starts_at"]


@pytest.mark.parametrize("action", ["start_now", "end_now"])
def test_transition_rechecks_after_taking_the_row_lock(client, action):
    """The route checked the action on a row read before the lock; whoever held the
    lock may have changed the status, so the service checks again on the locked row."""
    teacher, course = teacher_with_course(client)
    activity = scheduled_activity(client, course["id"])
    ended = time.time() - 1

    with pytest.raises(DomainError) as raised:
        with storage.transaction() as db:
            stale = db.get(Activity, activity["id"])
            # Another request ends the activity after this one read it (core update:
            # the stale object in this session is not refreshed).
            db.connection().execute(
                Activity.__table__.update()
                .where(Activity.__table__.c.id == activity["id"])
                .values(ends_at=ended)
            )
            getattr(activity_service, action)(db, stale, time.time())

    assert raised.value.code == "ACTIVITY_ACTION_UNAVAILABLE"


@pytest.mark.skipif(TEST_DIALECT != "postgresql", reason="requires PostgreSQL row locks")
def test_start_now_keeps_a_concurrent_put(client):
    teacher, course = teacher_with_course(client)
    activity = scheduled_activity(client, course["id"])
    saved = threading.Event()
    release = threading.Event()
    outcome: dict = {}
    edited = draft(starts_at=time.time() + 1800, title="新的題目")

    def teacher_saves():
        with storage.transaction() as db:
            row = db.get(Activity, activity["id"])
            activity_service.update_draft(db, row, ActivityDraft.model_validate(edited))
            saved.set()
            release.wait(timeout=5)

    def other_tab_starts():
        try:
            with storage.transaction() as db:
                row = db.get(Activity, activity["id"])
                activity_service.start_now(db, row, time.time())
            outcome["result"] = "started"
        except DomainError as error:
            outcome["result"] = error.code

    saver = threading.Thread(target=teacher_saves)
    saver.start()
    assert saved.wait(timeout=5)
    starter = threading.Thread(target=other_tab_starts)
    starter.start()
    starter.join(timeout=0.5)
    release.set()
    saver.join(timeout=5)
    starter.join(timeout=5)

    assert outcome["result"] == "started"
    with storage.transaction() as db:
        row = db.get(Activity, activity["id"])
        assert row.draft["title"] == "新的題目"
        assert row.draft["starts_at"] == row.starts_at


def test_end_now_ends_and_join_rejected(client):
    teacher, course = teacher_with_course(client)
    activity = create_activity(client, course["id"])
    act(client, activity["id"], "publish")

    ended = act(client, activity["id"], "end_now")
    user(client, "student")
    joined = client.post(f"/api/v2/activities/{activity['id']}/join", json={"display_name": "學生"})

    assert ended.json()["status"] == "ended"
    assert ended.json()["available_actions"] == ["copy", "delete"]
    assert joined.status_code == 409
    assert joined.json() == {"detail": "ACTIVITY_ENDED"}


def test_activity_qr_enrolls_once(client):
    teacher, course = teacher_with_course(client)
    activity = create_activity(client, course["id"])
    act(client, activity["id"], "publish")
    account = user(client, "student")

    preview = client.get(f"/api/v2/activities/{activity['id']}/join-preview").json()
    first = client.post(f"/api/v2/activities/{activity['id']}/join", json={"display_name": "小美"})
    second = client.post(f"/api/v2/activities/{activity['id']}/join", json={"display_name": "別名"})

    assert preview["already_enrolled"] is False
    assert preview["default_display_name"] == account["username"]
    assert preview["course_name"] == course["name"]
    assert "question_count" not in preview
    assert first.status_code == second.status_code == 200
    assert first.json() == {
        "course_id": course["id"],
        "activity_id": activity["id"],
        "enrolled_now": True,
    }
    assert second.json()["enrolled_now"] is False
    assert count(Enrollment) == 1
    assert [item["id"] for item in student_items(client, course["id"])] == [activity["id"]]


def test_activity_join_static_route_precedes_teacher_action_route(client):
    teacher, course = teacher_with_course(client)
    activity = create_activity(client, course["id"])
    act(client, activity["id"], "publish")
    user(client, "student")

    response = client.post(
        f"/api/v2/activities/{activity['id']}/join", json={"display_name": "學生"}
    )

    assert response.status_code == 200
    assert response.json()["activity_id"] == activity["id"]


def test_draft_activity_cannot_be_joined(client):
    teacher, course = teacher_with_course(client)
    activity = create_activity(client, course["id"])
    user(client, "student")

    preview = client.get(f"/api/v2/activities/{activity['id']}/join-preview")
    joined = client.post(f"/api/v2/activities/{activity['id']}/join", json={"display_name": "學生"})

    assert preview.status_code == joined.status_code == 404
    assert joined.json() == {"detail": "ACTIVITY_NOT_FOUND"}


def test_student_cannot_mutate_activity(client):
    teacher, course = teacher_with_course(client)
    activity = create_activity(client, course["id"])
    act(client, activity["id"], "publish")
    enrolled_student(client, course)

    put = client.put(f"/api/v2/activities/{activity['id']}", json=draft(title="學生改的"))
    publish = act(client, activity["id"], "publish")
    read = client.get(f"/api/v2/activities/{activity['id']}")
    create = client.post(f"/api/v2/courses/{course['id']}/activities", json=draft())

    for response in (put, publish, read, create):
        assert response.status_code == 404
        assert response.json() == {"detail": "COURSE_NOT_FOUND"}


def test_teacher_list_includes_drafts_with_actions(client):
    teacher, course = teacher_with_course(client)
    create_activity(client, course["id"])

    body = client.get(f"/api/v2/courses/{course['id']}/activities").json()

    assert body["role"] == "teacher"
    assert body["items"][0]["status"] == "draft"
    assert body["items"][0]["available_actions"] == ["update", "publish", "copy", "delete"]
    assert "question_count" not in body["items"][0]


def test_teacher_list_groups_by_status(client, monkeypatch):
    """Drafts newest first, then open (ending soonest), scheduled (starting soonest), and ended
    (ended latest), so a newly created activity never sinks below a pile of old ended ones."""
    teacher, course = teacher_with_course(client)
    base = time.time()

    def published(title, **times):
        activity = create_activity(client, course["id"], title=title, **times)
        assert act(client, activity["id"], "publish").status_code == 200

    published("ended_early", ends_at=base + 100)
    published("open_late", ends_at=base + 5000)
    published("scheduled_late", starts_at=base + 3000, ends_at=base + 6000)
    published("ended_late", ends_at=base + 500)
    published("open_soon", ends_at=base + 2000)
    published("scheduled_soon", starts_at=base + 1500, ends_at=base + 6000)
    create_activity(client, course["id"], title="draft_old")
    create_activity(client, course["id"], title="draft_new")
    monkeypatch.setattr(activity_service, "now", lambda: base + 1000)

    items = client.get(f"/api/v2/courses/{course['id']}/activities").json()["items"]

    assert [item["title"] for item in items] == [
        "draft_new",
        "draft_old",
        "open_soon",
        "open_late",
        "scheduled_soon",
        "scheduled_late",
        "ended_late",
        "ended_early",
    ]


def test_server_clock_decides(client, monkeypatch):
    teacher, course = teacher_with_course(client)
    starts = time.time() + 600
    activity = create_activity(client, course["id"], starts_at=starts, ends_at=starts + 600)
    act(client, activity["id"], "publish")
    enrolled_student(client, course)

    assert student_items(client, course["id"])[0]["status"] == "scheduled"
    monkeypatch.setattr(activity_service, "now", lambda: starts + 1)
    assert student_items(client, course["id"])[0]["status"] == "open"
    monkeypatch.setattr(activity_service, "now", lambda: starts + 601)
    assert student_items(client, course["id"])[0]["status"] == "ended"


def test_student_sees_published_title_not_unpublished_edit(client):
    teacher_account, course = teacher_with_course(client)
    activity = create_activity(client, course["id"])
    act(client, activity["id"], "publish")
    client.put(f"/api/v2/activities/{activity['id']}", json=draft(title="還沒發布的新標題"))
    enrolled_student(client, course)

    assert student_items(client, course["id"])[0]["title"] == "第三週倫理討論"
    switch(client, teacher_account)


def test_join_preview_includes_the_window(client):
    teacher, course = teacher_with_course(client)
    starts = time.time() + 3600
    activity = create_activity(client, course["id"], starts_at=starts, ends_at=starts + 3600)
    act(client, activity["id"], "publish")
    enrolled_student(client, course)

    preview = client.get(f"/api/v2/activities/{activity['id']}/join-preview").json()

    assert preview["status"] == "scheduled"
    assert preview["starts_at"] == pytest.approx(starts)
    assert preview["ends_at"] == pytest.approx(starts + 3600)


def test_published_revision_has_no_option_or_question_fields(client):
    teacher, course = teacher_with_course(client)
    activity = create_activity(client, course["id"])
    assert act(client, activity["id"], "publish").status_code == 200

    with storage.transaction() as db:
        revision = db.scalars(
            select(ActivityRevision).where(ActivityRevision.activity_id == activity["id"])
        ).one()
        assert set(revision.content) == {
            "title",
            "scenario",
            "starts_at",
            "ends_at",
            "course_intro",
            "course_goals",
        }
        assert revision.content["title"] == draft()["title"]
        assert revision.content["scenario"] == draft()["scenario"]


def test_activity_cards_batch_load_revisions_in_constant_queries(client):
    teacher, course = teacher_with_course(client)
    published_ids = []
    for i in range(8):
        created = create_activity(client, course["id"], title=f"活動 {i}")
        assert act(client, created["id"], "publish").status_code == 200
        published_ids.append(created["id"])
    # One unpublished edit and one locked activity to verify batch path matches single-item logic.
    assert (
        client.put(
            f"/api/v2/activities/{published_ids[0]}", json=draft(title="活動 0（未發佈修改）")
        ).status_code
        == 200
    )
    with storage.transaction() as db:
        activity_service.lock_current_revision(db, published_ids[1])
    # Add an extra draft activity as well.
    draft_only = create_activity(client, course["id"], title="草稿活動")

    queries: list[str] = []

    def before_exec(conn, cursor, stmt, params, context, executemany):
        queries.append(stmt)

    engine = storage.engine()
    with storage.transaction() as db:
        course_row = db.get(Course, course["id"])
        assert course_row is not None
        now = time.time()
        event.listen(engine, "before_cursor_execute", before_exec)
        try:
            teacher_list = activity_service.teacher_cards(db, course_row, now)
            teacher_queries = len(queries)
            queries.clear()
            student_list = activity_service.student_cards(db, course_row, now)
            student_queries = len(queries)
        finally:
            event.remove(engine, "before_cursor_execute", before_exec)

    # Activities and revisions, then the open cards' enrolled and started/done.
    assert teacher_queries == 4
    # The third is the titles in the reader's language, one query for the whole list.
    assert student_queries == 3
    assert len(teacher_list) == 9
    assert len(student_list) == 8
    by_id = {card["id"]: card for card in teacher_list}
    assert by_id[published_ids[0]]["has_unpublished_changes"] is True
    assert by_id[published_ids[1]]["locked"] is True
    assert "update" not in by_id[published_ids[1]]["available_actions"]
    assert by_id[published_ids[2]]["has_unpublished_changes"] is False
    assert by_id[draft_only["id"]]["status"] == "draft"
