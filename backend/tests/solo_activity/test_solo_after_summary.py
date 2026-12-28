"""O10／O12: 再聊聊 and talking on after the confirmed final summary.

- 再聊聊 on a scenario's summary (``talk_more``) goes back to the dialogue without counting as
  不太對: nothing turned down, no hint to pick, and the same hold before the next summary.
- 對，確認 on the final summary confirms it (``submit_reflection``); the attempt is then done
  (作答完成) and the student may talk on (``talk_after_summary``). Talking on never changes the
  confirmed summary or stance, is counted in no teacher's rate, but its marks (危險傾向／惡意離題)
  still reach the teacher. Once the activity has ended it stops like everything else.
- A student downloads their own conversation and summaries as Markdown; nobody else may.
"""

from datetime import datetime, timezone
import json

import pytest
from sqlalchemy import select

from app.modules.ai_providers.repositories import CallAudit
from app.modules.ai_providers.service import ProviderSchemaMismatch
from app.modules.identity_access.repositories import Account
from app.modules.platform import storage as storage
from app.modules.platform.errors import DomainError
from app.modules.solo_activity import attempt_machine as sm
from app.modules.solo_activity import progress as progress
from app.modules.solo_activity import service as service
from app.modules.solo_activity.repositories import SoloAttempt, SoloMessage
from app.modules.solo_activity.contracts import SendMessageBody
from tests.course_management.conftest import switch, user
from tests.course_management.test_activities_api import act
from tests.solo_activity.test_solo_attempts_api import (
    MET,
    NOT_MET,
    OPENING,
    answer,
    do,
    join,
    ok,
    setup,
    start,
)
from tests.solo_activity.test_solo_extension import EXTENSION, to_confirmed_view
from tests.solo_activity.test_solo_final_confirmation import (
    FINAL,
    reflecting,
    to_reflecting,
)
from tests.solo_activity.test_solo_state_table import confirming, turn

T0 = 1_000.0
FLAGS = {"off_topic": 0, "malicious_off_topic": 0, "danger_tendency": 0}
TALK = {"reply_text": "你說還想聊，最讓你放不下的是哪一點？", "flags": FLAGS, "guard": "on_topic"}
DANGER = {
    **TALK,
    "reply_text": "聽起來你現在很難受，請先去找老師或你信任的大人談談。",
    "flags": {**FLAGS, "danger_tendency": 1},
}


def talking() -> sm.AttemptState:
    a = reflecting()
    return sm.submit_reflection(a, a.final.digest or "")


def to_talking(client, tutor):
    """The only scenario confirmed, its final summary confirmed: the student may talk on."""
    s, attempt_id, view = to_reflecting(client, tutor)
    body = {"summary_digest": view["final_digest"]}
    return s, attempt_id, ok(do(client, attempt_id, "submit_reflection", body))


def talk(client, attempt_id, text="我還想聊聊"):
    return ok(do(client, attempt_id, "talk_after_summary", {"text": text}))


def row(attempt_id: str) -> SoloAttempt:
    with storage.transaction() as db:
        found = db.get(SoloAttempt, attempt_id)
        db.expunge(found)
        return found


# ---- 再聊聊 on a scenario's summary (talk_more) ----------------------------------------------


def test_talk_more_goes_back_to_the_dialogue_without_counting_as_不太對():
    a = confirming()
    again = sm.talk_more(a)
    current = again.current
    assert again.state == "in_dialogue"
    assert sm.actions_for(again, T0) == ["send_message"]
    assert (current.candidate_summary, current.summary_digest) == (None, None)
    # Nothing is recorded as turned down: no 不太對 time, no rejected summary, no hint to pick.
    assert (current.revising, current.rejected_summary, current.rejected_at) == (False, None, [])
    assert current.status == "in_progress"


