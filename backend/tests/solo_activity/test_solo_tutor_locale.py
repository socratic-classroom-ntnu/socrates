"""Socrates answers in the student's language and script (fb010).

The solo tutor's reply and the summary it writes go to the student as they are, typed or by voice.
The tutor is told the student's output_locale, and the iron rules' language check holds it to it:
a zh-Hant reply with a character only Simplified Chinese has is generated once more, and a second
one is not shown (the turn fails and can be retried) rather than reaching the student.
"""

import json

import pytest

from sqlalchemy import select

from app.modules.identity_access.repositories import Account
from app.modules.llm_runtime import prompts
from app.modules.platform import storage
from app.modules.solo_activity.repositories import SoloMessage
from tests.solo_activity.test_solo_attempts_api import OPENING, answer, ok, setup, start

SIMPLIFIED = {
    **OPENING,
    "reply_text": "你说不能主动害人，「主动」指的是什么？",
    "summary": {**OPENING["summary"], "reason_summary": "不能主动害人"},
}
SIMPLIFIED_SUMMARY = {
    **OPENING,
    "summary": {**OPENING["summary"], "reason_summary": "不能主动伤害别人"},
}


def begin(client, locale):
    s = setup(client)
    with storage.transaction() as db:
        db.scalar(select(Account).where(Account.username == "student")).locale = locale
    return ok(start(client, s["activity_id"]))["id"]


def tutor_texts(attempt_id):
    with storage.transaction() as db:
        return db.scalars(
            select(SoloMessage.text)
            .where(SoloMessage.attempt_id == attempt_id, SoloMessage.role == "tutor")
            .order_by(SoloMessage.seq)
        ).all()


def sent_context(call):
    return json.loads(call["messages"][1]["content"])


def test_the_tutor_is_told_the_students_locale(client, tutor):
    calls, replies = tutor
    attempt_id = begin(client, "zh-Hans")
    replies.append(OPENING)
    answer(client, attempt_id)
    assert sent_context(calls[0])["output_locale"] == "zh-Hans"


def test_a_student_without_a_locale_gets_traditional_chinese(client, tutor):
    calls, replies = tutor
    attempt_id = begin(client, None)
    replies.append(OPENING)
    answer(client, attempt_id)
    assert sent_context(calls[0])["output_locale"] == "zh-Hant"


def test_a_simplified_reply_is_written_again_before_the_student_sees_it(client, tutor):
    calls, replies = tutor
    attempt_id = begin(client, "zh-Hant")
    replies.extend([SIMPLIFIED, OPENING])
    view = answer(client, attempt_id)
    assert view["state"] == "in_dialogue"
    assert tutor_texts(attempt_id) == [OPENING["reply_text"]]
    assert len(calls) == 2
    assert "zh-Hant 用繁體字" in calls[1]["messages"][0]["content"]


def test_a_simplified_summary_is_written_again_too(client, tutor):
    calls, replies = tutor
    attempt_id = begin(client, "zh-Hant")
    replies.extend([SIMPLIFIED_SUMMARY, OPENING])
    answer(client, attempt_id)
    assert len(calls) == 2
    assert tutor_texts(attempt_id) == [OPENING["reply_text"]]


def test_simplified_twice_never_reaches_the_student(client, tutor):
    _, replies = tutor
    attempt_id = begin(client, "zh-Hant")
    replies.extend([SIMPLIFIED, SIMPLIFIED])
    view = answer(client, attempt_id)
    assert "retry" in view["available_actions"]
    assert tutor_texts(attempt_id) == []


def test_an_english_name_in_a_traditional_reply_is_not_refused(client, tutor):
    calls, replies = tutor
    attempt_id = begin(client, "zh-Hant")
    reply = {
        **OPENING,
        "reply_text": "這接近 John Stuart Mill 說的 the greatest happiness principle。你怎麼看？",
    }
    replies.append(reply)
    answer(client, attempt_id)
    assert len(calls) == 1
    assert tutor_texts(attempt_id) == [reply["reply_text"]]


def test_the_students_own_english_words_may_be_quoted(client, tutor):
    calls, replies = tutor
    attempt_id = begin(client, "zh-Hant")
    reply = {**OPENING, "reply_text": "你說 I would never push him myself，親手做差在哪裡？"}
    replies.append(reply)
    answer(client, attempt_id, "I would never push him myself")
    assert len(calls) == 1
    assert tutor_texts(attempt_id) == [reply["reply_text"]]


def test_a_zh_hans_student_may_be_answered_in_simplified(client, tutor):
    calls, replies = tutor
    attempt_id = begin(client, "zh-Hans")
    replies.append(SIMPLIFIED)
    answer(client, attempt_id)
    assert len(calls) == 1
    assert tutor_texts(attempt_id) == [SIMPLIFIED["reply_text"]]


def test_the_solo_tutor_prompt_writes_in_the_output_locale():
    spec = json.loads((prompts.ROOT / "prompts/classroom/programs.json").read_text())
    template = spec["programs"]["solo_tutor"]["template"]
    assert "output_locale" in template
    assert "以繁體中文" not in template


# ---- quoting the student's Chinese in another language (#256 review) -------------------------

CHINESE_ANSWER = "不能主動害人，親手推他下去和讓火車撞到他不一樣，我做不到"
QUOTING = {
    **OPENING,
    "reply_text": 'You said "親手推他下去和讓火車撞到他不一樣". Why does that matter to you?',
    "summary": {
        "current_position": "You would not push: 我做不到",
        "reason_summary": "「不能主動害人，親手推他下去和讓火車撞到他不一樣」",
        "relevant_conditions": ["親手推他下去"],
        "unresolved_issue": "",
        "principle_note": "",
        "sources": [],
    },
}
QUOTING_ES = {
    **QUOTING,
    "reply_text": "Dijiste «親手推他下去和讓火車撞到他不一樣». ¿Por qué importa?",
    "summary": {**QUOTING["summary"], "current_position": "No empujarías: 我做不到"},
}


@pytest.mark.parametrize(("locale", "reply"), [("en", QUOTING), ("es", QUOTING_ES)])
def test_the_students_chinese_words_may_be_quoted_in_another_language(client, tutor, locale, reply):
    calls, replies = tutor
    attempt_id = begin(client, locale)
    replies.append(reply)
    view = answer(client, attempt_id, CHINESE_ANSWER)
    assert view["state"] == "in_dialogue"
    assert len(calls) == 1
    # Shown and stored with the quotes as written.
    assert tutor_texts(attempt_id) == [reply["reply_text"]]


def test_chinese_the_student_never_wrote_is_still_the_wrong_language(client, tutor):
    calls, replies = tutor
    attempt_id = begin(client, "en")
    # Chinese the model wrote itself, around a quote of the student: still not English.
    invented = {
        **QUOTING,
        "reply_text": "你說「我做不到」，為什麼親手做和沒有阻止不一樣？",
        "summary": {**QUOTING["summary"], "reason_summary": "你認為主動傷害無辜的人是錯的"},
    }
    replies.extend([invented, QUOTING])
    answer(client, attempt_id, CHINESE_ANSWER)
    assert len(calls) == 2
    assert tutor_texts(attempt_id) == [QUOTING["reply_text"]]
