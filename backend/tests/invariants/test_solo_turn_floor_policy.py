"""Solo only: a scenario's summary can be confirmed only after the student has answered
MIN_SOLO_TURNS times past the opening follow-up (fb024: "三句話就總結，沒有被挑戰的感覺").

Callers that do not pass ``solo`` (the one-on-one ladder dialogue, the group dialogue) keep the
floor of one turn.
"""

import pytest

from app.modules.llm_runtime.contracts import Observations
from app.modules.llm_runtime.policy import MIN_SOLO_TURNS, should_advance

pytestmark = pytest.mark.real_solo_floor

MET = Observations(
    has_position=True,
    has_reason=True,
    reason_tested=True,
    principle_label="義務論",
    position_shifted=False,
)


def test_the_solo_floor_is_three_turns():
    assert MIN_SOLO_TURNS == 3


@pytest.mark.parametrize("turn_count", [0, 1, 2])
def test_solo_cannot_confirm_before_the_floor(turn_count: int):
    assert should_advance(MET, turn_count=turn_count, solo=True) is False


@pytest.mark.parametrize("turn_count", [3, 4])
def test_solo_may_confirm_from_the_floor_on(turn_count: int):
    assert should_advance(MET, turn_count=turn_count, solo=True) is True


def test_other_dialogues_keep_the_floor_of_one():
    assert should_advance(MET, turn_count=1) is True
    assert should_advance(MET, turn_count=0) is False
