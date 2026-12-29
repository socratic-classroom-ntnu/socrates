"""查一查 (POST/GET /solo/activities/{id}/searches): a student looks things up beside the dialogue.

The provider is scripted: each call pops the next reply (the screen first, then the search), and
the call's options (web search) are recorded. Only searches that found something count toward
the limit; a request for the answer is turned back without searching; a failed search is not kept.
"""

import asyncio
import json

import pytest
from sqlalchemy import delete, func, select

from app.modules.ai_providers import classroom_gateway
from app.modules.course_management import draft_materials
from app.modules.course_management.draft_materials import Fetched, LinkRefused
from app.modules.course_management.repositories import ActivityMaterial, Enrollment
from app.modules.platform import storage
from app.modules.solo_activity import research, research_digest
from app.modules.solo_activity.contracts import SEARCH_LIMIT
from app.modules.solo_activity.enrollment_records import HOOK
from app.modules.solo_activity.repositories import SoloSearch
from tests.course_management.conftest import switch, user
from tests.course_management.test_activities_api import act
from tests.course_management.test_activity_materials import add_link, choose
from tests.solo_activity.test_solo_attempts_api import join, ok, setup

SCREEN = {
    "own_thinking": 0,
    "off_topic": 0,
    "query": "電車難題 真實案例",
    "suggestions": ["電車難題 判決"],
}
DECLINE = {"own_thinking": 1, "off_topic": 0, "query": "", "suggestions": []}
FOUND = {
    "text": "研究團隊用線上遊戲收集了許多國家的選擇，多數人傾向救較多的人，但各地差異明顯。",
    "sources": [
        {
            "url": "https://www.nature.com/articles/s41586-018-0637-6",
            "title": "The Moral Machine experiment",
            "quote": "多數人傾向救較多的人。",
        },
        # The same page under another host prefix and a tracking parameter: one source.
        {
            "url": "https://nature.com/articles/s41586-018-0637-6/?utm_source=x",
            "title": "The Moral Machine experiment",
            "quote": "另一段",
        },
        {"url": "https://www.cna.com.tw/news/1", "title": "", "quote": "報告主張……"},
    ],
}
NOTHING = {"text": "沒有找到。", "sources": []}


@pytest.fixture
def provider(monkeypatch):
    calls: list[dict] = []
    replies: list = []

    async def generate(binding, messages, schema, on_delta, **options):
        calls.append({"messages": messages, "schema": schema, "options": options})
        reply = replies.pop(0)
        if reply == "hang":
            await asyncio.sleep(5)
        if isinstance(reply, Exception):
            raise reply
        if callable(reply):
            reply = reply()
        return json.loads(json.dumps(reply)), {"provider": binding["adapter"]}

    monkeypatch.setattr(classroom_gateway, "generate", generate)
    return calls, replies


def context(call):
    return json.loads(call["messages"][-1]["content"])


def search(client, activity_id, **body):
    return client.post(f"/api/v2/solo/activities/{activity_id}/searches", json=body)


def searches(client, activity_id):
    return ok(client.get(f"/api/v2/solo/activities/{activity_id}/searches"))


def kept() -> int:
    with storage.transaction() as db:
        return db.scalar(select(func.count()).select_from(SoloSearch))


def test_a_search_finds_sources_and_counts(client, provider):
    calls, replies = provider
    s = setup(client)
    replies += [SCREEN, FOUND]

    response = search(client, s["activity_id"], query="有沒有真的發生過的例子？")

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["outcome"] == "results" and body["counted"] is True
    assert body["search_terms"] == "電車難題 真實案例"
    assert body["summary"].startswith("研究團隊")
    assert [(x["title"], x["outlet"]) for x in body["sources"]] == [
        ("The Moral Machine experiment", "nature.com"),
        ("中央社", "中央社"),
    ]
    assert body["material"] is None
    screen, found = calls
    sent = context(screen)
    assert sent["student_query"] == "有沒有真的發生過的例子？"
    assert sent["scenario"] and sent["search_kind"] == "free"
    assert "web_search" not in screen["options"]
    assert context(found)["search_query"] == "電車難題 真實案例"
    assert "student_query" not in context(found)
    assert found["options"]["web_search"]["max_uses"] == research.SEARCH_USES

    listed = searches(client, s["activity_id"])
    assert (listed["limit"], listed["used"]) == (SEARCH_LIMIT, 1)
    assert [item["id"] for item in listed["items"]] == [body["id"]]


def test_a_suggested_direction_needs_no_words(client, provider):
    calls, replies = provider
    s = setup(client)
    replies += [SCREEN, FOUND]
    response = search(client, s["activity_id"], kind="news")
    assert response.status_code == 201, response.text
    assert context(calls[0])["search_kind"] == "news"
    assert search(client, s["activity_id"], kind="free").status_code == 422


def test_an_uncited_page_shows_the_excerpt_the_model_took_from_it(client, provider):
    _, replies = provider
    s = setup(client)
    answer = {
        "summary": "賀建奎事件引發爭議。",
        "sources": [
            {
                "url": "https://www.cna.com.tw/news/1",
                "language": "zh-Hant",
                "title": "中央社報導",
                "excerpt": "基因編輯嬰兒引發各界批評。",
            }
        ],
    }
    replies += [
        SCREEN,
        {
            "text": json.dumps(answer, ensure_ascii=False),
            "sources": [
                {"url": "https://www.cna.com.tw/news/1", "title": "中央社報導", "quote": ""}
            ],
        },
    ]
    body = search(client, s["activity_id"], kind="news").json()
    assert body["outcome"] == "results"
    assert body["sources"][0]["excerpt"] == "基因編輯嬰兒引發各界批評。"


def test_an_empty_screen_and_box_search_the_activitys_title(client, provider):
    calls, replies = provider
    s = setup(client)
    replies += [{"own_thinking": 0, "off_topic": 0, "query": "", "suggestions": []}, FOUND]
    body = search(client, s["activity_id"], kind="news").json()
    assert body["search_terms"] and context(calls[1])["search_query"] == body["search_terms"]


@pytest.mark.parametrize("kind", ["news", "opposing", "terms"])
def test_a_suggested_direction_is_never_turned_back(client, provider, kind):
    """A model that reads the scenario's own question (你會扳動拉桿嗎？) as the student's asks
    nothing of them: a direction picked without words is searched anyway."""
    calls, replies = provider
    s = setup(client)
    replies += [DECLINE, TERMS_FOUND if kind == "terms" else FOUND]
    body = search(client, s["activity_id"], kind=kind).json()
    assert body["outcome"] == "results" and body["counted"] is True
    # The screen gave no terms: the activity's title is searched.
    assert body["search_terms"] and context(calls[1])["search_query"] == body["search_terms"]


@pytest.mark.parametrize(
    "words", ["什麼是基因編輯", "功利主義是什麼意思", "有真的發生過嗎", "反對的人有什麼理由"]
)
def test_looking_up_a_term_or_a_fact_is_searched(client, provider, words):
    _, replies = provider
    s = setup(client)
    replies += [SCREEN, FOUND]
    body = search(client, s["activity_id"], query=words).json()
    assert body["outcome"] == "results"


