"""A 後台 announcement in each reader's language, written ahead by the 系統 AI."""

import asyncio

import pytest
from sqlalchemy import func, select, update

from app.modules.ai_providers import classroom_gateway
from app.modules.ai_providers import service as ai_service
from app.modules.ai_providers.repositories import CallAudit
from app.modules.ai_providers.service import ProviderWait
from app.modules.course_management import service as course_service
from app.modules.course_management.repositories import ContentTranslation
from app.modules.notifications import service as notifications
from app.modules.platform import storage
from tests.admin.test_admin_api import make_admin
from tests.course_management.conftest import switch, user
from tests.course_management.test_guest_join import guest_join, leave, teacher_course
from tests.solo_activity.test_solo_attempts_api import configure_ai
from tests.translation.fake import rendered
from tests.translation.helpers import ok, set_locale

ADMIN = "/api/v2/admin/announcements"
TITLE, CONTENT = "系統維護公告", "週六凌晨暫停服務，請先儲存作業。"
DRAFT = {"audience": "all", "title": TITLE, "content": CONTENT}


def system_ai():
    with storage.transaction() as db:
        owner = course_service.practice_owner(db)
        config = ai_service.PlatformConfig("openrouter", "system-model", "sk-or-system-1", None)
        ai_service.save_platform_profile(db, owner.id, config, "admin-1")
        return owner.id


def admin(client):
    account = user(client, "fizzy", account_role="teacher")
    make_admin("fizzy")
    return account


def seen(client):
    [item] = [n for n in ok(client.get("/api/v2/notifications")) if n["type"] == "announcement"]
    return item["title"], item["content"]


HANS = {"title": "系统维护公告", "content": "周六凌晨暂停服务，请先保存作业。"}


def written(items, target):
    """The fake keeps the original's characters, which is no simplified Chinese; this is."""
    texts = HANS if target == "zh-Hans" else {k: rendered(v, target) for k, v in items.items()}
    return {
        "items": [{"id": key, "source_language": "zh-Hant", "text": texts[key]} for key in items]
    }


def in_language(locale):
    if locale == "zh-Hans":
        return HANS["title"], HANS["content"]
    return rendered(TITLE, locale).strip(), rendered(CONTENT, locale).strip()


def rows():
    with storage.transaction() as db:
        return db.scalar(select(func.count()).select_from(ContentTranslation))


def age(seconds):
    with storage.transaction() as db:
        db.execute(
            update(ContentTranslation).values(updated_at=ContentTranslation.updated_at - seconds)
        )


def sweep():
    asyncio.run(notifications.translate_waiting_announcements())


def test_teachers_students_and_guests_read_it_in_their_language(client, ai):
    owner_id = system_ai()
    student = user(client, "student")
    teacher, course = teacher_course(client)
    admin(client)
    ai.answers = [written] * 3
    ok(client.post(ADMIN, json=DRAFT), 201)
    assert {target for _, target, _ in ai.calls} == {"zh-Hans", "en", "es"}
    assert all(set(items) == {"title", "content"} for items, _, _ in ai.calls)
    assert {options["binding"]["owner_id"] for _, _, options in ai.calls} == {owner_id}

    set_locale("student", "en")
    set_locale(teacher["username"], "es")
    switch(client, student)
    assert seen(client) == in_language("en")
    set_locale("student", "zh-Hans")
    assert seen(client) == in_language("zh-Hans")
    set_locale("student", "zh-Hant")
    assert seen(client) == (TITLE, CONTENT)
    switch(client, teacher)
    assert seen(client) == in_language("es")
    leave(client)
    joined = ok(guest_join(client, course["code"]))
    client.headers["X-CSRF-Token"] = joined["account"]["csrf_token"]
    ok(client.put("/api/v2/account/locale", json={"locale": "en"}))
    assert seen(client) == in_language("en")
    assert len(ai.calls) == 3  # reading never calls


def test_a_teachers_own_connection_is_never_used(client, ai):
    admin(client)
    configure_ai(client)  # the publisher's own
    ok(client.post(ADMIN, json=DRAFT), 201)
    assert ai.calls == [] and rows() == 0
    set_locale("fizzy", "en")
    assert seen(client) == (TITLE, CONTENT)


