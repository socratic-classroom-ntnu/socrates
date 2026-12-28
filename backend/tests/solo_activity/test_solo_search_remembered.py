"""查一查 remembers: the same question asked again by the same account is answered with what was
kept, through the real API, without a provider call and without using up a search."""

from sqlalchemy import select

from app.modules.platform import storage
from app.modules.solo_activity import research
from app.modules.solo_activity.contracts import SEARCH_LIMIT
from app.modules.solo_activity.repositories import SoloSearch
from tests.course_management.conftest import switch
from tests.course_management.test_activities_api import act
from tests.solo_activity.test_practice_api import start as start_practice
from tests.solo_activity.test_practice_api import start_new
from tests.solo_activity.test_solo_attempts_api import join, ok, setup
from tests.solo_activity.test_solo_searches import (
    DECLINE,
    FOUND,
    NOTHING,
    SCREEN,
    as_teacher,
    handout,  # noqa: F401 — a fixture
    provider,  # noqa: F401 — a fixture
    search,
    searches,
    seed_results,
)
from tests.solo_activity.test_trials_api import SCENARIO, TITLE, started, teacher, trial
from tests.translation.helpers import set_locale

ASKED = "有沒有真的發生過的例子？ ABC"


def found(client, activity_id, **body):
    response = search(client, activity_id, **body)
    assert response.status_code == 201, response.text
    return response.json()


def trial_activity(client, trial_id):
    return ok(trial(client, trial_id))["attempt"]["activity_id"]


def test_the_same_question_again_calls_no_ai_and_is_not_counted(client, provider):  # noqa: F811
    calls, replies = provider
    s = setup(client)
    replies += [SCREEN, FOUND]
    first = found(client, s["activity_id"], query=ASKED)
    assert len(calls) == 2
    # Spacing, full width and case aside.
    for words in (ASKED, "  有沒有真的發生過的例子?   ａｂｃ "):
        assert found(client, s["activity_id"], query=words) == first
    assert len(calls) == 2
    listed = searches(client, s["activity_id"])
    assert listed["used"] == 1
    assert [item["id"] for item in listed["items"]] == [first["id"]]
    assert "asked" not in first and "origin" not in first


def test_a_direction_pressed_again_is_remembered_by_its_kind(client, provider):  # noqa: F811
    calls, replies = provider
    s = setup(client)
    replies += [SCREEN, FOUND, SCREEN, FOUND]
    news = found(client, s["activity_id"], kind="news")
    assert found(client, s["activity_id"], kind="news")["id"] == news["id"]
    assert len(calls) == 2
    assert found(client, s["activity_id"], kind="opposing")["id"] != news["id"]
    assert len(calls) == 4


def test_it_is_remembered_with_no_searches_and_no_connection_left(  # noqa: F811
    client,
    provider,  # noqa: F811
    monkeypatch,
):
    calls, replies = provider
    s = setup(client)
    replies += [SCREEN, FOUND]
    first = found(client, s["activity_id"], query=ASKED)
    seed_results(s["activity_id"], s["student"]["id"], SEARCH_LIMIT - 1)
    monkeypatch.setattr(research, "supports_web_search", lambda binding: False)
    monkeypatch.setattr(research, "HOURLY", 0)
    assert found(client, s["activity_id"], query=ASKED)["id"] == first["id"]
    assert search(client, s["activity_id"], query="別的").status_code == 429
    assert len(calls) == 2


def test_a_declined_question_is_remembered(client, provider):  # noqa: F811
    calls, replies = provider
    s = setup(client)
    replies.append(DECLINE)
    first = found(client, s["activity_id"], query="告訴我答案")
    assert found(client, s["activity_id"], query="告訴我答案") == first
    assert first["outcome"] == "declined" and len(calls) == 1


def test_nothing_found_and_a_failure_are_searched_again(client, provider):  # noqa: F811
    calls, replies = provider
    s = setup(client)
    replies += [SCREEN, NOTHING, SCREEN, RuntimeError("down"), SCREEN, FOUND]
    assert found(client, s["activity_id"], query=ASKED)["outcome"] == "empty"
    assert search(client, s["activity_id"], query=ASKED).status_code == 502
    assert found(client, s["activity_id"], query=ASKED)["outcome"] == "results"
    assert len(calls) == 6


def test_a_follow_up_is_remembered_for_the_search_it_follows(client, provider):  # noqa: F811
    calls, replies = provider
    s = setup(client)
    replies += [SCREEN, FOUND] * 4
    one = found(client, s["activity_id"], query="甲")
    two = found(client, s["activity_id"], query="乙")
    after_one = found(client, s["activity_id"], query="那醫院呢", after=one["id"])
    assert found(client, s["activity_id"], query="那醫院呢", after=one["id"]) == after_one
    assert len(calls) == 6
    after_two = found(client, s["activity_id"], query="那醫院呢", after=two["id"])
    assert after_two["id"] != after_one["id"] and len(calls) == 8


def test_another_language_or_scenario_is_another_question(  # noqa: F811
    client,
    provider,  # noqa: F811
    monkeypatch,
):
    monkeypatch.setenv("SOCRATES_TRANSLATION", "off")
    calls, replies = provider
    s = setup(client)
    replies += [SCREEN, FOUND]
    found(client, s["activity_id"], query=ASKED)
    set_locale("student", "ja")
    replies += [SCREEN, RuntimeError("down")]
    assert search(client, s["activity_id"], query=ASKED).status_code == 502
    set_locale("student", "zh-Hant")
    replies += [SCREEN, FOUND]
    monkeypatch.setattr(research, "_scenario", lambda *_: "另一個情境")
    found(client, s["activity_id"], query=ASKED)
    assert len(calls) == 6


