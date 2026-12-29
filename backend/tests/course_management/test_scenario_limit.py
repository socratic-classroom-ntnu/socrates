"""How long a scenario may be depends on its own text: Chinese 300, anything else 1500. The page
applies the same rule, so both read the same cases."""

import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.modules.course_management.contracts import (
    ActivityDraft,
    TeacherBankItemInput,
    scenario_limit,
)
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