@pytest.mark.parametrize("kind", ["free", "terms", "news", "opposing"])
def test_typed_words_asking_for_the_answer_are_still_turned_back(client, provider, kind):
    calls, replies = provider
    s = setup(client)
    replies.append(DECLINE)
    body = search(client, s["activity_id"], kind=kind, query="我該選哪一邊？幫我寫答案").json()
    assert body["outcome"] == "declined" and body["counted"] is False
    assert len(calls) == 1


def test_experts_picked_alone_are_never_turned_back(client, provider):
    _, replies = provider
    s = setup(client)
    replies += [DECLINE, EXPERTS_FOUND]
    body = search(client, s["activity_id"], kind="experts").json()
    assert body["outcome"] == "results" and len(body["experts"]) == 2


def test_asking_for_the_answer_is_turned_back_without_a_search(client, provider):
    calls, replies = provider
    s = setup(client)
    replies.append(DECLINE)

    body = search(client, s["activity_id"], query="所以到底要不要扳？告訴我答案").json()

    assert body["outcome"] == "declined" and body["counted"] is False
    assert body["sources"] == [] and body["summary"] == ""
    assert len(calls) == 1
    assert searches(client, s["activity_id"])["used"] == 0


def test_nothing_found_offers_other_words_and_does_not_count(client, provider):
    _, replies = provider
    s = setup(client)
    replies += [SCREEN, NOTHING]
    body = search(client, s["activity_id"], query="很冷門的東西").json()
    assert body["outcome"] == "empty" and body["counted"] is False
    assert body["suggestions"] == ["電車難題 判決"]
    assert searches(client, s["activity_id"])["used"] == 0


def test_a_failed_search_is_not_kept(client, provider):
    _, replies = provider
    s = setup(client)
    replies += [SCREEN, RuntimeError("provider down")]
    response = search(client, s["activity_id"], query="例子")
    assert response.status_code == 502
    assert response.json() == {"detail": "SOLO_SEARCH_FAILED"}
    assert kept() == 0


def test_a_failed_screen_is_not_kept(client, provider):
    _, replies = provider
    s = setup(client)
    replies.append(RuntimeError("provider down"))
    assert search(client, s["activity_id"], query="例子").status_code == 502
    assert kept() == 0


def test_the_limit_stops_more_searches(client, provider):
    calls, _ = provider
    s = setup(client)
    with storage.transaction() as db:
        for _ in range(SEARCH_LIMIT):
            db.add(
                SoloSearch(
                    activity_id=s["activity_id"],
                    account_id=s["student"]["id"],
                    kind="free",
                    query="例子",
                    outcome="results",
                    counted=True,
                    result={},
                )
            )
    response = search(client, s["activity_id"], query="再查一次")
    assert response.status_code == 429
    assert response.json() == {"detail": "SOLO_SEARCH_LIMIT"}
    assert calls == []
    assert searches(client, s["activity_id"])["used"] == SEARCH_LIMIT


def test_an_ended_activity_takes_no_search_but_still_lists_them(client, provider):
    _, replies = provider
    s = setup(client)
    replies += [SCREEN, FOUND]
    assert search(client, s["activity_id"], query="例子").status_code == 201
    switch(client, s["teacher"])
    assert act(client, s["activity_id"], "end_now").status_code == 200
    switch(client, s["student"])

    response = search(client, s["activity_id"], query="再查一次")
    assert response.status_code == 409
    assert response.json() == {"detail": "ACTIVITY_ENDED"}
    assert len(searches(client, s["activity_id"])["items"]) == 1


# ---- 老師的資料 a search pointed at --------------------------------------------------------

HANDOUT_URL = "https://course.example.org/week3"
HANDOUT_PAGE = (
    "<html><head><title>第 3 週講義</title></head><body><article><h1>第 3 週講義</h1>"
    "<p>電車難題有沒有真實案例？法院審過類似的情況：為了救多數人而犧牲一個人。</p>"
    "<p>效益主義只看結果，五條命多於一條命。</p>"
    "</article></body></html>"
).encode()


@pytest.fixture
def handout(client, monkeypatch):
    """Adds the 第 3 週講義 link to an activity, visible or hidden, as the teacher; returns its id."""
    served = {HANDOUT_URL: ("text/html", HANDOUT_PAGE, {})}

    async def fetch(url, limit=draft_materials.LINK_BYTES, *, follow=True):
        if url not in served:
            raise LinkRefused("fetch_failed")
        kind, body, headers = served[url]
        return Fetched(url, kind, body, None, frame_headers=headers)

    monkeypatch.setattr(draft_materials, "fetch", fetch)

    def add(s, *, visible=True):
        switch(client, s["teacher"])
        response = add_link(client, s["course"]["id"], HANDOUT_URL)
        assert response.status_code == 201, response.text
        material_id = response.json()["id"]
        as_teacher(client, s, [{"id": material_id, "visible": visible}])
        return material_id

    return add


def as_teacher(client, s, items):
    switch(client, s["teacher"])
    response = choose(client, s["activity_id"], items)
    assert response.status_code == 200, response.text
    switch(client, s["student"])


def test_a_search_points_at_the_matching_passage_and_keeps_only_its_id(client, provider, handout):
    _, replies = provider
    s = setup(client)
    material_id = handout(s)
    replies += [SCREEN, FOUND]
    body = search(client, s["activity_id"], query="有沒有真的發生過的例子？").json()
    assert body["material"]["material_id"] == material_id
    assert body["material"]["title"] == "第 3 週講義"
    assert "真實案例" in body["material"]["excerpt"]
    assert searches(client, s["activity_id"])["items"][0]["material"] == body["material"]
    with storage.transaction() as db:
        assert db.get(SoloSearch, body["id"]).result["material"] == {"material_id": material_id}


def test_a_material_the_teacher_removed_is_no_longer_pointed_at(client, provider, handout):
    _, replies = provider
    s = setup(client)
    handout(s)
    replies += [SCREEN, FOUND]
    found = search(client, s["activity_id"], query="有沒有真的發生過的例子？").json()
    assert found["material"] is not None
    as_teacher(client, s, [])
    assert searches(client, s["activity_id"])["items"][0]["material"] is None


def test_a_material_no_longer_shown_to_students_is_no_longer_pointed_at(client, provider, handout):
    _, replies = provider
    s = setup(client)
    material_id = handout(s)
    replies += [SCREEN, FOUND]
    found = search(client, s["activity_id"], query="有沒有真的發生過的例子？").json()
    assert found["material"] is not None
    as_teacher(client, s, [{"id": material_id, "visible": False}])
    assert searches(client, s["activity_id"])["items"][0]["material"] is None
    # Shown again: the passage is found again in the material as it is.
    as_teacher(client, s, [{"id": material_id, "visible": True}])
    assert searches(client, s["activity_id"])["items"][0]["material"] == found["material"]


def test_a_material_hidden_mid_search_is_not_pointed_at(client, provider, handout):
    _, replies = provider
    s = setup(client)
    material_id = handout(s)

    def hidden_then_found():
        with storage.transaction() as db:
            db.get(ActivityMaterial, material_id).visible = False
        return FOUND

    replies += [SCREEN, hidden_then_found]
    body = search(client, s["activity_id"], query="有沒有真的發生過的例子？").json()
    assert body["material"] is None


