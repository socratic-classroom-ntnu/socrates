"""The solo-activity state table (plan 2026-10-20 §狀態轉換表), as pure functions."""

from dataclasses import replace

import pytest

from app.modules.llm_runtime.contracts import Observations
from app.modules.platform.errors import DomainError
from app.modules.solo_activity import attempt_machine as sm
from app.modules.llm_runtime.contracts import PersonalSummary, PersonalTutorTurn, SoloTutorTurn

T0 = 1_000.0


def fresh(count: int = 1) -> sm.AttemptState:
    return sm.new_attempt("att-1", [sm.Scenario(f"s{i}", f"情境{i}") for i in range(count)])


def turn(**observed) -> PersonalTutorTurn:
    flags = {
        "has_position": True,
        "has_reason": True,
        "reason_tested": True,
        "position_shifted": False,
        "principle_label": "義務論",
        **observed,
    }
    return PersonalTutorTurn(
        reply_text="你說的「不能」是指什麼？",
        observations=Observations(**flags),
        summary=PersonalSummary(current_position="不拉", reason_summary="不能把人當工具"),
    )


def in_dialogue(count: int = 1) -> sm.AttemptState:
    """Answer submitted and the opening follow-up received (turn 0 never confirms)."""
    a, pending = sm.send_message(fresh(count), "不能主動害人", T0)
    result = sm.apply_tutor_turn(a, pending.key, turn())
    assert result is not None
    return result


def confirming(count: int = 1) -> sm.AttemptState:
    a, pending = sm.send_message(in_dialogue(count), "回覆", T0)
    result = sm.apply_tutor_turn(a, pending.key, turn())
    assert result is not None and result.state == "confirming"
    return result


def awaiting() -> sm.AttemptState:
    a, _ = sm.send_message(fresh(), "救五個人", T0)
    return a


def unavailable() -> sm.AttemptState:
    a, pending = sm.send_message(fresh(), "救五個人", T0)
    result = sm.tutor_failed(a, pending.key, "tutor_unavailable")
    assert result is not None
    return result


def talked_on(leave=sm.talk_more, reply=None) -> sm.AttemptState:
    """Back from a summary card, one more message sent and answered: the card may be asked for."""
    a, pending = sm.send_message(leave(confirming()), "其實還有一點", T0)
    result = sm.apply_tutor_turn(a, pending.key, reply or turn())
    assert result is not None and result.state == "in_dialogue"
    return result


def between() -> sm.AttemptState:
    a = confirming(count=2)
    return sm.confirm_viewpoint(a, a.progress[0].summary_digest or "")


def reviewing() -> sm.AttemptState:
    a = confirming()
    return sm.confirm_viewpoint(a, a.progress[0].summary_digest or "")


@pytest.mark.parametrize(
    ("build", "expected"),
    [
        (fresh, ["send_message"]),
        (unavailable, ["retry"]),
        (in_dialogue, ["send_message"]),
        (talked_on, ["send_message", "refresh_summary"]),
        (confirming, ["confirm_viewpoint", "talk_more", "revise_viewpoint"]),
        (between, ["next_scenario"]),
        (reviewing, ["retry_reflection_prompt", "submit_review"]),
    ],
)
def test_actions_per_state(build, expected):
    assert sm.actions_for(build(), T0) == expected


@pytest.mark.parametrize(
    "build", [fresh, unavailable, in_dialogue, talked_on, confirming, between, reviewing, awaiting]
)
def test_an_ended_activity_offers_nothing_in_any_state(build):
    """C7: ending the activity stops every attempt where it is, a stale wait included."""
    assert sm.actions_for(build(), T0 + 151, activity_ended=True) == []


def test_awaiting_tutor_offers_retry_only_when_stale():
    a = awaiting()
    assert a.state == "awaiting_tutor"
    assert sm.actions_for(a, T0 + 149) == []
    assert sm.actions_for(a, T0 + 151) == ["retry"]


