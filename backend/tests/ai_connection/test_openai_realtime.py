"""OpenAI Realtime as a voice model session (後台 spec P48): the same LiveSession the relay uses.

A fake WebSocket records what the session sends and plays a script of server events; nothing
leaves the machine.
"""

import asyncio
import base64
import json

import pytest

from app.modules.ai_providers import openai_realtime as rt
from app.modules.ai_providers.gemini_live import LiveEvent
from app.modules.ai_providers.service import VoiceConfig

CONFIG = VoiceConfig("openai", "gpt-realtime", "marin", "sk-test-realtime-9999")


class FakeSocket:
    def __init__(self, script: list[dict]):
        self.sent: list[dict] = []
        self.script = list(script)
        self.closed = False

    async def send(self, raw: str) -> None:
        self.sent.append(json.loads(raw))

    async def recv(self) -> str:
        if not self.script:
            raise AssertionError("the session waited for an event the script does not have")
        return json.dumps(self.script.pop(0))

    def __aiter__(self):
        return self

    async def __anext__(self) -> str:
        if not self.script:
            raise StopAsyncIteration
        return json.dumps(self.script.pop(0))

    async def close(self) -> None:
        self.closed = True


class Connector:
    def __init__(self, socket: FakeSocket):
        self.socket = socket
        self.url = ""
        self.headers: dict = {}

    async def __call__(self, url, *, additional_headers=None, **_):
        self.url, self.headers = url, dict(additional_headers or {})
        return self.socket


OPENED = [{"type": "session.created"}, {"type": "session.updated"}]


def opened(script: list[dict], locale="zh-Hant", clock=None):
    socket = FakeSocket(OPENED + script)
    connector = Connector(socket)
    kwargs = {"connect": connector}
    if clock is not None:
        kwargs["clock"] = clock
    session = asyncio.run(rt.open_session(CONFIG, "你是蘇格拉底", locale, **kwargs))
    return session, socket, connector


def collect(session) -> list[LiveEvent]:
    async def run():
        return [event async for event in session.events()]

    return asyncio.run(run())


def audio_delta(data: bytes, item="item_a") -> dict:
    return {
        "type": "response.output_audio.delta",
        "item_id": item,
        "delta": base64.b64encode(data).decode(),
    }


# ---- 開啟 ------------------------------------------------------------------------------------


def test_open_sends_the_key_only_in_the_header_and_waits_for_session_updated():
    session, socket, connector = opened([])
    assert CONFIG.api_key not in connector.url
    assert connector.url == "wss://api.openai.com/v1/realtime?model=gpt-realtime"
    assert connector.headers["Authorization"] == f"Bearer {CONFIG.api_key}"
    (update,) = socket.sent
    assert update["type"] == "session.update"
    assert update["session"]["instructions"] == "你是蘇格拉底"
    assert update["session"]["audio"]["output"]["voice"] == "marin"
    assert socket.script == []  # it read up to session.updated before returning


@pytest.mark.parametrize(
    ("locale", "language"), [("zh-Hant", "zh"), ("zh-Hans", "zh"), ("en", "en"), ("es", "es")]
)
def test_session_update_sets_audio_format_transcription_and_vad(locale, language):
    _, socket, _ = opened([], locale=locale)
    audio = socket.sent[0]["session"]["audio"]
    pcm = {"type": "audio/pcm", "rate": 24000}
    assert audio["input"]["format"] == pcm
    assert audio["output"]["format"] == pcm
    assert audio["input"]["transcription"]["language"] == language
    assert audio["input"]["transcription"]["model"]
    vad = audio["input"]["turn_detection"]
    assert vad["type"] == "server_vad"
    assert vad["create_response"] is True
    assert vad["interrupt_response"] is True


def test_an_error_event_while_opening_raises_with_its_code():
    socket = FakeSocket(
        [
            {"type": "session.created"},
            {"type": "error", "error": {"code": "invalid_api_key", "message": "Incorrect key"}},
        ]
    )
    with pytest.raises(rt.RealtimeError) as caught:
        asyncio.run(rt.open_session(CONFIG, "x", "zh-Hant", connect=Connector(socket)))
    assert caught.value.code == "invalid_api_key"
    assert CONFIG.api_key not in str(caught.value)


