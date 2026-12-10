"""Voice mode and the solo tutor's script check (#256 review).

By voice the student hears Gemini Live, not the tutor's reply_text: the tutor only judges the turn
and writes the summary. So the script check skips reply_text there (the summary and the other iron
rules still apply), and what the student already heard is always written to the transcript, even
when the tutor's turn fails: the conversation did happen, so it is kept as a pulled-back turn
(nothing the tutor reported is trusted, the scenario stays in dialogue).
"""

from sqlalchemy import select

from app.modules.identity_access.repositories import Account
from app.modules.platform import storage
from tests.solo_activity.test_solo_attempts_api import OPENING, ok, setup, start
from tests.solo_activity.test_solo_voice_turns import HEARD, messages, said

SIMPLIFIED_REPLY = {**OPENING, "reply_text": "你说不能主动害人，「主动」指的是什么？"}
SIMPLIFIED_SUMMARY = {
    **OPENING,
    "summary": {**OPENING["summary"], "reason_summary": "不能主动伤害别人"},
}


def begin(client, locale="zh-Hant"):
    s = setup(client)
    with storage.transaction() as db:
        db.scalar(select(Account).where(Account.username == "student")).locale = locale
    return ok(start(client, s["activity_id"]))["id"]


def test_by_voice_the_unused_reply_text_is_not_held_to_the_script(client, tutor):
    calls, replies = tutor
    attempt_id = begin(client)
    replies.append(SIMPLIFIED_REPLY)
    step = said(attempt_id, "不能主動害人")
    assert len(calls) == 1
    assert step.view["state"] == "in_dialogue"
    assert messages(attempt_id) == [("student", "不能主動害人"), ("tutor", HEARD)]


def test_by_voice_a_simplified_summary_is_still_written_again(client, tutor):
    calls, replies = tutor
    attempt_id = begin(client)
    replies.extend([SIMPLIFIED_SUMMARY, OPENING])
    said(attempt_id, "不能主動害人")
    assert len(calls) == 2
    assert messages(attempt_id) == [("student", "不能主動害人"), ("tutor", HEARD)]


def test_what_the_student_heard_is_kept_when_the_summary_fails_twice(client, tutor):
    _, replies = tutor
    attempt_id = begin(client)
    replies.extend([SIMPLIFIED_SUMMARY, SIMPLIFIED_SUMMARY])
    step = said(attempt_id, "不能主動害人")
    assert messages(attempt_id) == [("student", "不能主動害人"), ("tutor", HEARD)]
    # Nothing the tutor reported is trusted: no summary, and the dialogue goes on.
    assert step.view["state"] == "in_dialogue"
    assert step.view["candidate_summary"] is None
    assert "retry" not in step.view["available_actions"]


def test_what_the_student_heard_is_kept_when_the_tutor_is_down(client, tutor):
    _, replies = tutor
    attempt_id = begin(client)
    replies.extend([RuntimeError("provider down")] * 4)
    step = said(attempt_id, "不能主動害人")
    assert messages(attempt_id) == [("student", "不能主動害人"), ("tutor", HEARD)]
    assert step.view["state"] == "in_dialogue"


def test_a_turn_the_student_heard_nothing_of_can_still_be_retried(client, tutor):
    _, replies = tutor
    attempt_id = begin(client)
    replies.extend([SIMPLIFIED_SUMMARY, SIMPLIFIED_SUMMARY])
    step = said(attempt_id, "不能主動害人", heard="")
    assert messages(attempt_id) == [("student", "不能主動害人")]
    assert "retry" in step.view["available_actions"]
