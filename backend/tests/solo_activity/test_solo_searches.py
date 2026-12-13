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
from app.modules.course_management.repositories import Enrollment
from app.modules.platform import storage
from app.modules.solo_activity import research
from app.modules.solo_activity.contracts import SEARCH_LIMIT
from app.modules.solo_activity.enrollment_records import HOOK
from app.modules.solo_activity.repositories import SoloSearch
from tests.course_management.conftest import switch, user
from tests.course_management.test_activities_api import act
from tests.solo_activity.test_solo_attempts_api import join, ok, setup

SCREEN = {"own_thinking": 0, "query": "電車難題 真實案例", "suggestions": ["電車難題 判決"]}
DECLINE = {"own_thinking": 1, "query": "", "suggestions": []}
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
