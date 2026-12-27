"""The teacher deletes the course while something is still running in it: a provider call, a voice
session, a search, a radar, a message being saved. What was already saved stays in the database;
nothing that comes back afterwards is stored or shown.

The races at the end need row locks, so they run on a real Postgres with two connections, as
test_remove_student_locks does."""

import asyncio
import time

import pytest
from sqlalchemy import func, select

from app.modules.ai_providers import classroom_gateway
from app.modules.course_management import courses, enrollment
from app.modules.course_management import activities as activity_service
from app.modules.course_management import materials
from app.modules.course_management.repositories import (
    Activity,
    ActivityMaterial,
    ActivityRevision,
    Course,
    Enrollment,
)
from app.modules.course_management.routes import _teacher_activity
from app.modules.identity_access.repositories import Account
from app.modules.platform import storage
from app.modules.platform.errors import DomainError
from app.modules.solo_activity import service, voice_relay, voice_turns
from app.modules.solo_activity.contracts import SendMessageBody
from app.modules.solo_activity.repositories import SoloAttempt, SoloMessage, SoloRadar, SoloSearch
from tests.course_management.conftest import switch, user
from tests.course_management.test_activities_api import create_activity
from tests.course_management.test_activity_draft_api import draft_reply, generate
from tests.course_management.test_courses_api import create_course
from tests.course_management.test_remove_student_locks import race, sending, starting
from tests.invariants.test_solo_attempt_row_lock import postgres_client  # noqa: F401
from tests.solo_activity.test_practice_api import start as start_practice
from tests.solo_activity.test_solo_attempts_api import NOT_MET, OPENING, do, ok, setup, start
from tests.solo_activity.test_solo_radar_api import DIMENSIONS, class_of, get_radar, scores
from tests.solo_activity.test_solo_searches import (  # noqa: F401
    FOUND,
    SCREEN,
    provider,
    search,
)
from tests.solo_activity.test_solo_voice_relay import (  # noqa: F401
    begin,
    play,
    socrates_says,
    student_says,
    voice_on,
    with_relay,
)

GONE = (404, {"detail": "SOLO_ATTEMPT_NOT_FOUND"})


def delete_course(course_id: str) -> None:
    """What DELETE /courses/{id} does, callable from inside a scripted provider."""
    with storage.transaction() as db:
        owner = db.get(Account, db.get(Course, course_id).owner_id)
        courses.delete(db, courses.access_for(db, owner, course_id, "delete").course)


def count(model) -> int:
    with storage.transaction() as db:
        return db.scalar(select(func.count()).select_from(model)) or 0


def deleting(course_id, reply):
    """A provider reply during which the teacher deletes the course."""

    def answer():
        delete_course(course_id)
        return reply

    return answer


# ---- while the provider works -------------------------------------------------------------------


def test_a_reply_that_comes_back_after_the_delete_is_not_stored_or_shown(client, tutor):
    calls, replies = tutor
    s = setup(client)
    attempt = ok(start(client, s["activity_id"]))
    replies.append(deleting(s["course"]["id"], OPENING))
    said = do(client, attempt["id"], "send_message", {"text": "我不會拉。"})
    assert (said.status_code, said.json()) == GONE
    assert len(calls) == 1
    with storage.transaction() as db:
        kept = db.scalars(select(SoloMessage)).all()
        assert [(m.role, m.text) for m in kept] == [("student", "我不會拉。")]


def test_a_prepared_call_is_not_sent_after_the_delete(client, tutor):
    calls, _ = tutor
    s = setup(client)
    attempt = ok(start(client, s["activity_id"]))
    with storage.transaction() as db:
        prepared = service.begin_action(
            db,
            db.get(Account, s["student"]["id"]),
            attempt["id"],
            "send_message",
            SendMessageBody(text="我不會拉。"),
            service.now(),
        )
    delete_course(s["course"]["id"])
    with pytest.raises(DomainError, match="SOLO_ATTEMPT_NOT_FOUND"):
        asyncio.run(service.finish_action(prepared))
    # The work after a response (the final summary, placing a stance) ends quietly.
    asyncio.run(service.write_deferred({**prepared, "final": True}))
    asyncio.run(service.write_deferred({**prepared, "stance": True}))
    assert calls == []