@pytest.mark.parametrize("state", ["awaiting_reflection_prompt", "budget_exhausted", "completed"])
def test_unbuilt_states_offer_nothing(state):
    assert sm.actions_for(replace(fresh(), state=state), T0) == []


def test_opening_turn_never_advances():
    a, pending = sm.send_message(fresh(), "不能主動害人", T0)
    assert pending.turn_index == 0
    result = sm.apply_tutor_turn(a, pending.key, turn())
    assert result is not None
    assert result.state == "in_dialogue"
    assert result.progress[0].candidate_summary is None


def test_policy_decides_confirmation():
    a, pending = sm.send_message(in_dialogue(), "回覆", T0)
    assert pending.turn_index == 1
    result = sm.apply_tutor_turn(a, pending.key, turn())
    assert result is not None
    assert result.state == "confirming"
    current = result.progress[0]
    assert current.candidate_summary == {
        "current_position": "不拉",
        "reason_summary": "不能把人當工具",
        "relevant_conditions": [],
        "unresolved_issue": "",
        "principle_note": "",
        "sources": [],
    }
    assert current.summary_digest is not None and len(current.summary_digest) == 32
    assert current.principle_label == "義務論"
    assert result.pending_key is None


def test_goal_not_met_keeps_dialogue():
    a, pending = sm.send_message(in_dialogue(), "回覆", T0)
    result = sm.apply_tutor_turn(a, pending.key, turn(reason_tested=False))
    assert result is not None and result.state == "in_dialogue"


def test_position_shift_vetoes():
    a, pending = sm.send_message(in_dialogue(), "回覆", T0)
    result = sm.apply_tutor_turn(a, pending.key, turn(position_shifted=True))
    assert result is not None and result.state == "in_dialogue"


def test_shift_holds_confirmation_one_more_turn():
    a, pending = sm.send_message(in_dialogue(), "回覆", T0)
    a = sm.apply_tutor_turn(a, pending.key, turn(position_shifted=True))
    assert a is not None and a.state == "in_dialogue"
    assert a.current.last_shift_turn == 1
    # The turn right after the shift: everything met, but the new position has not been probed yet.
    a, pending = sm.send_message(a, "回覆", T0)
    a = sm.apply_tutor_turn(a, pending.key, turn())
    assert a is not None and a.state == "in_dialogue"
    a, pending = sm.send_message(a, "回覆", T0)
    a = sm.apply_tutor_turn(a, pending.key, turn())
    assert a is not None and a.state == "confirming"


def test_stale_result_ignored():
    a, first = sm.send_message(fresh(), "救五個人", T0)
    a, second = sm.retry(a, T0 + 151)
    assert first.key != second.key
    assert sm.apply_tutor_turn(a, first.key, turn()) is None
    assert sm.tutor_failed(a, first.key, "tutor_unavailable") is None
    applied = sm.apply_tutor_turn(a, second.key, turn())
    assert applied is not None and applied.state == "in_dialogue"
    # A duplicate of the result that was just applied arrives in in_dialogue.
    assert sm.apply_tutor_turn(applied, second.key, turn()) is None


def test_retry_after_failure_uses_the_same_turn():
    a = unavailable()
    assert a.notice == "tutor_unavailable"
    retried, pending = sm.retry(a, T0 + 5)
    assert retried.state == "awaiting_tutor"
    assert retried.notice is None
    assert pending.turn_index == 0
    assert retried.pending_since == T0 + 5


def test_confirm_requires_current_digest():
    a = confirming()
    with pytest.raises(DomainError) as error:
        sm.confirm_viewpoint(a, "0" * 32)
    assert (error.value.code, error.value.status) == ("SOLO_SUMMARY_STALE", 409)


def test_confirm_last_scenario_goes_to_review():
    a = confirming()
    current = a.progress[0]
    done = sm.confirm_viewpoint(a, current.summary_digest or "")
    assert done.state == "reviewing"
    assert done.progress[0].status == "goal_met"
    assert done.progress[0].confirmed_summary == current.candidate_summary


