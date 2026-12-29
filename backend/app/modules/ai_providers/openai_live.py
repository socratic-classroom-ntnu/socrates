"""OpenAI GPT-Live behind the same LiveSession as OpenAIRealtimeSession (後台 spec P48).

GPT-Live is one continuous full-duplex stream, so what it lacks is made here:

- No end of turn: a reply starts at the first audible output frame and ends after END_SILENCE_MS of
  silent frames (silence is streamed too) -> ``turn_complete``.
- Audio is handed on the moment it arrives (``immediate_audio``). Transcripts follow: Socrates'
  text waits until the student's sentence it answers is out, so the relay still learns the student
  finished from ``input_text`` arriving before any output text.
- No end of the student's sentence: fragments are collected until they and the microphone have been
  quiet for SETTLE_S, then sent as one ``input_text``. A fragment arriving just
  after a reply began belongs to the sentence being answered and is not an interruption.
- An append holds 500 tokens at most, and one sent during speech can interrupt it: a long readout
  goes in pieces, each after the one before was read, all inside one reply.
- No truncate: ``cut`` tells the model silently what the student heard and drops the rest.
"""

from __future__ import annotations

import array
import asyncio
import base64
import json
import math
import re
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import suppress
from typing import TYPE_CHECKING, Any

import websockets

from app.modules.ai_providers.gemini_live import LiveEvent
from app.modules.ai_providers.openai_realtime import upsample_16k_to_24k

if TYPE_CHECKING:
    from app.modules.ai_providers.service import VoiceConfig

URL = "wss://api.openai.com/v1/live/sessions"
RATE = 24000
BYTES_PER_MS = RATE * 2 // 1000  # PCM16 mono
LOUD = 250  # RMS above which a frame is speech
END_SILENCE_MS = 1500
READ_PAUSE_MS = 4000  # silence that ends a readout whose transcript has not covered its text
READ_COVERED = 0.8
DROPPED_END_MS = 500  # a talked-over reply ends sooner, so the answer to it is not dropped too
DROPPED_MAX_MS = 3000  # and at the latest this long after, speech or not
CUT_SLACK_MS = 300
FRAGMENT_LAG_MS = 700  # a fragment arrives about this far into the output past its words
OVER_MS = 600  # speech after this much silence is an answer, not an interruption
SETTLE_S = 0.7
TRANSCRIPT_LAG_S = 1.5  # input fragments arrive about this long after the words were said
TEXT_WAIT_S = 2.5  # the longest a reply's text waits for the student's sentence
NOISE_S = 15  # a microphone loud this long with no new words is noise
ASKED_S = 8  # how long an asked-for reply may take to start
APPEND_TOKENS = 450  # estimated; the service's limit is 500
HEARD_CHARS = 200

LANGUAGE = {
    "zh-Hant": "語言：全程用台灣的華語口語說話，文字用繁體中文。",
    "zh-Hans": "语言：全程用普通话口语说话，文字用简体中文。",
    "en": "Language: speak only English throughout, although the instructions above are in Chinese.",
    "es": "Idioma: habla siempre en español, aunque las instrucciones anteriores estén en chino.",
}

_PIECE = re.compile(r"[^。！？!?.；;…\n]*[。！？!?.；;…\n]+[」』”’\"')）]*\s*|.+", re.S)

# 「對」「嗯」 and the like while Socrates speaks are listening, not interrupting.
_BACKCHANNEL = re.compile(r"(?:[對对嗯喔哦好啊]|\W)+")

Connect = Callable[..., Awaitable[Any]]


def is_live_model(model: str) -> bool:
    return model.startswith("gpt-live") and "transcribe" not in model


class LiveError(Exception):
    """An `error` event before the session started. Carries its code only: the message is never
    shown."""

    def __init__(self, code: str, kind: str = "", param: str = "") -> None:
        super().__init__(code)
        self.code = code
        self.kind = kind
        self.param = param


def _rms(pcm: bytes) -> float:
    samples = array.array("h")
    samples.frombytes(pcm[: len(pcm) - len(pcm) % 2])
    return math.sqrt(sum(x * x for x in samples) / len(samples)) if samples else 0.0


def _tokens(text: str) -> float:
    """A generous estimate: no tokenizer is shipped."""
    return sum(0.5 if char.isascii() else 1.5 for char in text)


