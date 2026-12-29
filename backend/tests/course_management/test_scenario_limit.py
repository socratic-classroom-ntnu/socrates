"""How long a scenario or title may be depends on its own text: Chinese 300 and 40, anything else
1500 and 100. The page applies the same rule, so both read the same cases."""

import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.modules.course_management.contracts import (
    ActivityDetailsUpdate,
    ActivityDraft,
    ActivityDraftGenerated,
    TeacherBankItemInput,
    scenario_limit,
    title_limit,
)
from app.modules.course_management.practice import BankText
from app.modules.solo_activity.contracts import TrialStart

CASES = json.loads(
    (
        Path(__file__).resolve().parents[3]
        / "frontend/src/features/course/teach/editor/scenarioLimit.cases.json"
    ).read_text(encoding="utf-8")
)


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["name"])
def test_the_shared_cases(case):
    assert scenario_limit(case["text"]) == case["limit"]
    assert title_limit(case["text"]) == case["title_limit"]


@pytest.mark.parametrize(
    ("text", "ok"),
    [("字" * 300, True), ("字" * 301, False), ("a" * 1500, True), ("a" * 1501, False)],
)
@pytest.mark.parametrize(
    "build",
    [
        lambda text: ActivityDraft(title="t", scenario=text, ends_at=1),
        lambda text: TeacherBankItemInput(title="t", scenario=text),
        lambda text: TrialStart(title="t", scenario=text),
    ],
)
def test_drafts_bank_items_and_trials_share_the_limit(build, text, ok):
    if ok:
        assert build(text).scenario == text
        return
    with pytest.raises(ValidationError) as caught:
        build(text)
    assert caught.value.errors()[0]["type"] == "string_too_long"


ENGLISH = "Should the school use cameras in every classroom to keep students safe, or is privacy worth more? Ye"
SPANISH = "¿Debería la escuela poner cámaras en todas las aulas para cuidarnos, o vale más nuestra privacidad?."


@pytest.mark.parametrize(
    ("text", "ok"),
    [
        (ENGLISH, True),
        (ENGLISH + "s", False),
        (SPANISH, True),
        (SPANISH + ".", False),
        ("字" * 40, True),
        ("字" * 41, False),
    ],
)
@pytest.mark.parametrize(
    "build",
    [
        lambda text: ActivityDraft(title=text, scenario="s", ends_at=1),
        lambda text: ActivityDetailsUpdate(title=text),
        lambda text: ActivityDraftGenerated(title=text, scenario="s", sources=[]),
        lambda text: TeacherBankItemInput(title=text, scenario="s"),
        lambda text: TrialStart(title=text, scenario="s"),
        lambda text: BankText(title=text, body="s"),
    ],
)
def test_every_title_takes_100_characters_or_40_in_chinese(build, text, ok):
    assert len(ENGLISH) == len(SPANISH) == 100
    if ok:
        assert build(text).title == text
        return
    with pytest.raises(ValidationError) as caught:
        build(text)
    error = caught.value.errors()[0]
    assert error["type"] == "string_too_long"
    assert error["ctx"]["max_length"] == title_limit(text)