def test_revise_returns_to_dialogue():
    a = confirming()
    revised = sm.revise_viewpoint(a)
    assert revised.state == "in_dialogue"
    assert revised.progress[0].candidate_summary is None
    assert revised.progress[0].summary_digest is None
    assert revised.progress[0].turn_index == a.progress[0].turn_index == 1


def test_the_answer_is_kept_as_the_students_own_words():
    a, _ = sm.send_message(fresh(), "我會拉，因為五條命比一條多", T0)
    assert a.current.answer == "我會拉，因為五條命比一條多"
    assert a.current.turn_index == 0


def test_the_first_answer_takes_no_hint():
    with pytest.raises(DomainError) as error:
        sm.send_message(fresh(), "我會拉", T0, revise_hint="reason")
    assert (error.value.code, error.value.status) == ("SOLO_REVISE_HINT_INVALID", 422)


def test_the_first_answer_does_not_count_against_the_message_limit():
    a, pending = sm.send_message(fresh(), "我會拉", T0)
    assert pending.turn_index == 0
    assert a.current.turn_index == 0


def test_a_hint_needs_a_rejected_summary():
    with pytest.raises(DomainError) as error:
        sm.send_message(in_dialogue(), "回覆", T0, revise_hint="reason")
    assert (error.value.code, error.value.status) == ("SOLO_REVISE_HINT_INVALID", 422)


@pytest.mark.parametrize("hint", ["stance", "reason", "condition", "changed_mind"])
def test_every_revise_hint_goes_back_to_the_dialogue(hint):
    revised = sm.revise_viewpoint(confirming())
    sent, pending = sm.send_message(revised, "回覆", T0, revise_hint=hint)
    assert sent.state == "awaiting_tutor"
    assert (sent.current.revising, sent.current.rejected_summary) == (False, None)
    assert pending.turn_index == 2


def test_unavailable_action_rejected():
    with pytest.raises(DomainError) as error:
        sm.send_message(reviewing(), "回覆", T0)
    assert (error.value.code, error.value.status) == ("SOLO_ACTION_UNAVAILABLE", 409)
    with pytest.raises(DomainError):
        sm.retry(awaiting(), T0 + 10)


def test_message_limit_per_scenario():
    a = in_dialogue()
    # The first answer is the first student message; 39 more fit under the limit of 40.
    for _ in range(39):
        a, pending = sm.send_message(a, "回覆", T0)
        applied = sm.apply_tutor_turn(a, pending.key, turn(reason_tested=False))
        assert applied is not None
        a = applied
    # The last reply left no message to send: the scenario is in confirmation, not stuck in dialogue.
    assert a.state == "confirming"
    with pytest.raises(DomainError) as error:
        sm.send_message(a, "回覆", T0)
    assert (error.value.code, error.value.status) == ("SOLO_ACTION_UNAVAILABLE", 409)
    # The limit itself is still enforced for a dialogue that somehow reaches it.
    with pytest.raises(DomainError) as error:
        sm.send_message(replace(a, state="in_dialogue"), "回覆", T0)
    assert (error.value.code, error.value.status) == ("SOLO_MESSAGE_LIMIT", 409)


def test_confirm_with_more_scenarios_goes_between():
    a = between()
    assert a.state == "between_scenarios"
    assert a.scenario_index == 0
    assert a.progress[0].status == "goal_met"
    assert a.progress[1].status == "in_progress"


def test_next_scenario_moves_index_and_starts_from_nothing():
    first = between()
    a = sm.next_scenario(first)
    assert a.state == "answering"
    assert a.scenario_index == 1
    assert sm.actions_for(a, T0) == ["send_message"]
    # The first scenario's answer stays; the new one starts from nothing.
    assert a.progress[0] == first.progress[0]
    assert a.current == sm.ScenarioProgress(scenario_id="s1", text="情境1")
    a, pending = sm.send_message(a, "救五個人", T0)
    assert (pending.scenario_index, pending.turn_index) == (1, 0)
    assert pending.key == "att-1:1:0:0"
    # The first scenario's shift does not hold the second scenario's confirmation.
    assert a.current.last_shift_turn is None


