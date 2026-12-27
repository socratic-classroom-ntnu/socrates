"""刪除課程: the teacher deletes a course and nobody finds it any more — its pages, code, links,
activities, dialogues and notifications — while the dialogues stay in the database. The uploaded
materials go for good, and a teacher with no course left may delete the account."""

import pytest
from sqlalchemy import func, select

from app.modules.course_management import materials
from app.modules.course_management.repositories import (
    Activity,
    ActivityMaterial,
    ActivityMaterialFile,
    Course,
    Enrollment,
)
from app.modules.platform import storage
from app.modules.solo_activity.repositories import SoloAttempt, SoloMessage
from tests.course_management.conftest import switch, user
from tests.course_management.test_activities_api import act, create_activity, draft
from tests.course_management.test_activity_materials import choose, upload
from tests.course_management.test_courses_api import create_course
from tests.course_management.test_guest_join import guest_join, leave

API = "/api/v2"
GONE = {"detail": "COURSE_NOT_FOUND"}
NO_ACTIVITY = {"detail": "ACTIVITY_NOT_FOUND"}
NO_ATTEMPT = {"detail": "SOLO_ATTEMPT_NOT_FOUND"}


def delete_course(client, course_id):
    return client.delete(f"{API}/courses/{course_id}")


def count(model) -> int:
    with storage.transaction() as db:
        return db.scalar(select(func.count()).select_from(model)) or 0


@pytest.fixture
def world(client):
    """A course with an open activity one student started, and a second course that stays."""
    teacher = user(client, "owner", account_role="teacher")
    course = create_course(client)
    kept = create_course(client, name="留著的課")
    activity = create_activity(client, course["id"])
    student = user(client, "student")
    for one in (course, kept):
        body = {"code": one["code"], "display_name": "學生"}
        assert client.post(f"{API}/courses/join", json=body).status_code == 200
    # Opened after the student joined, so it is in their notifications.
    switch(client, teacher)
    assert act(client, activity["id"], "publish").status_code == 200
    switch(client, student)
    attempt = client.post(f"{API}/solo/activities/{activity['id']}/attempt")
    assert attempt.status_code == 200, attempt.text
    return {
        "teacher": teacher,
        "student": student,
        "course": course,
        "kept": kept,
        "activity": activity["id"],
        "attempt": attempt.json()["id"],
    }


def deleted(client, world):
    switch(client, world["teacher"])
    response = delete_course(client, world["course"]["id"])
    assert response.status_code == 204, response.text
    assert response.content == b""


# ---- who may ---------------------------------------------------------------------------------


def test_the_teacher_is_offered_delete(client):
    user(client, "owner", account_role="teacher")
    assert "delete" in create_course(client)["available_actions"]


def test_anyone_else_finds_no_course(client, world):
    course_id = world["course"]["id"]
    missing = delete_course(client, "nothing-here")
    enrolled = delete_course(client, course_id)
    user(client, "other", account_role="teacher")
    stranger = delete_course(client, course_id)
    for response in (missing, enrolled, stranger):
        assert (response.status_code, response.json()) == (404, GONE)
    leave(client)
    assert guest_join(client, world["course"]["code"]).status_code == 200
    # A guest is refused the same way whether or not the course exists.
    guest, nowhere = delete_course(client, course_id), delete_course(client, "nothing-here")
    assert (guest.status_code, guest.json()) == (nowhere.status_code, nowhere.json())
    assert guest.status_code in (403, 404)
    switch(client, world["teacher"])
    assert client.get(f"{API}/courses/{course_id}").status_code == 200


def test_deleting_needs_the_csrf_token(client, world):
    switch(client, world["teacher"])
    client.headers["X-CSRF-Token"] = "wrong"
    assert delete_course(client, world["course"]["id"]).status_code == 403


def test_a_second_delete_finds_nothing(client, world):
    deleted(client, world)
    again = delete_course(client, world["course"]["id"])
    assert (again.status_code, again.json()) == (404, GONE)


# ---- what each side sees -----------------------------------------------------------------------


