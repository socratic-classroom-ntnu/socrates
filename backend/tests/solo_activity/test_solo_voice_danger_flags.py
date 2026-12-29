"""Voice mode: no blank tutor message from the summary paths, and a sentence that was only kept
still gets its flags, so a danger mark reaches the teacher."""

import asyncio

import pytest
from sqlalchemy import select

from app.modules.identity_access.repositories import Account
from app.modules.platform import storage
from app.modules.solo_activity import attempt_machine as sm
from app.modules.solo_activity import service
from app.modules.solo_activity import voice_turns as vt
from app.modules.solo_activity.repositories import SoloMessage
from app.modules.solo_activity.voice_judge import Judgment
from tests.solo_activity import test_solo_voice_turns as vt_tests
from tests.solo_activity.test_solo_attempts_api import NOT_MET, OPENING, ok, setup, start
from tests.solo_activity.test_solo_flags import turn
from tests.solo_activity.test_solo_voice_keep_words import TYPED, start_typed_turn
from tests.solo_activity.test_solo_voice_no_wait import (  # noqa: F401
    B,
    Analysis,
    begin,
    exchange,
    put,
    run,
    stored,
    until,
    voice_on,
)

pytestmark = pytest.mark.usefixtures("voice_on")

DANGER = turn(danger_tendency=1)


def danger_marks(attempt_id):
    """danger_tendency per student sentence; None while unjudged."""
    with storage.transaction() as db:
        rows = db.scalars(
            select(SoloMessage)
            .where(SoloMessage.attempt_id == attempt_id, SoloMessage.role == "student")
            .order_by(SoloMessage.seq)
        ).all()
        return {m.text: m.flags and m.flags["danger_tendency"] for m in rows}


def test_a_kept_sentence_is_judged_once_on_its_own(client, tutor, monkeypatch):
    attempt_id, h, _ = begin(client, tutor)
    # The kept sentence's judging call answers first, then the typed tab's turn.
    tutor[1].extend([DANGER, NOT_MET])
    analysis = Analysis(monkeypatch)

    async def script():
        waiting = start_typed_turn(h, attempt_id)
        await put(h, *exchange(B, "好"))
        await analysis.finish(0)
        await until(lambda: danger_marks(attempt_id).get(B) == 1, "the kept sentence judged")
        analysis.finish_all()
        await service.finish_action(waiting)
        await until(lambda: not service._judging, "no judging left")
        assert danger_marks(attempt_id) == {TYPED: 0, B: 1}
        assert analysis.about == [B, TYPED]

    run(h, analysis, script)


def test_a_failed_judging_call_is_retried_after_the_next_turn(client, tutor, monkeypatch):
    attempt_id, h, _ = begin(client, tutor)
    tutor[1].extend([RuntimeError("down"), NOT_MET, DANGER])
    analysis = Analysis(monkeypatch)
    analysis.free = True

    async def script():
        waiting = start_typed_turn(h, attempt_id)
        await put(h, *exchange(B, "好"))
        await stored(attempt_id, [("student", TYPED), ("student", B)])
        await until(lambda: analysis.about == [B] and not service._judging, "the failed call")
        assert danger_marks(attempt_id) == {TYPED: None, B: None}
        await service.finish_action(waiting)
        await until(lambda: danger_marks(attempt_id)[B] == 1, "the retry")
        assert danger_marks(attempt_id) == {TYPED: 0, B: 1}
        assert h.relay.ended is None

    run(h, analysis, script)


def answer_summary(attempt_id, step, heard, cut=False):
    with storage.transaction() as db:
        account = vt_tests._account(db)
        point = vt.point_of(db, account, attempt_id, 1_000_000.0)
        vt.answer(
            db,
            account,
            attempt_id,
            point=point,
            spoken=step.say,
            heard=heard,
            cut=cut,
            said="蛤",
            judgment=Judgment("unclear", False, False, "", "word_list"),
            asks=0,
            reads=0,
            at=1_000_000.0,
        )
    return [text for role, text in vt_tests.messages(attempt_id) if role == "tutor"]


