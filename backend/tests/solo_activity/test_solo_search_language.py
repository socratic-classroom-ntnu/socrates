"""查一查 is shown in the language the page is read in: what the AI wrote itself is checked last.

Text in another language is translated once, in the same source_translation call as the pages left
untranslated; the other Chinese script is converted without the AI; an answer already in the
reader's language costs no call. A translation that fails loses nothing that was found.
"""

import json

import pytest

from app.modules.solo_activity import research, research_language
from tests.solo_activity import test_solo_search_digest as digesting
from tests.solo_activity import test_solo_search_time as timing
from tests.solo_activity import test_solo_searches as searching
from tests.solo_activity.test_solo_attempts_api import setup

SCREEN, context, search = searching.SCREEN, searching.context, searching.search
as_locale = digesting.as_locale
provider = searching.provider  # the scripted provider fixture
timed = timing.timed  # the scripted provider with a clock

NEWS = "https://www.bbc.com/news/1"
CARDS = {
    "zh-Hant": {
        "lead": "這裡有一個真實的案例，和你想查的事有關。",
        "points": [
            {"label": "真實案例", "text": "**調度員**把失控的列車換到另一條軌道。"},
            {"label": "研究", "text": "多數人願意拉桿，卻不願意親手推人。"},
        ],
        "think": "這兩種做法對你來說差在哪裡？",
        "summary": "完整的整理：一個真實案例，還有一項關於選擇的研究。",
    },
    "zh-Hans": {
        "lead": "这里有一个真实的案例，和你想查的事有关。",
        "points": [
            {"label": "真实案例", "text": "**调度员**把失控的列车换到另一条轨道。"},
            {"label": "研究", "text": "多数人愿意拉杆，却不愿意亲手推人。"},
        ],
        "think": "这两种做法对你来说差在哪里？",
        "summary": "完整的整理：一个真实案例，还有一项关于选择的研究。",
    },
    "en": {
        "lead": "Here is a real case that is close to what you want to look up.",
        "points": [
            {
                "label": "Real case",
                "text": "A **dispatcher** moved a runaway train to a new track.",
            },
            {"label": "Research", "text": "Most people would pull the lever but not push a man."},
        ],
        "think": "What is the difference between the two for you?",
        "summary": "In full: a real case, and a study of what people choose in it.",
    },
    "es": {
        "lead": "Hay un caso real que se parece a lo que quieres buscar.",
        "points": [
            {
                "label": "Caso real",
                "text": "Un **operador** desvió el tren sin control a otra vía.",
            },
            {"label": "Estudio", "text": "La mayoría tira de la palanca, pero no empuja a nadie."},
        ],
        "think": "¿Cuál es la diferencia entre las dos para ti?",
        "summary": "En resumen: un caso real y un estudio de lo que la gente elige.",
    },
}
# A page's title and excerpt in each reader's language: nothing left to translate there.
PAGES = {
    "zh-Hant": ("電車難題", "一則關於電車的報導。"),
    "zh-Hans": ("电车难题", "一则关于电车的报道。"),
    "en": ("The trolley problem", "A report on the trolley problem."),
    "es": ("El dilema del tranvía", "Un reportaje sobre el dilema del tranvía."),
}


def answer(card, page_locale):
    title, excerpt = PAGES[page_locale]
    return {
        "text": json.dumps(card, ensure_ascii=False),
        "sources": [{"url": NEWS, "title": title, "quote": excerpt}],
    }


def texts_of(card):
    return research_language.card_texts(card["summary"], card)


def translation(card, *without):
    said = [{"id": k, "text": v} for k, v in texts_of(card).items() if k not in without]
    return {"pages": [], "texts": said}


def shown(body):
    return {**(body["digest"] or {}), "summary": body["summary"]}


def look_up(client, locale, **body):
    s = setup(client)
    as_locale(locale)
    response = search(client, s["activity_id"], **(body or {"query": "電車難題的例子"}))
    assert response.status_code == 201, response.text
    assert response.json()["outcome"] == "results" and response.json()["counted"] is True
    return response.json()


@pytest.mark.parametrize("locale", CARDS)
def test_an_answer_already_in_the_readers_language_costs_no_call(client, provider, locale):
    calls, replies = provider
    replies += [SCREEN, answer(CARDS[locale], locale)]
    assert shown(look_up(client, locale)) == CARDS[locale]
    assert len(calls) == 2


