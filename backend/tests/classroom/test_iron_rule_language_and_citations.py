"""Language and citation checks in guarded_generate (PROMPT-DESIGN §2, §5)."""

import asyncio

import opencc
import pytest

from app.modules.llm_runtime import iron_rules
from app.modules.llm_runtime.contracts import Citation
from app.modules.llm_runtime.service import IronRuleCheckFailed, locate_citation

CONTEXT = {
    "output_locale": "zh-TW",
    "student_messages": [
        {"ref": "m1", "text": "五個人比較多，所以我會拉。"},
        {"ref": "m3", "text": "I would never push him myself."},
    ],
}


def summary(*sources, reasoning="你以行為本身判斷對錯。"):
    return {
        "points": [{"text": "你在意誰動手。", "sources": list(sources)}],
        "trajectory": [],
        "final_position": "你不會主動犧牲一個人。",
        "reasoning_style": reasoning,
        "open_question": "",
        "normalized_text": "Student cares about who acts.",
    }


def run(*results, context=CONTEXT, kind="final_summary"):
    calls = []

    async def fake(binding, messages, schema, on_delta):
        calls.append(messages)
        return results[min(len(calls), len(results)) - 1], {"latency_ms": 1}

    async def no_delta(_):
        return None

    out = asyncio.run(
        iron_rules.guarded_generate(
            {}, [], None, no_delta, kind=kind, context=context, generate=fake
        )
    )
    return out, calls


@pytest.mark.parametrize(
    ("text", "locale", "expected"),
    [
        ("你認為親手做比較嚴重。", "zh-TW", True),
        ("You think acting yourself is worse.", "zh-TW", False),
        ("You think acting yourself is worse.", "en", True),
        ("你認為親手做比較嚴重。", "en", False),
        ("あなたは自分で押すのは違うと思う。", "ja", True),
        ("你認為親手做比較嚴重。", "tlh", True),
        ("……", "zh-TW", True),
        # zh with a script: the other script's own characters fail, outside quotes.
        ("我試著整理你的想法，这样说对吗？", "zh-Hant", False),
        ("道德問題并没有標準答案。", "zh-TW", False),
        ("我试着整理你的想法，这样说对吗？", "zh-Hans", True),
        ("你認為這樣比較好。", "zh-Hans", False),
        ("你說「这样不对」，為什麼？", "zh-Hant", True),
        ("皇后只在乎結果嗎？", "zh-Hant", True),
        ("你认为亲手做比较严重。", "zh", True),
    ],
)
def test_in_locale(text, locale, expected):
    assert iron_rules.in_locale(text, locale) is expected


def test_quotes_and_enum_values_do_not_count_against_the_locale():
    """An English quote and English normalized_text inside a Chinese summary still pass."""
    (result, audit), calls = run(summary({"message_ref": "m3", "quote": "never push him"}))
    assert len(calls) == 1 and audit["iron_rules"]["outcome"] == "pass"


def test_wrong_language_is_regenerated_then_a_typed_error():
    english = summary({"message_ref": "m1", "quote": "五個人比較多"}, reasoning="You judge acts.")
    english["final_position"] = "You would not sacrifice anyone yourself."
    with pytest.raises(IronRuleCheckFailed) as failed:
        run(english, english)
    assert failed.value.reason == "WRONG_LANGUAGE"


def test_simplified_characters_in_a_traditional_summary_are_regenerated_then_an_error():
    """The script check tells 這 from 这 (QA 11-25: a zh-Hant page showed Simplified text)."""
    simplified = summary(
        {"message_ref": "m1", "quote": "五個人比較多"}, reasoning="你以行为本身判断对错。"
    )
    traditional = summary({"message_ref": "m1", "quote": "五個人比較多"})
    (result, audit), calls = run(simplified, traditional)
    assert len(calls) == 2 and result["reasoning_style"] == "你以行為本身判斷對錯。"
    assert "zh-Hant 用繁體字" in calls[1][-1]["content"]
    with pytest.raises(IronRuleCheckFailed) as failed:
        run(simplified, simplified)
    assert failed.value.reason == "WRONG_LANGUAGE"


def test_no_locale_means_no_language_check():
    english = summary({"message_ref": "m1", "quote": "五個人比較多"}, reasoning="You judge acts.")
    english["final_position"] = "You would not sacrifice anyone yourself."
    (_, audit), _ = run(english, context={"student_messages": CONTEXT["student_messages"]})
    assert audit["iron_rules"]["outcome"] == "pass"


