"""「我的練習」 starts with the topic's stances and reasons, and shows the student none of it."""

import json

import pytest

from app.modules.course_management import practice
from app.modules.course_management.repositories import Activity, ActivityRevision
from app.modules.platform import storage
from tests.solo_activity.test_practice_api import start
from tests.solo_activity.test_solo_attempts_api import NOT_MET, do

LOCALES = ["zh-Hant", "zh-Hans", "en", "es"]


def content_of(activity_id):
    with storage.transaction() as db:
        activity = db.get(Activity, activity_id)
        return db.get(ActivityRevision, activity.current_revision_id).content


@pytest.mark.parametrize("locale", LOCALES)
def test_a_new_practice_holds_the_topics_stances_in_its_language(client, student, at, locale):
    assert client.put("/api/v2/account/locale", json={"locale": locale}).status_code == 200
    started = start(client, "llm-school").json()
    content = content_of(started["activity_id"])
    expected = practice.bank_expansion(practice.bank_item("llm-school"), locale)
    assert content["stance_space"] == [s.model_dump() for s in expected.stances]
    assert content["reason_space"][:-1] == [r.model_dump() for r in expected.reasons]
    assert content["reason_space"][-1]["id"] == "other"
    assert content["tutor_goal"] == expected.tutor_goal
    view = client.get(f"/api/v2/solo/attempts/{started['attempt_id']}").text
    for entry in [*expected.stances, *expected.reasons]:
        assert entry.description not in view


def test_the_tutor_and_the_placing_read_the_same_list(client, student, at, tutor):
    calls, replies = tutor
    started = start(client).json()
    replies.append({**NOT_MET, "observations": {**NOT_MET["observations"], "has_position": True}})
    replies.append({"stance_id": "s1", "confidence": "high", "rationale": "說了會拉"})
    sent = do(client, started["attempt_id"], "send_message", {"text": "我會拉下拉桿，救五個人。"})
    assert sent.status_code == 200, sent.text
    content = content_of(started["activity_id"])
    tutoring, placing = (json.loads(call["messages"][1]["content"]) for call in calls)
    assert tutoring["reason_options"] == content["reason_space"]
    assert tutoring["tutor_goal"] == content["tutor_goal"]
    assert placing["stances"] == content["stance_space"]
    assert "拉下拉桿" in {s["label"].removeprefix("會") for s in placing["stances"]}
    assert "stance_id" not in sent.text
    assert content["stance_space"][0]["description"] not in sent.text


def test_a_practice_opened_before_keeps_what_it_had(client, student, at):
    started = start(client).json()
    with storage.transaction() as db:
        activity = db.get(Activity, started["activity_id"])
        activity.expansion = None
        revision = db.get(ActivityRevision, activity.current_revision_id)
        revision.content = {k: v for k, v in revision.content.items() if k != "stance_space"}
        before = revision.content
    again = start(client).json()
    assert again["activity_id"] == started["activity_id"]
    assert content_of(started["activity_id"]) == before
