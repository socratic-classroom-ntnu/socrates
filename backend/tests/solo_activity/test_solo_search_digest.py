"""查一查's 重點卡 and its pages in the student's language, written by the one research call.

The research call's answer is a JSON object (lead, points, think, summary, and per page its
language, title and excerpt in output_locale). The server checks it; a plain-prose or broken answer
falls back to the whole text as the summary, and a page the model did not translate is shown as
cited. Searches kept before the 重點卡 still read.
"""

import json

import pytest
from sqlalchemy import select

from app.modules.identity_access.repositories import Account
from app.modules.llm_runtime import iron_rules
from app.modules.platform import storage
from app.modules.solo_activity import research_digest
from app.modules.solo_activity.repositories import SoloSearch
from tests.classroom.test_solo_programs import template
from tests.solo_activity import test_solo_searches as searching
from tests.solo_activity.test_solo_attempts_api import setup

SCREEN, context, search, searches = (
    searching.SCREEN,
    searching.context,
    searching.search,
    searching.searches,
)
provider = searching.provider  # the scripted provider fixture

EN_PAGE = "https://en.wikipedia.org/wiki/Trolley_problem"
HANS_PAGE = "https://zh.wikipedia.org/wiki/%E6%9C%89%E8%BD%A8%E7%94%B5%E8%BD%A6%E9%9A%BE%E9%A2%98"
HANT_PAGE = "https://www.cna.com.tw/news/1"

CITED = [
    {
        "url": EN_PAGE,
        "title": "Trolley problem",
        "quote": "This distinction reflects the **act–omission doctrine**, under which a failure "
        "to prevent harm is generally less blameworthy than actively causing it.",
    },
    {
        "url": HANS_PAGE,
        "title": "有轨电车难题 - 维基百科，自由的百科全书",
        "quote": "**一个与电车问题近似的实际案例发生在2003年6月20日**",
    },
    {"url": HANT_PAGE, "title": "電車難題的真實版本", "quote": "中央社報導……"},
]

ANSWER = {
    "lead": "你想的「主動造成傷害」跟「袖手不作為」有沒有差別，剛好有兩個真實狀況可以參考。",
    "points": [
        {"label": "真實案例", "text": "**2003 年洛杉磯**：調度員把失控的貨運列車換到第 4 軌。"},
        {
            "label": "研究",
            "text": "親手推人時，**情感區域**先參與；拉桿轉向時，**推理區域**先參與。",
        },
        {"label": "近期事件", "text": "2025 年東京：有人在月台把一位女性推落。"},
    ],
    "think": "想一想：把「轉移或旁觀」跟「主動做」放在一起，差在哪裡？",
    "summary": "完整的整理：兩個真實狀況，加上一項研究。",
    "sources": [
        {
            # The model writes the page as it read it: decoded, and with a fragment.
            "url": "https://en.wikipedia.org/wiki/Trolley_problem#Real_world",
            "language": "en",
            "title": "電車難題",
            "excerpt": "這個區分反映了作為與不作為原則（act–omission doctrine）："
            "沒有阻止傷害，通常被認為比主動造成傷害較不該受責備。",
        },
        {
            "url": "https://zh.wikipedia.org/wiki/有轨电车难题",
            "language": "zh-CN",
            "title": "電車難題 - 維基百科，自由的百科全書",
            "excerpt": "一個與電車問題近似的實際案例發生在 2003 年 6 月 20 日。",
        },
        {"url": HANT_PAGE, "language": "zh-TW", "title": "改寫過的標題", "excerpt": "改寫過的摘錄"},
    ],
}


def found(text):
    return {"text": text, "sources": CITED}


def as_locale(locale):
    with storage.transaction() as db:
        db.scalar(select(Account).where(Account.username == "student")).locale = locale


def test_the_card_and_translated_pages_come_from_the_one_research_call(client, provider):
    calls, replies = provider
    s = setup(client)
    replies += [SCREEN, found(json.dumps(ANSWER, ensure_ascii=False))]

    body = search(client, s["activity_id"], query="主動和不作為有差嗎").json()

    assert len(calls) == 2  # the screen and the research: no third call to translate
    assert context(calls[1])["output_locale"] == "zh-Hant"
    assert body["summary"] == "完整的整理：兩個真實狀況，加上一項研究。"
    assert body["digest"]["lead"].startswith("你想的")
    assert [p["label"] for p in body["digest"]["points"]] == ["真實案例", "研究", "近期事件"]
    assert body["digest"]["points"][0]["text"].startswith("**2003 年洛杉磯**")
    # The page labels it 想一想 itself.
    assert body["digest"]["think"] == "把「轉移或旁觀」跟「主動做」放在一起，差在哪裡？"
    en, hans, hant = body["sources"]
    assert (en["url"], en["outlet"], en["title"]) == (EN_PAGE, "en.wikipedia.org", "電車難題")
    assert en["translated_from"] == "en"
    # Proper nouns stay in the original, after the translated name.
    assert "作為與不作為原則（act–omission doctrine）" in en["excerpt"]
    assert hans["translated_from"] == "zh-Hans" and hans["title"].startswith("電車難題")
    # Already in the student's language: the page as cited, not the model's rewording.
    assert hant["translated_from"] is None
    assert (hant["title"], hant["excerpt"]) == ("電車難題的真實版本", "中央社報導……")


