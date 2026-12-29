"""First student messages define when attempts start and private practice uses quota."""

from collections.abc import Callable

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from app.modules.course_management import service as courses
from app.modules.course_management.repositories import Activity, Course
from app.modules.identity_access.repositories import Account
from app.modules.platform.errors import DomainError
from app.modules.solo_activity.repositories import SoloAttempt, SoloMessage


# A message the student wrote; an attempt without one is not started.
BY_STUDENT = SoloMessage.role == "student"


def first_student_times(db: Session, attempt_ids: list[str]) -> dict[str, float]:
    if not attempt_ids:
        return {}
    rows = db.execute(
        select(SoloMessage.attempt_id, func.min(SoloMessage.created_at))
        .where(SoloMessage.attempt_id.in_(attempt_ids), BY_STUDENT)
        .group_by(SoloMessage.attempt_id)
    )
    return {attempt_id: first for attempt_id, first in rows}


def started_at(db: Session, attempt_id: str) -> float | None:
    return first_student_times(db, [attempt_id]).get(attempt_id)


def used_today(db: Session, account_id: str, at: float) -> int:
    day_start, next_day = courses.practice_day_bounds(at)
    first = func.min(SoloMessage.created_at)
    started_today = (
        select(SoloAttempt.id)
        .select_from(Course)
        .join(Activity, Activity.course_id == Course.id)
        .join(SoloAttempt, SoloAttempt.activity_id == Activity.id)
        .join(SoloMessage, SoloMessage.attempt_id == SoloAttempt.id)
        .where(
            Course.practice_account_id == account_id,
            # 試答（老師的「先試一次」）不算進每日新對話上限。
            Course.practice_kind == courses.PRACTICE_DIALOGUE,
            SoloAttempt.account_id == account_id,
            SoloMessage.role == "student",
        )
        .group_by(SoloAttempt.id)
        .having(first >= day_start, first < next_day)
        .subquery()
    )
    # Deleted activities still used their quota when the student sent the message.
    return db.scalar(select(func.count()).select_from(started_today)) or 0


def private_course_for_attempt(db: Session, account_id: str, attempt_id: str) -> Course | None:
    """The 我的對話 course behind the account's own attempt; a trial's course is not one: trials
    take no quota and need no course lock."""
    return db.scalar(
        select(Course)
        .join(Activity, Activity.course_id == Course.id)
        .join(SoloAttempt, SoloAttempt.activity_id == Activity.id)
        .where(
            SoloAttempt.id == attempt_id,
            SoloAttempt.account_id == account_id,
            Course.practice_account_id == account_id,
            Course.practice_kind == courses.PRACTICE_DIALOGUE,
        )
    )


def lock_for_attempt(db: Session, account: Account, attempt_id: str) -> None:
    """Before the attempt's own lock: the private course alone, or an ordinary course held so that
    its teacher cannot delete it until this transaction ends (ensure_visible then checks it)."""
    course = private_course_for_attempt(db, account.id, attempt_id)
    if course is not None:
        courses.lock_practice_course(db, course)
        return
    course_id = db.scalar(
        select(Course.id)
        .join(Activity, Activity.course_id == Course.id)
        .join(SoloAttempt, SoloAttempt.activity_id == Activity.id)
        .where(
            SoloAttempt.id == attempt_id,
            SoloAttempt.account_id == account.id,
            Course.practice_account_id.is_(None),
        )
    )
    if course_id is not None:
        courses.live_course(db, course_id, "use")


def is_deleted_for_owner(db: Session, account_id: str, activity_id: str) -> bool:
    return (
        db.scalar(
            select(Activity.id)
            .join(Course, Course.id == Activity.course_id)
            .join(SoloAttempt, SoloAttempt.activity_id == Activity.id)
            .where(
                Activity.id == activity_id,
                Activity.deleted.is_(True),
                Course.practice_account_id == account_id,
                SoloAttempt.account_id == account_id,
            )
        )
        is not None
    )


def ensure_quota(db: Session, account_id: str, at: float) -> None:
    if used_today(db, account_id, at) >= courses.practice_daily_limit():
        raise DomainError("PRACTICE_DAILY_LIMIT", 429)


def ensure_first_message_allowed(
    db: Session,
    account: Account,
    row: SoloAttempt,
    at: float,
    *,
    clock: Callable[[], float] | None = None,
) -> float:
    if (
        private_course_for_attempt(db, account.id, row.id) is None
        or started_at(db, row.id) is not None
    ):
        return at
    # Sample after the Course lock: a first message queued before midnight may belong to tomorrow.
    accepted_at = clock() if clock is not None else at
    ensure_quota(db, account.id, accepted_at)
    return accepted_at


def ensure_visible(db: Session, row: SoloAttempt) -> None:
    """SOLO_ATTEMPT_NOT_FOUND once the student deleted this private dialogue, or the teacher
    deleted the course. Every read and every step of a dialogue, typed or spoken, comes here."""
    # Ask the database; rows in this session's identity map can predate the deletion.
    gone = db.scalar(
        select(Activity.id)
        .join(Course, Course.id == Activity.course_id)
        .where(
            Activity.id == row.activity_id,
            or_(
                Course.deleted.is_(True),
                and_(Activity.deleted.is_(True), Course.practice_account_id.is_not(None)),
            ),
        )
    )
    if gone is not None:
        raise DomainError("SOLO_ATTEMPT_NOT_FOUND", 404)