def test_next_scenario_only_between_scenarios():
    for build in (reviewing, in_dialogue, confirming):
        with pytest.raises(DomainError) as error:
            sm.next_scenario(build())
        assert (error.value.code, error.value.status) == ("SOLO_ACTION_UNAVAILABLE", 409)


def test_revise_keeps_rejected_summary_until_next_message():
    a = confirming()
    rejected = a.current.candidate_summary
    revised = sm.revise_viewpoint(a)
    assert revised.current.revising is True
    assert revised.current.rejected_summary == rejected
    sent, _ = sm.send_message(revised, "回覆", T0)
    assert sent.current.revising is False
    assert sent.current.rejected_summary is None


def test_a_pulled_back_turn_never_confirms():
    """Two iron-rule failures: the pull-back sentence is shown, nothing the model said is used."""
    a, pending = sm.send_message(in_dialogue(), "回覆", T0)

    result = sm.apply_pulled_back_turn(a, pending.key)

    assert result is not None
    assert result.state == "in_dialogue"
    assert (result.pending_key, result.pending_since) == (None, None)
    assert result.current.candidate_summary is None
    assert result.current.summary_digest is None
    assert result.current.last_shift_turn == a.current.last_shift_turn


def test_a_stale_pulled_back_turn_changes_nothing():
    a, first = sm.send_message(in_dialogue(), "回覆", T0)
    a = sm.tutor_failed(a, first.key, "tutor_unavailable")
    assert a is not None

    assert sm.apply_pulled_back_turn(a, first.key) is None


# ---- the next scenario is being written -----------------------------------------------------


def writing() -> sm.AttemptState:
    return sm.write_next_scenario(reviewing(), T0)


def test_while_the_next_scenario_is_written_the_review_waits():
    a = writing()
    assert (a.state, a.pending_since) == ("reviewing", T0)
    assert a.pending_key == "att-1:scenario:1"
    assert sm.writing_next_scenario(a, T0 + sm.STALE_SECONDS)
    assert sm.actions_for(a, T0 + sm.STALE_SECONDS) == []
    for refused in (
        lambda: sm.retry_reflection_prompt(a, T0 + 1),
        lambda: sm.submit_review(a, T0 + 1),
    ):
        with pytest.raises(DomainError) as error:
            refused()
        assert (error.value.code, error.value.status) == ("SOLO_ACTION_UNAVAILABLE", 409)


def test_a_writer_that_is_gone_leaves_the_review():
    a = writing()
    late = T0 + sm.STALE_SECONDS + 1
    assert not sm.writing_next_scenario(a, late)
    assert sm.actions_for(a, late) == ["retry_reflection_prompt", "submit_review"]
    done = sm.submit_review(a, late)
    assert (done.state, done.pending_key, done.pending_since) == ("completed", None, None)


def test_an_attempt_already_in_the_review_is_not_being_written():
    a = reviewing()
    assert not sm.writing_next_scenario(a, T0)
    assert sm.actions_for(a, T0) == ["retry_reflection_prompt", "submit_review"]


def test_the_written_scenario_ends_the_wait():
    a = sm.extend(writing(), "s2", "新的情境", {}, [], {})
    assert (a.state, a.pending_key, a.pending_since) == ("answering", None, None)


def test_only_a_wanted_scenario_is_written():
    with pytest.raises(DomainError) as error:
        sm.write_next_scenario(between(), T0)
    assert (error.value.code, error.value.status) == ("SOLO_ACTION_UNAVAILABLE", 409)


# ---- 整理我的想法: the card again, asked for by the student ---------------------------------


