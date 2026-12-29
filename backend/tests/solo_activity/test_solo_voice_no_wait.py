"""Voice mode: the next reply is not held back by the last sentence's analysis (#369).

Socrates' reply to the next sentence plays at once; the tutor's analyses run behind it, one at a
time and in order, and each sentence is still stored and analysed on its own. A summary the
student has already talked past is not taken as heard or answered. Every way voice can end keeps
what was said.

The tutor calls here are held until the test lets them finish."""

import asyncio
import logging

import pytest
from sqlalchemy import select

from app.modules.identity_access.repositories import Account
from app.modules.llm_runtime import iron_rules
from app.modules.platform import storage
from app.modules.platform.config import settings
from app.modules.platform.errors import DomainError
from app.modules.solo_activity import service, voice_turns
from app.modules.solo_activity import voice_relay as vr
from app.modules.solo_activity.attempt_machine import MESSAGE_LIMIT
from app.modules.solo_activity.repositories import SoloAttempt, SoloMessage
from app.modules.solo_activity.voice_readout import readout
from tests.solo_activity.test_solo_attempts_api import MET, NOT_MET
from tests.solo_activity.test_solo_course_delete import delete_course
from tests.solo_activity.test_solo_ended_activity import end_now
from tests.solo_activity.test_solo_voice_course_gone import the_course
from tests.solo_activity.test_solo_voice_relay import (  # noqa: F401
    KEPT,
    REPLY,
    _begin_at_real_time,
    _leaking_sentence,
    begin,
    long_reply,
    messages,
    socrates_says,
    student_says,
    voice_on,
    with_relay,
)

pytestmark = pytest.mark.usefixtures("voice_on")

A, B, C = "不能主動害人", "因為是我親手造成的", "等一下我想補充"
R1, R2, R3 = "你說的主動是什麼意思？", "親手和開關有什麼不同？", "你想補充什麼？"


class Analysis:
    """The tutor calls, held until the test lets them finish; ``about`` is the student's message
    each one analyses."""

    def __init__(self, monkeypatch):
        self.about: list[str] = []
        self.gates: list[asyncio.Event] = []
        self.free = False
        real = service._call_tutor

        async def held(prepared, unshown=()):
            gate = asyncio.Event()
            self.about.append(list(prepared["message_texts"].values())[-1][1])
            self.gates.append(gate)
            if not self.free:
                await gate.wait()
            return await real(prepared, unshown=unshown)

        monkeypatch.setattr(service, "_call_tutor", held)

    async def finish(self, index):
        await until(lambda: len(self.gates) > index, f"analysis {index + 1} starting")
        self.gates[index].set()

    def finish_all(self):
        self.free = True
        for gate in self.gates:
            gate.set()


async def until(done, what):
    for _ in range(500):
        if done():
            return
        await asyncio.sleep(0.01)
    raise AssertionError(f"did not happen: {what}")


async def put(h, *events):
    """The voice model sends ``events`` and the relay takes them all in, analysis or no."""
    for event in events:
        await h.live.queue.put(event)
    await until(h.live.queue.empty, "the relay taking in what the voice model sent")
    await asyncio.sleep(0.2)


def run(h, analysis, script):
    async def guarded():
        try:
            await script()
        finally:
            analysis.finish_all()

    asyncio.run(with_relay(h, guarded))


def exchange(said, reply, audio=b"\x01\x02"):
    return [*student_says(said), *socrates_says(reply, audio)]


def both(*pairs):
    return [line for said, reply in pairs for line in (("student", said), ("tutor", reply))]


async def stored(attempt_id, rows):
    await until(lambda: messages(attempt_id) == rows, f"{rows} stored, not {messages(attempt_id)}")


def captions(h):
    return [m["text"] for m in h.json if m["type"] == "caption"]


def views(h):
    return [m for m in h.json if m["type"] == "view"]


def row_of(attempt_id):
    with storage.transaction() as db:
        row = db.get(SoloAttempt, attempt_id)
        return row.state, row.progress[0]


def reads(h, summary=MET):
    wanted = vr.READ_VERBATIM.format(readout(summary["summary"], "zh-Hant"))
    return sum(text == wanted for live in h.lives for text in live.texts)


