"""Private practice deletion retains records and revokes access."""

import time

from sqlalchemy import select

from app.modules.course_management.repositories import Activity, ActivityRevision
from app.modules.identity_access.repositories import Account
from app.modules.platform import storage
from app.modules.solo_activity.repositories import SoloAttempt, SoloMessage, SoloSummarySource
from tests.course_management.conftest import user
from tests.solo_activity.test_practice_api import (
    count,
    listing,
    speak,
    start,
)
from tests.solo_activity.test_solo_attempts_api import do, setup, start as start_course_attempt

NOT_FOUND = (404, {"detail": "SOLO_ATTEMPT_NOT_FOUND"})


def delete(client, attempt_id, **kwargs):
    return client.delete(f"/api/v2/solo/practice/{attempt_id}", **kwargs)


def test_delete_own_started_practice_returns_204_and_keeps_records(client, student, at, tutor):
    opened = start(client).json()
    attempt_id = opened["attempt_id"]
    speak(client, tutor, opened)
    assert listing(client)["dialogues"][0]["available_actions"] == ["delete"]

    with storage.transaction() as db:
        row = db.get(SoloAttempt, attempt_id)
        row.final = {"summary": {"final_position": "救五個人"}, "status": "confirmed"}
        progress, final = row.progress, row.final
        message = db.scalar(select(SoloMessage).where(SoloMessage.role == "student"))
        db.add(
            SoloSummarySource(
                attempt_id=attempt_id,
                summary_digest="digest",
                part="point",
                item_index=0,
                seq=1,
                message_id=message.id,
                quote=message.text,
                start=0,
                end=len(message.text),
            )
        )

    retained = (SoloMessage, SoloSummarySource, SoloAttempt, ActivityRevision)
    before = [count(model) for model in retained]
    response = delete(client, attempt_id)
    assert (response.status_code, response.content) == (204, b"")
    assert [count(model) for model in retained] == before
    with storage.transaction() as db:
        assert db.get(Activity, opened["activity_id"]).deleted
        row = db.get(SoloAttempt, attempt_id)
        assert (row.progress, row.final) == (progress, final)
    result = listing(client)
    assert result["dialogues"] == []
    assert result["quota"]["used_today"] == 1


def test_delete_rejects_foreign_attempt_course_attempt_and_missing_id(client, at, student):
    private = start(client).json()
    course = setup(client, ai=False)
    at["now"] = time.time()
    response = start_course_attempt(client, course["activity_id"])
    assert response.status_code == 200, response.text
    course_attempt = response.json()
    for identifier in (private["attempt_id"], course_attempt["id"], "missing"):
        response = delete(client, identifier)
        assert (response.status_code, response.json()) == NOT_FOUND
    with storage.transaction() as db:
        assert not db.get(Activity, private["activity_id"]).deleted
        assert not db.get(Activity, course["activity_id"]).deleted


def test_delete_requires_student_verified_session_csrf_and_origin(client, student, at):
    opened = start(client).json()
    attempt_id = opened["attempt_id"]
    response = delete(client, attempt_id, headers={"X-CSRF-Token": ""})
    assert (response.status_code, response.json()["detail"]) == (403, "SESSION_CSRF_REQUIRED")
    response = delete(client, attempt_id, headers={"Origin": "https://outside.example"})
    assert (response.status_code, response.json()["detail"]) == (403, "ORIGIN_BINDING_REQUIRED")
    with storage.transaction() as db:
        db.get(Account, student["id"]).verified = False
    response = delete(client, attempt_id)
    assert (response.status_code, response.json()["detail"]) == (403, "EMAIL_VERIFICATION_REQUIRED")

    user(client, "practiceteacher", account_role="teacher")
    response = delete(client, attempt_id)
    assert (response.status_code, response.json()["detail"]) == (403, "ACCOUNT_ROLE_FORBIDDEN")

    client.cookies.clear()
    response = client.post("/api/v2/auth/guest", json={"nickname": "海獺", "locale": "zh-Hant"})
    client.headers["X-CSRF-Token"] = response.json()["csrf_token"]
    response = delete(client, attempt_id)
    assert (response.status_code, response.json()["detail"]) == (403, "GUEST_NOT_ALLOWED")
    client.cookies.clear()
    response = delete(client, attempt_id)
    assert (response.status_code, response.json()["detail"]) == (401, "LOGIN_REQUIRED")
    with storage.transaction() as db:
        assert not db.get(Activity, opened["activity_id"]).deleted


def test_repeated_delete_returns_404_without_changes(client, student, at):
    opened = start(client).json()
    assert delete(client, opened["attempt_id"]).status_code == 204
    with storage.transaction() as db:
        deleted_at = db.get(Activity, opened["activity_id"]).updated_at
    response = delete(client, opened["attempt_id"])
    assert (response.status_code, response.json()) == NOT_FOUND
    with storage.transaction() as db:
        assert db.get(Activity, opened["activity_id"]).updated_at == deleted_at


def test_deleted_practice_rejects_activity_attempt_and_action_urls(client, student, at):
    opened = start(client).json()
    attempt_id, activity_id = opened["attempt_id"], opened["activity_id"]
    assert delete(client, attempt_id).status_code == 204
    for response in (
        client.get(f"/api/v2/solo/activities/{activity_id}"),
        start_course_attempt(client, activity_id),
    ):
        assert (response.status_code, response.json()) == (404, {"detail": "ACTIVITY_NOT_FOUND"})
    for response in (
        client.get(f"/api/v2/solo/attempts/{attempt_id}"),
        do(client, attempt_id, "send_message", {"text": "不能主動害人"}),
        do(client, attempt_id, "send_message"),
    ):
        assert (response.status_code, response.json()) == NOT_FOUND


def test_deleted_unfinished_topic_creates_new_attempt_with_resumed_false(
    client, student, at, tutor
):
    opened = start(client).json()
    speak(client, tutor, opened)
    assert delete(client, opened["attempt_id"]).status_code == 204
    reopened = start(client).json()
    assert reopened["attempt_id"] != opened["attempt_id"]
    assert reopened["resumed"] is False
    assert listing(client)["quota"]["used_today"] == 1
    assert listing(client)["dialogues"] == []
    speak(client, tutor, reopened)
    assert listing(client)["quota"]["used_today"] == 2


def test_completed_private_practice_can_be_deleted(client, student, at, tutor):
    opened = start(client).json()
    speak(client, tutor, opened)
    with storage.transaction() as db:
        db.get(SoloAttempt, opened["attempt_id"]).state = "completed"
    assert listing(client)["dialogues"][0]["available_actions"] == ["delete"]
    assert delete(client, opened["attempt_id"]).status_code == 204
    assert listing(client)["dialogues"] == []
