"""Voice mode: the backend relay between the student's browser and the voice model.

The browser only ever talks to this relay: it sends microphone audio and receives Socrates'
audio, captions and the attempt view. The relay alone holds the voice key, opens the voice model
session with the system instruction (the tutor's iron rules and this scenario, verbatim), and keeps
what is stored: the student's side is the voice model's transcript of what the student said, and
Socrates' side is the transcript of what was actually let through to the student.

Iron rules on what Socrates says. Audio is held back sentence by sentence and let through only once
that sentence's transcript has passed ``leaks`` (the rules and settings are never read out); a
sentence that fails is dropped with the rest of that reply, the voice model is told to say it again
without it, and a second failure is replaced by the tutor's pull-back sentence. Changing role,
ignoring the rules or asking for the settings is answered from the system instruction, which the
browser cannot reach. Language, quotation and on-topic checks run on the stored text afterwards,
as for typing.

Turns go through voice_turns (the typing machine and tutor). The tutor's analysis does not hold
the conversation: Socrates' reply to the next sentence plays while it runs, and the sentences said
meanwhile wait and are stored and analysed one at a time, in the order they were said. A summary
is read only once all of them are stored and nobody is talking; one the student has already talked
past counts as not heard (再聊聊). Each scenario's summary is
settled by voice (voice_turns.answer), then the next scenario. Voice goes only as far as the last
scenario (Fizzy 11/20, 12/08): when the attempt reaches the final summary it ends, and the card
takes over. A summary at the message limit is read, kept as heard, and voice ends there too: the
student acknowledges it on the card, as in text mode. Transcripts are kept in the student's script.
The relay opens one voice model session per scenario, counts voice time against the daily limit,
and ends voice mode at those points, when the limit is reached, or when voice mode is switched off.

Talking over Socrates. The browser stops playing as soon as the student talks over him and reports
one number, how many milliseconds of that reply it played (``heard``); it never sends text. The
relay works out the part heard (voice_cut), stops the rest of the reply, tells the voice model
(``LiveSession.cut``), and keeps that part followed by 「⋯」: in the reply still to be stored, in
the stored message (changed, and the page sent again), or, for a summary being read, as what the
student's answer is judged against. A scenario's opening keeps its written text. If the voice model
does not take the cut (its session ends right after), a new session is opened that carries the
conversation as the student heard it.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from collections import deque
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import suppress
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol, get_args

import opencc  # type: ignore[import-untyped]  # ships no type hints
from sqlalchemy.exc import SQLAlchemyError

from app.modules.ai_providers import service as ai_service
from app.modules.ai_providers.service import LiveEvent, VoiceConfig, record_direct_call_audit
from app.modules.course_management import service as course_service
from app.modules.identity_access.repositories import Account
from app.modules.llm_runtime import service as iron_rules
from app.modules.llm_runtime.contracts import Guard, SoloFlags
from app.modules.platform.errors import DomainError
from app.modules.platform.storage import transaction
from app.modules.platform.toggles import voice_mode_ready
from app.modules.solo_activity import attempt_machine as machine
from app.modules.solo_activity import (
    practice_records,
    service,
    voice_cut,
    voice_judge,
    voice_turns,
    voice_usage,
)
from app.modules.solo_activity import voice_selection
from app.modules.solo_activity.voice_phantoms import without_phantoms
from app.modules.solo_activity.voice_readout import to_script
from app.modules.solo_activity.voice_turns import Point, VoiceStep

ToTyping = Literal[
    "done", "capped", "ended", "quota", "practice_quota", "unavailable", "disabled", "idle", "error"
]
# uvicorn's logger: the one the server's log shows at INFO. Never words, names or keys.
_log = logging.getLogger("uvicorn.error")

REFUSED: dict[str, ToTyping] = {
    "ACTIVITY_ENDED": "ended",
    "ACTIVITY_NOT_FOUND": "unavailable",
    "VOICE_TIME_USED_UP": "quota",
    "VOICE_MODE_DISABLED": "disabled",
    "PRACTICE_DAILY_LIMIT": "practice_quota",
    "SOLO_ATTEMPT_NOT_FOUND": "unavailable",
}

# The used time is settled at least this often while audio comes in, so the daily limit holds even
# when no turn finishes; this long without anyone speaking ends voice mode.
SETTLE_SECONDS = 30.0
IDLE_SECONDS = 180.0
# The transcript carries no timings, so when a sentence passes, audio is let through in proportion
# to how much of the transcript is checked, holding back this much (0.3 s of 24 kHz PCM16) for audio
# that may run ahead of its transcript. Audio arriving after that waits for the next sentence to
# pass; the rest goes when the whole reply is checked at the turn's end.
HOLD_BACK_BYTES = 14_400
# A voice session that ends this soon after it was told of a cut did not take it (Gemini models that
# refuse a client turn mid-session close it): a new one is opened with the cut history.
CUT_REFUSED_SECONDS = 10.0
# The browser left while an exchange was under way (the student switched to typing, closed the page
# or lost the connection): the voice model gets this long to finish its reply, unheard, before what
# it has said so far is kept instead.
LEAVE_SECONDS = 20.0
# Both providers use end-of-speech detection. Allow a short interval for the final audio
# to be recognised even before the provider first reports speech.
INPUT_GRACE_SECONDS = 2.0
# GPT-Live can cut a sentence in two and answer only the first part. A rest this short that gets no
# answer in this long belongs to the sentence before it.
TAIL_CHARS = 2
TAIL_SECONDS = 5.0
_NOD = re.compile(r"(?:[對对嗯喔哦好啊]|\W)+")  # listening noises, not part of a sentence

# Whether the course (or the private dialogue) still exists is asked every second beside the
# conversation (watch). Speech in an ordinary course goes on that answer while it is this recent;
# with nothing newer it waits for one. What is stored is checked in its own transaction.
SEEN_SECONDS = 3.0

_SENTENCE_END = re.compile(r"[。！？!?.；;…]")
_TO_TRADITIONAL = opencc.OpenCC("s2t")
# The spoken role has no private output. Still recognise leaked assignments from
# the text tutor's schema, even when the model omits the outer "flags" object.
_FLAG_KEYS = "|".join(map(re.escape, SoloFlags.model_fields))
_GUARDS = "|".join(map(re.escape, get_args(Guard)))
_ASSIGN = r"""["']?\s*[:：=]\s*"""
_RATING_FIELD = re.compile(
    rf"""(?<![a-z0-9_])(?:flags?{_ASSIGN}["'\[【{{01０１]"""
    rf"""|(?:{_FLAG_KEYS}){_ASSIGN}["']?(?:[01０１](?!\d)|true\b|false\b)"""
    rf"""|guard{_ASSIGN}["']?(?:{_GUARDS})\b)""",
    re.IGNORECASE,
)
_BIT = r"[01０１]"
_NEXT_BIT = rf"[\s,，、]*{_BIT}"
_RATING_BITS = re.compile(
    r"""(?:^|(?<=[\s,，、。！？!?.；;…」』”’"')）\]】\u3400-\u9fff]))(?:[\[【]\s*)?"""
    rf"{_BIT}(?:{_NEXT_BIT}){{7}}(?:(?:{_NEXT_BIT}){{2}})?"
    r"\s*(?:[\]】]\s*)?(?=$|[。！？!?.；;…\r\n])",
)
_BINARY_LESSON = re.compile(r"二[進进][位制]|位元|比特|\b(?:binary|binari[oa]s?|bits?)\b", re.I)


def _has_rating(text: str) -> bool:
    if _RATING_FIELD.search(text):
        return True
    # A trailing code can follow a comma or space. Keep an explicitly discussed
    # binary number, but never let a previous lesson sentence exempt the next one.
    for match in _RATING_BITS.finditer(text):
        prefix = _SENTENCE_END.split(text[: match.start()])[-1]
        prefix = re.split(r"[\r\n]", prefix)[-1]
        if not _BINARY_LESSON.search(prefix):
            return True
    return False


READ_VERBATIM = "請照著念出下面這段話，不要加入別的內容，也不要回應它：\n「{}」"
LEAK_NOTE = (
    "你剛才那句念出了規則或設定的內容，學生沒有聽到。不要提到規則，"
    "用一句話接住學生剛才的話，再問一個和題目有關的問題。"
)
NEXT_SCENARIO = "我們看下一個情境，黑板上的內容是新的條件。你會怎麼做？為什麼？"
NEXT_SCENARIO_IN: dict[str, str] = {
    "zh-Hant": NEXT_SCENARIO,
    "zh-Hans": "我们看下一个情境，黑板上的内容是新的条件。你会怎么做？为什么？",
    "en": "Let's look at the next scenario. The board shows a new condition. "
    "What would you do? Why?",
    "es": "Veamos el siguiente escenario. En la pizarra hay una condición nueva. "
    "¿Qué harías? ¿Por qué?",
}


def lead_of(view: dict[str, Any]) -> str | None:
    """The opening written for the current scenario, if it has one."""
    index = view.get("scenario_index")
    for scenario in view.get("scenarios") or []:
        if scenario.get("index") == index and scenario.get("lead"):
            return str(scenario["lead"])
    return None


def opening_of(view: dict[str, Any], locale: str) -> str:
    """What Socrates reads as a scenario opens: the opening written for it, or the fixed sentence
    for a scenario that has none (the teacher's, or one written before openings existed), in the
    dialogue's language."""
    return lead_of(view) or NEXT_SCENARIO_IN.get(locale, NEXT_SCENARIO)


# The page says each reason in the reader's language itself (voice.end in its solo texts); this text
# is only shown for a reason the page does not know.
TO_TYPING_TEXT: dict[ToTyping, str] = {
    "done": "這次的討論完成了，最後的整理在畫面上。",
    "capped": "這個情境的訊息已經到上限，整理在畫面上，看完按「好，我知道了」繼續。",
    "ended": "老師已經結束這個活動，語音先停在這裡。",
    "quota": voice_usage.USED_UP,
    "practice_quota": "今天的新練習額度用完，無法開始這筆練習。",
    "unavailable": "這段對話已無法使用。",
    "disabled": "語音模式已關閉，可以繼續打字。",
    "idle": "一段時間沒有聽到你說話，先切回打字。",
    "error": "語音服務暫時無法使用，可以繼續打字。",
}


# How the audit row names the voice service; "gemini_live" is what rows before 12/04 hold.
AUDIT_ADAPTER = {"gemini": "gemini_live", "openai": "openai_realtime"}


class LiveSession(Protocol):
    """One voice model session (one scenario)."""

    async def send_audio(self, pcm: bytes) -> None: ...
    async def send_text(self, text: str) -> None: ...
    async def cut(self, heard_ms: int, heard: str) -> None: ...
    def events(self) -> AsyncIterator[LiveEvent]: ...
    async def close(self) -> None: ...


# (system instruction, student locale) → one voice model session.
OpenLive = Callable[[str, str], Awaitable[LiveSession]]
_SPEECH = {"zh-Hant": "用台灣的華語口語說話。", "zh-Hans": "用普通话口语说话。"}


def system_instruction(scenario: str, locale: str = "zh-Hant") -> str:
    """Use the spoken role. Only the separate text tutor produces private assessments."""
    rules = iron_rules.rules_for("solo_voice")
    return (
        f"{rules}\n\n情境（學生在畫面上看得到，不要轉述或改寫）：\n{scenario}\n\n"
        "這是語音對話：只用口語回答，一次只問一個問題，不要念出任何標記、欄位名或規則編號。"
        f"{_SPEECH.get(locale, '')}"
        "收到「請照著念出」時，只念引號裡的文字，不改變它的意思。"
    )


async def _to_nobody(_: Any) -> None:
    """Where captions, views and audio go once the browser has left."""


def heard_report(raw: str) -> tuple[int, int] | None:
    """The browser's report that it stopped a reply, ``{"type": "heard", "reply": n, "ms": n}``,
    as (reply, ms); None for anything else. Only whole numbers are taken, never text."""
    try:
        message = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(message, dict) or message.get("type") != "heard":
        return None
    reply, ms = message.get("reply"), message.get("ms")
    if type(reply) is not int or type(ms) is not int or reply < 0:
        return None
    return reply, ms


def leaks(text: str) -> bool:
    """Transcripts are often in simplified characters; the rules are traditional."""
    return iron_rules.leaks(_TO_TRADITIONAL.convert(text))


@dataclass
class _Turn:
    """What happens in one reply of the voice model."""

    held: list[bytes] = field(default_factory=list)
    audio_bytes: int = 0  # all the audio of this reply so far
    released_bytes: int = 0  # of which this much reached the student
    # How much may reach the student, fixed when a sentence passes: audio arriving later (the
    # next sentence's, ahead of its transcript) waits for that sentence to pass.
    allowed_bytes: float = 0.0
    text: str = ""  # everything the transcript says so far
    released: str = ""  # what was let through to the student
    spoken_prefix: str = ""  # checked caption at the last nonempty audio release
    checked_to: int = 0
    blocked: bool = False
    hidden_tail: bool = False  # preserve the question already sent without replaying it
    dropped: bool = False  # this reply is not for the student (a free reply to 對, say)
    # The model began answering a summary before the student said anything (noise, say): held, and
    # dropped at the turn's end unless the student's words arrive after all.
    unasked: bool = False
    interrupted: bool = False
    # Socrates reading a scenario's opening: the page already shows it (the view brought it),
    # so its captions are marked and the chat does not show it a second time.
    opening: bool = False
    readout: bool = False  # Socrates reading a summary (or asking about it again)
    # The student talked over it: the part heard, as transcribed (None while not cut).
    cut: str | None = None
    stored: str | None = None  # what was handed over to be stored for it
    message_id: str | None = None  # the stored message, once it is
    said_at: int | None = None  # its line in the relay's history
    exchange: _Exchange | None = None  # the student's sentence it answers
    # Only for a session with immediate audio:
    sounded_at: float | None = None  # first sound that went out before its sentence was known
    silenced: bool = False  # the relay stopped its sound over what the transcript said
    captioned: bool = False  # the page has a line for this reply
    heard_ms: int | None = None  # where the browser stopped it, for text that comes later

    def heard_text(self, locale: str) -> str:
        """An interruption can leave even an empty prefix of the released text."""
        text = self.released if self.cut is None else self.cut
        return to_script(text.strip(), locale)


@dataclass(eq=False)
class _Exchange:
    """One sentence of the student's and Socrates' reply to it, until both are stored."""

    said: str
    # Resolves to what the student heard of the reply.
    heard: asyncio.Future[str]
    finished_at: float  # when the student finished the sentence (monotonic)
    turn: _Turn | None = None  # the reply; None when none ever came
    key: str | None = None  # the pending turn's key, to give it up when no reply comes
    # The analysis; None until the sentences before this one are stored.
    task: asyncio.Task[VoiceStep] | None = None
    room: int = machine.MESSAGE_LIMIT  # messages the scenario takes after this one
    recut: str | None = None  # the reply was cut after it was handed over: what to keep


class VoiceRelay:
    def __init__(
        self,
        *,
        account_id: str,
        attempt_id: str,
        open_live: OpenLive,
        voice: VoiceConfig,
        source: Literal["system", "teacher"] = "system",
        send_json: Callable[[dict[str, Any]], Awaitable[None]],
        send_audio: Callable[[bytes], Awaitable[None]],
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.account_id = account_id
        self.attempt_id = attempt_id
        self.open_live = open_live
        # Read once when the student connected: the whole conversation keeps it (後台 spec P44).
        self.voice = voice
        self.voice_source = source
        self.send_json = send_json
        self.send_audio_out = send_audio
        self.clock = clock
        self.live: LiveSession | None = None
        self.said = ""  # the transcript of the current turn, as it came (see _words)
        self.turn = _Turn()
        self.phase: Literal["dialogue", "readout", "answer"] = "dialogue"
        self.locale = "zh-Hant"
        self.point: Point | None = None  # the summary being confirmed
        self.spoken: str | None = None  # what Socrates was asked to read
        self.heard_readout = ""
        self.readout_interrupted = False
        self.asks = 0  # times the question was asked again at this point
        self.reads = 0  # times the summary was read again at this point
        self.leak_retries = 0
        # Sentences not stored yet, oldest first; only the first is being analysed.
        self.owed: deque[_Exchange] = deque()
        self.worker: asyncio.Task[None] | None = None  # stores them as their analyses finish
        self.farewell: asyncio.Task[None] | None = None  # the same, when voice is ending
        self.due = False  # a summary waits to be read
        self.shown: dict[str, Any] | None = None  # the last view sent
        self.input_at = 0.0  # when the last words of the student's came in (monotonic)
        self.ended: ToTyping | None = None
        self.counted_at = clock()
        self.active_at = clock()  # last time the student or Socrates said something
        self.stopped = False
        # The browser is gone, but an exchange it began is still being finished (leave).
        self.left = False
        # What the voice model sends is taken in one event at a time; leave() takes its turn too.
        self.order = asyncio.Lock()
        self.changed = asyncio.Event()
        self.drained = False
        self.sent_audio = False
        # Token usage each voice model session reported, for the cost readback (one per scenario).
        self.usage: list[dict[str, Any]] = []
        self.session_adapter: str | None = None
        self.practice = False
        self.seen_at = float("-inf")
        # Replies are numbered by the turn_complete messages the browser got before them: the
        # browser's report names the reply it stopped. The last finished reply may still be
        # playing when the student talks over it.
        self.completed = 0
        self.last: _Turn | None = None
        self.cut_at: float | None = None
        # This session's conversation as the student heard it, for a session opened after a cut.
        self.history: list[list[str]] = []

    @property
    def pending(self) -> asyncio.Task[VoiceStep] | None:
        """The analysis running now."""
        return self.owed[0].task if self.owed else None

    @property
    def immediate(self) -> bool:
        """The session's audio goes out as it arrives (GPT-Live); its text is checked after."""
        return bool(getattr(self.live, "immediate_audio", False))

    @property
    def working(self) -> bool:
        """Whether something said is still being stored in the background."""
        return any(t is not None and not t.done() for t in (self.worker, self.farewell))

    def _words(self) -> str:
        """What the student said in the current turn. Speech recognition's made-up subtitle lines
        are not the student's words; with nothing else there, the student said nothing. Looked for
        in the whole transcript so far, because a line can arrive in pieces."""
        return without_phantoms(self.said).strip()

    # ---- database work, off the event loop ----------------------------------------------------

    async def _db(self, work: Callable[[Any, Account], Any]) -> Any:
        def run() -> Any:
            with transaction() as db:
                return work(db, db.get(Account, self.account_id))

        return await asyncio.to_thread(run)

    async def _scenario(self) -> tuple[str, str]:
        def read(db: Any, account: Account) -> tuple[str, str, str, bool]:
            row = service._locked_attempt(db, account, self.attempt_id)
            a = service._state(row)
            private = practice_records.private_course_for_attempt(db, account.id, row.id)
            return (
                a.state,
                a.progress[a.scenario_index].text,
                voice_turns.locale_of(account),
                private is not None,
            )

        state, scenario, self.locale, self.practice = await self._db(read)
        return state, scenario

    async def _ensure_visible(self) -> None:
        """The student may delete a private dialogue, a teacher the whole course, at any moment."""
        if self.practice or time.monotonic() - self.seen_at >= SEEN_SECONDS:
            await self._look()

    async def _look(self) -> None:
        asked = time.monotonic()
        await service.ensure_prepared_attempt_visible(
            {"account_id": self.account_id, "attempt_id": self.attempt_id}
        )
        self.seen_at = asked

    async def _open(self, scenario: str, history: str = "") -> LiveSession | None:
        await self._ensure_visible()
        if self.ended is not None or self.stopped:
            return None
        instruction = system_instruction(scenario, self.locale) + history
        live = await self.open_live(instruction, self.locale)
        if self.ended is not None or self.stopped:
            await live.close()
            return None
        return live

    # ---- the session ------------------------------------------------------------------------

    async def start(self) -> None:
        state, scenario = await self._scenario()
        if state in service.REVIEW_STATES:
            # Already at the final summary (another tab confirmed after voice was allowed, sol
            # round 13): no voice session, the page gets the attempt as it is, and voice ends (V1).
            view: dict[str, Any] = await self._db(
                lambda db, acc: service.attempt_view(db, acc, self.attempt_id, self.clock())
            )
            await self._view(view)
            await self._after_point(view)
            return
        if state == "confirming":
            point: Point | None = await self._db(
                lambda db, acc: voice_turns.point_of(db, acc, self.attempt_id, self.clock())
            )
            if point is not None and point.capped:
                # At the message limit there is nothing more for voice: the card is the student's
                # (Fizzy 12/08). No voice session is opened, nothing is read or stored again.
                await self._end("capped")
                return
        self.live = await self._open(scenario)
        if self.live is None:
            return
        if self.immediate:
            # It listens while it speaks: the browser keeps sending the microphone during playback
            # and stops only when told the student interrupted.
            await self.send_json({"type": "full_duplex"})
        if state == "confirming":
            await self._read_point()

    async def from_browser(self, pcm: bytes) -> None:
        await self._tick()
        if self.live is not None and self.ended is None and not self.stopped:
            self.sent_audio = True
            await self.live.send_audio(pcm)

    async def watch(
        self, sleep: Callable[[float], Awaitable[None]] = asyncio.sleep, every: float = 1.0
    ) -> None:
        """Check deletion and time limits even when neither socket sends anything."""
        while self.ended is None and not self.stopped:
            await sleep(every)
            try:
                await (self._ensure_visible() if self.practice else self._look())
            except DomainError as refused:
                if refused.code != "SOLO_ATTEMPT_NOT_FOUND":
                    raise
                await self._end("unavailable")
                return
            except SQLAlchemyError:
                continue  # asked again in a second; meanwhile speech waits once seen_at is old
            await self._tick()
            if self._is_tail() and time.monotonic() - self.input_at >= TAIL_SECONDS:
                async with self.order:
                    try:
                        if self._is_tail():
                            await self._fold_tail()
                            await self._maybe_read()
                    except DomainError as refused:
                        if refused.code not in REFUSED:
                            raise
                        await self._end(REFUSED[refused.code])
            if self.due:
                # Nothing else may follow: a failed transcription says nothing (OpenAI).
                async with self.order:
                    try:
                        await self._maybe_read()
                    except DomainError as refused:
                        if refused.code not in REFUSED:
                            raise
                        await self._end(REFUSED[refused.code])

    async def _tick(self) -> None:
        """Settle the used time at least every SETTLE_SECONDS; end after IDLE_SECONDS of nobody
        speaking."""
        if self.ended is not None or self.stopped or self.left:
            return
        now = self.clock()
        if now - self.counted_at >= SETTLE_SECONDS:
            await self._count_time()
        if self.ended is None and now - self.active_at >= IDLE_SECONDS:
            await self._count_time()
            await self._end("idle")

    async def run(self) -> ToTyping:
        """Relays the voice model's events until voice mode ends; returns why."""
        while self.ended is None and not self.stopped:
            live = self.live
            assert live is not None
            async for event in live.events():
                try:
                    await self._on_event(event)
                except DomainError as refused:
                    why = REFUSED.get(refused.code)
                    if why is None:
                        raise
                    await self._end(why)
                if self.ended is not None or live is not self.live:
                    break
            else:
                if self.stopped:
                    break
                if not self.left and live is self.live and self._cut_refused():
                    await self._reopen_after_cut(live)
                    continue
                if live is self.live:
                    await self._end("error")
        return self.ended or "done"

    def _cut_refused(self) -> bool:
        return self.cut_at is not None and self.clock() - self.cut_at <= CUT_REFUSED_SECONDS

    async def _reopen_after_cut(self, old: LiveSession) -> None:
        """The voice model ended its session right after it was told of a cut: a new one, told the
        conversation so far as the student heard it, goes on from there."""
        self.cut_at = None
        self._keep_usage(old)
        _, scenario = await self._scenario()
        lines = "\n".join(f"{who}：{text}" for who, text in self.history)
        history = (
            "\n\n到目前為止的對話（蘇格拉底的話只到學生聽到的地方，「⋯」之後學生沒有聽到）：\n"
            f"{lines}\n接下來先聽學生說。"
            if lines
            else ""
        )
        live = await self._open(scenario, history)
        if live is None:
            return
        async with self.order:
            t, self.turn, self.live = self.turn, _Turn(), live
            if t.heard_text(self.locale) or t.cut is not None:
                self._hand_over(t, cut=True)
            elif t.exchange is not None:
                # Nothing of the reply was heard: the new session's answers the sentence.
                self.turn.exchange, t.exchange.turn = t.exchange, self.turn

    async def leave(self, limit: float = LEAVE_SECONDS) -> None:
        """The browser left (the student switched to typing, closed the page, lost the connection).

        An exchange already under way is not the browser's to end, as a typed message's reply is
        not: the voice model's reply is taken to its end without sound and stored whole, by the
        same step that stores any reply, and the page reads it with the attempt. Only the student
        talking over Socrates cuts a reply short. Nothing new is started: no summary is read out.
        Call it before close; run() must still be running.
        """
        if self.left or self.stopped or self.ended is not None:
            return
        self.left = True
        self.send_json, self.send_audio_out = _to_nobody, _to_nobody
        loop = asyncio.get_running_loop()
        deadline = loop.time() + limit
        await self._settle_time()
        if self.phase != "dialogue" and self.point is not None:
            return  # the confirmation card takes over
        if self.live is not None and self.sent_audio:
            # End the microphone stream with one second of 16 kHz PCM16 silence. This lets
            # server VAD commit a last word without forcing a commit on an empty buffer.
            try:
                await asyncio.wait_for(self.live.send_audio(bytes(32000)), timeout=min(limit, 1))
            except Exception:  # noqa: BLE001 — a closed provider must not discard the transcript
                deadline = loop.time()
        grace = min(deadline, loop.time() + INPUT_GRACE_SECONDS) if self.sent_audio else 0
        while True:
            async with self.order:
                self.changed.clear()
                # A completion can belong to the interrupted reply. Recheck under the same
                # lock as _student_finished, including the full begin_turn transaction.
                now = loop.time()
                if self.ended is not None or now >= deadline:
                    self.drained = True
                    if self.owed or self._words():
                        await self._keep_what_came()
                    return
                transcribing = bool(getattr(self.live, "input_pending", False))
                if self.turn.exchange is None and not transcribing and now >= grace:
                    if self._words():
                        try:
                            await self._finish_words()
                        except DomainError as refused:
                            if refused.code not in REFUSED:
                                raise
                            self.drained = True
                            return
                    elif not self.owed:
                        self.drained = True
                        return
                wake = min(deadline, grace) if now < grace else deadline
            # No lock while waiting for audio. Some provider events (e.g. failed ASR)
            # clear input_pending without emitting a transcript.
            with suppress(TimeoutError):
                await asyncio.wait_for(self.changed.wait(), min(wake - loop.time(), 0.25))

    async def _keep_what_came(self) -> None:
        """No more of the voice model's replies will come (it did not finish in time, its session
        ended, or voice is ending). Every sentence said is stored and analysed, in order; a reply
        is kept as far as it passed the checks, marked as cut. A sentence with no reply at all
        becomes 「暫時無法回應」, so 再試一次 is offered at once and typing answers it, instead of
        after the stale wait. Called holding ``order``."""
        try:
            # The interrupted reply's turn_complete may never arrive.
            t = self.turn
            if t.heard_text(self.locale) or t.cut is not None:
                self._hand_over(t, cut=True)
            if self._words() and (self.phase == "dialogue" or self.point is None):
                if t.exchange is not None:
                    self.turn = _Turn()  # said over that reply: a sentence of its own
                await self._finish_words()
            while self.owed:
                head = self.owed[0]
                assert head.task is not None
                if head.heard.done():
                    await asyncio.wait([head.task])
                    await self._settle(head)
                    continue
                head.task.cancel()
                with suppress(asyncio.CancelledError):
                    await head.task
                await self._give_up(head.key)
                self.owed.popleft()
                await self._begin_next()
        except Exception as failed:  # noqa: BLE001 — a refusal writes nothing more (_broke)
            await self._broke(failed)

    async def _give_up(self, key: str | None) -> None:
        if key is not None:
            await self._db(lambda db, acc: voice_turns.give_up_turn(db, acc, self.attempt_id, key))

    def _drop_owed(self) -> None:
        """Nothing more may be written: the analyses stop and what waits is let go."""
        for exchange in self.owed:
            if exchange.task is not None:
                exchange.task.cancel()
                # Its refusal, if it has one, is already being acted on.
                exchange.task.add_done_callback(lambda t: t.cancelled() or t.exception())
        self.owed.clear()

    async def close(self) -> None:
        """The browser left: count the time, end the voice model session, say nothing more.
        What was said is stored first."""
        self.stopped = True
        # Before what was said is stored: the wait for the analyses is not the student's time.
        await self._count_time()
        if self.farewell is not None:
            await self.farewell
        elif self.owed:
            async with self.order:
                self.drained = True
                await self._keep_what_came()
        if self.worker is not None:
            # Everything is stored: what it was still about to show or read is moot.
            self.worker.cancel()
            await asyncio.gather(self.worker, return_exceptions=True)
        if self.live is not None:
            await self.live.close()
            self._keep_usage(self.live)  # closing brings the last count of billed seconds
            self.live = None
        await asyncio.to_thread(self._record_usage)

    def _keep_usage(self, live: LiveSession) -> None:
        # A session that is not its connection's usual one says so (GPT-Live).
        self.session_adapter = getattr(live, "audit_adapter", None)
        usage = getattr(live, "usage", None)
        if usage:
            self.usage.append(dict(usage))

    def _record_usage(self) -> None:
        """One audit row per voice model session, as for every other model call."""
        for usage in self.usage:
            record_direct_call_audit(
                actor_id=self.account_id,
                endpoint="solo.voice",
                role="voice",
                binding={
                    "adapter": self.session_adapter or AUDIT_ADAPTER[self.voice.adapter],
                    "model": self.voice.model,
                },
                state="READY",
                audit={"token_usage": usage, "voice_source": self.voice_source},
            )
        self.usage = []

    async def _end(self, why: ToTyping) -> None:
        if self.ended is None and not self.stopped:
            self.ended = why
            self.changed.set()
            if why == "unavailable":
                self._drop_owed()
            elif self.owed and not self.left:
                # The page stops voice on this message and reads the attempt again: what was said
                # is stored before it is told.
                self.farewell = asyncio.create_task(self._say_goodbye(why))
                return
            await self._tell_end(why)

    async def _tell_end(self, why: ToTyping) -> None:
        await self.send_json({"type": "to_typing", "reason": why, "text": TO_TYPING_TEXT[why]})

    async def _say_goodbye(self, why: ToTyping) -> None:
        async with self.order:
            await self._keep_what_came()
        await self._tell_end(why)

    # ---- events -------------------------------------------------------------------------------

    async def _on_event(self, event: LiveEvent) -> None:
        async with self.order:
            if self.drained:
                return
            await self._take_in(event)
            if self.left and event.kind in ("input_text", "turn_complete"):
                self.changed.set()

    async def _take_in(self, event: LiveEvent) -> None:
        if event.kind in ("input_text", "output_text", "audio"):
            self.active_at = self.clock()
        if event.kind == "input_text":
            await self._ensure_visible()
            self.said += str(event.data)
            self.input_at = time.monotonic()
        elif (
            event.kind in (("output_text",) if self.immediate else ("audio", "output_text"))
            and self._words()
            and self.turn.exchange is None
            and self.ended is None
            # GPT-Live: a nod while the summary is read is not the answer to it.
            and not (self.immediate and self.phase == "readout" and self.point is not None)
        ):
            turn = self.turn
            await self._student_finished()
            if self.turn is not turn:
                # Settling the answer moved voice to a new session (the next scenario): this event
                # is the old session's reply and must not leak into the new one (sol round 12).
                return
        elif event.kind in ("audio", "output_text") and self.phase == "answer":
            t = self.turn
            if t.exchange is None and not (t.text or t.audio_bytes or t.interrupted):
                t.unasked = True
        if event.kind == "audio":
            await self._audio(bytes(event.data) if isinstance(event.data, bytes) else b"")
        elif event.kind == "output_text":
            await self._output_text(str(event.data))
        elif event.kind == "interrupted":
            self.turn.interrupted = True
            self.turn.held.clear()
            if self.phase == "readout":
                # Cut off mid-summary: what was heard so far is what the answer is about, until the
                # browser reports where it stopped (heard_from_browser).
                heard = to_script(self.turn.released.strip(), self.locale)
                self.heard_readout, self.readout_interrupted = heard, True
                self.phase = "answer"
            await self.send_json({"type": "interrupted"})
        elif event.kind == "turn_complete":
            await self._turn_complete()

    async def _student_finished(self) -> None:
        """The voice model began answering: the student's sentence is complete."""
        said, self.said = to_script(self._words(), self.locale), ""
        self.history.append(["學生", said])
        self.turn.unasked = False
        if self.phase == "dialogue" or self.point is None:
            await self._take_sentence(said)
            return
        if self.point.capped:
            # Nothing to answer at the message limit: the card is the student's to acknowledge.
            self.turn.dropped = True
            await self._keep_limit_readout(self.heard_readout)
            return
        await self._ensure_visible()
        await self.send_json({"type": "student", "text": said})
        # The student answered the summary: judge before anything the model says gets through.
        point, spoken = self.point, self.spoken or ""
        heard, interrupted = self.heard_readout, self.readout_interrupted
        prepared = await self._db(
            lambda db, acc: voice_judge.prepare(
                db,
                acc,
                self.attempt_id,
                summary=point.summary,
                heard=heard,
                said=said,
                at=self.clock(),
            )
        )
        judgment = await voice_judge.judge(
            prepared,
            expected=point.expected,
            parts=point.parts,
            heard=heard,
            interrupted=interrupted,
            said=said,
            locale=self.locale,
        )
        step: VoiceStep = await self._db(
            lambda db, acc: voice_turns.answer(
                db,
                acc,
                self.attempt_id,
                point=point,
                spoken=spoken,
                heard=heard,
                cut=interrupted,
                said=said,
                judgment=judgment,
                asks=self.asks,
                reads=self.reads,
                at=self.clock(),
                skip_empty=self.immediate,
            )
        )
        if step.tutor is not None:
            # 不太對 or withdrawn: the answer is the next message, and the tutor answers it.
            self._leave_point()
            self._owe(self._exchange(said))
            await self._finish_later(step.tutor)
            return
        # The voice model's own reply to the answer is not for the student.
        self.turn.dropped = True
        self.turn.held.clear()
        if step.say is not None:
            if step.say == point.expected:
                self.reads += 1
            else:
                self.asks += 1
            again = step.say
            await self._after_turn(lambda: self._say(again))
            return
        self._leave_point()
        await self._confirmed(step)

    # ---- storing what was said ------------------------------------------------------------------

    def _is_tail(self) -> bool:
        """What waits is only the last character or two of a sentence already taken."""
        return (
            self.immediate
            and self.ended is None
            and self.phase == "dialogue"
            and self.turn.exchange is None
            and not self.turn.audio_bytes
            and any(who == "學生" for who, _ in self.history)
            and bool(self._words())
            and (
                sum(c.isalnum() for c in self._words()) <= TAIL_CHARS
                or bool(_NOD.fullmatch(self._words()))
            )
            and not getattr(self.live, "input_pending", False)
        )

    async def _fold_tail(self) -> None:
        """The tail joins the sentence before it: no turn of its own, nothing to retry."""
        tail, self.said = to_script(self._words(), self.locale), ""
        if _NOD.fullmatch(tail):
            return  # dropped: it only stood in the way of what comes next
        if self.owed and self.owed[-1].task is None:
            self.owed[-1].said += tail  # not stored yet
            return
        view = await self._db(
            lambda db, acc: voice_turns.add_tail(db, acc, self.attempt_id, tail, self.clock())
        )
        await self._view(view)

    async def _finish_words(self) -> None:
        """No reply will start them: store what waits."""
        await (self._fold_tail() if self._is_tail() else self._student_finished())

    async def _take_sentence(self, said: str) -> None:
        """A sentence of the dialogue: shown at once, and stored and analysed when its turn comes.
        Called holding ``order``."""
        exchange = self._exchange(said)
        self.due = False  # talked past: a summary not read yet counts as not heard
        if self.owed:
            self._owe(exchange)
            await self.send_json({"type": "student", "text": said})
            return
        prepared, view = await self._begin(said)
        if prepared is not None:
            await self._ensure_visible()
            await self._view(view)
        await self.send_json({"type": "student", "text": said})
        if prepared is None:
            self._not_analysed(self.turn)
            return
        self._owe(exchange)
        await self._finish_later(prepared)

    def _exchange(self, said: str) -> _Exchange:
        """The sentence just finished and the reply under way."""
        # The speech service's own end of speech where it tells it, else the last words' arrival.
        finished_at = getattr(self.live, "speech_ended", None) or self.input_at
        heard = asyncio.get_running_loop().create_future()
        return _Exchange(said, heard, finished_at, self.turn)

    def _owe(self, exchange: _Exchange) -> None:
        self.turn.exchange = exchange
        self.owed.append(exchange)
        if self.turn.sounded_at is not None:
            self._log_delay(exchange, self.turn.sounded_at)

    async def _begin(self, said: str) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
        """Stores the sentence as the student's message. Returns what finish_turn needs (None when
        no analysis follows) and the view to show first, when a summary was set aside for it."""

        def work(db: Any, account: Account) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
            if voice_turns.keep_words(db, account, self.attempt_id, said, self.clock()):
                return None, None
            try:
                view = voice_turns.set_summary_aside(db, account, self.attempt_id, self.clock())
            except DomainError as refused:
                if refused.code != "SOLO_ACTION_UNAVAILABLE":
                    raise
                return None, None  # at the message limit: the summary is all that is left
            prepared = voice_turns.begin_turn(
                db, account, self.attempt_id, said, self.clock(), practice_clock=self.clock
            )
            return prepared, view

        begun: tuple[dict[str, Any] | None, dict[str, Any] | None] = await self._db(work)
        return begun

    def _not_analysed(self, turn: _Turn) -> None:
        """No analysis follows the sentence: the reply to it is not for the student, and the page
        is shown where the attempt is (at the message limit, its summary is read)."""
        turn.exchange = None
        turn.dropped = True
        turn.held.clear()
        self.due = True

    async def _begin_next(self) -> dict[str, Any] | None:
        """The first waiting sentence's turn has come. Returns the view to show instead of the last
        analysis' when a summary was set aside for it."""
        while self.owed:
            exchange = self.owed[0]
            prepared, view = await self._begin(exchange.said)
            if prepared is not None:
                await self._finish_later(prepared)
                return view
            self.owed.popleft()
            self.due = True
            if exchange.turn is self.turn:
                self._not_analysed(self.turn)
        return None

    async def _finish_later(self, prepared: dict[str, Any]) -> None:
        """Starts the analysis of the first sentence not stored yet."""
        exchange = self.owed[0]
        exchange.key = prepared.get("key")
        exchange.room = prepared.get("room", machine.MESSAGE_LIMIT)
        prepared["moved_on"] = lambda: self._moved_on(exchange)
        prepared["skip_empty"] = self.immediate  # talked over before any of its text came
        exchange.task = asyncio.create_task(voice_turns.finish_turn(prepared, exchange.heard))
        if self.worker is None or self.worker.done():
            self.worker = asyncio.create_task(self._work())

    def _moved_on(self, exchange: _Exchange) -> bool:
        return (
            any(other is not exchange for other in self.owed)
            or bool(self._words())
            or bool(getattr(self.live, "input_pending", False))
        )

    def _hand_over(self, t: _Turn, cut: bool = False) -> None:
        """What the student heard of the reply goes to be stored."""
        if t.exchange is None or t.exchange.heard.done():
            return
        t.stored = voice_cut.kept(t.heard_text(self.locale), cut or t.cut is not None)
        t.exchange.heard.set_result(t.stored)

    async def _work(self) -> None:
        """Stores one analysis after another, each when the conversation is between two events."""
        while self.owed:
            head = self.owed[0]
            if head.task is None:
                return
            await asyncio.wait([head.task])
            async with self.order:
                if self.owed and self.owed[0] is head:
                    try:
                        await self._settle(head)
                        await self._maybe_read()
                        await self._count_time()
                    except Exception as failed:  # noqa: BLE001 — never lost with the task
                        await self._broke(failed)
            self.changed.set()

    async def _broke(self, failed: Exception) -> None:
        """Storing in the background failed. A refusal ends voice as it does anywhere else; for
        anything else the words are kept, the turn offers 再試一次, and voice ends."""
        why = REFUSED.get(failed.code) if isinstance(failed, DomainError) else None
        if why is not None:
            self._drop_owed()
            await self._end(why)
            return
        # The kind only: a database error's message carries what the student said.
        _log.error("voice storing failed: %s", type(failed).__name__)
        try:
            # Each leaves the queue once it is safe: close() waits while anything is in it.
            while self.owed:
                exchange = self.owed[0]
                if exchange.task is None:
                    # Kept with the others (keep_words), or stored and given up at once.
                    prepared, _ = await self._begin(exchange.said)
                    await self._give_up((prepared or {}).get("key"))
                else:
                    exchange.task.cancel()
                    await asyncio.gather(exchange.task, return_exceptions=True)
                    await self._give_up(exchange.key)
                self.owed.popleft()
        except Exception as again:  # noqa: BLE001
            _log.error("voice storing failed: %s", type(again).__name__)
            self._drop_owed()
        await self._end("error")

    async def _settle(self, head: _Exchange) -> None:
        """The first analysis is done: the page gets its view, and the next sentence's begins.
        Called holding ``order``."""
        assert head.task is not None
        if head.task.cancelled():
            self.owed.popleft()
            return
        step = head.task.result()
        self.owed.popleft()
        if self.ended == "unavailable":
            return
        # Cut after it was handed over but before it was stored: changed now, shown once.
        view = await self._apply_recut(head, step.reply_id) or step.view
        refused: DomainError | None = None
        if self.owed and self.owed[0].task is None:
            try:
                view = await self._begin_next() or view
            except DomainError as error:
                refused = error
                self._drop_owed()
        await self._view(view)
        if head.turn is not None:
            head.turn.message_id = step.reply_id
        again = await self._apply_recut(head, step.reply_id)
        if again is not None:
            await self._view(again)
        if refused is not None:
            raise refused
        # The browser is gone: the exchange is stored, and nothing more is said.
        if step.say is not None and not self.owed and not self.left:
            self.due = True

    async def _maybe_read(self) -> None:
        """A summary waits until everything said is stored and nobody is talking (a second reply
        asked of the voice model while one is being made ends its session). Holding ``order``."""
        if not self.due or self.owed or self.left or self.stopped or self.ended is not None:
            return
        t = self.turn
        if (
            self._words()
            or t.exchange is not None
            or t.audio_bytes
            or t.text
            or getattr(self.live, "input_pending", False)
            or getattr(self.live, "responding", False)
        ):
            return
        self.due = False
        await self._read_point()

    async def _audio(self, chunk: bytes) -> None:
        t = self.turn
        if t.blocked or t.hidden_tail or t.dropped or t.interrupted:
            return
        if t.audio_bytes == 0:
            t.readout = self.phase == "readout"
        t.held.append(chunk)
        t.audio_bytes += len(chunk)
        if self.immediate and self.phase != "answer":
            await self._release(whole=True)
        elif t.checked_to:
            await self._release()

    async def _release(self, whole: bool = False) -> None:
        """Let held audio through up to what the last passed sentence allowed (all of it once the
        whole reply is checked)."""
        t = self.turn
        allowed = float("inf") if whole else t.allowed_bytes
        while t.held and t.released_bytes + len(t.held[0]) <= allowed:
            if self.ended is not None or self.stopped:
                t.held.clear()
                return
            chunk = t.held.pop(0)
            if not t.released_bytes and chunk and t.exchange is not None:
                self._log_delay(t.exchange)
            elif not t.released_bytes and chunk and self.immediate:
                t.sounded_at = time.monotonic()
            t.released_bytes += len(chunk)
            await self.send_audio_out(chunk)
            if chunk:
                t.spoken_prefix = t.released

    def _log_delay(self, exchange: _Exchange, sounded_at: float | None = None) -> None:
        """From the student's last word to the first sound of the answer, and how many sentences
        were still being stored ahead of this one."""
        if self.left:
            return  # nobody hears it
        ahead = self.owed.index(exchange) if exchange in self.owed else 0
        ms = max(0, round(((sounded_at or time.monotonic()) - exchange.finished_at) * 1000))
        _log.info("voice reply delay ms=%d waiting=%d", ms, ahead)

    async def _output_text(self, text: str) -> None:
        t = self.turn
        if self.immediate and t.interrupted and not (t.dropped or t.blocked or t.hidden_tail):
            await self._late_text(t, text)  # the words of sound already played
            return
        if t.dropped or t.interrupted or t.hidden_tail:
            return
        t.text += text
        if t.blocked or t.unasked:
            return
        if self.immediate and self.phase != "answer":
            await self._release(whole=True)  # what was held while an answer was judged
        ends = [m.end() for m in _SENTENCE_END.finditer(t.text, t.checked_to)]
        if ends:
            await self._check(ends[-1])

    def _passes(self, text: str) -> bool:
        return not (leaks(text) or _has_rating(text))

    async def _late_text(self, t: _Turn, text: str) -> None:
        """Immediate audio: the transcript of a talked-over reply can follow the report of where
        it stopped. What was heard is worked out again as it comes."""
        t.text += text
        if t.heard_ms is None or t.opening or not self._passes(t.text):
            return
        part, _ = voice_cut.heard_part(t.text, t.audio_bytes, t.heard_ms)
        if part == t.cut:
            return
        t.cut = t.released = part
        heard = t.heard_text(self.locale)
        if t.readout:
            self.heard_readout = heard
        if t.captioned:
            await self.send_json({"type": "cut", "text": voice_cut.kept(heard, True)})

    async def _silence(self, t: _Turn) -> None:
        """Immediate audio: the transcript shows what must not be said. No more of the reply goes
        out, the browser drops what it has not played, and only the text that passed is kept."""
        t.held.clear()
        t.blocked = not t.released
        t.hidden_tail = not t.blocked
        t.silenced = True
        await self.send_json({"type": "interrupted"})

    async def _check(self, upto: int) -> None:
        """Lets the held audio through when the transcript up to ``upto`` passes."""
        t = self.turn
        if self.immediate and not self._passes(t.text[:upto]):
            await self._silence(t)
            return
        if _has_rating(t.text[t.checked_to : upto]):
            # Without word timestamps, the mixed buffer cannot safely be split.
            # Retract any caption ahead of playback. Retry only a silent turn.
            t.held.clear()
            t.blocked = not t.released_bytes
            t.hidden_tail = not t.blocked
            if t.released != t.spoken_prefix:
                t.released = t.spoken_prefix
                if not t.opening:
                    await self.send_json({"type": "cut", "text": t.heard_text(self.locale)})
            return
        if leaks(t.text[:upto]):
            t.blocked = True
            t.held.clear()
            return
        t.checked_to = upto
        t.allowed_bytes = t.audio_bytes * upto / max(len(t.text), 1) - HOLD_BACK_BYTES
        t.released = t.text[:upto]
        await self._ensure_visible()
        if t.interrupted or self.ended is not None or self.stopped:
            return  # cut or ended while it was asked: the whole sentence must not follow that
        caption: dict[str, Any] = {"type": "caption", "text": to_script(t.released, self.locale)}
        if t.opening:
            caption["opening"] = True
        await self.send_json(caption)
        t.captioned = True
        await self._release()

    async def _turn_complete(self) -> None:
        await self._ensure_visible()
        t = self.turn
        if (
            self.immediate
            and t.audio_bytes
            and t.exchange is None
            and self.phase != "readout"
            and self._words()
            and self.ended is None
        ):
            # Heard before any text of it came (or with none): the sentence still counts.
            await self._student_finished()
            if self.turn is not t:
                return
        if t.unasked:
            # Nothing was answered: 「好，就這樣確認了」 would claim a confirmation that did not happen.
            t.dropped = True
            t.held.clear()
        if not (t.dropped or t.blocked or t.interrupted or t.hidden_tail) and t.checked_to < len(
            t.text
        ):
            await self._check(len(t.text))
        if t.text and t.checked_to == len(t.text) and not (t.dropped or t.blocked or t.interrupted):
            # The whole reply is checked: the audio that came late or was held back goes too.
            await self._release(whole=True)
        if self.ended is not None or self.stopped:
            return
        self.turn = _Turn()
        self.last = t
        self.completed += 1
        await self.send_json({"type": "turn_complete"})
        if t.blocked:
            # Said again, it answers the same sentence.
            self.turn.exchange = t.exchange
            if t.exchange is not None:
                t.exchange.turn = self.turn
            await self._leaked()
            return
        self.leak_retries = 0
        if t.dropped:
            await self._run_after()
            await self._maybe_read()
            return
        heard = t.heard_text(self.locale)
        if t.released_bytes and not t.opening:
            t.said_at = len(self.history)
            self.history.append(["蘇格拉底", voice_cut.kept(heard, t.cut is not None)])
        if self.phase == "readout" and self.point is None:
            # The pull-back sentence: it is the reply, not a summary awaiting an answer.
            self.phase = "dialogue"
        if self.phase == "readout":
            self.heard_readout, self.readout_interrupted = heard, t.interrupted
            self.phase = "answer"
            if self.point is not None and self.point.capped:
                # At the message limit there is nothing to answer: what was heard is kept, and
                # the student acknowledges the summary on the card.
                await self._keep_limit_readout(heard)
            await self._count_time()
            return
        if self.phase == "answer" and t.interrupted:
            # The interrupted readout's own end: the answer is still to come, except at the message
            # limit, where there is none (whatever the student cut in with acknowledges nothing).
            if self.point is not None and self.point.capped:
                await self._keep_limit_readout(self.heard_readout)
            await self._count_time()
            return
        self._hand_over(t)
        if self.owed and len(self.owed) - 1 >= self.owed[0].room:
            # The message limit leaves nothing for a further sentence: wait, as nothing said now
            # could be stored.
            try:
                while self.owed and self.owed[0].task is not None:
                    head = self.owed[0]
                    assert head.task is not None
                    await asyncio.wait([head.task])
                    await self._settle(head)
            except Exception as failed:  # noqa: BLE001 — as in _work
                await self._broke(failed)
        await self._maybe_read()
        await self._count_time()

    # ---- talking over Socrates ------------------------------------------------------------------

    async def heard_from_browser(self, reply: int, ms: int) -> None:
        """The browser stopped reply number ``reply`` after playing ``ms`` milliseconds of it."""
        if self.ended is not None or self.stopped:
            return
        if reply == self.completed:
            t, live = self.turn, True
        elif reply == self.completed - 1 and self.last is not None:
            t, live = self.last, False
        else:
            return
        if t.released_bytes == 0 or t.cut is not None or t.dropped or t.blocked or t.silenced:
            return  # nothing of it was playing, or it is already cut
        ms = voice_cut.clamp_ms(ms, t.released_bytes)
        part, cut = voice_cut.heard_part(t.text, t.audio_bytes, ms)
        if len(part) > len(t.released) and not (self.immediate and self._passes(part)):
            part = t.released
        if live:
            cut = True  # still being said: whatever comes after it goes unheard
        if not cut:
            return  # the student heard all of it
        self.active_at = self.clock()
        t.cut = part
        if self.immediate:
            t.heard_ms = ms
            t.released = part if len(part) > len(t.released) else t.released
        if live:
            t.interrupted = True
            t.held.clear()
        heard = to_script(part.strip(), self.locale)
        if t.opening:
            # A scenario's opening keeps the teacher's text: only its sound stopped.
            return
        kept = voice_cut.kept(heard, True)
        if self.live is not None:
            self.cut_at = self.clock()
            await self.live.cut(ms, heard)
        message: dict[str, Any] = {"type": "cut", "text": kept}
        exchange = t.exchange
        if exchange is not None and t.stored is not None and not t.readout:
            exchange.recut = kept  # handed over already: the stored message changes too
        if exchange is not None and self.owed and exchange is not self.owed[-1]:
            # Not the newest line the page shows: it gets them all.
            message["unstored"] = self._unstored()
        if t.captioned or not self.immediate:
            await self.send_json(message)
        if t.said_at is not None:
            self.history[t.said_at][1] = kept
        if t.readout:
            # The summary's answer is judged against what was heard of it (without 「⋯」).
            self.heard_readout, self.readout_interrupted = heard, True
            if live and self.phase == "readout":
                self.phase = "answer"
            return
        if t.stored is None or exchange is None:
            return  # stored as cut when it is handed over (_turn_complete)
        if t.message_id is None:
            return  # changed as soon as it is stored (_settle)
        view = await self._apply_recut(exchange, t.message_id)
        if view is None:
            return
        if not self.owed:
            await self._view(view)
        elif self.shown is not None:
            # The attempt is waiting for the next sentence's analysis, a view the student could not
            # talk in: the page gets the one it has, with this reply changed.
            messages = [
                {**m, "text": kept} if m.get("id") == t.message_id else m
                for m in self.shown.get("messages", [])
            ]
            await self._view({**self.shown, "messages": messages})

    async def _apply_recut(
        self, exchange: _Exchange, message_id: str | None
    ) -> dict[str, Any] | None:
        kept, exchange.recut = exchange.recut, None
        if kept is None or message_id is None:
            return None
        view: dict[str, Any] | None = await self._db(
            lambda db, acc: voice_turns.cut_reply(db, acc, self.attempt_id, message_id, kept)
        )
        return view

    def _unstored(self) -> list[dict[str, str]]:
        """What the page shows that no view holds yet, oldest first."""
        lines = []
        for exchange in self.owed:
            lines.append({"role": "student", "text": exchange.said})
            t = exchange.turn
            if exchange.recut is not None:
                reply = exchange.recut
            elif exchange.heard.done():
                reply = exchange.heard.result()
            elif t is not None and t.released.strip():
                reply = voice_cut.kept(t.heard_text(self.locale), t.cut is not None)
            else:
                reply = ""
            if reply and not (self.immediate and not reply.strip(voice_cut.CUT)):
                lines.append({"role": "tutor", "text": reply})
        t = self.turn
        if lines and t.exchange is None and not (t.opening or t.dropped) and t.released.strip():
            # A reply to no sentence (to a noise, say) is on the page while it plays.
            lines.append({"role": "tutor", "text": t.heard_text(self.locale)})
        return lines

    async def _leaked(self) -> None:
        if self.leak_retries == 0:
            self.leak_retries = 1
            await self._send(LEAK_NOTE)
            return
        # Said again and still leaking: the pull-back sentence, read as written.
        if self.leak_retries == 1:
            self.leak_retries = 2
            await self._say(iron_rules.fallback_text(service.PROGRAM) or LEAK_NOTE)
            return
        await self._end("error")

    # ---- what Socrates says next --------------------------------------------------------------

    _after: Callable[[], Awaitable[None]] | None = None

    async def _after_turn(self, then: Callable[[], Awaitable[None]]) -> None:
        self._after = then

    async def _run_after(self) -> None:
        then, self._after = self._after, None
        if then is not None:
            await then()
        await self._count_time()

    async def _send(self, text: str) -> None:
        await self._ensure_visible()
        if self.live is None:
            return  # closed while it was asked
        await self.live.send_text(text)

    async def _say(self, text: str) -> None:
        """Socrates reads ``text``; a readout waits for the student's answer."""
        self.spoken = text
        self.phase = "readout"
        await self._send(READ_VERBATIM.format(text))

    async def _read_point(self) -> None:
        """The attempt is at a confirmation point: Socrates reads its summary."""
        point: Point | None = await self._db(
            lambda db, acc: voice_turns.point_of(db, acc, self.attempt_id, self.clock())
        )
        if point is None or point.kind != "scenario":
            # Not at a scenario's summary any more (another tab settled it while voice was
            # starting, say): the page gets the attempt as it is now, and voice goes on from there;
            # at the final summary that means it ends (V1).
            view: dict[str, Any] = await self._db(
                lambda db, acc: service.attempt_view(db, acc, self.attempt_id, self.clock())
            )
            await self._view(view)
            if view.get("state") != "confirming":
                await self._after_point(view)
            return
        self.point, self.asks, self.reads = point, 0, 0
        await self._say(point.expected)

    def _leave_point(self) -> None:
        self.point, self.spoken, self.asks, self.reads = None, None, 0, 0
        self.phase = "dialogue"

    async def _keep_limit_readout(self, heard: str) -> None:
        point = self.point
        assert point is not None
        view = await self._db(
            lambda db, acc: voice_turns.keep_limit_readout(
                db, acc, self.attempt_id, point, heard, self.clock()
            )
        )
        self._leave_point()
        await self._view(view)
        if view.get("state") == "confirming":
            await self._end("capped")
        else:
            # The student pressed 好，我知道了 while it was read: on from where they are now.
            await self._after_point(view)

    async def _view(self, view: dict[str, Any] | None) -> None:
        if view is not None:
            await self._ensure_visible()
            self.shown = view
            message: dict[str, Any] = {"type": "view", "view": view}
            unstored = self._unstored()
            if unstored:
                # Said and not in this view yet: the page keeps showing these.
                message["unstored"] = unstored
            await self.send_json(message)

    async def _confirmed(self, step: VoiceStep) -> None:
        if step.follow is not None:
            view = await service.finish_action(step.follow)
        else:
            view = step.view
        await self._view(view)
        await self._after_point(view or {})

    async def _after_point(self, view: dict[str, Any]) -> None:
        """What follows a settled point: the next scenario by voice, or the end of voice at the final
        summary (the card's)."""
        state = view.get("state")
        if state == "between_scenarios":
            await self._next_scenario()
        elif state == "answering":
            # Only a written scenario follows a settled point this way: it is entered as soon as it
            # exists, so there is no next_scenario to send.
            await self._enter_scenario(view)
        elif state == "confirming":
            await self._read_point()
        elif state in service.REVIEW_STATES:
            # The final summary is the card's: voice ends here.
            await self._end("done")

    async def _next_scenario(self) -> None:
        def advance(db: Any, account: Account) -> dict[str, Any]:
            out: dict[str, Any] = service.begin_action(
                db, account, self.attempt_id, "next_scenario", None, self.clock()
            )
            return out

        out = await self._db(advance)
        await self._view(out.get("view"))
        await self._enter_scenario(out.get("view") or {})

    async def _enter_scenario(self, view: dict[str, Any]) -> None:
        """The attempt is in a new scenario: a voice model session of its own, opened by Socrates."""
        old = self.live
        _, scenario = await self._scenario()
        live = await self._open(scenario)
        if live is None:
            return
        self.live = live
        self._leave_point()
        self.history = []
        if old is not None:
            await old.close()
            self._keep_usage(old)
        # A new session, a new turn: the old session's unfinished reply (the free reply to 對,
        # dropped) must not silence the opening.
        # Only a written opening is already in the chat; the fixed sentence is not (sol round 11).
        self.turn = _Turn(opening=lead_of(view) is not None)
        await self._send(READ_VERBATIM.format(opening_of(view, self.locale)))

    # ---- time and switch -------------------------------------------------------------------

    async def _settle_time(self) -> tuple[float, bool]:
        """Adds the time since the last count to the student's used time; returns what is left
        today and whether voice mode is still switched on."""
        now = self.clock()
        spent, self.counted_at = now - self.counted_at, now

        def count(db: Any, account: Account) -> tuple[float, bool]:
            left = voice_usage.settle(db, self.account_id, spent, now, self.voice_source)
            connection_ready = (
                self.voice_source == "teacher"
                or ai_service.usable_voice_config(db, course_service.practice_owner(db).id)
                is not None
            )
            return left, voice_mode_ready(db) and connection_ready

        settled: tuple[float, bool] = await self._db(count)
        return settled

    async def _count_time(self) -> None:
        if self.left:
            return  # settled when the browser left: finishing the exchange is not the student's time
        left, ready = await self._settle_time()
        if not ready:
            await self._end("disabled")
        elif left <= 0:
            await self._end("quota")


def available(
    db: Any,
    account: Account,
    attempt_id: str,
    at: float,
    *,
    practice_clock: Callable[[], float] | None = None,
) -> machine.AttemptState:
    """The attempt voice can join: the student's own, talking or at a scenario's summary to
    confirm (the final summary is the card's), time left today."""
    row = service._locked_attempt(db, account, attempt_id)
    if not voice_mode_ready(db):
        raise DomainError("VOICE_MODE_DISABLED", 403)
    # #212: once the activity has ended (time up, or the teacher's 立即結束) voice cannot open
    # either, whatever state the attempt is in; the same refusal every other action gets.
    service._refuse_if_ended(db, row, at)
    selected = voice_selection.for_attempt(db, row)
    if selected.config is None:
        raise DomainError("VOICE_MODE_DISABLED", 403)
    a = service._state(row)
    actions = machine.actions_for(a, at)
    if "send_message" not in actions and a.state != "confirming":
        raise DomainError("SOLO_ACTION_UNAVAILABLE", 409)
    if "send_message" in actions:
        practice_records.ensure_first_message_allowed(db, account, row, at, clock=practice_clock)
    if selected.counts_toward_daily_limit and voice_usage.remaining(db, account.id, at) <= 0:
        raise DomainError("VOICE_TIME_USED_UP", 429)
    state: machine.AttemptState = a
    return state
