"""先試一次: the question comes in the teacher's interface language, as a student of that language
reads it, with the original at hand. Without a translation the trial opens on the original."""

import asyncio
import time

import pytest
from sqlalchemy import func, select

from app.modules.course_management import service as courses
from app.modules.course_management import translating
from app.modules.course_management.repositories import Activity
from app.modules.llm_runtime.service import translation
from app.modules.platform import storage
from app.modules.solo_activity.repositories import SoloAttempt
from tests.course_management.test_activities_api import create_activity
from tests.course_management.test_courses_api import create_course
from tests.solo_activity.test_practice_api import record_message
from tests.solo_activity.test_solo_attempts_api import NOT_MET, do
from tests.solo_activity.test_trials_api import bank_item, records, started, teacher, trial
from tests.translation.fake import PREFIX, rendered
from tests.translation.helpers import cell, edit, ok, set_locale

TITLE = "AI一次交出七百多篇數學證明"
SCENARIO = "一個AI系統一次交出七百多篇數學證明，沒有人看得完。你會相信這些證明嗎？"


def reading(client, trial_id):
    """(page title, heading, first scenario) of the trial page."""
    view = ok(trial(client, trial_id))
    attempt = view["attempt"]
    return view["title"], attempt["activity_title"], attempt["scenarios"][0]


@pytest.fixture
def english(client):
    account = teacher(client)
    set_locale("owner", "en")
    return account


@pytest.mark.parametrize("locale", ["en", "es"])
@pytest.mark.parametrize("source", ["typed", "bank_item"])
def test_a_trial_opens_in_the_interface_language(client, ai, locale, source):
    teacher(client)
    set_locale("owner", locale)
    body = {"title": TITLE, "scenario": SCENARIO}
    if source == "bank_item":
        body = {"bank_item_id": bank_item(client, TITLE, SCENARIO)}
    title, heading, scene = reading(client, started(client, **body))
    assert title == heading == rendered(TITLE, locale)
    assert scene["text"] == rendered(SCENARIO, locale)
    assert scene["original_text"] == SCENARIO
    assert scene["translation_origin"] == "ai"
    assert scene["original_lang"] == "zh-Hant"
    [(items, target, _)] = ai.calls
    assert (items, target) == ({"title": TITLE, "scenario": SCENARIO}, locale)


def test_a_traditional_question_opens_in_simplified_chinese(client, ai):
    teacher(client)
    set_locale("owner", "zh-Hans")
    texts = {"title": "数学证明", "scenario": "没有人看得完。你会相信这些证明吗？"}
    ai.answers = [
        {
            "items": [
                {"id": key, "source_language": "zh-Hant", "text": text}
                for key, text in texts.items()
            ]
        }
    ]
    title, _, scene = reading(client, started(client, title=TITLE, scenario=SCENARIO))
    assert (title, scene["text"]) == (texts["title"], texts["scenario"])
    assert scene["original_text"] == SCENARIO


def test_the_tutor_goes_on_from_the_translated_scenario(client, ai, english):
    trial_id = started(client, title=TITLE, scenario=SCENARIO)
    ai.replies.append(NOT_MET)
    ok(do(client, trial_id, "send_message", {"text": "Nobody checked them."}))
    sent = "".join(message["content"] for message in ai.other[0])
    assert PREFIX["en"] in sent and SCENARIO not in sent


def test_the_same_language_is_not_sent(client, ai):
    teacher(client)
    title, heading, scene = reading(client, started(client, title=TITLE, scenario=SCENARIO))
    assert (title, heading, scene["text"]) == (TITLE, TITLE, SCENARIO)
    assert scene["original_text"] is None
    # Nor a Chinese text that reads the same in both scripts.
    set_locale("owner", "zh-Hans")
    _, _, scene = reading(client, started(client, title="真假", scenario="你相信他的回答？"))
    assert scene["original_text"] is None
    assert ai.calls == []


def test_a_second_trial_uses_the_translation_of_the_first(client, ai, english):
    trial_id = started(client, title=TITLE, scenario=SCENARIO)
    first = reading(client, trial_id)
    second = reading(client, started(client, restart_of=trial_id))
    assert (second[0], second[2]["text"]) == (first[0], first[2]["text"])
    assert len(ai.calls) == 1
    # Only what changed is sent again.
    started(client, title="另一個題名", scenario=SCENARIO)
    assert ai.calls[1][0] == {"title": "另一個題名"}


def test_a_name_that_stays_as_it_is_is_not_sent_again(client, ai, english):
    first = started(client, title="AlphaProof", scenario=SCENARIO)
    for trial_id in (first, started(client, restart_of=first)):
        title, _, scene = reading(client, trial_id)
        assert (title, scene["text"]) == ("AlphaProof", rendered(SCENARIO, "en"))
    assert len(ai.calls) == 1