@pytest.mark.parametrize("kind", ["news", "opposing", "free"])
@pytest.mark.parametrize(
    ("written", "locale"),
    [("zh-Hant", "en"), ("zh-Hant", "es"), ("en", "zh-Hant"), ("en", "zh-Hans"), ("en", "es")]
    + [("es", "en")],
)
def test_an_answer_in_another_language_is_translated_once(client, provider, written, locale, kind):
    calls, replies = provider
    replies += [SCREEN, answer(CARDS[written], locale), translation(CARDS[locale])]

    body = look_up(client, locale, kind=kind, query="電車難題的例子")

    assert shown(body) == CARDS[locale]  # as many points, the same **marks**
    assert len(calls) == 3 and "web_search" not in calls[2]["options"]
    sent = context(calls[2])
    assert sent["pages"] == [] and sent["output_locale"] == locale
    assert {t["id"]: t["text"] for t in sent["texts"]} == texts_of(CARDS[written])


@pytest.mark.parametrize(("written", "locale"), [("zh-Hans", "zh-Hant"), ("zh-Hant", "zh-Hans")])
def test_the_other_chinese_script_is_converted_without_a_call(client, provider, written, locale):
    calls, replies = provider
    replies += [SCREEN, answer(CARDS[written], locale)]
    assert shown(look_up(client, locale)) == CARDS[locale]
    assert len(calls) == 2


def test_the_answer_and_a_page_left_untranslated_share_one_call(client, provider):
    calls, replies = provider
    page = {"index": 0, "language": "zh-Hant", "title": PAGES["en"][0], "excerpt": PAGES["en"][1]}
    replies += [
        SCREEN,
        answer(CARDS["zh-Hant"], "zh-Hant"),
        {**translation(CARDS["en"]), "pages": [page]},
    ]
    body = look_up(client, "en")
    assert shown(body) == CARDS["en"]
    assert (body["sources"][0]["title"], body["sources"][0]["translated_from"]) == (
        PAGES["en"][0],
        "zh-Hant",
    )
    assert len(calls) == 3


@pytest.mark.parametrize(
    "reply",
    [
        RuntimeError("PROVIDER_TIMEOUT"),
        {"pages": [], "texts": []},
        # Sent back in the language it was in: not taken for a translation.
        translation(CARDS["zh-Hant"]),
    ],
)
def test_a_failed_translation_keeps_what_was_found(client, provider, reply):
    calls, replies = provider
    replies += [SCREEN, answer(CARDS["zh-Hant"], "en"), reply]
    assert shown(look_up(client, "en")) == CARDS["zh-Hant"]
    assert len(calls) == 3


def test_only_the_summary_translated_is_shown_without_the_card(client, provider):
    _, replies = provider
    replies += [
        SCREEN,
        answer(CARDS["zh-Hant"], "en"),
        translation(CARDS["en"], "lead", "point_1"),
    ]
    body = look_up(client, "en")
    assert body["digest"] is None and body["summary"] == CARDS["en"]["summary"]


def test_only_the_card_translated_gives_its_words_as_the_summary(client, provider):
    _, replies = provider
    replies += [SCREEN, answer(CARDS["zh-Hant"], "en"), translation(CARDS["en"], "summary")]
    body = look_up(client, "en")
    assert body["digest"]["points"] == CARDS["en"]["points"]
    assert body["summary"].startswith(CARDS["en"]["lead"]) and "**" not in body["summary"]


def test_a_prose_answer_in_another_language_is_translated_too(client, provider):
    _, replies = provider
    prose = {**answer({}, "en"), "text": CARDS["zh-Hant"]["summary"]}
    said = {"pages": [], "texts": [{"id": "summary", "text": CARDS["en"]["summary"]}]}
    replies += [SCREEN, prose, said]
    body = look_up(client, "en")
    assert body["digest"] is None and body["summary"] == CARDS["en"]["summary"]


def test_a_search_without_sources_is_not_translated(client, provider):
    calls, replies = provider
    s = setup(client)
    as_locale("en")
    replies += [SCREEN, {**answer(CARDS["zh-Hant"], "en"), "sources": []}]
    assert search(client, s["activity_id"], query="例子").json()["outcome"] == "empty"
    assert len(calls) == 2


# ---- the clock -------------------------------------------------------------------------------