def _spoken(text: str) -> int:
    return sum(char.isalnum() for char in text)


def _fill(text: str, limit: float) -> list[str]:
    """Cut into runs of at most ``limit`` tokens, at sentence ends where there are any."""
    parts: list[str] = []
    for piece in _PIECE.findall(text):
        while _tokens(piece) > limit:
            size = int(limit / 1.5)
            space = piece.rfind(" ", 0, size)
            size = space + 1 if space > 0 else size
            parts.append(piece[:size])
            piece = piece[size:]
        if parts and _tokens(parts[-1] + piece) <= limit:
            parts[-1] += piece
        else:
            parts.append(piece)
    return parts


def appends(text: str) -> list[tuple[str, int]]:
    """``text`` as appends within the limit, each with how many characters it asks to be read.
    A request to read 「…」 aloud keeps its wording around every piece of the quoted text."""
    start, end = text.find("「"), text.rfind("」")
    if start < 0 or end != len(text) - 1:
        return [(part, 0) for part in _fill(text, APPEND_TOKENS)]
    head, body = text[: start + 1], text[start + 1 : end]
    more = "接著上一段，"
    parts = _fill(body, APPEND_TOKENS - _tokens(more + head + "」"))
    return [(f"{more if i else ''}{head}{part}」", _spoken(part)) for i, part in enumerate(parts)]


