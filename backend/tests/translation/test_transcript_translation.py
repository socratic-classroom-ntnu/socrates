"""The course owner reads a student's dialogue in the teacher's language."""

import json
import logging

import pytest
from sqlalchemy import select

from app.modules.ai_providers.service import ProviderWait
from app.modules.platform import storage
from app.modules.solo_activity import translating
from app.modules.solo_activity.repositories import SoloTranslation
from tests.course_management.conftest import switch, user
from tests.solo_activity.test_solo_attempts_api import NOT_MET, do, setup, start
from tests.translation.fake import PREFIX, rendered
from tests.translation.helpers import ok, set_locale

SAID = "No quiero matar a nadie porque está mal."
REPLY = "Entiendo. ¿Qué pasaría si no haces nada?"


def spanish_dialogue(client, ai, teacher="zh-Hant", student="es", said=SAID, reply=REPLY):
    """A student (Spanish unless told) has answered once; the teacher is signed in."""
    s = setup(client)
    set_locale(s["teacher"]["username"], teacher)
    set_locale("student", student)
    switch(client, s["student"])
    attempt = ok(start(client, s["activity_id"]))
    ai.replies.append({**NOT_MET, "reply_text": reply})
    ok(do(client, attempt["id"], "send_message", {"text": said}))
    switch(client, s["teacher"])
    roster = ok(client.get(f"/api/v2/solo/activities/{s['activity_id']}/progress"))
    [student] = roster["students"]
    s["enrollment_id"] = student["enrollment_id"]
    s["attempt_id"] = attempt["id"]
    s["path"] = (
        f"/api/v2/solo/activities/{s['activity_id']}/students/{student['enrollment_id']}/attempt"
    )
    return s


def press(client, s, **body):
    return client.post(s["path"] + "/translations", json=body)


def stored(attempt_id):
    with storage.transaction() as db:
        return list(
            db.scalars(select(SoloTranslation).where(SoloTranslation.attempt_id == attempt_id))
        )


def test_nothing_is_translated_until_asked_and_the_originals_stay(client, ai):
    s = spanish_dialogue(client, ai)
    before = ok(client.get(s["path"]))
    assert before["translations"] == {} and not ai.calls
    state = before["translation"]
    assert state["available"] and state["connected"] and state["untranslated_count"] >= 2

    after = ok(press(client, s))
    assert after["remaining_batches"] == 0 and after["translation"]["untranslated_count"] == 0
    seen = ok(client.get(s["path"]))
    assert seen["attempt"]["messages"] == before["attempt"]["messages"]
    said = [m for m in seen["attempt"]["messages"] if m["role"] == "student"][-1]
    assert said["text"] == SAID
    assert seen["translations"][f"message:{said['id']}"] == {
        "status": "ready",
        "parts": {"text": rendered(SAID, "zh-Hant")},
    }
    # The teacher's own scenario is already in the teacher's language.
    assert "text:0" not in seen["translations"]


def test_the_call_sees_numbered_texts_only(client, ai):
    s = spanish_dialogue(client, ai)
    ok(press(client, s))
    [(items, target, _)] = ai.calls
    assert target == "zh-Hant" and all(key.startswith("t") for key in items)
    sent = json.dumps(items, ensure_ascii=False)
    for secret in (s["student"]["username"], s["attempt_id"], s["enrollment_id"], "小美"):
        assert secret not in sent


def test_a_second_press_calls_nothing_and_new_messages_wait(client, ai):
    s = spanish_dialogue(client, ai)
    ok(press(client, s))
    calls = len(ai.calls)
    ok(press(client, s))
    assert len(ai.calls) == calls

    switch(client, s["student"])
    ai.replies.append(NOT_MET)
    ok(do(client, s["attempt_id"], "send_message", {"text": "Porque no."}))
    switch(client, s["teacher"])
    seen = ok(client.get(s["path"]))
    assert seen["translation"]["untranslated_count"] >= 1 and len(ai.calls) == calls
    ok(press(client, s))
    # The tutor fake gives no second reply, so only the new message is left to translate.
    assert set(ai.calls[-1][0].values()) == {"Porque no."}


def test_long_dialogues_go_in_batches_and_a_failed_one_can_be_resumed(client, ai, monkeypatch):
    s = spanish_dialogue(client, ai)
    monkeypatch.setattr(translating, "BATCH_CHARS", 1)
    monkeypatch.setattr(translating, "BATCHES_PER_REQUEST", 1)
    ai.answers.append(ProviderWait("PROVIDER_HTTP_500", 30))
    first = ok(press(client, s))
    assert first["translation"]["failed_count"] == 1 and first["remaining_batches"] >= 1
    left = first["remaining_batches"]
    while left:
        left = ok(press(client, s, retry=False))["remaining_batches"]
    seen = ok(client.get(s["path"]))
    statuses = [item["status"] for item in seen["translations"].values()]
    assert statuses.count("failed") == 1
    calls = len(ai.calls)
    done = ok(press(client, s))
    assert len(ai.calls) == calls + 1 and done["translation"]["failed_count"] == 0


