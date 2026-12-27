"""An activity's title and scenario in other languages: who writes them, who reads them, and what
they never change (content_hash, the lock, a text already given to a student)."""

import json
import time

from sqlalchemy import select

from app.modules.ai_providers.service import ProviderWait
from app.modules.course_management.repositories import (
    Activity,
    ActivityRevision,
    ContentTranslation,
)
from app.modules.course_management import translations
from app.modules.platform import storage
from app.modules.solo_activity.repositories import SoloAttempt
from tests.course_management.conftest import switch, user
from tests.course_management.test_activities_api import act, draft
from tests.solo_activity.test_solo_attempts_api import (
    NOT_MET,
    SCENARIO,
    add_scenario,
    answer,
    setup,
    start,
)
from tests.translation.helpers import cell, edit, ok, set_locale, translate


def published(client, *, ai_connection=True, scenario=SCENARIO, **activity):
    s = setup(client, scenario=scenario, ai=ai_connection, **activity)
    set_locale("student", "es")
    switch(client, s["teacher"])
    return s


def rows(owner_id):
    with storage.transaction() as db:
        return list(
            db.scalars(select(ContentTranslation).where(ContentTranslation.owner_id == owner_id))
        )


def revision_hash(activity_id):
    with storage.transaction() as db:
        activity = db.get(Activity, activity_id)
        return db.get(ActivityRevision, activity.current_revision_id).content_hash


def as_student(client, s):
    switch(client, s["student"])


def teacher_activity(client, activity_id):
    return ok(client.get(f"/api/v2/activities/{activity_id}"))


def test_generating_leaves_the_draft_and_the_revision_alone(client, ai):
    s = published(client)
    before = teacher_activity(client, s["activity_id"])
    hashed = revision_hash(s["activity_id"])

    view = ok(translate(client, "activities", s["activity_id"], "es"))
    assert cell(view, "es", "scenario")["status"] == "ready"
    assert cell(view, "es", "title")["origin"] == "ai"
    # One call for the language, title and scenario together.
    [(items, target, _)] = ai.calls
    assert target == "es" and set(items) == {"title", "scenario"}
    # The original's own language is not offered.
    assert [entry["locale"] for entry in view["locales"]] == ["zh-Hans", "en", "es"]

    after = teacher_activity(client, s["activity_id"])
    for key in ("has_unpublished_changes", "draft_version", "draft", "locked", "revision"):
        assert after[key] == before[key], key
    assert revision_hash(s["activity_id"]) == hashed


def test_the_student_reads_and_starts_with_the_translation(client, ai):
    s = published(client)
    view = ok(translate(client, "activities", s["activity_id"], "es"))
    title = cell(view, "es", "title")["text"]
    scenario = cell(view, "es", "scenario")["text"]
    as_student(client, s)
    calls = len(ai.calls)

    [card] = ok(client.get(f"/api/v2/courses/{s['course']['id']}/activities"))["items"]
    assert card["title"] == title
    assert ok(client.get(f"/api/v2/solo/activities/{s['activity_id']}"))["title"] == title
    attempt = ok(start(client, s["activity_id"]))
    [first] = attempt["scenarios"]
    assert first["text"] == scenario and first["original_text"] == SCENARIO
    assert first["translation_origin"] == "ai" and attempt["activity_title"] == title
    assert len(ai.calls) == calls, "reading never calls the provider"


def test_without_a_translation_the_student_reads_the_original(client, ai):
    s = published(client)
    as_student(client, s)
    attempt = ok(start(client, s["activity_id"]))
    assert attempt["scenarios"][0]["text"] == SCENARIO
    assert attempt["scenarios"][0]["original_text"] is None


def test_a_started_text_never_moves(client, ai):
    s = published(client)
    view = ok(translate(client, "activities", s["activity_id"], "es"))
    field = cell(view, "es", "scenario")
    as_student(client, s)
    attempt = ok(start(client, s["activity_id"]))
    text = attempt["scenarios"][0]["text"]

    set_locale("student", "en")
    again = ok(client.get(f"/api/v2/solo/attempts/{attempt['id']}"))
    assert again["scenarios"][0]["text"] == text
    # And the teacher cannot change what students of that language already read.
    switch(client, s["teacher"])
    refused = edit(
        client, "activities", s["activity_id"], "es", "scenario", "otra", field["source_hash"]
    )
    assert refused.status_code == 409 and refused.json()["detail"] == "TRANSLATION_LOCKED"