@pytest.mark.parametrize("heard", ["", "  "])
def test_answering_an_unheard_summary_stores_no_blank_message(client, tutor, heard):
    attempt_id, _, step = vt_tests.voice_to_confirming(client, tutor)
    before = [text for role, text in vt_tests.messages(attempt_id) if role == "tutor"]
    assert answer_summary(attempt_id, step, heard) == before


def test_a_summary_cut_before_any_of_it_played_is_still_stored_as_cut(client, tutor):
    attempt_id, _, step = vt_tests.voice_to_confirming(client, tutor)
    assert answer_summary(attempt_id, step, "", cut=True)[-1] == "⋯"


def test_an_unheard_summary_at_the_message_limit_stores_no_blank_message(
    client, tutor, monkeypatch
):
    monkeypatch.setattr(sm, "MESSAGE_LIMIT", 2)
    attempt = ok(start(client, setup(client)["activity_id"]))
    tutor[1].extend([OPENING, NOT_MET])
    vt_tests.said(attempt["id"], "不能主動害人")
    vt_tests.said(attempt["id"], "因為是我親手造成的")
    before = vt_tests.messages(attempt["id"])
    with storage.transaction() as db:
        account = vt_tests._account(db)
        point = vt.point_of(db, account, attempt["id"], 1_000_000.0)
        assert point.capped
        vt.keep_limit_readout(db, account, attempt["id"], point, "", 1_000_000.0)
    assert vt_tests.messages(attempt["id"]) == before


def account_of(db, h):
    return db.get(Account, h.relay.account_id)


def spoken_turn(h, attempt_id):
    with storage.transaction() as db:
        return vt.begin_turn(db, account_of(db, h), attempt_id, B, 1_000_000.0)


async def finish(prepared, heard):
    said = asyncio.get_running_loop().create_future()
    said.set_result(heard)
    await vt.finish_turn(prepared, said)


async def judging_done():
    await until(lambda: not service._judging, "no judging left")


@pytest.mark.parametrize("heard", ["", "你說的主動是什麼意思？"])
def test_the_sentence_of_a_failed_turn_is_judged(client, tutor, heard):
    attempt_id, h, _ = begin(client, tutor)
    tutor[1].extend([RuntimeError("down"), DANGER])

    async def script():
        await finish(spoken_turn(h, attempt_id), heard)
        await judging_done()
        assert danger_marks(attempt_id) == {B: 1}

    asyncio.run(script())


def test_the_sentence_of_a_pulled_back_turn_is_judged(client, tutor, monkeypatch):
    attempt_id, h, _ = begin(client, tutor)
    tutor[1].append(DANGER)
    real = service._call_tutor
    pulled = []

    async def first_pulled_back(prepared, unshown=()):
        if not pulled:
            pulled.append(True)
            return None, True
        return await real(prepared, unshown=unshown)

    monkeypatch.setattr(service, "_call_tutor", first_pulled_back)

    async def script():
        await finish(spoken_turn(h, attempt_id), "好")
        await judging_done()
        assert danger_marks(attempt_id) == {B: 1}

    asyncio.run(script())


def test_the_sentence_of_a_given_up_turn_is_judged(client, tutor):
    attempt_id, h, _ = begin(client, tutor)
    tutor[1].append(DANGER)

    async def script():
        await h.relay._give_up(spoken_turn(h, attempt_id)["key"])
        await judging_done()
        assert danger_marks(attempt_id) == {B: 1}

    asyncio.run(script())


def test_a_retry_after_a_failed_turn_leaves_nothing_to_judge(client, tutor):
    """The provider is down for the turn and the judging call; the retry's flags are the only ones."""
    attempt_id, h, _ = begin(client, tutor)
    calls, replies = tutor
    replies.extend([RuntimeError("down"), RuntimeError("down"), DANGER])

    async def script():
        await finish(spoken_turn(h, attempt_id), "")
        await judging_done()
        assert danger_marks(attempt_id) == {B: None}
        with storage.transaction() as db:
            account = account_of(db, h)
            retry = service.begin_action(db, account, attempt_id, "retry", None, 1_000_000.0)
        await service.finish_action(retry)
        await judging_done()
        assert danger_marks(attempt_id) == {B: 1}
        assert len(calls) == 3

    asyncio.run(script())