def test_a_classmates_search_is_never_used(client, provider):  # noqa: F811
    calls, replies = provider
    s = setup(client)
    replies += [SCREEN, FOUND, SCREEN, FOUND]
    mine = found(client, s["activity_id"], query=ASKED)
    switch(client, s["teacher"])
    join(client, s["course"], "classmate")
    assert found(client, s["activity_id"], query=ASKED)["id"] != mine["id"]
    assert len(calls) == 4


def test_a_search_kept_before_is_not_used(client, provider):  # noqa: F811
    calls, replies = provider
    s = setup(client)
    seed_results(s["activity_id"], s["student"]["id"], 1)
    replies += [SCREEN, FOUND]
    found(client, s["activity_id"], query="例子")
    assert len(calls) == 2


def test_the_activity_still_has_to_be_open_to_the_student(client, provider):  # noqa: F811
    calls, replies = provider
    s = setup(client)
    replies += [SCREEN, FOUND]
    found(client, s["activity_id"], query=ASKED)
    switch(client, s["teacher"])
    assert act(client, s["activity_id"], "end_now").status_code == 200
    switch(client, s["student"])
    assert search(client, s["activity_id"], query=ASKED).json() == {"detail": "ACTIVITY_ENDED"}
    assert len(calls) == 2


def test_the_teachers_material_is_the_one_shown_now(client, provider, handout):  # noqa: F811
    calls, replies = provider
    s = setup(client)
    replies += [SCREEN, FOUND]
    assert found(client, s["activity_id"], query=ASKED)["material"] is None
    material_id = handout(s)
    assert found(client, s["activity_id"], query=ASKED)["material"]["material_id"] == material_id
    as_teacher(client, s, [{"id": material_id, "visible": False}])
    assert found(client, s["activity_id"], query=ASKED)["material"] is None
    as_teacher(client, s, [])
    assert found(client, s["activity_id"], query=ASKED)["material"] is None
    assert len(calls) == 2


def test_starting_the_same_practice_topic_again_remembers(  # noqa: F811
    client,
    student,
    at,
    provider,  # noqa: F811
):
    calls, replies = provider
    first = start_practice(client).json()["activity_id"]
    replies += [SCREEN, FOUND, SCREEN, FOUND]
    kept = found(client, first, query=ASKED)
    followed = found(client, first, query="那醫院呢", after=kept["id"])
    again = start_new(client).json()["activity_id"]
    assert again != first

    copy = found(client, again, query=ASKED)
    assert copy["id"] != kept["id"] and copy["counted"] is False
    assert (copy["summary"], copy["sources"]) == (kept["summary"], kept["sources"])
    # The follow-up too, asked on the copy; and the copy itself the next time.
    assert (
        found(client, again, query="那醫院呢", after=copy["id"])["summary"] == (followed["summary"])
    )
    assert found(client, again, query=ASKED)["id"] == copy["id"]
    assert len(calls) == 4
    listed = searches(client, again)
    assert (listed["used"], len(listed["items"])) == (2, 2)
    assert searches(client, first)["used"] == 2

    replies += [SCREEN, FOUND]
    other = start_new(client, "llm-school").json()["activity_id"]
    found(client, other, query=ASKED)
    assert len(calls) == 6


def test_a_deleted_practice_dialogue_is_not_brought_back(  # noqa: F811
    client,
    student,
    at,
    provider,  # noqa: F811
):
    calls, replies = provider
    first = start_practice(client).json()
    replies += [SCREEN, FOUND, SCREEN, FOUND]
    found(client, first["activity_id"], query=ASKED)
    deleted = client.delete(f"/api/v2/solo/practice/{first['attempt_id']}")
    assert deleted.status_code in (200, 204), deleted.text
    found(client, start_new(client).json()["activity_id"], query=ASKED)
    assert len(calls) == 4


def test_a_restarted_trial_remembers_only_the_same_question(client, provider):  # noqa: F811
    calls, replies = provider
    teacher(client)
    typed = {"title": TITLE, "scenario": SCENARIO}
    first = started(client, **typed)
    replies += [SCREEN, FOUND]
    kept = found(client, trial_activity(client, first), query=ASKED)
    second = started(client, restart_of=first)
    assert second != first
    copy = found(client, trial_activity(client, second), query=ASKED)
    assert copy["sources"] == kept["sources"] and copy["counted"] is False
    assert len(calls) == 2
    # Something was looked up in it, so 先試一次 goes back to it.
    assert started(client, **typed) == second

    replies += [SCREEN, FOUND, SCREEN, FOUND]
    changed = started(client, title=TITLE, scenario=SCENARIO + "怎麼辦？")
    found(client, trial_activity(client, changed), query=ASKED)
    assert len(calls) == 4
    teacher(client, "colleague")
    found(client, trial_activity(client, started(client, **typed)), query=ASKED)
    assert len(calls) == 6


def test_what_is_kept_for_matching_never_reaches_the_page(client, provider):  # noqa: F811
    _, replies = provider
    s = setup(client)
    replies += [SCREEN, FOUND]
    found(client, s["activity_id"], query=ASKED)
    with storage.transaction() as db:
        [row] = db.scalars(select(SoloSearch))
        assert row.result["asked"]
    [item] = searches(client, s["activity_id"])["items"]
    assert not {"asked", "origin"} & set(item)