def nothing_left_running():
    mine = asyncio.current_task()
    return [
        t
        for t in asyncio.all_tasks()
        if t is not mine and "with_relay" not in repr(t) and "VoiceRelay.run" not in repr(t)
    ]


def test_the_next_reply_is_heard_while_the_last_sentence_is_still_analysed(
    client, tutor, monkeypatch
):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.extend([NOT_MET, NOT_MET])
    analysis = Analysis(monkeypatch)

    async def script():
        await put(h, *exchange(A, R1, b"\x01"))
        await put(h, *exchange(B, R2, b"\x02"))
        assert h.audio_out == [b"\x01", b"\x02"]
        assert captions(h) == [R1, R2]
        assert {"type": "student", "text": B} in h.json
        # One analysis at a time: the second sentence waits, unstored, for the first.
        assert analysis.about == [A] and messages(attempt_id) == [("student", A)]
        await analysis.finish(0)
        await stored(attempt_id, [*both((A, R1)), ("student", B)])
        # The page is told what it shows that this view does not hold yet.
        await until(lambda: views(h), "the first view")
        assert views(h)[-1]["unstored"] == [
            {"role": "student", "text": B},
            {"role": "tutor", "text": R2},
        ]
        assert [m["text"] for m in views(h)[-1]["view"]["messages"]] == [A, R1]
        assert "send_message" in views(h)[-1]["view"]["available_actions"]
        await analysis.finish(1)
        await stored(attempt_id, both((A, R1), (B, R2)))
        await until(lambda: len(views(h)) == 2, "the second view")
        assert "unstored" not in views(h)[-1]

    run(h, analysis, script)


def test_five_sentences_in_a_row_keep_their_order_analyses_and_flags(client, tutor, monkeypatch):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    said = [f"第{n}點理由" for n in "一二三四五"]
    answers = [f"第{n}個問題是什麼？" for n in "一二三四五"]
    marks = ["off_topic", "low_effort", "used_example", "asked_question", "self_corrected"]
    labelled = ["義務論", "後果主義", "混合", "未明", "義務論"]
    for index, mark in enumerate(marks):
        replies.append(
            {
                **NOT_MET,
                # One of the labels the tutor may give (SoloObservations).
                "observations": {**NOT_MET["observations"], "principle_label": labelled[index]},
                "flags": {**dict.fromkeys(NOT_MET["flags"], 0), mark: 1},
            }
        )
    analysis = Analysis(monkeypatch)

    async def script():
        for index, (words, reply) in enumerate(zip(said, answers, strict=True)):
            await put(h, *exchange(words, reply, bytes([index, 0])))
        assert h.audio_out == [bytes([index, 0]) for index in range(5)]
        for index in range(5):
            await analysis.finish(index)
        await stored(attempt_id, both(*zip(said, answers, strict=True)))

    run(h, analysis, script)
    assert analysis.about == said
    with storage.transaction() as db:
        rows = db.scalars(
            select(SoloMessage)
            .where(SoloMessage.attempt_id == attempt_id)
            .order_by(SoloMessage.seq)
        ).all()
        flagged = [[k for k, v in m.flags.items() if v] for m in rows if m.role == "student"]
        labels = [m.observations["principle_label"] for m in rows if m.role == "tutor"]
    assert flagged == [[mark] for mark in marks]
    assert labels == labelled


def test_a_summary_is_read_once_everything_said_is_stored_and_nobody_is_talking(
    client, tutor, monkeypatch
):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.extend([NOT_MET, MET])
    analysis = Analysis(monkeypatch)

    async def script():
        await put(h, *exchange(A, R1))
        await put(h, *exchange(B, R2))
        await analysis.finish(0)
        assert reads(h) == 0
        await analysis.finish(1)
        await until(lambda: reads(h) == 1, "the summary read")
        assert messages(attempt_id) == both((A, R1), (B, R2))

    run(h, analysis, script)


