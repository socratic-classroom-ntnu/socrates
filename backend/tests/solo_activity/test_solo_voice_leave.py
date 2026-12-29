"""Voice mode: the browser leaves while an exchange is under way.

The student switches back to typing, closes the page or loses the connection while Socrates is
still answering. The exchange is the backend's to finish, as a typed message's reply is: the voice
model's reply is taken to its end without sound and stored whole, and the attempt is where typing
goes on. Only the student talking over Socrates cuts a reply short (test_solo_voice_relay).
"""

import asyncio
import queue
import threading
import time

import pytest

from app.modules.ai_providers import service as ai_service
from app.modules.platform import storage, toggles
from app.modules.solo_activity import service
from app.modules.solo_activity import voice_relay as vr
from app.modules.solo_activity.repositories import SoloAttempt
from tests.solo_activity.test_solo_attempts_api import OPENING, ok, setup, start
from tests.solo_activity.test_solo_voice_relay import (
    KEPT,
    REPLY,
    begin,
    long_reply,
    messages,
    play,
    student_says,
    voice_on,  # noqa: F401 — fixture
    with_relay,
)
from tests.solo_activity.voice_connection import connect_voice

SAID = "不能主動害人"
FIRST = "你說不能主動害人。"
REST = "「主動」指的是什麼？"


def state_of(attempt_id):
    with storage.transaction() as db:
        return db.get(SoloAttempt, attempt_id).state


def type_on(client, attempt_id):
    """The student's next message is typed: it is taken, and the tutor answers it."""
    typed = ok(
        client.post(
            f"/api/v2/solo/attempts/{attempt_id}/send_message", json={"text": "因為那是我造成的"}
        )
    )
    # Answered: in the dialogue still, or at the summary the tutor's second reply leads to.
    assert typed["state"] in ("in_dialogue", "confirming")
    assert [role for role, _ in messages(attempt_id)] == ["student", "tutor", "student", "tutor"]


async def leaving(h, **limits):
    """leave() under way, as the route starts it, and past its own count of the time.

    The tests share one SQLite connection, which takes one write at a time; the real database gives
    each piece of work its own. So what the voice model says next is played after the count."""
    counted = asyncio.Event()
    settle = h.relay._settle_time

    async def settle_and_tell():
        try:
            return await settle()
        finally:
            counted.set()

    h.relay._settle_time = settle_and_tell
    task = asyncio.create_task(h.relay.leave(**limits))
    await asyncio.wait_for(counted.wait(), 5)
    return task


def half_said():
    """The student's sentence, then the first sentence of Socrates' reply with its audio."""
    return [
        *student_says(SAID),
        vr.LiveEvent("audio", b"\x01\x02"),
        vr.LiveEvent("output_text", FIRST),
    ]


def the_rest():
    return [
        vr.LiveEvent("audio", b"\x03\x04"),
        vr.LiveEvent("output_text", REST),
        vr.LiveEvent("turn_complete"),
    ]


def test_a_reply_under_way_when_the_browser_leaves_is_finished_and_stored_whole(
    client,
    tutor,
    voice_on,  # noqa: F811
):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.append(OPENING)

    async def script():
        await play(h, *half_said())
        sent, told = len(h.audio_out), len(h.json)
        left = await leaving(h)
        await play(h, *the_rest())
        await asyncio.wait_for(left, 5)
        # Nothing more goes to a browser that has left.
        assert (len(h.audio_out), len(h.json)) == (sent, told)

    asyncio.run(with_relay(h, script))
    assert messages(attempt_id) == [("student", SAID), ("tutor", FIRST + REST)]
    assert state_of(attempt_id) == "in_dialogue"


def test_typing_goes_on_right_after_the_browser_left_voice(client, tutor, voice_on):  # noqa: F811
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.extend([OPENING, OPENING])

    async def script():
        await play(h, *half_said())
        left = await leaving(h)
        await play(h, *the_rest())
        await asyncio.wait_for(left, 5)

    asyncio.run(with_relay(h, script))
    type_on(client, attempt_id)


