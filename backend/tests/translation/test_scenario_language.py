"""Until the student sends the first message the scenario follows their interface language, from
translations already written; the first message fixes the words the student was reading."""

import json
from concurrent.futures import ThreadPoolExecutor

import pytest

from app.modules.course_management import practice
from app.modules.llm_runtime.service import translation
from app.modules.platform import storage
from app.modules.solo_activity.repositories import SoloAttempt
from tests.solo_activity.conftest import at, student  # noqa: F401
from tests.solo_activity.test_practice_api import listing
from tests.solo_activity.test_practice_api import start as start_practice
from tests.solo_activity.test_solo_attempts_api import NOT_MET, do, start
from tests.solo_activity.test_trials_api import started, teacher
from tests.translation.helpers import cell, edit, ok, set_locale, translate
from tests.translation.test_activity_translation import (
    SCENARIO,
    as_student,
    published,
    switch,
    teacher_view,
)


def read(client, attempt_id):
    return ok(client.get(f"/api/v2/solo/attempts/{attempt_id}"))


def first(client, attempt_id):
    return read(client, attempt_id)["scenarios"][0]


def say(client, ai, attempt_id, **body):
    ai.replies.append(NOT_MET)
    return ok(do(client, attempt_id, "send_message", {"text": "No lo haría.", **body}))


def told_the_tutor(ai, words) -> bool:
    sent = json.dumps(ai.other[-1], ensure_ascii=False)
    return json.dumps(json.dumps(words, ensure_ascii=False)[1:-1], ensure_ascii=False)[
        1:-1
    ] in sent or words in "".join(m["content"] for m in ai.other[-1])


@pytest.fixture
def activity(client, ai):
    """A published activity in Chinese with English and Spanish translations, the student in it."""
    s = published(client)
    for locale in ("en", "es"):
        view = ok(translate(client, "activities", s["activity_id"], locale))
        s[locale] = cell(view, locale, "scenario")["text"]
    s["calls"] = len(ai.calls)
    as_student(client, s)
    return s


def test_an_unanswered_scenario_follows_the_language_then_stays(client, ai, activity):
    set_locale("student", "en")
    attempt = ok(start(client, activity["activity_id"]))
    aid = attempt["id"]
    assert attempt["scenarios"][0]["text"] == activity["en"]
    set_locale("student", "es")
    shown = first(client, aid)
    assert shown["text"] == activity["es"] and shown["original_text"] == SCENARIO
    assert shown["translation_origin"] == "ai"
    assert shown["text_lang"] == translation.guess_locale(activity["es"])
    set_locale("student", "zh-Hant")
    shown = first(client, aid)
    assert shown["text"] == SCENARIO
    assert (shown["original_text"], shown["translation_origin"]) == (None, None)
    set_locale("student", "es")
    # Pressing 開始 again reads it the same way.
    assert ok(start(client, activity["activity_id"]))["scenarios"][0]["text"] == activity["es"]
    say(client, ai, aid, scenario_text=activity["es"])
    assert told_the_tutor(ai, activity["es"])
    for locale in ("en", "zh-Hant"):
        set_locale("student", locale)
        assert first(client, aid)["text"] == activity["es"]
    # Reading never asks for a translation.
    assert len(ai.calls) == activity["calls"]
    switch(client, activity["teacher"])
    with storage.transaction() as db:
        assert db.get(SoloAttempt, aid).progress[0]["text"] == activity["es"]


def test_without_a_translation_it_goes_back_to_the_original(client, ai):
    s = published(client)
    ok(translate(client, "activities", s["activity_id"], "en"))
    as_student(client, s)
    set_locale("student", "en")
    aid = ok(start(client, s["activity_id"]))["id"]
    set_locale("student", "es")
    assert first(client, aid)["text"] == SCENARIO
    assert len(ai.calls) == 1


def test_started_without_a_translation_it_changes_once_one_is_written(client, ai):
    s = published(client)
    as_student(client, s)
    attempt = ok(start(client, s["activity_id"]))
    aid = attempt["id"]
    assert attempt["scenarios"][0]["translation_origin"] == "untranslated"
    # The label follows the language too, with the words the same.
    set_locale("student", "zh-Hant")
    assert first(client, aid)["translation_origin"] is None
    set_locale("student", "es")
    assert first(client, aid)["translation_origin"] == "untranslated"
    switch(client, s["teacher"])
    words = cell(ok(translate(client, "activities", s["activity_id"], "es")), "es", "scenario")
    as_student(client, s)
    shown = first(client, aid)
    assert (shown["text"], shown["translation_origin"]) == (words["text"], "ai")
    assert shown["original_text"] == SCENARIO
    # A page still showing the original answers the original, and says so.
    scene = say(client, ai, aid, scenario_text=SCENARIO)["scenarios"][0]
    assert (scene["text"], scene["translation_origin"]) == (SCENARIO, "untranslated")
    assert first(client, aid)["text"] == SCENARIO


