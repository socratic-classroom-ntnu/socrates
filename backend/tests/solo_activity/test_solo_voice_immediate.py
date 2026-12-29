"""Voice mode with a session whose audio goes out as it arrives (GPT-Live): the sound does not
wait for the sentence check, and what is stored still does."""

import pytest

from app.modules.ai_providers.service import VoiceConfig
from app.modules.solo_activity import voice_relay as vr
from tests.solo_activity.test_solo_voice_relay import (  # noqa: F401
    REPLY,
    _begin_at_real_time,
    begin,
    messages,
    play,
    student_says,
    voice_on,
    with_relay,
)

pytestmark = pytest.mark.usefixtures("voice_on")

A = "不能主動害人"
LIVE = VoiceConfig("openai", "gpt-live-1.2", "marin", "sk-test-live")


def sound(chunk):
    return vr.LiveEvent("audio", chunk)


def words(text):
    return vr.LiveEvent("output_text", text)


DONE = vr.LiveEvent("turn_complete")


def run(client, tutor, script):
    import asyncio

    from tests.solo_activity.test_solo_attempts_api import NOT_MET

    tutor[1].append(NOT_MET)
    attempt_id, h, _ = begin(client, tutor)

    async def immediate():
        h.live.immediate_audio = True
        await script(h, attempt_id)

    asyncio.run(with_relay(h, immediate))
    return h, attempt_id


def test_sound_goes_out_at_once_and_only_text_ends_the_sentence(client, tutor):
    async def script(h, attempt_id):
        # The sentence's words may come before or after the sound; sound alone stores nothing.
        await play(h, *student_says(A), sound(b"\x01\x02"))
        assert h.audio_out == [b"\x01\x02"] and messages(attempt_id) == []
        await play(h, words(REPLY), DONE)
        assert messages(attempt_id) == [("student", A), ("tutor", REPLY)]

    run(client, tutor, script)


def test_sound_still_waits_while_an_answer_to_a_summary_is_judged(client, tutor):
    async def script(h, attempt_id):
        h.relay.phase = "answer"
        await play(h, sound(b"\x01\x02"))
        assert h.audio_out == []

    run(client, tutor, script)


def test_a_free_reply_to_the_answer_of_a_summary_is_never_heard(client, tutor):
    async def script(h, attempt_id):
        h.relay.phase = "answer"
        await play(h, sound(b"\x01\x02"), words("好的，那就這樣。"), sound(b"\x03\x04"), DONE)
        assert h.audio_out == []
        assert messages(attempt_id) == []

    run(client, tutor, script)


def test_text_that_must_not_be_said_stops_the_sound_and_keeps_what_passed(client, tutor):
    async def script(h, attempt_id):
        await play(h, *student_says(A), sound(b"\x01\x02"), words(REPLY))
        await play(h, sound(b"\x03\x04"), words("off_topic: 1。"), sound(b"\x05\x06"))
        assert h.audio_out == [b"\x01\x02", b"\x03\x04"]
        assert {"type": "interrupted"} in h.json
        await h.relay.heard_from_browser(0, 0)  # what the browser answers to that
        await play(h, DONE)
        assert messages(attempt_id) == [("student", A), ("tutor", REPLY)]
        assert "off_topic" not in str(h.json) and h.live.cuts == []

    run(client, tutor, script)


def test_a_reply_with_no_text_still_stores_the_sentence(client, tutor):
    async def script(h, attempt_id):
        await play(h, sound(b"\x01\x02"), *student_says(A), DONE)
        assert messages(attempt_id)[0] == ("student", A)

    run(client, tutor, script)


def test_talked_over_before_its_text_came_is_not_stored_as_only_dots(client, tutor):
    async def script(h, attempt_id):
        await play(h, *student_says(A), sound(bytes(48000)))
        await play(h, vr.LiveEvent("interrupted"))
        await h.relay.heard_from_browser(0, 1000)
        await play(h, words(REPLY), DONE)
        tutor_line = messages(attempt_id)[1][1]
        assert tutor_line.endswith("⋯") and len(tutor_line) > 1
        assert tutor_line.removesuffix("⋯") in REPLY

    run(client, tutor, script)


def test_the_audit_row_names_gpt_live_and_usage_is_read_after_closing(client, tutor, monkeypatch):
    rows = []
    monkeypatch.setattr(vr, "record_direct_call_audit", lambda **row: rows.append(row))

    async def script(h, attempt_id):
        h.relay.voice = LIVE
        live, close = h.live, h.live.close

        async def closing():
            live.usage = {"seconds": 12}
            await close()

        live.close = closing
        live.audit_adapter = "openai_live"

    run(client, tutor, script)
    assert rows[0]["binding"] == {"adapter": "openai_live", "model": "gpt-live-1.2"}
    assert rows[0]["audit"]["token_usage"] == {"seconds": 12}