def test_a_passage_kept_before_is_not_shown_and_its_material_is_read_again(
    client, provider, handout
):
    """Searches kept before the id-only rule carry the passage itself: its words are not shown,
    only the material it names is read again."""
    _, replies = provider
    s = setup(client)
    replies += [SCREEN, FOUND, SCREEN, FOUND]
    gone = search(client, s["activity_id"], query="例子").json()
    material_id = handout(s)
    still = search(client, s["activity_id"], query="別的例子").json()
    with storage.transaction() as db:
        for found, named in ((gone, "removed-long-ago"), (still, material_id)):
            row = db.get(SoloSearch, found["id"])
            stale = {"material_id": named, "title": "舊標題", "excerpt": "老師早已拿掉的一段"}
            row.result = {**row.result, "material": stale}
    items = {item["id"]: item for item in searches(client, s["activity_id"])["items"]}
    assert items[gone["id"]]["material"] is None
    shown = items[still["id"]]["material"]
    assert shown["title"] == "第 3 週講義" and "真實案例" in shown["excerpt"]


def test_an_ended_activitys_searches_no_longer_point_at_the_deleted_materials(
    client, provider, handout
):
    _, replies = provider
    s = setup(client)
    handout(s)
    replies += [SCREEN, FOUND]
    search(client, s["activity_id"], query="例子")
    assert searches(client, s["activity_id"])["items"][0]["material"] is not None
    switch(client, s["teacher"])
    act(client, s["activity_id"], "end_now")
    switch(client, s["student"])
    assert searches(client, s["activity_id"])["items"][0]["material"] is None


def test_without_a_connection_that_can_search_nothing_is_called(client, provider, monkeypatch):
    calls, _ = provider
    s = setup(client)
    monkeypatch.setattr(research, "supports_web_search", lambda binding: False)
    response = search(client, s["activity_id"], query="例子")
    assert response.status_code == 424
    assert response.json() == {"detail": "SOLO_SEARCH_UNAVAILABLE"}
    assert calls == []


def test_a_follow_up_carries_the_search_before_it(client, provider):
    calls, replies = provider
    s = setup(client)
    replies += [SCREEN, FOUND, SCREEN, FOUND]
    first = search(client, s["activity_id"], query="例子").json()
    response = search(client, s["activity_id"], query="那醫院呢？", after=first["id"])
    assert response.status_code == 201, response.text
    previous = context(calls[2])["previous"]
    assert previous["query"] == "電車難題 真實案例"
    assert previous["summary"].startswith("研究團隊")


def test_searches_are_the_students_own(client, provider):
    _, replies = provider
    s = setup(client)
    replies += [SCREEN, FOUND]
    mine = search(client, s["activity_id"], query="例子").json()

    switch(client, s["teacher"])
    course = s["course"]
    join(client, course, "classmate")
    assert searches(client, s["activity_id"])["items"] == []
    response = search(client, s["activity_id"], query="接著問", after=mine["id"])
    assert response.status_code == 404
    assert response.json() == {"detail": "SOLO_SEARCH_NOT_FOUND"}

    user(client, "outsider")
    assert client.get(f"/api/v2/solo/activities/{s['activity_id']}/searches").status_code == 404


def test_removing_the_student_deletes_their_searches(client, provider):
    _, replies = provider
    s = setup(client)
    replies += [SCREEN, FOUND]
    assert search(client, s["activity_id"], query="例子").status_code == 201
    with storage.transaction() as db:
        HOOK.remove(db, s["course"]["id"], s["student"]["id"])
    assert kept() == 0


def test_a_student_removed_mid_search_keeps_nothing(client, provider):
    _, replies = provider
    s = setup(client)

    def removed_then_found():
        with storage.transaction() as db:
            HOOK.remove(db, s["course"]["id"], s["student"]["id"])
            db.execute(delete(Enrollment).where(Enrollment.account_id == s["student"]["id"]))
        return FOUND

    replies += [SCREEN, removed_then_found]
    assert search(client, s["activity_id"], query="例子").status_code == 404
    assert kept() == 0


# ---- matching the teacher's materials (no AI) ----------------------------------------------

HANDOUT = {
    "id": "m1",
    "title": "第 3 週講義",
    "text": "第一節 效益主義\n效益主義只看結果，五條命多於一條命。\n\n"
    "第二節 做與允許\n親手推人和扳動轉轍器，同樣是一個人死去，許多人覺得兩者並不一樣。",
}


def test_the_passage_sharing_most_words_is_matched():
    found = research.match_material([HANDOUT], "做與允許 親手推人")
    assert found is not None
    assert found["material_id"] == "m1" and "做與允許" in found["excerpt"]


def test_unrelated_words_match_nothing():
    assert research.match_material([HANDOUT], "自駕車 法規 歐盟") is None
    assert research.match_material([HANDOUT], "") is None


def test_deleting_the_account_deletes_their_searches(client, provider):
    _, replies = provider
    s = setup(client)
    replies += [SCREEN, FOUND]
    assert search(client, s["activity_id"], query="例子").status_code == 201
    response = client.request("DELETE", "/api/v2/account", json={"username": "student"})
    assert response.status_code == 200, response.text
    assert kept() == 0


def test_a_search_past_its_time_fails_and_is_not_kept(client, provider, monkeypatch):
    _, replies = provider
    s = setup(client)
    monkeypatch.setattr(research, "REQUEST_SECONDS", 0.2)
    replies += [SCREEN, "hang"]
    response = search(client, s["activity_id"], query="例子")
    assert response.status_code == 502
    assert response.json() == {"detail": "SOLO_SEARCH_FAILED"}
    assert kept() == 0


# ---- 名詞解釋 ------------------------------------------------------------------------------

NATURE = "https://www.nature.com/articles/s41586-018-0637-6"
TERMS_ANSWER = {
    "terms": [
        {
            "term": "效益主義",
            "meaning": "看一件事讓多少人過得更好，來決定它對不對。",
            "url": NATURE,
        },
        {
            "term": "義務論",
            "meaning": "有些事本身就不能做，不管結果多好。",
            "url": "https://www.cna.com.tw/news/1",
        },
        # On no page the search returned: not shown.
        {"term": "編的詞", "meaning": "編的。", "url": "https://fake.example/x"},
        {"term": "效益主義", "meaning": "重複的。", "url": NATURE},
    ],
    "sources": [],
}
TERMS_FOUND = {"text": json.dumps(TERMS_ANSWER, ensure_ascii=False), "sources": FOUND["sources"]}


def test_terms_are_a_glossary_of_short_meanings_on_returned_pages(client, provider):
    calls, replies = provider
    s = setup(client)
    replies += [SCREEN, TERMS_FOUND]

    body = search(client, s["activity_id"], kind="terms").json()

    assert body["outcome"] == "results" and body["counted"] is True
    assert body["glossary"] == [
        {
            "term": "效益主義",
            "meaning": "看一件事讓多少人過得更好，來決定它對不對。",
            "url": NATURE,
        },
        {
            "term": "義務論",
            "meaning": "有些事本身就不能做，不管結果多好。",
            "url": "https://www.cna.com.tw/news/1",
        },
    ]
    # No overview card: the glossary is the answer, the pages are listed under it.
    assert body["digest"] is None and body["summary"] == ""
    assert [x["outlet"] for x in body["sources"]] == ["nature.com", "中央社"]
    research_call = calls[1]
    assert context(research_call)["search_kind"] == "terms"
    assert context(research_call)["student_words"] == ""
    assert research_call["options"]["web_search"]["max_uses"] == research.SEARCH_USES
    listed = searches(client, s["activity_id"])["items"]
    assert listed[0]["glossary"] == body["glossary"]


