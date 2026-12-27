"""多語版本: the translations of an activity's title and scenario and of a course's name and
intro, for the course's teacher. Their own resource: generate and edit are not actions of the
activity's or the course's state."""

from typing import Any

from fastapi import APIRouter, Request

from app.modules.course_management import activities as activity_service
from app.modules.course_management import courses as service
from app.modules.course_management import translating, translations
from app.modules.course_management.contracts import (
    TranslationGenerate,
    TranslationSave,
    TranslationsView,
)
from app.modules.course_management.course_rows import CourseLock
from app.modules.course_management.repositories import Activity, Course
from app.modules.identity_access.contracts import Locale
from app.modules.identity_access.service import account
from app.modules.platform.storage import transaction

router = APIRouter(tags=["translations"])


def _activity(
    db, current, activity_id: str, lock: CourseLock | None = None
) -> tuple[Activity, Course, dict[str, str], frozenset[str]]:
    """The teacher's activity, the originals its translations are of, and the fields whose
    translations may only be filled, not changed (the scenario once students have started)."""
    activity = activity_service.get_activity(db, activity_id)
    access = service.access_for(db, current, activity.course_id, lock)
    service.select_role(access, "teacher")
    revision = activity_service.current_revision(db, activity)
    if revision is not None and revision.locked_at is not None:
        sources = {"title": activity.title, "scenario": revision.content["scenario"]}
        return activity, access.course, sources, frozenset({"scenario"})
    sources = {"title": activity.draft["title"], "scenario": activity.draft["scenario"]}
    return activity, access.course, sources, frozenset()


def _course(
    db, current, course_id: str, lock: CourseLock | None = None
) -> tuple[Course, dict[str, str]]:
    access = service.access_for(db, current, course_id, lock)
    service.select_role(access, "teacher")
    course = access.course
    return course, {"name": course.name, "intro": course.intro}


def _view(
    db,
    course: Course,
    kind: str,
    owner_id: str,
    sources: dict[str, str],
    locked: frozenset[str] = frozenset(),
) -> dict[str, Any]:
    return translations.view(
        db,
        kind,
        owner_id,
        sources,
        connected=bool(translating.bindings_of(db, course)),
        locked_fields=locked,
    )


@router.get("/activities/{activity_id}/translations", response_model=TranslationsView)
def activity_translations(activity_id: str, request: Request):
    with transaction() as db:
        current, _ = account(db, request)
        activity, course, sources, locked = _activity(db, current, activity_id)
        return _view(db, course, translations.ACTIVITY, activity.id, sources, locked)


@router.post("/activities/{activity_id}/translations/{locale}", response_model=TranslationsView)
async def generate_activity_translation(
    activity_id: str,
    locale: Locale,
    request: Request,
    body: TranslationGenerate | None = None,
):
    force = bool(body and body.force)
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        activity, course, sources, locked = _activity(db, current, activity_id, "use")
        translations.fill_from_bank(db, activity.id, sources["title"], sources["scenario"])
        prepared = translating.prepare(
            db,
            current.id,
            course,
            translations.ACTIVITY,
            activity.id,
            locale,
            sources,
            force=force,
            locked_fields=locked,
        )
    await _run(prepared, activity_id)
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        activity, course, sources, locked = _activity(db, current, activity_id)
        return _view(db, course, translations.ACTIVITY, activity.id, sources, locked)


@router.put("/activities/{activity_id}/translations/{locale}", response_model=TranslationsView)
def save_activity_translation(
    activity_id: str, locale: Locale, body: TranslationSave, request: Request
):
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        activity, course, sources, locked = _activity(db, current, activity_id, "use")
        translations.save_teacher(
            db,
            translations.ACTIVITY,
            activity.id,
            locale,
            sources,
            [(edit.field, edit.text, edit.source_hash) for edit in body.fields],
            locked_fields=locked,
        )
        return _view(db, course, translations.ACTIVITY, activity.id, sources, locked)


@router.get("/courses/{course_id}/translations", response_model=TranslationsView)
def course_translations(course_id: str, request: Request):
    with transaction() as db:
        current, _ = account(db, request)
        course, sources = _course(db, current, course_id)
        return _view(db, course, translations.COURSE, course.id, sources)


@router.post("/courses/{course_id}/translations/{locale}", response_model=TranslationsView)
async def generate_course_translation(
    course_id: str,
    locale: Locale,
    request: Request,
    body: TranslationGenerate | None = None,
):
    force = bool(body and body.force)
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        course, sources = _course(db, current, course_id, "use")
        prepared = translating.prepare(
            db,
            current.id,
            course,
            translations.COURSE,
            course.id,
            locale,
            sources,
            force=force,
        )
    await _run(prepared)
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        course, sources = _course(db, current, course_id)
        return _view(db, course, translations.COURSE, course.id, sources)


@router.put("/courses/{course_id}/translations/{locale}", response_model=TranslationsView)
def save_course_translation(
    course_id: str, locale: Locale, body: TranslationSave, request: Request
):
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        course, sources = _course(db, current, course_id, "use")
        translations.save_teacher(
            db,
            translations.COURSE,
            course.id,
            locale,
            sources,
            [(edit.field, edit.text, edit.source_hash) for edit in body.fields],
        )
        return _view(db, course, translations.COURSE, course.id, sources)


def _locked_now(db, activity_id: str) -> frozenset[str]:
    """Held until the write is committed, so a first attempt cannot lock in between."""
    activity = db.get(Activity, activity_id, with_for_update=True, populate_existing=True)
    revision = None if activity is None else activity_service.current_revision(db, activity)
    locked = revision is not None and revision.locked_at is not None
    return frozenset({"scenario"}) if locked else frozenset()


async def _run(prepared: dict[str, Any] | None, activity_id: str | None = None) -> None:
    """The call, and what it gave kept on the claimed rows; a request cut short releases them."""
    if prepared is None:
        return
    results: dict[str, Any] = {}
    try:
        results = await translating.write(prepared)
    finally:
        with transaction() as db:
            locked = _locked_now(db, activity_id) if activity_id else frozenset()
            translations.finish(db, prepared["claims"], results, locked_fields=locked)
