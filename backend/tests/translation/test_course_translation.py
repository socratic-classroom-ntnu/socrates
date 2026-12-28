"""A course's name and description in other languages."""

import pytest

from app.modules.ai_providers.service import ProviderWait
from tests.course_management.conftest import switch
from tests.solo_activity.test_solo_attempts_api import setup
from tests.translation.fake import rendered
from tests.translation.helpers import cell, edit, ok, set_locale, translate


def course_with_intro(client, intro="每週讀一則兩難，再一起討論。"):
    s = setup(client)
    set_locale("student", "es")
    switch(client, s["teacher"])
    ok(client.patch(f"/api/v2/courses/{s['course']['id']}", json={"intro": intro}))
    return s, s["course"]["id"]


def student_page(client, s, course_id):
    switch(client, s["student"])
    page = ok(client.get(f"/api/v2/courses/{course_id}"))
    switch(client, s["teacher"])
    return page


def test_name_and_description_are_one_call_per_language(client, ai):
    s, course_id = course_with_intro(client)
    view = ok(translate(client, "courses", course_id, "es"))
    [(items, target, _)] = ai.calls
    assert target == "es" and set(items) == {"name", "intro"}
    page = student_page(client, s, course_id)
    assert page["name"] == cell(view, "es", "name")["text"]
    assert page["intro"] == cell(view, "es", "intro")["text"]
    assert page["original_name"] == "科技倫理"
    assert page["original_intro"] == "每週讀一則兩難，再一起討論。" and page["intro_origin"] == "ai"
    assert (page["intro_lang"], page["original_intro_lang"]) == ("es", "zh-Hant")
    assert ok(client.get(f"/api/v2/courses/{course_id}"))["name"] == "科技倫理"


def test_changing_only_the_description_keeps_the_translated_name(client, ai):
    s, course_id = course_with_intro(client)
    first = ok(translate(client, "courses", course_id, "es"))
    name = cell(first, "es", "name")["text"]
    ok(client.patch(f"/api/v2/courses/{course_id}", json={"intro": "新的介紹。"}))

    view = ok(client.get(f"/api/v2/courses/{course_id}/translations"))
    assert cell(view, "es", "name")["status"] == "ready"
    assert cell(view, "es", "intro")["status"] == "stale"
    page = student_page(client, s, course_id)
    assert page["name"] == name and page["intro"] == "新的介紹。"
    ok(translate(client, "courses", course_id, "es"))
    assert set(ai.calls[-1][0]) == {"intro"}


def test_deleting_the_account_lists_the_courses_in_the_teachers_language(client, ai):
    _, course_id = course_with_intro(client)
    name = cell(ok(translate(client, "courses", course_id, "es")), "es", "name")["text"]
    assert ok(client.get("/api/v2/account/deletion-check"))["courses"] == ["科技倫理"]
    set_locale("owner", "es")
    assert ok(client.get("/api/v2/account/deletion-check"))["courses"] == [name]


def test_an_empty_description_is_neither_listed_nor_sent(client, ai):
    s, course_id = course_with_intro(client, intro="")
    view = ok(translate(client, "courses", course_id, "es"))
    assert set(ai.calls[0][0]) == {"name"}
    assert [f["field"] for f in view["locales"][-1]["fields"]] == ["name"]
    assert student_page(client, s, course_id)["intro"] == ""


def test_a_failed_translation_leaves_the_course_as_written(client, ai):
    s, course_id = course_with_intro(client)
    ai.answers.append(ProviderWait("PROVIDER_HTTP_500", 30))
    view = ok(translate(client, "courses", course_id, "es"))
    assert cell(view, "es", "name")["status"] == "failed"
    page = student_page(client, s, course_id)
    assert page["name"] == "科技倫理" and page["original_name"] is None
    assert page["original_intro"] is None and page["intro_origin"] is None


def kept(items, target):
    """The name sent back as it is, the description translated."""
    return {
        "items": [
            {
                "id": key,
                "source_language": "en" if key == "name" else "zh-Hant",
                "text": text if key == "name" else rendered(text, target),
            }
            for key, text in items.items()
        ]
    }


@pytest.mark.parametrize("locale", ["zh-Hant", "zh-Hans"])
def test_a_short_course_name_kept_as_it_is_does_not_fail(client, ai, locale):
    """Also the way out of a row that already failed: asking again, no migration."""
    s, course_id = course_with_intro(client, intro="Weekly dilemmas.")
    ok(client.patch(f"/api/v2/courses/{course_id}", json={"name": "demo 12/28"}))
    ai.answers.append(ProviderWait("PROVIDER_HTTP_500", 30))
    view = ok(translate(client, "courses", course_id, locale))
    assert cell(view, locale, "name")["status"] == "failed"

    ai.answers.append(kept)
    view = ok(translate(client, "courses", course_id, locale))
    assert cell(view, locale, "name")["status"] == "same"
    assert cell(view, locale, "name")["text"] == ""
    assert cell(view, locale, "intro")["status"] == "ready"


def test_the_teacher_types_one_and_it_is_kept(client, ai):
    s, course_id = course_with_intro(client)
    view = ok(client.get(f"/api/v2/courses/{course_id}/translations"))
    source = cell(view, "es", "name")["source_hash"]
    ok(edit(client, "courses", course_id, "es", "name", "Ética y tecnología", source))
    ok(translate(client, "courses", course_id, "es"))
    assert set(ai.calls[0][0]) == {"intro"}
    assert student_page(client, s, course_id)["name"] == "Ética y tecnología"


def test_only_the_owner_reaches_them_and_a_deleted_course_has_none(client, ai):
    s, course_id = course_with_intro(client)
    switch(client, s["student"])
    assert client.get(f"/api/v2/courses/{course_id}/translations").status_code == 404
    assert translate(client, "courses", course_id, "es").status_code == 404
    switch(client, s["teacher"])
    assert client.delete(f"/api/v2/courses/{course_id}").status_code in (200, 204)
    assert client.get(f"/api/v2/courses/{course_id}/translations").status_code == 404
    assert translate(client, "courses", course_id, "es").status_code == 404