def test_a_term_the_student_typed_is_passed_on(client, provider):
    calls, replies = provider
    s = setup(client)
    replies += [SCREEN, TERMS_FOUND]
    search(client, s["activity_id"], kind="terms", query="效益主義")
    assert context(calls[1])["student_words"] == "效益主義"


@pytest.mark.parametrize(
    "text",
    [
        json.dumps({"terms": [TERMS_ANSWER["terms"][2]]}, ensure_ascii=False),
        json.dumps({"terms": []}),
        "效益主義是……（不是 JSON）",
    ],
)
def test_terms_on_no_returned_page_are_nothing_found_and_free(client, provider, text):
    _, replies = provider
    s = setup(client)
    replies += [SCREEN, {"text": text, "sources": FOUND["sources"]}]
    body = search(client, s["activity_id"], kind="terms").json()
    assert body["outcome"] == "empty" and body["counted"] is False and body["glossary"] == []


# ---- 名詞解釋：來源對不上的詞單獨補搜一次 ---------------------------------------------

DEON = "https://zh.wikipedia.org/wiki/%E4%B9%89%E5%8A%A1%E8%AE%BA"
MISSED = {
    "terms": [
        {"term": "效益主義", "meaning": "看哪個選擇讓最多人過得好。", "url": NATURE},
        # Not a page this search returned: looked up once more on its own.
        {
            "term": "義務論",
            "meaning": "有些事本身就不能做。",
            "url": "https://zh.wikipedia.org/wiki/x",
        },
    ]
}
MISSED_FOUND = {"text": json.dumps(MISSED, ensure_ascii=False), "sources": FOUND["sources"]}


def refill_answer(term="義務論", url=DEON, sources=None):
    answer = {"terms": [{"term": term, "meaning": "不管結果，有些事就是不能做。", "url": url}]}
    return {
        "text": json.dumps(answer, ensure_ascii=False),
        "sources": sources
        if sources is not None
        else [{"url": DEON, "title": "義務論 - 維基百科", "quote": "義務論主張行為本身有對錯。"}],
    }


def test_a_term_whose_page_was_not_returned_is_searched_again_on_its_own(client, provider):
    calls, replies = provider
    s = setup(client)
    replies += [SCREEN, MISSED_FOUND, refill_answer(), RuntimeError("no rewrite")]

    body = search(client, s["activity_id"], kind="terms").json()

    assert body["glossary"] == [
        {"term": "效益主義", "meaning": "看哪個選擇讓最多人過得好。", "url": NATURE},
        {"term": "義務論", "meaning": "不管結果，有些事就是不能做。", "url": DEON},
    ]
    assert DEON in [source["url"] for source in body["sources"]]
    refill = calls[2]
    sent = context(refill)
    assert sent["only_term"] == "義務論" and sent["student_words"] == ""
    assert sent["search_query"].startswith("義務論 ") and len(sent["search_query"]) > 4
    assert refill["options"]["web_search"]["max_uses"] == research.SEARCH_USES
    # Part of the student's one search: one kept, counted once.
    assert body["counted"] is True and kept() == 1


@pytest.mark.parametrize(
    "reply",
    [
        RuntimeError("PROVIDER_TIMEOUT"),
        NOTHING,
        # A page this search did not return either.
        refill_answer(url="https://zh.wikipedia.org/wiki/y"),
        # Another term than the one asked for.
        refill_answer(term="德性倫理學"),
    ],
)
def test_a_refill_that_finds_nothing_leaves_the_term_out_only(client, provider, reply):
    calls, replies = provider
    s = setup(client)
    replies += [SCREEN, MISSED_FOUND, reply, RuntimeError("no rewrite")]

    body = search(client, s["activity_id"], kind="terms").json()

    assert [item["term"] for item in body["glossary"]] == ["效益主義"]
    assert DEON not in [source["url"] for source in body["sources"]]
    # One more search for the term, never a second.
    assert sum(1 for call in calls if "web_search" in call["options"]) == 2


def test_a_refill_is_held_to_the_limit_like_any_meaning(client, provider):
    calls, replies = provider
    s = setup(client)
    long_refill = refill_answer()
    long_refill["text"] = long_refill["text"].replace("不管結果，有些事就是不能做。", LONG)
    rewrite = {
        "terms": [
            {"index": 0, "meaning": "看哪個選擇讓最多人過得好。"},
            {"index": 1, "meaning": LONG},
        ]
    }
    replies += [SCREEN, MISSED_FOUND, long_refill, rewrite, rewrite]

    body = search(client, s["activity_id"], kind="terms").json()

    assert [item["term"] for item in body["glossary"]] == ["效益主義"]
    assert context(calls[3])["terms"][1]["meaning"] == LONG


def test_no_refill_for_a_term_already_shown_under_another_name(client, provider):
    calls, replies = provider
    s = setup(client)
    answer = {
        "terms": [
            {
                "term": "功利主義（效益主義）",
                "meaning": "看哪個選擇讓最多人過得好。",
                "url": NATURE,
            },
            {"term": "效益主義", "meaning": "同一個詞。", "url": "https://zh.wikipedia.org/wiki/x"},
        ]
    }
    found = {"text": json.dumps(answer, ensure_ascii=False), "sources": FOUND["sources"]}
    replies += [SCREEN, found, RuntimeError("no rewrite")]
    body = search(client, s["activity_id"], kind="terms").json()
    assert [item["term"] for item in body["glossary"]] == ["功利主義（效益主義）"]
    assert sum(1 for call in calls if "web_search" in call["options"]) == 1


def test_no_refill_without_time_left(client, provider, monkeypatch):
    calls, replies = provider
    s = setup(client)
    monkeypatch.setattr(research, "REFILL_RESERVE_SECONDS", research.REQUEST_SECONDS)
    replies += [SCREEN, MISSED_FOUND, RuntimeError("no rewrite")]
    body = search(client, s["activity_id"], kind="terms").json()
    assert [item["term"] for item in body["glossary"]] == ["效益主義"]
    assert sum(1 for call in calls if "web_search" in call["options"]) == 1


@pytest.mark.parametrize(
    ("said", "wanted", "same"),
    [
        ("義務論", "義務論", True),
        ("義務倫理學（義務論）", "義務論", True),
        ("Deontology", "義務論（deontology）", True),
        ("德性倫理學", "義務論", False),
        ("道德義務論", "義務論", False),
    ],
)
def test_same_term_reads_names_in_brackets(said, wanted, same):
    assert research._same_term(said, wanted) is same


LONG = "倫理學的一種理論，認為最正確的行為是讓效益達到最大，不考慮動機與手段，只看結果。"  # 40
TWO = "做決定時看哪個選擇讓最多人過得好。不管動機或手段是什麼，只看最後結果怎樣。"  # 37; the first sentence 17


