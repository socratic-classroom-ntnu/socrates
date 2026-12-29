"""Voice in an ordinary course asks beside the conversation whether the course still exists: every
second (watch), and speech goes on that answer for SEEN_SECONDS. So a slow database does not hold up
each sentence, a deleted course still ends voice, and nothing said after the delete is stored.

The clock is the test's, events are handed to the relay one by one, and a look at the database is
held or failed by the test: nothing here waits for time to pass."""

import asyncio
from types import SimpleNamespace

import pytest
from sqlalchemy import select
from sqlalchemy.exc import OperationalError

from app.modules.course_management.repositories import Activity
from app.modules.platform import storage
from app.modules.solo_activity import voice_relay as vr
from tests.solo_activity.test_solo_attempts_api import OPENING
from tests.solo_activity.test_solo_course_delete import delete_course
from tests.solo_activity.test_solo_voice_relay import (  # noqa: F401
    CHUNK,
    begin,
    messages,
    student_says,
    to_confirming,
    voice_on,
)

FIRST = "你說不能主動害人。"
SECOND = "那「主動」指的是什麼？"
UNAVAILABLE = {
    "type": "to_typing",
    "reason": "unavailable",
    "text": vr.TO_TYPING_TEXT["unavailable"],
}


class Looks:
    """The relay's looks at the database: counted, and held or failed when the test says so."""

    def __init__(self, relay, monkeypatch):
        self.count, self.fail = 0, 0
        self.hold = False
        self.held, self.go = asyncio.Event(), asyncio.Event()
        real = relay._look

        async def look():
            self.count += 1
            if self.fail:
                self.fail -= 1
                raise OperationalError("connect", {}, Exception("too many clients already"))
            if self.hold:
                self.held.set()
                await self.go.wait()
            await real()

        monkeypatch.setattr(relay, "_look", look)


@pytest.fixture
def now(monkeypatch):
    """The relay's own clock for how old the last answer is."""
    at = [100.0]
    monkeypatch.setattr(
        vr, "time", SimpleNamespace(time=lambda: 1_000_000.0, monotonic=lambda: at[0])
    )
    return at


async def take(h, *events):
    for event in events:
        await h.relay._on_event(event)


def says(text):
    return vr.LiveEvent("output_text", text)


async def talking(h, replies):
    """Socrates is answering: the first sentence went out, the reply is not finished."""
    replies.append(OPENING)
    await h.relay.start()
    await take(h, *student_says("不能主動害人"), *[vr.LiveEvent("audio", CHUNK)] * 10, says(FIRST))
    assert captions(h) == [FIRST]


def captions(h):
    return [m["text"] for m in h.json if m["type"] == "caption"]


def the_course():
    with storage.transaction() as db:
        return db.scalar(select(Activity.course_id))


def polls(*steps):
    """watch()'s sleep: before each look the next step runs; after the last one voice is closed."""
    left = list(steps)

    async def sleep(every):
        assert every == 1.0
        left.pop(0)()

    return sleep


def test_sentences_do_not_wait_for_the_database_while_the_last_answer_is_recent(
    client,
    tutor,
    voice_on,  # noqa: F811
    monkeypatch,
    now,
):
    _, replies = tutor
    _, h, _ = begin(client, tutor)

    async def script():
        await talking(h, replies)
        looks = Looks(h.relay, monkeypatch)
        now[0] += vr.SEEN_SECONDS - 0.1
        await take(h, says(SECOND))
        assert (captions(h)[-1], looks.count) == (FIRST + SECOND, 0)
        now[0] += 0.1
        await take(h, says("你怎麼想？"))
        assert (captions(h)[-1], looks.count) == (FIRST + SECOND + "你怎麼想？", 1)
        await h.relay.close()

    asyncio.run(script())


def test_a_reply_cut_during_the_look_is_not_followed_by_its_whole_sentence(
    client,
    tutor,
    voice_on,  # noqa: F811
    monkeypatch,
    now,
):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)

    async def script():
        await talking(h, replies)
        looks = Looks(h.relay, monkeypatch)
        looks.hold = True
        now[0] += vr.SEEN_SECONDS
        sentence = asyncio.create_task(take(h, says(SECOND)))
        await asyncio.wait_for(looks.held.wait(), 5)
        await h.relay.heard_from_browser(0, 300)
        sent = len(h.audio_out)
        looks.hold = False
        looks.go.set()
        await asyncio.wait_for(sentence, 5)
        assert h.json[-1]["type"] == "cut"
        assert captions(h) == [FIRST]
        assert len(h.audio_out) == sent
        await take(h, vr.LiveEvent("turn_complete"))
        await h.relay.close()

    asyncio.run(script())
    cut = next(m["text"] for m in h.json if m["type"] == "cut")
    assert messages(attempt_id) == [("student", "不能主動害人"), ("tutor", cut)]


def test_one_failed_look_does_not_stop_the_watch(client, tutor, voice_on, monkeypatch, now):  # noqa: F811
    _, h, _ = begin(client, tutor)
    course_id = the_course()

    async def script():
        await h.relay.start()
        looks = Looks(h.relay, monkeypatch)
        looks.fail = 1
        seen = []
        steps = polls(
            lambda: None,  # this look fails
            lambda: seen.append((looks.count, h.relay.ended)),  # this one is answered
            lambda: delete_course(course_id),
        )
        await asyncio.wait_for(h.relay.watch(sleep=steps), 5)
        assert seen == [(1, None)]
        assert looks.count == 3
        assert h.json == [UNAVAILABLE]
        await h.relay.close()

    asyncio.run(script())


