"""Solo only: which reply's summary may come back as a card when the student asks for one.

Asking for the card is the student's own step, so the should_advance conditions do not hold it;
what may be shown is still decided here, never by the model.
"""

import pytest

from app.modules.llm_runtime.policy import summary_draft_step

ON_TOPIC = {"card_shown": True, "complete": True, "off_topic": False, "in_danger": False}


def test_a_complete_summary_after_a_card_replaces_the_draft():
    assert summary_draft_step(**ON_TOPIC) == "replace"


@pytest.mark.parametrize(
    "changed", [{"card_shown": False}, {"complete": False}, {"in_danger": True}]
)
def test_nothing_may_be_asked_for(changed):
    assert summary_draft_step(**{**ON_TOPIC, **changed}) == "clear"


@pytest.mark.parametrize("complete", [True, False])
def test_an_off_topic_message_changes_nothing(complete):
    assert summary_draft_step(**{**ON_TOPIC, "off_topic": True, "complete": complete}) == "keep"


def test_danger_outranks_off_topic():
    assert summary_draft_step(**{**ON_TOPIC, "off_topic": True, "in_danger": True}) == "clear"
