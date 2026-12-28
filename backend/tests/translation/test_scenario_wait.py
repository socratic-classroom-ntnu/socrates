"""A student who starts before the scenario is translated: what the page is told to wait for, and
what an attempt that began with the original says about it."""

import time

from sqlalchemy import select, update

from app.modules.course_management import translations
from app.modules.course_management.repositories import (
    Activity,
    ActivityRevision,
    ContentTranslation,
)
from app.modules.llm_runtime.service import translation
from app.modules.platform import storage
from tests.course_management.conftest import switch
from tests.course_management.test_activities_api import act
from tests.solo_activity.test_solo_attempts_api import SCENARIO, setup, start
from tests.translation.helpers import ok, set_locale, translate


def published(client, locale="en", **options):
    s = setup(client, **options)
    set_locale("student", locale)
    return s


def waiting(client, s) -> bool:
    switch(client, s["student"])
    url = f"/api/v2/solo/activities/{s['activity_id']}/scenario-translation"
    return ok(client.get(url))["translating"]


def begin(client, s) -> dict:
    switch(client, s["student"])
    return ok(start(client, s["activity_id"]))


def read(client, attempt) -> dict:
    return ok(client.get(f"/api/v2/solo/attempts/{attempt['id']}"))["scenarios"][0]


def claim(s, locale="en"):
    """What the teacher's request does before it calls the AI: the rows are pending."""
    with storage.transaction() as db:
        return translations.claim(
            db,
            translations.ACTIVITY,
            s["activity_id"],
            locale,
            {"title": "電車難題", "scenario": SCENARIO},
        )


def finish(claims, status="ready"):
    results = {
        "title": translation.Translated(status, "The trolley" if status == "ready" else ""),
        "scenario": translation.Translated(
            status, "A runaway trolley." if status == "ready" else ""
        ),
    }
    with storage.transaction() as db:
        translations.finish(db, claims, results)


def marked(s) -> tuple[list[bool], float | None]:
    with storage.transaction() as db:
        rows = db.scalars(
            select(ContentTranslation).where(ContentTranslation.owner_id == s["activity_id"])
        )
        in_use = [row.in_use for row in rows]
        activity = db.get(Activity, s["activity_id"])
        return in_use, db.get(ActivityRevision, activity.current_revision_id).locked_at


def test_waits_while_it_is_being_translated_and_only_reads(client, ai):
    s = published(client)
    claims = claim(s)

    assert waiting(client, s) is True
    assert waiting(client, s) is True
    assert ai.calls == [] and ai.other == []
    assert marked(s) == ([False, False], None), "asking locks nothing"

    finish(claims)
    assert waiting(client, s) is False
    first = begin(client, s)["scenarios"][0]
    assert first["text"] == "A runaway trolley." and first["translation_origin"] == "ai"


def test_starting_while_it_is_still_pending_takes_the_original_and_says_so_for_good(client, ai):
    s = published(client)
    claims = claim(s)

    attempt = begin(client, s)
    first = attempt["scenarios"][0]
    assert first["text"] == SCENARIO and first["original_text"] is None
    assert first["translation_origin"] == "untranslated" and first["text_lang"] == "zh-Hant"

    finish(claims)
    # The text of a started attempt never changes, and the page still says why after a reload.
    again = read(client, attempt)
    assert again["text"] == SCENARIO and again["translation_origin"] == "untranslated"
    assert waiting(client, s) is False, "resuming never waits"
    assert begin(client, s)["id"] == attempt["id"]


def test_a_failed_translation_is_not_waited_for(client, ai):
    s = published(client)
    finish(claim(s), "failed")

    assert waiting(client, s) is False
    assert begin(client, s)["scenarios"][0]["translation_origin"] == "untranslated"


def test_translation_switched_off_is_not_waited_for(client, ai, monkeypatch):
    s = published(client)
    claim(s)
    monkeypatch.setenv("SOCRATES_TRANSLATION", "off")

    assert waiting(client, s) is False
    assert begin(client, s)["scenarios"][0]["translation_origin"] == "untranslated"


def test_without_an_ai_connection_nothing_is_waited_for(client, ai):
    s = published(client, ai=False)
    switch(client, s["teacher"])
    assert translate(client, "activities", s["activity_id"], "en").status_code == 424

    assert waiting(client, s) is False
    assert begin(client, s)["scenarios"][0]["translation_origin"] == "untranslated"


def test_a_claim_lost_with_its_request_is_not_waited_for(client, ai):
    s = published(client)
    claim(s)
    with storage.transaction() as db:
        db.execute(
            update(ContentTranslation)
            .where(ContentTranslation.owner_id == s["activity_id"])
            .values(updated_at=time.time() - translation.CLAIM_SECONDS - 1)
        )

    assert waiting(client, s) is False


def test_the_originals_own_language_neither_waits_nor_is_told_anything(client, ai):
    s = published(client, "zh-Hant")
    claim(s, "en")

    assert waiting(client, s) is False
    first = begin(client, s)["scenarios"][0]
    assert first["translation_origin"] is None and first["text_lang"] is None


def test_what_the_translator_reported_beats_the_guess_from_the_letters(client, ai):
    s = published(client, "zh-Hans")
    finish(claim(s, "zh-Hans"), "same")

    assert begin(client, s)["scenarios"][0]["translation_origin"] is None


def test_switching_to_the_originals_language_drops_the_notice(client, ai):
    s = published(client)
    attempt = begin(client, s)

    set_locale("student", "zh-Hant")
    assert read(client, attempt)["translation_origin"] is None
    set_locale("student", "es")
    assert read(client, attempt)["translation_origin"] == "untranslated"


def test_the_teacher_can_still_read_such_an_attempt(client, ai):
    s = published(client)
    begin(client, s)
    switch(client, s["teacher"])
    roster = ok(client.get(f"/api/v2/solo/activities/{s['activity_id']}/progress"))
    [student] = roster["students"]
    path = f"/api/v2/solo/activities/{s['activity_id']}/students/{student['enrollment_id']}/attempt"
    first = ok(client.get(path))["attempt"]["scenarios"][0]
    assert first["text"] == SCENARIO and first["translation_origin"] == "untranslated"


def test_an_activity_that_closed_meanwhile_is_not_waited_for(client, ai):
    s = published(client)
    claim(s)
    switch(client, s["teacher"])
    assert act(client, s["activity_id"], "end_now").status_code == 200

    assert waiting(client, s) is False
    refused = start(client, s["activity_id"])
    assert refused.status_code == 409 and refused.json()["detail"] == "ACTIVITY_NOT_OPEN"


def test_only_the_activitys_students_may_ask(client, ai):
    s = published(client)
    switch(client, s["teacher"])
    url = f"/api/v2/solo/activities/{s['activity_id']}/scenario-translation"
    assert client.get(url).status_code == 404
