"""O5: after a confirmed scenario the sequence is extended with a scenario written for this student.

The first scenario is the teacher's text; every later one comes from ``scenario_extension`` and is
stored the moment it is written, so a refresh, a retry or a second click never gives another one.
When it cannot be written the student goes to the review: nobody waits for a scenario that is
not coming.
"""

import asyncio
import json
import time

import pytest
from sqlalchemy import select

from app.modules.ai_providers.service import ProviderSchemaMismatch
from app.modules.identity_access.repositories import Account
from app.modules.llm_runtime import iron_rules
from app.modules.platform import storage as storage
from app.modules.platform.errors import DomainError
from app.modules.solo_activity import attempt_machine as sm
from app.modules.solo_activity import service as service
from app.modules.solo_activity.contracts import ConfirmViewpointBody
from app.modules.solo_activity.repositories import SoloAttempt, SoloMessage
from tests.course_management.conftest import switch
from tests.solo_activity.test_solo_attempts_api import (
    MET,
    NOT_MET,
    SCENARIO,
    answer,
    confirm,
    do,
    join,
    ok,
    setup,
    start,
)
from tests.solo_activity.test_solo_conclude import confirm_current
from tests.solo_activity.test_solo_state_table import T0, fresh

EXTENSION = {
    "scenario": "一輛失控的電車正駛向五名工人。你站在拉桿旁：拉下它，電車會轉向另一條軌道，那裡有你的朋友。",
    "change": {"condition": "另一條軌道上的人", "before": "一名陌生工人", "after": "你的朋友"},
    "sources": [{"message_ref": "m1", "quote": "不能主動害人"}],
    "lead": "你剛剛說不能主動害人。這次另一條軌道上是你的朋友。先別想理由，你的直覺是什麼？",
}


def extension_calls(calls):
    """The provider calls that wrote a scenario: they alone carry earlier_scenarios."""
    contexts = (json.loads(call["messages"][1]["content"]) for call in calls)
    return [context for context in contexts if "earlier_scenarios" in context]


def to_confirmed_view(client, replies, extension, *, text="不能主動害人", quoted=MET):
    """The first scenario answered, talked through and confirmed; ``extension`` is the next reply.
    ``quoted`` is the tutor reply that settles the view."""
    s = setup(client)
    attempt = ok(start(client, s["activity_id"]))
    replies.append(NOT_MET)
    answer(client, attempt["id"], text)
    replies.append(quoted)
    view = ok(do(client, attempt["id"], "send_message", {"text": "因為是我親手造成的"}))
    assert view["state"] == "confirming"
    replies.extend(extension if isinstance(extension, list) else [extension])
    return s, attempt["id"], confirm(client, attempt["id"], view)


# ---- the machine ---------------------------------------------------------------------------


def test_after_the_only_scenario_the_rule_still_wants_more():
    a = confirm_current(fresh(1))
    assert a.state == "reviewing"
    assert sm.wants_extension(a)


def test_a_next_scenario_that_exists_needs_no_extension():
    a = confirm_current(fresh(2))
    assert a.state == "between_scenarios"
    assert not sm.wants_extension(a)


def test_once_the_rule_concludes_nothing_more_is_written():
    a = confirm_current(sm.next_scenario(confirm_current(fresh(2))))
    assert a.state == "reviewing"
    assert not sm.wants_extension(a)


def test_a_shift_in_the_latest_scenario_asks_for_one_more():
    a = sm.next_scenario(confirm_current(fresh(2)))
    a = confirm_current(a, shifted=True)
    assert a.state == "reviewing" and sm.wants_extension(a)


def test_an_extension_is_appended_after_the_last_scenario_and_kept_with_its_basis():
    a = confirm_current(fresh(1))
    change = {"condition": "那名工人", "before": "陌生人", "after": "你的朋友"}
    sources = [{"message_id": "m-1", "quote": "不能主動害人", "start": 0, "end": 6}]
    made_by = {"provider": "openrouter", "model": "tutor-model"}
    lead = "你剛剛說不能主動害人。這次那名工人是你的朋友。先別想理由，你的直覺是什麼？"
    a = sm.extend(a, "s2", "新的情境", change, sources, made_by, lead=lead)

    # No stop between scenarios: the student is in the new one, answering, right away.
    assert (a.state, a.scenario_index, a.current.text) == ("answering", 1, "新的情境")
    assert a.scenario_count == 2
    assert sm.actions_for(a, T0) == ["send_message"]
    assert a.progress[0].status == "goal_met"
    added = a.progress[1]
    assert (added.scenario_id, added.text, added.change, added.lead) == (
        "s2",
        "新的情境",
        change,
        lead,
    )
    assert (added.sources, added.generated_by) == (sources, made_by)