def test_an_english_student_reads_english_and_chinese_pages_say_so(client, provider):
    _, replies = provider
    s = setup(client)
    as_locale("en")
    answer = {
        **ANSWER,
        "sources": [
            {"url": EN_PAGE, "language": "en", "title": "Reworded", "excerpt": "Reworded."},
            {
                "url": HANT_PAGE,
                "language": "zh-Hant",
                "title": "The real-world trolley problem",
                "excerpt": "CNA reports …",
            },
        ],
    }
    replies += [SCREEN, found(json.dumps(answer, ensure_ascii=False))]

    body = search(client, s["activity_id"], query="real cases").json()

    en, hans, hant = body["sources"]
    assert (en["title"], en["translated_from"]) == ("Trolley problem", None)
    # The model left this page out: it is shown as cited, without a 譯自.
    assert hans["translated_from"] is None and hans["title"].startswith("有轨电车难题")
    assert (hant["title"], hant["translated_from"]) == ("The real-world trolley problem", "zh-Hant")


def copied(title, excerpt):
    """An answer whose page for EN_PAGE says en but keeps the English: the model did not
    translate it."""
    return {
        **ANSWER,
        "sources": [
            {"url": EN_PAGE, "language": "en", "title": title, "excerpt": excerpt},
            *ANSWER["sources"][1:],
        ],
    }


def test_a_page_the_model_left_in_english_is_translated_afterwards(client, provider):
    calls, replies = provider
    s = setup(client)
    answer = copied("Trolley problem", "This distinction reflects the act–omission doctrine.")
    translation = {
        "pages": [
            {
                "index": 0,
                "language": "en",
                "title": "電車難題",
                "excerpt": "這個區分反映了作為與不作為原則（act–omission doctrine）。",
            }
        ]
    }
    replies += [SCREEN, found(json.dumps(answer, ensure_ascii=False)), translation]

    body = search(client, s["activity_id"], query="主動和不作為有差嗎").json()

    en = body["sources"][0]
    assert (en["title"], en["translated_from"]) == ("電車難題", "en")
    assert en["excerpt"].startswith("這個區分反映了")
    sent = context(calls[2])
    assert sent["output_locale"] == "zh-Hant"
    assert [page["index"] for page in sent["pages"]] == [0]
    assert "web_search" not in calls[2]["options"]


@pytest.mark.parametrize(
    "translation",
    [
        {
            "pages": [
                {"index": 0, "language": "en", "title": "Trolley problem", "excerpt": "Still."}
            ]
        },
        {"pages": []},
        RuntimeError("PROVIDER_TIMEOUT"),
    ],
)
def test_a_page_left_untranslated_is_never_marked_translated(client, provider, translation):
    _, replies = provider
    s = setup(client)
    answer = copied("Trolley problem", "")
    replies += [SCREEN, found(json.dumps(answer, ensure_ascii=False)), translation]

    body = search(client, s["activity_id"], query="主動和不作為有差嗎").json()

    en = body["sources"][0]
    assert body["outcome"] == "results"
    assert (en["title"], en["translated_from"]) == ("Trolley problem", None)


@pytest.mark.parametrize(
    ("text", "locale", "reads"),
    [
        ("電車難題", "zh-Hant", True),
        ("人類基因增強（Human genetic enhancement）", "zh-Hant", True),
        ("Human Enhancement (Stanford Encyclopedia of Philosophy)", "zh-Hant", False),
        ("Trolley problem", "en", True),
        ("有轨电车难题", "en", False),
        ("", "zh-Hant", True),
    ],
)
def test_text_reads_in_the_students_language(text, locale, reads):
    assert research_digest.reads_as(text, locale) is reads


def test_markdown_never_reaches_a_page(client, provider):
    _, replies = provider
    s = setup(client)
    as_locale("zh-Hans")  # the simplified page is the student's own: shown as cited
    replies += [SCREEN, found(json.dumps({**ANSWER, "sources": []}, ensure_ascii=False))]

    body = search(client, s["activity_id"], query="例子").json()

    assert all("**" not in x["title"] + x["excerpt"] for x in body["sources"])
    assert body["sources"][1]["excerpt"].startswith("一个与电车问题近似的实际案例")


def test_a_plain_prose_answer_is_the_summary_as_before(client, provider):
    _, replies = provider
    s = setup(client)
    replies += [
        SCREEN,
        found("研究上有**兩種**看法。[en.wikipedia.org](https://en.wikipedia.org/x)"),
    ]

    body = search(client, s["activity_id"], query="例子").json()

    assert body["outcome"] == "results"
    assert body["digest"] is None
    assert body["summary"] == "研究上有兩種看法。"
    assert body["sources"][0]["title"] == "Trolley problem"
    assert body["sources"][0]["translated_from"] is None