def test_what_the_student_said_is_kept_when_the_browser_leaves_before_socrates_answers(
    client,
    tutor,
    voice_on,  # noqa: F811
):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.append(OPENING)

    async def script():
        await play(h, *student_says(SAID))
        left = await leaving(h)
        await play(
            h,
            vr.LiveEvent("audio", b"\x01\x02"),
            vr.LiveEvent("output_text", REPLY),
            vr.LiveEvent("turn_complete"),
        )
        await asyncio.wait_for(left, 5)

    asyncio.run(with_relay(h, script))
    assert messages(attempt_id) == [("student", SAID), ("tutor", REPLY)]
    assert state_of(attempt_id) == "in_dialogue"


def test_what_the_student_said_is_stored_as_soon_as_the_browser_leaves(
    client,
    tutor,
    voice_on,  # noqa: F811
    monkeypatch,
):
    """Socrates has not begun to answer: the page that reads the attempt again right after leaving
    finds the student's sentence and an answer awaited, as after a typed message."""
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.append(OPENING)
    finish_turn = vr.voice_turns.finish_turn

    async def script():
        go = asyncio.Event()

        async def held(prepared, heard):
            await go.wait()  # the test reads the database first: one SQLite connection
            return await finish_turn(prepared, heard)

        monkeypatch.setattr(vr.voice_turns, "finish_turn", held)
        await play(h, *student_says(SAID))
        assert messages(attempt_id) == []
        told = len(h.json)
        left = asyncio.create_task(h.relay.leave())
        for _ in range(300):
            if h.relay.pending is not None:
                break
            await asyncio.sleep(0.01)
        assert messages(attempt_id) == [("student", SAID)]
        assert state_of(attempt_id) == "awaiting_tutor"
        assert len(h.json) == told  # nothing goes to a browser that has left
        go.set()
        await play(
            h,
            vr.LiveEvent("audio", b"\x01\x02"),
            vr.LiveEvent("output_text", REPLY),
            vr.LiveEvent("turn_complete"),
        )
        await asyncio.wait_for(left, 5)
        assert messages(attempt_id) == [("student", SAID), ("tutor", REPLY)]

    asyncio.run(with_relay(h, script))
    assert state_of(attempt_id) == "in_dialogue"


def test_leaving_while_the_students_sentence_is_being_stored_still_waits_for_the_reply(
    client,
    tutor,
    voice_on,  # noqa: F811
    monkeypatch,
):
    """Between the student's sentence being stored and its reply being awaited nothing is pending
    yet, but an exchange is under way all the same."""
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.append(OPENING)
    go = asyncio.Event()
    in_its_own_transaction = h.relay._db
    held = []

    async def hold_the_first(step):
        # Held before its transaction, not inside it: SQLite's one connection stays free.
        if h.relay.order.locked() and not held:
            held.append(step)
            await asyncio.wait_for(go.wait(), 5)
        return await in_its_own_transaction(step)

    monkeypatch.setattr(h.relay, "_db", hold_the_first)

    async def script():
        await play(h, *student_says(SAID))
        await h.live.queue.put(vr.LiveEvent("audio", b"\x01\x02"))
        for _ in range(200):
            if held:
                break
            await asyncio.sleep(0.01)
        assert held and h.relay.order.locked() and h.relay.pending is None
        left = await leaving(h)
        go.set()
        await h.live.queue.put(vr.LiveEvent("output_text", REPLY))
        await h.live.queue.put(vr.LiveEvent("turn_complete"))
        await asyncio.wait_for(left, 5)
        # Stored by the time leave returns: closing the voice model's session cannot lose it.
        assert messages(attempt_id) == [("student", SAID), ("tutor", REPLY)]

    asyncio.run(with_relay(h, script))
    assert state_of(attempt_id) == "in_dialogue"