def test_a_summary_is_not_read_over_a_student_who_is_talking(client, tutor, monkeypatch):
    """The analysis arrives mid-sentence: the card is shown but nothing is read, and the sentence,
    said without having heard the summary, is the next message, not an answer to it."""
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.extend([NOT_MET, MET, NOT_MET])
    analysis = Analysis(monkeypatch)

    async def script():
        await put(h, *exchange(A, R1))
        await put(h, *exchange(B, R2))
        await analysis.finish(0)
        await stored(attempt_id, [*both((A, R1)), ("student", B)])
        await put(h, *student_says("對"))
        await analysis.finish(1)
        await until(lambda: views(h)[-1]["view"]["state"] == "confirming", "the card")
        assert reads(h) == 0
        await put(h, *socrates_says(R3))
        await analysis.finish(2)
        await stored(attempt_id, both((A, R1), (B, R2), ("對", R3)))
        assert reads(h) == 0

    run(h, analysis, script)
    state, progress = row_of(attempt_id)
    assert state == "in_dialogue" and progress["confirmed_summary"] is None
    # Not heard, so not turned down either: nothing is recorded against the summary.
    assert progress["rejected_at"] == [] and progress["revising"] is False


def test_a_summary_the_student_has_already_talked_past_is_not_read(client, tutor, monkeypatch):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.extend([NOT_MET, MET, NOT_MET])
    analysis = Analysis(monkeypatch)

    async def script():
        await put(h, *exchange(A, R1))
        await put(h, *exchange(B, R2))
        await put(h, *exchange(C, R3))
        await analysis.finish(0)
        await analysis.finish(1)
        await analysis.finish(2)
        await stored(attempt_id, both((A, R1), (B, R2), (C, R3)))
        assert reads(h) == 0
        # No card flashes up only to be taken away.
        assert [v["view"]["state"] for v in views(h)] == ["in_dialogue"] * len(views(h))

    run(h, analysis, script)
    state, progress = row_of(attempt_id)
    assert state == "in_dialogue" and progress["confirmed_summary"] is None
    assert progress["rejected_at"] == []


def test_a_summary_talked_past_is_read_after_the_next_sentence_when_the_goal_is_still_met(
    client, tutor, monkeypatch
):
    """One more sentence said while the summary was analysed does not hold the next one back."""
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.extend([NOT_MET, MET, MET])
    analysis = Analysis(monkeypatch)

    async def script():
        await put(h, *exchange(A, R1))
        await put(h, *exchange(B, R2))
        await put(h, *exchange(C, R3))
        await analysis.finish(0)
        await analysis.finish(1)
        await analysis.finish(2)
        await until(lambda: reads(h) == 1, "the summary read")
        assert messages(attempt_id) == both((A, R1), (B, R2), (C, R3))

    run(h, analysis, script)
    state, progress = row_of(attempt_id)
    assert state == "confirming" and progress["rejected_at"] == []


def test_a_card_taken_back_for_a_murmur_comes_again_on_the_next_met_turn(
    client, tutor, monkeypatch
):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.extend([NOT_MET, MET, MET])
    analysis = Analysis(monkeypatch)

    async def script():
        await put(h, *exchange(A, R1))
        await put(h, *exchange(B, R2))
        await analysis.finish(0)
        await stored(attempt_id, [*both((A, R1)), ("student", B)])
        await put(h, *student_says("嗯"))
        await analysis.finish(1)
        await until(lambda: views(h)[-1]["view"]["state"] == "confirming", "the card")
        await put(h, *socrates_says(R3))
        await analysis.finish(2)
        await until(lambda: reads(h) == 1, "the summary read")
        assert messages(attempt_id) == both((A, R1), (B, R2), ("嗯", R3))
        assert [v["view"]["state"] for v in views(h)][-3:] == [
            "confirming",
            "in_dialogue",
            "confirming",
        ]

    run(h, analysis, script)


def at_a_summary(client, tutor, monkeypatch):
    """An attempt left at its first scenario's summary."""
    _, replies = tutor
    s, attempt_id, h, _ = _begin_at_real_time(client)
    replies.extend([NOT_MET, MET])
    analysis = Analysis(monkeypatch)

    async def script():
        await put(h, *exchange(A, R1))
        await put(h, *exchange(B, R2))
        analysis.finish_all()
        await until(lambda: reads(h) == 1, "the summary read")

    run(h, analysis, script)
    assert row_of(attempt_id)[0] == "confirming"
    return s, attempt_id


