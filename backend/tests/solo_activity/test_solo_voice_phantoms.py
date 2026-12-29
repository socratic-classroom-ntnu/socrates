"""Voice mode: subtitle lines the speech recognition made up are not what the student said.

Reported by a student: a spoken message began with 「請不吝點贊 訂閱 轉發 打賞支持明鏡與點點欄目」.
Nobody said it: recognisers return such lines for silence or noise. The line is neither stored,
shown nor judged, the student's own words are kept as transcribed, and a turn with nothing else in
it is a turn in which the student said nothing (as an empty transcript already was).
"""

import asyncio
import base64
import json

import pytest

from app.modules.ai_providers.gemini_live import GeminiLiveSession
from app.modules.ai_providers.openai_realtime import OpenAIRealtimeSession
from app.modules.solo_activity import voice_relay as vr
from app.modules.solo_activity.repositories import SoloAttempt
from app.modules.solo_activity.voice_phantoms import without_phantoms
from app.modules.solo_activity.voice_readout import readout
from app.modules.platform import storage
from tests.solo_activity.test_solo_attempts_api import MET, OPENING
from tests.solo_activity.test_solo_voice_relay import (
    REPLY,
    begin,
    messages,
    play,
    socrates_says,
    student_says,
    to_confirming,
    voice_on,  # noqa: F401 — fixture
    with_relay,
)

LINE = "請不吝點贊 訂閱 轉發 打賞支持明鏡與點點欄目"
SAID = "我覺得風險等級應該還是不錯的。審查的方式,然後就是已經完成到一些檢查也是重要的"

# ---- the text itself -------------------------------------------------------------------------


@pytest.mark.parametrize(
    "line",
    [
        LINE,
        "请不吝点赞 订阅 转发 打赏支持明镜与点点栏目",
        "請不吝點讚訂閱轉發打賞支持明鏡與點點欄目",
        "請不吝點贊、訂閱、轉發,打賞支持明鏡與點點欄目。",
        "请 不 吝 点 赞　订阅 转发 打赏 支持 明镜 与 点点 栏目！",
        "請不吝點贊 訂閱 打賞支援明鏡與點點欄目",
        "字幕由Amara.org社区提供",
        "字幕由 Amara.org 社區提供",
        "中文字幕由Amara.org社區提供",
        "小編字幕由Amara.org社區提供",
        "由 Amara.org 社群提供的字幕",
        "Subtitles by the Amara.org community",
        "Subtítulos realizados por la comunidad de Amara.org",
        "Subtítulos por la comunidad de Amara.org.",
        "Subtítulos en español de Amara.org",
    ],
)
def test_a_made_up_line_goes_and_the_words_around_it_stay_as_they_are(line):
    assert without_phantoms(line) == ""
    assert without_phantoms(f" {line} \n") == ""
    assert without_phantoms(line + line) == ""
    assert without_phantoms(line + SAID) == SAID
    assert without_phantoms(f"{SAID}。{line}") == f"{SAID}。"
    assert without_phantoms(f"I agree. {line} But why?") == "I agree.  But why?"


@pytest.mark.parametrize(
    "text",
    [
        "",
        "。",
        SAID,
        "我會訂閱這個頻道，也會點贊和轉發",
        "請不吝點贊",
        "請不吝點贊 訂閱 轉發",
        "很多影片都叫人點贊、訂閱、轉發、打賞，我覺得這是操弄",
        "他打賞支持明鏡新聞",
        "明鏡與點點欄目",
        "以人為明鏡，可以知得失",
        "字幕是志願者翻的，字幕由老師提供",
        "我在 Amara.org 社區幫忙翻譯字幕",
        "Thank you.",
        "Thank you for watching, please subscribe",
        "The subtitles were made by the community",
        "Gracias por ver el video, suscríbete",
        "Los subtítulos de la comunidad ayudan",
    ],
)
def test_what_a_student_could_say_is_untouched(text):
    assert without_phantoms(text) == text


# ---- through the relay -----------------------------------------------------------------------


def student_lines(h):
    return [m["text"] for m in h.json if m["type"] == "student"]