def test_a_spoken_reply_is_not_stored_after_the_delete(client, tutor):
    _, replies = tutor
    s = setup(client)
    attempt = ok(start(client, s["activity_id"]))
    with storage.transaction() as db:
        account = db.get(Account, s["student"]["id"])
        prepared = voice_turns.begin_turn(db, account, attempt["id"], "我不會拉。", time.time())
    replies.append(deleting(s["course"]["id"], NOT_MET))

    async def heard():
        return "為什麼？"

    with pytest.raises(DomainError, match="SOLO_ATTEMPT_NOT_FOUND"):
        asyncio.run(voice_turns.finish_turn(prepared, heard()))
    assert count(SoloMessage) == 1


def test_a_search_result_is_not_kept_after_the_delete(client, provider):  # noqa: F811
    _, replies = provider
    s = setup(client)
    replies += [SCREEN, deleting(s["course"]["id"], FOUND)]
    found = search(client, s["activity_id"], query="有沒有真的發生過的例子？")
    assert found.status_code == 404, found.text
    assert replies == []
    assert count(SoloSearch) == 0


def test_a_radar_is_not_kept_or_shown_after_the_delete(client, tutor):
    _, replies = tutor
    s, _ = class_of(client, 1)
    replies.extend([DIMENSIONS, deleting(s["course"]["id"], scores())])
    radar = get_radar(client, s)
    assert (radar.status_code, radar.json()) == (404, {"detail": "ACTIVITY_NOT_FOUND"})
    assert count(SoloRadar) == 0


def test_an_ai_draft_is_not_shown_after_the_delete(client, monkeypatch):
    s = setup(client)
    switch(client, s["teacher"])

    async def answer(binding, _messages, _schema, _on_delta, **_options):
        delete_course(s["course"]["id"])
        return draft_reply(), {"provider": binding["adapter"]}

    monkeypatch.setattr(classroom_gateway, "generate", answer)
    draft = generate(client, s["course"]["id"], texts=["一段關於 AI 作業的文章。"])
    assert (draft.status_code, draft.json()) == (404, {"detail": "COURSE_NOT_FOUND"})


# ---- voice ----------------------------------------------------------------------------------------


def test_voice_stops_when_the_course_is_deleted(client, tutor, voice_on):  # noqa: F811
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.append(OPENING)
    with storage.transaction() as db:
        course_id = db.scalar(select(Activity.course_id))

    async def script():
        await play(h, *student_says("不能主動害人"), *socrates_says(OPENING["reply_text"]))
        sent, stored = len(h.audio_out), count(SoloMessage)
        assert stored == 2
        delete_course(course_id)

        async def at_once(_delay):
            pass

        await asyncio.wait_for(h.relay.watch(sleep=at_once), 5)
        assert h.json[-1] == {
            "type": "to_typing",
            "reason": "unavailable",
            "text": voice_relay.TO_TYPING_TEXT["unavailable"],
        }
        await h.relay.from_browser(b"\x00\x01")
        assert h.live.audio_in == []
        assert (len(h.audio_out), count(SoloMessage)) == (sent, stored)

    asyncio.run(with_relay(h, script))


def test_voice_does_not_open_in_a_deleted_course(client, tutor, voice_on):  # noqa: F811
    s = setup(client)
    attempt = ok(start(client, s["activity_id"]))
    delete_course(s["course"]["id"])
    with storage.transaction() as db:
        account = db.get(Account, s["student"]["id"])
        with pytest.raises(DomainError, match="SOLO_ATTEMPT_NOT_FOUND"):
            voice_relay.available(db, account, attempt["id"], time.time())


