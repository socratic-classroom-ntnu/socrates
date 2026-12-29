"""solo-activity's numbers for the teacher's activity cards
(course_management.contracts.ActivityStatsHook): the enrolled, started and done of the progress
page's summary (progress.progress_view), for many activities in two queries."""

from sqlalchemy import ColumnElement, exists, func, select
from sqlalchemy.orm import Session

from app.modules.course_management.contracts import ActivityStats
from app.modules.course_management.repositories import Enrollment
from app.modules.solo_activity.attempt_machine import is_done
from app.modules.solo_activity.practice_records import BY_STUDENT
from app.modules.solo_activity.repositories import SoloAttempt, SoloMessage


def students_of(course_id: str, owner_id: str) -> tuple[ColumnElement[bool], ...]:
    """Whom an activity's numbers count: everyone enrolled in its course but the owner."""
    return Enrollment.course_id == course_id, Enrollment.account_id != owner_id


class SoloCardStats:
    def stats(
        self, db: Session, course_id: str, owner_id: str, activity_ids: list[str]
    ) -> dict[str, ActivityStats]:
        students = students_of(course_id, owner_id)
        enrolled = db.scalar(select(func.count()).select_from(Enrollment).where(*students)) or 0
        found: dict[str, ActivityStats] = {
            activity_id: {"enrolled": enrolled, "started": 0, "done": 0}
            for activity_id in activity_ids
        }
        # An attempt is started once the student has said something in it.
        rows = db.execute(
            select(SoloAttempt.activity_id, SoloAttempt.state, func.count())
            .join(Enrollment, Enrollment.account_id == SoloAttempt.account_id)
            .where(
                *students,
                SoloAttempt.activity_id.in_(activity_ids),
                exists().where(SoloMessage.attempt_id == SoloAttempt.id, BY_STUDENT),
            )
            .group_by(SoloAttempt.activity_id, SoloAttempt.state)
        )
        for activity_id, state, count in rows:
            found[activity_id]["started"] += count
            if is_done(state):
                found[activity_id]["done"] += count
        return found


HOOK = SoloCardStats()
