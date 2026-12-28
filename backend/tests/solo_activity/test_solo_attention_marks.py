"""需要留意 (#232): only the tutor's marks (危險傾向／惡意離題) count, never idle time.

The live progress names the marks per student, the transcript names the marked messages per
scenario, and the statistics carry the same marks. A reference for the teacher, not a score: no
student account ever receives a mark or a flag, and teachers of other courses are refused.
"""

import json

import pytest
from sqlalchemy import select

from app.modules.platform import storage
from app.modules.solo_activity import progress as solo_progress
from app.modules.solo_activity.repositories import SoloMessage
from tests.course_management.conftest import switch, user
from tests.course_management.test_courses_api import create_course
from tests.solo_activity.test_solo_analysis_api import analysis
from tests.solo_activity.test_solo_attempts_api import (
    SECOND,
    add_scenario,
    answer,
    do,
    join,
    ok,
    setup,
    start,
)
from tests.solo_activity.test_solo_final_confirmation import to_reflecting
from tests.solo_activity.test_solo_flags import turn
from tests.solo_activity.test_solo_guests import enrollment_id
from tests.solo_activity.test_solo_progress_api import progress, set_attempt, student_row
from tests.solo_activity.test_solo_roster_api import set_times

FLAG_WORDS = ("danger_tendency", "malicious_off_topic", "marks", "mark_message_ids", "flags")


def transcript(client, s, account):
    eid = enrollment_id(account["id"], s["course"]["id"])
    return client.get(f"/api/v2/solo/activities/{s['activity_id']}/students/{eid}/attempt")


def talk(client, s, replies, *turns):
    """The logged-in student answers once per tutor turn; returns the attempt and its view."""
    attempt = ok(start(client, s["activity_id"]))
    view = None
    for response in turns:
        replies.append(response)
        view = answer(client, attempt["id"], "我會拉桿")
    return attempt, view


def student_ids(view):
    return [m["id"] for m in view["messages"] if m["role"] == "student"]


def latest_message_time():
    with storage.transaction() as db:
        return max(db.scalars(select(SoloMessage.created_at)))


# ---- 需要留意 in the live progress ------------------------------------------------------


def test_marks_replace_idle_time(client, tutor, monkeypatch):
    _, replies = tutor
    s = setup(client)
    _, quiet = talk(client, s, replies, turn())
    join(client, s["course"], "marked")
    _, marked = talk(client, s, replies, turn(), turn(danger_tendency=1))
    join(client, s["course"], "malicious")
    _, malicious = talk(client, s, replies, turn(malicious_off_topic=1))

    switch(client, s["teacher"])
    # An hour idle used to be 需要留意 after 300 seconds; it no longer is.
    monkeypatch.setattr(solo_progress, "now", lambda: latest_message_time() + 3600)
    view = ok(progress(client, s["activity_id"]))
    idle = student_row(view, "student同學")
    assert (idle["attention"], idle["marks"], idle["mark_message_ids"]) == (False, [], [])

    row = student_row(view, "marked同學")
    assert row["attention"] is True
    assert row["marks"] == ["danger_tendency"]
    assert row["mark_message_ids"] == student_ids(marked)[1:]

    row = student_row(view, "malicious同學")
    assert row["attention"] is True
    assert row["marks"] == ["malicious_off_topic"]
    assert row["mark_message_ids"] == student_ids(malicious)
    assert view["summary"]["attention"] == 2
    # Only ids leave the progress view, never the words that were marked.
    assert "我會拉桿" not in json.dumps(view, ensure_ascii=False)
    assert quiet is not None


@pytest.mark.parametrize("state", ["completed", "ended"])
def test_a_mark_stays_once_the_student_is_done_or_the_activity_has_ended(client, tutor, state):
    _, replies = tutor
    s = setup(client)
    attempt, _ = talk(client, s, replies, turn(danger_tendency=1))
    if state == "completed":
        add_scenario(attempt["id"], SECOND)
        set_attempt(attempt["id"], "completed", 1)
    else:
        set_times(s["activity_id"], ends_at=latest_message_time() + 1)

    switch(client, s["teacher"])
    view = ok(progress(client, s["activity_id"]))
    (row,) = view["students"]
    assert row["attention"] is True and row["marks"] == ["danger_tendency"]
    assert view["summary"]["attention"] == 1


def test_a_message_carrying_both_marks_names_both_once(client, tutor):
    _, replies = tutor
    s = setup(client)
    _, view = talk(client, s, replies, turn(danger_tendency=1, malicious_off_topic=1))
    switch(client, s["teacher"])
    (row,) = ok(progress(client, s["activity_id"]))["students"]
    assert row["marks"] == ["danger_tendency", "malicious_off_topic"]
    assert row["mark_message_ids"] == student_ids(view)


# ---- the transcript names the marked messages per scenario ------------------------------


