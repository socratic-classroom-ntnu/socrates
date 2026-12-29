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


def test_solo_hypothetical_is_said_in_plain_words():
    """The page already tags a hypothetical, so the reply itself does not use our word for it. The
    model imitates the good example, which must not use it either."""
    solo = _template("solo_tutor")
    assert "reply_text 不要寫出「延伸情境」「原題」這類系統用語" in solo
    assert "要明確寫出「延伸情境」" not in solo
    good = solo.split("好的例子：「", 1)[1].split("」壞的例子", 1)[0]
    assert good.count("？") == 1, good
    assert "延伸情境" not in good, good


def test_solo_tutor_is_a_request_program_under_the_iron_rules():
    """Validated at startup like every program, and its system prompt opens with the role's rules."""
    from sqlalchemy.orm import Session

    from app.modules.platform import storage

    assert "solo_tutor" in prompts.REQUEST_PROGRAMS
    engine = storage.configure("sqlite+pysqlite:///:memory:", create=True)
    with Session(engine) as db:
        messages, schema, _ = prompts.compile_program(db, "solo_tutor", {"answer": "x"})
    assert messages[0]["content"].startswith(iron_rules.rules_for("solo_tutor"))
    assert schema is prompts.SCHEMAS["SoloTutorTurn"]


def test_an_answer_off_the_question_is_no_position():
    """fb021: an answer about something unrelated (「我覺得披薩很好吃」 on the footbridge) is not a
    position, so it never becomes the summary's reason; the tutor asks for the question again."""
    solo = _template("solo_tutor")
    assert "回答跟這個情境的問題無關" in solo
    assert "請他回到情境裡的問題" in solo
    # One question at a time (review of #269): off-topic and vague each get their own ask.
    assert "reply_text 只問一件事" in solo


def test_a_readable_typo_is_understood_and_a_real_contradiction_gets_a_scenario():
    """A slip the context explains (「步要」 for 「不要」) is read as meant, never asked about; only a
    contradiction the student really has is put to them, asked directly or, when that is not
    enough, as an extended scenario."""
    solo = _template("solo_tutor")
    assert "看得懂的錯字、同音字和口語省略" in solo
    assert "說得模糊到從上下文也看不懂" in solo
    assert "你擅長找出學生想法裡的關鍵矛盾" in solo
    assert "找出最關鍵的一個矛盾或陷阱" in solo
    assert "能直接問就直接問，需要時才用一個簡短的延伸情境，讓他自己碰到" in solo
    # Without one the tutor asks as usual, and does not pose a hypothetical for its own sake.
    assert "沒有就照常問理由、界線或反駁，不要硬找，這一輪也不要出延伸情境" in solo
    # Consistent views are not tried with something more extreme, nor with another story.
    assert "學生的想法前後一致時，不要用更極端的情境去試他" in solo
    assert "只改原題的一個條件，人物、場景和能做的選擇都照原題，不要換成另一個故事" in solo
    # An example the student asked for is free of that limit.
    assert "學生主動要例子時，不受「只改原題的一個條件」限制" in solo


def test_an_example_fits_the_discussion_and_the_students_own_contradiction():
    """Any example or scenario follows from what was discussed and meets a real gap in the
    student's thinking; one that does not fit is replaced, not defended."""
    solo = _template("solo_tutor")
    assert "它接得上前面討論的內容" in solo
    assert "它能讓學生碰到自己想法裡真正的矛盾" in solo
    assert "學生說例子對不上、太抽象或看不懂時，先承認" in solo
    assert "學生要說出自己更看重什麼才答得出來" in solo
    assert "不要用無關緊要的小事" in solo
    # The weight is in the choice itself, not in someone begging or accusing the student, and
    # never in the student's own death.
    assert "份量來自取捨本身，不要用哭求、哀求或家屬質問來施壓" in solo
    assert "也不要用學生自己去死或自殘當例子" in solo


def test_the_final_summary_does_not_invent_a_shift():
    """fb021: the same reason under a reworded conclusion is no change, so no shift_reason."""
    final = _template("final_summary")
    assert "依據的理由相同不算改變" in final
    assert "不要替他編出改變的原因" in final