# ---- 送出 ------------------------------------------------------------------------------------


def test_audio_in_is_upsampled_to_24k():
    session, socket, _ = opened([])
    asyncio.run(session.send_audio(b"\x00\x01" * 160))  # 10 ms at 16 kHz
    sent = socket.sent[-1]
    assert sent["type"] == "input_audio_buffer.append"
    assert len(base64.b64decode(sent["audio"])) == 480  # 10 ms at 24 kHz


def test_upsampling_keeps_a_constant_signal_and_interpolates_between_samples():
    samples = [1000, 1000, 1000, 1000]
    pcm = b"".join(s.to_bytes(2, "little", signed=True) for s in samples)
    out = rt.upsample_16k_to_24k(pcm)
    values = [int.from_bytes(out[i : i + 2], "little", signed=True) for i in range(0, len(out), 2)]
    assert values == [1000] * 6
    ramp = b"".join(s.to_bytes(2, "little", signed=True) for s in (0, 300))
    out = rt.upsample_16k_to_24k(ramp)
    values = [int.from_bytes(out[i : i + 2], "little", signed=True) for i in range(0, len(out), 2)]
    assert values == [0, 200, 300]


def test_read_aloud_text_sends_item_create_then_response_create_and_does_not_wait():
    session, socket, _ = opened(
        [
            {"type": "response.output_item.added", "item": {"id": "item_r", "type": "message"}},
            audio_delta(b"\x01\x02", "item_r"),
            {"type": "response.done", "response": {"status": "completed"}},
        ]
    )
    asyncio.run(session.send_text("請照著念"))
    create, respond = socket.sent[-2:]
    assert create == {
        "type": "conversation.item.create",
        "item": {
            "type": "message",
            "role": "user",
            "content": [{"type": "input_text", "text": "請照著念"}],
        },
    }
    assert respond == {"type": "response.create"}
    assert [e.kind for e in collect(session)] == ["audio", "turn_complete"]


# ---- 收到 ------------------------------------------------------------------------------------


def test_events_map_to_live_events():
    session, _, _ = opened(
        [
            {"type": "input_audio_buffer.committed", "item_id": "item_u"},
            {
                "type": "conversation.item.input_audio_transcription.completed",
                "item_id": "item_u",
                "transcript": "我覺得",
            },
            {"type": "response.output_item.added", "item": {"id": "item_a", "type": "message"}},
            audio_delta(b"\x01\x02"),
            {"type": "response.output_audio_transcript.delta", "delta": "為什麼"},
            {"type": "response.audio.delta", "delta": base64.b64encode(b"\x03\x04").decode()},
            {"type": "response.audio_transcript.delta", "delta": "呢"},
            {"type": "response.done", "response": {"status": "completed"}},
        ]
    )
    events = collect(session)
    assert events == [
        LiveEvent("input_text", "我覺得"),
        LiveEvent("audio", b"\x01\x02"),
        LiveEvent("output_text", "為什麼"),
        LiveEvent("audio", b"\x03\x04"),
        LiveEvent("output_text", "呢"),
        LiveEvent("turn_complete"),
    ]


def test_output_waits_for_the_students_transcript():
    session, _, _ = opened(
        [
            {"type": "input_audio_buffer.committed", "item_id": "item_u"},
            {"type": "response.output_item.added", "item": {"id": "item_a", "type": "message"}},
            audio_delta(b"\x01\x02"),
            {"type": "response.output_audio_transcript.delta", "delta": "為什麼"},
            {
                "type": "conversation.item.input_audio_transcription.completed",
                "item_id": "item_u",
                "transcript": "我覺得",
            },
            {"type": "response.done", "response": {"status": "completed"}},
        ]
    )
    assert [e.kind for e in collect(session)] == [
        "input_text",
        "audio",
        "output_text",
        "turn_complete",
    ]


def test_even_response_done_waits_for_a_late_transcript():
    session, _, _ = opened(
        [
            {"type": "input_audio_buffer.committed", "item_id": "item_u"},
            audio_delta(b"\x01\x02"),
            {"type": "response.done", "response": {"status": "completed"}},
            {
                "type": "conversation.item.input_audio_transcription.completed",
                "item_id": "item_u",
                "transcript": "我覺得",
            },
        ]
    )
    events = collect(session)
    assert [e.kind for e in events] == ["input_text", "audio", "turn_complete"]
    assert events[0].data == "我覺得"