def reworded(position="拉", reason="五個人比較多", **observed) -> PersonalTutorTurn:
    summary = PersonalSummary(current_position=position, reason_summary=reason)
    return turn(**observed).model_copy(update={"summary": summary})


def judged(*, guard="on_topic", **flags) -> SoloTutorTurn:
    """A solo reply: the same as ``reworded``, with the flags on the student's latest message."""
    base = reworded().model_dump()
    names = (
        "off_topic malicious_off_topic danger_tendency low_effort gave_reason used_example "
        "considered_counterpoint built_on_tutor asked_question self_corrected"
    ).split()
    return SoloTutorTurn.model_validate(
        {
            **base,
            "guard": guard,
            "observations": {**base["observations"], "stance_id": None},
            "summary": {**base["summary"], "sources": []},
            "flags": {**dict.fromkeys(names, 0), **flags},
        }
    )


def say(a: sm.AttemptState, reply: PersonalTutorTurn | SoloTutorTurn) -> sm.AttemptState:
    a, pending = sm.send_message(a, "回覆", T0)
    result = sm.apply_tutor_turn(a, pending.key, reply)
    assert result is not None
    return result


def offered(a: sm.AttemptState) -> bool:
    return "refresh_summary" in sm.actions_for(a, T0)


def refused(a: sm.AttemptState) -> None:
    with pytest.raises(DomainError) as error:
        sm.refresh_summary(a)
    assert (error.value.code, error.value.status) == ("SOLO_ACTION_UNAVAILABLE", 409)


@pytest.mark.parametrize("leave", [sm.talk_more, sm.revise_viewpoint])
def test_the_summary_may_be_asked_for_after_one_more_exchange(leave):
    back = leave(confirming())
    assert not offered(back)  # nothing new said since the card
    refused(back)
    sent, _ = sm.send_message(back, "其實還有一點", T0)
    assert not offered(sent)  # the reply is not there yet
    refused(sent)
    assert offered(talked_on(leave))


@pytest.mark.parametrize("seen", [True, False])
def test_a_withdrawn_card_counts_only_when_the_student_had_seen_or_heard_it(seen):
    a = confirming()
    back = sm.withdraw_viewpoint(a, a.current.summary_digest or "", seen=seen)
    assert not offered(back)
    assert offered(say(back, turn(reason_tested=False))) is seen


def test_a_card_withdrawn_unseen_does_not_undo_an_earlier_one():
    a = sm.refresh_summary(talked_on())
    back = sm.withdraw_viewpoint(a, a.current.summary_digest or "")
    assert offered(say(back, turn(reason_tested=False)))


def test_before_the_first_card_no_summary_can_be_asked_for():
    a = say(in_dialogue(), turn(reason_tested=False))
    assert not offered(a) and a.current.summary_draft is None
    refused(a)


def test_the_asked_for_card_is_the_latest_summary_under_a_new_digest():
    old = confirming()
    a, pending = sm.send_message(sm.talk_more(old), "其實還有一點", T0)
    sources = [{"message_id": "m", "start": 0, "end": 1}]
    a = sm.apply_tutor_turn(a, pending.key, reworded(principle_label="後果主義"), sources, [["r1"]])
    assert a is not None and a.current.candidate_summary is None

    shown = sm.refresh_summary(a)

    assert shown.state == "confirming"
    current = shown.current
    assert current.candidate_summary is not None
    assert current.candidate_summary["current_position"] == "拉"
    assert current.candidate_summary["sources"] == sources
    assert (current.source_factors, current.principle_label) == ([["r1"]], "後果主義")
    assert current.summary_draft is None
    assert current.turn_index == a.current.turn_index
    assert sm.actions_for(shown, T0) == ["confirm_viewpoint", "talk_more", "revise_viewpoint"]
    with pytest.raises(DomainError) as error:
        sm.confirm_viewpoint(shown, old.current.summary_digest or "")
    assert error.value.code == "SOLO_SUMMARY_STALE"
    done = sm.confirm_viewpoint(shown, current.summary_digest or "")
    assert done.current.status == "goal_met"
    assert done.current.confirmed_summary == current.candidate_summary