def test_nothing_more_is_said_once_the_looks_have_failed_for_three_seconds(
    client,
    tutor,
    voice_on,  # noqa: F811
    monkeypatch,
    now,
):
    _, replies = tutor
    _, h, _ = begin(client, tutor)

    async def script():
        await talking(h, replies)
        looks = Looks(h.relay, monkeypatch)
        looks.fail = 100

        def a_second_later():
            now[0] += 1.0

        def closed():
            h.relay.stopped = True

        # Two failed looks: still on the answer from before them.
        await h.relay.watch(sleep=polls(a_second_later, a_second_later, closed))
        h.relay.stopped = False
        await take(h, says(SECOND))
        assert captions(h)[-1] == FIRST + SECOND
        now[0] += 1.0
        sent = (len(h.json), len(h.audio_out))
        for event in (says("你怎麼想？"), vr.LiveEvent("turn_complete")):
            with pytest.raises(OperationalError):
                await take(h, event)
        assert (len(h.json), len(h.audio_out)) == sent
        h.relay.pending.cancel()
        await h.relay.close()

    asyncio.run(script())


def test_after_the_delete_the_next_look_ends_voice_and_nothing_more_goes_out(
    client,
    tutor,
    voice_on,  # noqa: F811
    now,
):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    course_id = the_course()

    async def script():
        await talking(h, replies)
        before = messages(attempt_id)
        await asyncio.wait_for(h.relay.watch(sleep=polls(lambda: delete_course(course_id))), 5)
        assert h.json[-1] == UNAVAILABLE
        sent = (len(h.json), len(h.audio_out))
        await take(h, says(SECOND), vr.LiveEvent("audio", CHUNK), vr.LiveEvent("turn_complete"))
        await h.relay.from_browser(b"\x00\x01")
        assert (len(h.json), len(h.audio_out), h.live.audio_in) == (*sent, [])
        await h.relay.close()
        assert messages(attempt_id) == before == [("student", "不能主動害人")]

    asyncio.run(script())


def test_after_the_delete_speech_stops_by_itself_when_the_last_answer_is_three_seconds_old(
    client,
    tutor,
    voice_on,  # noqa: F811
    now,
):
    """The watch is stuck on a slow database: the sentence that finds the answer too old asks."""
    _, replies = tutor
    _, h, _ = begin(client, tutor)
    course_id = the_course()

    async def script():
        await talking(h, replies)
        delete_course(course_id)
        now[0] += vr.SEEN_SECONDS
        sent = (len(h.json), len(h.audio_out))
        await h.live.queue.put(says(SECOND))
        assert await asyncio.wait_for(h.relay.run(), 5) == "unavailable"
        assert h.json[sent[0] :] == [UNAVAILABLE]
        assert len(h.audio_out) == sent[1]
        await h.relay.close()

    asyncio.run(script())


def test_a_reply_finished_right_after_the_delete_is_not_stored(client, tutor, voice_on, now):  # noqa: F811
    """Within the three seconds the reply may still be heard, but storing it looks at the course in
    its own transaction."""
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    course_id = the_course()

    async def script():
        await talking(h, replies)
        delete_course(course_id)
        await take(h, vr.LiveEvent("turn_complete"))
        await asyncio.wait_for(h.relay.worker, 5)  # storing runs behind the conversation
        assert h.json[-1] == UNAVAILABLE
        await h.relay.close()

    asyncio.run(script())
    assert messages(attempt_id) == [("student", "不能主動害人")]


def test_words_spoken_right_after_the_delete_are_not_stored(client, tutor, voice_on, now):  # noqa: F811
    attempt_id, h, _ = begin(client, tutor)
    course_id = the_course()

    async def script():
        await h.relay.start()
        delete_course(course_id)
        for event in (*student_says("不能主動害人"), says(FIRST)):
            await h.live.queue.put(event)
        assert await asyncio.wait_for(h.relay.run(), 5) == "unavailable"
        assert h.json == [UNAVAILABLE]
        await h.relay.close()

    asyncio.run(script())
    assert messages(attempt_id) == []


def test_voice_closed_during_the_look_before_a_readout_sends_nothing(
    client,
    tutor,
    voice_on,  # noqa: F811
    monkeypatch,
    now,
):
    """The student leaves just as Socrates is about to be told to read the summary."""
    _, replies = tutor
    _, h, _ = begin(client, tutor)

    async def script():
        await h.relay.start()
        *before, last = to_confirming(h, replies)
        await take(h, *before)
        looks = Looks(h.relay, monkeypatch)
        point = h.relay._read_point

        async def reading():
            # Only the look that comes with the readout is held.
            now[0] += vr.SEEN_SECONDS
            looks.hold = True
            await point()

        monkeypatch.setattr(h.relay, "_read_point", reading)
        ending = asyncio.create_task(take(h, last))
        await asyncio.wait_for(looks.held.wait(), 5)
        live = h.live
        await h.relay.close()
        looks.go.set()
        await asyncio.wait_for(ending, 5)
        assert h.relay.live is None and live.closed
        assert live.texts == []

    asyncio.run(script())
