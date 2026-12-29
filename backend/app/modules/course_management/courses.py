"""Course creation, authorization, projections, and enrollment-code lifecycle."""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app.modules.course_management import activities as activity_service
from app.modules.course_management import materials, translations
from app.modules.course_management.codes import new_code
from app.modules.course_management.course_rows import CourseLock, live
from app.modules.course_management.repositories import Activity, Course, Enrollment
from app.modules.identity_access.repositories import Account
from app.modules.llm_runtime.service import translation
from app.modules.platform.errors import DomainError

if TYPE_CHECKING:
    from app.modules.course_management.contracts import CourseCreate, CourseUpdate


@dataclass(frozen=True)
class CourseAccess:
    course: Course
    teacher: bool
    enrollment: Enrollment | None


def require_account_role(account: Account, role: Literal["student", "teacher"]) -> None:
    """The course entry points only: creating needs a teacher account, joining a student one.
    Everything inside a course keeps checking membership, not the account role."""
    if account.account_role != role:
        raise DomainError("ACCOUNT_ROLE_FORBIDDEN", 403)


def create(db, owner: Account, data: CourseCreate) -> Course:
    values = data.model_dump()
    for _ in range(5):
        course = Course(owner_id=owner.id, code=new_code(), **values)
        try:
            with db.begin_nested():
                db.add(course)
                db.flush()
            return course
        except IntegrityError:
            continue
    raise DomainError("COURSE_CODE_EXHAUSTED", 503)


def access_for(
    db, account: Account, course_id: str, lock: CourseLock | None = None
) -> CourseAccess:
    course = live(db, course_id, lock)
    # 學生的私人課程（我的對話）不是一般課程：課程頁、活動列表、老師端都找不到它
    if course is None or course.practice_account_id is not None:
        raise DomainError("COURSE_NOT_FOUND", 404)
    enrollment = db.scalar(
        select(Enrollment).where(
            Enrollment.course_id == course.id,
            Enrollment.account_id == account.id,
        )
    )
    teacher = course.owner_id == account.id
    if not teacher and enrollment is None:
        raise DomainError("COURSE_NOT_FOUND", 404)
    return CourseAccess(course=course, teacher=teacher, enrollment=enrollment)


def is_own_trial_course(db, account: Account, course_id: str) -> bool:
    """This teacher's own 試答 course: they read its 老師的資料 as its one student."""
    course = db.get(Course, course_id)
    return (
        course is not None
        and course.practice_kind == "trial"
        and course.practice_account_id == account.id
    )


def select_role(
    access: CourseAccess, requested: Literal["teacher", "student"] | None
) -> Literal["teacher", "student"]:
    if requested == "teacher" and not access.teacher:
        raise DomainError("COURSE_NOT_FOUND", 404)
    if requested == "student" and access.enrollment is None:
        raise DomainError("COURSE_NOT_FOUND", 404)
    if requested is not None:
        return requested
    if access.teacher:
        return "teacher"
    if access.enrollment is not None:
        return "student"
    raise DomainError("COURSE_NOT_FOUND", 404)


def _available_actions(course: Course) -> list[str]:
    code_action = "disable_code" if course.code_enabled else "enable_code"
    return ["update", "rotate_code", code_action, "create_activity", "delete"]


def teacher_view(db, course: Course, locale: str | None) -> dict:
    name = localized_name(db, course, locale)
    counts = db.execute(
        select(
            select(func.count())
            .select_from(Enrollment)
            .where(Enrollment.course_id == course.id)
            .scalar_subquery(),
            select(func.count())
            .select_from(Activity)
            .where(Activity.course_id == course.id, Activity.deleted.is_(False))
            .scalar_subquery(),
        )
    ).one()
    student_count, activity_count = counts
    return {
        "role": "teacher",
        "id": course.id,
        "name": course.name,
        "translated_name": name if name != course.name else None,
        "teacher_name": course.teacher_name,
        "intro": course.intro,
        "goals": course.goals,
        "code": course.code,
        "code_enabled": course.code_enabled,
        "allow_guest": course.allow_guest,
        "student_count": student_count or 0,
        "activity_count": activity_count or 0,
        "available_actions": _available_actions(course),
    }


def localized_name(db, course: Course, locale: str | None) -> str:
    return translations.one(db, translations.COURSE, course.id, "name", course.name, locale)