def test_locked_content_fills_missing_languages_and_keeps_title_editable(client, ai):
    s = published(client)
    first = ok(translate(client, "activities", s["activity_id"], "es"))
    kept = cell(first, "es", "scenario")["text"]
    as_student(client, s)
    ok(start(client, s["activity_id"]))
    switch(client, s["teacher"])

    view = ok(translate(client, "activities", s["activity_id"], "es", force=True))
    assert cell(view, "es", "scenario")["text"] == kept
    assert cell(view, "es", "scenario")["editable"] is False
    assert set(ai.calls[-1][0]) == {"title"}
    title = cell(view, "es", "title")
    saved = ok(
        edit(
            client,
            "activities",
            s["activity_id"],
            "es",
            "title",
            "El tranvía",
            title["source_hash"],
        )
    )
    assert cell(saved, "es", "title")["origin"] == "teacher"
    # A language never written may still be added.
    added = ok(translate(client, "activities", s["activity_id"], "en"))
    assert cell(added, "en", "scenario")["status"] == "ready"


def test_the_teacher_reading_is_never_overwritten_unasked(client, ai):
    s = published(client)
    view = ok(translate(client, "activities", s["activity_id"], "es"))
    source = cell(view, "es", "scenario")["source_hash"]
    ok(edit(client, "activities", s["activity_id"], "es", "scenario", "La mía", source))
    calls = len(ai.calls)

    again = ok(translate(client, "activities", s["activity_id"], "es"))
    assert cell(again, "es", "scenario")["text"] == "La mía" and len(ai.calls) == calls
    forced = ok(translate(client, "activities", s["activity_id"], "es", force=True))
    assert cell(forced, "es", "scenario")["origin"] == "ai"


def test_a_correction_made_while_the_ai_writes_stays(client, ai):
    s = published(client)
    source = translations.translation.source_hash(SCENARIO)

    def correct_meanwhile(items, target):
        with storage.transaction() as db:
            translations.save_teacher(
                db,
                "activity",
                s["activity_id"],
                "es",
                {"scenario": SCENARIO},
                [("scenario", "Corregida", source)],
            )
        return None

    ai.answers.append(correct_meanwhile)
    view = ok(translate(client, "activities", s["activity_id"], "es"))
    assert cell(view, "es", "scenario")["text"] == "Corregida"
    assert cell(view, "es", "title")["status"] == "ready"


def test_two_requests_call_once_and_a_lost_claim_is_taken_over(client, ai, monkeypatch):
    s = published(client)
    with storage.transaction() as db:
        claimed = translations.claim(db, "activity", s["activity_id"], "es", {"scenario": SCENARIO})
    assert claimed
    busy = translate(client, "activities", s["activity_id"], "es")
    assert busy.status_code == 409 and busy.json()["detail"] == "TRANSLATION_IN_PROGRESS"
    assert not ai.calls
    pending = ok(client.get(f"/api/v2/activities/{s['activity_id']}/translations"))
    assert cell(pending, "es", "scenario")["status"] == "pending"

    monkeypatch.setattr(translations.translation, "CLAIM_SECONDS", 0)
    view = ok(translate(client, "activities", s["activity_id"], "es"))
    assert cell(view, "es", "scenario")["status"] == "ready" and len(ai.calls) == 1


def test_an_edited_original_drops_the_translation_and_restoring_it_brings_it_back(client, ai):
    s = published(client)
    view = ok(translate(client, "activities", s["activity_id"], "es"))
    old = cell(view, "es", "scenario")
    changed = draft(title="電車難題", scenario="改過的情境：你會拉下拉桿嗎？")
    ok(client.put(f"/api/v2/activities/{s['activity_id']}", json=changed))

    stale = ok(client.get(f"/api/v2/activities/{s['activity_id']}/translations"))
    now = cell(stale, "es", "scenario")
    assert now["status"] == "stale" and now["text"] == "" and now["previous_text"] == old["text"]
    # The old translation cannot be saved onto the new original.
    refused = edit(
        client, "activities", s["activity_id"], "es", "scenario", "x", old["source_hash"]
    )
    assert refused.json()["detail"] == "TRANSLATION_SOURCE_CHANGED"
    ok(act(client, s["activity_id"], "publish"))
    as_student(client, s)
    attempt_view = ok(client.get(f"/api/v2/solo/activities/{s['activity_id']}"))
    assert attempt_view["title"] == cell(view, "es", "title")["text"], "the title did not change"

    switch(client, s["teacher"])
    ok(
        client.put(
            f"/api/v2/activities/{s['activity_id']}",
            json=draft(title="電車難題", scenario=SCENARIO),
        )
    )
    back = ok(client.get(f"/api/v2/activities/{s['activity_id']}/translations"))
    assert cell(back, "es", "scenario")["text"] == old["text"]


