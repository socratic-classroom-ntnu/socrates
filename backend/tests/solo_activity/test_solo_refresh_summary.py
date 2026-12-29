"""/api/v2/solo 整理我的想法: the scenario's summary card again, asked for after talking on."""

import json

import pytest

from app.modules.platform import storage as storage
from app.modules.solo_activity.repositories import SoloAttempt
from tests.course_management.conftest import switch
from tests.course_management.test_activities_api import act
from tests.solo_activity.test_solo_attempts_api import (
    MET,
    NOT_MET,
    confirm,
    do,
    ok,
    setup,
    start,
    to_confirming,
)

SAID = "如果那一個人是我的家人，我更不會拉"
LATEST = {
    **NOT_MET,
    "summary": {
        **MET["summary"],
        "current_position": "還是不拉桿",
        "reason_summary": "是家人的話更不能主動傷害",
        "sources": [{"message_ref": "m3", "quote": "我更不會拉"}],
    },
}


def read(client, attempt_id):
    return ok(client.get(f"/api/v2/solo/attempts/{attempt_id}"))


def talked_on(client, replies, leave="talk_more", reply=LATEST):
    s = setup(client)
    attempt_id = ok(start(client, s["activity_id"]))["id"]
    to_confirming(client, attempt_id, replies)
    back = ok(do(client, attempt_id, leave))
    assert back["available_actions"] == ["send_message"]
    replies.append(reply)
    view = ok(do(client, attempt_id, "send_message", {"text": SAID}))
    assert view["state"] == "in_dialogue"
    return s, attempt_id, view


@pytest.mark.parametrize("leave", ["talk_more", "revise_viewpoint"])
def test_the_card_comes_back_with_the_latest_summary_and_no_model_call(client, tutor, leave):
    calls, replies = tutor
    _, attempt_id, view = talked_on(client, replies, leave)
    assert view["available_actions"] == ["send_message", "refresh_summary"]
    # The draft itself stays on the server.
    assert LATEST["summary"]["reason_summary"] not in json.dumps(view, ensure_ascii=False)
    asked = len(calls)

    card = ok(do(client, attempt_id, "refresh_summary"))

    assert len(calls) == asked
    assert card["state"] == "confirming"
    assert card["candidate_summary"]["reason_summary"] == "是家人的話更不能主動傷害"
    said = [m for m in card["messages"] if m["text"] == SAID][0]
    source = card["candidate_summary"]["sources"][0]
    assert (source["message_id"], source["quote"]) == (said["id"], "我更不會拉")
    assert card["messages"] == view["messages"]
    assert read(client, attempt_id) == card

    again = do(client, attempt_id, "refresh_summary")
    assert (again.status_code, again.json()) == (409, {"detail": "SOLO_ACTION_UNAVAILABLE"})
    stale = do(client, attempt_id, "confirm_viewpoint", {"summary_digest": "0" * 32})
    assert stale.json() == {"detail": "SOLO_SUMMARY_STALE"}
    done = confirm(client, attempt_id, card)
    assert done["scenarios"][0]["status"] == "goal_met"
    assert done["scenarios"][0]["confirmed_summary"] == card["candidate_summary"]


def test_a_message_showing_danger_offers_no_card(client, tutor):
    _, replies = tutor
    danger = {**LATEST, "flags": {**LATEST["flags"], "danger_tendency": 1}}
    _, attempt_id, view = talked_on(client, replies, reply=danger)
    assert view["available_actions"] == ["send_message"]
    assert do(client, attempt_id, "refresh_summary").status_code == 409


def test_an_ended_activity_refuses_the_card(client, tutor):
    _, replies = tutor
    s, attempt_id, _ = talked_on(client, replies)
    switch(client, s["teacher"])
    ok(act(client, s["activity_id"], "end_now"))
    switch(client, s["student"])
    assert read(client, attempt_id)["available_actions"] == []
    refused = do(client, attempt_id, "refresh_summary")
    assert (refused.status_code, refused.json()) == (409, {"detail": "ACTIVITY_ENDED"})


def test_an_attempt_stored_before_drafts_were_kept_still_reads(client, tutor):
    _, replies = tutor
    _, attempt_id, _ = talked_on(client, replies)
    with storage.transaction() as db:
        row = db.get(SoloAttempt, attempt_id)
        new = ("card_shown", "summary_draft")
        row.progress = [{k: v for k, v in e.items() if k not in new} for e in row.progress]
    assert read(client, attempt_id)["available_actions"] == ["send_message"]
