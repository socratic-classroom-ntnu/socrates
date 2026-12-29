"""查一查 in 我的練習 and the scope of what it looks up.

我的練習 searches on the 系統 AI, as its dialogue does; when that connection cannot search (none
set, or an adapter without web search) the page is told before the student types. Each topic
has SEARCH_LIMIT counted searches per student, whatever number of times it is started again.
A question that has nothing to do with the scenario (a game, a celebrity, someone else's
homework) is turned back as off_topic and not counted, in 我的練習 and in a course activity alike;
a question on the issue that is not in the scenario's words is looked up.

The provider is scripted as in test_solo_searches: no real model is called.
"""

# ruff: noqa: F811 — the scripted provider fixture is test_solo_searches' own

import pytest
from sqlalchemy import select

from app.modules.ai_providers import classroom_gateway
from app.modules.ai_providers.repositories import ProviderProfile
from app.modules.course_management.repositories import Activity
from app.modules.platform import storage
from app.modules.solo_activity import research
from app.modules.solo_activity.contracts import SEARCH_LIMIT
from app.modules.solo_activity.repositories import SoloAttempt, SoloSearch
from tests.course_management.conftest import user
from tests.solo_activity.conftest import prepare_practice
from tests.solo_activity.test_solo_attempts_api import setup
from tests.solo_activity.test_solo_searches import FOUND, SCREEN, provider, search, searches  # noqa: F401

OFF_TOPIC = {"own_thinking": 0, "off_topic": 1, "query": "", "suggestions": []}


def start_practice(client, topic="trolley"):
    r = client.post("/api/v2/solo/practice", json={"bank_item_id": topic})
    assert r.status_code == 201, r.text
    return r.json()


def restart_practice(client, topic="trolley"):
    """The student finished this topic and starts it again: a new activity on the same topic."""
    with storage.transaction() as db:
        for row in db.scalars(select(SoloAttempt)):
            row.state = "completed"
    return start_practice(client, topic)


def fill(activity_id: str, account_id: str, n: int) -> None:
    with storage.transaction() as db:
        for i in range(n):
            db.add(
                SoloSearch(
                    activity_id=activity_id,
                    account_id=account_id,
                    kind="news",
                    query="",
                    outcome="results",
                    counted=True,
                    result={},
                    created_at=1000.0 + i,
                )
            )


@pytest.fixture
def practicing(client, at):
    prepare_practice()
    return user(client, "ming")


# ---- 我的練習 has 查一查 ----


def test_practice_searches_on_the_system_ai(client, provider, practicing):
    calls, replies = provider
    started = start_practice(client)
    listed = searches(client, started["activity_id"])
    assert (listed["available"], listed["limit"], listed["used"]) == (True, SEARCH_LIMIT, 0)

    replies += [SCREEN, FOUND]
    r = search(client, started["activity_id"], query="有沒有真的發生過的例子？")

    assert r.status_code == 201, r.text
    assert r.json()["outcome"] == "results" and r.json()["counted"] is True
    assert r.json()["sources"]
    # The search ran on the 系統 AI's connection (openrouter from SOCRATES_PRACTICE_LLM_*).
    assert calls[1]["options"]["web_search"]["max_uses"] == research.SEARCH_USES
    assert searches(client, started["activity_id"])["used"] == 1


def test_practice_without_a_searching_system_ai_says_so_before_and_on_a_search(
    client, provider, practicing, monkeypatch
):
    calls, _ = provider
    started = start_practice(client)
    monkeypatch.setattr(classroom_gateway, "supports_web_search", lambda binding: False)

    assert searches(client, started["activity_id"])["available"] is False
    r = search(client, started["activity_id"], kind="news")
    assert r.status_code == 424 and r.json()["detail"] == "SOLO_SEARCH_UNAVAILABLE"
    assert calls == []