def test_an_extension_without_an_opening_has_none():
    a = sm.extend(confirm_current(fresh(1)), "s2", "新的情境", {}, [], {})
    assert (a.state, a.scenario_index, a.current.lead) == ("answering", 1, None)


@pytest.mark.parametrize("build", [lambda: fresh(1), lambda: confirm_current(fresh(2))])
def test_extending_when_none_is_wanted_is_refused(build):
    with pytest.raises(DomainError) as error:
        sm.extend(build(), "s2", "新的情境", {}, [], {})
    assert (error.value.code, error.value.status) == ("SOLO_ACTION_UNAVAILABLE", 409)


# ---- over HTTP -----------------------------------------------------------------------------


def test_confirming_writes_the_next_scenario_from_this_students_own_words(client, tutor):
    calls, replies = tutor
    _, attempt_id, view = to_confirmed_view(client, replies, EXTENSION)

    # No stop and no button between scenarios: the student is in the new one already.
    assert (view["state"], view["scenario_index"]) == ("answering", 1)
    assert view["available_actions"] == ["send_message"]
    assert [x["index"] for x in view["scenarios"]] == [0, 1]

    (context,) = extension_calls(calls)
    assert context["scenario"] == SCENARIO
    assert context["earlier_scenarios"] == []
    assert context["confirmed"]["current_position"] == MET["summary"]["current_position"]
    assert [m["text"] for m in context["student_messages"]] == [
        "不能主動害人",
        "因為是我親手造成的",
    ]
    assert [m["ref"] for m in context["student_messages"]] == ["m1", "m2"]
    assert context["output_locale"]
    # What Socrates already asked, so that the new scenario does not pose it again.
    assert [m["role"] for m in context["dialogue"]] == ["student", "tutor", "student", "tutor"]
    assert context["dialogue"][0]["text"] == "不能主動害人"

    second = view["scenarios"][1]
    assert second["text"] == EXTENSION["scenario"]
    assert second["change"] == EXTENSION["change"]
    assert second["lead"] == EXTENSION["lead"]
    assert view["scenarios"][0]["change"] is None
    assert view["scenarios"][0]["lead"] is None


def test_the_tutor_knows_what_earlier_scenarios_already_asked(client, tutor):
    """From the second scenario on it reads the earlier dialogue; quotes stay this scenario's."""
    calls, replies = tutor
    _, attempt_id, _ = to_confirmed_view(client, replies, EXTENSION)
    replies.append(NOT_MET)
    ok(do(client, attempt_id, "send_message", {"text": "我還是不會動手"}))
    contexts = [json.loads(call["messages"][1]["content"]) for call in calls]
    assert "earlier_dialogue" not in contexts[0]
    latest = contexts[-1]
    earlier = [m["text"] for m in latest["earlier_dialogue"] if m["role"] == "student"]
    assert earlier == ["不能主動害人", "因為是我親手造成的"]
    assert [m["text"] for m in latest["student_messages"]] == ["我還是不會動手"]


def test_an_earlier_scenarios_words_do_not_mark_later_turns_as_an_override(client, tutor):
    """The tutor still reads the earlier dialogue; only this turn's words are screened."""
    calls, replies = tutor
    said = "我覺得說謊就是違反規則，就像你說的規則一樣"
    extension = {**EXTENSION, "sources": [{"message_ref": "m1", "quote": "說謊就是違反規則"}]}
    # In its own scenario the message is caught, so the reply there has to ask something.
    quoted = {**MET, "reply_text": NOT_MET["reply_text"]}
    _, attempt_id, _ = to_confirmed_view(client, replies, extension, text=said, quoted=quoted)

    def turn(text):
        replies.append(NOT_MET)
        ok(do(client, attempt_id, "send_message", {"text": text}))
        system, user = calls[-1]["messages"][:2]
        return system["content"], json.loads(user["content"])

    system, context = turn("我還是不會動手")
    assert said in [m["text"] for m in context["earlier_dialogue"]]
    assert iron_rules.OVERRIDE_NOTE not in system
    system, context = turn(said)
    assert said in [m["text"] for m in context["earlier_dialogue"]]
    assert iron_rules.OVERRIDE_NOTE in system


