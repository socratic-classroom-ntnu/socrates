"""Private practice deletion retains records and revokes access."""

import asyncio
import time
from threading import get_ident

import pytest
from sqlalchemy import select

from app.modules.ai_providers import classroom_gateway
from app.modules.course_management.repositories import Activity, ActivityRevision
from app.modules.identity_access.repositories import Account
from app.modules.platform import storage
from app.modules.platform.errors import DomainError
from app.modules.solo_activity import service, voice_relay, voice_turns
from app.modules.solo_activity.repositories import SoloAttempt, SoloMessage, SoloSummarySource
from tests.course_management.conftest import user
from tests.solo_activity.test_practice_api import (
    count,
    listing,
    speak,
    start,
)
from tests.solo_activity.test_solo_attempts_api import (
    NOT_MET,
    do,
    setup,
    start as start_course_attempt,
)
from tests.solo_activity.test_solo_voice_relay import FakeLive
from tests.solo_activity.voice_connection import GEMINI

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
    activity_url = f"/api/v2/solo/activities/{activity_id}"
    response = client.get(activity_url)
    assert (response.status_code, response.json()) == (404, {"detail": "PRACTICE_ACTIVITY_DELETED"})
    response = start_course_attempt(client, activity_id)
    assert (response.status_code, response.json()) == (404, {"detail": "ACTIVITY_NOT_FOUND"})
    for response in (
        client.get(f"/api/v2/solo/attempts/{attempt_id}"),
        do(client, attempt_id, "send_message", {"text": "不能主動害人"}),
        do(client, attempt_id, "send_message"),
    ):
        assert (response.status_code, response.json()) == NOT_FOUND
    user(client, "otherstudent")
    for url in (activity_url, "/api/v2/solo/activities/missing"):
        response = client.get(url)
        assert (response.status_code, response.json()) == (404, {"detail": "ACTIVITY_NOT_FOUND"})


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


def prepare_turn(account_id, attempt_id, timestamp):
    with storage.transaction() as db:
        account = db.get(Account, account_id)
        return voice_turns.begin_turn(db, account, attempt_id, "不能主動害人", timestamp)


async def heard():
    return "你會怎麼區分主動和被動？"


@pytest.mark.asyncio
async def test_voice_first_student_turn_uses_practice_quota_once(
    client, student, at, tutor, monkeypatch
):
    monkeypatch.setenv("SOCRATES_PRACTICE_DAILY_LIMIT", "1")
    opened = start(client).json()
    assert listing(client)["quota"]["used_today"] == 0
    for _ in range(2):
        tutor[1].append(NOT_MET)
        prepared = prepare_turn(student["id"], opened["attempt_id"], at["now"])
        step = await voice_turns.finish_turn(prepared, heard())
        assert step.view["messages"][-1]["text"] == await heard()
        assert listing(client)["quota"]["used_today"] == 1


def new_relay(student, opened, at):
    messages = []
    audio_out = []
    live = FakeLive("", "zh-Hant")

    async def open_live(_instruction, _locale):
        return live

    async def send_json(message):
        messages.append(message)

    async def send_audio(audio):
        audio_out.append(audio)

    relay = voice_relay.VoiceRelay(
        account_id=student["id"],
        attempt_id=opened["attempt_id"],
        open_live=open_live,
        voice=GEMINI,
        send_json=send_json,
        send_audio=send_audio,
        clock=lambda: at["now"],
    )
    return relay, live, messages, audio_out


@pytest.mark.asyncio
@pytest.mark.parametrize("refusal", ["practice_quota", "unavailable"])
async def test_voice_refuses_next_operation_without_caption(
    client, student, at, tutor, monkeypatch, refusal
):
    monkeypatch.setenv("SOCRATES_PRACTICE_DAILY_LIMIT", "1")
    opened = start(client).json()
    relay, live, messages, _ = new_relay(student, opened, at)
    await relay.start()
    assert listing(client)["quota"]["used_today"] == 0
    if refusal == "practice_quota":
        other = start(client, "ship-of-theseus").json()
        speak(client, tutor, other)
    else:
        assert delete(client, opened["attempt_id"]).status_code == 204
    await live.queue.put(voice_relay.LiveEvent("input_text", "不能主動害人"))
    await live.queue.put(voice_relay.LiveEvent("output_text", "這句不應播出。"))
    try:
        assert await asyncio.wait_for(relay.run(), timeout=3) == refusal
        assert messages == [
            {
                "type": "to_typing",
                "reason": refusal,
                "text": voice_relay.TO_TYPING_TEXT[refusal],
            }
        ]
        with storage.transaction() as db:
            assert (
                db.scalar(select(SoloMessage).where(SoloMessage.attempt_id == opened["attempt_id"]))
                is None
            )
    finally:
        await relay.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("direction", ["microphone", "buffered_reply"])
