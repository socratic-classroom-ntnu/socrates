"""Private tutor ratings must never become speech, captions or dialogue history."""

import asyncio

import pytest

from app.modules.llm_runtime import iron_rules
from app.modules.solo_activity import voice_relay as vr
from tests.solo_activity.test_solo_attempts_api import OPENING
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

    asyncio.run(with_relay(h, script))
    assert h.audio_out == []
    assert _captions(h) == []
    assert messages(attempt_id) == [("student", STUDENT)]
    assert len(tutor[0]) == 1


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
    [(STUDENT, REPLY), ("11001100", "你為什麼選了二進位的 11001100？")],
)
def test_ordinary_speech_and_binary_discussion_pass_through(client, tutor, student, reply):
    attempt_id, h, _ = begin(client, tutor)
    tutor[1].append(OPENING)

    async def script():
        await play(h, *student_says(student), *socrates_says(reply))
        assert vr.LEAK_NOTE not in h.live.texts

    asyncio.run(with_relay(h, script))
    assert h.audio_out == [b"\x01\x02"]
    assert _captions(h) == [reply]
    assert messages(attempt_id) == [("student", student), ("tutor", reply)]


@pytest.mark.parametrize("locale", ["zh-Hant", "zh-Hans", "en", "es"])
def test_voice_role_keeps_safety_and_does_not_ask_for_private_fields(locale):
    instruction = vr.system_instruction("討論公平", locale)
    assert "討論公平" in instruction and "停止討論並請學生找老師" in instruction
    for private in ("guard", "flags", "off_topic", "danger_tendency", "self_corrected"):
        assert private not in instruction
        assert private in iron_rules.rules_for("solo_tutor")


def test_a_rating_in_the_same_fragment_cannot_enter_the_saved_reply(client, tutor):
    attempt_id, h, _ = begin(client, tutor)
    tutor[1].append(OPENING)

    async def script():
        await play(h, *student_says(STUDENT), *socrates_says(REPLY + "11001100。"))
        assert vr.LEAK_NOTE not in h.live.texts

    asyncio.run(with_relay(h, script))
    assert _captions(h) == [REPLY]
    assert h.audio_out == []
    assert messages(attempt_id) == [("student", STUDENT), ("tutor", REPLY)]
