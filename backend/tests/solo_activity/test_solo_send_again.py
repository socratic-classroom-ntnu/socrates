"""A page whose answer was lost sends the same message again: it is stored and answered once."""

import time

from app.modules.platform import storage as storage
from app.modules.solo_activity.repositories import SoloAttempt, SoloMessage
from tests.course_management.conftest import switch
from tests.course_management.test_activities_api import act, create_activity
from tests.solo_activity.test_solo_attempts_api import NOT_MET, OPENING, do, ok, setup, start


def said(view):
    return [m["text"] for m in view["messages"] if m["role"] == "student"]


def test_the_same_send_is_stored_and_answered_once(client, tutor):
    calls, replies = tutor
    s = setup(client)
    attempt = ok(start(client, s["activity_id"]))
    replies.append(OPENING)
    body = {"text": "對", "send_id": "send-1"}
    first = ok(do(client, attempt["id"], "send_message", body))
    again = ok(do(client, attempt["id"], "send_message", body))
    assert said(again) == ["對"]
    assert again["messages"] == first["messages"]
    assert len(calls) == 1


def test_the_same_words_under_another_id_or_none_are_another_message(client, tutor):
    _, replies = tutor
    s = setup(client)
    attempt = ok(start(client, s["activity_id"]))
    replies.extend([OPENING, NOT_MET, NOT_MET])
    ok(do(client, attempt["id"], "send_message", {"text": "對", "send_id": "send-1"}))
    ok(do(client, attempt["id"], "send_message", {"text": "對", "send_id": "send-2"}))
    view = ok(do(client, attempt["id"], "send_message", {"text": "對"}))
    assert said(view) == ["對", "對", "對"]


def test_sent_again_while_the_reply_is_awaited_shows_it_stored(client, tutor):
    _, replies = tutor
    s = setup(client)
    attempt = ok(start(client, s["activity_id"]))
    replies.append(OPENING)
    ok(do(client, attempt["id"], "send_message", {"text": "對", "send_id": "send-1"}))
    # As the first request leaves it until the tutor has answered.
    with storage.transaction() as db:
        row = db.get(SoloAttempt, attempt["id"])
        row.state, row.pending_key, row.pending_since = "awaiting_tutor", "k", time.time()
        db.query(SoloMessage).filter_by(attempt_id=row.id, role="tutor").delete()
    view = ok(do(client, attempt["id"], "send_message", {"text": "對", "send_id": "send-1"}))
    assert view["state"] == "awaiting_tutor"
    assert said(view) == ["對"]


def test_the_activity_says_when_it_opens(client, tutor):
    s = setup(client)
    switch(client, s["teacher"])
    opens = time.time() + 600
    later = create_activity(client, s["course"]["id"], starts_at=opens, ends_at=opens + 3600)
    assert act(client, later["id"], "publish").status_code == 200
    switch(client, s["student"])
    view = ok(client.get(f"/api/v2/solo/activities/{later['id']}"))
    assert (view["status"], view["starts_at"]) == ("scheduled", opens)