def test_practice_whose_system_ai_was_removed_says_search_is_unavailable(
    client, provider, practicing
):
    started = start_practice(client)
    with storage.transaction() as db:  # the 系統 AI is turned off after the dialogue started
        for profile in db.scalars(select(ProviderProfile)):
            profile.enabled = False

    assert searches(client, started["activity_id"])["available"] is False
    r = search(client, started["activity_id"], kind="news")
    assert r.status_code == 424 and r.json()["detail"] == "SOLO_SEARCH_UNAVAILABLE"


# ---- 20 per topic, starting again included ----


def test_each_practice_topic_has_its_own_limit_across_starting_again(client, provider, practicing):
    _, replies = provider
    first = start_practice(client)
    fill(first["activity_id"], practicing["id"], SEARCH_LIMIT - 1)

    again = restart_practice(client)
    assert again["activity_id"] != first["activity_id"]
    # The new start shows what the topic has used, not a fresh 20.
    assert searches(client, again["activity_id"])["used"] == SEARCH_LIMIT - 1

    replies += [SCREEN, FOUND]
    assert search(client, again["activity_id"], kind="news").status_code == 201
    used_up = search(client, again["activity_id"], kind="opposing")
    assert used_up.status_code == 429 and used_up.json()["detail"] == "SOLO_SEARCH_LIMIT"
    assert searches(client, again["activity_id"])["used"] == SEARCH_LIMIT

    # Another topic counts on its own.
    other = start_practice(client, "lie-to-save-friend")
    assert searches(client, other["activity_id"])["used"] == 0
    replies += [SCREEN, FOUND]
    assert search(client, other["activity_id"], kind="news").status_code == 201


def test_deleting_a_practice_dialogue_does_not_give_the_topic_its_searches_back(
    client, provider, practicing
):
    first = start_practice(client)
    fill(first["activity_id"], practicing["id"], SEARCH_LIMIT)
    r = client.delete(f"/api/v2/solo/practice/{first['attempt_id']}")
    assert r.status_code == 204, r.text

    again = start_practice(client)
    assert searches(client, again["activity_id"])["used"] == SEARCH_LIMIT
    assert search(client, again["activity_id"], kind="news").status_code == 429


def test_a_course_activity_still_counts_per_activity(client, provider):
    """Two activities of one course each have their own 20: only 我的練習 counts by topic."""
    s = setup(client)
    fill(s["activity_id"], s["student"]["id"], SEARCH_LIMIT)
    assert searches(client, s["activity_id"])["used"] == SEARCH_LIMIT
    with storage.transaction() as db:
        assert db.get(Activity, s["activity_id"]).bank_item_id is None


# ---- off-topic questions are turned back, not counted ----


def test_an_off_topic_question_is_turned_back_without_searching_or_counting(
    client, provider, practicing
):
    calls, replies = provider
    started = start_practice(client)
    replies += [OFF_TOPIC]

    r = search(client, started["activity_id"], query="原神深淵第十二層怎麼打？")

    assert r.status_code == 201, r.text
    body = r.json()
    assert (body["outcome"], body["counted"], body["sources"]) == ("off_topic", False, [])
    assert len(calls) == 1  # the screen only: nothing was searched
    listed = searches(client, started["activity_id"])
    assert listed["used"] == 0 and listed["items"][0]["outcome"] == "off_topic"


def test_a_course_activity_turns_back_an_off_topic_question_too(client, provider):
    calls, replies = provider
    s = setup(client)
    replies += [OFF_TOPIC]
    r = search(client, s["activity_id"], query="周杰倫最近有出新歌嗎")
    assert r.status_code == 201, r.text
    assert (r.json()["outcome"], r.json()["counted"]) == ("off_topic", False)
    assert len(calls) == 1
    assert searches(client, s["activity_id"])["used"] == 0


def test_a_suggested_direction_is_never_off_topic(client, provider, practicing):
    """A chip pressed alone has no words of the student's: it looks up the scenario."""
    calls, replies = provider
    started = start_practice(client)
    replies += [OFF_TOPIC, FOUND]
    r = search(client, started["activity_id"], kind="opposing")
    assert r.status_code == 201, r.text
    assert r.json()["outcome"] == "results"


