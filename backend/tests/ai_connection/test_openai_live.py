"""OpenAI GPT-Live as a voice model session: audio at once, text after the student's sentence.

A fake WebSocket records what the session sends and plays a script of server events; a fake clock
moves with the script. Nothing leaves the machine.
"""

import array
import asyncio
import base64
import json

import pytest

from app.modules.ai_providers import openai_live as live
from app.modules.ai_providers.service import VoiceConfig

CONFIG = VoiceConfig("openai", "gpt-live-1.2", "marin", "sk-test-live-9999")
TONE = array.array("h", [2000] * 2400).tobytes()  # 100 ms of speech
SILENCE = bytes(4800)


class Clock:
    def __init__(self) -> None:
        self.now = 100.0

    def __call__(self) -> float:
        return self.now


class FakeSocket:
    def __init__(self, clock: Clock):
        self.clock = clock
        self.sent: list[dict] = []
        self.script: list[dict] = [{"type": "session.started"}]
        self.closed = False

    async def send(self, raw: str) -> None:
        self.sent.append(json.loads(raw))

    async def recv(self) -> str:
        if not self.script:
            raise AssertionError("the session waited for an event the script does not have")
        message = self.script.pop(0)
        if message["type"] == "session.output_audio.delta":
            self.clock.now += 0.1
        return json.dumps(message)

    def __aiter__(self):
        return self

    async def __anext__(self) -> str:
        if not self.script:
            raise StopAsyncIteration
        return await self.recv()

    async def close(self) -> None:
        self.closed = True

    def appended(self, channel="instructions") -> list[str]:
        return [m["content"] for m in self.sent if m["type"] == f"session.{channel}.append"]


def opened(locale="zh-Hant", instruction="你是蘇格拉底"):
    clock = Clock()
    socket = FakeSocket(clock)
    seen: dict = {}

    async def connect(url, *, additional_headers=None, **_):
        seen.update(url=url, headers=additional_headers)
        return socket

    session = asyncio.run(
        live.open_session(CONFIG, instruction, locale, connect=connect, clock=clock)
    )
    return session, socket, seen


def play(session, socket, *script) -> list:
    """The events those server messages produce, as (kind, data) with runs of audio merged."""
    for step in script:
        socket.script += step if isinstance(step, list) else [step]

    async def run():
        return [event async for event in session.events()]

    out: list = []
    for event in asyncio.run(run()):
        kind = event.kind
        if kind == "audio" and out and out[-1][0] == "audio":
            continue
        data = "" if kind == "audio" else event.data or ""
        out.append((kind, data))
    return out


def audio(pcm: bytes, times: int) -> list[dict]:
    delta = base64.b64encode(pcm).decode()
    return [{"type": "session.output_audio.delta", "delta": delta}] * times


def heard(text: str, start: int, side="input") -> dict:
    return {
        "type": f"session.{side}_transcript.delta",
        "delta": text,
        "start_ms": start,
        "end_ms": start + 200,
    }


def said(text: str) -> dict:
    return heard(text, 0, "output")


def test_only_live_models_are_live():
    assert live.is_live_model("gpt-live-1.2")
    assert not live.is_live_model("gpt-realtime")
    assert not live.is_live_model("gpt-live-transcribe")


@pytest.mark.parametrize(
    ("locale", "words"),
    [("zh-Hant", "繁體中文"), ("zh-Hans", "简体中文"), ("en", "English"), ("es", "español")],
)
def test_open_states_the_language_and_keeps_the_key_in_the_header(locale, words):
    session, socket, seen = opened(locale)
    start = socket.sent[0]["session"]
    assert start["instructions"].startswith("你是蘇格拉底") and words in start["instructions"]
    assert start["speech_eagerness"] == "low" and start["model"] == "gpt-live-1.2"
    assert seen["headers"] == {"Authorization": f"Bearer {CONFIG.api_key}"}
    assert CONFIG.api_key not in seen["url"] + json.dumps(socket.sent)
    assert session.immediate_audio is True


def test_a_turn_hands_audio_at_once_and_text_after_the_students_sentence():
    session, socket, _ = opened()
    out = play(
        session,
        socket,
        audio(SILENCE, 5),
        heard("我覺得", 0),
        audio(TONE, 1),
        said("為什麼"),
        heard("應該轉", 200),  # the end of the sentence, arriving after the reply began
        audio(TONE, 10),
        audio(SILENCE, 15),
    )
    assert out == [
        ("audio", ""),
        ("input_text", "我覺得應該轉"),
        ("output_text", "為什麼"),
        ("audio", ""),
        ("turn_complete", ""),
    ]


def test_talking_over_drops_the_rest_and_ends_that_reply():
    session, socket, _ = opened()
    out = play(session, socket, audio(TONE, 10), heard("等一下", 700))
    assert out == [("audio", ""), ("interrupted", "")]
    asyncio.run(session.cut(500, "你認為"))
    assert "你認為" in socket.appended("thinking")[0]
    out = play(session, socket, said("應該"), audio(TONE, 3), audio(SILENCE, 5))
    assert out == [("output_text", "應該"), ("turn_complete", ""), ("input_text", "等一下")]


def test_speech_after_socrates_finished_is_an_answer_not_an_interruption():
    session, socket, _ = opened()
    out = play(session, socket, audio(TONE, 5), said("好嗎"), audio(SILENCE, 7), heard("好", 1200))
    assert [kind for kind, _ in out] == ["audio", "output_text", "audio", "turn_complete"]