def test_switched_off_it_is_published_untranslated(client, ai, monkeypatch):
    system_ai()
    admin(client)
    monkeypatch.setenv("SOCRATES_TRANSLATION", "off")
    ok(client.post(ADMIN, json=DRAFT), 201)
    sweep()
    assert ai.calls == []
    set_locale("fizzy", "en")
    assert seen(client) == (TITLE, CONTENT)


def test_a_failed_call_shows_the_original_and_is_tried_again_a_day_later(client, ai):
    system_ai()
    admin(client)
    ai.answers = [ProviderWait("PROVIDER_UNAVAILABLE", 0) for _ in range(3)]
    ok(client.post(ADMIN, json=DRAFT), 201)
    set_locale("fizzy", "en")
    assert seen(client) == (TITLE, CONTENT)
    sweep()
    assert len(ai.calls) == 3
    age(24 * 60 * 60)
    sweep()
    assert len(ai.calls) == 6 and seen(client) == in_language("en")


def test_an_error_before_the_call_does_not_stop_publishing(client, ai, monkeypatch):
    system_ai()
    admin(client)

    def broken(*_args):
        raise RuntimeError("no database")

    monkeypatch.setattr(course_service, "prepare_site_translation", broken)
    ok(client.post(ADMIN, json=DRAFT), 201)
    assert seen(client) == (TITLE, CONTENT)


def test_the_sweep_translates_what_was_published_before_there_was_a_system_ai(client, ai):
    admin(client)
    ok(client.post(ADMIN, json=DRAFT), 201)
    sweep()
    assert ai.calls == []
    system_ai()
    sweep()
    sweep()
    assert len(ai.calls) == 3
    set_locale("fizzy", "es")
    assert seen(client) == in_language("es")


def test_a_call_lost_with_its_process_is_taken_over(client, ai):
    admin(client)
    published = ok(client.post(ADMIN, json=DRAFT), 201)
    system_ai()
    with storage.transaction() as db:
        kind = course_service.TRANSLATION_ANNOUNCEMENT
        sources = {"title": TITLE, "content": CONTENT}
        calls = course_service.prepare_site_translation(
            db, published["published_by"], kind, published["id"], sources
        )
        assert len(calls) == 3
    sweep()
    assert ai.calls == []
    age(200)
    sweep()
    assert len(ai.calls) == 3


def test_a_call_cut_off_by_a_shutdown_is_taken_over_not_failed_for_a_day(client, ai, monkeypatch):
    admin(client)
    published = ok(client.post(ADMIN, json=DRAFT), 201)
    system_ai()

    async def shut_down():
        reached = asyncio.Event()

        async def never_answers(*_args, **_options):
            reached.set()
            await asyncio.Event().wait()

        with monkeypatch.context() as patch:
            patch.setattr(classroom_gateway, "generate", never_answers)
            task = asyncio.create_task(notifications.translate_announcement(published["id"]))
            await asyncio.wait_for(reached.wait(), 10)
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task

    asyncio.run(shut_down())
    with storage.transaction() as db:
        assert set(db.scalars(select(ContentTranslation.status))) == {"pending"}
    age(200)
    sweep()
    assert len(ai.calls) == 3


def test_deleting_takes_the_translations_along_even_during_the_call(client, ai):
    system_ai()
    admin(client)
    published = ok(client.post(ADMIN, json=DRAFT), 201)
    assert rows() == 6
    assert client.delete(f"{ADMIN}/{published['id']}").status_code == 204
    assert rows() == 0

    def deleted_meanwhile(items, target):
        with storage.transaction() as db:
            for row in notifications.list_announcements(db):
                notifications.remove(db, row.id)

    ai.answers = [deleted_meanwhile]
    ok(client.post(ADMIN, json=DRAFT), 201)
    assert rows() == 0


def test_the_call_is_audited_without_the_words(client, ai):
    system_ai()
    publisher = admin(client)
    ok(client.post(ADMIN, json=DRAFT), 201)
    with storage.transaction() as db:
        audits = [a.metadata_json for a in db.scalars(select(CallAudit))]
    mine = [a for a in audits if a["endpoint"] == "translation.announcement"]
    assert len(mine) == 3 and {a["account_id"] for a in mine} == {publisher["id"]}
    assert CONTENT not in str(mine)


def test_the_app_runs_the_sweep():
    from app import classroom_app

    names = classroom_app.lifespan.__wrapped__.__code__.co_names
    assert "announcement_translation_loop" in names
