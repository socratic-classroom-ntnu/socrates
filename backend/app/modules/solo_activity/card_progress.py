"""solo-activity's answer for a student's activity cards
(course_management.contracts.ActivityProgressHook): which activities they have begun, and which of
those are done (attempt_machine.is_done, as every count of finished attempts)."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.modules.course_management.contracts import ActivityProgress
from app.modules.solo_activity.attempt_machine import is_done
from app.modules.solo_activity.repositories import SoloAttempt


class SoloCardProgress:
    def progress(
        self, db: Session, account_id: str, activity_ids: list[str]
    ) -> dict[str, ActivityProgress]:
        if not activity_ids:
            return {}
        rows = db.execute(
            select(SoloAttempt.activity_id, SoloAttempt.state).where(
                SoloAttempt.account_id == account_id, SoloAttempt.activity_id.in_(activity_ids)
            )
        )
        return {
            activity_id: "completed" if is_done(state) else "in_progress"
            for activity_id, state in rows
        }


HOOK = SoloCardProgress()