def test_every_connection_failing_blocks_nothing(client, ai):
    s = published(client)
    ai.answers.extend([ProviderWait("PROVIDER_HTTP_500", 30)])
    view = ok(translate(client, "activities", s["activity_id"], "es"))
    assert cell(view, "es", "scenario")["status"] == "failed"
    assert "generate" in view["locales"][-1]["available_actions"]
    ok(act(client, s["activity_id"], "publish"))
    as_student(client, s)
    assert ok(start(client, s["activity_id"]))["scenarios"][0]["text"] == SCENARIO


def test_a_translation_past_the_hard_limit_fails_and_a_long_one_is_flagged(client, ai):
    s = published(client)
    ai.answers.append(
        lambda items, target: {
            "items": [
                {"id": "title", "source_language": "zh-Hant", "text": "t" * 81},
                {"id": "scenario", "source_language": "zh-Hant", "text": "s" * 1600},
            ]
        }
    )
    view = ok(translate(client, "activities", s["activity_id"], "es"))
    assert cell(view, "es", "title")["status"] == "failed"
    assert cell(view, "es", "scenario")["over_limit"] is True
    source = cell(view, "es", "title")["source_hash"]
    too_long = edit(client, "activities", s["activity_id"], "es", "title", "t" * 81, source)
    assert too_long.status_code == 422


def test_no_connection_and_the_off_switch(client, ai, monkeypatch):
    s = published(client, ai_connection=False)
    refused = translate(client, "activities", s["activity_id"], "es")
    assert refused.status_code == 424 and refused.json()["detail"] == "TRANSLATION_UNAVAILABLE"
    assert rows(s["activity_id"]) == []
    view = ok(client.get(f"/api/v2/activities/{s['activity_id']}/translations"))
    assert view["connected"] is False
    assert view["locales"][-1]["available_actions"] == ["edit"]
    # Typed by hand it reaches the student, until the switch is off.
    source = cell(view, "es", "scenario")["source_hash"]
    ok(edit(client, "activities", s["activity_id"], "es", "scenario", "A mano", source))
    as_student(client, s)
    monkeypatch.setenv("SOCRATES_TRANSLATION", "off")
    assert ok(start(client, s["activity_id"]))["scenarios"][0]["text"] == SCENARIO


def test_a_bank_question_takes_the_human_translations_without_a_call(client, ai):
    from app.modules.course_management import practice

    item = practice.bank()[0]
    s = published(client, scenario=item.body, title=item.title)
    view = ok(client.get(f"/api/v2/activities/{s['activity_id']}/translations"))
    es = cell(view, "es", "scenario")
    assert es["origin"] == "bank" and es["text"] == item.text("es").body
    assert [entry["locale"] for entry in view["locales"]] == ["zh-Hans", "en", "es"]
    ok(translate(client, "activities", s["activity_id"], "es"))
    assert ai.calls == []


def test_students_and_other_teachers_find_nothing(client, ai):
    s = published(client)
    path = f"/api/v2/activities/{s['activity_id']}/translations"
    as_student(client, s)
    assert client.get(path).status_code == 404
    assert translate(client, "activities", s["activity_id"], "es").status_code == 404
    user(client, "other", account_role="teacher")
    assert client.get(path).status_code == 404