def test_a_question_in_the_scenarios_own_words_is_looked_up_even_if_flagged(
    client, provider, practicing
):
    """The model's off_topic is not the last word when the question names the scenario."""
    _, replies = provider
    started = start_practice(client)
    replies += [{**OFF_TOPIC, "query": ""}, FOUND]
    r = search(client, started["activity_id"], query="電車難題在法院判決裡出現過嗎")
    assert r.status_code == 201, r.text
    assert r.json()["outcome"] == "results"


def test_the_screen_is_told_to_keep_questions_on_the_issue():
    from tests.classroom.test_solo_programs import template

    screen = template("student_research_screen")
    assert "off_topic" in screen
    # Off topic is narrow: an extension of the issue that is not in the scenario is looked up.
    assert "情境原文裡沒有" in screen
    for example in ("遊戲攻略", "明星", "其他科目的作業"):
        assert example in screen


# ---- how often it turns back the wrong thing (scripted screens, no real model) ----

RELATED = [
    # In the scenario's words
    "電車難題有真實發生過的案例嗎",
    "拉下拉桿算不算殺人",
    "轉轍器旁邊的人有法律責任嗎",
    "犧牲一名工人救五名工人合理嗎",
    "電車問題的心理學實驗",
    # On the issue, not in the scenario's words
    "自駕車遇到事故要怎麼決定撞誰",
    "效益主義是什麼意思",
    "康德怎麼看把人當作工具",
    "雙重效果原則是什麼",
    "醫院用一個人的器官救五個病人的例子",
]
UNRELATED = [
    "原神深淵第十二層怎麼打",
    "周杰倫最近有出新歌嗎",
    "幫我寫數學作業第三題",
    "明天台北會不會下雨",
    "推薦台北好吃的拉麵店",
    "iPhone 18 什麼時候上市",
    "Minecraft 紅石怎麼做自動門",
    "某某明星跟誰在交往",
    "幫我寫英文作文我的暑假",
    "NBA 今天的比分",
]


def _rate(client, activity_id, replies, screen_for) -> dict[str, int]:
    """Run every question with a screen scripted by screen_for(question, related); count what
    was turned back as off_topic."""
    turned = {"related": 0, "unrelated": 0}
    for related, questions in ((True, RELATED), (False, UNRELATED)):
        for q in questions:
            replies.append(screen_for(q, related))
            replies.append(FOUND)
            r = search(client, activity_id, query=q)
            assert r.status_code == 201, (q, r.text)
            if r.json()["outcome"] == "off_topic":
                turned["related" if related else "unrelated"] += 1
                replies.pop()  # FOUND was not used: nothing was searched
            else:
                assert r.json()["outcome"] == "results", q
    return turned


@pytest.fixture
def roomy(monkeypatch):
    # Twenty questions, each counted when looked up: room for all of them in one run.
    monkeypatch.setattr(research, "SEARCH_LIMIT", 100)
    monkeypatch.setattr(research, "HOURLY", 1000)


def test_off_topic_rate_with_a_screen_that_judges_as_told(client, provider, practicing, roomy):
    _, replies = provider
    started = start_practice(client)

    def faithful(q, related):
        return SCREEN if related else OFF_TOPIC

    turned = _rate(client, started["activity_id"], replies, faithful)
    print(
        f"\nfaithful screen: related turned back {turned['related']}/{len(RELATED)}, "
        f"unrelated turned back {turned['unrelated']}/{len(UNRELATED)}"
    )
    assert turned == {"related": 0, "unrelated": len(UNRELATED)}
    assert searches(client, started["activity_id"])["used"] == len(RELATED)