def test_talk_more_holds_the_next_summary_like_不太對():
    a = sm.talk_more(confirming())
    with pytest.raises(DomainError) as error:
        sm.send_message(a, "我想補充", T0, revise_hint="reason")
    assert error.value.code == "SOLO_REVISE_HINT_INVALID"
    a, pending = sm.send_message(a, "我想補充", T0)
    held = sm.apply_tutor_turn(a, pending.key, turn())
    assert held is not None and held.state == "in_dialogue"
    a, pending = sm.send_message(held, "再補一句", T0)
    offered = sm.apply_tutor_turn(a, pending.key, turn())
    assert offered is not None and offered.state == "confirming"


def test_talk_more_is_offered_only_on_a_summary_with_messages_left():
    assert "talk_more" not in sm.actions_for(sm.talk_more(confirming()), T0)
    with pytest.raises(DomainError):
        sm.talk_more(sm.talk_more(confirming()))


def test_talk_more_over_the_api_records_no_不太對(client, tutor):
    _, replies = tutor
    s = setup(client)
    attempt = ok(start(client, s["activity_id"]))
    replies.append(OPENING)
    answer(client, attempt["id"])
    replies.append(MET)
    view = ok(do(client, attempt["id"], "send_message", {"text": "因為是我親手造成的"}))
    assert view["available_actions"] == ["confirm_viewpoint", "talk_more", "revise_viewpoint"]
    back = ok(do(client, attempt["id"], "talk_more"))
    assert (back["state"], back["revising"], back["rejected_summary"]) == (
        "in_dialogue",
        False,
        None,
    )
    assert back["available_actions"] == ["send_message"]
    assert row(attempt["id"]).progress[0]["rejected_at"] == []


# ---- the machine after the confirmed final summary ------------------------------------------


@pytest.mark.parametrize(
    ("state", "done"),
    [
        ("reflecting", False),
        ("awaiting_reflection_prompt", False),
        ("completed", True),
        ("talking_after_summary", True),
        ("awaiting_after_summary", True),
        ("after_summary_unavailable", True),
    ],
)
def test_作答完成_is_one_definition(state, done):
    assert sm.is_done(state) is done


def test_talking_on_waits_for_the_reply_and_keeps_the_summary():
    a = talking()
    waiting, pending = sm.talk_after_summary(a, T0)
    assert waiting.state == "awaiting_after_summary"
    assert sm.actions_for(waiting, T0 + 1) == []
    assert sm.actions_for(waiting, T0 + sm.STALE_SECONDS + 1) == ["retry"]
    answered = sm.apply_after_summary_reply(waiting, pending.key)
    assert answered is not None and answered.state == "talking_after_summary"
    # The confirmed summary and every scenario stay exactly as they were.
    assert (answered.final.summary, answered.final.status) == (a.final.summary, "confirmed")
    assert answered.progress == a.progress
    assert sm.apply_after_summary_reply(answered, pending.key) is None


def test_a_failed_reply_can_be_asked_for_again_under_a_new_key():
    waiting, pending = sm.talk_after_summary(talking(), T0)
    failed = sm.after_summary_failed(waiting, pending.key, "tutor_unavailable")
    assert failed is not None
    assert (failed.state, failed.notice) == ("after_summary_unavailable", "tutor_unavailable")
    assert sm.actions_for(failed, T0) == ["retry"]
    again, second = sm.retry(failed, T0)
    assert again.state == "awaiting_after_summary" and second.key != pending.key
    assert sm.apply_after_summary_reply(again, pending.key) is None


def test_talking_on_has_a_message_limit():
    a = talking()
    for _ in range(sm.AFTER_SUMMARY_LIMIT):
        assert not sm.after_summary_capped(a)
        a, pending = sm.talk_after_summary(a, T0)
        a = sm.apply_after_summary_reply(a, pending.key)
    assert a.state == "talking_after_summary"
    assert sm.after_summary_capped(a)
    assert sm.actions_for(a, T0) == []


@pytest.mark.parametrize("build", ["talking", "waiting", "failed"])
def test_an_ended_activity_stops_talking_on(build):
    a = talking()
    if build != "talking":
        a, pending = sm.talk_after_summary(a, T0)
        if build == "failed":
            a = sm.after_summary_failed(a, pending.key, "tutor_unavailable")
    assert sm.actions_for(a, T0 + sm.STALE_SECONDS + 1, activity_ended=True) == []