def test_the_places_a_student_reads_names(client, ai):
    s = published(client)
    view = ok(translate(client, "activities", s["activity_id"], "es"))
    title = cell(view, "es", "title")["text"]
    course = ok(translate(client, "courses", s["course"]["id"], "es"))
    name = cell(course, "es", "name")["text"]
    course_id, activity_id = s["course"]["id"], s["activity_id"]
    code = s["course"]["code"]

    # The teacher's own views keep what the teacher wrote.
    assert ok(client.get(f"/api/v2/courses/{course_id}"))["name"] == "科技倫理"
    assert ok(client.get("/api/v2/courses"))["teaching"][0]["name"] == "科技倫理"
    [card] = ok(client.get(f"/api/v2/courses/{course_id}/activities"))["items"]
    assert card["title"] == "電車難題"
    assert teacher_activity(client, activity_id)["draft"]["title"] == "電車難題"

    as_student(client, s)
    # The notice is only for an activity that opened after the student joined.
    with storage.transaction() as db:
        db.get(Activity, activity_id).starts_at = time.time()
    home = ok(client.get("/api/v2/courses"))["learning"][0]
    assert home["name"] == name and home["highlight"]["title"] == title
    page = ok(client.get(f"/api/v2/courses/{course_id}"))
    assert page["name"] == name and page["original_name"] == "科技倫理"
    preview = ok(client.get(f"/api/v2/course-join/preview?code={code}"))
    assert preview["name"] == name and preview["open_activity_title"] == title
    joining = ok(client.get(f"/api/v2/activities/{activity_id}/join-preview"))
    assert joining["title"] == title and joining["course_name"] == name
    [notice] = [n for n in ok(client.get("/api/v2/notifications")) if n["type"] == "activity"]
    assert notice["activity_name"] == title and notice["course_name"] == name
    seen = ok(client.get(f"/api/v2/solo/activities/{activity_id}"))
    assert seen["title"] == title and seen["course_name"] == name
    attempt = ok(start(client, activity_id))
    assert attempt["course_name"] == name
    exported = client.get(f"/api/v2/solo/attempts/{attempt['id']}/export")
    assert name in exported.text and title in exported.text

    # Signed out: the page says which language it is in.
    client.cookies.clear()
    for path in (
        f"/api/v2/course-join/public-preview?code={code}",
        f"/api/v2/activities/{activity_id}/public-preview?",
    ):
        assert ok(client.get(path + "&locale=es"))["course_name"] == name
        assert ok(client.get(path))["course_name"] == "科技倫理"


def test_stances_are_still_read_against_the_original(client, ai):
    s = published(client)
    ok(translate(client, "activities", s["activity_id"], "es"))
    as_student(client, s)
    attempt = ok(start(client, s["activity_id"]))
    add_scenario(attempt["id"], "未進入的情境")
    ai.replies.append(NOT_MET)
    answer(client, attempt["id"], "No tiraría")
    # The tutor works with what the student reads.
    assert "Traducido: " in json.dumps(ai.other[0], ensure_ascii=False)
    with storage.transaction() as db:
        row = db.get(SoloAttempt, attempt["id"])
        assert row.progress[0]["text"].startswith("Traducido: ")
        content = db.get(ActivityRevision, row.revision_id).content
        assert content["scenario"] == SCENARIO
    seen = ok(client.get(f"/api/v2/solo/attempts/{attempt['id']}"))
    assert len(seen["scenarios"]) == 1


def test_a_correction_to_the_old_original_stays_in_sight_after_the_ai_writes_the_new_one(
    client, ai
):
    s = setup(client)
    switch(client, s["teacher"])
    aid = s["activity_id"]
    seen = cell(ok(translate(client, "activities", aid, "en")), "en", "title")["source_hash"]
    ok(edit(client, "activities", aid, "en", "title", "My careful wording", seen))
    ok(client.patch(f"/api/v2/activities/{aid}", json={"title": "新的標題"}))
    after = cell(ok(translate(client, "activities", aid, "en")), "en", "title")
    assert after["origin"] == "ai" and after["previous_text"] == "My careful wording"
    mine = ok(edit(client, "activities", aid, "en", "title", "New wording", after["source_hash"]))
    assert cell(mine, "en", "title")["previous_text"] is None


def test_a_first_attempt_during_a_redo_keeps_the_locked_scenario(client, ai):
    s = setup(client)
    switch(client, s["teacher"])
    aid = s["activity_id"]
    first = cell(ok(translate(client, "activities", aid, "en")), "en", "scenario")["text"]

    def lock_then_answer(items, target):
        with storage.transaction() as db:
            row = db.get(Activity, aid)
            db.get(ActivityRevision, row.current_revision_id).locked_at = time.time()
        return {
            "items": [
                {"id": key, "source_language": "zh-Hant", "text": "Another wording " + key}
                for key in items
            ]
        }

    ai.answers.append(lock_then_answer)
    view = ok(translate(client, "activities", aid, "en", force=True))
    scenario = cell(view, "en", "scenario")
    assert scenario["text"] == first and scenario["status"] == "ready" and not scenario["editable"]
    assert cell(view, "en", "title")["text"].startswith("Another wording")