def test_force_also_translates_what_seems_to_be_in_the_teachers_language(client, ai):
    s = setup(client)
    switch(client, s["student"])
    attempt = ok(start(client, s["activity_id"]))
    ai.replies.append(NOT_MET)
    ok(
        do(
            client,
            attempt["id"],
            "send_message",
            {"text": "I would not pull it"},
        )
    )
    switch(client, s["teacher"])
    [student] = ok(client.get(f"/api/v2/solo/activities/{s['activity_id']}/progress"))["students"]
    s["path"] = (
        f"/api/v2/solo/activities/{s['activity_id']}/students/{student['enrollment_id']}/attempt"
    )
    assert ok(client.get(s["path"]))["translation"]["available"] is False
    ok(press(client, s))
    assert not ai.calls
    forced = ok(press(client, s, force=True))
    assert ai.calls and forced["translations"]


def test_only_the_course_owner(client, ai):
    s = spanish_dialogue(client, ai)
    ok(press(client, s))
    switch(client, s["student"])
    assert press(client, s).status_code == 404
    assert client.get(s["path"]).status_code == 404
    # The student's own view carries no translation of their words.
    own = ok(client.get(f"/api/v2/solo/attempts/{s['attempt_id']}"))
    assert PREFIX["zh-Hant"] not in json.dumps(own["messages"], ensure_ascii=False)
    user(client, "other", account_role="teacher")
    assert press(client, s).status_code == 404
    assert len(ai.calls) == 1


def test_no_connection_is_said_before_and_after_pressing(client, ai, monkeypatch):
    s = spanish_dialogue(client, ai)
    monkeypatch.setattr(
        "app.modules.course_management.translating.course_bindings", lambda db, course: []
    )
    assert ok(client.get(s["path"]))["translation"]["connected"] is False
    refused = press(client, s)
    assert refused.status_code == 424 and refused.json()["detail"] == "TRANSLATION_UNAVAILABLE"
    assert stored(s["attempt_id"]) == []
    monkeypatch.setenv("SOCRATES_TRANSLATION", "off")
    off = ok(client.get(s["path"]))
    assert off["translation"]["enabled"] is False and off["translations"] == {}
    assert press(client, s).status_code == 424


def test_leaving_the_course_removes_the_translations(client, ai):
    s = spanish_dialogue(client, ai)
    ok(press(client, s))
    assert stored(s["attempt_id"])
    assert (
        client.delete(
            f"/api/v2/courses/{s['course']['id']}/students/{s['enrollment_id']}"
        ).status_code
        == 204
    )
    assert stored(s["attempt_id"]) == []


def test_records_and_logs_keep_none_of_the_dialogue(client, ai, recording, caplog):
    s = spanish_dialogue(client, ai)
    caplog.set_level(logging.DEBUG)
    ok(press(client, s))
    switch(client, s["student"])
    ai.replies.append({**NOT_MET, "reply_text": "¿Otra vez?"})
    ok(do(client, s["attempt_id"], "send_message", {"text": "Secreto dos."}))
    switch(client, s["teacher"])
    ai.answers.append(ProviderWait("PROVIDER_HTTP_500", 30))
    ok(press(client, s))
    events, audits = recording()
    calls = [data for name, _, data in events if name == "content_translation"]
    assert len(calls) == 2
    assert all(data["context"] is None and data["result"] is None for data in calls)
    # The teacher's own requests are recorded without their bodies; the tutor's calls (another
    # program) keep what they always kept.
    translating_events = [e for e in events if "translation" in e[0] or "/translations" in e[0]]
    kept = json.dumps([translating_events, audits], ensure_ascii=False)
    logged = "\n".join(r.getMessage() for r in caplog.records if "translat" in r.name)
    for secret in (SAID, rendered(SAID, "zh-Hant"), REPLY, "Secreto dos."):
        assert secret not in kept + logged


@pytest.mark.parametrize(
    ("teacher", "student", "said", "reply"),
    [
        ("en", "es", SAID, REPLY),
        ("es", "en", "I will not kill anyone.", "I see. What happens if you do nothing?"),
    ],
)
def test_the_tutor_is_translated_between_latin_languages(client, ai, teacher, student, said, reply):
    s = spanish_dialogue(client, ai, teacher, student, said, reply)
    before = ok(client.get(s["path"]))
    tutor = [m for m in before["attempt"]["messages"] if m["role"] == "tutor"][-1]
    assert tutor["text"] == reply and before["translation"]["untranslated_count"] >= 2

    after = ok(press(client, s))
    assert after["translation"]["untranslated_count"] == 0
    assert after["translations"][f"message:{tutor['id']}"] == {
        "status": "ready",
        "parts": {"text": rendered(reply, teacher)},
    }
    calls = len(ai.calls)
    ok(press(client, s))
    assert len(ai.calls) == calls


def test_a_tutor_in_the_teachers_own_language_is_not_asked(client, ai):
    s = spanish_dialogue(client, ai, teacher="es")
    ok(press(client, s))
    assert REPLY not in [text for items, _, _ in ai.calls for text in items.values()]


@pytest.mark.parametrize(
    "headers",
    [{"X-CSRF-Token": ""}, {"Origin": "https://evil.example"}],
)
def test_pressing_needs_the_token_and_the_origin(client, ai, headers):
    s = spanish_dialogue(client, ai)
    refused = client.post(s["path"] + "/translations", json={}, headers=headers)
    assert refused.status_code == 403, refused.text
    assert not ai.calls and stored(s["attempt_id"]) == []