def test_finishing_without_a_summary_or_unconfirmed_still_ends_completed():
    """Only a confirmed summary opens talking on; the other ends stay completed and closed."""
    a = reflecting()
    a, _ = sm.continue_reflection(a, T0)
    a = sm.apply_final_summary(a, a.pending_key or "", {"final_position": "x"})
    ended, _ = sm.continue_reflection(a, T0)
    assert (ended.state, ended.final.status) == ("completed", "unconfirmed")
    assert sm.actions_for(ended, T0) == []


# ---- talking on over the API ------------------------------------------------------------------


def test_talking_on_stores_both_messages_marked_and_changes_nothing_confirmed(client, tutor):
    calls, replies = tutor
    s, attempt_id, done = to_talking(client, tutor)
    assert (done["state"], done["available_actions"]) == (
        "talking_after_summary",
        ["talk_after_summary"],
    )
    before = row(attempt_id)
    replies.append(TALK)
    view = talk(client, attempt_id, "我還是覺得很難選")
    assert (view["state"], view["available_actions"]) == (
        "talking_after_summary",
        ["talk_after_summary"],
    )
    student, tutor_reply = view["messages"][-2:]
    assert (student["role"], student["text"], student["after_summary"]) == (
        "student",
        "我還是覺得很難選",
        True,
    )
    assert (tutor_reply["role"], tutor_reply["text"], tutor_reply["after_summary"]) == (
        "tutor",
        TALK["reply_text"],
        True,
    )
    assert not any(m["after_summary"] for m in view["messages"][:-2])
    # The summary, its status and every scenario (stances included) are untouched.
    after = row(attempt_id)
    assert after.progress == before.progress
    assert {k: v for k, v in after.final.items() if k != "talks"} == {
        k: v for k, v in before.final.items() if k != "talks"
    }
    assert view["final_summary"] == done["final_summary"]
    assert view["final_status"] == "confirmed"
    # The call went to the after-summary tutor with the confirmed summary and the talk so far.
    context = json.loads(calls[-1]["messages"][1]["content"])
    assert context["final_summary"]["final_position"] == FINAL["final_position"]
    assert context["history"] == [{"role": "student", "text": "我還是覺得很難選"}]
    assert context["scenarios"] == [{"scenario": view["scenarios"][0]["text"]}]
    assert "student_messages" not in context


def test_talking_on_takes_no_hint_and_needs_text(client, tutor):
    _, attempt_id, _ = to_talking(client, tutor)
    hinted = do(client, attempt_id, "talk_after_summary", {"text": "x", "revise_hint": "stance"})
    assert hinted.status_code == 422
    assert do(client, attempt_id, "talk_after_summary").status_code == 422


def test_a_failed_reply_keeps_the_message_and_retry_answers_it(client, tutor):
    _, replies = tutor
    _, attempt_id, _ = to_talking(client, tutor)
    replies.append(RuntimeError("provider down"))
    failed = talk(client, attempt_id)
    assert (failed["state"], failed["notice"], failed["available_actions"]) == (
        "after_summary_unavailable",
        "tutor_unavailable",
        ["retry"],
    )
    assert failed["messages"][-1]["text"] == "我還想聊聊"
    replies.append(TALK)
    again = ok(do(client, attempt_id, "retry"))
    assert again["state"] == "talking_after_summary"
    assert [m["role"] for m in again["messages"][-2:]] == ["student", "tutor"]


def broken_format(*fields):
    failure = ProviderSchemaMismatch(list(fields))
    failure.audit = {"token_usage": {"total_tokens": 7}}
    return failure


def format_audits(endpoint):
    with storage.transaction() as db:
        metas = [row.metadata_json for row in db.scalars(select(CallAudit).order_by(CallAudit.id))]
    return [m for m in metas if m["endpoint"] == endpoint]


