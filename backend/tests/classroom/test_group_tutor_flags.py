"""The group class's personal_tutor reports the same ten flags as the solo activity's tutor."""

import json

import pytest

from app.modules.llm_runtime import iron_rules, prompts
from app.modules.llm_runtime.contracts import (
    GroupTutorTurn,
    PersonalTutorTurn,
    SoloFlags,
    SoloTutorTurn,
)


def test_both_personal_tutors_ask_for_flags():
    programs = json.loads((prompts.ROOT / "prompts/classroom/programs.json").read_text())[
        "programs"
    ]
    assert prompts.SCHEMAS[programs["personal_tutor"]["schema"]] is GroupTutorTurn
    assert prompts.SCHEMAS[programs["solo_tutor"]["schema"]] is SoloTutorTurn
    assert "flags" in programs["personal_tutor"]["template"]
    assert "flags" in programs["solo_tutor"]["template"]


def test_flags_extend_the_personal_turn_so_existing_readers_keep_working():
    assert issubclass(GroupTutorTurn, PersonalTutorTurn)
    assert GroupTutorTurn.model_fields["flags"].annotation is SoloFlags
    assert GroupTutorTurn.model_fields["flags"].is_required()


@pytest.mark.parametrize("kind", ["personal_tutor", "solo_tutor"])
def test_the_tutor_rules_define_every_flag_and_never_mention_them(kind):
    rules = iron_rules.rules_for(kind)
    for flag in SoloFlags.model_fields:
        assert f"  - {flag} " in rules, flag
    assert "回覆裡不提到任何 flag" in rules
