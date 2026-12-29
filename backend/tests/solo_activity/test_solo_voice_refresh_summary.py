"""Voice mode and 整理我的想法 (refresh_summary): only a card the student saw or heard may be
asked for again, and a sentence found to show danger after its turn takes the summary away."""

import asyncio

import pytest

from app.modules.platform import storage
from app.modules.solo_activity import service
from app.modules.solo_activity.repositories import SoloAttempt
from tests.solo_activity import test_solo_voice_turns as vt_tests
from tests.solo_activity.test_solo_attempts_api import MET, NOT_MET, do, ok
from tests.solo_activity.test_solo_voice_danger_flags import (
    DANGER,
    danger_marks,
    judging_done,
)
from tests.solo_activity.test_solo_voice_keep_words import TYPED, start_typed_turn
from tests.solo_activity.test_solo_voice_no_wait import (  # noqa: F401
    A,
    B,
    C,
    R1,
    R2,
    R3,
    Analysis,
    begin,
    both,
    exchange,
    put,
    run,
    socrates_says,
    stored,
    student_says,
    until,
    views,
    voice_on,
)

pytestmark = pytest.mark.usefixtures("voice_on")


def actions(client, attempt_id):
    return ok(client.get(f"/api/v2/solo/attempts/{attempt_id}"))["available_actions"]


def progress_of(attempt_id):
    with storage.transaction() as db:
        return db.get(SoloAttempt, attempt_id).progress[0]


def test_a_summary_taken_back_behind_the_conversation_cannot_be_asked_for(
    client, tutor, monkeypatch
):
    """Three sentences in a row: the second one's summary is never on the page nor read."""
    attempt_id, h, _ = begin(client, tutor)
    tutor[1].extend([NOT_MET, MET, NOT_MET])
    analysis = Analysis(monkeypatch)

    async def script():
        await put(h, *exchange(A, R1), *exchange(B, R2), *exchange(C, R3))
        analysis.finish_all()
        await stored(attempt_id, both((A, R1), (B, R2), (C, R3)))

    run(h, analysis, script)
    assert "confirming" not in [v["view"]["state"] for v in views(h)]
    assert actions(client, attempt_id) == ["send_message"]
    assert progress_of(attempt_id)["card_shown"] is False


def test_a_card_on_the_page_when_taken_back_can_be_asked_for(client, tutor, monkeypatch):
    attempt_id, h, _ = begin(client, tutor)
    tutor[1].extend([NOT_MET, MET, NOT_MET])
    analysis = Analysis(monkeypatch)

    async def script():
        await put(h, *exchange(A, R1), *exchange(B, R2))
        await analysis.finish(0)
        await stored(attempt_id, [*both((A, R1)), ("student", B)])
        await put(h, *student_says(C))
        await analysis.finish(1)
        await until(lambda: views(h)[-1]["view"]["state"] == "confirming", "the card")
        await put(h, *socrates_says(R3))
        await analysis.finish(2)
        await stored(attempt_id, both((A, R1), (B, R2), (C, R3)))

    run(h, analysis, script)
    assert actions(client, attempt_id) == ["send_message", "refresh_summary"]


def test_a_summary_read_out_then_withdrawn_can_be_asked_for(client, tutor):
    attempt_id, _, step = vt_tests.voice_to_confirming(client, tutor)
    tutor[1].append(NOT_MET)
    bent = vt_tests.judged(faithful=False)
    heard = "所以你就是不想負責，對吧？"
    vt_tests.answered(attempt_id, step, "對", tutor[1], model=bent, heard=heard, reads=1)
    assert vt_tests.last_student_meta(attempt_id)["voice_confirmation"]["decision"] == "withdraw"
    assert actions(client, attempt_id) == ["send_message", "refresh_summary"]


# ---- danger found after the turn ------------------------------------------------------------


def back_from_a_card(client, h, attempt_id, replies):
    """再聊聊 pressed on a card, and one more exchange: 整理我的想法 is offered."""
    replies.extend([NOT_MET, MET, NOT_MET])
    ok(do(client, attempt_id, "send_message", {"text": A}))
    ok(do(client, attempt_id, "send_message", {"text": B}))
    ok(do(client, attempt_id, "talk_more"))
    view = ok(do(client, attempt_id, "send_message", {"text": C}))
    assert view["available_actions"] == ["send_message", "refresh_summary"]


@pytest.mark.parametrize("judged_first", [True, False])
def test_danger_in_a_kept_sentence_takes_the_summary_away(client, tutor, monkeypatch, judged_first):
    """Kept while a typed turn is under way; judged before that turn's reply comes, or after."""
    attempt_id, h, _ = begin(client, tutor)
    calls, replies = tutor
    back_from_a_card(client, h, attempt_id, replies)
    analysis = Analysis(monkeypatch)
    said = "我不想活了"

    async def script():
        waiting = start_typed_turn(h, attempt_id)
        await put(h, *exchange(said, "好"))
        await until(lambda: analysis.about == [said], "the kept sentence's call")
        typed = asyncio.create_task(service.finish_action(waiting))
        await until(lambda: len(analysis.gates) == 2, "the typed turn's call")
        if judged_first:
            replies.extend([DANGER, NOT_MET])
            await analysis.finish(0)
            await until(lambda: danger_marks(attempt_id)[said] == 1, "the sentence judged")
            await analysis.finish(1)
            view = await typed
            assert view["available_actions"] == ["send_message"]
        else:
            replies.extend([NOT_MET, DANGER])
            await analysis.finish(1)
            view = await typed
            assert view["available_actions"] == ["send_message", "refresh_summary"]
            await analysis.finish(0)
        await until(lambda: not service._judging, "no judging left")
        assert danger_marks(attempt_id)[said] == 1 and danger_marks(attempt_id)[TYPED] == 0

    run(h, analysis, script)
    assert progress_of(attempt_id)["summary_draft"] is None
    assert actions(client, attempt_id) == ["send_message"]
    assert do(client, attempt_id, "refresh_summary").status_code == 409


def test_danger_in_a_sentence_whose_turn_failed_takes_the_summary_away(client, tutor):
    """The tutor failed after Socrates was heard: the older summary stays until it is judged."""
    attempt_id, h, _ = begin(client, tutor)
    _, replies = tutor
    back_from_a_card(client, h, attempt_id, replies)
    replies.extend([RuntimeError("down"), DANGER])

    async def script():
        with storage.transaction() as db:
            account = vt_tests._account(db)
            prepared = vt_tests.vt.begin_turn(db, account, attempt_id, "我不想活了", 1_000_000.0)
        step = await vt_tests.vt.finish_turn(prepared, vt_tests._now("好"))
        assert "refresh_summary" in step.view["available_actions"]
        await judging_done()

    asyncio.run(script())
    assert actions(client, attempt_id) == ["send_message"]
    # The next ordinary exchange brings it back, as after a turn that showed danger itself.
    replies.append(NOT_MET)
    view = ok(do(client, attempt_id, "send_message", {"text": "回到這一題，我還是不拉"}))
    assert view["available_actions"] == ["send_message", "refresh_summary"]