@pytest.mark.parametrize("seen", ["en", "es", "original", "unknown", None])
def test_the_first_message_fixes_the_words_the_page_showed(client, ai, activity, seen):
    """Another tab, or a switch not on screen yet, already moved the attempt to Spanish."""
    set_locale("student", "en")
    aid = ok(start(client, activity["activity_id"]))["id"]
    set_locale("student", "es")
    assert first(client, aid)["text"] == activity["es"]
    given = {"original": SCENARIO, "unknown": "Something else", None: None}.get(
        seen, activity.get(seen)
    )
    view = say(client, ai, aid, **({} if given is None else {"scenario_text": given}))
    # Words that are none of this scenario's are never taken from the page.
    kept = given if seen in ("en", "es", "original") else activity["es"]
    scene = view["scenarios"][0]
    assert scene["text"] == kept and told_the_tutor(ai, kept)
    assert scene["original_text"] == (None if seen == "original" else SCENARIO)
    assert first(client, aid)["text"] == kept


def test_a_language_an_unanswered_student_read_is_fixed_for_the_teacher(client, ai, activity):
    aid = activity["activity_id"]
    set_locale("student", "zh-Hant")
    attempt = ok(start(client, aid))["id"]
    set_locale("student", "es")
    words = first(client, attempt)["text"]
    switch(client, activity["teacher"])
    view = teacher_view(client, aid)
    spanish = cell(view, "es", "scenario")
    assert spanish["editable"] is False
    assert cell(view, "en", "scenario")["editable"] is True
    refused = edit(client, "activities", aid, "es", "scenario", "otra", spanish["source_hash"])
    assert (refused.status_code, refused.json()["detail"]) == (409, "TRANSLATION_LOCKED")
    as_student(client, activity)
    assert first(client, attempt)["text"] == words


def test_a_read_and_the_first_message_at_once_agree(client, ai, activity):
    set_locale("student", "en")
    aid = ok(start(client, activity["activity_id"]))["id"]
    set_locale("student", "es")
    ai.replies.append(NOT_MET)
    with ThreadPoolExecutor(4) as pool:
        reads = [pool.submit(read, client, aid) for _ in range(3)]
        body = {"text": "I would not.", "scenario_text": activity["en"]}
        sent = pool.submit(do, client, aid, "send_message", body)
        [one.result() for one in reads]
        ok(sent.result())
    assert first(client, aid)["text"] == activity["en"]
    assert told_the_tutor(ai, activity["en"])


def test_a_practice_follows_the_bank_in_its_title_scenario_and_list(client, ai, student, at):  # noqa: F811
    item = practice.bank_item("trolley")
    opened = ok(start_practice(client), 201)
    aid = opened["attempt_id"]
    for locale in ("en", "es"):
        assert client.put("/api/v2/account/locale", json={"locale": locale}).status_code == 200
        page = ok(client.get(f"/api/v2/solo/activities/{opened['activity_id']}"))
        view = read(client, aid)
        text = item.text(locale)
        assert page["title"] == view["activity_title"] == text.title
        scene = view["scenarios"][0]
        # Every language of the bank is its own text, not a translation of the one begun with.
        assert (scene["text"], scene["original_text"]) == (text.body, None)
    say(client, ai, aid, scenario_text=text.body)
    assert told_the_tutor(ai, text.body)
    # Answered, it is still shown in the language read now.
    assert client.put("/api/v2/account/locale", json={"locale": "zh-Hant"}).status_code == 200
    text = item.text("zh-Hant")
    view = read(client, aid)
    assert (view["activity_title"], view["scenarios"][0]["text"]) == (text.title, text.body)
    [row] = listing(client)["dialogues"]
    assert (row["title"], row["body"]) == (text.title, text.body)
    assert ai.calls == []


def test_a_trial_of_a_store_topic_follows_and_is_still_gone_back_to(client, ai):
    teacher(client)
    item = practice.bank_item("trolley")
    set_locale("owner", "en")
    aid = started(client, topic_id="trolley")
    set_locale("owner", "es")
    view = ok(client.get(f"/api/v2/solo/trials/{aid}"))
    assert view["title"] == item.text("es").title
    assert view["attempt"]["scenarios"][0]["text"] == item.text("es").body
    set_locale("owner", "en")
    assert started(client, topic_id="trolley") == aid
    scene = ok(client.get(f"/api/v2/solo/trials/{aid}"))["attempt"]["scenarios"][0]
    assert (scene["text"], scene["original_text"]) == (item.text("en").body, None)
    assert ai.calls == []