def test_a_reply_in_a_broken_format_is_asked_for_again_and_the_student_never_knows(client, tutor):
    calls, replies = tutor
    _, attempt_id, _ = to_talking(client, tutor)
    before = len(calls)
    replies.extend([broken_format(("guard", "missing")), TALK])
    view = talk(client, attempt_id, "這句話不可以進紀錄")
    assert (view["state"], view["notice"]) == ("talking_after_summary", None)
    assert view["messages"][-1]["text"] == TALK["reply_text"]
    assert len(calls) == before + 2
    (audit,) = format_audits("solo.after_summary")
    assert audit["state"] == "READY"
    assert audit["format_errors"] == [{"try": 1, "path": "guard", "rule": "missing"}]
    assert "這句話不可以進紀錄" not in json.dumps(audit, ensure_ascii=False)


def test_a_reply_in_a_broken_format_twice_can_be_retried_and_says_why_in_the_audit(client, tutor):
    calls, replies = tutor
    _, attempt_id, _ = to_talking(client, tutor)
    before = len(calls)
    replies.extend([broken_format(("guard", "missing")), broken_format(("", "json_invalid"))])
    failed = talk(client, attempt_id, "這句話不可以進紀錄")
    assert (failed["state"], failed["available_actions"]) == (
        "after_summary_unavailable",
        ["retry"],
    )
    assert failed["messages"][-1]["text"] == "這句話不可以進紀錄"
    assert len(calls) == before + 2  # never a third
    (audit,) = format_audits("solo.after_summary")
    assert (audit["state"], audit["reason_code"]) == ("FAILED", "PROVIDER_SCHEMA_MISMATCH")
    assert audit["format_errors"] == [
        {"try": 1, "path": "guard", "rule": "missing"},
        {"try": 2, "path": "", "rule": "json_invalid"},
    ]
    assert "這句話不可以進紀錄" not in json.dumps(audit, ensure_ascii=False)


def test_a_reply_lost_with_the_process_is_recovered_by_retry(client, tutor, monkeypatch):
    """The server stopped after storing the message (Tx1) and before the reply: once the wait is
    stale the backend offers retry, and retry answers the same stored message."""
    _, replies = tutor
    s, attempt_id, _ = to_talking(client, tutor)
    at = service.now()
    with storage.transaction() as db:
        account = db.get(Account, s["student"]["id"])
        service.begin_action(
            db,
            account,
            attempt_id,
            "talk_after_summary",
            SendMessageBody(text="我還想聊聊"),
            at,
        )
    # finish_action never runs: the process is gone.
    waiting = ok(client.get(f"/api/v2/solo/attempts/{attempt_id}"))
    assert (waiting["state"], waiting["available_actions"]) == ("awaiting_after_summary", [])
    assert waiting["messages"][-1]["text"] == "我還想聊聊"
    monkeypatch.setattr(service, "now", lambda: at + sm.STALE_SECONDS + 1)
    stale = ok(client.get(f"/api/v2/solo/attempts/{attempt_id}"))
    assert (stale["state"], stale["available_actions"]) == ("awaiting_after_summary", ["retry"])
    replies.append(TALK)
    again = ok(do(client, attempt_id, "retry"))
    assert (again["state"], again["available_actions"]) == (
        "talking_after_summary",
        ["talk_after_summary"],
    )
    student, reply = again["messages"][-2:]
    assert (student["text"], reply["text"]) == ("我還想聊聊", TALK["reply_text"])
    said = [m for m in again["messages"] if m["after_summary"] and m["role"] == "student"]
    assert len(said) == 1