def test_invalid_citations_are_dropped_and_valid_ones_kept():
    valid = {"message_ref": "m1", "quote": "五個人比較多"}
    reworded = {"message_ref": "m1", "quote": "六個人比較多"}
    wrong_message = {"message_ref": "m3", "quote": "五個人比較多"}
    other_student = {"message_ref": "m9", "quote": "五個人比較多"}
    (result, _), calls = run(summary(valid, reworded, wrong_message, other_student))
    assert result["points"][0]["sources"] == [valid]
    assert len(calls) == 1


def test_no_valid_citation_is_regenerated_once_then_a_typed_error():
    invented = summary({"message_ref": "m1", "quote": "我其實不想拉"})
    grounded = summary({"message_ref": "m1", "quote": "我會拉"})
    (result, audit), calls = run(invented, grounded)
    assert len(calls) == 2 and audit["iron_rules"]["outcome"] == "regenerated"
    assert "NO_VALID_CITATION" in calls[1][0]["content"]
    with pytest.raises(IronRuleCheckFailed) as failed:
        run(invented, invented)
    assert failed.value.reason == "NO_VALID_CITATION"


def test_locate_citation_gives_utf16_offsets():
    """The emoji is one code point but two UTF-16 units, as in the frontend's JS strings."""
    text = "我覺得🙂五個人比較多"
    located = locate_citation(Citation(message_ref="m1", quote="五個人"), "msg-1", text)
    assert located is not None and (located.start, located.end) == (5, 8)
    units = text.encode("utf-16-le")[2 * located.start : 2 * located.end]
    assert units.decode("utf-16-le") == "五個人"
    assert located.message_id == "msg-1"
    assert locate_citation(Citation(message_ref="m1", quote="六個人"), "msg-1", text) is None


# ---- the solo tutor's script check (fb010) ----------------------------------------------------

# The roles that keep #242's language check, letters-mostly-in-the-locale included.
LANGUAGE_ROLES = (
    "scenario_extension",
    "activity_expansion",
    "stance_classify",
    "final_summary",
    "radar_axis_naming",
    "radar_dimensions",
    "activity_draft",
)
MIXED = "你提到 John Stuart Mill 的 utilitarianism，你同意這個說法嗎？"
STUDENT_ENGLISH = "你說「I would never push him myself」，親手做為什麼不一樣？"
ALL_ENGLISH = "You said you would never push him. Why does acting yourself matter?"
SIMPLIFIED = "我试着整理你的想法，这样说对吗？"
TRADITIONAL = "我試著整理你的想法，這樣說對嗎？"


def test_only_the_solo_tutor_uses_the_script_check():
    routes = iron_rules.router()["roles"]
    assert sorted(k for k, r in routes.items() if "language" in r["checks"]) == sorted(
        LANGUAGE_ROLES
    )
    # The same tutor talking on after the confirmed final summary (O10) keeps the same check.
    assert [k for k, r in routes.items() if "script" in r["checks"]] == [
        "solo_tutor",
        "solo_after_summary",
    ]


@pytest.mark.parametrize(
    ("text", "locale", "expected"),
    [
        (MIXED, "zh-Hant", True),
        (STUDENT_ENGLISH, "zh-Hant", True),
        ("第 3 個情境裡，Kant 會怎麼看？", "zh-TW", True),
        (SIMPLIFIED, "zh-Hant", False),
        ("你提到 Mill，这样说对吗？", "zh-Hant", False),
        ("你說「这样不对」，為什麼？", "zh-Hant", True),
        (SIMPLIFIED, "zh-Hans", True),
        ("你提到 Mill，這樣說對嗎？", "zh-Hans", False),
        # Other locales: the same as in_locale.
        (ALL_ENGLISH, "en", True),
        (TRADITIONAL, "en", False),
        ("你认为亲手做比较严重。", "zh", True),
    ],
)
def test_in_script(text, locale, expected):
    assert iron_rules.in_script(text, locale) is expected


def test_the_simplified_list_has_no_character_taiwan_writes():
    """峰, 床, 群, 秘 … are written the same in Taiwan: OpenCC's s2tw leaves them as they are."""
    to_taiwan = opencc.OpenCC("s2tw")
    assert {c for c in iron_rules._only_in("Hans") if to_taiwan.convert(c) == c} == set()


@pytest.mark.parametrize("word", ["社群", "秘密", "山峰", "起床"])
def test_ordinary_taiwan_words_are_traditional(word):
    assert iron_rules.in_script(f"{word}對我來說最重要。", "zh-Hant")
    assert not iron_rules.in_script("社群对我来说最重要。", "zh-Hant")