def test_the_teachers_own_correction_is_used(client, ai, english):
    course = create_course(client)
    activity = create_activity(client, course["id"], title=TITLE, scenario=SCENARIO)
    view = ok(client.get(f"/api/v2/activities/{activity['id']}/translations"))
    for field, text in (("title", "700 proofs"), ("scenario", "Would you trust them?")):
        source = cell(view, "en", field)["source_hash"]
        ok(edit(client, "activities", activity["id"], "en", field, text, source))
    title, _, scene = reading(client, started(client, title=TITLE, scenario=SCENARIO))
    assert (title, scene["text"]) == ("700 proofs", "Would you trust them?")
    assert scene["translation_origin"] == "teacher"
    assert ai.calls == []


def test_a_built_in_question_takes_the_banks_translation(client, ai, english):
    topic = courses.practice_bank_item("trolley")
    title, _, scene = reading(client, started(client, title=topic.title, scenario=topic.body))
    assert (title, scene["text"]) == (topic.text("en").title, topic.text("en").body)
    assert (scene["original_text"], scene["translation_origin"]) == (topic.body, "bank")
    assert ai.calls == []


def test_going_back_to_a_trial_asks_for_no_translation(client, ai, english):
    first = started(client, title=TITLE, scenario=SCENARIO)
    assert len(ai.calls) == 1
    assert started(client, title=TITLE, scenario=SCENARIO) == first
    record_message(first, 1000.0)
    assert started(client, title=TITLE, scenario=SCENARIO) == first
    assert len(ai.calls) == 1


# ---- without a translation -------------------------------------------------------------------


def opens_on_the_original(client):
    title, heading, scene = reading(client, started(client, title=TITLE, scenario=SCENARIO))
    assert (title, heading, scene["text"]) == (TITLE, TITLE, SCENARIO)
    assert scene["original_text"] is None


def test_switched_off_it_opens_on_the_original(client, ai, english, monkeypatch):
    monkeypatch.setenv("SOCRATES_TRANSLATION", "off")
    opens_on_the_original(client)
    assert ai.calls == []


def test_a_failed_call_opens_on_the_original_and_the_next_trial_asks_again(client, ai, english):
    ai.answers = [RuntimeError("down")]
    opens_on_the_original(client)
    _, _, scene = reading(client, started(client, title=TITLE, scenario=SCENARIO))
    assert scene["original_text"] == SCENARIO


def test_past_the_hourly_limit_it_opens_on_the_original(client, ai, english, monkeypatch):
    monkeypatch.setattr(translating, "LIMIT", 0)
    opens_on_the_original(client)
    assert ai.calls == []


def test_a_slow_call_is_given_up(client, ai, english, monkeypatch):
    async def slow(*_, **__):
        await asyncio.sleep(5)

    monkeypatch.setattr(translating, "QUESTION_SECONDS", 0.2)
    monkeypatch.setattr("app.modules.ai_providers.classroom_gateway.generate", slow)
    began = time.monotonic()
    opens_on_the_original(client)
    assert time.monotonic() - began < 3


def test_the_limit_is_for_all_connections_together(monkeypatch):
    asked = []

    async def slow(binding, *_, **__):
        asked.append(binding["id"])
        await asyncio.sleep(5)

    monkeypatch.setattr("app.modules.llm_runtime.iron_rules.guarded_generate", slow)
    monkeypatch.setattr(
        "app.modules.ai_providers.service.record_direct_call_audit", lambda **_: None
    )
    request = translation.Request("en", {"title": TITLE}, [{}], None)
    out = asyncio.run(
        translation.translate(
            request, [{"id": 1}, {"id": 2}], actor_id="a", endpoint="e", within=0.1
        )
    )
    assert out["title"].status == "failed"
    assert asked == [1]


def test_nothing_is_kept_open_while_the_call_runs(client, ai, english):
    """No transaction and no half-made trial during the call."""
    seen = []

    def answer(items, target):
        with storage.transaction() as db:
            seen.append(
                tuple(
                    db.scalar(select(func.count()).select_from(model))
                    for model in (Activity, SoloAttempt)
                )
            )
        return None

    ai.answers = [answer]
    started(client, title=TITLE, scenario=SCENARIO)
    assert seen == [(0, 0)]


# ---- 試答紀錄 --------------------------------------------------------------------------------


def test_one_question_is_one_record_in_any_language(client, ai):
    teacher(client)
    item = bank_item(client, TITLE, SCENARIO)
    for at, locale in enumerate(("zh-Hant", "en", "es"), 1):
        set_locale("owner", locale)
        record_message(started(client, bank_item_id=item), 1000.0 * at)
    [row] = records(client)
    # The original: what the question is matched by.
    assert (row["title"], row["scenario"], row["count"]) == (TITLE, SCENARIO, 3)


def test_a_store_topic_is_one_record_in_any_language(client, ai):
    teacher(client)
    for at, locale in enumerate(("zh-Hant", "en"), 1):
        set_locale("owner", locale)
        record_message(started(client, topic_id="trolley"), 1000.0 * at)
    text = courses.practice_bank_item("trolley").text("en")
    [row] = records(client)
    assert (row["title"], row["scenario"], row["count"]) == (text.title, text.body, 2)
    assert ai.calls == []