def test_a_failed_transcript_still_lets_the_answer_through():
    session, _, _ = opened(
        [
            {"type": "input_audio_buffer.committed", "item_id": "item_u"},
            audio_delta(b"\x01\x02"),
            {"type": "conversation.item.input_audio_transcription.failed", "item_id": "item_u"},
            {"type": "response.done", "response": {"status": "completed"}},
        ]
    )
    assert [e.kind for e in collect(session)] == ["audio", "turn_complete"]


# ---- 打斷 ------------------------------------------------------------------------------------


def test_a_response_being_made_and_the_end_of_speech_are_told_to_the_relay():
    """The relay asks for nothing to be read while a response is being made (OpenAI answers a
    second one with an error, which ends the session), and times its replies from the end of
    speech."""
    session, _, _ = opened([])

    async def run():
        assert not session.responding and session.speech_ended is None
        await session._on({"type": "input_audio_buffer.committed", "item_id": "item_s"})
        assert session.speech_ended is not None
        await session._on({"type": "response.created"})
        assert session.responding
        await session._on({"type": "response.done", "response": {"status": "completed"}})
        assert not session.responding

    asyncio.run(run())


# Two seconds of audio (24 kHz PCM16 = 48 bytes per ms) released, then the student talks.
ANSWER = [
    {"type": "response.output_item.added", "item": {"id": "item_a", "type": "message"}},
    audio_delta(b"\x00" * 96000),
]
DONE = {"type": "response.done", "response": {"status": "completed"}}


def run_script(script, then=None):
    """Plays ``script``; ``then(session)`` runs after the last event (the browser's report)."""
    socket = FakeSocket(OPENED + script)
    session = asyncio.run(rt.open_session(CONFIG, "x", "zh-Hant", connect=Connector(socket)))

    async def run():
        events = [event async for event in session.events()]
        if then is not None:
            await then(session)
        return events

    return asyncio.run(run()), socket


def truncations(socket):
    return [m for m in socket.sent if m["type"] == "conversation.item.truncate"]


def test_talking_over_a_fully_generated_answer_truncates_at_what_the_browser_played():
    """The usual case: OpenAI finished the answer long before it finished playing. The browser
    stops playback itself and reports 800 ms; OpenAI keeps exactly that much."""

    async def browser(session):
        await session.cut(800, "你說")

    events, socket = run_script(ANSWER + [DONE], browser)
    assert [e.kind for e in events] == ["audio", "turn_complete"]
    assert truncations(socket) == [
        {
            "type": "conversation.item.truncate",
            "item_id": "item_a",
            "content_index": 0,
            "audio_end_ms": 800,
        }
    ]


def test_the_browsers_number_never_goes_past_the_audio_that_was_sent():
    async def browser(session):
        await session.cut(99_000, "你說")

    _, socket = run_script(ANSWER + [DONE], browser)
    assert truncations(socket)[-1]["audio_end_ms"] == 2000


def test_talking_over_an_answer_still_being_generated_stops_it_and_waits_for_the_browser():
    """Speech while the answer is still generated: the rest is not released, the browser is told
    to stop, and the truncation uses the browser's number once the item is complete, never an
    estimate made on the backend."""
    socket = FakeSocket(
        OPENED
        + ANSWER
        + [
            {"type": "input_audio_buffer.speech_started"},
            audio_delta(b"\x00" * 4800),
            {"type": "response.output_audio_transcript.delta", "delta": "後面"},
        ]
    )
    session = asyncio.run(rt.open_session(CONFIG, "x", "zh-Hant", connect=Connector(socket)))

    async def run():
        events = [event async for event in session.events()]
        assert truncations(socket) == []  # nothing estimated before the browser reports
        await session.cut(650, "你說")
        assert truncations(socket) == []  # the item is not complete yet
        socket.script.append(DONE)
        events += [event async for event in session.events()]
        return events

    events = asyncio.run(run())
    assert [e.kind for e in events] == ["audio", "interrupted", "turn_complete"]
    assert truncations(socket)[-1]["audio_end_ms"] == 650
    assert truncations(socket)[-1]["item_id"] == "item_a"