@pytest.mark.parametrize(
    ("text", "summary"),
    [
        # Cut off mid-object: the summary that can still be read.
        ('{"lead": "導語", "summary": "這是整理。", "points": [{"label": "研', "這是整理。"),
        # Valid JSON, but points missing: no card, the summary stays.
        ('{"lead": "導語", "think": "想一想？", "summary": "只有整理。"}', "只有整理。"),
        # In a code block, with a point that says nothing: no card either.
        (
            '```json\n{"lead": "導語", "points": [{"label": "研究", "text": ""}], '
            '"think": "？", "summary": "整理"}\n```',
            "整理",
        ),
    ],
)
def test_a_broken_card_falls_back_to_the_summary(client, provider, text, summary):
    _, replies = provider
    s = setup(client)
    replies += [SCREEN, found(text)]

    body = search(client, s["activity_id"], query="例子").json()

    assert body["outcome"] == "results"
    assert body["digest"] is None
    assert body["summary"] == summary


def test_a_search_kept_before_the_card_still_reads(client, provider):
    s = setup(client)
    with storage.transaction() as db:
        db.add(
            SoloSearch(
                activity_id=s["activity_id"],
                account_id=s["student"]["id"],
                kind="free",
                query="主動造成傷害和袖手不作為有差別嗎",
                outcome="results",
                counted=True,
                result={
                    "search_terms": "作為 不作為",
                    "summary": "舊的整段摘要。",
                    "sources": [
                        {
                            "url": HANS_PAGE,
                            "title": "有轨电车难题",
                            "outlet": "zh.wikipedia.org",
                            "excerpt": "**一个与电车问题近似的实际案例**",
                        }
                    ],
                    "material": None,
                    "suggestions": [],
                    "experts": [],
                },
            )
        )

    (item,) = searches(client, s["activity_id"])["items"]

    assert item["summary"] == "舊的整段摘要。" and item["digest"] is None
    assert item["sources"][0]["excerpt"] == "一个与电车问题近似的实际案例"
    assert item["sources"][0]["translated_from"] is None


@pytest.mark.parametrize(
    ("label", "shown"),
    [
        ("Recent events", "Recent events"),
        ("Argumentos de la oposici", "Argumentos de la oposici"),  # 24 letters
        ("Reasons people give against it", "Reasons people give…"),  # after a whole word
        ("很長" * 20, "很長" * 11 + "很…"),
    ],
)
def test_a_long_label_is_shortened_and_never_costs_the_card(client, provider, label, shown):
    _, replies = provider
    s = setup(client)
    answer = {**ANSWER, "points": [{"label": label, "text": "內容"}, ANSWER["points"][1]]}
    replies += [SCREEN, found(json.dumps(answer, ensure_ascii=False))]

    digest = search(client, s["activity_id"], query="例子").json()["digest"]

    assert [p["label"] for p in digest["points"]] == [shown, "研究"]
    assert len(shown) <= research_digest.LABEL
    listed = searches(client, s["activity_id"])["items"][0]["digest"]
    assert listed == digest


def test_the_prompts_ask_for_labels_within_the_limit():
    research_prompt = template("student_research")
    assert "二到六個字的類別" in research_prompt  # Chinese labels stay short
    for text in (research_prompt, template("source_translation")):
        assert f"最多 {research_digest.LABEL} 個字母" in text


def test_the_research_prompt_writes_everything_in_the_students_language():
    text = template("student_research")
    for field in ("lead", "points", "think", "summary", "sources", "language", "excerpt"):
        assert field in text, field
    assert "output_locale 的語言與字體寫" in text
    assert "專有名詞保留原文" in text
    assert "國籍、族裔" in text  # no identity the issue does not need


def test_a_proper_noun_kept_in_the_original_is_not_taken_for_a_leak():
    assert not iron_rules.leaks("這個區分反映了作為與不作為原則（act–omission doctrine）。")


@pytest.mark.parametrize(
    ("tag", "shown"),
    [
        ("en-US", "en"),
        ("zh-TW", "zh-Hant"),
        ("zh_Hans_CN", "zh-Hans"),
        ("ZH-hk", "zh-Hant"),
        ("??", ""),
    ],
)
def test_page_languages_are_named_as_shown(tag, shown):
    assert research_digest.language(tag) == shown


def test_plain_drops_markdown_but_keeps_words():
    assert research_digest.plain(
        "## 標題\n- **粗體** 與 `code` 和 [連結文字](https://x.org/a)"
    ) == ("標題 粗體 與 code 和 連結文字")
    assert research_digest.emphasis_only("**關鍵** 與 *斜體* 與 [cnn.com](https://cnn.com/a)") == (
        "**關鍵** 與 斜體 與"
    )