def test_the_transcript_names_each_scenarios_marked_messages(client, tutor):
    _, replies = tutor
    s = setup(client)
    attempt, view = talk(client, s, replies, turn(), turn(danger_tendency=1))
    _, marked = student_ids(view)
    add_scenario(attempt["id"], SECOND)
    with storage.transaction() as db:
        # A later scenario's message, marked as the tutor would have marked it.
        later = SoloMessage(
            attempt_id=attempt["id"],
            seq=99,
            scenario_index=1,
            role="student",
            text="第二個情境",
            flags={**turn()["flags"], "malicious_off_topic": 1},
        )
        db.add(later)
        db.flush()
        later_id = later.id
    set_attempt(attempt["id"], "in_dialogue", 1)

    switch(client, s["teacher"])
    seen = ok(transcript(client, s, s["student"]))["attempt"]
    assert [sc["marked_messages"] for sc in seen["scenarios"]] == [
        [{"message_id": marked, "marks": ["danger_tendency"]}],
        [{"message_id": later_id, "marks": ["malicious_off_topic"]}],
    ]
    # The same messages as the live page's mark_message_ids.
    (row,) = ok(progress(client, s["activity_id"]))["students"]
    assert row["mark_message_ids"] == [marked, later_id]

    # ``after`` trims the messages, never the marks.
    eid = enrollment_id(s["student"]["id"], s["course"]["id"])
    trimmed = ok(
        client.get(
            f"/api/v2/solo/activities/{s['activity_id']}/students/{eid}/attempt",
            params={"after": later_id},
        )
    )["attempt"]
    assert trimmed["messages"] == []
    assert trimmed["scenarios"][0]["marked_messages"] == seen["scenarios"][0]["marked_messages"]


def test_an_unmarked_transcript_has_no_marked_messages(client, tutor):
    _, replies = tutor
    s = setup(client)
    talk(client, s, replies, turn(off_topic=1, low_effort=1))
    switch(client, s["teacher"])
    seen = ok(transcript(client, s, s["student"]))["attempt"]
    assert seen["scenarios"][0]["marked_messages"] == []


# ---- the statistics carry the same marks and the confirmed final summary ----------------


def test_the_statistics_carry_the_marks(client, tutor):
    _, replies = tutor
    s = setup(client)
    _, view = talk(client, s, replies, turn(), turn(malicious_off_topic=1))
    join(client, s["course"], "calm")
    talk(client, s, replies, turn())

    switch(client, s["teacher"])
    students = {x["display_name"]: x for x in ok(analysis(client, s["activity_id"]))["students"]}
    assert students["student同學"]["marks"] == ["malicious_off_topic"]
    assert students["student同學"]["mark_message_ids"] == student_ids(view)[1:]
    assert (students["calm同學"]["marks"], students["calm同學"]["mark_message_ids"]) == ([], [])
    assert students["student同學"]["final_summary"] is None


def test_the_statistics_carry_the_confirmed_final_summary(client, tutor):
    s, attempt_id, view = to_reflecting(client, tutor)
    switch(client, s["teacher"])
    (row,) = ok(analysis(client, s["activity_id"]))["students"]
    # Still waiting for the student's 對／不太對: not theirs yet.
    assert row["final_summary"] is None

    switch(client, s["student"])
    ok(do(client, attempt_id, "submit_reflection", {"summary_digest": view["final_digest"]}))
    switch(client, s["teacher"])
    (row,) = ok(analysis(client, s["activity_id"]))["students"]
    assert row["final_status"] == "confirmed"
    assert row["final_summary"] == view["final_summary"]
    assert "normalized_text" not in json.dumps(row)


# ---- who never gets a mark ----------------------------------------------------------------


def test_the_student_never_receives_a_mark_or_a_flag(client, tutor):
    _, replies = tutor
    s = setup(client)
    attempt, view = talk(client, s, replies, turn(danger_tendency=1, malicious_off_topic=1))
    seen = [
        view,
        ok(client.get(f"/api/v2/solo/attempts/{attempt['id']}")),
        ok(client.get(f"/api/v2/solo/activities/{s['activity_id']}")),
    ]
    for body in seen:
        raw = json.dumps(body, ensure_ascii=False)
        for word in FLAG_WORDS:
            assert word not in raw, word

    # The teacher's three views are not found for the student, the same as a missing activity.
    for response in (
        progress(client, s["activity_id"]),
        analysis(client, s["activity_id"]),
        transcript(client, s, s["student"]),
    ):
        assert (response.status_code, response.json()) == (404, {"detail": "ACTIVITY_NOT_FOUND"})


def test_a_teacher_of_another_course_never_receives_a_mark(client, tutor):
    _, replies = tutor
    s = setup(client)
    talk(client, s, replies, turn(danger_tendency=1))
    user(client, "other", account_role="teacher")
    create_course(client)
    for response in (
        progress(client, s["activity_id"]),
        analysis(client, s["activity_id"]),
        transcript(client, s, s["student"]),
    ):
        assert (response.status_code, response.json()) == (404, {"detail": "ACTIVITY_NOT_FOUND"})

    # The owner does get them, so the refusals above are about who asks, not missing data.
    switch(client, s["teacher"])
    (row,) = ok(progress(client, s["activity_id"]))["students"]
    assert row["marks"] == ["danger_tendency"]
