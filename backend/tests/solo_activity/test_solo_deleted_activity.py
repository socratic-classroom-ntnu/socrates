"""Once the teacher deletes the activity, a page still open takes no more answers either.

The activity is a missing one to the student everywhere (ACTIVITY_NOT_FOUND), and it is refused
before anything is saved and before any provider is called.
"""

import asyncio

import pytest

from app.modules.identity_access.repositories import Account
from app.modules.platform import storage as storage
from app.modules.platform.errors import DomainError
from app.modules.solo_activity import service as service
from app.modules.solo_activity import voice_judge
from app.modules.solo_activity import voice_relay as vr
from app.modules.solo_activity.contracts import SendMessageBody
from tests.course_management.conftest import switch
from tests.solo_activity.test_solo_after_summary import to_talking
from tests.solo_activity.test_solo_attempts_api import (
    MET,
    OPENING,
    answer,
    do,
    ok,
    setup,
    start,
    to_confirming,
)
from tests.solo_activity.test_solo_ended_activity import read
from tests.solo_activity.test_solo_voice_relay import (
    REPLY,
    _begin_at_real_time,
    messages,
    play,
    socrates_says,
    student_says,
    voice_on,  # noqa: F401
    with_relay,
)
from tests.solo_activity.test_solo_voice_turns import answered, judged, said

GONE = {"detail": "ACTIVITY_NOT_FOUND"}


def delete_now(client, s):
    switch(client, s["teacher"])
    assert client.delete(f"/api/v2/activities/{s['activity_id']}").status_code == 204
    switch(client, s["student"])


def refused(client, attempt_id, action, body=None):
    response = do(client, attempt_id, action, body)
    assert (response.status_code, response.json()) == (404, GONE), action


def test_a_message_is_refused_before_it_is_saved_or_sent_to_the_tutor(client, tutor):
    calls, replies = tutor
    s = setup(client)
    attempt = ok(start(client, s["activity_id"]))
    replies.append(OPENING)
    before = answer(client, attempt["id"])
    delete_now(client, s)

    refused(client, attempt["id"], "send_message", {"text": "刪除後還想說"})
    assert len(calls) == 1
    after = read(client, attempt["id"])
    assert after["available_actions"] == []
    assert after["messages"] == before["messages"]


def test_every_action_is_refused_mid_confirmation(client, tutor):
    calls, replies = tutor
    s = setup(client)
    attempt = ok(start(client, s["activity_id"]))
    digest = to_confirming(client, attempt["id"], replies)["summary_digest"]
    asked = len(calls)
    delete_now(client, s)

    for action, body in (
        ("confirm_viewpoint", {"summary_digest": digest}),
        ("revise_viewpoint", None),
        ("talk_more", None),
        # Without its body too: the deletion is the reason, not the missing body.
        ("confirm_viewpoint", None),
    ):
        refused(client, attempt["id"], action, body)
    assert read(client, attempt["id"])["state"] == "confirming"
    assert len(calls) == asked


def test_talking_on_after_the_summary_is_refused(client, tutor):
    calls, _ = tutor
    s, attempt_id, _ = to_talking(client, tutor)
    before, asked = messages(attempt_id), len(calls)
    delete_now(client, s)

    refused(client, attempt_id, "talk_after_summary", {"text": "還想說"})
    assert messages(attempt_id) == before
    assert len(calls) == asked


def test_a_reply_already_on_its_way_still_lands(client, tutor):
    """The student's message was accepted before the deletion, as for an ended activity."""
    _, replies = tutor
    s = setup(client)
    attempt = ok(start(client, s["activity_id"]))
    with storage.transaction() as db:
        prepared = service.begin_action(
            db,
            db.get(Account, s["student"]["id"]),
            attempt["id"],
            "send_message",
            SendMessageBody(text="不能主動害人"),
            service.now(),
        )
    delete_now(client, s)
    replies.append(OPENING)
    view = asyncio.run(service.finish_action(prepared))
    assert [m["role"] for m in view["messages"]] == ["student", "tutor"]
    assert view["available_actions"] == []


def test_voice_neither_opens_nor_judges_nor_writes(client, tutor, voice_on):  # noqa: F811
    _, replies = tutor
    s = setup(client)
    attempt_id = ok(start(client, s["activity_id"]))["id"]
    replies.append(OPENING)
    said(attempt_id, "不能主動害人")
    replies.append(MET)
    step = said(attempt_id, "因為是我親手造成的")
    delete_now(client, s)
    at = service.now() + 1
    before = messages(attempt_id)
    with storage.transaction() as db:
        account = db.get(Account, s["student"]["id"])
        with pytest.raises(DomainError) as joined:
            vr.available(db, account, attempt_id, at)
        with pytest.raises(DomainError) as judging:
            voice_judge.prepare(db, account, attempt_id, summary={}, heard="", said="對", at=at)
    with pytest.raises(DomainError) as asked:
        answered(attempt_id, step, "嗯……", replies, model=judged("unclear", ""), at=at)
    assert {e.value.code for e in (joined, judging, asked)} == {"ACTIVITY_NOT_FOUND"}
    assert messages(attempt_id) == before


def test_the_next_spoken_sentence_ends_voice_and_says_why(client, tutor, voice_on):  # noqa: F811
    _, replies = tutor
    s, attempt_id, h, t = _begin_at_real_time(client)
    replies.append(OPENING)

    async def script():
        delete_now(client, s)
        t[0] = service.now() + 1
        await play(h, *student_says("不能主動害人"), *socrates_says(REPLY))

    asyncio.run(with_relay(h, script))
    assert h.json[-1] == {
        "type": "to_typing",
        "reason": "unavailable",
        "text": "這段對話已無法使用。",
    }
    assert messages(attempt_id) == []