def test_the_attempt_counts_as_done_while_talking_on(client, tutor):
    _, replies = tutor
    s, attempt_id, _ = to_talking(client, tutor)
    replies.append(TALK)
    talk(client, attempt_id)
    brief = ok(client.get(f"/api/v2/solo/activities/{s['activity_id']}"))["attempt"]
    assert brief["review_status"] == "completed"
    switch(client, s["teacher"])
    progress = ok(client.get(f"/api/v2/solo/activities/{s['activity_id']}/progress"))
    (student,) = progress["students"]
    assert (student["overall"], student["review_status"], student["final_status"]) == (
        "done",
        "completed",
        "confirmed",
    )
    assert progress["summary"]["done"] == 1
    stats = ok(client.get(f"/api/v2/solo/activities/{s['activity_id']}/analysis"))
    assert stats["summary"]["done"] == 1
    roster = ok(client.get(f"/api/v2/solo/courses/{s['course']['id']}/students"))
    assert roster["students"][0]["completed_activities"] == 1
    with storage.transaction() as db:
        (entry,) = service.final_summaries(db, s["activity_id"])
    assert entry["status"] == "confirmed"


def test_talking_on_counts_in_no_rate_but_its_marks_reach_the_teacher(client, tutor):
    _, replies = tutor
    s, attempt_id, _ = to_talking(client, tutor)
    switch(client, s["teacher"])
    before = ok(client.get(f"/api/v2/solo/activities/{s['activity_id']}/progress"))["students"][0]
    switch(client, s["student"])
    replies.append(DANGER)
    view = talk(client, attempt_id, "其實我最近一直不想活了")
    message_id = view["messages"][-2]["id"]
    with storage.transaction() as db:
        kept = db.get(SoloMessage, message_id)
        assert kept.flags == DANGER["flags"]
        assert kept.meta == {"after_summary": True}
    switch(client, s["teacher"])
    after = ok(client.get(f"/api/v2/solo/activities/{s['activity_id']}/progress"))["students"][0]
    # Every rate and its denominator stay as they were before talking on.
    assert after["metrics"] == before["metrics"]
    assert after["marks"] == ["danger_tendency"]
    assert after["mark_message_ids"] == [*before["mark_message_ids"], message_id]


def test_a_mark_on_talking_on_shows_in_progress_and_the_transcript_but_no_rate(client, tutor):
    """The same message after the confirmed summary: marked in progress, in the analysis page and
    in the teacher's transcript (marked_messages), yet counted in no rate or denominator."""
    _, replies = tutor
    s, attempt_id, _ = to_talking(client, tutor)
    switch(client, s["teacher"])
    base = f"/api/v2/solo/activities/{s['activity_id']}"
    before = ok(client.get(f"{base}/progress"))["students"][0]
    switch(client, s["student"])
    replies.append(DANGER)
    message_id = talk(client, attempt_id, "其實我最近一直不想活了")["messages"][-2]["id"]
    switch(client, s["teacher"])
    after = ok(client.get(f"{base}/progress"))["students"][0]
    assert after["metrics"] == before["metrics"]
    assert (after["marks"], after["attention"]) == (["danger_tendency"], True)
    assert message_id in after["mark_message_ids"]
    (studied,) = ok(client.get(f"{base}/analysis"))["students"]
    assert message_id in studied["mark_message_ids"]
    transcript = ok(client.get(f"{base}/students/{after['enrollment_id']}/attempt"))["attempt"]
    marked = [m for sc in transcript["scenarios"] for m in sc["marked_messages"]]
    assert {"message_id": message_id, "marks": ["danger_tendency"]} in marked


@pytest.mark.parametrize(
    ("meta", "counted", "shown"),
    [
        (None, True, True),
        ({"after_summary": True}, False, True),
        ({"final_feedback": True}, False, False),
        ({"voice_confirmation": {"decision": "confirm"}}, False, False),
        ({"voice_confirmation": {"decision": "not_confirmed"}}, True, True),
    ],
)
def test_counting_in_the_analysis_and_showing_marks_are_two_rules(meta, counted, shown):
    """Talking on is left out of every rate's denominator, but its marks are still shown: anyone
    who picks marked messages (the teacher's transcript included) asks shows_marks, not whether
    the message counts."""
    assert progress._dialogue_answer(meta) is counted
    assert progress.shows_marks(meta) is shown


