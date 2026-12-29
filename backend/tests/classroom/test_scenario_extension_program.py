"""scenario_extension: the solo activity's next scenario, written under the iron rules."""

import json

from app.modules.llm_runtime import iron_rules, prompts
from app.modules.llm_runtime.contracts import ScenarioExtension


def test_is_a_request_program_with_its_own_rules():
    prompts.validate_programs()
    assert "scenario_extension" in prompts.REQUEST_PROGRAMS
    assert "兩難必須保留" in iron_rules.rules_for("scenario_extension")


def test_a_failed_check_is_an_error_not_a_canned_scenario():
    """No fallback sentence: solo-activity owns what the student sees when generation fails."""
    route = iron_rules.role("scenario_extension")
    assert route["checks"] == ["no_leak", "language", "citations"]
    assert route["fallback"] is None


def test_template_names_every_input_and_output_field():
    spec = json.loads((prompts.ROOT / "prompts/classroom/programs.json").read_text())
    entry = spec["programs"]["scenario_extension"]
    assert prompts.SCHEMAS[entry["schema"]] is ScenarioExtension
    inputs = (
        "scenario",
        "earlier_scenarios",
        "confirmed",
        "dialogue",
        "student_messages",
        "output_locale",
    )
    outputs = (
        "change.condition",
        "change.before",
        "change.after",
        "sources",
        "message_ref",
        "quote",
        "lead",
    )
    for key in (*inputs, *outputs):
        assert key in entry["template"], key


def test_the_opening_asks_for_the_first_intuition_and_stays_out_of_the_scenario():
    """lead is all Socrates says in the chat when the new scenario opens (the full text is only on
    the board): the student's confirmed view, then the one change put as a spoken "what if", then
    one question for their first intuition, not their reasons. It does not retell the scenario, and
    like every tutor line it takes no side."""
    spec = json.loads((prompts.ROOT / "prompts/classroom/programs.json").read_text())
    template = spec["programs"]["scenario_extension"]["template"]
    for phrase in (
        "lead",
        "那如果今天",
        "第一直覺",
        "不問理由",
        "不重述",
        "不表達你自己的立場",
        "只問一個問題",
        # Quoting the student keeps their own script inside 「」, which the language check skips
        # (sol round 9: a zh-Hant lead echoing simplified words unquoted fails it).
        "原話放在「」裡",
        # The check ends a 「 quote at the first 」: a quote that holds 「」 itself goes in 『』.
        "外層改用『』",
    ):
        assert phrase in template, phrase
    # The scenario text is no longer shown in the chat before the opening.
    assert "逐字顯示在它前面" not in template
    assert "開場不評價" in iron_rules.rules_for("scenario_extension")
