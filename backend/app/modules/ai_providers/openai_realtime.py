"""OpenAI Realtime over its WebSocket API, opened by the backend only (後台 spec P48).

The same LiveSession as Gemini Live, so the solo dialogue's relay does not know which service it
talks to. Three things differ from Gemini and are handled here:

- Audio: the browser sends 16 kHz PCM16; OpenAI takes 24 kHz, so input is upsampled. Output is
  24 kHz PCM16 like Gemini's.
- Order: OpenAI transcribes the student asynchronously, so the transcript may arrive after the
  answer (even after `response.done`). The relay learns the student finished from `input_text`
  arriving before any output, so every output event waits until the student's transcript is out.
- Interruptions: OpenAI keeps the whole answer in its context unless told how much was heard.
  Only the browser knows how much of an answer played (OpenAI sends audio far faster than it
  plays, so the answer is usually complete long before the student talks over it). The browser
  reports the milliseconds it played and the relay passes them to ``cut``, which truncates the
  answer there, never past the audio actually released.
"""

from __future__ import annotations

import array
import base64
import json
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import TYPE_CHECKING, Any

import websockets

from app.modules.ai_providers.gemini_live import LiveEvent

if TYPE_CHECKING:
    from app.modules.ai_providers.service import VoiceConfig

URL = "wss://api.openai.com/v1/realtime?model={model}"
RATE = 24000
BYTES_PER_MS = RATE * 2 // 1000  # PCM16 mono
TRANSCRIBE_MODEL = "gpt-4o-mini-transcribe"
# ISO-639-1 for the input transcription, per student locale.
TRANSCRIPTION_LANGUAGE = {"zh-Hant": "zh", "zh-Hans": "zh", "en": "en", "es": "es"}

# Event names: the GA API and the older beta names both appear in OpenAI's documentation.
AUDIO_DELTA = ("response.output_audio.delta", "response.audio.delta")
TEXT_DELTA = ("response.output_audio_transcript.delta", "response.audio_transcript.delta")

Connect = Callable[..., Awaitable[Any]]


class RealtimeError(Exception):
    """An `error` event from OpenAI. Carries its code only: the message is never shown."""

    def __init__(self, code: str, kind: str = "", param: str = "") -> None:
        super().__init__(code)
        self.code = code
        self.kind = kind
        self.param = param  # which field OpenAI rejected, e.g. session.audio.output.voice


