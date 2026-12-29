"""Gemini Live over its WebSocket API, opened by the backend only (the key never leaves it).

One session per call to ``open_session``: the system instruction is sent in the setup message,
before any student audio. Audio in is 16 kHz PCM16; audio out is PCM16 as Gemini sends it
(24 kHz). Both sides' transcripts are turned on; they are what the solo dialogue stores.
"""

from __future__ import annotations

import base64
import json
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Literal

import websockets

if TYPE_CHECKING:
    from app.modules.ai_providers.service import VoiceConfig

URL = (
    "wss://generativelanguage.googleapis.com/ws/"
    "google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
)
INPUT_MIME = "audio/pcm;rate=16000"
# What speech recognition listens for, per student locale. Mandarin is only offered in simplified
# characters (cmn-Hans-CN); the solo dialogue converts transcripts to the student's script itself.
LANGUAGE_CODES = {"zh-Hant": "cmn-Hans-CN", "zh-Hans": "cmn-Hans-CN", "en": "en-US", "es": "es-ES"}

EventKind = Literal["audio", "input_text", "output_text", "turn_complete", "interrupted"]


def cut_note(heard: str) -> dict[str, Any]:
    """What Gemini is told when the student talked over its last reply."""
    if heard.strip():
        said = f"學生只聽到「{heard}」，後面的內容學生沒有聽到"
    else:
        said = "學生一個字都沒有聽到"
    text = f"（說明，不用回應：你上一段話被學生打斷了，{said}。之後不要提到學生沒有聽到的部分。）"
    return {"turns": [{"role": "user", "parts": [{"text": text}]}], "turnComplete": False}


@dataclass(frozen=True)
class LiveEvent:
    """One thing the voice model sent: audio, a piece of either transcript, or a turn marker."""

    kind: EventKind
    data: bytes | str = b""


class GeminiLiveSession:
    def __init__(self, ws: Any) -> None:
        self.ws = ws
        # The last usage Gemini reported (token counts), for the cost readback.
        self.usage: dict[str, Any] = {}

    async def send_audio(self, pcm: bytes) -> None:
        data = base64.b64encode(pcm).decode()
        await self.ws.send(
            json.dumps({"realtimeInput": {"audio": {"data": data, "mimeType": INPUT_MIME}}})
        )

    async def send_text(self, text: str) -> None:
        turn = {"turns": [{"role": "user", "parts": [{"text": text}]}], "turnComplete": True}
        await self.ws.send(json.dumps({"clientContent": turn}))

    async def cut(self, heard_ms: int, heard: str) -> None:
        """The student talked over the last reply and heard only ``heard`` of it.

        Gemini has no way to truncate what it said, so it is told in a turn left incomplete
        (``turnComplete: false``): it takes the note in without answering it. If a model does not
        take such a turn, the session ends, and the relay opens a new one carrying the cut history.
        """
        await self.ws.send(json.dumps({"clientContent": cut_note(heard)}))

    async def events(self) -> AsyncIterator[LiveEvent]:
        async for raw in self.ws:
            message = json.loads(raw)
            if "usageMetadata" in message:
                self.usage = message["usageMetadata"]
            content = message.get("serverContent")
            if not content:
                continue
            if "inputTranscription" in content:
                yield LiveEvent("input_text", content["inputTranscription"].get("text", ""))
            for part in (content.get("modelTurn") or {}).get("parts", []):
                inline = part.get("inlineData") or {}
                if inline.get("data"):
                    yield LiveEvent("audio", base64.b64decode(inline["data"]))
            if "outputTranscription" in content:
                yield LiveEvent("output_text", content["outputTranscription"].get("text", ""))
            if content.get("interrupted"):
                yield LiveEvent("interrupted")
            if content.get("turnComplete"):
                yield LiveEvent("turn_complete")

    async def close(self) -> None:
        await self.ws.close()


async def open_session(
    config: VoiceConfig,
    instruction: str,
    locale: str,
    *,
    connect: Callable[..., Awaitable[Any]] = websockets.connect,
) -> GeminiLiveSession:
    """Connect with the voice connection's key in the x-goog-api-key header, never in the URL
    (後台 spec P45), and return once Gemini confirms the setup."""
    ws = await connect(URL, additional_headers={"x-goog-api-key": config.api_key}, max_size=None)
    setup = {
        "model": f"models/{config.model}",
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {
                "voiceConfig": {"prebuiltVoiceConfig": {"voiceName": config.voice_name}}
            },
        },
        "inputAudioTranscription": {"languageCodes": [LANGUAGE_CODES.get(locale, "cmn-Hans-CN")]},
        "outputAudioTranscription": {},
    }
    if instruction:
        # A connection test opens with no instruction at all (後台 spec P45).
        setup["systemInstruction"] = {"parts": [{"text": instruction}]}
    await ws.send(json.dumps({"setup": setup}))
    while True:
        message = json.loads(await ws.recv())
        if "setupComplete" in message:
            return GeminiLiveSession(ws)
