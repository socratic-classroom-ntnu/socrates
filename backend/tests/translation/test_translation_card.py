"""What the teacher's translation card is told: a redo that failed, an older save refused, and a
hand-made translation of an original that changed."""

from app.modules.ai_providers.service import ProviderWait
from tests.course_management.conftest import switch
from tests.solo_activity.test_solo_attempts_api import setup
from tests.translation.helpers import cell, edit, ok, translate


def teacher(client):
    s = setup(client)
    switch(client, s["teacher"])
    return s["activity_id"]


def save(client, aid, field, text, source_hash, replaces):
    body = {
        "fields": [{"field": field, "text": text, "source_hash": source_hash, "replaces": replaces}]
    }
    return client.put(f"/api/v2/activities/{aid}/translations/en", json=body)


def test_a_redo_that_fails_is_told_and_the_earlier_text_stays(client, ai):
    aid = teacher(client)
    first = ok(translate(client, "activities", aid, "en"))
    assert first["not_rewritten"] == []
    kept = cell(first, "en", "scenario")["text"]

    ai.answers.append(ProviderWait("PROVIDER_HTTP_500", 30))
    again = ok(translate(client, "activities", aid, "en", force=True))
    assert sorted(again["not_rewritten"]) == ["scenario", "title"]
    assert cell(again, "en", "scenario")["text"] == kept
    assert cell(again, "en", "scenario")["status"] == "ready"
    # Told once, to the request that failed.
    assert ok(client.get(f"/api/v2/activities/{aid}/translations"))["not_rewritten"] == []


def test_a_save_over_a_translation_changed_meanwhile_is_refused(client, ai):
    aid = teacher(client)
    field = cell(ok(translate(client, "activities", aid, "en")), "en", "title")
    source, seen = field["source_hash"], field["text"]

    ok(save(client, aid, "title", "First tab", source, seen))
    late = save(client, aid, "title", "Second tab", source, seen)
    assert late.status_code == 409 and late.json()["detail"] == "TRANSLATION_CHANGED"
    now = ok(client.get(f"/api/v2/activities/{aid}/translations"))
    assert cell(now, "en", "title")["text"] == "First tab"
    # Having read the newer words, the teacher may write over them.
    ok(save(client, aid, "title", "Second tab", source, "First tab"))


def test_two_first_translations_do_not_overwrite_each_other(client, ai):
    aid = teacher(client)
    view = ok(client.get(f"/api/v2/activities/{aid}/translations"))
    source = cell(view, "en", "title")["source_hash"]

    ok(save(client, aid, "title", "First tab", source, ""))
    late = save(client, aid, "title", "Second tab", source, "")
    assert late.status_code == 409 and late.json()["detail"] == "TRANSLATION_CHANGED"
    # The same words again are not a conflict, and a request that does not say is as before.
    ok(save(client, aid, "title", "First tab", source, ""))
    ok(edit(client, "activities", aid, "en", "title", "Third", source))


def test_a_changed_original_says_whose_translation_it_left_behind(client, ai):
    aid = teacher(client)
    field = cell(ok(translate(client, "activities", aid, "en")), "en", "title")
    ok(client.patch(f"/api/v2/activities/{aid}", json={"title": "第二個標題"}))
    stale = cell(ok(client.get(f"/api/v2/activities/{aid}/translations")), "en", "title")
    assert stale["status"] == "stale" and stale["previous_by_teacher"] is False

    ok(edit(client, "activities", aid, "en", "title", "My wording", stale["source_hash"]))
    ok(client.patch(f"/api/v2/activities/{aid}", json={"title": "第三個標題"}))
    stale = cell(ok(client.get(f"/api/v2/activities/{aid}/translations")), "en", "title")
    assert stale["status"] == "stale" and stale["previous_by_teacher"] is True
    assert stale["previous_text"] == "My wording" and field["previous_by_teacher"] is False