def set_aside(attempt_id):
    with storage.transaction() as db:
        account = db.get(Account, db.get(SoloAttempt, attempt_id).account_id)
        return voice_turns.set_summary_aside(db, account, attempt_id, service.now())


def test_setting_a_summary_aside_only_clears_it_and_starts_no_hold(client, tutor, monkeypatch):
    _, attempt_id = at_a_summary(client, tutor, monkeypatch)
    before = row_of(attempt_id)[1]
    view = set_aside(attempt_id)
    assert view["state"] == "in_dialogue" and view["candidate_summary"] is None
    state, progress = row_of(attempt_id)
    assert state == "in_dialogue"
    cleared = {"candidate_summary": None, "summary_digest": None, "source_factors": []}
    assert progress == {**before, **cleared}
    assert set_aside(attempt_id) is None


@pytest.mark.parametrize(
    "why, code", [("ended", "ACTIVITY_ENDED"), ("limit", "SOLO_ACTION_UNAVAILABLE")]
)
def test_a_summary_is_not_set_aside_once_the_student_may_not_talk(
    client, tutor, monkeypatch, why, code
):
    s, attempt_id = at_a_summary(client, tutor, monkeypatch)
    if why == "ended":
        end_now(client, s)
    else:
        near_the_limit(attempt_id, MESSAGE_LIMIT - 1)
    before = row_of(attempt_id)
    with pytest.raises(DomainError) as refused:
        set_aside(attempt_id)
    assert refused.value.code == code
    assert row_of(attempt_id) == before


def test_a_summary_waits_for_a_noise_the_voice_model_is_answering(client, tutor, monkeypatch):
    """OpenAI: speech is detected, then comes to nothing. Read once that is over, not before (a
    second response asked for during one ends the session)."""
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.extend([NOT_MET, MET])
    analysis = Analysis(monkeypatch)

    async def script():
        await put(h, *exchange(A, R1))
        await put(h, *exchange(B, R2))
        await analysis.finish(0)
        await stored(attempt_id, [*both((A, R1)), ("student", B)])
        h.live.input_pending = True
        await analysis.finish(1)
        await stored(attempt_id, both((A, R1), (B, R2)))
        await asyncio.sleep(0.2)
        assert reads(h) == 0
        h.live.input_pending = False
        await put(h, vr.LiveEvent("audio", b"\x07"))
        assert reads(h) == 0
        await put(h, vr.LiveEvent("output_text", "嗯。"), vr.LiveEvent("turn_complete"))
        await until(lambda: reads(h) == 1, "the summary read")

    run(h, analysis, script)


def test_the_watch_reads_a_summary_left_waiting_when_no_event_follows(client, tutor, monkeypatch):
    """OpenAI: a failed transcription clears input_pending without any event."""
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.extend([NOT_MET, MET])
    analysis = Analysis(monkeypatch)

    async def script():
        await put(h, *exchange(A, R1))
        await put(h, *exchange(B, R2))
        h.live.input_pending = True
        await analysis.finish(0)
        await analysis.finish(1)
        await stored(attempt_id, both((A, R1), (B, R2)))
        h.live.input_pending = False
        watch = asyncio.create_task(h.relay.watch(every=0.01))
        await until(lambda: reads(h) == 1, "the summary read")
        watch.cancel()

    run(h, analysis, script)


@pytest.mark.parametrize("limit", [5.0, 0.2], ids=["in_time", "past_the_wait"])
def test_leaving_keeps_every_sentence_and_analyses_each(client, tutor, monkeypatch, limit):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.extend([NOT_MET] * 3)
    analysis = Analysis(monkeypatch)

    async def script():
        await put(h, *exchange(A, R1))
        await put(h, *exchange(B, R2))
        await put(h, *student_says(C), vr.LiveEvent("audio", b"\x01\x02"))
        await put(h, vr.LiveEvent("output_text", R3))
        left = asyncio.create_task(h.relay.leave(limit=limit))
        await asyncio.sleep(0.4)
        for index in range(3):
            await analysis.finish(index)
        if limit == 5.0:
            await put(h, vr.LiveEvent("turn_complete"))
        await asyncio.wait_for(left, 5)
        # Stored by the time leave returns.
        cut = "" if limit == 5.0 else "⋯"
        assert messages(attempt_id) == both((A, R1), (B, R2), (C, R3 + cut))

    run(h, analysis, script)
    assert analysis.about == [A, B, C]
    assert row_of(attempt_id)[0] == "in_dialogue"