class OpenAILiveSession:
    # The relay lets this session's audio through without waiting for the sentence check.
    immediate_audio = True
    audit_adapter = "openai_live"  # how the usage row names the service

    def __init__(self, ws: Any, clock: Callable[[], float] = time.monotonic) -> None:
        self.ws = ws
        self.clock = clock
        self.usage: dict[str, Any] = {}  # {"seconds": billed voice seconds}
        self.said = ""  # student fragments not handed on yet
        self.said_at = 0.0  # when the last of them arrived
        self.said_start = 0.0  # where the first of them is on the session's timeline
        self.voice_at = float("-inf")  # last audible microphone frame
        self.loud_since = float("-inf")  # where that run of sound began
        self.speech_ended: float | None = None  # the student's last audible frame
        self.asked_at = float("-inf")  # send_text, until its reply ends
        self.pos_ms = 0.0  # output stream received
        self.replying = False
        self.onset_ms = 0.0  # where this reply started
        self.onset_at = float("-inf")
        self.loud_end = 0.0  # where its last audible frame ended
        self.dropping = False  # talked over: the rest of this reply is not handed on
        self.dropped_at = 0.0  # where that happened
        self.held: list[LiveEvent] = []  # Socrates' text, waiting for the student's
        self.queue: list[tuple[str, int]] = []  # pieces of a readout still to be sent
        self.due: str | None = None  # the piece to send now
        self.expected = 0  # characters the piece being read holds
        self.read = 0  # characters of it in the transcript
        self.receiving = False  # events() is waiting on the socket
        self.closed = asyncio.Event()

    @property
    def input_pending(self) -> bool:
        now = self.clock()
        heard_at = max(self.loud_since, self.said_at)
        loud = now - self.voice_at < SETTLE_S and now - heard_at < NOISE_S
        return bool(self.said) or loud

    @property
    def responding(self) -> bool:
        """A reply is being made or was just asked for."""
        return self.replying or self.clock() - self.asked_at < ASKED_S

    async def _send(self, message: dict[str, Any]) -> None:
        await self.ws.send(json.dumps(message))

    async def _append(self, channel: str, content: str, delegation: str | None = None) -> None:
        await self._send(
            {"type": f"session.{channel}.append", "delegation_id": delegation, "content": content}
        )

    async def send_audio(self, pcm: bytes) -> None:
        if _rms(pcm) > LOUD:
            now = self.clock()
            if now - self.voice_at >= SETTLE_S:
                self.loud_since = now
            self.voice_at = self.speech_ended = now
        data = base64.b64encode(upsample_16k_to_24k(pcm)).decode()
        await self._send({"type": "session.input_audio.append", "audio": data})

    async def send_text(self, text: str) -> None:
        """Read this aloud / say it again."""
        (first, self.expected), *self.queue = appends(text)
        self.read, self.due = 0, None
        self.asked_at = self.clock()
        await self._append("instructions", first)

    def _abandon_readout(self) -> None:
        self.queue, self.due, self.expected = [], None, 0

    async def cut(self, heard_ms: int, heard: str) -> None:
        # More was played than this reply holds: the browser stopped an earlier one.
        if not self.replying or heard_ms <= self.pos_ms - self.onset_ms + CUT_SLACK_MS:
            self._abandon_readout()
            if self.replying and not self.dropping:
                self.dropping, self.dropped_at = True, self.pos_ms
        part = heard if len(heard) <= HEARD_CHARS else "…" + heard[-HEARD_CHARS:]
        await self._append(
            "thinking", f"學生打斷了你，你剛才那句話學生只聽到「{part}」，之後的沒有聽到。"
        )

    async def events(self) -> AsyncIterator[LiveEvent]:
        self.receiving = True
        try:
            async for raw in self.ws:
                self.receiving = False
                message = json.loads(raw)
                kind = message.get("type", "")
                if kind == "error":
                    self.closed.set()
                    await self.ws.close()
                    return
                if kind == "session.delegation.created":
                    await self._append(
                        "thinking",
                        "沒有後端可以幫忙，請自己直接回應學生。",
                        message["delegation"]["id"],
                    )
                out = self._on(message)
                if self.due is not None:
                    piece, self.due = self.due, None
                    await self._append("instructions", piece)
                for event in out:
                    yield event
                if kind == "session.closed":
                    return
                self.receiving = True
            self.closed.set()  # the stream ended: close() has nothing to wait for
        finally:
            self.receiving = False

    def _on(self, message: dict[str, Any]) -> list[LiveEvent]:
        """One server message in, LiveEvents out. Audio frames keep arriving through silence, so
        they also serve as the clock for both turn boundaries."""
        kind = message.get("type", "")
        out: list[LiveEvent] = []
        if kind in ("session.usage.updated", "session.closed"):
            self.usage = dict(message.get("usage") or self.usage)
            if kind == "session.closed":
                self.closed.set()
        elif kind == "session.input_transcript.delta":
            out = self._heard(message)
        elif kind == "session.output_transcript.delta":
            delta = message.get("delta", "")
            self.read += _spoken(delta)
            self.held.append(LiveEvent("output_text", delta))
        elif kind == "session.output_audio.delta":
            out = self._audio(base64.b64decode(message.get("delta", "")))
        return out + self._flush()

    def _heard(self, message: dict[str, Any]) -> list[LiveEvent]:
        out: list[LiveEvent] = []
        delta = message.get("delta", "")
        # By arrival, not by its own timestamp: the browser sends no microphone audio while
        # Socrates plays, so the input's timeline may fall behind the output's.
        start = self.pos_ms - FRAGMENT_LAG_MS
        during = self.replying and start >= self.onset_ms
        if (
            during
            and not self.dropping
            and self.pos_ms - self.loud_end >= OVER_MS
            and not self.queue
            and self.read >= self.expected * READ_COVERED
        ):
            out = self._finish()  # Socrates had finished: this answers him
            during = False
        if not self.said:
            self.said_start = start
        self.said += delta
        self.said_at = self.clock()
        if during and not self.dropping and len(self.said.strip()) > 1 and not self._nodding():
            self.dropping, self.dropped_at = True, self.pos_ms
            self._abandon_readout()
            if self.said_start < self.onset_ms:
                out += self._sentence()  # not the interrupting words: none came before this
            out += [*self.held, LiveEvent("interrupted")]
            self.held = []
        return out

    def _nodding(self) -> bool:
        return bool(_BACKCHANNEL.fullmatch(self.said))

    def _audio(self, pcm: bytes) -> list[LiveEvent]:
        start = self.pos_ms
        self.pos_ms += len(pcm) / BYTES_PER_MS
        if _rms(pcm) > LOUD:
            if not self.replying:
                self.replying = True
                self.onset_ms, self.onset_at = start, self.clock()
            self.loud_end = self.pos_ms
        if not self.replying:
            return []
        out = [] if self.dropping else [LiveEvent("audio", pcm)]
        if self.dropping:
            need = DROPPED_END_MS
        elif self.read < self.expected * READ_COVERED:
            need = READ_PAUSE_MS
        else:
            need = END_SILENCE_MS
        over = self.dropping and self.pos_ms - self.dropped_at >= DROPPED_MAX_MS
        if over or self.pos_ms - self.loud_end >= need:
            if self.queue:
                # The next piece belongs to the same reply.
                (self.due, self.expected), *self.queue = self.queue
                self.read, self.loud_end = 0, self.pos_ms
            else:
                out += self._finish()
        return out

    def _sentence(self) -> list[LiveEvent]:
        said, self.said = self.said, ""
        return [LiveEvent("input_text", said)] if said else []

    def _finish(self) -> list[LiveEvent]:
        """The reply is over: what still waited goes, the sentence it answered first."""
        out: list[LiveEvent] = []
        if self.expected and self.onset_ms <= self.said_start < self.loud_end and self._nodding():
            self.said = ""  # a nod while being read to is not an answer to what was read
        if self.said_start < self.onset_ms:
            out = self._sentence()
        out += [*self.held, LiveEvent("turn_complete")]
        self.held = []
        self.replying = self.dropping = False
        self.expected = self.read = 0
        self.asked_at = float("-inf")
        return out

    def _flush(self) -> list[LiveEvent]:
        """The student's sentence once it has settled, then the text waiting behind it. After
        TEXT_WAIT_S of a reply its text goes even if the microphone is still noisy."""
        now = self.clock()
        if self.dropping and self.said_start >= self.onset_ms:
            # The interrupting sentence is still being said; the reply's text does not wait.
            out, self.held = self.held, []
            return out
        if self.said and self.replying and self.said_start >= self.onset_ms and self._nodding():
            # Kept until the reply ends; its text goes on.
            out, self.held = self.held, []
            return out
        quiet = now - self.voice_at >= SETTLE_S or now - self.said_at >= TEXT_WAIT_S
        settled = now - self.said_at >= SETTLE_S and quiet
        overdue = bool(self.held) and now - self.onset_at >= TEXT_WAIT_S
        if self.said:
            if not (settled or overdue):
                return []
        elif self.held and now - self.voice_at < TRANSCRIPT_LAG_S and not overdue:
            return []  # the sentence's transcript has not arrived yet
        out = self._sentence() + self.held
        self.held = []
        return out

    async def close(self) -> None:
        """session.close, wait for the final usage, then drop the socket."""
        try:
            await self._finish_up()
        finally:
            await self.ws.close()

    async def _finish_up(self) -> None:
        with suppress(Exception):
            await self._send({"type": "session.close"})
            async with asyncio.timeout(5):
                if self.receiving:
                    await self.closed.wait()
                # Nobody is reading (a probe, or the relay closing from inside its event loop).
                while not self.closed.is_set():
                    message = json.loads(await self.ws.recv())
                    if message.get("type") in ("session.usage.updated", "session.closed"):
                        self._on(message)


