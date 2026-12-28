"""Reading a course row: the one place that says a deleted course is not there.

Deleting a course (courses.delete) only sets ``Course.deleted``; every way in reads the course here
(or its activity through activities.get_activity), so all of them lose it at once.

A write inside a course holds the row with ``use`` until its transaction ends. Deleting takes the
``delete`` lock, which waits for those writes and is waited for by later ones: a join, a message, a
publish or an upload either commits before the course is deleted or finds no course.
"""

from __future__ import annotations

from typing import Any, Literal

from sqlalchemy.orm import Session

from app.modules.course_management.repositories import Course

CourseLock = Literal["use", "change", "delete"]
_LOCKS: dict[CourseLock, dict[str, Any]] = {
    # FOR KEY SHARE: shared, and never blocked by a change of the name or the code switch.
    "use": {"read": True, "key_share": True},
    # FOR NO KEY UPDATE: one change of the course's own fields at a time.
    "change": {"key_share": True},
    # FOR UPDATE: alone.
    "delete": {},
}


def live(db: Session, course_id: str, lock: CourseLock | None = None) -> Course | None:
    """The course, or None when it does not exist or was deleted. With a lock the row is read
    again after waiting, so a delete that committed meanwhile is seen."""
    if lock is None:
        course = db.get(Course, course_id)
    else:
        course = db.get(
            Course, course_id, with_for_update=_LOCKS[lock] or True, populate_existing=True
        )
    return None if course is None or course.deleted else course