def test_the_teacher_reads_the_talk_marked_after_the_summary(client, tutor):
    _, replies = tutor
    s, attempt_id, _ = to_talking(client, tutor)
    replies.append(TALK)
    talk(client, attempt_id)
    switch(client, s["teacher"])
    progress = ok(client.get(f"/api/v2/solo/activities/{s['activity_id']}/progress"))
    eid = progress["students"][0]["enrollment_id"]
    view = ok(client.get(f"/api/v2/solo/activities/{s['activity_id']}/students/{eid}/attempt"))
    marked = [m["after_summary"] for m in view["attempt"]["messages"]]
    assert marked[-2:] == [True, True] and not any(marked[:-2])
    assert view["attempt"]["final_status"] == "confirmed"


def test_ending_the_activity_stops_talking_on(client, tutor):
    _, replies = tutor
    s, attempt_id, _ = to_talking(client, tutor)
    switch(client, s["teacher"])
    assert act(client, s["activity_id"], "end_now").status_code == 200
    switch(client, s["student"])
    view = ok(client.get(f"/api/v2/solo/attempts/{attempt_id}"))
    assert (view["state"], view["available_actions"]) == ("talking_after_summary", [])
    refused = do(client, attempt_id, "talk_after_summary", {"text": "還想說"})
    assert (refused.status_code, refused.json()) == (409, {"detail": "ACTIVITY_ENDED"})
    with storage.transaction() as db:
        said = db.scalars(select(SoloMessage.text).where(SoloMessage.attempt_id == attempt_id))
        assert "還想說" not in list(said)


def test_only_the_limit_reads_as_capped_not_an_ended_activity(client, tutor, monkeypatch):
    # No action is offered in either case, so the student's page needs to be told which it is.
    _, replies = tutor
    s, attempt_id, done = to_talking(client, tutor)
    assert done["after_summary_capped"] is False
    replies.append(TALK)
    assert talk(client, attempt_id, "還想說")["after_summary_capped"] is False
    switch(client, s["teacher"])
    assert act(client, s["activity_id"], "end_now").status_code == 200
    switch(client, s["student"])
    view = ok(client.get(f"/api/v2/solo/attempts/{attempt_id}"))
    assert (view["available_actions"], view["after_summary_capped"]) == ([], False)
    # Out of messages stays true once the activity has ended too.
    monkeypatch.setattr(sm, "AFTER_SUMMARY_LIMIT", 1)
    view = ok(client.get(f"/api/v2/solo/attempts/{attempt_id}"))
    assert (view["available_actions"], view["after_summary_capped"]) == ([], True)


# ---- downloading one's own conversation -----------------------------------------------------


def download(client, attempt_id, **params):
    return client.get(f"/api/v2/solo/attempts/{attempt_id}/export", params=params)


def test_the_student_downloads_their_conversation_and_summaries(client, tutor):
    _, replies = tutor
    s, attempt_id, _ = to_talking(client, tutor)
    replies.append(TALK)
    talk(client, attempt_id, "我還是覺得很難選")
    body = ok(download(client, attempt_id))
    text = body["markdown"]
    assert body["filename"].endswith(".md") and "電車難題" in body["filename"]
    assert text.startswith("# 電車難題\n")
    for expected in (
        "## 情境 1",
        "> 一輛失控的電車正駛向五名工人。",
        "> 不能主動害人",
        "> 因為是我親手造成的",
        "**我確認的想法**",
        "## 我的思路統整（已確認）",
        FINAL["final_position"],
        FINAL["open_question"],
        "我說過：「不能主動害人」",
        "## 統整之後再聊聊",
        "> 我還是覺得很難選",
        TALK["reply_text"],
    ):
        assert expected in text, expected
    # Only what the student's own page shows: never the system's comparison text or flags.
    assert FINAL["normalized_text"] not in text
    assert "danger_tendency" not in text and "off_topic" not in text
    # The talk after the summary comes after it, not inside the scenario.
    assert text.index("## 我的思路統整") < text.index("> 我還是覺得很難選")