def glossary_of(*meanings):
    terms = [
        {"term": f"詞{i}", "meaning": meaning, "url": NATURE} for i, meaning in enumerate(meanings)
    ]
    return {"text": json.dumps({"terms": terms}, ensure_ascii=False), "sources": FOUND["sources"]}


def test_every_meaning_shown_is_thirty_characters_at_most(client, provider):
    calls, replies = provider
    s = setup(client)
    rewrite = {
        "terms": [
            {"index": 0, "meaning": "做決定時看哪個選擇讓最多人過得好。"},
            {"index": 1, "meaning": TWO},  # still too long: cut after its first sentence
            {"index": 2, "meaning": LONG},  # still too long, no sentence fits: left out
        ]
    }
    again = {"terms": [{"index": 1, "meaning": TWO}, {"index": 2, "meaning": LONG}]}
    replies += [SCREEN, glossary_of(LONG, TWO, LONG + LONG, "有些事本身就不能做。"), rewrite, again]

    body = search(client, s["activity_id"], kind="terms").json()

    shown = {item["term"]: item["meaning"] for item in body["glossary"]}
    assert shown == {
        "詞0": "做決定時看哪個選擇讓最多人過得好。",
        "詞1": "做決定時看哪個選擇讓最多人過得好。",
        "詞3": "有些事本身就不能做。",
    }
    assert all(len(meaning) <= 30 for meaning in shown.values())
    sent = context(calls[2])
    # Every term is said again plainly, not only the long ones; 詞3 kept its own short meaning.
    assert [t["index"] for t in sent["terms"]] == [0, 1, 2, 3]
    assert "web_search" not in calls[2]["options"]
    # The two still over the limit were asked once more, each with its too-long try.
    retried = context(calls[3])["terms"]
    assert [(t["index"], t["previous"]) for t in retried] == [(1, TWO), (2, LONG)]
    assert all("previous" not in t for t in sent["terms"])
    assert len(calls) == 4


def test_a_rewrite_still_too_long_is_asked_again_and_kept(client, provider):
    calls, replies = provider
    s = setup(client)
    first = {
        "terms": [{"index": 0, "meaning": LONG}, {"index": 1, "meaning": "有些事就是不能做。"}]
    }
    second = {"terms": [{"index": 0, "meaning": "只看結果，讓最多人好過就是對的。"}]}
    replies += [SCREEN, glossary_of(LONG + LONG, "有些事本身就不能做。"), first, second]

    body = search(client, s["activity_id"], kind="terms").json()

    assert [item["meaning"] for item in body["glossary"]] == [
        "只看結果，讓最多人好過就是對的。",
        "有些事就是不能做。",
    ]
    retried = context(calls[3])
    assert retried["terms"] == [
        {"index": 0, "term": "詞0", "meaning": LONG + LONG, "previous": LONG}
    ]
    assert len(calls) == 4


def test_no_second_rewrite_when_every_meaning_fits(client, provider):
    calls, replies = provider
    s = setup(client)
    replies += [SCREEN, glossary_of(LONG), {"terms": [{"index": 0, "meaning": "只看結果好不好。"}]}]
    body = search(client, s["activity_id"], kind="terms").json()
    assert [item["meaning"] for item in body["glossary"]] == ["只看結果好不好。"]
    assert len(calls) == 3


def test_a_failed_second_rewrite_falls_back_to_cutting(client, provider):
    _, replies = provider
    s = setup(client)
    first = {"terms": [{"index": 0, "meaning": TWO}]}
    replies += [SCREEN, glossary_of(LONG), first, RuntimeError("PROVIDER_TIMEOUT")]
    body = search(client, s["activity_id"], kind="terms").json()
    assert [item["meaning"] for item in body["glossary"]] == ["做決定時看哪個選擇讓最多人過得好。"]


def test_when_the_rewrite_fails_long_meanings_are_cut_or_left_out(client, provider):
    calls, replies = provider
    s = setup(client)
    replies += [SCREEN, glossary_of(LONG, TWO), RuntimeError("PROVIDER_TIMEOUT")]
    body = search(client, s["activity_id"], kind="terms").json()
    assert [item["meaning"] for item in body["glossary"]] == ["做決定時看哪個選擇讓最多人過得好。"]
    # No connection answered: no second try on the same outage.
    assert len(calls) == 3


def test_no_meaning_within_the_limit_is_nothing_found(client, provider):
    calls, replies = provider
    s = setup(client)
    too_long = {"terms": [{"index": 0, "meaning": LONG}]}
    replies += [SCREEN, glossary_of(LONG), too_long, too_long]
    body = search(client, s["activity_id"], kind="terms").json()
    assert body["outcome"] == "empty" and body["counted"] is False and body["glossary"] == []
    assert len(calls) == 4


def test_a_glossary_kept_before_the_limit_is_held_to_it(client, provider):
    _, replies = provider
    s = setup(client)
    replies += [SCREEN, TERMS_FOUND]
    kept_search = search(client, s["activity_id"], kind="terms").json()
    with storage.transaction() as db:
        row = db.get(SoloSearch, kept_search["id"])
        row.result = {
            **row.result,
            "glossary": [
                {"term": "長", "meaning": LONG, "url": NATURE},
                {"term": "兩句", "meaning": TWO, "url": NATURE},
            ],
        }
    (item,) = searches(client, s["activity_id"])["items"]
    assert item["glossary"] == [
        {"term": "兩句", "meaning": "做決定時看哪個選擇讓最多人過得好。", "url": NATURE}
    ]


def test_a_wikipedia_article_is_one_page_under_every_script_variant():
    keys = {
        research._page_key(url)
        for url in (
            "https://zh.wikipedia.org/zh-tw/%E6%95%88%E7%9B%8A%E4%B8%BB%E7%BE%A9",
            "https://zh.wikipedia.org/zh-hant/效益主義",
            "https://zh.wikipedia.org/wiki/%E6%95%88%E7%9B%8A%E4%B8%BB%E7%BE%A9",
        )
    }
    assert len(keys) == 1
    assert research._page_key("https://zh.wikipedia.org/wiki/A") != research._page_key(
        "https://zh.wikipedia.org/wiki/B"
    )


@pytest.mark.parametrize(
    ("meaning", "fits"),
    [
        ("一" * 29 + "。", True),  # 30 with the full stop
        ("一" * 30 + "。", False),  # 31: punctuation counts
        ("Doing what makes the most people better off.", True),
        (" ".join(["word"] * 21), False),
    ],
)
def test_the_limit_counts_characters_with_punctuation(meaning, fits):
    assert research_digest.meaning_fits(meaning) is fits


def test_a_long_meaning_is_cut_only_after_a_whole_sentence():
    assert research_digest.clipped_meaning(TWO) == "做決定時看哪個選擇讓最多人過得好。"
    assert research_digest.clipped_meaning(LONG) is None


# ---- 專家怎麼說 ------------------------------------------------------------------------------

