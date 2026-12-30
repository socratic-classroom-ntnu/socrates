"""The tutor's ten 0/1 flags must not reach a student at the end of its reply.

The typed tutor has written them into ``reply_text`` itself (「……？\\n\\n0 0 0 0 0 0 0 1 0 0」).
They are taken off before a reply is stored, and off older rows as they are read.
"""

import asyncio

import pytest
from sqlalchemy import select, update

from app.modules.llm_runtime import iron_rules
from app.modules.platform import storage
from app.modules.solo_activity import voice_relay as vr
from app.modules.solo_activity import voice_turns
from app.modules.solo_activity.repositories import SoloMessage
from tests.course_management.conftest import switch
from tests.solo_activity.test_solo_after_summary import TALK, talk, to_talking
from tests.solo_activity.test_solo_attention_marks import transcript as teacher_transcript
from tests.solo_activity.test_solo_attempts_api import (
    NOT_MET,
    OPENING,
    answer,
    do,
    ok,
    setup,
    start,
)
from tests.solo_activity.test_solo_voice_relay import (
    REPLY,
    begin as begin_voice,
    messages,
    play,
    student_says,
    with_relay,
)
from tests.solo_activity.test_solo_voice_relay import voice_on  # noqa: F401 (fixture)

QUESTION = "如果換成你認識的人，你的答案會一樣嗎？"
TAIL = "\n\n0 0 0 0 0 0 0 1 0 0"


def reply(text):
    return {**NOT_MET, "reply_text": text}


def stored(attempt_id, role="tutor"):
    """The column itself, not the ORM object: what is really in the database."""
    with storage.transaction() as db:
        return list(
            db.scalars(
                select(SoloMessage.text)
                .where(SoloMessage.attempt_id == attempt_id, SoloMessage.role == role)
                .order_by(SoloMessage.seq)
            )
        )


def shown(view, role="tutor"):
    return [m["text"] for m in view["messages"] if m["role"] == role]


def begin(client, tutor, text):
    s = setup(client)
    attempt_id = ok(start(client, s["activity_id"]))["id"]
    tutor[1].append(reply(text))
    return attempt_id, answer(client, attempt_id)


@pytest.mark.parametrize(
    "tail",
    [
        TAIL,
        "\n\n0001000000",
        " \n\n0000101100",
        "0001000000",
        " 0,0,0,1,0,0,0,0,0,0",
        "\n０００１００００００",
        "\n0、0、0、1、0、0、0、0、0、0。",
        "\n[0, 0, 0, 1, 0, 0, 0, 0, 0, 0]",
        "（0001000000）",
        "\n【0 0 0 1 0 0 0 0 0 0】",
        "\nflags: 0001000000",
    ],
)
def test_a_typed_reply_is_stored_and_shown_without_the_flags(client, tutor, tail):
    attempt_id, view = begin(client, tutor, QUESTION + tail)
    assert shown(view) == [QUESTION]
    assert stored(attempt_id) == [QUESTION]


def test_a_reply_that_is_only_flags_becomes_the_pull_back_sentence(client, tutor):
    attempt_id, view = begin(client, tutor, "0001000000")
    assert stored(attempt_id) == [iron_rules.fallback_text("solo_tutor")]
    assert shown(view) == stored(attempt_id)


def test_the_students_own_digits_are_kept(client, tutor):
    s = setup(client)
    attempt_id = ok(start(client, s["activity_id"]))["id"]
    tutor[1].append(OPENING)
    said = "我的答案是\n0001000000"
    view = answer(client, attempt_id, said)
    assert shown(view, "student") == [said]
    assert stored(attempt_id, "student") == [said]


@pytest.mark.parametrize(
    "text",
    [
        "燈的開關可以寫成二進位，例如 01000001",
        "In binary, the letter A is 01000001",
        "這個二進位是：\n01000001",
        "那一年是 2026",
        "可以打 0912345678",
        "如果要救的人數是 10000000",
        "如果獎金是一千萬（10000000）",
        "你會選 1 還是 0",
        "圓周率大約是 3.10000000",
        "如果代價是 100",
        "你寫的 0001000000，是想表達什麼？",
    ],
)
def test_ordinary_numbers_are_left_alone(client, tutor, text):
    attempt_id, view = begin(client, tutor, text)
    assert stored(attempt_id) == [text]
    assert shown(view) == [text]


def test_an_older_row_is_cleaned_for_readers_and_the_model_but_not_rewritten(client, tutor):
    s = setup(client)
    attempt_id = ok(start(client, s["activity_id"]))["id"]
    tutor[1].append(reply(QUESTION))
    answer(client, attempt_id)
    with storage.transaction() as db:
        db.execute(
            update(SoloMessage)
            .where(SoloMessage.attempt_id == attempt_id, SoloMessage.role == "tutor")
            .values(text=QUESTION + TAIL)
        )
    view = ok(client.get(f"/api/v2/solo/attempts/{attempt_id}"))
    assert shown(view) == [QUESTION]
    export = client.get(f"/api/v2/solo/attempts/{attempt_id}/export")
    assert export.status_code == 200
    assert QUESTION in export.text and "0 0 0" not in export.text

    calls, replies = tutor
    replies.append(NOT_MET)
    ok(do(client, attempt_id, "send_message", {"text": "我想想"}))
    assert "0 0 0 0 0 0 0 1 0 0" not in str(calls[-1])
    switch(client, s["teacher"])
    assert shown(ok(teacher_transcript(client, s, s["student"]))["attempt"])[0] == QUESTION
    assert stored(attempt_id)[0] == QUESTION + TAIL


@pytest.mark.parametrize("tail", ["\n\n000", "\n\n0 0 0", "\n\n0001000000"])
def test_talking_on_after_the_summary_drops_its_flags(client, tutor, tail):
    _, attempt_id, _ = to_talking(client, tutor)
    tutor[1].append({**TALK, "reply_text": TALK["reply_text"] + tail})
    view = talk(client, attempt_id)
    assert shown(view)[-1] == TALK["reply_text"]
    assert stored(attempt_id)[-1] == TALK["reply_text"]


@pytest.mark.usefixtures("voice_on")
@pytest.mark.parametrize("tail", [TAIL, "（0001000000）", "\n【0 0 0 1 0 0 0 0 0 0】"])
def test_voice_withholds_the_tail_and_keeps_what_was_said_before(client, tutor, tail):
    attempt_id, h, _ = begin_voice(client, tutor)
    tutor[1].append(OPENING)
    spoken = b"\x01\x02"

    async def script():
        await play(
            h,
            *student_says("不能主動害人"),
            vr.LiveEvent("audio", spoken),
            vr.LiveEvent("audio", bytes(vr.HOLD_BACK_BYTES)),
            vr.LiveEvent("output_text", REPLY),
            vr.LiveEvent("audio", b"\x09"),  # the digits being read out
            vr.LiveEvent("output_text", tail),
            vr.LiveEvent("turn_complete"),
        )

    asyncio.run(with_relay(h, script))
    assert h.audio_out == [spoken]
    assert messages(attempt_id) == [("student", "不能主動害人"), ("tutor", REPLY)]
    assert h.relay.history[-1] == ["蘇格拉底", REPLY]


def test_a_spoken_reply_of_only_flags_stores_no_tutor_message():
    assert voice_turns._add_reply(None, None, "0 0 0 1 0 0 0 0 0 0") is None