def test_a_second_press_is_refused():
    refused(sm.refresh_summary(talked_on()))


@pytest.mark.parametrize("leave", [sm.talk_more, sm.revise_viewpoint])
def test_the_asked_for_card_may_be_left_and_asked_for_again(leave):
    shown = sm.refresh_summary(talked_on())
    back = leave(shown)
    assert not offered(back)
    again = sm.refresh_summary(say(back, reworded()))
    assert again.current.summary_digest != shown.current.summary_digest
    assert (again.current.candidate_summary or {})["current_position"] == "拉"


@pytest.mark.parametrize("blank", [{"position": " "}, {"reason": ""}])
def test_a_summary_with_a_blank_cannot_be_asked_for(blank):
    """Not the previous one either: it leaves out what the student has just said."""
    assert not offered(say(talked_on(), reworded(**blank)))


@pytest.mark.parametrize(
    "reply", [judged(off_topic=1), judged(guard="off_topic"), judged(guard="instruction_override")]
)
def test_an_off_topic_exchange_leaves_the_summary_as_it_was(reply):
    assert not offered(say(sm.talk_more(confirming()), reply))
    # An unsettled turn, so that the off-topic one does not reach a card by itself.
    before = say(talked_on(), turn(position_shifted=True))
    after = say(before, reply)
    assert offered(after)
    assert after.current.summary_draft == before.current.summary_draft


def test_a_message_showing_danger_takes_the_summary_away():
    before = say(talked_on(), turn(position_shifted=True))
    after = say(before, judged(danger_tendency=1, off_topic=1))
    assert not offered(after) and after.current.summary_draft is None


@pytest.mark.parametrize("in_danger", [False, True])
def test_a_pulled_back_exchange_keeps_the_summary_unless_in_danger(in_danger):
    a, pending = sm.send_message(talked_on(), "回覆", T0)
    after = sm.apply_pulled_back_turn(a, pending.key, in_danger=in_danger)
    assert after is not None and offered(after) is not in_danger


def test_a_failed_reply_offers_only_retry_and_the_retried_one_the_card():
    a, pending = sm.send_message(talked_on(), "回覆", T0)
    failed = sm.tutor_failed(a, pending.key, "tutor_unavailable")
    assert failed is not None
    assert sm.actions_for(failed, T0) == ["retry"]
    refused(failed)
    retried, again = sm.retry(failed, T0)
    result = sm.apply_tutor_turn(retried, again.key, reworded(position_shifted=True))
    assert result is not None
    card = sm.refresh_summary(result).current.candidate_summary or {}
    assert card["current_position"] == "拉"


def test_the_message_limit_after_an_asked_for_card():
    a = talked_on()
    while a.current.turn_index + 2 < sm.MESSAGE_LIMIT:
        a = say(a, turn(reason_tested=False))
    assert offered(a)
    # One message is left: the card may still be left, and the last reply ends the scenario capped.
    shown = sm.refresh_summary(a)
    assert "talk_more" in sm.actions_for(shown, T0)
    last = say(sm.talk_more(shown), turn(reason_tested=False))
    assert (last.state, last.current.status) == ("confirming", "capped")
    assert sm.actions_for(last, T0) == ["confirm_viewpoint"]


@pytest.mark.parametrize("rejected_at", [[T0], []])
def test_an_attempt_that_went_back_before_card_shown_was_stored(rejected_at):
    """Only 不太對 says there was a card. The hold (last_revise_turn) does not: voice also set it
    for summaries it took back before anyone saw them."""
    current = replace(
        talked_on().current, card_shown=False, summary_draft=None, rejected_at=rejected_at
    )
    old = replace(talked_on(), progress=(current,))
    assert current.last_revise_turn is not None and not offered(old)
    assert offered(say(old, turn(position_shifted=True))) is bool(rejected_at)