EXPERTS_SCREEN = {
    "own_thinking": 0,
    "off_topic": 0,
    "query": "電車難題 哲學家 看法",
    "suggestions": [],
}
SEP = "https://plato.stanford.edu/entries/doing-allowing/"
CNA = "https://www.cna.com.tw/news/2"
EXPERTS_ANSWER = {
    "field": "哲學",
    "experts": [
        {
            "name": "菲莉帕・芙特（Philippa Foot）",
            "identity": "哲學家",
            "view": "她提出電車難題，區分**做**與**讓它發生**。",
            "url": SEP,
        },
        {"name": "某位教授", "identity": "倫理學者", "view": "認為救多數人比較好。", "url": CNA},
        # On no page the search returned: made up, not shown.
        {"name": "虛構人物", "identity": "專家", "view": "編的。", "url": "https://fake.example/x"},
        # The same person again: shown once.
        {
            "name": "菲莉帕・芙特（Philippa Foot）",
            "identity": "哲學家",
            "view": "重複。",
            "url": SEP,
        },
        {"name": "", "identity": "哲學家", "view": "沒有名字。", "url": SEP},
    ],
}
EXPERTS_FOUND = {
    "text": json.dumps(EXPERTS_ANSWER, ensure_ascii=False),
    "sources": [
        {"url": SEP, "title": "Doing vs. Allowing Harm", "quote": ""},
        {"url": CNA, "title": "", "quote": ""},
    ],
}


def test_experts_are_searched_and_shown_only_on_pages_the_search_returned(client, provider):
    calls, replies = provider
    s = setup(client)
    replies += [EXPERTS_SCREEN, EXPERTS_FOUND]

    response = search(client, s["activity_id"], kind="experts")

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["outcome"] == "results" and body["counted"] is True
    assert body["experts"] == [
        {
            "name": "菲莉帕・芙特（Philippa Foot）",
            "identity": "哲學家",
            "view": "她提出電車難題，區分做與讓它發生。",
            "url": SEP,
            "outlet": "plato.stanford.edu",
            "title": "Doing vs. Allowing Harm",
        },
        {
            "name": "某位教授",
            "identity": "倫理學者",
            "view": "認為救多數人比較好。",
            "url": CNA,
            "outlet": "中央社",
            "title": "中央社",
        },
    ]
    screen, experts = calls
    assert context(screen)["search_kind"] == "experts"
    assert experts["options"]["web_search"]["max_uses"] == research.SEARCH_USES
    assert context(experts)["search_query"] == "電車難題 哲學家 看法"
    assert "student_query" not in context(experts)
    listed = searches(client, s["activity_id"])["items"]
    assert listed[0]["experts"] == body["experts"]


@pytest.mark.parametrize(
    "answer",
    [
        {"field": "哲學", "experts": []},
        # Everyone named is on a page the search did not return.
        {"field": "哲學", "experts": [EXPERTS_ANSWER["experts"][2]]},
        "不是 JSON 的一段話",
    ],
)
def test_no_expert_on_a_returned_page_is_nothing_found_and_free(client, provider, answer):
    _, replies = provider
    s = setup(client)
    text = answer if isinstance(answer, str) else json.dumps(answer, ensure_ascii=False)
    replies += [EXPERTS_SCREEN, {"text": text, "sources": EXPERTS_FOUND["sources"]}]
    body = search(client, s["activity_id"], kind="experts").json()
    assert body["outcome"] == "empty" and body["counted"] is False and body["experts"] == []
    assert searches(client, s["activity_id"])["used"] == 0


def test_experts_need_a_connection_that_can_search(client, provider, monkeypatch):
    calls, _ = provider
    s = setup(client)
    monkeypatch.setattr(research, "supports_web_search", lambda binding: False)
    response = search(client, s["activity_id"], kind="experts")
    assert response.status_code == 424 and calls == []


def test_asking_the_experts_for_the_answer_is_turned_back(client, provider):
    calls, replies = provider
    s = setup(client)
    replies.append(DECLINE)
    body = search(client, s["activity_id"], kind="experts", query="專家說哪邊是對的？").json()
    assert body["outcome"] == "declined" and body["experts"] == [] and len(calls) == 1


def test_philosophers_is_no_longer_a_direction(client, provider):
    s = setup(client)
    assert search(client, s["activity_id"], kind="philosophers").status_code == 422


# ---- durable quota reservations -----------------------------------------------------------


def seed_results(activity_id, account_id, count):
    with storage.transaction() as db:
        for _ in range(count):
            db.add(
                SoloSearch(
                    activity_id=activity_id,
                    account_id=account_id,
                    kind="free",
                    query="例子",
                    outcome="results",
                    counted=True,
                    result={},
                )
            )


def reserve(s, at=None):
    from app.modules.identity_access.repositories import Account
    from app.modules.solo_activity.contracts import SoloSearchBody

    with storage.transaction() as db:
        return research.prepare(
            db,
            db.get(Account, s["student"]["id"]),
            s["activity_id"],
            SoloSearchBody(query="例子"),
            research.service.now() if at is None else at,
        )


def test_twentieth_result_is_persistent_and_twenty_first_is_rejected(client, provider):
    calls, replies = provider
    s = setup(client)
    assert SEARCH_LIMIT == 20
    seed_results(s["activity_id"], s["student"]["id"], 19)
    replies += [SCREEN, FOUND]
    assert search(client, s["activity_id"], query="最後一次").status_code == 201
    # New read/transaction, as on a page reload: the durable count remains exhausted.
    assert searches(client, s["activity_id"])["used"] == 20
    assert search(client, s["activity_id"], query="更多").json() == {"detail": "SOLO_SEARCH_LIMIT"}
    assert len(calls) == 2


def test_pending_slot_blocks_overbooking_and_is_private(client, provider):
    s = setup(client)
    seed_results(s["activity_id"], s["student"]["id"], 19)
    prepared = reserve(s)
    assert len(searches(client, s["activity_id"])["items"]) == 19
    assert search(client, s["activity_id"], query="另一分頁").status_code == 429
    research._keep(prepared, "results", research._result(), at=research.service.now())
    assert searches(client, s["activity_id"])["used"] == 20


def test_failed_last_slot_can_be_retried(client, provider):
    _, replies = provider
    s = setup(client)
    seed_results(s["activity_id"], s["student"]["id"], 19)
    replies += [SCREEN, RuntimeError("down"), SCREEN, FOUND]
    assert search(client, s["activity_id"], query="先試").status_code == 502
    assert search(client, s["activity_id"], query="再試").status_code == 201
    assert searches(client, s["activity_id"])["used"] == 20


def test_quota_is_separate_for_each_student_and_activity(client, provider):
    from tests.course_management.test_activities_api import create_activity

    _, replies = provider
    s = setup(client)
    seed_results(s["activity_id"], s["student"]["id"], 20)
    switch(client, s["teacher"])
    other = create_activity(client, s["course"]["id"])
    assert act(client, other["id"], "publish").status_code == 200
    switch(client, s["student"])
    replies += [SCREEN, FOUND]
    assert search(client, other["id"], query="另一活動").status_code == 201
    assert searches(client, other["id"])["used"] == 1
    switch(client, s["teacher"])
    join(client, s["course"], "classmate")
    replies += [SCREEN, FOUND]
    assert search(client, s["activity_id"], query="另一學生").status_code == 201
    assert searches(client, s["activity_id"])["used"] == 1


def test_crashed_worker_reservation_expires(client, provider):
    s = setup(client)
    seed_results(s["activity_id"], s["student"]["id"], 19)
    now = research.service.now()
    old = reserve(s, now)
    new = reserve(s, now + research.REQUEST_SECONDS + 61)
    assert old["reservation_id"] != new["reservation_id"]
    with storage.transaction() as db:
        assert db.get(SoloSearch, old["reservation_id"]) is None