def test_leaving_with_a_sentence_not_answered_yet_keeps_it_behind_the_earlier_ones(
    client, tutor, monkeypatch
):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.extend([NOT_MET, NOT_MET])
    analysis = Analysis(monkeypatch)

    async def script():
        await put(h, *exchange(A, R1))
        await put(h, *exchange(B, R2))
        await put(h, *student_says(C))
        left = asyncio.create_task(h.relay.leave(limit=0.2))
        await asyncio.sleep(0.4)
        analysis.finish_all()
        await asyncio.wait_for(left, 5)
        assert messages(attempt_id) == [*both((A, R1), (B, R2)), ("student", C)]

    run(h, analysis, script)
    assert row_of(attempt_id)[0] == "tutor_unavailable"


@pytest.mark.parametrize("how", ["close", "session_ends"])
def test_closing_or_losing_the_voice_session_keeps_what_was_said(client, tutor, monkeypatch, how):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.extend([NOT_MET, NOT_MET])
    analysis = Analysis(monkeypatch)

    async def script():
        await put(h, *exchange(A, R1))
        await put(h, *student_says(B), vr.LiveEvent("audio", b"\x01\x02"))
        await put(h, vr.LiveEvent("output_text", R2))
        if how == "session_ends":
            await h.live.queue.put(None)
            await until(lambda: h.relay.ended == "error", "voice ending")
        closing = asyncio.create_task(h.relay.close())
        await asyncio.sleep(0.2)
        assert not closing.done()
        analysis.finish_all()
        await asyncio.wait_for(closing, 5)
        assert messages(attempt_id) == both((A, R1), (B, R2 + "⋯"))
        assert not nothing_left_running()

    run(h, analysis, script)


def test_out_of_time_ends_voice_after_everything_said_is_stored(client, tutor, monkeypatch):
    _, replies = tutor
    monkeypatch.setattr(settings, "voice_daily_seconds", 60)
    attempt_id, h, t = begin(client, tutor)
    replies.extend([NOT_MET, NOT_MET])
    analysis = Analysis(monkeypatch)

    async def script():
        await put(h, *exchange(A, R1))
        await put(h, *student_says(B), vr.LiveEvent("audio", b"\x01\x02"))
        t[0] += 120
        await put(h, vr.LiveEvent("output_text", R2), vr.LiveEvent("turn_complete"))
        assert "to_typing" not in h.types()
        await analysis.finish(0)
        await analysis.finish(1)
        await until(lambda: h.types()[-1] == "to_typing", "voice ending")
        assert h.json[-1]["reason"] == "quota"
        assert messages(attempt_id) == both((A, R1), (B, R2))
        assert [m["text"] for m in views(h)[-1]["view"]["messages"]] == [A, R1, B, R2]

    run(h, analysis, script)


def test_after_the_activity_ends_only_the_message_already_taken_is_answered(
    client, tutor, monkeypatch
):
    _, replies = tutor
    s, attempt_id, h, t = _begin_at_real_time(client)
    replies.append(NOT_MET)
    analysis = Analysis(monkeypatch)

    async def script():
        await put(h, *exchange(A, R1))
        await put(h, *exchange(B, R2))
        end_now(client, s)
        t[0] = service.now() + 1
        await analysis.finish(0)
        await until(lambda: h.types()[-1] == "to_typing", "voice ending")
        assert h.json[-1]["reason"] == "ended"
        assert messages(attempt_id) == both((A, R1))
        assert not nothing_left_running()

    run(h, analysis, script)


def test_a_deleted_course_stores_nothing_more_and_leaves_nothing_running(
    client, tutor, monkeypatch
):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    course_id = the_course()
    analysis = Analysis(monkeypatch)

    async def script():
        await put(h, *exchange(A, R1))
        await put(h, *exchange(B, R2))
        delete_course(course_id)
        await asyncio.wait_for(h.relay.watch(every=0.01), 5)
        assert h.json[-1]["reason"] == "unavailable"
        await h.relay.close()
        await asyncio.sleep(0.1)
        assert not nothing_left_running()

    run(h, analysis, script)
    # What was already stored stays with the deleted course; nothing is added to it.
    assert messages(attempt_id) == [("student", A)]