def test_no_translation_is_started_without_time_for_it(client, timed, monkeypatch):
    clock, calls, replies = timed
    started = clock.now
    # The first screen fails; the search comes back with under POLISH_MIN_SECONDS to run in.
    timing.connections(monkeypatch, 2)
    replies += [(25, RuntimeError("no")), (10, SCREEN), (78, answer(CARDS["zh-Hant"], "en"))]
    body = look_up(client, "en")
    assert shown(body) == CARDS["zh-Hant"] and len(calls) == 3
    assert clock.now - started <= research.REQUEST_SECONDS


def test_a_translation_that_hangs_stops_in_time(client, timed):
    clock, calls, replies = timed
    replies += [(5, SCREEN), (20, answer(CARDS["zh-Hant"], "en")), (timing.HANGS, {})]
    started = clock.now
    assert shown(look_up(client, "en")) == CARDS["zh-Hant"]
    assert len(calls) == 3
    assert clock.now - started == 25 + research.ANSWER_TRANSLATION_SECONDS


# ---- 專家怎麼說 and 名詞解釋 --------------------------------------------------------------------


def test_experts_in_another_language_are_translated(client, provider):
    calls, replies = provider
    said = {
        "name_0": "Philippa Foot",
        "identity_0": "Philosopher",
        "view_0": "She raised the trolley problem and told doing from allowing.",
        "name_1": "某位教授",  # still not in English: the name stays, the rest is taken
        "identity_1": "Ethicist",
        "view_1": "Holds that it is better to save the many.",
    }
    texts = [{"id": k, "text": v} for k, v in said.items()]
    replies += [searching.EXPERTS_SCREEN, searching.EXPERTS_FOUND, {"pages": [], "texts": texts}]

    first, second = look_up(client, "en", kind="experts")["experts"]

    assert (first["name"], first["identity"], first["view"]) == (
        said["name_0"],
        said["identity_0"],
        said["view_0"],
    )
    # The page and its title are the search's own.
    assert (first["url"], first["title"]) == (searching.SEP, "Doing vs. Allowing Harm")
    assert (second["name"], second["identity"]) == ("某位教授", "Ethicist")
    assert len(calls) == 3


def test_experts_stay_when_their_translation_fails(client, provider):
    _, replies = provider
    replies += [searching.EXPERTS_SCREEN, searching.EXPERTS_FOUND, RuntimeError("no")]
    experts = look_up(client, "en", kind="experts")["experts"]
    assert [e["identity"] for e in experts] == ["哲學家", "倫理學者"]


def glossary(term, meaning):
    terms = [{"term": term, "meaning": meaning, "url": NEWS}]
    return {**answer({}, "en"), "text": json.dumps({"terms": terms}, ensure_ascii=False)}


def test_terms_in_another_language_are_translated_within_the_limit(client, provider):
    calls, replies = provider
    rewrite = {"terms": [{"index": 0, "meaning": "看哪個選擇讓最多人過得好。"}]}
    texts = [
        {"id": "term_0", "text": "Utilitarianism（效益主義）"},
        {"id": "meaning_0", "text": "Judging a choice by how many people it helps."},
    ]
    replies += [
        SCREEN,
        glossary("效益主義", "看哪個選擇讓最多人過得好。"),
        rewrite,
        {"pages": [], "texts": texts},
    ]
    (item,) = look_up(client, "en", kind="terms")["glossary"]
    assert (item["term"], item["meaning"]) == (texts[0]["text"], texts[1]["text"])
    assert len(calls) == 4


def test_a_translated_meaning_over_the_limit_is_not_taken(client, provider):
    _, replies = provider
    meaning = "看哪個選擇讓最多人過得好。"
    texts = [{"id": "meaning_0", "text": "the " * 30}]
    replies += [
        SCREEN,
        glossary("Utilitarianism", meaning),
        RuntimeError("no"),
        {"pages": [], "texts": texts},
    ]
    assert look_up(client, "en", kind="terms")["glossary"][0]["meaning"] == meaning


def test_a_rewrite_that_changed_language_gives_way_to_the_searchs_own_words(client, provider):
    calls, replies = provider
    meaning = "Judging a choice by how many people it helps."
    rewrite = {"terms": [{"index": 0, "meaning": "看哪個選擇讓最多人過得好。"}]}
    replies += [SCREEN, glossary("Utilitarianism", meaning), rewrite]
    assert look_up(client, "en", kind="terms")["glossary"][0]["meaning"] == meaning
    assert len(calls) == 3


# ---- what counts as another language ---------------------------------------------------------