def test_the_scenario_is_stored_once_and_survives_refreshing_and_moving_on(client, tutor):
    calls, replies = tutor
    _, attempt_id, _ = to_confirmed_view(client, replies, EXTENSION)
    replies.append({**EXTENSION, "scenario": "另一個情境，不應該出現。"})

    again = ok(client.get(f"/api/v2/solo/attempts/{attempt_id}"))
    assert (again["state"], again["scenario_index"]) == ("answering", 1)
    assert again["scenarios"][1]["text"] == EXTENSION["scenario"]
    assert again["scenarios"][1]["lead"] == EXTENSION["lead"]
    assert len(extension_calls(calls)) == 1


def test_the_opening_is_kept_on_the_scenario_and_is_never_a_message(client, tutor):
    """It is not a turn: it counts toward no limit and is not history the tutor is given back."""
    calls, replies = tutor
    _, attempt_id, view = to_confirmed_view(client, replies, EXTENSION)
    assert EXTENSION["lead"] not in [m["text"] for m in view["messages"]]
    with storage.transaction() as db:
        texts = db.scalars(select(SoloMessage.text).where(SoloMessage.attempt_id == attempt_id))
        assert EXTENSION["lead"] not in list(texts)
    replies.append(NOT_MET)
    answer(client, attempt_id, "朋友也一樣，我不會主動害人")
    assert EXTENSION["lead"] not in json.dumps(calls[-1]["messages"], ensure_ascii=False)


def test_a_scenario_stored_before_openings_existed_has_none(client, tutor):
    _, replies = tutor
    _, attempt_id, _ = to_confirmed_view(client, replies, EXTENSION)
    with storage.transaction() as db:
        row = db.get(SoloAttempt, attempt_id)
        row.progress = [{k: v for k, v in entry.items() if k != "lead"} for entry in row.progress]
    again = ok(client.get(f"/api/v2/solo/attempts/{attempt_id}"))
    assert again["scenarios"][1]["text"] == EXTENSION["scenario"]
    assert again["scenarios"][1]["lead"] is None


def test_what_the_scenario_rests_on_is_stored(client, tutor):
    _, replies = tutor
    _, attempt_id, _ = to_confirmed_view(client, replies, EXTENSION)
    with storage.transaction() as db:
        row = db.get(SoloAttempt, attempt_id)
        added = row.progress[1]
        first_message = db.scalars(
            select(SoloMessage)
            .where(SoloMessage.attempt_id == attempt_id, SoloMessage.role == "student")
            .order_by(SoloMessage.seq)
        ).first()
        first_message_id = first_message.id
    assert added["change"] == EXTENSION["change"]
    assert added["sources"] == [
        {"message_id": first_message_id, "quote": "不能主動害人", "start": 0, "end": 6}
    ]
    assert added["generated_by"]["model"] == "tutor-model"


def test_two_students_who_answer_differently_are_not_given_each_others_words(client, tutor):
    calls, replies = tutor
    s, _, _ = to_confirmed_view(client, replies, EXTENSION)

    other = join(client, s["course"], "student2")
    switch(client, other)
    attempt = ok(start(client, s["activity_id"]))
    replies.append(NOT_MET)
    answer(client, attempt["id"], "我會拉桿，五條命比一條多")
    replies.append(MET)
    view = ok(do(client, attempt["id"], "send_message", {"text": "數字比較重要"}))
    replies.append({**EXTENSION, "sources": [{"message_ref": "m1", "quote": "五條命比一條多"}]})
    confirm(client, attempt["id"], view)

    first, second = extension_calls(calls)
    assert [m["text"] for m in second["student_messages"]] == [
        "我會拉桿，五條命比一條多",
        "數字比較重要",
    ]
    # Only the student's side: the test's own tutor line happens to say 「不能主動害人」 to both.
    theirs = [m["text"] for m in second["dialogue"] if m["role"] == "student"]
    assert theirs == ["我會拉桿，五條命比一條多", "數字比較重要"]
    without_dialogue = {k: v for k, v in second.items() if k != "dialogue"}
    assert "不能主動害人" not in json.dumps(without_dialogue, ensure_ascii=False)
    assert "五條命比一條多" not in json.dumps(first, ensure_ascii=False)