def test_the_teacher_finds_it_nowhere(client, world):
    deleted(client, world)
    course_id, activity_id = world["course"]["id"], world["activity"]
    lists = client.get(f"{API}/courses").json()
    assert [course["id"] for course in lists["teaching"]] == [world["kept"]["id"]]

    def refused(method, path, body=None):
        response = client.request(method, API + path, json=body)
        return path, response.status_code, response.json()

    for method, path, body in [
        ("GET", f"/courses/{course_id}", None),
        ("GET", f"/courses/{course_id}?role=teacher", None),
        ("GET", f"/courses/{course_id}/activities", None),
        ("GET", f"/solo/courses/{course_id}/students", None),
        ("PATCH", f"/courses/{course_id}", {"name": "改名"}),
        ("POST", f"/courses/{course_id}/enable_code", None),
        ("POST", f"/courses/{course_id}/rotate_code", None),
        ("POST", f"/courses/{course_id}/activities", draft()),
        ("DELETE", f"/courses/{course_id}/students/any", None),
        ("POST", f"/courses/{course_id}/activity-materials/link", {"url": "https://a.example"}),
    ]:
        assert refused(method, path, body) == (path, 404, GONE)
    uploaded = upload(client, course_id)
    assert (uploaded.status_code, uploaded.json()) == (404, GONE)

    for method, path, body in [
        ("GET", f"/activities/{activity_id}", None),
        ("PUT", f"/activities/{activity_id}", draft()),
        ("PATCH", f"/activities/{activity_id}", {"title": "改名"}),
        ("DELETE", f"/activities/{activity_id}", None),
        ("POST", f"/activities/{activity_id}/end_now", None),
        ("POST", f"/activities/{activity_id}/publish", None),
        ("POST", f"/activities/{activity_id}/copy", None),
        ("POST", f"/activities/{activity_id}/expansion", None),
        ("GET", f"/activities/{activity_id}/materials", None),
        ("PUT", f"/activities/{activity_id}/materials", {"items": []}),
        ("GET", f"/solo/activities/{activity_id}/progress", None),
        ("GET", f"/solo/activities/{activity_id}/analysis", None),
        ("GET", f"/solo/activities/{activity_id}/decision-factors", None),
        ("GET", f"/solo/activities/{activity_id}/radar", None),
        ("PATCH", f"/solo/activities/{activity_id}/radar/dimensions/0", {"name": "新"}),
        ("GET", f"/solo/activities/{activity_id}/students/any/attempt", None),
    ]:
        assert refused(method, path, body) == (path, 404, NO_ACTIVITY)


def test_the_student_finds_it_nowhere(client, world):
    switch(client, world["student"])
    notices = client.get(f"{API}/notifications").json()
    assert f"activity:{world['activity']}" in {item["id"] for item in notices}
    deleted(client, world)

    switch(client, world["student"])
    course_id, activity_id = world["course"]["id"], world["activity"]
    attempt_id = world["attempt"]
    lists = client.get(f"{API}/courses").json()
    assert [course["id"] for course in lists["learning"]] == [world["kept"]["id"]]
    assert client.get(f"{API}/notifications").json() == []
    said = {"text": "我不會拉。"}
    for method, path, body, expected in [
        ("GET", f"/courses/{course_id}", None, GONE),
        ("GET", f"/courses/{course_id}/activities", None, GONE),
        ("GET", f"/activities/{activity_id}/materials", None, NO_ACTIVITY),
        ("GET", f"/solo/activities/{activity_id}", None, NO_ACTIVITY),
        ("POST", f"/solo/activities/{activity_id}/attempt", None, NO_ACTIVITY),
        ("GET", f"/solo/activities/{activity_id}/searches", None, NO_ACTIVITY),
        ("POST", f"/solo/activities/{activity_id}/searches", {"kind": "news"}, NO_ACTIVITY),
        ("GET", f"/solo/attempts/{attempt_id}", None, NO_ATTEMPT),
        ("GET", f"/solo/attempts/{attempt_id}/export", None, NO_ATTEMPT),
        ("POST", f"/solo/attempts/{attempt_id}/send_message", said, NO_ATTEMPT),
        ("POST", f"/solo/attempts/{attempt_id}/retry", None, NO_ATTEMPT),
    ]:
        response = client.request(method, API + path, json=body)
        assert (path, response.status_code, response.json()) == (path, 404, expected)


