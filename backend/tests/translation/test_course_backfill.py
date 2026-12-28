"""老師打開課程頁的自動補翻: ``missing_only`` writes what never had a translation, nothing else.
Every test counts the calls the fake AI received: each one would be the teacher's quota."""

import pytest

from app.modules.ai_providers.service import ProviderWait
from app.modules.course_management import translations
from app.modules.platform.storage import transaction
from tests.course_management.conftest import switch
from tests.translation.helpers import cell, edit, ok, translate
from tests.translation.test_course_translation import course_with_intro


def backfill(client, course_id, locale="es"):
    return client.post(
        f"/api/v2/courses/{course_id}/translations/{locale}", json={"missing_only": True}
    )


def read(client, course_id):
    return ok(client.get(f"/api/v2/courses/{course_id}/translations"))


def test_the_first_time_fills_and_the_second_calls_nothing(client, ai):
    _, course_id = course_with_intro(client)
    view = ok(backfill(client, course_id))
    assert len(ai.calls) == 1 and set(ai.calls[0][0]) == {"name", "intro"}
    assert cell(view, "es", "name")["status"] == cell(view, "es", "intro")["status"] == "ready"
    ok(backfill(client, course_id))
    assert len(ai.calls) == 1


def test_what_failed_is_left_for_the_teacher_to_retry(client, ai):
    _, course_id = course_with_intro(client)
    ai.answers.append(ProviderWait("PROVIDER_HTTP_500", 30))
    ok(backfill(client, course_id))
    tried = len(ai.calls)
    view = ok(backfill(client, course_id))
    assert len(ai.calls) == tried
    assert cell(view, "es", "name")["status"] == "failed"
    # The button in the settings still does it.
    assert cell(ok(translate(client, "courses", course_id, "es")), "es", "name")["text"]


def test_only_the_new_description_is_sent_when_the_name_failed(client, ai):
    _, course_id = course_with_intro(client, intro="")
    ai.answers.append(ProviderWait("PROVIDER_HTTP_500", 30))
    ok(backfill(client, course_id))
    ai.calls.clear()
    ok(client.patch(f"/api/v2/courses/{course_id}", json={"intro": "每週讀一則兩難。"}))
    view = ok(backfill(client, course_id))
    assert [set(items) for items, _, _ in ai.calls] == [{"intro"}]
    assert cell(view, "es", "name")["status"] == "failed"
    assert cell(view, "es", "intro")["status"] == "ready"


def test_the_teachers_own_words_stay(client, ai):
    _, course_id = course_with_intro(client)
    for field in ("name", "intro"):
        source = cell(read(client, course_id), "es", field)["source_hash"]
        ok(edit(client, "courses", course_id, "es", field, f"A mano {field}", source))
    view = ok(backfill(client, course_id))
    assert ai.calls == []
    assert cell(view, "es", "name")["text"] == "A mano name"


def test_a_changed_original_is_not_translated_again(client, ai):
    _, course_id = course_with_intro(client)
    ok(backfill(client, course_id))
    ok(client.patch(f"/api/v2/courses/{course_id}", json={"name": "科技與社會"}))
    view = ok(backfill(client, course_id))
    assert len(ai.calls) == 1
    assert cell(view, "es", "name")["status"] == "stale"


def test_a_second_tab_does_not_send_what_is_being_written(client, ai):
    _, course_id = course_with_intro(client)
    course = read(client, course_id)
    assert cell(course, "es", "name")["status"] == "missing"
    sources = {"name": "科技倫理", "intro": "每週讀一則兩難，再一起討論。"}
    with transaction() as db:
        assert translations.claim(db, translations.COURSE, course_id, "es", sources)
    late = backfill(client, course_id)
    assert late.status_code == 409 and late.json()["detail"] == "TRANSLATION_IN_PROGRESS"
    assert ai.calls == []


def test_a_student_cannot_start_it(client, ai):
    s, course_id = course_with_intro(client)
    switch(client, s["student"])
    ok(client.get(f"/api/v2/courses/{course_id}"))
    assert backfill(client, course_id).status_code == 404
    assert ai.calls == []


@pytest.mark.parametrize("off", ["connection", "feature"])
def test_without_a_connection_or_turned_off_nothing_is_kept(client, ai, monkeypatch, off):
    from app.modules.course_management import translating

    _, course_id = course_with_intro(client)
    with monkeypatch.context() as patch:
        if off == "connection":
            patch.setattr(translating, "bindings_of", lambda db, course: [])
        else:
            patch.setattr(translating.translation, "enabled", lambda: False)
        assert backfill(client, course_id).status_code == 424
    assert ai.calls == []
    # Not a failure: once there is a connection, the next opening fills it.
    assert cell(read(client, course_id), "es", "name")["status"] == "missing"