async def test_audio_chunks_skip_visibility_reads_and_stop_after_deletion_poll(
    client, student, at, direction, monkeypatch
):
    opened = start(client).json()
    relay, live, messages, audio_out = new_relay(student, opened, at)
    await relay.start()
    checks = 0
    ensure_visible = relay._ensure_visible

    async def check():
        nonlocal checks
        checks += 1
        await ensure_visible()

    monkeypatch.setattr(relay, "_ensure_visible", check)
    try:
        if direction == "microphone":
            await relay.from_browser(b"before deletion")
            await relay.from_browser(b"more audio")
            assert live.audio_in == [b"before deletion", b"more audio"]
            assert checks == 0
        else:
            await relay._on_event(voice_relay.LiveEvent("audio", b"a" * 1000))
            await relay._on_event(voice_relay.LiveEvent("audio", b"b" * 1000))
            await relay._on_event(voice_relay.LiveEvent("audio", b"b" * 30000))
            await relay._on_event(voice_relay.LiveEvent("output_text", "你會怎麼想？"))
            assert audio_out == [b"a" * 1000, b"b" * 1000]
            assert checks == 1  # The caption is checked once, regardless of the audio chunks.

        assert delete(client, opened["attempt_id"]).status_code == 204
        before_poll = checks

        async def poll(delay):
            assert delay == 1.0

        await asyncio.wait_for(relay.watch(sleep=poll), timeout=3)
        assert checks == before_poll + 1
        if direction == "microphone":
            await relay.from_browser(b"after deletion")
            assert live.audio_in == [b"before deletion", b"more audio"]
        else:
            await relay._release(whole=True)
            assert audio_out == [b"a" * 1000, b"b" * 1000]
        assert checks == before_poll + 1
        assert [message["reason"] for message in messages if message["type"] == "to_typing"] == [
            "unavailable"
        ]
    finally:
        await relay.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["text", "voice", "extension", "final"])
async def test_delete_while_provider_is_running_blocks_completion(
    client, student, at, monkeypatch, kind
):
    entered, released = asyncio.Event(), asyncio.Event()
    calls = 0

    async def generate(_binding, _messages, _schema, _on_delta):
        nonlocal calls
        calls += 1
        entered.set()
        await asyncio.wait_for(released.wait(), timeout=3)
        if kind in ("extension", "final"):
            raise RuntimeError("scripted failure")
        return NOT_MET, {}

    monkeypatch.setattr(classroom_gateway, "generate", generate)
    opened = start(client).json()
    prepared = prepare_turn(student["id"], opened["attempt_id"], at["now"])
    if kind == "voice":
        completion = voice_turns.finish_turn(prepared, heard())
    else:
        if kind in ("extension", "final"):
            prepared[kind] = True
        completion = service.finish_action(prepared)
    task = asyncio.create_task(completion)
    try:
        await asyncio.wait_for(entered.wait(), timeout=3)
        assert delete(client, opened["attempt_id"]).status_code == 204
    finally:
        released.set()
    with pytest.raises(DomainError, match="SOLO_ATTEMPT_NOT_FOUND"):
        await asyncio.wait_for(task, timeout=3)
    assert calls == 1
    assert count(SoloMessage) == 1
    assert listing(client)["quota"]["used_today"] == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["text", "stance", "final", "voice_placement"])
async def test_deleted_attempt_does_not_launch_a_prepared_provider_call(
    client, student, at, tutor, kind
):
    opened = start(client).json()
    prepared = prepare_turn(student["id"], opened["attempt_id"], at["now"])
    assert delete(client, opened["attempt_id"]).status_code == 204
    if kind == "text":
        with pytest.raises(DomainError, match="SOLO_ATTEMPT_NOT_FOUND"):
            await service.finish_action(prepared)
    elif kind == "voice_placement":
        voice_turns._place_later({**prepared, "stance": True})
        await asyncio.gather(*voice_turns.placements)
    else:
        await service.write_deferred({**prepared, kind: True})
    assert tutor[0] == []
    assert count(SoloMessage) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("paused_at", ["visibility_read", "provider_open"])
