"""The solo activity's programs: each has its own L2, the leak check, and names the inputs it reads."""

import json

import pytest

from app.modules.llm_runtime import iron_rules, prompts

# program → the context keys its caller sends (course-management or solo-activity).
INPUTS = {
    "activity_expansion": ("narrative", "output_locale"),
    "stance_classify": ("narrative", "stances", "student_text", "output_locale"),
    "final_summary": (
        "scenarios",
        "confirmed",
        "capped_summary",
        "student_messages",
        "stances",
        "output_locale",
        "revision",
        "rejected",
        "student_says",
    ),
    "radar_axis_naming": ("narrative", "axes", "low_end", "high_end", "output_locale"),
    "radar_dimensions": ("narrative", "stances", "output_locale", "summaries"),
    "radar_scoring": ("dimensions", "final_summary", "student_messages"),
    "voice_confirmation": ("summary", "spoken", "student_text", "output_locale"),
    "activity_draft": ("materials", "allow_research", "output_locale"),
    "activity_research": ("materials", "research_focus", "output_locale"),
    "student_research_screen": (
        "scenario",
        "student_query",
        "search_kind",
        "previous",
        "output_locale",
    ),
    "student_research": ("scenario", "search_query", "search_kind", "previous", "output_locale"),
    "student_experts": ("scenario", "search_query", "previous", "output_locale"),
    "student_terms": (
        "scenario",
        "search_query",
        "student_words",
        "previous",
        "only_term",
        "output_locale",
    ),
    "source_translation": ("pages", "texts", "output_locale"),
    "term_rewrite": ("terms", "output_locale"),
    "content_translation": ("items", "output_locale"),
}
CITING = ("final_summary", "radar_scoring")


def template(kind: str) -> str:
    spec = json.loads((prompts.ROOT / "prompts/classroom/programs.json").read_text())
    return spec["programs"][kind]["template"]


@pytest.mark.parametrize("kind", INPUTS)
def test_routed_to_its_own_rules_with_the_leak_check(kind):
    prompts.validate_programs()
    assert kind in prompts.REQUEST_PROGRAMS
    route = iron_rules.role(kind)
    assert route["L2"] == f"L2/{kind}.md" and route["fallback"] is None
    assert route["checks"][0] == "no_leak"
    assert ("citations" in route["checks"]) == (kind in CITING)


@pytest.mark.parametrize("kind", INPUTS)
def test_template_names_every_input(kind):
    for key in INPUTS[kind]:
        assert key in template(kind), key


@pytest.mark.parametrize("kind", CITING)
def test_citing_programs_quote_verbatim_from_the_given_refs(kind):
    assert "逐字複製" in template(kind)
    assert "student_messages 裡的 ref" in template(kind)


def test_radar_dimensions_must_split_this_class_and_not_repeat_one_contrast():
    text = template("radar_dimensions")
    assert "兩端都有人" in text and "不同的面向" in text
    assert "不引用個別學生的原話" in text


def test_every_role_writes_in_the_output_locale():
    assert "output_locale" in iron_rules.rules_for("focused_tutor")


def test_the_research_screen_turns_back_only_a_request_for_the_answer():
    """查一查 turns back only 替他判斷對錯／告訴他選哪邊／替他寫回答; a term, a fact, the news or
    either side's reasons are looked up, and a suggested direction picked alone always is."""
    screen = template("student_research_screen")
    for asked in ("哪一邊", "該選哪一邊", "替他寫好回答"):
        assert asked in screen
    for looked_up in (
        "名詞或概念是什麼意思",
        "新聞",
        "真實案例",
        "正方或反方的理由",
        "某個學派怎麼看",
    ):
        assert looked_up in screen
    assert "student_query 是空的（學生按了建議的方向）就一定是在找資料，own_thinking 給 0" in screen
    assert "情境結尾的提問是老師問學生的" in screen


def test_the_experts_come_from_pages_by_field_and_are_never_made_up():
    experts = template("student_experts")
    assert "哲學家" in experts and "知名人物" in experts and "專家或專業機構" in experts
    assert "每一位都必須出自搜尋結果裡的網頁" in experts
    assert "不要硬湊" in experts and "不要編造或改寫任何人的原話" in experts
    assert "不說哪一方比較對" in experts


def test_terms_are_a_plain_glossary_resting_on_pages():
    terms = template("student_terms")
    assert "專有名詞挑出來，各接一句簡短淺白的解釋" in terms
    assert "口語白話" in terms and "不用其他術語來解釋術語" in terms
    assert "每條解釋最多三十個字（中文字數，標點也算" in terms
    rewrite = template("term_rewrite")
    assert "絕對不能超過三十個字" in rewrite and "不加原本沒有的事實" in rewrite
    assert "previous" in rewrite and "比 previous 更短、更白話" in rewrite
    assert "只查、只解釋 only_term 這一個詞" in terms
    assert "每個詞的解釋都要出自搜尋結果裡的網頁" in terms and "不要硬湊" in terms