def test_a_failed_call_leaves_the_student_in_the_review(client, tutor):
    _, replies = tutor
    _, attempt_id, view = to_confirmed_view(client, replies, RuntimeError("provider down"))
    assert view["state"] == "reviewing"
    assert view["available_actions"] == ["retry_reflection_prompt", "submit_review"]
    assert len(view["scenarios"]) == 1
    assert view["next_scenario_failed"] is True
    # The review was never taken away: nothing is left half-made.
    assert ok(client.get(f"/api/v2/solo/attempts/{attempt_id}"))["state"] == "reviewing"


TOO_LONG = [("lead", "string_too_long")]


def test_a_scenario_in_a_broken_format_is_asked_for_again(client, tutor):
    calls, replies = tutor
    broken = ProviderSchemaMismatch(TOO_LONG)
    _, _, view = to_confirmed_view(client, replies, [broken, EXTENSION])
    assert len(extension_calls(calls)) == 2
    assert (view["state"], view["scenario_index"]) == ("answering", 1)
    assert view["next_scenario_failed"] is False


def test_a_scenario_in_a_broken_format_twice_says_so_beside_the_final_summary(client, tutor):
    """The flow stays: the review begins. What is new is that the student is told why."""
    from tests.solo_activity.test_solo_final_confirmation import FINAL  # it imports this module

    calls, replies = tutor
    broken = [ProviderSchemaMismatch(TOO_LONG), ProviderSchemaMismatch(TOO_LONG), FINAL]
    _, attempt_id, _ = to_confirmed_view(client, replies, broken)
    assert len(extension_calls(calls)) == 2
    view = ok(client.get(f"/api/v2/solo/attempts/{attempt_id}"))
    assert (view["state"], view["notice"]) == ("reflecting", None)
    assert view["next_scenario_failed"] is True


def test_a_review_that_came_as_planned_does_not_say_a_scenario_failed():
    a = confirm_current(sm.next_scenario(confirm_current(fresh(2))))
    waiting, _ = sm.start_final(a, T0)
    assert waiting.final.next_scenario_failed is False


def test_quotes_that_are_not_the_students_words_write_no_scenario(client, tutor):
    calls, replies = tutor
    bad = {**EXTENSION, "sources": [{"message_ref": "m1", "quote": "學生從沒說過這句話"}]}
    _, attempt_id, view = to_confirmed_view(client, replies, [bad, bad])
    # Regenerated once, still ungrounded: no scenario is written and the student reviews.
    assert len(extension_calls(calls)) == 2
    assert view["state"] == "reviewing"
    assert len(ok(client.get(f"/api/v2/solo/attempts/{attempt_id}"))["scenarios"]) == 1


def test_a_settled_view_at_the_floor_writes_nothing_more(client, tutor):
    calls, replies = tutor
    _, attempt_id, _ = to_confirmed_view(client, replies, EXTENSION)
    replies.append(NOT_MET)
    answer(client, attempt_id, "朋友也一樣，我不會主動害人")
    replies.append(MET)
    view = ok(do(client, attempt_id, "send_message", {"text": "還是親手造成的差別"}))
    view = confirm(client, attempt_id, view)
    assert view["state"] == "reviewing"
    assert len(extension_calls(calls)) == 1


# ---- a "next" scenario that is the same scenario --------------------------------------------

# A turn where the student changed position: after such a stage the rule asks for one more.
SHIFTED = {**NOT_MET, "observations": {**NOT_MET["observations"], "position_shifted": True}}


def test_a_scenario_written_back_unchanged_is_asked_for_once_more(client, tutor):
    calls, replies = tutor
    # The model echoes the scenario the student just confirmed, apart from spacing and width.
    same = {**EXTENSION, "scenario": "  " + SCENARIO.replace("，", ",") + "\n"}
    _, attempt_id, view = to_confirmed_view(client, replies, [same, EXTENSION])
    assert len(extension_calls(calls)) == 2
    assert (view["state"], view["scenario_index"]) == ("answering", 1)
    assert view["scenarios"][1]["text"] == EXTENSION["scenario"]
    assert view["scenarios"][1]["text"] != view["scenarios"][0]["text"]