def test_the_students_words_are_stored_and_shown_without_the_line(client, tutor, voice_on):  # noqa: F811
    prompts, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.append(OPENING)

    async def script():
        await play(h, *student_says(LINE + SAID), *socrates_says(REPLY))

    asyncio.run(with_relay(h, script))
    assert messages(attempt_id) == [("student", SAID), ("tutor", REPLY)]
    assert student_lines(h) == [SAID]
    assert h.relay.history[0] == ["學生", SAID]
    # What the text tutor judged.
    assert SAID in str(prompts)
    assert "點點欄目" not in str(prompts)


def test_a_line_arriving_in_pieces_is_recognised(client, tutor, voice_on):  # noqa: F811
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.append(OPENING)
    pieces = ["请不吝点", "赞 订阅 转发 打", "赏支持明镜与点点栏", "目", "。", "不能主動", "害人"]

    async def script():
        for piece in pieces:
            await play(h, *student_says(piece))
        await play(h, *socrates_says(REPLY))

    asyncio.run(with_relay(h, script))
    assert messages(attempt_id) == [("student", "不能主動害人"), ("tutor", REPLY)]


@pytest.mark.parametrize("heard", ["", LINE, LINE + "。"])
def test_a_turn_with_only_the_line_is_a_turn_with_nothing_said(client, tutor, voice_on, heard):  # noqa: F811
    """The voice model may answer the noise by itself. As after an empty transcript, that takes no
    message from the student, and the next thing the student says goes on as usual."""
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.append(OPENING)

    async def script():
        await play(h, *student_says(heard), *socrates_says("我在聽，你可以說說看。"))
        assert messages(attempt_id) == []
        assert student_lines(h) == []
        assert h.relay.ended is None and h.relay.pending is None
        await play(h, *student_says("不能主動害人"), *socrates_says(REPLY))

    asyncio.run(with_relay(h, script))
    assert messages(attempt_id) == [("student", "不能主動害人"), ("tutor", REPLY)]


def test_the_line_alone_does_not_answer_a_summary(client, tutor, voice_on, monkeypatch):  # noqa: F811
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    text = readout(MET["summary"], "zh-Hant")
    judged = []
    judge = vr.voice_judge.judge

    async def judging(*args, **kwargs):
        judged.append(kwargs["said"])
        return await judge(*args, **kwargs)

    monkeypatch.setattr(vr.voice_judge, "judge", judging)

    async def script():
        await play(h, *to_confirming(h, replies), *socrates_says(text))
        before = messages(attempt_id)
        await play(h, *student_says(LINE), *socrates_says("你覺得呢？"))
        assert judged == []
        assert messages(attempt_id) == before
        assert h.relay.phase == "answer"
        with storage.transaction() as db:
            assert db.get(SoloAttempt, attempt_id).state == "confirming"
        # The student's real answer still settles it.
        await play(h, *student_says("對"), vr.LiveEvent("audio", b"\x06"))
        assert judged == ["對"]

    asyncio.run(with_relay(h, script))
    with storage.transaction() as db:
        assert db.get(SoloAttempt, attempt_id).state != "confirming"


@pytest.mark.parametrize("heard", ["", LINE])
def test_the_model_cannot_confirm_a_summary_nobody_answered(client, tutor, voice_on, heard):  # noqa: F811
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    text = readout(MET["summary"], "zh-Hant")
    claim = "好，那我們就這樣確認了。"

    async def script():
        await play(h, *to_confirming(h, replies), *socrates_says(text))
        before = messages(attempt_id)
        await play(h, *student_says(heard), *socrates_says(claim, b"\x07"))
        assert b"\x07" not in h.audio_out
        assert claim not in [m.get("text") for m in h.json]
        assert messages(attempt_id) == before
        assert h.relay.phase == "answer"

    asyncio.run(with_relay(h, script))
    with storage.transaction() as db:
        assert db.get(SoloAttempt, attempt_id).state == "confirming"