def test_a_reply_the_voice_model_never_finishes_is_kept_as_far_as_it_came(
    client,
    tutor,
    voice_on,  # noqa: F811
):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.append(OPENING)

    async def script():
        await play(h, *half_said())
        await h.relay.leave(limit=0.2)

    asyncio.run(with_relay(h, script))
    assert messages(attempt_id) == [("student", SAID), ("tutor", FIRST + "⋯")]
    assert state_of(attempt_id) == "in_dialogue"


@pytest.mark.parametrize("complete", [True, False], ids=["complete", "timeout"])
@pytest.mark.parametrize(("played_ms", "expected"), [(800, KEPT), (0, "⋯")])
def test_interruption_survives_switch_to_typing(
    client,
    tutor,
    voice_on,  # noqa: F811
    complete,
    played_ms,
    expected,
):
    """Leaving before the voice model finishes must not restore words the student cut off."""
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.append(OPENING)

    async def script():
        await play(h, *student_says(SAID), *long_reply(REPLY, complete=False))
        await h.relay.heard_from_browser(0, played_ms)
        assert {"type": "cut", "text": expected} in h.json
        if complete:
            await play(h, vr.LiveEvent("turn_complete"))
        await h.relay.leave(limit=0.2)

    asyncio.run(with_relay(h, script))
    assert messages(attempt_id) == [("student", SAID), ("tutor", expected)]
    assert state_of(attempt_id) == "in_dialogue"


def test_a_whole_reply_is_stored_even_when_the_tutor_takes_longer_than_the_wait(
    client,
    tutor,
    voice_on,  # noqa: F811
    monkeypatch,
):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.append(OPENING)
    call = service._call_tutor

    async def slow(prepared, unshown=()):
        await asyncio.sleep(0.6)
        return await call(prepared, unshown=unshown)

    monkeypatch.setattr(service, "_call_tutor", slow)

    async def script():
        for event in [*half_said(), *the_rest()]:
            await h.live.queue.put(event)
        await asyncio.sleep(0.2)  # the reply is whole; the tutor is still analysing
        await h.relay.leave(limit=0.1)

    asyncio.run(with_relay(h, script))
    assert messages(attempt_id) == [("student", SAID), ("tutor", FIRST + REST)]
    assert state_of(attempt_id) == "in_dialogue"


def test_with_no_reply_at_all_retry_is_offered_at_once(client, tutor, voice_on):  # noqa: F811
    _, replies = tutor
    attempt_id, h, t = begin(client, tutor)
    replies.append(OPENING)

    async def script():
        await play(h, *student_says(SAID))
        await h.relay.leave(limit=0.2)

    asyncio.run(with_relay(h, script))
    assert messages(attempt_id) == [("student", SAID)]
    assert state_of(attempt_id) == "tutor_unavailable"
    view = ok(client.get(f"/api/v2/solo/attempts/{attempt_id}"))
    assert view["available_actions"] == ["retry"]


def test_a_reply_that_began_without_words_is_given_up_the_same_way(client, tutor, voice_on):  # noqa: F811
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.append(OPENING)

    async def script():
        await play(h, *student_says(SAID), vr.LiveEvent("audio", b"\x01\x02"))
        await h.relay.leave(limit=0.2)

    asyncio.run(with_relay(h, script))
    assert messages(attempt_id) == [("student", SAID)]
    assert state_of(attempt_id) == "tutor_unavailable"


def test_leaving_with_nothing_under_way_changes_nothing(client, tutor, voice_on):  # noqa: F811
    attempt_id, h, _ = begin(client, tutor)

    async def script():
        await asyncio.wait_for(h.relay.leave(), 1)

    before = state_of(attempt_id)
    asyncio.run(with_relay(h, script))
    assert messages(attempt_id) == []
    assert state_of(attempt_id) == before