def _session_start(config: VoiceConfig, instruction: str, locale: str) -> dict[str, Any]:
    language = LANGUAGE.get(locale, LANGUAGE["zh-Hant"])
    return {
        "type": "session.start",
        "session": {
            "model": config.model,
            "instructions": f"{instruction}\n\n{language}".strip(),
            "audio": {
                "format": {"type": "audio/pcm", "rate": RATE},
                "output": {"voice": config.voice_name},
            },
            "delegation": {"type": "client"},
            "speech_eagerness": "low",  # medium talks over a student's 0.7 s pause
        },
    }


async def open_session(
    config: VoiceConfig,
    instruction: str,
    locale: str,
    *,
    connect: Connect = websockets.connect,
    clock: Callable[[], float] = time.monotonic,
) -> OpenAILiveSession:
    """Connect (the key only in the Authorization header), configure, and return once OpenAI
    confirms the session. An `error` event before that raises LiveError with its code."""
    ws = await connect(
        URL, additional_headers={"Authorization": f"Bearer {config.api_key}"}, max_size=None
    )
    try:
        await ws.send(json.dumps(_session_start(config, instruction, locale)))
        while True:
            message = json.loads(await asyncio.wait_for(ws.recv(), 20))
            if message.get("type") == "session.started":
                return OpenAILiveSession(ws, clock)
            if message.get("type") in ("error", "session.closed"):
                error = message.get("error") or {}
                raise LiveError(
                    str(error.get("code") or message.get("reason") or ""),
                    str(error.get("type") or ""),
                    str(error.get("param") or ""),
                )
    except BaseException:
        await ws.close()
        raise