def upsample_16k_to_24k(pcm: bytes) -> bytes:
    """PCM16 at 16 kHz to 24 kHz by linear interpolation (3 samples out for every 2 in)."""
    source = array.array("h")
    source.frombytes(pcm[: len(pcm) - len(pcm) % 2])
    count = len(source)
    if count == 0:
        return b""
    out = array.array("h")
    for index in range(count * 3 // 2):
        position = index * 2 / 3
        left = int(position)
        right = min(left + 1, count - 1)
        fraction = position - left
        out.append(round(source[left] * (1 - fraction) + source[right] * fraction))
    return out.tobytes()


def _add(total: dict[str, Any], more: dict[str, Any]) -> None:
    for key, value in more.items():
        if isinstance(value, dict):
            _add(total.setdefault(key, {}), value)
        elif isinstance(value, (int, float)) and not isinstance(value, bool):
            total[key] = total.get(key, 0) + value


class OpenAIRealtimeSession:
    def __init__(self, ws: Any, clock: Callable[[], float]) -> None:
        self.ws = ws
        self.clock = clock  # kept for callers; timings now come from the browser
        # Every response's usage added up, cancelled ones included, for the cost readback.
        self.usage: dict[str, Any] = {}
        self.speaking = False
        self.awaiting: set[str] = set()  # student audio items whose transcript is not out yet
        # A response is being made: asking for another one is an error, which ends the session.
        self.responding = False
        self.speech_ended: float | None = None  # when the last speech was committed (monotonic)
        self.held: list[LiveEvent] = []
        self.item: str | None = None  # the answer being generated
        self.released_bytes = 0
        # An answer cut off before any of it was released: the rest of it is dropped unheard.
        self.dropping = False
        # The last answer any audio of was released, kept after it is generated: it may still be
        # playing in the browser when the student talks over it.
        self.last_item: str | None = None
        self.last_released = 0
        # The student talked over an answer still being generated: the rest of it is not released,
        # and the truncation waits until OpenAI has finished the item.
        self.cut_off = False
        self.cut_at: int | None = None

    @property
    def input_pending(self) -> bool:
        """Speech detected, including the interval before the server commits its audio."""
        return self.speaking or bool(self.awaiting)

    async def send_audio(self, pcm: bytes) -> None:
        data = base64.b64encode(upsample_16k_to_24k(pcm)).decode()
        await self._send({"type": "input_audio_buffer.append", "audio": data})

    async def send_text(self, text: str) -> None:
        item = {
            "type": "message",
            "role": "user",
            "content": [{"type": "input_text", "text": text}],
        }
        await self._send({"type": "conversation.item.create", "item": item})
        await self._send({"type": "response.create"})

    async def _send(self, message: dict[str, Any]) -> None:
        await self.ws.send(json.dumps(message))

    async def events(self) -> AsyncIterator[LiveEvent]:
        async for raw in self.ws:
            message = json.loads(raw)
            if message.get("type") == "error":
                # OpenAI keeps the session open after most errors; ending here is what the relay
                # reads as the service failing, so the student goes back to typing at once.
                await self.ws.close()
                return
            for event in await self._on(message):
                yield event

    async def _on(self, message: dict[str, Any]) -> list[LiveEvent]:
        kind = message.get("type", "")
        if kind == "input_audio_buffer.committed" and message.get("item_id"):
            self.speaking = False
            self.speech_ended = time.monotonic()
            self.awaiting.add(message["item_id"])
            return []
        if kind == "conversation.item.input_audio_transcription.completed":
            self.awaiting.discard(message.get("item_id", ""))
            said = [LiveEvent("input_text", message.get("transcript", ""))]
            return said + self._flush()
        if kind == "conversation.item.input_audio_transcription.failed":
            self.awaiting.discard(message.get("item_id", ""))
            return self._flush()
        if kind == "response.created":
            self.responding = True
            return []
        if kind == "response.output_item.added":
            self.item = (message.get("item") or {}).get("id")
            return []
        if kind in AUDIO_DELTA:
            return self._out(LiveEvent("audio", base64.b64decode(message.get("delta", ""))))
        if kind in TEXT_DELTA:
            return self._out(LiveEvent("output_text", message.get("delta", "")))
        if kind == "input_audio_buffer.speech_started":
            self.speaking = True
            return await self._interrupted()
        if kind == "response.done":
            _add(self.usage, (message.get("response") or {}).get("usage") or {})
            out = [] if self.dropping else self._out(LiveEvent("turn_complete"), always=True)
            self.item, self.released_bytes = None, 0
            self.responding = False
            self.dropping, self.cut_off = False, False
            if self.cut_at is not None:
                heard_ms, self.cut_at = self.cut_at, None
                await self._truncate(self.last_item, heard_ms)
            return out
        return []

    def _out(self, event: LiveEvent, always: bool = False) -> list[LiveEvent]:
        """An output event, held while a student transcript is still to come."""
        if self.dropping or (self.cut_off and not always):
            return []
        if self.awaiting:
            self.held.append(event)
            return []
        self._released(event)
        return [event]

    def _flush(self) -> list[LiveEvent]:
        if self.awaiting:
            return []
        out, self.held = self.held, []
        for event in out:
            self._released(event)
        return out

    def _released(self, event: LiveEvent) -> None:
        if event.kind == "audio" and isinstance(event.data, bytes):
            if self.last_item != self.item:
                self.last_item, self.last_released = self.item, 0
            self.released_bytes += len(event.data)
            self.last_released += len(event.data)

    async def _interrupted(self) -> list[LiveEvent]:
        """The student spoke while an answer was still being generated.

        Once an answer is fully generated OpenAI no longer reports this, even while the browser
        is still playing it: the browser notices the student itself and reports through ``cut``.
        """
        if self.item is None:
            return []  # no answer under way: the student simply started talking
        if self.released_bytes == 0:
            if not any(e.kind in ("audio", "output_text") for e in self.held):
                return []
            # Still held behind the student's transcript: nothing of it was heard.
            await self._truncate(self.item, 0)
            self.held = [e for e in self.held if e.kind not in ("audio", "output_text")]
            self.dropping = True
            return []
        # Part of it was played: the rest is not released, and the browser reports how much of it
        # the student heard (the truncation uses that, not an estimate made here).
        self.held = [e for e in self.held if e.kind not in ("audio", "output_text")]
        self.cut_off = True
        return [LiveEvent("interrupted")]

    async def cut(self, heard_ms: int, heard: str) -> None:
        """The browser stopped the last answer after ``heard_ms`` of it: OpenAI keeps only that.

        ``heard`` (the transcript of that part) is what Gemini needs; OpenAI cuts by time.
        """
        if self.last_item is None:
            return
        heard_ms = max(0, min(heard_ms, self.last_released // BYTES_PER_MS))
        if self.item == self.last_item:
            # Still being generated: nothing more of it goes out, and OpenAI truncates an item
            # only once it is complete, so the truncation goes with response.done.
            self.cut_off = True
            self.held = [e for e in self.held if e.kind not in ("audio", "output_text")]
            self.cut_at = heard_ms
            return
        await self._truncate(self.last_item, heard_ms)

    async def _truncate(self, item: str | None, heard_ms: int) -> None:
        if item is None:
            return
        await self._send(
            {
                "type": "conversation.item.truncate",
                "item_id": item,
                "content_index": 0,
                "audio_end_ms": heard_ms,
            }
        )

    async def close(self) -> None:
        await self.ws.close()


def _session_update(config: VoiceConfig, instruction: str, locale: str) -> dict[str, Any]:
    pcm = {"type": "audio/pcm", "rate": RATE}
    return {
        "type": "session.update",
        "session": {
            "type": "realtime",
            "instructions": instruction,
            "output_modalities": ["audio"],
            "audio": {
                "input": {
                    "format": pcm,
                    "transcription": {
                        "model": TRANSCRIBE_MODEL,
                        "language": TRANSCRIPTION_LANGUAGE.get(locale, "zh"),
                    },
                    "turn_detection": {
                        "type": "server_vad",
                        "create_response": True,
                        "interrupt_response": True,
                    },
                },
                "output": {"format": pcm, "voice": config.voice_name},
            },
        },
    }


async def open_session(
    config: VoiceConfig,
    instruction: str,
    locale: str,
    *,
    connect: Connect = websockets.connect,
    clock: Callable[[], float] = time.monotonic,
) -> OpenAIRealtimeSession:
    """Connect (the key only in the Authorization header), configure, and return once OpenAI
    confirms the session. An `error` event before that raises RealtimeError with its code."""
    ws = await connect(
        URL.format(model=config.model),
        additional_headers={"Authorization": f"Bearer {config.api_key}"},
        max_size=None,
    )
    try:
        await ws.send(json.dumps(_session_update(config, instruction, locale)))
        while True:
            message = json.loads(await ws.recv())
            if message.get("type") == "session.updated":
                return OpenAIRealtimeSession(ws, clock)
            if message.get("type") == "error":
                error = message.get("error") or {}
                code, kind = str(error.get("code") or ""), str(error.get("type") or "")
                param = str(error.get("param") or "")
                break
    except BaseException:
        await ws.close()
        raise
    await ws.close()
    raise RealtimeError(code, kind, param)