def test_an_analysis_that_breaks_ends_voice_and_keeps_the_words(client, tutor, monkeypatch, caplog):
    attempt_id, h, _ = begin(client, tutor)
    go = asyncio.Event()

    async def broken(prepared, heard, *args, **kwargs):
        await go.wait()
        raise RuntimeError(f"database said no to {A}")

    monkeypatch.setattr(vr.voice_turns, "finish_turn", broken)

    async def script():
        await put(h, *exchange(A, R1))
        await put(h, *exchange(B, R2))
        go.set()
        await until(lambda: h.types()[-1] == "to_typing", "voice ending")
        assert h.json[-1]["reason"] == "error"
        assert messages(attempt_id) == [("student", A), ("student", B)]

    asyncio.run(with_relay(h, script))
    assert row_of(attempt_id)[0] == "tutor_unavailable"
    logged = [r.getMessage() for r in caplog.records if "voice" in r.getMessage()]
    assert any("RuntimeError" in line for line in logged)
    assert not any(A in line or B in line for line in logged)


@pytest.mark.parametrize("which", ["being_analysed", "waiting"])
def test_talking_over_a_reply_not_stored_yet_stores_the_part_heard(
    client, tutor, monkeypatch, which
):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.extend([NOT_MET, NOT_MET])
    analysis = Analysis(monkeypatch)

    async def script():
        if which == "waiting":
            await put(h, *exchange(A, R1))
            await put(h, *student_says(B), *long_reply(REPLY))
            await h.relay.heard_from_browser(1, 800)
            analysis.finish_all()
            await stored(attempt_id, both((A, R1), (B, KEPT)))
        else:
            await put(h, *student_says(A), *long_reply(REPLY))
            await h.relay.heard_from_browser(0, 800)
            analysis.finish_all()
            await stored(attempt_id, both((A, KEPT)))

    run(h, analysis, script)


def test_talking_over_a_stored_reply_while_the_next_is_analysed_changes_that_one(
    client, tutor, monkeypatch
):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.extend([NOT_MET, NOT_MET])
    analysis = Analysis(monkeypatch)

    async def script():
        await put(h, *student_says(A), *long_reply(REPLY))
        await analysis.finish(0)
        await stored(attempt_id, both((A, REPLY)))
        # The next reply has begun, and its sentence is being analysed.
        await put(h, *student_says(B), vr.LiveEvent("audio", b"\x01\x02"))
        await until(lambda: len(analysis.about) == 2, "the second analysis")
        await h.relay.heard_from_browser(0, 800)
        await stored(attempt_id, [*both((A, KEPT)), ("student", B)])
        # The page gets it at once, as a view it can still talk in.
        shown = views(h)[-1]["view"]
        assert [m["text"] for m in shown["messages"]] == [A, KEPT]
        assert "send_message" in shown["available_actions"]
        await put(h, vr.LiveEvent("output_text", R2), vr.LiveEvent("turn_complete"))
        await analysis.finish(1)
        await stored(attempt_id, both((A, KEPT), (B, R2)))

    run(h, analysis, script)


def test_a_leaked_reply_said_again_answers_the_waiting_sentence(client, tutor, monkeypatch):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.extend([NOT_MET, NOT_MET])
    analysis = Analysis(monkeypatch)

    async def script():
        await put(h, *exchange(A, R1))
        await put(h, *exchange(B, _leaking_sentence()))
        assert h.live.texts[-1] == vr.LEAK_NOTE
        await put(h, *socrates_says(R2))
        analysis.finish_all()
        await stored(attempt_id, both((A, R1), (B, R2)))

    run(h, analysis, script)


def test_the_pull_back_sentence_is_stored_as_the_reply(client, tutor, monkeypatch):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.append(NOT_MET)
    analysis = Analysis(monkeypatch)
    leak = _leaking_sentence()
    fallback = iron_rules.fallback_text("solo_tutor")

    async def script():
        await put(h, *exchange(A, leak), *socrates_says(leak))
        await put(h, *socrates_says(fallback))
        analysis.finish_all()
        await stored(attempt_id, both((A, vr.to_script(fallback, "zh-Hant"))))
        assert h.relay.phase == "dialogue"

    run(h, analysis, script)