def student_view(db, course: Course, enrollment: Enrollment, locale: str | None) -> dict:
    name = localized_name(db, course, locale)
    intro = translations.one(db, translations.COURSE, course.id, "intro", course.intro, locale)
    source: dict[str, str | None] = {}
    if intro != course.intro:
        source = {
            "original_intro": course.intro,
            "intro_origin": translations.origin(
                db, translations.COURSE, course.id, "intro", course.intro, locale
            ),
            "intro_lang": translation.locale_or_default(locale),
            "original_intro_lang": translation.guess_locale(course.intro),
        }
    return {
        "role": "student",
        "id": course.id,
        "name": name,
        "original_name": course.name if name != course.name else None,
        "teacher_name": course.teacher_name,
        "intro": intro,
        **source,
        "code": course.code if course.code_enabled else None,
        "display_name": enrollment.display_name,
    }


def highlight(db, course: Course, at: float) -> dict | None:
    return activity_service.course_summaries(db, [course.id], at)[course.id]["highlight"]


def open_activity_title(db, course: Course, at: float, locale: str | None) -> str | None:
    summaries = activity_service.course_summaries(db, [course.id], at, locale or "zh-Hant")
    return summaries[course.id]["open_activity_title"]


def lists(db, account: Account) -> dict:
    """Both home tabs in a fixed number of queries, however many courses the account has."""
    at = activity_service.now()
    teaching = db.scalars(
        select(Course)
        .where(
            Course.owner_id == account.id,
            Course.practice_account_id.is_(None),
            Course.deleted.is_(False),
        )
        .order_by(Course.created_at, Course.id)
    ).all()
    learning = db.scalars(
        select(Course)
        .join(Enrollment, Enrollment.course_id == Course.id)
        .where(
            Enrollment.account_id == account.id,
            Course.practice_account_id.is_(None),
            Course.deleted.is_(False),
        )
        .order_by(Enrollment.created_at, Course.id)
    ).all()
    summaries = (
        activity_service.course_summaries(db, [course.id for course in teaching], at)
        if teaching
        else {}
    )
    # Everyone reads course names in their own language; a teacher also gets what they wrote.
    studied = (
        activity_service.course_summaries(
            db, [course.id for course in learning], at, account.locale or "zh-Hant", account.id
        )
        if learning
        else {}
    )
    names = translations.only_translated(
        db,
        translations.COURSE,
        "name",
        {course.id: course.name for course in [*teaching, *learning]},
        account.locale,
    )
    students: dict[str, int] = {}
    if teaching:
        students = {
            course_id: count
            for course_id, count in db.execute(
                select(Enrollment.course_id, func.count())
                .where(Enrollment.course_id.in_([course.id for course in teaching]))
                .group_by(Enrollment.course_id)
            ).all()
        }
    # The 選課 dialog preselects the course the teacher last created an activity in (copies count,
    # deleted ones do not).
    last_created: dict[str, float] = {}
    if teaching:
        last_created = {
            course_id: latest
            for course_id, latest in db.execute(
                select(Activity.course_id, func.max(Activity.created_at))
                .where(
                    Activity.course_id.in_([course.id for course in teaching]),
                    Activity.deleted.is_(False),
                )
                .group_by(Activity.course_id)
            ).all()
        }
    return {
        "teaching": [
            {
                "id": course.id,
                "name": course.name,
                "translated_name": names.get(course.id),
                "teacher_name": course.teacher_name,
                "code": course.code,
                "code_enabled": course.code_enabled,
                "student_count": students.get(course.id, 0),
                "activity_count": summaries[course.id]["activity_count"],
                "open_activity_count": summaries[course.id]["open_activity_count"],
                "last_activity_created_at": last_created.get(course.id),
            }
            for course in teaching
        ],
        "learning": [
            {
                "id": course.id,
                "name": names.get(course.id, course.name),
                "teacher_name": course.teacher_name,
                "open_activity_count": studied[course.id]["open_activity_count"],
                "highlight": studied[course.id]["highlight"],
            }
            for course in learning
        ],
    }


def update(course: Course, data: CourseUpdate) -> Course:
    for field, value in data.model_dump(exclude_unset=True).items():
        setattr(course, field, value)
    course.updated_at = time.time()
    return course


def delete(db, course: Course) -> None:
    """Soft delete: nobody finds the course any more, by its page, code or activity links. Its
    activities, enrollments and dialogues stay in the database; every material uploaded for it,
    attached to an activity or not, is removed now. The caller holds the ``delete`` lock."""
    course.deleted = True
    course.updated_at = time.time()
    materials.purge_course(db, course.id)


def rotate_code(db, course: Course) -> Course:
    for _ in range(5):
        try:
            with db.begin_nested():
                course.code = new_code()
                course.code_enabled = True
                course.updated_at = time.time()
                db.flush()
            return course
        except IntegrityError:
            continue
    raise DomainError("COURSE_CODE_EXHAUSTED", 503)