def test_the_file_is_dated_by_the_students_own_clock(client, tutor, monkeypatch):
    _, attempt_id, _ = to_talking(client, tutor)
    at = datetime(2026, 12, 27, 22, 30, tzinfo=timezone.utc).timestamp()
    monkeypatch.setattr(service, "now", lambda: at)

    def dated(**params):
        body = ok(download(client, attempt_id, **params))
        return body["filename"][-13:-3], body["markdown"].splitlines()[4]

    assert dated(utc_offset=480) == ("2026-12-28", "下載時間：2026-12-28 06:30")
    assert dated(utc_offset=-300) == ("2026-12-27", "下載時間：2026-12-27 17:30")
    # A page opened before this was asked for sends nothing: UTC, and it says so.
    assert dated() == ("2026-12-27", "下載時間：2026-12-27 22:30 UTC")
    assert download(client, attempt_id, utc_offset=9999).status_code == 422


def test_the_file_opens_each_later_scenario_as_the_page_does(client, tutor):
    """Socrates' opening (lead) is no stored message: the file still has it, before the student's
    first answer to that scenario, as the dialogue page shows it."""
    _, replies = tutor
    _, attempt_id, _ = to_confirmed_view(client, replies, EXTENSION)
    replies.append(NOT_MET)
    answer(client, attempt_id, "朋友也一樣，我不會主動害人")
    text = ok(download(client, attempt_id))["markdown"]
    second = text.index("## 情境 2")
    opening = text.index(f"**蘇格拉底**\n\n> {EXTENSION['lead']}")
    assert second < text.index(f"> {EXTENSION['scenario']}") < opening
    assert opening < text.index("> 朋友也一樣，我不會主動害人")
    # The first scenario has no opening of its own: it starts with the student's answer.
    first = text[:second]
    assert first.index("**我**") < first.index("**蘇格拉底**")


def test_a_scenario_without_a_written_opening_gets_the_fixed_one(client, tutor):
    _, replies = tutor
    _, attempt_id, _ = to_confirmed_view(client, replies, EXTENSION)
    with storage.transaction() as db:
        found = db.get(SoloAttempt, attempt_id)
        found.progress = [{k: v for k, v in e.items() if k != "lead"} for e in found.progress]
    text = ok(download(client, attempt_id))["markdown"]
    change = EXTENSION["change"]
    assert (
        f"> 這個情境改了：{change['condition']}（{change['before']} → {change['after']}）\n"
        "> 換一個情境。先別急著想理由，你的第一個直覺是什麼？"
    ) in text
    assert text.index("## 情境 2") < text.index("> 換一個情境。")


def test_the_file_is_written_in_the_students_language(client, tutor):
    _, attempt_id, _ = to_talking(client, tutor)
    with storage.transaction() as db:
        db.get(Account, row(attempt_id).account_id).locale = "en"
    text = ok(download(client, attempt_id))["markdown"]
    assert "## Scenario 1" in text and "## My line of thought (Confirmed)" in text
    assert "- Position: 不拉桿" in text


def test_a_download_is_offered_before_the_summary_too(client, tutor):
    _, replies = tutor
    s = setup(client)
    attempt = ok(start(client, s["activity_id"]))
    replies.append(NOT_MET)
    answer(client, attempt["id"])
    text = ok(download(client, attempt["id"]))["markdown"]
    assert "> 不能主動害人" in text and "我的思路統整" not in text


def test_nobody_else_may_download_it(client, tutor):
    s, attempt_id, _ = to_talking(client, tutor)
    switch(client, s["teacher"])
    assert (download(client, attempt_id).status_code, download(client, attempt_id).json()) == (
        404,
        {"detail": "SOLO_ATTEMPT_NOT_FOUND"},
    )
    join(client, s["course"], "classmate")
    assert download(client, attempt_id).status_code == 404
    user(client, "stranger")
    assert download(client, attempt_id).status_code == 404
    client.cookies.clear()
    assert download(client, attempt_id).status_code in (401, 404)
    assert download(client, "missing").status_code in (401, 404)
