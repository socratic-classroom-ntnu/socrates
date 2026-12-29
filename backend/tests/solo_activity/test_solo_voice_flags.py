"""Private tutor ratings must never become speech, captions or dialogue history."""

import asyncio
from typing import get_args

import pytest

from app.modules.llm_runtime import iron_rules
from app.modules.llm_runtime.contracts import Guard, SoloFlags
from app.modules.solo_activity import service
from app.modules.solo_activity import voice_relay as vr
from tests.solo_activity.test_solo_attempts_api import OPENING
from tests.solo_activity.test_solo_voice_no_wait import until
from tests.solo_activity.test_solo_voice_relay import (
    REPLY,
    begin,
    messages,
    play,
    said,
    socrates_says,
    student_says,
    with_relay,
)
from tests.solo_activity.test_solo_voice_relay import voice_on  # noqa: F401 (fixture)

pytestmark = pytest.mark.usefixtures("voice_on")
STUDENT = "不能主動害人"


def _captions(h):
    return [m["text"] for m in h.json if m["type"] == "caption"]


@pytest.mark.parametrize(
    "chunks",
    [
        ("11001100",),
        ("1100", "1100", "10"),
        ("flags: 1100110010",),
        ('{"flags":[1,1,0,0,1,1,0,0,1,0]}',),
        ('{"flags":"11001100"}',),
        ('{"flags":[1,1,0,0,1,1,0,0],"guard":false}',),
        ("１１００１１００。",),
        ("1 1 0 0 1 1 0 0",),
    ],
)
def test_rating_alone_is_withheld_and_only_retried_once(client, tutor, chunks):
    attempt_id, h, _ = begin(client, tutor)
    tutor[1].append(OPENING)

    async def script():
        for event in (
            *student_says(STUDENT),
            vr.LiveEvent("audio", b"\x09"),
            *(vr.LiveEvent("output_text", part) for part in chunks),
            vr.LiveEvent("turn_complete"),
        ):
            await h.live.queue.put(event)
        await said(h, vr.LEAK_NOTE)
        for event in socrates_says("11001100"):
            await h.live.queue.put(event)
        fallback = iron_rules.fallback_text("solo_tutor")
        await said(h, vr.READ_VERBATIM.format(fallback))
        assert h.live.texts.count(vr.LEAK_NOTE) == 1
        await play(h, *socrates_says("11001100"))
        assert h.relay.ended == "error"
        assert h.relay.pending is None

    async def whole():
        await with_relay(h, script)
        await until(lambda: not service._judging, "the given-up sentence judged")

    asyncio.run(whole())
    assert h.audio_out == []
    assert _captions(h) == []
    assert messages(attempt_id) == [("student", STUDENT)]
    # The turn, then one try at the flags of the sentence it gave up (no reply scripted here).
    assert len(tutor[0]) == 2


def test_trailing_rating_does_not_restart_a_spoken_question(client, tutor):
    attempt_id, h, _ = begin(client, tutor)
    tutor[1].append(OPENING)
    spoken = b"\x01\x02"

    async def script():
        # Release one chunk before the rating arrives, leaving the safety buffer full.
        await play(
            h,
            *student_says(STUDENT),
            vr.LiveEvent("audio", spoken),
            vr.LiveEvent("audio", bytes(vr.HOLD_BACK_BYTES)),
            vr.LiveEvent("output_text", REPLY),
        )
        assert h.audio_out == [spoken]
        await play(h, *socrates_says("\n11001100", b"\x09"))
        assert vr.LEAK_NOTE not in h.live.texts

    asyncio.run(with_relay(h, script))
    assert h.audio_out == [spoken]
    assert _captions(h) == [REPLY]
    assert ["蘇格拉底", REPLY] in h.relay.history
    assert messages(attempt_id) == [("student", STUDENT), ("tutor", REPLY)]


@pytest.mark.parametrize(
    ("student", "reply"),
    [
        (STUDENT, REPLY),
        ("11001100", "你為什麼選了二進位的 11001100？"),
        (STUDENT, "How would you convert binary 11001100?"),
        (STUDENT, "¿Qué significa el número binario 11001100?"),
        (STUDENT, "二进制 11001100。"),
        (STUDENT, "我聽到了 110011001。"),
        (STUDENT, "The guard: a person at the gate."),
        (STUDENT, "2026 年的 100 和 101 相差 50% 嗎？"),
    ],
)
def test_ordinary_speech_and_binary_discussion_pass_through(client, tutor, student, reply):
    attempt_id, h, _ = begin(client, tutor)
    tutor[1].append(OPENING)

    async def script():
        await play(h, *student_says(student), *socrates_says(reply))
        assert vr.LEAK_NOTE not in h.live.texts

    asyncio.run(with_relay(h, script))
    assert h.audio_out == [b"\x01\x02"]
    reply = vr.to_script(reply, h.relay.locale)
    assert _captions(h) == [reply]
    assert messages(attempt_id) == [("student", student), ("tutor", reply)]