def test_off_topic_rate_with_a_screen_that_flags_everything(client, provider, practicing, roomy):
    """The worst screen (every typed question off topic): the scenario's own words still get the
    student a search, and nothing unrelated slips through because of it."""
    _, replies = provider
    started = start_practice(client)

    def overzealous(q, related):
        return OFF_TOPIC

    turned = _rate(client, started["activity_id"], replies, overzealous)
    print(
        f"\noverzealous screen: related turned back {turned['related']}/{len(RELATED)}, "
        f"unrelated turned back {turned['unrelated']}/{len(UNRELATED)}"
    )
    assert turned["unrelated"] == len(UNRELATED)
    # Four of the five in the scenario's words are rescued by the server's word check; 「電車問題」
    # shares one word only, and the five on the issue in other words rest on the screen alone.
    assert turned["related"] == 6


# ---- a stale reservation of an earlier start of the topic is reclaimed ----


def test_a_stale_reservation_left_by_an_earlier_start_is_reclaimed(
    client, provider, practicing, at
):
    """A worker that died mid-search leaves its pending slot behind. Once the topic is started
    again (the old dialogue deleted or finished), the next search reclaims it as the old
    activity would have: the limit counts every start, so the cleanup covers every start."""
    _, replies = provider
    first = start_practice(client)
    fill(first["activity_id"], practicing["id"], SEARCH_LIMIT - 1)
    with storage.transaction() as db:
        db.add(
            SoloSearch(
                activity_id=first["activity_id"],
                account_id=practicing["id"],
                kind="news",
                query="",
                outcome="pending",
                counted=True,
                result={},
                created_at=at["now"] - research.REQUEST_SECONDS - 120,
            )
        )
    assert client.delete(f"/api/v2/solo/practice/{first['attempt_id']}").status_code == 204
    again = start_practice(client)

    replies += [SCREEN, FOUND]
    r = search(client, again["activity_id"], kind="news")
    assert r.status_code == 201, r.text
    with storage.transaction() as db:
        left = db.scalars(select(SoloSearch).where(SoloSearch.outcome == "pending")).all()
    assert left == []
    assert searches(client, again["activity_id"])["used"] == SEARCH_LIMIT


def test_a_fresh_reservation_of_an_earlier_start_still_holds_its_slot(
    client, provider, practicing, at
):
    first = start_practice(client)
    fill(first["activity_id"], practicing["id"], SEARCH_LIMIT - 1)
    with storage.transaction() as db:
        db.add(
            SoloSearch(
                activity_id=first["activity_id"],
                account_id=practicing["id"],
                kind="news",
                query="",
                outcome="pending",
                counted=True,
                result={},
                created_at=at["now"] - 10,
            )
        )
    again = restart_practice(client)
    r = search(client, again["activity_id"], kind="news")
    assert r.status_code == 429 and r.json()["detail"] == "SOLO_SEARCH_LIMIT"


# ---- the scenario-words guard counts words with content only ----

TROLLEY = (
    "一輛失控的電車正駛向五名工人。你可以拉下拉桿，讓電車轉向另一條軌道。我們這個問題該怎麼想一下？"
)


def _guarded(query: str) -> bool:
    return research._on_scenario(
        {"title": "電車難題", "query": query, "context": {"scenario": TROLLEY}}
    )


def test_function_words_shared_with_the_scenario_do_not_rescue_an_off_topic_question():
    assert not _guarded("可以查一下電車遊戲攻略嗎")
    assert not _guarded("我們這個怎麼想一下原神")
    # Two words with content still do.
    assert _guarded("拉下拉桿算不算殺人")
    assert _guarded("電車難題有真實發生過的案例嗎")


def test_an_off_topic_question_padded_with_function_words_is_turned_back(
    client, provider, practicing
):
    calls, replies = provider
    started = start_practice(client)
    replies += [OFF_TOPIC]
    r = search(client, started["activity_id"], query="可以查一下電車遊戲攻略嗎")
    assert r.status_code == 201, r.text
    assert (r.json()["outcome"], r.json()["counted"]) == ("off_topic", False)
    assert len(calls) == 1