# ---- private courses ---------------------------------------------------------------------------------


def test_private_practice_goes_on_when_a_course_is_deleted(client, student, at, tutor):
    opened = start_practice(client).json()
    teacher = user(client, "owner", account_role="teacher")
    course = create_course(client)
    # A private course has no page, so it cannot be deleted either: not by its student, not by a
    # teacher, and nobody's delete reaches it.
    with storage.transaction() as db:
        private = db.scalar(select(Course.id).where(Course.practice_account_id == student["id"]))
    for who in (teacher, student):
        switch(client, who)
        assert client.delete(f"/api/v2/courses/{private}").status_code == 404
    delete_course(course["id"])
    tutor[1].append(OPENING)
    said = ok(do(client, opened["attempt_id"], "send_message", {"text": "我不會拉。"}))
    assert said["state"] == "in_dialogue"


# ---- at the same moment (Postgres) -------------------------------------------------------------------


def removing_course(course_id):
    def run(db):
        owner = db.get(Account, db.get(Course, course_id).owner_id)
        courses.delete(db, courses.access_for(db, owner, course_id, "delete").course)
        return "deleted"

    return run


def refusable(work):
    def run(db):
        try:
            return work(db)
        except DomainError as error:
            return error.code

    return run


def joining(account_id, code):
    def run(db):
        course = enrollment.find_by_code(db, code, joining=True)
        enrollment.enroll(db, db.get(Account, account_id), course, "晚到")
        return "joined"

    return refusable(run)


def publishing(owner_id, activity_id):
    def run(db):
        activity = _teacher_activity(db, db.get(Account, owner_id), activity_id, "use")
        activity_service.publish(db, activity, time.time())
        return "published"

    return refusable(run)


def uploading(owner_id, course_id):
    def run(db):
        course = courses.access_for(db, db.get(Account, owner_id), course_id, "use").course
        materials.create(db, course, owner_id, materials.pdf_fields("a.pdf", 1, ""), b"%PDF-")
        return "uploaded"

    return refusable(run)


@pytest.fixture
def scene(postgres_client):  # noqa: F811
    s = setup(postgres_client)
    attempt = ok(start(postgres_client, s["activity_id"]))
    late = user(postgres_client, "late")
    switch(postgres_client, s["teacher"])
    draft = create_activity(postgres_client, s["course"]["id"])
    course_id, code, owner = s["course"]["id"], s["course"]["code"], s["teacher"]["id"]
    return course_id, {
        "join": (joining(late["id"], code), "joined", "ENROLL_CODE_NOT_FOUND"),
        "send": (
            refusable(sending(s["student"]["id"], attempt["id"])),
            "sent",
            "SOLO_ATTEMPT_NOT_FOUND",
        ),
        "start": (starting(s["student"]["id"], s["activity_id"]), "started", "ACTIVITY_NOT_FOUND"),
        "publish": (publishing(owner, draft["id"]), "published", "COURSE_NOT_FOUND"),
        "upload": (uploading(owner, course_id), "uploaded", "COURSE_NOT_FOUND"),
    }


WORK = ["join", "send", "start", "publish", "upload"]


@pytest.mark.parametrize("name", WORK)
def test_what_waits_for_a_delete_finds_no_course(scene, name):
    course_id, works = scene
    work, _, refusal = works[name]
    tables = (Enrollment, SoloMessage, ActivityRevision, ActivityMaterial)
    before = [count(model) for model in tables]
    assert race(removing_course(course_id), work) == ["first:deleted", f"second:{refusal}"]
    assert [count(model) for model in tables] == before


@pytest.mark.parametrize("name", WORK)
def test_a_delete_waits_for_what_already_began(scene, name):
    course_id, works = scene
    work, done, _ = works[name]
    assert race(work, removing_course(course_id)) == [f"first:{done}", "second:deleted"]
    # An upload that got in first is removed with the rest.
    assert count(ActivityMaterial) == 0
    assert count(SoloAttempt) == 1