@pytest.mark.parametrize("text", [MIXED, STUDENT_ENGLISH, TRADITIONAL])
def test_the_solo_tutor_passes_english_names_and_the_students_english_words(text):
    assert iron_rules.check("solo_tutor", {"reply_text": text}, context=CONTEXT) == ""


@pytest.mark.parametrize(("text", "locale"), [(SIMPLIFIED, "zh-Hant"), (TRADITIONAL, "zh-Hans")])
def test_the_solo_tutor_still_fails_the_other_script(text, locale):
    result = {"reply_text": text}
    assert iron_rules.check("solo_tutor", result, context={"output_locale": locale}) == (
        "WRONG_LANGUAGE"
    )


@pytest.mark.parametrize("kind", LANGUAGE_ROLES)
@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (TRADITIONAL, ""),
        (SIMPLIFIED, "WRONG_LANGUAGE"),
        (ALL_ENGLISH, "WRONG_LANGUAGE"),
        # Letters mostly Latin is still the wrong language for these roles.
        (MIXED, "WRONG_LANGUAGE"),
    ],
)
def test_the_language_check_of_the_other_roles_is_unchanged(kind, text, expected):
    assert iron_rules.check(kind, {"text": text}, context=CONTEXT) == expected


# ---- quotes of the student's own words, and fields voice does not show (#256 review) ---------

TUTOR_CONTEXT = {
    "output_locale": "en",
    "answer": "不能主動害人，親手推他下去和讓火車撞到他不一樣",
    "history": [
        {"role": "tutor", "text": "什麼是親手？"},
        {"role": "student", "text": "我做不到"},
    ],
}


@pytest.mark.parametrize(
    "text",
    [
        'You said "親手推他下去和讓火車撞到他不一樣". Why?',
        "You said 「不能主動害人，親手推他下去和讓火車撞到他不一樣」 and 「我做不到」.",
        "Dijiste «我做不到». ¿Por qué?",
        # Quoted without marks, and with the student's comma folded to width.
        "You feel 我做不到。 Why does acting yourself matter?",
    ],
)
def test_the_students_quoted_chinese_does_not_count_against_english(text):
    result = {"reply_text": text}
    assert iron_rules.check("solo_tutor", result, context=TUTOR_CONTEXT) == ""


@pytest.mark.parametrize(
    "text",
    [
        "你為什麼覺得親手做不一樣？",
        # A quote the student never wrote is the model's own Chinese.
        "You said 「主動傷害無辜的人在任何情況下都是錯的」.",
        # A tutor turn quoted back is not the student's.
        "什麼是親手？什麼是親手？ What?",
    ],
)
def test_chinese_the_model_wrote_still_fails_english(text):
    result = {"reply_text": text}
    assert iron_rules.check("solo_tutor", result, context=TUTOR_CONTEXT) == "WRONG_LANGUAGE"


def test_without_student_quotes_keeps_everything_else():
    said = ["我做不到"]
    assert (
        iron_rules.without_student_quotes("你說「我做不到」，為什麼？", said) == "你說 ，為什麼？"
    )
    assert iron_rules.without_student_quotes("你說「做得到」", said) == "你說「做得到」"
    assert iron_rules.without_student_quotes("no quotes", []) == "no quotes"


def test_the_quotes_are_shown_and_stored_as_written():
    text = 'You said "我做不到". Why?'

    async def generate(binding, messages, schema, on_delta):
        return {"reply_text": text}, {}

    result, _ = asyncio.run(
        iron_rules.guarded_generate(
            {}, [], None, _quiet, kind="solo_tutor", context=TUTOR_CONTEXT, generate=generate
        )
    )
    assert result["reply_text"] == text


async def _quiet(_):
    return None


def test_a_field_the_student_does_not_see_is_not_held_to_the_script():
    result = {"reply_text": "你说得对吗？", "summary": {"reason_summary": "你認為不能主動害人"}}
    context = {"output_locale": "zh-Hant"}
    assert iron_rules.check("solo_tutor", result, context=context) == "WRONG_LANGUAGE"
    assert iron_rules.check("solo_tutor", result, context=context, unshown=("reply_text",)) == ""
    simplified_summary = {**result, "summary": {"reason_summary": "你认为不能主动害人"}}
    assert (
        iron_rules.check("solo_tutor", simplified_summary, context=context, unshown=("reply_text",))
        == "WRONG_LANGUAGE"
    )
