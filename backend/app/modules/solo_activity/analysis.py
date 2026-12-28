"""T6 statistics: each student's confirmed viewpoint, for the course owner.

Three fields of the latest summary the student confirmed (current_position, reason_summary,
relevant_conditions), a count of confirmed scenarios, the final summary once the student confirmed
it (as the student read it), and the tutor's marks with the ids of the messages behind them leave
this module. The first answer, candidate and rejected summaries, the rest of the confirmed summary,
principle labels, observations, flags and message text never do. Only attempts on the activity's
current revision count: numbers never mix revisions.
"""

from typing import cast

from sqlalchemy import select

from app.modules.course_management import service as activities
from app.modules.course_management.contracts import ActivityTimes, status
from app.modules.course_management.repositories import Course, Enrollment
from app.modules.identity_access.repositories import Account
from app.modules.platform.errors import DomainError
from app.modules.solo_activity.attempt_machine import is_done
from app.modules.solo_activity.guest_records import student_kinds
from app.modules.solo_activity.practice_records import first_student_times
from app.modules.solo_activity.progress import NO_METRICS, _flag_metrics
from app.modules.solo_activity.repositories import SoloAttempt
from app.modules.solo_activity.service import _student_final, _titles, final_status


def _student_view(enrollment: Enrollment, row: SoloAttempt, kind: dict, flagged: dict) -> dict:
    confirmed = [e for e in row.progress if e.get("confirmed_summary")]
    summary = confirmed[-1]["confirmed_summary"] if confirmed else {}
    final = (row.final or {}).get("summary")
    status_ = final_status(row)
    return {
        "enrollment_id": enrollment.id,
        "display_name": enrollment.display_name,
        **kind,
        "confirmed_scenarios": len(confirmed),
        "current_position": summary.get("current_position", ""),
        "reason_summary": summary.get("reason_summary", ""),
        "relevant_conditions": list(summary.get("relevant_conditions") or []),
        "final_status": status_,
        "marks": flagged["marks"],
        "mark_message_ids": flagged["mark_message_ids"],
        "final_summary": _student_final(final) if final and status_ == "confirmed" else None,
    }


def analysis_view(db, account: Account, activity_id: str, at: float) -> dict:
    activity = activities.get_activity(db, activity_id)
    course = db.get(Course, activity.course_id)
    # Students, other teachers and strangers alike: the activity does not exist for them.
    # A private course (我的對話, 試答) has no teacher view, even for a teacher who owns their 試答.
    if course is None or course.owner_id != account.id or course.practice_account_id is not None:
        raise DomainError("ACTIVITY_NOT_FOUND", 404)
    revision = activities.current_revision(db, activity)

    enrolled = list(
        db.scalars(
            select(Enrollment)
            .where(Enrollment.course_id == course.id, Enrollment.account_id != course.owner_id)
            .order_by(Enrollment.created_at, Enrollment.id)
        )
    )
    attempts = (
        {
            row.account_id: row
            for row in db.scalars(
                select(SoloAttempt).where(
                    SoloAttempt.activity_id == activity.id,
                    SoloAttempt.revision_id == revision.id,
                )
            )
        }
        if revision is not None
        else {}
    )
    first_messages = first_student_times(db, [row.id for row in attempts.values()])
    started_attempts = {
        account_id: row for account_id, row in attempts.items() if row.id in first_messages
    }
    started = [
        (e, started_attempts[e.account_id]) for e in enrolled if e.account_id in started_attempts
    ]
    # Numbered over the whole course, not only those who started.
    kinds = student_kinds(db, enrolled, at)
    done = sum(1 for _, row in started if is_done(row.state))
    flagged = _flag_metrics(db, activity.id, {})

    title, course_name = _titles(db, activity, course, account)
    return {
        "activity_id": activity.id,
        "title": title,
        "course_id": course.id,
        "course_name": course_name,
        "status": status(cast(ActivityTimes, activity), at),
        "ends_at": activity.ends_at,
        "generated_at": at,
        "revision_id": revision.id if revision is not None else None,
        "summary": {
            "enrolled": len(enrolled),
            "started": len(started),
            "done": done,
            "in_progress": len(started) - done,
        },
        "students": [
            _student_view(enrollment, row, kinds[enrollment.id], flagged.get(row.id, NO_METRICS))
            for enrollment, row in started
        ],
    }