def test_the_time_spent_finishing_is_not_counted_as_the_students(client, tutor, voice_on):  # noqa: F811
    from app.modules.solo_activity import voice_usage

    _, replies = tutor
    attempt_id, h, t = begin(client, tutor)
    replies.append(OPENING)

    async def script():
        await play(h, *half_said())
        t[0] += 5
        left = await leaving(h)
        t[0] += 15  # the backend finishing on its own
        await play(h, *the_rest())
        await asyncio.wait_for(left, 5)

    asyncio.run(with_relay(h, script))
    with storage.transaction() as db:
        left = voice_usage.remaining(db, h.relay.account_id, t[0])
    with storage.transaction() as db:
        whole = voice_usage.remaining(db, "nobody", t[0])
    assert whole - left == 5


# ---- through the socket itself ------------------------------------------------------------------


class ScriptedLive:
    """A voice session the test feeds from its own thread (the socket runs on the client's)."""

    def __init__(self):
        self.events_in = queue.Queue()
        self.closed = False

    async def send_audio(self, pcm):
        pass

    async def send_text(self, text):
        pass

    async def cut(self, heard_ms, heard):
        pass

    async def events(self):
        while True:
            try:
                event = self.events_in.get_nowait()
            except queue.Empty:
                await asyncio.sleep(0.01)
                continue
            if event is None:
                return
            yield event

    async def close(self):
        self.closed = True
        self.events_in.put(None)


def until(done):
    for _ in range(500):
        if done():
            return
        time.sleep(0.01)
    raise AssertionError("it did not happen in time")


@pytest.mark.parametrize("switched", [False, True])
def test_switching_to_typing_mid_reply_keeps_the_exchange_and_typing_goes_on(
    switched, client, tutor, monkeypatch
):
    _, replies = tutor
    connect_voice()
    with storage.transaction() as db:
        toggles.set_toggle(db, "voice_mode", True, "admin", 0.0)
    live = ScriptedLive()

    async def open_live(voice, instruction, locale):
        return live

    monkeypatch.setattr(ai_service, "open_voice_session", open_live)
    # The tests' one SQLite connection takes one piece of work at a time, so the test reads, leaves
    # and feeds only when the relay is known to be idle: after the tutor's call (which checks the
    # attempt and records itself), after the relay's count of the time, after its close.
    counts, closed, answered = [], threading.Event(), threading.Event()
    settle, close = vr.VoiceRelay._settle_time, vr.VoiceRelay.close
    call = service._call_tutor

    async def call_and_tell(prepared, unshown=()):
        try:
            return await call(prepared, unshown=unshown)
        finally:
            answered.set()

    async def settle_and_note(self):
        try:
            return await settle(self)
        finally:
            counts.append(1)

    async def close_and_tell(self):
        try:
            await close(self)
        finally:
            closed.set()

    monkeypatch.setattr(vr.VoiceRelay, "_settle_time", settle_and_note)
    monkeypatch.setattr(vr.VoiceRelay, "close", close_and_tell)
    monkeypatch.setattr(service, "_call_tutor", call_and_tell)
    s = setup(client)
    attempt_id = ok(start(client, s["activity_id"]))["id"]
    replies.extend([OPENING, OPENING])
    with client.websocket_connect(
        f"/api/v2/solo/attempts/{attempt_id}/voice", headers={"Origin": "http://testserver"}
    ) as ws:
        for event in half_said():
            live.events_in.put(event)
        assert ws.receive_json() == {"type": "student", "text": SAID}
        # Socrates' first sentence reached the page: the relay has taken in all it was given.
        while FIRST not in (ws.receive().get("text") or ""):
            pass
        assert answered.wait(10)
        assert messages(attempt_id) == [("student", SAID)]
        # The page leaves (切換回文字模式) while Socrates is still speaking; the rest of his reply
        # comes from the voice model after that. The block stays open meanwhile: the test client
        # cancels the socket's handler when it ends, which a browser going away does not do.
        counted = len(counts)
        if switched:
            ws.send_text("leave_voice")
        else:
            ws.close()
        until(lambda: len(counts) > counted)
        for event in the_rest():
            live.events_in.put(event)
        if switched:
            assert ws.receive_json() == {"type": "voice_left"}
        assert closed.wait(10)
    assert live.closed
    assert messages(attempt_id) == [("student", SAID), ("tutor", FIRST + REST)]
    assert state_of(attempt_id) == "in_dialogue"
    type_on(client, attempt_id)