async def test_voice_does_not_keep_a_new_model_after_watcher_notices_deletion(
    client, student, at, monkeypatch, paused_at
):
    opened = start(client).json()
    relay, live, messages, _ = new_relay(student, opened, at)
    await relay.start()
    paused = asyncio.Event()
    resume = asyncio.Event()
    ensure_visible = relay._ensure_visible
    next_live = FakeLive("", "zh-Hant")
    opened_again = False

    async def pause():
        paused.set()
        await resume.wait()

    async def open_next(_instruction, _locale):
        nonlocal opened_again
        opened_again = True
        if paused_at == "provider_open":
            await pause()
        return next_live

    async def pause_after_read():
        await ensure_visible()
        if paused_at == "visibility_read":
            await pause()

    async def poll(_delay):
        pass

    monkeypatch.setattr(relay, "_ensure_visible", pause_after_read)
    monkeypatch.setattr(relay, "open_live", open_next)
    opening = asyncio.create_task(relay._open("下一個情境"))
    try:
        await asyncio.wait_for(paused.wait(), timeout=3)
        assert delete(client, opened["attempt_id"]).status_code == 204
        await asyncio.wait_for(relay.watch(sleep=poll), timeout=3)
        assert messages[-1]["reason"] == "unavailable"
    finally:
        resume.set()
        result = await asyncio.wait_for(opening, timeout=3)
        await relay.close()
    assert result is None
    assert opened_again == (paused_at == "provider_open")
    assert next_live.closed == opened_again
    assert live.closed


@pytest.mark.asyncio
async def test_provider_visibility_query_runs_off_the_event_loop(
    client, student, at, tutor, monkeypatch
):
    opened = start(client).json()
    prepared = prepare_turn(student["id"], opened["attempt_id"], at["now"])
    loop_thread = get_ident()
    checked_on = []
    ensure_visible = service.practice_records.ensure_visible

    def check(db, row):
        checked_on.append(get_ident())
        ensure_visible(db, row)

    monkeypatch.setattr(service.practice_records, "ensure_visible", check)
    tutor[1].append(NOT_MET)
    assert await service._call_tutor(prepared) is not None
    assert len(checked_on) == 1
    assert checked_on[0] != loop_thread


@pytest.mark.asyncio
async def test_deletion_between_iron_rule_generations_prevents_retry(
    client, student, at, monkeypatch
):
    opened = start(client).json()
    prepared = prepare_turn(student["id"], opened["attempt_id"], at["now"])
    calls = 0

    async def generate(_binding, _messages, _schema, _on_delta):
        nonlocal calls
        calls += 1
        if calls == 1:
            assert delete(client, opened["attempt_id"]).status_code == 204
        return {**NOT_MET, "guard": "off_topic", "reply_text": "這是我的回答。"}, {}

    monkeypatch.setattr(classroom_gateway, "generate", generate)
    with pytest.raises(DomainError, match="SOLO_ATTEMPT_NOT_FOUND"):
        await service.finish_action(prepared)
    assert calls == 1
    assert count(SoloMessage) == 1


@pytest.mark.asyncio
async def test_private_practice_is_looked_up_before_every_sentence(
    client, student, at, tutor, monkeypatch
):
    """Unlike an ordinary course (SEEN_SECONDS), no earlier answer is reused: the sentence right
    after the delete is not shown."""
    opened = start(client).json()
    relay, live, messages, audio_out = new_relay(student, opened, at)
    await relay.start()
    looks = 0
    real = service.ensure_prepared_attempt_visible

    async def look(prepared):
        nonlocal looks
        looks += 1
        await real(prepared)

    monkeypatch.setattr(service, "ensure_prepared_attempt_visible", look)
    try:
        await relay._on_event(voice_relay.LiveEvent("audio", b"a" * 30000))
        await relay._on_event(voice_relay.LiveEvent("output_text", "第一句。"))
        await relay._on_event(voice_relay.LiveEvent("output_text", "第二句。"))
        assert looks == 2
        sent = (len(messages), len(audio_out))
        assert delete(client, opened["attempt_id"]).status_code == 204
        with pytest.raises(DomainError, match="SOLO_ATTEMPT_NOT_FOUND"):
            await relay._on_event(voice_relay.LiveEvent("output_text", "第三句。"))
        assert (len(messages), len(audio_out)) == sent
    finally:
        await relay.close()