def test_a_reply_leaking_a_third_time_ends_voice_with_every_sentence_kept(
    client, tutor, monkeypatch
):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.append(NOT_MET)
    analysis = Analysis(monkeypatch)
    leak = _leaking_sentence()

    async def script():
        await put(h, *exchange(A, R1))
        await put(h, *exchange(B, leak), *socrates_says(leak), *socrates_says(leak))
        analysis.finish_all()
        await until(lambda: h.types()[-1] == "to_typing", "voice ending")
        assert h.json[-1]["reason"] == "error"
        assert messages(attempt_id) == [*both((A, R1)), ("student", B)]

    run(h, analysis, script)
    assert row_of(attempt_id)[0] == "tutor_unavailable"


def test_a_failed_analysis_of_a_reply_never_heard_does_not_lose_the_next_sentence(
    client, tutor, monkeypatch
):
    """With nothing heard a failed call normally offers 再試一次; the student has already gone on,
    so their next sentence is taken and analysed instead."""
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.extend([RuntimeError("down"), NOT_MET])
    analysis = Analysis(monkeypatch)

    async def script():
        await put(h, *student_says(A), vr.LiveEvent("audio", b"\x01"))
        await put(h, vr.LiveEvent("turn_complete"))
        await put(h, *exchange(B, R2))
        analysis.finish_all()
        await stored(attempt_id, [("student", A), *both((B, R2))])

    run(h, analysis, script)
    assert row_of(attempt_id)[0] == "in_dialogue"


def near_the_limit(attempt_id, turn_index):
    with storage.transaction() as db:
        row = db.get(SoloAttempt, attempt_id)
        row.progress = [{**row.progress[0], "turn_index": turn_index}, *row.progress[1:]]


def test_the_last_sentences_the_limit_allows_wait_for_the_analysis(client, tutor, monkeypatch):
    """Nothing can be said past the limit, so the relay waits there as before: a student is not
    answered by voice for words that could not be stored."""
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.extend([NOT_MET] * 3)
    analysis = Analysis(monkeypatch)

    async def script():
        await put(h, *exchange("答案", R1))
        await analysis.finish(0)
        await stored(attempt_id, both(("答案", R1)))
        near_the_limit(attempt_id, MESSAGE_LIMIT - 3)
        await put(h, *exchange(A, R2, b"\x02"))  # one more may follow: no wait
        for event in [*exchange(B, R3, b"\x03"), *exchange(C, "好。", b"\x04")]:
            await h.live.queue.put(event)
        await asyncio.sleep(0.4)
        assert h.audio_out == [b"\x01\x02", b"\x02", b"\x03"]
        assert not h.live.queue.empty()
        analysis.finish_all()
        await until(lambda: reads(h, NOT_MET) == 1, "the capped summary read")
        await until(lambda: "to_typing" in h.types(), "voice ending")

    run(h, analysis, script)
    assert messages(attempt_id)[:6] == both(("答案", R1), (A, R2), (B, R3))
    assert ("student", C) not in messages(attempt_id)


def test_the_delay_of_each_reply_is_logged_without_any_words(client, tutor, monkeypatch, caplog):
    _, replies = tutor
    attempt_id, h, _ = begin(client, tutor)
    replies.extend([NOT_MET, NOT_MET])
    analysis = Analysis(monkeypatch)
    caplog.set_level(logging.INFO)

    async def script():
        await put(h, *exchange(A, R1))
        await put(h, *exchange(B, R2))
        analysis.finish_all()
        await stored(attempt_id, both((A, R1), (B, R2)))

    run(h, analysis, script)
    lines = [
        r.getMessage() for r in caplog.records if r.getMessage().startswith("voice reply delay")
    ]
    assert [line.rsplit(" ", 1)[1] for line in lines] == ["waiting=0", "waiting=1"]
    assert all(line.split()[3].startswith("ms=") for line in lines)
    assert not any(word in line for line in lines for word in (A, B, R1, R2))