@pytest.mark.parametrize(
    ("key", "text", "locale"),
    [
        ("lead", "John Stuart Mill 與 Jeremy Bentham 主張效益", "zh-Hant"),
        ("point_0", "Google DeepMind 推出 AlphaFold 3", "zh-Hant"),
        ("point_0", "用ChatGPT寫作業算作弊嗎", "zh-Hant"),
        ("lead", "義務論（deontological ethics, the study of duty）看的是行為本身。", "zh-Hant"),
        ("lead", "原文寫的是「义务论」這個詞。", "zh-Hant"),
        ("name_0", "Peter Singer", "zh-Hant"),
        ("term_0", "deepfake", "zh-Hans"),
        ("label_0", "AI", "zh-Hant"),
        ("identity_0", "OpenAI CEO", "zh-Hant"),
        ("term_0", "Utilitarianism（效益主義）", "en"),
        ("name_0", "Chien Yung-hsiang (錢永祥)", "en"),
        ("view_0", "The philosopher asks what we owe to «los otros que no son de la casa».", "en"),
        ("lead", "Rawls escribió A Theory of Justice, que trata de la justicia.", "es"),
        ("label_0", "Research", "es"),
    ],
)
def test_names_kept_in_the_original_are_not_another_language(key, text, locale):
    assert research_language.foreign({key: text}, locale) == {}
    assert research_language.own_script(text, locale) == text


@pytest.mark.parametrize(
    ("key", "text", "locale"),
    [
        ("lead", "Utilitarianism says the best act helps the most people.", "zh-Hant"),
        ("label_0", "Research", "zh-Hant"),
        ("identity_0", "哲學家", "en"),
        ("term_0", "效益主義", "es"),
        ("lead", "This is what the study says about the choice.", "es"),
        ("think", "¿Qué harías tú en su lugar?", "en"),
    ],
)
def test_text_in_another_language_is_told(key, text, locale):
    assert research_language.foreign({key: text}, locale) == {key: text}


def test_a_script_is_converted_by_character_only():
    # Not 程式正義, as the converter that also swaps words would write.
    assert research_language.own_script("程序正义很重要", "zh-Hant") == "程序正義很重要"


def test_a_translated_label_over_the_limit_is_shortened():
    texts = {"label_0": "反對的理由"}
    said = {"label_0": "Reasons people give against it"}
    adopted = research_language.adopt(texts, texts, said, "en")
    assert adopted == {"label_0": "Reasons people give…"}


def test_marks_the_translation_added_are_dropped():
    texts = {"point_0": "**調度員**把列車換到另一條軌道。"}
    said = {"point_0": "A **dispatcher** moved the **train** to a new track."}
    assert research_language.adopt(texts, texts, said, "en") == {
        "point_0": "A dispatcher moved the train to a new track."
    }


# ---- the media's names -----------------------------------------------------------------------

CNA_NAMES = [("zh-Hant", "中央社"), ("zh-Hans", "中央社"), ("en", "Central News Agency")]


@pytest.mark.parametrize(("locale", "name"), CNA_NAMES)
def test_a_page_without_a_title_goes_by_its_outlets_name(client, provider, locale, name):
    calls, replies = provider
    cna = {"url": searching.CNA, "title": "中央社", "quote": ""}
    replies += [SCREEN, {**answer(CARDS[locale], locale), "sources": [cna]}]
    (source,) = look_up(client, locale)["sources"]
    assert (source["outlet"], source["title"]) == (name, name)
    assert len(calls) == 2  # the name is not a text to translate


def test_kept_searches_name_the_outlet_for_whoever_reads_now(client, provider):
    _, replies = provider
    s = setup(client)
    times = {"url": "https://www.nytimes.com/1", "title": "A report", "quote": "摘錄。"}
    found = {**answer(CARDS["zh-Hant"], "zh-Hant"), "sources": [times]}
    replies += [SCREEN, found]
    replies += [searching.EXPERTS_SCREEN, searching.EXPERTS_FOUND]
    first = search(client, s["activity_id"], query="例子").json()
    assert first["sources"][0]["outlet"] == "紐約時報"
    assert (
        search(client, s["activity_id"], kind="experts").json()["experts"][1]["title"] == "中央社"
    )

    as_locale("en")
    by_kind = {i["kind"]: i for i in searching.searches(client, s["activity_id"])["items"]}

    assert by_kind["free"]["sources"][0]["outlet"] == "The New York Times"
    assert by_kind["free"]["sources"][0]["title"] == "A report"
    expert = by_kind["experts"]["experts"][1]
    assert (expert["outlet"], expert["title"]) == ("Central News Agency",) * 2