def test_a_reply_ahead_of_the_students_words_is_heard_once_they_arrive(client, tutor, voice_on):  # noqa: F811
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    text = readout(MET["summary"], "zh-Hant")

    async def script():
        await play(h, *to_confirming(h, replies), *socrates_says(text))
        replies.append(OPENING)
        await play(h, vr.LiveEvent("audio", b"\x07"))
        assert b"\x07" not in h.audio_out
        await play(h, *student_says("不對，我不是這個意思"))
        await play(h, vr.LiveEvent("output_text", REPLY), vr.LiveEvent("turn_complete"))
        assert b"\x07" in h.audio_out
        assert h.relay.pending is None

    asyncio.run(with_relay(h, script))
    assert messages(attempt_id)[-2:] == [("student", "不對，我不是這個意思"), ("tutor", REPLY)]


@pytest.mark.parametrize("limit", [5.0, 0.0])
def test_leaving_voice_with_only_the_line_heard_stores_nothing(
    client,
    tutor,
    voice_on,  # noqa: F811
    limit,
):
    attempt_id, h, _ = begin(client, tutor)

    async def script():
        await play(h, *student_says(LINE))
        await asyncio.wait_for(h.relay.leave(limit=limit), 5)

    asyncio.run(with_relay(h, script))
    assert messages(attempt_id) == []
    with storage.transaction() as db:
        assert db.get(SoloAttempt, attempt_id).state != "awaiting_tutor"


def test_leaving_voice_keeps_the_words_beside_the_line(client, tutor, voice_on):  # noqa: F811
    attempt_id, h, _ = begin(client, tutor)

    async def script():
        await play(h, *student_says("不能主動害人。" + LINE))
        await asyncio.wait_for(h.relay.leave(limit=0), 5)

    asyncio.run(with_relay(h, script))
    assert messages(attempt_id) == [("student", "不能主動害人。")]


# ---- as each voice service sends it ----------------------------------------------------------


class Socket:
    """The provider's messages, then an open connection with nothing more to say."""

    def __init__(self, script):
        self.script = [json.dumps(m) for m in script]
        self.closing = asyncio.Event()

    async def send(self, _):
        pass

    async def close(self):
        self.closing.set()

    async def __aiter__(self):
        for raw in self.script:
            yield raw
        await self.closing.wait()


SOUND = base64.b64encode(b"\x01\x02").decode()


def openai_turn(item, heard, reply):
    done = "conversation.item.input_audio_transcription.completed"
    return [
        {"type": "input_audio_buffer.speech_started"},
        {"type": "input_audio_buffer.committed", "item_id": item},
        # The answer runs ahead of the student's transcript.
        {"type": "response.output_item.added", "item": {"id": f"{item}_reply"}},
        {"type": "response.output_audio.delta", "delta": SOUND},
        {"type": "response.output_audio_transcript.delta", "delta": reply},
        {"type": done, "item_id": item, "transcript": heard},
        {"type": "response.done", "response": {}},
    ]


def gemini_turn(_, heard, reply):
    parts = [heard[at : at + 5] for at in range(0, len(heard), 5)]
    audio = {"parts": [{"inlineData": {"data": SOUND}}]}
    return [{"serverContent": {"inputTranscription": {"text": part}}} for part in parts] + [
        {"serverContent": {"modelTurn": audio}},
        {"serverContent": {"outputTranscription": {"text": reply}}},
        {"serverContent": {"turnComplete": True}},
    ]


@pytest.mark.parametrize("service", ["openai", "gemini"])
def test_either_voice_service(client, tutor, voice_on, service):  # noqa: F811
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.append(OPENING)
    turn = openai_turn if service == "openai" else gemini_turn

    async def run():
        socket = Socket(turn("a", LINE, "我在聽。") + turn("b", LINE + SAID, REPLY))
        live = (
            OpenAIRealtimeSession(socket, lambda: 0.0)
            if service == "openai"
            else GeminiLiveSession(socket)
        )

        async def open_live(instruction, locale):
            return live

        h.relay.open_live = open_live

        async def script():
            for _ in range(500):
                if h.types().count("view"):
                    return
                await asyncio.sleep(0.01)

        await with_relay(h, script)

    asyncio.run(run())
    assert messages(attempt_id) == [("student", SAID), ("tutor", REPLY)]
    assert student_lines(h) == [SAID]