def test_private_practice_can_search_with_capable_provider(client, student, at, provider):
    from tests.solo_activity.test_practice_api import start

    _, replies = provider
    started = start(client).json()
    replies += [SCREEN, FOUND]
    response = search(client, started["activity_id"], query="例子")
    assert response.status_code == 201, response.text
    assert searches(client, started["activity_id"])["used"] == 1


def test_cancelled_search_releases_reservation(client, provider, monkeypatch):
    s = setup(client)
    prepared = reserve(s)

    async def cancelled(_):
        raise asyncio.CancelledError

    monkeypatch.setattr(research, "_look_up", cancelled)
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(research.run(prepared, research.service.now))
    assert kept() == 0


def test_concurrent_preparations_cannot_reserve_beyond_twenty(client, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from app.modules.platform.errors import DomainError

    if storage.engine().dialect.name != "postgresql":
        pytest.skip("requires PostgreSQL row locks")
    s = setup(client)
    seed_results(s["activity_id"], s["student"]["id"], 19)
    ready = Barrier(2, timeout=5)

    def attempt():
        ready.wait()
        try:
            return reserve(s)["reservation_id"]
        except DomainError as error:
            return error.code

    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(executor.map(lambda _: attempt(), range(2)))
    assert results.count("SOLO_SEARCH_LIMIT") == 1
    assert kept() == 20


# ---- 哲學家怎麼看 kept before 專家怎麼說 (migration 0042) --------------------------------------


def _run_migration_0042() -> None:
    import importlib.util
    from pathlib import Path

    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    path = (
        Path(research.__file__).resolve().parents[3]
        / "migrations/versions/0043_solo_search_experts.py"
    )
    spec = importlib.util.spec_from_file_location("migration_0042", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    with storage.engine().begin() as connection:
        with Operations.context(MigrationContext.configure(connection)):
            module.upgrade()


def test_a_philosophers_search_kept_before_shows_as_expert_cards(client, provider):
    s = setup(client)
    replies = provider[1]
    replies += [SCREEN, FOUND]
    kept_search = search(client, s["activity_id"], query="例子").json()
    with storage.transaction() as db:
        row = db.get(SoloSearch, kept_search["id"])
        row.kind = "philosophers"
        row.result = {
            "search_terms": "",
            "summary": "",
            "digest": None,
            "sources": [],
            "material": None,
            "suggestions": [],
            "quotes": [
                {"id": "kant-humanity", "application": "有人認為扳動是把人當工具。"},
                {"id": "no-longer-known", "application": ""},
            ],
        }

    _run_migration_0042()

    (item,) = searches(client, s["activity_id"])["items"]
    assert item["kind"] == "experts" and item["outcome"] == "results"
    [kant] = item["experts"]
    assert kant["name"] == "康德" and kant["identity"] == "哲學家・義務論"
    assert kant["view"].endswith("有人認為扳動是把人當工具。")
    assert kant["url"].startswith("https://") and kant["outlet"]


# ---- 來源卡標題轉繁體 ------------------------------------------------------------------------

SIMPLIFIED = {
    "text": "义务论主张行为本身有对错。",
    "sources": [
        {
            "url": "https://zh.wikipedia.org/zh-hans/%E4%B9%89%E5%8A%A1%E4%BC%A6%E7%90%86%E5%AD%A6",
            "title": "义务伦理学 - 维基百科，自由的百科全书",
            "quote": "义务论主张行为本身有对错。",
        },
        {"url": "https://www.nature.com/articles/x", "title": "The Moral Machine", "quote": "q"},
    ],
}


def set_locale(s, locale):
    from app.modules.identity_access.repositories import Account

    with storage.transaction() as db:
        db.get(Account, s["student"]["id"]).locale = locale


def test_source_titles_are_shown_in_traditional_for_a_zh_hant_student(client, provider):
    _, replies = provider
    s = setup(client)
    replies += [SCREEN, SIMPLIFIED, RuntimeError("no translation")]

    body = search(client, s["activity_id"], query="例子").json()

    titles = [source["title"] for source in body["sources"]]
    assert titles == ["義務倫理學 - 維基百科，自由的百科全書", "The Moral Machine"]
    # The link stays the page the search returned.
    assert body["sources"][0]["url"] == SIMPLIFIED["sources"][0]["url"]
    # Kept as the search gave it, shown in Traditional on every read, also of searches kept before.
    with storage.transaction() as db:
        kept_row = db.scalars(select(SoloSearch)).one()
        assert kept_row.result["sources"][0]["title"] == "义务伦理学 - 维基百科，自由的百科全书"
    listed = searches(client, s["activity_id"])["items"][0]["sources"]
    assert [source["title"] for source in listed] == titles


def test_a_zh_hans_student_keeps_simplified_titles(client, provider):
    _, replies = provider
    s = setup(client)
    set_locale(s, "zh-Hans")
    replies += [SCREEN, SIMPLIFIED, RuntimeError("no translation")]
    body = search(client, s["activity_id"], query="例子").json()
    assert body["sources"][0]["title"] == "义务伦理学 - 维基百科，自由的百科全书"


@pytest.mark.parametrize(
    ("text", "locale", "shown"),
    [
        ("软件与信息 - 维基百科", "zh-Hant", "軟體與資訊 - 維基百科"),
        ("義務倫理學 - 維基百科", "zh-Hant", "義務倫理學 - 維基百科"),
        ("Trolley problem - Wikipedia", "zh-Hant", "Trolley problem - Wikipedia"),
        # Japanese is not Simplified Chinese.
        ("トロッコ問題 - 学術", "zh-Hant", "トロッコ問題 - 学術"),
        ("义务伦理学", "zh-Hans", "义务伦理学"),
        ("义务伦理学", "en", "义务伦理学"),
    ],
)
def test_in_script(text, locale, shown):
    assert research_digest.in_script(text, locale) == shown


# ---- 來源卡摘錄 ------------------------------------------------------------------------------

DEON_HANS = "https://zh.wikipedia.org/zh-hans/%E4%B9%89%E5%8A%A1%E4%BC%A6%E7%90%86%E5%AD%A6"
DEON_WIKI = "https://zh.wikipedia.org/wiki/%E4%B9%89%E5%8A%A1%E4%BC%A6%E7%90%86%E5%AD%A6"


def json_found(answer, sources):
    return {"text": json.dumps(answer, ensure_ascii=False), "sources": sources}


def test_one_article_under_two_script_variants_is_one_source(client, provider):
    _, replies = provider
    s = setup(client)
    answer = {
        "summary": "摘要。",
        "sources": [
            {
                "url": DEON_WIKI,
                "language": "zh-Hant",
                "title": "義務倫理學",
                "excerpt": "看行為本身。",
            }
        ],
    }
    returned = [
        {"url": DEON_HANS, "title": "义务伦理学 - 维基百科", "quote": ""},
        {"url": DEON_WIKI, "title": "义务伦理学 - 维基百科", "quote": ""},
    ]
    replies += [SCREEN, json_found(answer, returned)]
    body = search(client, s["activity_id"], query="例子").json()
    assert [(x["url"], x["excerpt"]) for x in body["sources"]] == [(DEON_HANS, "看行為本身。")]


def test_a_page_the_model_gave_under_a_mistyped_link_keeps_its_excerpt_by_title(client, provider):
    _, replies = provider
    s = setup(client)
    answer = {
        "summary": "摘要。",
        "sources": [
            # 学 typed as 學: not the returned link, but the returned page's own title.
            {
                "url": "https://zh.wikipedia.org/wiki/义务伦理學",
                "language": "zh-Hant",
                "title": "義務倫理學 - 維基百科，自由的百科全書",
                "excerpt": "看行為本身符不符合規範。",
            },
            # A title no returned page has: its text goes nowhere.
            {
                "url": "https://x.example/y",
                "language": "zh-Hant",
                "title": "別的頁",
                "excerpt": "編的。",
            },
        ],
    }
    returned = [
        {"url": DEON_HANS, "title": "义务伦理学 - 维基百科，自由的百科全书", "quote": ""},
        {"url": "https://www.cna.com.tw/news/1", "title": "中央社", "quote": ""},
    ]
    replies += [SCREEN, json_found(answer, returned)]
    body = search(client, s["activity_id"], query="例子").json()
    assert [x["excerpt"] for x in body["sources"]] == ["看行為本身符不符合規範。", ""]
    assert [x["url"] for x in body["sources"]] == [DEON_HANS, "https://www.cna.com.tw/news/1"]


def test_a_refill_gives_its_excerpt_to_a_page_the_first_search_returned_bare(client, provider):
    _, replies = provider
    s = setup(client)
    first = {
        "terms": [
            {"term": "效益主義", "meaning": "看哪個選擇讓最多人過得好。", "url": NATURE},
            {
                "term": "義務論",
                "meaning": "有些事不能做。",
                "url": "https://zh.wikipedia.org/wiki/x",
            },
        ]
    }
    returned = [*FOUND["sources"], {"url": DEON, "title": "义务论 - 维基百科", "quote": ""}]
    refill = refill_answer()
    replies += [SCREEN, json_found(first, returned), refill, RuntimeError("no rewrite")]

    body = search(client, s["activity_id"], kind="terms").json()

    deon = [x for x in body["sources"] if x["url"] == DEON]
    assert len(deon) == 1 and deon[0]["excerpt"] == "義務論主張行為本身有對錯。"


@pytest.mark.parametrize(
    ("one", "other", "same"),
    [
        ("义务伦理学 - 维基百科，自由的百科全书", "義務倫理學", True),
        ("Deontology - Wikipedia", "deontology", True),
        ("義務倫理學", "德性倫理學", False),
    ],
)
def test_title_key(one, other, same):
    assert (research._title_key(one) == research._title_key(other)) is same


# ---- 搜尋中活動被刪除 -------------------------------------------------------------------------


def test_an_activity_deleted_mid_search_keeps_nothing(client, provider):
    from app.modules.course_management.repositories import Activity

    _, replies = provider
    s = setup(client)

    def deleted_meanwhile():
        with storage.transaction() as db:
            db.get(Activity, s["activity_id"]).deleted = True
        return FOUND

    replies += [SCREEN, deleted_meanwhile]
    response = search(client, s["activity_id"], query="例子")
    # A deleted activity is a missing one, also for a search that was already on its way.
    assert response.status_code == 404
    assert response.json() == {"detail": "ACTIVITY_NOT_FOUND"}
    assert kept() == 0


# ---- 搜尋中活動結束 ---------------------------------------------------------------------------


def test_a_search_back_after_the_activity_ended_is_kept_without_the_deleted_material(
    client, provider, handout
):
    import time

    from app.modules.course_management.repositories import Activity

    _, replies = provider
    s = setup(client)
    handout(s)

    def ended_meanwhile():
        with storage.transaction() as db:
            db.get(Activity, s["activity_id"]).ends_at = time.time() - 1
        return FOUND

    replies += [SCREEN, ended_meanwhile]
    response = search(client, s["activity_id"], query="例子")

    # Sent while open: kept and counted, as the rule is.
    assert response.status_code == 201
    body = response.json()
    assert body["outcome"] == "results" and body["counted"] is True and kept() == 1
    # 老師的資料 went with the end: this answer points at it no more than the list does.
    assert body["material"] is None
    assert searches(client, s["activity_id"])["items"][0]["material"] is None


# ---- 標題配對摘錄：同名的兩篇不能互換 ---------------------------------------------------------

ALPHA = "https://alpha.example.org/reports/2026/1"
BETA = "https://beta.example.org/reports/2026/7"


def same_titled(model_urls, returned=None):
    """Two returned pages of two sites, both 「研究報告」 once the site name is off; Beta first.
    The model wrote both links wrong, Alpha's first."""
    answer = {
        "summary": "摘要。",
        "sources": [
            {
                "url": model_urls[0],
                "language": "zh-Hant",
                "title": "研究報告 - Alpha",
                "excerpt": "Alpha 支持這個做法。",
            },
            {
                "url": model_urls[1],
                "language": "zh-Hant",
                "title": "研究報告 - Beta",
                "excerpt": "Beta 反對這個做法。",
            },
        ],
    }
    pages = returned or [
        {"url": BETA, "title": "研究報告 - Beta", "quote": ""},
        {"url": ALPHA, "title": "研究報告 - Alpha", "quote": ""},
    ]
    return json_found(answer, pages)


def test_same_titled_pages_of_two_sites_keep_their_own_excerpts(client, provider):
    _, replies = provider
    s = setup(client)
    typos = [ALPHA.replace("/1", "/l"), BETA.replace("/7", "/71")]
    replies += [SCREEN, same_titled(typos)]
    body = search(client, s["activity_id"], query="例子").json()
    excerpts = {x["url"]: x["excerpt"] for x in body["sources"]}
    # The site tells them apart: never Beta's opposition on Alpha's card, or the other way.
    assert excerpts == {ALPHA: "Alpha 支持這個做法。", BETA: "Beta 反對這個做法。"}


def test_same_titled_pages_that_nothing_tells_apart_show_no_excerpt(client, provider):
    _, replies = provider
    s = setup(client)
    # The site is mistyped too: which page is which cannot be known.
    typos = ["https://alpah.example.org/reports/2026/1", "https://betta.example.org/reports/2026/7"]
    replies += [SCREEN, same_titled(typos)]
    body = search(client, s["activity_id"], query="例子").json()
    assert [x["excerpt"] for x in body["sources"]] == ["", ""]


def test_two_same_titled_pages_of_one_site_show_no_excerpt(client, provider):
    _, replies = provider
    s = setup(client)
    one_site = [
        {
            "url": "https://alpha.example.org/reports/2026/7",
            "title": "研究報告 - Alpha",
            "quote": "",
        },
        {"url": ALPHA, "title": "研究報告 - Alpha", "quote": ""},
    ]
    typos = [ALPHA.replace("/1", "/l"), "https://alpha.example.org/reports/2026/77"]
    replies += [SCREEN, same_titled(typos, one_site)]
    body = search(client, s["activity_id"], query="例子").json()
    # Two candidates for each card: neither is guessed by order.
    assert [x["excerpt"] for x in body["sources"]] == ["", ""]