def test_a_readout_pause_does_not_end_the_reply():
    session, socket, _ = opened()
    text = "請照著念出下面這段話：\n「第一句話在這裡。第二句話也在這裡。」"
    asyncio.run(session.send_text(text))
    assert socket.appended() == [text]
    out = play(session, socket, audio(TONE, 5), said("第一句話在這裡。"), audio(SILENCE, 25))
    assert ("turn_complete", "") not in out
    out = play(session, socket, audio(TONE, 5), said("第二句話也在這裡。"), audio(SILENCE, 15))
    assert out[-1] == ("turn_complete", "")


def test_a_long_readout_goes_in_order_one_piece_after_the_other():
    session, socket, _ = opened()
    sentences = [f"這是第{i}句，" + "想" * 100 + "。" for i in range(5)]
    asyncio.run(session.send_text(f"請照著念出：\n「{''.join(sentences)}」"))
    ends = []
    while True:
        assert len(socket.appended()) == len(ends) + 1  # the next waits for this one
        piece = socket.appended()[-1]
        body = piece[piece.index("「") + 1 : -1]
        out = play(session, socket, audio(TONE, 5), said(body), audio(SILENCE, 15))
        ends.append(body)
        if ("turn_complete", "") in out:
            break
    assert len(ends) == 3 and "".join(ends) == "".join(sentences)
    assert all(live._tokens(piece) <= 500 for piece in socket.appended())


def test_cut_abandons_the_pieces_not_yet_read():
    session, socket, _ = opened()
    asyncio.run(session.send_text("請照著念出：\n「" + "想。" * 400 + "」"))
    play(session, socket, audio(TONE, 5))
    asyncio.run(session.cut(300, "想"))
    out = play(session, socket, audio(SILENCE, 20))
    assert out == [("turn_complete", "")] and len(socket.appended()) == 1


def test_disconnect_ends_the_events_and_an_error_closes_the_socket():
    session, socket, _ = opened()
    assert play(session, socket) == []
    session, socket, _ = opened()
    assert play(session, socket, {"type": "error"}, audio(TONE, 1)) == []
    assert socket.closed


def test_close_reads_the_final_usage_when_nobody_else_is_reading():
    session, socket, _ = opened()
    socket.script = [{"type": "session.closed", "usage": {"seconds": 12}}]
    asyncio.run(session.close())
    assert socket.sent[-1] == {"type": "session.close"}
    assert session.usage == {"seconds": 12} and socket.closed


def test_an_error_at_open_raises_its_code():
    clock = Clock()
    socket = FakeSocket(clock)
    socket.script = [
        {"type": "error", "error": {"code": "model_not_found", "param": "session.model"}}
    ]

    async def connect(*_, **__):
        return socket

    with pytest.raises(live.LiveError) as failure:
        asyncio.run(live.open_session(CONFIG, "", "en", connect=connect, clock=clock))
    assert failure.value.code == "model_not_found" and failure.value.param == "session.model"
    assert socket.closed


def test_text_of_sound_already_played_comes_before_the_interruption():
    session, socket, _ = opened()
    out = play(session, socket, audio(TONE, 10), said("你認為"), heard("等一下", 700))
    assert [kind for kind, _ in out][-2:] == ["output_text", "interrupted"]


def test_responding_from_the_request_until_the_reply_ends():
    session, socket, _ = opened()
    assert not session.responding
    asyncio.run(session.send_text("念這個"))
    assert session.responding
    play(session, socket, audio(TONE, 3), audio(SILENCE, 15))
    assert not session.responding
    assert session.speech_ended is None
    asyncio.run(session.send_audio(array.array("h", [2000] * 320).tobytes()))
    assert session.speech_ended == session.clock()


def loud(session, clock_step=0.5, seconds=20):
    for _ in range(int(seconds / clock_step)):
        asyncio.run(session.send_audio(array.array("h", [2000] * 320).tobytes()))
        session.clock.now += clock_step


def test_a_noisy_room_stops_counting_as_the_student_speaking():
    session, _, _ = opened()
    loud(session, seconds=2)
    assert session.input_pending
    loud(session)
    assert not session.input_pending


def test_a_dropped_reply_ends_even_if_speech_goes_on():
    session, socket, _ = opened()
    play(session, socket, audio(TONE, 10), heard("等一下", 700))
    out = play(session, socket, audio(TONE, 40))
    kinds = [kind for kind, _ in out]
    assert "turn_complete" in kinds and kinds[-1] == "audio"


def test_nodding_along_does_not_stop_the_reply():
    session, socket, _ = opened()
    out = play(session, socket, audio(TONE, 10), heard("嗯嗯", 700), audio(TONE, 5))
    assert out == [("audio", "")]
    out = play(session, socket, audio(SILENCE, 15))
    assert out[-2:] == [("turn_complete", ""), ("input_text", "嗯嗯")]


def test_a_cut_of_an_earlier_reply_leaves_this_one():
    session, socket, _ = opened()
    play(session, socket, audio(TONE, 3))
    asyncio.run(session.cut(5000, "上一句"))
    assert play(session, socket, audio(TONE, 3)) == [("audio", "")]


def test_a_nod_during_a_readout_is_dropped_and_a_later_yes_is_kept():
    session, socket, _ = opened()
    asyncio.run(session.send_text("請念：「這樣說對嗎」"))
    out = play(session, socket, audio(TONE, 10), said("這樣說對嗎"), heard("嗯", 0))
    out += play(session, socket, audio(SILENCE, 15), heard("對", 0))
    session.clock.now += 3
    out += play(session, socket, audio(SILENCE, 1))
    assert [data for kind, data in out if kind == "input_text"] == ["對"]