@pytest.mark.parametrize("locale", ["zh-Hant", "zh-Hans", "en", "es"])
def test_voice_role_keeps_safety_and_does_not_ask_for_private_fields(locale):
    instruction = vr.system_instruction("討論公平", locale)
    assert "討論公平" in instruction and "停止討論並請學生找老師" in instruction
    for private in ("guard", "flags", "off_topic", "danger_tendency", "self_corrected"):
        assert private not in instruction
        assert private in iron_rules.rules_for("solo_tutor")


@pytest.mark.parametrize(
    "chunks",
    [
        (REPLY + "11001100。",),
        ("「好」11001100",),
        ("（好）", "11001100"),
        ("“OK”1100110010",),
        ("(OK)11001100",),
        ("我聽到了 11001100",),
        ("我覺得很有趣，1100", "1100。", "為什麼呢？"),
        ("off_", "topic: 0"),
        ("gave_reason=1",),
        ('"guard": "on_topic"',),
        ('{"guard": "off_topic", "flags": {}}',),
        ("好，我懂了，", "１１００１１００１０"),
    ],
)
def test_no_audio_released_retries_without_saving_a_silent_reply(client, tutor, chunks):
    attempt_id, h, _ = begin(client, tutor)
    tutor[1].append(OPENING)

    async def script():
        for event in (
            *student_says(STUDENT),
            vr.LiveEvent("audio", b"\x09"),
            *(vr.LiveEvent("output_text", part) for part in chunks),
            vr.LiveEvent("turn_complete"),
        ):
            await h.live.queue.put(event)
        await said(h, vr.LEAK_NOTE)
        assert h.audio_out == [] and _captions(h) == []
        assert h.relay.history[-1] == ["學生", STUDENT]
        await play(h, *socrates_says(REPLY))

    asyncio.run(with_relay(h, script))
    assert _captions(h) == [REPLY]
    assert h.audio_out == [b"\x01\x02"]
    assert messages(attempt_id) == [("student", STUDENT), ("tutor", REPLY)]


def test_rating_rolls_back_caption_ahead_of_audio_to_the_spoken_prefix(client, tutor):
    attempt_id, h, _ = begin(client, tutor)
    tutor[1].append(OPENING)
    spoken = b"\x01\x02"

    async def script():
        await play(
            h,
            *student_says(STUDENT),
            vr.LiveEvent("audio", spoken),
            vr.LiveEvent("audio", bytes(vr.HOLD_BACK_BYTES)),
            vr.LiveEvent("output_text", REPLY),
            vr.LiveEvent("output_text", "再想一想。"),
            *socrates_says("這裡，11001100。", b"\x09"),
        )
        assert vr.LEAK_NOTE not in h.live.texts

    asyncio.run(with_relay(h, script))
    assert h.audio_out == [spoken]
    captions = [m["text"] for m in h.json if m["type"] in ("caption", "cut")]
    assert captions[-1] == REPLY
    assert not any("11001100" in text for text in captions)
    assert h.relay.history[-1] == ["蘇格拉底", REPLY]
    assert messages(attempt_id) == [("student", STUDENT), ("tutor", REPLY)]


@pytest.mark.parametrize("key", SoloFlags.model_fields)
def test_each_individual_rating_field_is_private(key):
    assert vr._has_rating(f'{{"{key}": 0}}')
    assert vr._has_rating(f"{key}=1")
    assert not vr._has_rating(f"How would you define {key}?")


@pytest.mark.parametrize("guard", get_args(Guard))
def test_guard_assignments_are_private(guard):
    assert vr._has_rating(f'"guard": "{guard}"')


@pytest.mark.parametrize(
    "text",
    [
        "你剛提到二進位。11001100。",
        "我聽到了11001100",
        "討論二進位\n11001100",
        'flags: " 11001100"',
        "你知道 binary 代表什麼？\n11001100",
        "請舉個例子，11001100。",
    ],
)
def test_a_binary_lesson_does_not_hide_a_separate_leak(text):
    assert vr._has_rating(text)


def test_silent_caption_is_retracted_before_retry(client, tutor):
    attempt_id, h, _ = begin(client, tutor)
    tutor[1].append(OPENING)

    async def script():
        for event in (
            *student_says(STUDENT),
            vr.LiveEvent("audio", b"\x09"),
            vr.LiveEvent("output_text", "好，我懂了。"),
            vr.LiveEvent("output_text", "gave_reason=1"),
            vr.LiveEvent("turn_complete"),
        ):
            await h.live.queue.put(event)
        await said(h, vr.LEAK_NOTE)
        assert h.audio_out == []
        assert [m["text"] for m in h.json if m["type"] == "cut"] == [""]
        assert h.relay.history[-1] == ["學生", STUDENT]
        await play(h, *socrates_says(REPLY))

    asyncio.run(with_relay(h, script))
    assert h.audio_out == [b"\x01\x02"]
    assert messages(attempt_id) == [("student", STUDENT), ("tutor", REPLY)]