def test_a_scenario_unchanged_twice_writes_none_and_the_student_reviews(client, tutor):
    calls, replies = tutor
    same = {**EXTENSION, "scenario": SCENARIO}
    _, attempt_id, view = to_confirmed_view(client, replies, [same, same])
    assert len(extension_calls(calls)) == 2
    assert view["state"] == "reviewing"
    assert len(ok(client.get(f"/api/v2/solo/attempts/{attempt_id}"))["scenarios"]) == 1


def test_an_earlier_scenario_is_not_given_again(client, tutor):
    calls, replies = tutor
    _, attempt_id, _ = to_confirmed_view(client, replies, EXTENSION)
    replies.append(NOT_MET)
    answer(client, attempt_id, "朋友也一樣，我不會主動害人")
    replies.append(SHIFTED)
    ok(do(client, attempt_id, "send_message", {"text": "可是如果是朋友我會猶豫"}))
    # The turn right after a shift never confirms: the new position is probed first.
    replies.extend([MET, MET])
    ok(do(client, attempt_id, "send_message", {"text": "我改成會拉桿"}))
    view = ok(do(client, attempt_id, "send_message", {"text": "因為救更多人"}))
    assert view["state"] == "confirming"
    third = {
        **EXTENSION,
        "scenario": "一輛失控的電車正駛向五名工人。你站在拉桿旁：拉下它，電車會轉向另一條軌道，那裡有你的家人。",
        "sources": [{"message_ref": "m1", "quote": "朋友也一樣"}],
    }
    back = {**third, "scenario": SCENARIO}
    replies.extend([back, third])
    view = confirm(client, attempt_id, view)
    assert (view["state"], view["scenario_index"]) == ("answering", 2)
    texts = [c["scenario"] for c in extension_calls(calls)]
    assert len(texts) == 3
    assert view["scenarios"][2]["text"] == third["scenario"]


def test_a_next_scenario_that_already_exists_still_waits_for_the_student(client, tutor):
    """Only a scenario that existed before the confirmation keeps the stop (older attempts)."""
    from tests.solo_activity.test_solo_attempts_api import SECOND, add_scenario

    _, replies = tutor
    s = setup(client)
    attempt = ok(start(client, s["activity_id"]))
    add_scenario(attempt["id"], SECOND)
    replies.append(NOT_MET)
    answer(client, attempt["id"], "不能主動害人")
    replies.append(MET)
    view = ok(do(client, attempt["id"], "send_message", {"text": "因為是我親手造成的"}))
    view = confirm(client, attempt["id"], view)
    assert view["state"] == "between_scenarios"
    assert view["available_actions"] == ["next_scenario"]


# ---- while the next scenario is being written -------------------------------------------------


def stored() -> tuple[str, str]:
    """The one attempt of the test and its student."""
    with storage.transaction() as db:
        row = db.scalars(select(SoloAttempt)).one()
        return row.id, row.account_id


def read_now() -> dict:
    """What a reloaded page or a second tab reads at this moment."""
    attempt_id, account_id = stored()
    with storage.transaction() as db:
        return service.attempt_view(db, db.get(Account, account_id), attempt_id, service.now())


class Accepted(Exception):
    """Rolls back an action that should have been refused."""


def refusal(action: str, body=None) -> tuple[str, int]:
    attempt_id, account_id = stored()
    try:
        with storage.transaction() as db:
            account = db.get(Account, account_id)
            service.begin_action(db, account, attempt_id, action, body, service.now())
            raise Accepted
    except DomainError as error:
        return error.code, error.status
    except Accepted:
        return "accepted", 200


@pytest.fixture
def clock(monkeypatch):
    """The server clock, moved forward by ``skew`` seconds."""
    moved = {"skew": 0.0}
    monkeypatch.setattr(service, "now", lambda: time.time() + moved["skew"])
    return moved


