"""Whether a student who is about to start should wait for the scenario in their language.

The page asks this before it starts an attempt, and again every second or two while the answer is
yes. It only reads what is stored: starting never calls the LLM, and no request or transaction is
held open for the wait, which the page gives up after its own time limit.
"""

from __future__ import annotations

from app.modules.course_management import service as activities
from app.modules.course_management.repositories import Course
from app.modules.identity_access.repositories import Account
from app.modules.solo_activity import service


def translating(db, account: Account, activity_id: str, at: float) -> bool:
    """True only for a new attempt on an open course activity whose scenario is being translated
    into this student's language. Anything else starts (or says why not) at once."""
    activity, revision = service._published_activity(db, activity_id)
    course = db.get(Course, activity.course_id)
    service._enrollment(db, account, course, "ACTIVITY_NOT_FOUND")
    if (
        course.practice_account_id is not None
        or service._own_attempt(db, activity.id, account.id) is not None
        or service._status(activity, at) != "open"
    ):
        return False
    return activities.translation_being_written(
        db,
        activities.TRANSLATION_ACTIVITY,
        activity.id,
        "scenario",
        revision.content["scenario"],
        account.locale,
    )
