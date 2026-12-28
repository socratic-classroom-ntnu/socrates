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
) -> tuple[Activity, Course, dict[str, str]]:
    """The teacher's activity and the originals its translations are of."""
    activity = activity_service.get_activity(db, activity_id)
    access = service.access_for(db, current, activity.course_id, lock)
    service.select_role(access, "teacher")
    revision = activity_service.current_revision(db, activity)
    if revision is not None and revision.locked_at is not None:
        sources = {"title": activity.title, "scenario": revision.content["scenario"]}
        return activity, access.course, sources
    sources = {"title": activity.draft["title"], "scenario": activity.draft["scenario"]}
    return activity, access.course, sources


def _course(
    db, current, course_id: str, lock: CourseLock | None = None
) -> tuple[Course, dict[str, str]]:
    access = service.access_for(db, current, course_id, lock)
    service.select_role(access, "teacher")
    course = access.course
    return course, {"name": course.name, "intro": course.intro}


def _view(db, course: Course, kind: str, owner_id: str, sources: dict[str, str]) -> dict[str, Any]:
    connected = bool(translating.bindings_of(db, course))
    return translations.view(db, kind, owner_id, sources, connected=connected)


@router.get("/activities/{activity_id}/translations", response_model=TranslationsView)
def activity_translations(activity_id: str, request: Request):
    with transaction() as db:
        current, _ = account(db, request)
        activity, course, sources = _activity(db, current, activity_id)
        return _view(db, course, translations.ACTIVITY, activity.id, sources)


@router.post("/activities/{activity_id}/translations/{locale}", response_model=TranslationsView)
async def generate_activity_translation(
    activity_id: str,
    locale: Locale,
    request: Request,
    body: TranslationGenerate | None = None,
):
    asked = body or TranslationGenerate()
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        activity, course, sources = _activity(db, current, activity_id, "use")
        translations.fill_from_bank(db, activity.id, sources["title"], sources["scenario"])
        prepared = translating.prepare(
            db,
            current.id,
            course,
            translations.ACTIVITY,
            activity.id,
            locale,
            sources,
            force=asked.force,
            missing_only=asked.missing_only,
        )
    not_rewritten = await _run(prepared)
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        activity, course, sources = _activity(db, current, activity_id)
        view = _view(db, course, translations.ACTIVITY, activity.id, sources)
        return {**view, "not_rewritten": not_rewritten}


@router.put("/activities/{activity_id}/translations/{locale}", response_model=TranslationsView)
def save_activity_translation(
    activity_id: str, locale: Locale, body: TranslationSave, request: Request
):
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        activity, course, sources = _activity(db, current, activity_id, "use")
        translations.save_teacher(
            db,
            translations.ACTIVITY,
            activity.id,
            locale,
            sources,
            [(edit.field, edit.text, edit.source_hash) for edit in body.fields],
            _replaced(body),
        )
        return _view(db, course, translations.ACTIVITY, activity.id, sources)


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
    asked = body or TranslationGenerate()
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
            force=asked.force,
            missing_only=asked.missing_only,
        )
    not_rewritten = await _run(prepared)
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        course, sources = _course(db, current, course_id)
        view = _view(db, course, translations.COURSE, course.id, sources)
        return {**view, "not_rewritten": not_rewritten}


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
            _replaced(body),
        )
        return _view(db, course, translations.COURSE, course.id, sources)


def _replaced(body: TranslationSave) -> dict[str, str]:
    return {edit.field: edit.replaces for edit in body.fields if edit.replaces is not None}


async def _run(prepared: dict[str, Any] | None) -> list[str]:
    """The call, and what it gave kept on the claimed rows; a request cut short releases them.
    Returns the fields that could not be written again."""
    if prepared is None:
        return []
    results: dict[str, Any] = {}
    try:
        results = await translating.write(prepared)
    finally:
        with transaction() as db:
            not_rewritten = translations.finish(db, prepared["claims"], results)
    return not_rewritten