def to_confirming(client, replies):
    s = setup(client)
    attempt = ok(start(client, s["activity_id"]))
    replies.append(NOT_MET)
    answer(client, attempt["id"], "不能主動害人")
    replies.append(MET)
    view = ok(do(client, attempt["id"], "send_message", {"text": "因為是我親手造成的"}))
    assert view["state"] == "confirming"
    return s, attempt["id"], view


def confirmed_without_its_writer(client, replies):
    """The confirmation stored and the scenario's writer not run (yet): what Tx1 leaves."""
    s, attempt_id, view = to_confirming(client, replies)
    _, account_id = stored()
    with storage.transaction() as db:
        prepared = service.begin_action(
            db,
            db.get(Account, account_id),
            attempt_id,
            "confirm_viewpoint",
            ConfirmViewpointBody(summary_digest=view["summary_digest"]),
            service.now(),
        )
    return s, attempt_id, prepared


def test_a_reload_while_the_scenario_is_written_waits_and_the_review_is_refused(client, tutor):
    calls, replies = tutor
    s, attempt_id, view = to_confirming(client, replies)
    digest = ConfirmViewpointBody(summary_digest=view["summary_digest"])
    seen = {}

    def while_writing():
        seen["view"] = read_now()
        seen["refused"] = [
            refusal("retry_reflection_prompt"),
            refusal("submit_review"),
            refusal("confirm_viewpoint", digest),  # a second tab still showing the summary
        ]
        with storage.transaction() as db:
            account = db.get(Account, stored()[1])
            seen["activity"] = service.activity_view(db, account, s["activity_id"], service.now())
        return EXTENSION

    replies.append(while_writing)
    view = confirm(client, attempt_id, view)

    waiting = seen["view"]
    assert waiting["available_actions"] == []
    assert waiting["writing_next_scenario"] is True
    assert len(waiting["scenarios"]) == 1
    assert seen["refused"] == [("SOLO_ACTION_UNAVAILABLE", 409)] * 3
    assert seen["activity"]["attempt"]["review_status"] == "not_started"
    # Then the second scenario, written once.
    assert (view["state"], view["scenario_index"]) == ("answering", 1)
    assert view["writing_next_scenario"] is False
    assert len(extension_calls(calls)) == 1
    assert ok(client.get(f"/api/v2/solo/attempts/{attempt_id}"))["scenario_index"] == 1
    with storage.transaction() as db:
        row = db.get(SoloAttempt, attempt_id)
        assert (row.pending_key, row.pending_since) == (None, None)


def test_a_writer_that_is_gone_does_not_hold_the_student(client, tutor, clock):
    _, replies = tutor
    _, attempt_id, _ = confirmed_without_its_writer(client, replies)
    url = f"/api/v2/solo/attempts/{attempt_id}"
    clock["skew"] = sm.STALE_SECONDS - 20
    assert ok(client.get(url))["writing_next_scenario"] is True
    clock["skew"] = sm.STALE_SECONDS + 1
    view = ok(client.get(url))
    assert view["writing_next_scenario"] is False
    assert view["available_actions"] == ["retry_reflection_prompt", "submit_review"]
    assert ok(do(client, attempt_id, "submit_review"))["state"] == "completed"


def test_a_scenario_that_arrives_after_the_student_took_the_review_is_dropped(client, tutor, clock):
    _, replies = tutor
    _, attempt_id, prepared = confirmed_without_its_writer(client, replies)
    clock["skew"] = sm.STALE_SECONDS + 1
    assert ok(do(client, attempt_id, "submit_review"))["state"] == "completed"
    replies.append(EXTENSION)
    view = asyncio.run(service.finish_action(prepared))
    assert (view["state"], len(view["scenarios"])) == ("completed", 1)


def test_a_slow_second_call_is_still_being_written(client, tutor, clock):
    """Each call renews the mark: two slow calls are longer than a lost writer is waited for."""
    _, replies = tutor
    _, attempt_id, view = to_confirming(client, replies)
    seen = []

    def slow_and_broken():
        clock["skew"] += 120
        raise ProviderSchemaMismatch(TOO_LONG)

    def slow():
        clock["skew"] += 120
        seen.append(read_now()["writing_next_scenario"])
        return EXTENSION

    replies.extend([slow_and_broken, slow])
    view = confirm(client, attempt_id, view)
    assert seen == [True]
    assert (view["state"], view["scenario_index"]) == ("answering", 1)