def test_the_code_and_the_links_stop_at_once(client, world):
    code, activity_id = world["course"]["code"], world["activity"]
    deleted(client, world)
    user(client, "late")
    no_code = {"detail": "ENROLL_CODE_NOT_FOUND"}
    join = {"code": code, "display_name": "晚到"}
    for response, expected in [
        (client.get(f"{API}/course-join/preview?code={code}"), no_code),
        (client.post(f"{API}/courses/join", json=join), no_code),
        (client.get(f"{API}/activities/{activity_id}/join-preview"), NO_ACTIVITY),
        (
            client.post(f"{API}/activities/{activity_id}/join", json={"display_name": "晚到"}),
            NO_ACTIVITY,
        ),
    ]:
        assert (response.status_code, response.json()) == (404, expected)
    leave(client)
    guest = {"nickname": "貓頭鷹", "locale": "zh-Hant"}
    for response, expected in [
        (client.get(f"{API}/course-join/public-preview?code={code}"), no_code),
        (guest_join(client, code), no_code),
        (client.get(f"{API}/activities/{activity_id}/public-preview"), NO_ACTIVITY),
        (client.post(f"{API}/activities/{activity_id}/guest-join", json=guest), NO_ACTIVITY),
    ]:
        assert (response.status_code, response.json()) == (404, expected)


def test_a_guest_already_in_loses_it_too(client, world):
    leave(client)
    joined = guest_join(client, world["course"]["code"])
    assert joined.status_code == 200, joined.text
    guest_cookies, token = dict(client.cookies), client.headers["X-CSRF-Token"]
    attempt = client.post(f"{API}/solo/activities/{world['activity']}/attempt").json()["id"]
    deleted(client, world)
    client.cookies.clear()
    client.cookies.update(guest_cookies)
    client.headers["X-CSRF-Token"] = token
    assert client.get(f"{API}/courses").json()["learning"] == []
    said = client.post(f"{API}/solo/attempts/{attempt}/send_message", json={"text": "我不拉。"})
    assert (said.status_code, said.json()) == (404, NO_ATTEMPT)


# ---- what stays and what goes --------------------------------------------------------------------


def test_the_dialogues_stay_in_the_database(client, world):
    before = [count(model) for model in (Activity, Enrollment, SoloAttempt, SoloMessage)]
    deleted(client, world)
    assert [count(model) for model in (Activity, Enrollment, SoloAttempt, SoloMessage)] == before
    with storage.transaction() as db:
        assert db.get(Course, world["course"]["id"]).deleted is True
        assert db.get(Course, world["kept"]["id"]).deleted is False


def test_every_material_of_the_course_goes_and_no_other(client, world):
    switch(client, world["teacher"])
    course_id = world["course"]["id"]
    attached = upload(client, course_id).json()["id"]
    in_draft = upload(client, course_id).json()["id"]
    upload(client, course_id)  # never attached to an activity
    draft_id = create_activity(client, course_id)["id"]
    choose(client, world["activity"], [{"id": attached, "visible": True}])
    choose(client, draft_id, [{"id": in_draft, "visible": True}])
    kept = upload(client, world["kept"]["id"]).json()["id"]
    assert (count(ActivityMaterial), count(ActivityMaterialFile)) == (4, 4)

    deleted(client, world)

    with storage.transaction() as db:
        assert list(db.scalars(select(ActivityMaterial.id))) == [kept]
        assert list(db.scalars(select(ActivityMaterialFile.material_id))) == [kept]


def test_the_sweep_takes_what_a_deleted_course_still_holds(client, world):
    switch(client, world["teacher"])
    upload(client, world["course"]["id"])
    with storage.transaction() as db:
        db.get(Course, world["course"]["id"]).deleted = True
    with storage.transaction() as db:
        assert materials.purge(db, 0.0) == 1
    assert (count(ActivityMaterial), count(ActivityMaterialFile)) == (0, 0)


# ---- the teacher's account -------------------------------------------------------------------------


def test_the_account_can_go_once_every_course_is_deleted(client, world):
    deleted(client, world)
    check = client.get(f"{API}/account/deletion-check").json()
    assert check == {"can_delete": False, "courses": ["留著的課"]}
    assert delete_course(client, world["kept"]["id"]).status_code == 204
    check = client.get(f"{API}/account/deletion-check").json()
    assert check == {"can_delete": True, "courses": []}
    gone = client.request("DELETE", f"{API}/account", json={"username": "owner"})
    assert gone.status_code == 200, gone.text
    # The student's other account data is untouched.
    switch(client, world["student"])
    assert client.get(f"{API}/courses").json() == {"teaching": [], "learning": []}
