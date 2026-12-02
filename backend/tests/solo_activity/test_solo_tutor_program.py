"""The solo_tutor prompt: B5's rules live there, and the group's personal_tutor is untouched."""

import json

from app.modules.llm_runtime import iron_rules, prompts
from app.modules.llm_runtime.prompts import ROOT, validate_programs


def _template(kind: str) -> str:
    spec = json.loads((ROOT / "prompts/classroom/programs.json").read_text())
    return spec["programs"][kind]["template"]


def test_programs_validate():
    validate_programs()
    solo = _template("solo_tutor")
    for key in ("scenario", "answer", "hypothetical", "principle_note", "revise_hint"):
        assert key in solo, key
    # The first answer is not in history, so the summary has to read it too.
    assert "summary 依 answer 與 history 整理" in solo
    # Keys the solo activity no longer sends since the options flow was removed.
    for key in ("option_id", "option_text", "argument", "stance_changed_from"):
        assert key not in solo, key


def test_group_personal_tutor_is_untouched():
    group = _template("personal_tutor")
    for key in ("principle_note", "revise_hint", "stance_changed_from"):
        assert key not in group, key
    assert "summary 依 history 整理" in group


def test_solo_reply_style_section():
    """L2: short replies, one question, varied asks, faithful wording; with one good/bad pair."""
    solo = _template("solo_tutor")
    for phrase in ("【回覆風格】", "80 字以內", "只能有一個問號", "好的例子", "壞的例子"):
        assert phrase in solo, phrase
    assert "【回覆風格】" not in _template("personal_tutor")


def test_solo_good_example_obeys_the_hypothetical_rule():
    """The model imitates the good example: it must not change a condition without saying so."""
    solo = _template("solo_tutor")
    good = solo.split("好的例子：「", 1)[1].split("」壞的例子", 1)[0]
    assert good.count("？") == 1, good
    if any(word in good for word in ("如果", "改成", "換成", "假設")):
        assert "延伸情境" in good, good


def test_solo_tutor_is_a_request_program_under_the_iron_rules():
    """Validated at startup like every program, and its system prompt opens with the role's rules."""
    from sqlalchemy.orm import Session

    from app.modules.platform import storage

    assert "solo_tutor" in prompts.REQUEST_PROGRAMS
    engine = storage.configure("sqlite+pysqlite:///:memory:", create=True)
    with Session(engine) as db:
        messages, schema, _ = prompts.compile_program(db, "solo_tutor", {"answer": "x"})
    assert messages[0]["content"].startswith(iron_rules.rules_for("solo_tutor"))
    assert schema is prompts.SCHEMAS["PersonalTutorTurn"]


def test_the_tutor_challenges_the_reason_before_it_counts_as_tested():
    """fb024: at least one turn brings the strongest objection or a close counterexample, without
    pushing the student to give up their principle."""
    solo = _template("solo_tutor")
    assert "至少要有一輪提出對他的理由最有力的反駁" in solo
    assert "不是逼他放棄原則" in solo


def test_a_hypothetical_says_when_it_goes_back_and_spells_out_its_condition():
    """fb027: back to the original scenario is said out loud; fb028: no bare 「這個情境」."""
    solo = _template("solo_tutor")
    assert "延伸情境只問一輪" in solo
    assert "第一句明講「回到原本的情境」" in solo
    assert "不可只說「這個情境」「這種情況」" in solo
    assert "提出延伸情境的那一則可到 120 字" in solo