@pytest.mark.parametrize("during_write", [False, True])
def test_leaving_after_barge_in_waits_for_the_new_exchange(
    client,
    tutor,
    voice_on,  # noqa: F811
    monkeypatch,
    during_write,
):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.extend([OPENING, OPENING])
    original = vr.voice_turns.begin_turn
    writing, resume = threading.Event(), threading.Event()
    second = "等一下，我想補充。"
    second_started = asyncio.Event()
    finish_later = h.relay._finish_later

    def paused(*args, **kwargs):
        if during_write and args[3] == second:
            writing.set()
            assert resume.wait(5)
        return original(*args, **kwargs)

    async def signal_second_started(prepared):
        await finish_later(prepared)
        if h.relay.history[-1] == ["學生", second]:
            second_started.set()

    monkeypatch.setattr(vr.voice_turns, "begin_turn", paused)
    monkeypatch.setattr(h.relay, "_finish_later", signal_second_started)

    async def script():
        await play(h, *student_says(SAID), *long_reply(REPLY, complete=False))
        await h.relay.heard_from_browser(0, 800)
        left = await leaving(h, limit=3)
        for event in [vr.LiveEvent("turn_complete"), *student_says(second)]:
            h.live.queue.put_nowait(event)
        if during_write:
            h.live.queue.put_nowait(vr.LiveEvent("audio", b"\x01\x02"))
            assert await asyncio.to_thread(writing.wait, 3)
        else:
            # The relay may consume the transcript before the test can observe it in the buffer.
            await asyncio.wait_for(second_started.wait(), 3)
        await asyncio.sleep(0.04)
        try:
            assert not left.done()
        finally:
            resume.set()
        for event in the_rest():
            h.live.queue.put_nowait(event)
        await asyncio.wait_for(left, 4)

    asyncio.run(with_relay(h, script))
    assert messages(attempt_id)[-2:] == [("student", second), ("tutor", REST)]
    assert state_of(attempt_id) in ("in_dialogue", "confirming")


@pytest.mark.parametrize("committed", [False, True])
def test_last_audio_can_be_transcribed_after_leaving(
    client,
    tutor,
    voice_on,  # noqa: F811
    monkeypatch,
    committed,
):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.append(OPENING)
    monkeypatch.setattr(vr, "INPUT_GRACE_SECONDS", 0.05 if committed else 0.4)

    async def script():
        await h.relay.from_browser(b"\x01\x02")
        h.live.input_pending = committed
        left = await leaving(h, limit=2)
        await asyncio.sleep(0.12)
        assert not left.done()
        assert h.live.audio_in[-1] == bytes(32000)
        h.live.input_pending = False
        for event in [*half_said(), *the_rest()]:
            h.live.queue.put_nowait(event)
        await asyncio.wait_for(left, 3)

    asyncio.run(with_relay(h, script))
    assert messages(attempt_id) == [("student", SAID), ("tutor", FIRST + REST)]


def test_interrupted_turn_timeout_preserves_the_next_transcript(
    client,
    tutor,
    voice_on,  # noqa: F811
):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.append(OPENING)
    second = "我還沒講完。"

    async def script():
        await play(h, *student_says(SAID), *long_reply(REPLY, complete=False))
        await h.relay.heard_from_browser(0, 800)
        await h.relay._on_event(vr.LiveEvent("input_text", second))
        await h.relay.leave(limit=0.05)

    asyncio.run(with_relay(h, script))
    assert messages(attempt_id) == [("student", SAID), ("tutor", KEPT), ("student", second)]
    assert state_of(attempt_id) == "tutor_unavailable"