def test_a_report_with_no_answer_played_changes_nothing():
    async def browser(session):
        await session.cut(500, "")

    _, socket = run_script([], browser)
    assert truncations(socket) == []


def test_speech_before_any_answer_is_not_an_interruption():
    session, socket, _ = opened(
        [
            {"type": "input_audio_buffer.speech_started"},
            {"type": "response.output_item.added", "item": {"id": "item_a", "type": "message"}},
            audio_delta(b"\x01\x02"),
            {"type": "response.done", "response": {"status": "completed"}},
            {"type": "input_audio_buffer.speech_started"},
        ]
    )
    events = collect(session)
    assert [e.kind for e in events] == ["audio", "turn_complete"]
    assert all(m["type"] != "conversation.item.truncate" for m in socket.sent)


# ---- 用量 ------------------------------------------------------------------------------------


def test_usage_adds_up_every_response_including_cancelled():
    def done(status, inp, out, audio_in, audio_out):
        return {
            "type": "response.done",
            "response": {
                "status": status,
                "usage": {
                    "total_tokens": inp + out,
                    "input_tokens": inp,
                    "output_tokens": out,
                    "input_token_details": {
                        "audio_tokens": audio_in,
                        "text_tokens": inp - audio_in,
                    },
                    "output_token_details": {
                        "audio_tokens": audio_out,
                        "text_tokens": out - audio_out,
                    },
                },
            },
        }

    session, _, _ = opened(
        [done("completed", 100, 50, 80, 40), done("cancelled", 300, 70, 200, 60)]
    )
    collect(session)
    assert session.usage == {
        "total_tokens": 520,
        "input_tokens": 400,
        "output_tokens": 120,
        "input_token_details": {"audio_tokens": 280, "text_tokens": 120},
        "output_token_details": {"audio_tokens": 100, "text_tokens": 20},
    }


def test_an_answer_still_held_when_the_student_speaks_again_is_dropped_unheard():
    session, socket, _ = opened(
        [
            {"type": "input_audio_buffer.committed", "item_id": "item_u"},
            {"type": "response.output_item.added", "item": {"id": "item_a", "type": "message"}},
            audio_delta(b"\x01\x02"),
            {"type": "response.output_audio_transcript.delta", "delta": "為什麼"},
            {"type": "input_audio_buffer.speech_started"},
            {"type": "response.done", "response": {"status": "cancelled"}},
            {
                "type": "conversation.item.input_audio_transcription.completed",
                "item_id": "item_u",
                "transcript": "我覺得",
            },
        ]
    )
    events = collect(session)
    assert [e.kind for e in events] == ["input_text"]
    truncate = [m for m in socket.sent if m["type"] == "conversation.item.truncate"]
    assert truncate == [
        {
            "type": "conversation.item.truncate",
            "item_id": "item_a",
            "content_index": 0,
            "audio_end_ms": 0,
        }
    ]


def test_an_error_after_opening_ends_the_session_so_voice_falls_back_to_typing():
    """OpenAI keeps the session open after most errors; going on would leave the student in
    silence until the idle timeout. Ending the events is what the relay reads as 「出錯了」."""
    session, socket, _ = opened(
        [
            {"type": "error", "error": {"type": "invalid_request_error", "code": "rate_limit"}},
            audio_delta(b"\x01\x02"),
        ]
    )
    assert collect(session) == []
    assert socket.closed


@pytest.mark.parametrize("outcome", ["completed", "failed"])
def test_input_pending_includes_speech_before_commit_and_awaiting_transcript(outcome):
    async def run():
        session = rt.OpenAIRealtimeSession(FakeSocket([]), lambda: 0)
        assert not session.input_pending
        await session._on({"type": "input_audio_buffer.speech_started"})
        assert session.input_pending
        await session._on({"type": "input_audio_buffer.committed", "item_id": "last"})
        assert session.input_pending
        await session._on(
            {
                "type": f"conversation.item.input_audio_transcription.{outcome}",
                "item_id": "last",
                "transcript": "最後一句",
            }
        )
        assert not session.input_pending

    asyncio.run(run())
