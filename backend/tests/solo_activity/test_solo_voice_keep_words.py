"""Voice mode: what the student said is kept, and no empty tutor message is stored.

A reply talked over before any of its text came, another tab starting a turn between two analyses,
and speech while 再試一次 is being answered."""

import pytest
from sqlalchemy import select

from app.modules.identity_access.repositories import Account
from app.modules.platform import storage
from app.modules.solo_activity import service
from app.modules.solo_activity import voice_relay as vr
from app.modules.solo_activity.contracts import SendMessageBody
from app.modules.solo_activity.repositories import SoloMessage
from tests.solo_activity.test_solo_attempts_api import NOT_MET
from tests.solo_activity.test_solo_ended_activity import end_now
from tests.solo_activity.test_solo_voice_no_wait import (  # noqa: F401
    A,
    B,
    C,
    R1,
    R2,
    R3,
    Analysis,
    _begin_at_real_time,
    begin,
    exchange,
    messages,
    put,
    run,
    stored,
    student_says,
    until,
    voice_on,
)

pytestmark = pytest.mark.usefixtures("voice_on")

TYPED = "我改用打字說"


def flagged(attempt_id):
    with storage.transaction() as db:
        rows = db.scalars(
            select(SoloMessage)
            .where(SoloMessage.attempt_id == attempt_id, SoloMessage.role == "student")
            .order_by(SoloMessage.seq)
        ).all()
        return {m.text: m.flags is not None for m in rows}


def start_typed_turn(h, attempt_id):
    """Another tab sends a message: its turn is under way until ``finish_action``."""
    with storage.transaction() as db:
        account = db.get(Account, h.relay.account_id)
        return service.begin_action(
            db,
            account,
            attempt_id,
            "send_message",
            SendMessageBody(text=TYPED),
            h.relay.clock(),
        )


def test_a_reply_talked_over_before_any_text_is_not_stored(client, tutor, monkeypatch):
    attempt_id, h, _ = begin(client, tutor)
    tutor[1].extend([NOT_MET] * 2)
    analysis = Analysis(monkeypatch)

    async def script():
        await put(
            h,
            *student_says(A),
            vr.LiveEvent("audio", b"\x01\x02"),
            vr.LiveEvent("interrupted"),
            vr.LiveEvent("turn_complete"),
        )
        await put(h, *exchange(B, R2))
        analysis.finish_all()
        await stored(attempt_id, [("student", A), ("student", B), ("tutor", R2)])
        assert flagged(attempt_id) == {A: True, B: True}
        assert h.relay.ended is None

    run(h, analysis, script)


def test_sentences_queued_when_another_tab_starts_a_turn_are_kept(client, tutor, monkeypatch):
    attempt_id, h, _ = begin(client, tutor)
    tutor[1].extend([NOT_MET] * 4)
    analysis = Analysis(monkeypatch)
    real = vr.voice_turns.finish_turn
    typed = []

    async def then_typed(prepared, heard):
        step = await real(prepared, heard)
        if not typed:
            typed.append(start_typed_turn(h, attempt_id))
        return step

    monkeypatch.setattr(vr.voice_turns, "finish_turn", then_typed)

    async def script():
        await put(h, *exchange(A, R1))
        await put(h, *exchange(B, R2))
        await put(h, *exchange(C, R3))
        analysis.finish_all()
        kept = [("student", A), ("tutor", R1), ("student", TYPED), ("student", B), ("student", C)]
        await stored(attempt_id, kept)
        assert h.relay.ended is None

        def shown():
            views = [m["view"] for m in h.json if m["type"] == "view"]
            return bool(views) and [m["text"] for m in views[-1]["messages"]][-3:] == [TYPED, B, C]

        await until(shown, "the page shown the kept sentences")
        # The other tab's analysis judges its own sentence; each kept one is judged on its own.
        await service.finish_action(typed[0])
        everything = {A: True, TYPED: True, B: True, C: True}
        await until(lambda: flagged(attempt_id) == everything, "every sentence judged")

    run(h, analysis, script)


def test_speaking_while_another_turn_is_being_answered_keeps_the_sentence(
    client, tutor, monkeypatch
):
    """再試一次 (or a typed tab) leaves the attempt awaiting the tutor."""
    attempt_id, h, _ = begin(client, tutor)
    tutor[1].extend([NOT_MET] * 3)
    analysis = Analysis(monkeypatch)
    analysis.free = True

    async def script():
        waiting = start_typed_turn(h, attempt_id)
        await put(h, *exchange(B, R2))
        await stored(attempt_id, [("student", TYPED), ("student", B)])
        assert h.relay.ended is None
        await service.finish_action(waiting)
        await until(lambda: flagged(attempt_id) == {TYPED: True, B: True}, "both judged")
        # Voice goes on: the next sentence is answered as usual.
        await put(h, *exchange(C, R3))
        await until(lambda: messages(attempt_id)[-2:] == [("student", C), ("tutor", R3)], "C")

    run(h, analysis, script)


def test_nothing_is_written_once_the_activity_has_ended(client, tutor, monkeypatch):
    s, attempt_id, h, t = _begin_at_real_time(client)
    analysis = Analysis(monkeypatch)

    async def script():
        start_typed_turn(h, attempt_id)
        end_now(client, s)
        t[0] = service.now() + 1
        await h.live.queue.put(student_says(B)[0])
        for event in exchange(B, R2)[1:]:
            await h.live.queue.put(event)
        await until(lambda: h.relay.ended == "ended", "voice ending")
        assert messages(attempt_id) == [("student", TYPED)]

    run(h, analysis, script)
