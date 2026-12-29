"""T5 live progress: each enrolled student's status per scenario, for the course owner.

Statuses, turn counts, times, and the metrics and marks computed from the tutor's flags
(metrics.py) with the ids of the messages behind them. Message text, observations, answers and
summaries never leave this module: the teacher sees confirmed viewpoints in statistics, not here.
"""

import time
from itertools import groupby
from typing import Any, cast

from sqlalchemy import func, select

from app.modules.course_management import service as activities
from app.modules.course_management.contracts import ActivityTimes, status
from app.modules.course_management.repositories import Course, Enrollment
from app.modules.identity_access.repositories import Account
from app.modules.platform.errors import DomainError
from app.modules.solo_activity.card_stats import students_of
from app.modules.solo_activity.guest_records import student_kinds
from app.modules.solo_activity.metrics import MARKS, Answer, dialogue_metrics
from app.modules.solo_activity.practice_records import first_student_times
from app.modules.solo_activity.repositories import SoloAttempt, SoloMessage
from app.modules.solo_activity.service import (
    REVIEW_STATES,
    _original_titles,
    _titles,
    after_summary,
    final_status,
    is_done,
    review_status,
)

# The current scenario is settled in these states; every other state is still talking it over.
SETTLED_STATES = frozenset({"between_scenarios"}) | REVIEW_STATES


def now() -> float:
    """Server clock for the activity's status; tests replace this, never the request."""
    return time.time()


def _cells(row: SoloAttempt | None) -> list[dict]:
    """One cell per scenario of the student's sequence so far; none before starting."""
    if row is None:
        return []
    cells: list[dict] = []
    for index, entry in enumerate(row.progress):
        # A scenario that ran out of messages is not a confirmed one.
        done = "capped" if entry.get("status") == "capped" else "confirmed"
        if index < row.scenario_index:
            cells.append({"status": done, "turns": None})
        elif index > row.scenario_index:
            continue
        elif row.state in SETTLED_STATES:
            cells.append({"status": done, "turns": None})
        elif row.state == "confirming":
            cells.append({"status": "confirming", "turns": None})
        elif row.state == "answering":
            cells.append({"status": "answering", "turns": None})
        else:
            cells.append({"status": "in_dialogue", "turns": entry.get("turn_index", 0)})
    return cells


def _dialogue_answer(meta: dict[str, Any] | None) -> bool:
    """Count turns sent to the tutor, including those whose judgement is missing.

    This is whether a student message counts in the analysis (every rate and its denominator),
    not whether its marks are shown: talking on after the confirmed summary counts in no rate,
    yet its marks still reach the teacher (see shows_marks)."""
    if not meta:
        return True
    if meta.get("final_feedback") or after_summary(meta):
        return False
    voice = meta.get("voice_confirmation")
    # A spoken revision of a scenario (not_confirmed or withdraw) goes through
    # send_message again. Only the following card actions skip the dialogue tutor.
    return not (
        isinstance(voice, dict) and voice.get("decision") in ("confirm", "ask_again", "read_again")
    )


def shows_marks(meta: dict[str, Any] | None) -> bool:
    """Whether the tutor's marks (危險傾向／惡意離題) on a student message reach the teacher:
    every turn counted in the analysis, and talking on after the confirmed summary (O10), which
    counts in none. Progress, the analysis page and the teacher's transcript all choose by this."""
    return _dialogue_answer(meta) or after_summary(meta)


def _flag_metrics(db, activity_id: str, active_scenarios: dict[str, int]) -> dict[str, dict]:
    """Load the ordered dialogue once, without selecting any message text."""
    rows = db.execute(
        select(
            SoloMessage.attempt_id,
            SoloMessage.id,
            SoloMessage.role,
            SoloMessage.scenario_index,
            SoloMessage.meta,
            SoloMessage.flags,
            SoloMessage.observations,
        )
        .join(SoloAttempt, SoloAttempt.id == SoloMessage.attempt_id)
        .where(SoloAttempt.activity_id == activity_id)
        .order_by(SoloMessage.attempt_id, SoloMessage.seq)
    )
    result = {}
    for attempt_id, group in groupby(rows, key=lambda row: row.attempt_id):
        messages = list(group)
        answers = []
        shifts = 0
        for i, m in enumerate(messages):
            if m.role == "tutor":
                shifts += bool((m.observations or {}).get("position_shifted"))
            if m.role != "student" or not _dialogue_answer(m.meta):
                continue
            # The previous tutor asks the question. The next tutor assesses this reply.
            prev = messages[i - 1] if i else None
            nxt = messages[i + 1] if i + 1 < len(messages) else None
            if prev is not None and (
                prev.role != "tutor" or prev.scenario_index != m.scenario_index
            ):
                prev = None
            if nxt is not None and (nxt.role != "tutor" or nxt.scenario_index != m.scenario_index):
                nxt = None
            answers.append(
                Answer(
                    message_id=m.id,
                    flags=m.flags,
                    scenario_index=m.scenario_index,
                    prompt_id=prev.id if prev is not None else None,
                    move=(prev.meta or {}).get("move") if prev is not None else None,
                    observations=nxt.observations if nxt is not None else None,
                )
            )
        # Marked but counted in no rate: only the talk after the confirmed summary.
        later = [
            m
            for m in messages
            if m.role == "student" and shows_marks(m.meta) and not _dialogue_answer(m.meta)
        ]
        result[attempt_id] = _with_later_marks(
            dialogue_metrics(
                answers, position_shifts=shifts, current_scenario=active_scenarios.get(attempt_id)
            ),
            later,
        )
    return result


def _with_later_marks(found: dict[str, Any], later: list[Any]) -> dict[str, Any]:
    """Talking on after the confirmed summary (O10) never counts in a rate, but a mark on it
    (危險傾向／惡意離題) still reaches the teacher, with the message behind it."""
    marked = [m for m in later if any((m.flags or {}).get(key) for key in MARKS)]
    if not marked:
        return found
    marks = [
        key
        for key in MARKS
        if key in found["marks"] or any((m.flags or {}).get(key) for m in marked)
    ]
    ids = [*found["mark_message_ids"], *(m.id for m in marked)]
    return {**found, "marks": marks, "mark_message_ids": ids}


NO_METRICS: dict[str, Any] = {"metrics": None, "marks": [], "mark_message_ids": []}


def progress_view(db, account: Account, activity_id: str, at: float) -> dict:
    activity = activities.get_activity(db, activity_id)
    course = db.get(Course, activity.course_id)
    # Students, other teachers and strangers alike: the activity does not exist for them.
    # A private course (我的對話, 試答) has no teacher view, even for a teacher who owns their 試答.
    if course is None or course.owner_id != account.id or course.practice_account_id is not None:
        raise DomainError("ACTIVITY_NOT_FOUND", 404)

    enrolled = list(
        db.scalars(
            select(Enrollment)
            .where(*students_of(course.id, course.owner_id))
            .order_by(Enrollment.created_at, Enrollment.id)
        )
    )
    attempts = {
        row.account_id: row
        for row in db.scalars(select(SoloAttempt).where(SoloAttempt.activity_id == activity.id))
    }
    first_messages = first_student_times(db, [row.id for row in attempts.values()])
    last_message = dict(
        db.execute(
            select(SoloMessage.attempt_id, func.max(SoloMessage.created_at))
            .join(SoloAttempt, SoloAttempt.id == SoloMessage.attempt_id)
            .where(SoloAttempt.activity_id == activity.id)
            .group_by(SoloMessage.attempt_id)
        ).all()
    )

    current = status(cast(ActivityTimes, activity), at)
    active_scenarios = {
        row.id: row.scenario_index
        for row in attempts.values()
        if current == "open" and row.state in {"answering", "in_dialogue"}
    }
    flagged = _flag_metrics(db, activity.id, active_scenarios)
    kinds = student_kinds(db, enrolled, at)
    students = []
    for enrollment in enrolled:
        row = attempts.get(enrollment.account_id)
        if row is not None and row.id not in first_messages:
            row = None
        cells = _cells(row)
        if row is None:
            overall, last_at = "not_started", None
        else:
            overall = "done" if is_done(row.state) else "in_progress"
            last_at = max(row.updated_at, last_message.get(row.id) or row.updated_at)
        students.append(
            {
                "enrollment_id": enrollment.id,
                "display_name": enrollment.display_name,
                **kinds[enrollment.id],
                "overall": overall,
                "cells": cells,
                "review_status": review_status(row.state) if row is not None else "not_started",
                "final_status": final_status(row) if row is not None else None,
                "last_activity_at": last_at,
                **(flagged.get(row.id, NO_METRICS) if row is not None else NO_METRICS),
            }
        )
        # 需要留意 counts only the tutor's marks (危險傾向／惡意離題), never idle time: a reference
        # for the teacher, not a score, and it stays after the activity ends or the student is done.
        students[-1]["attention"] = bool(students[-1]["marks"])

    title, course_name = _titles(db, activity, course, account)
    return {
        "activity_id": activity.id,
        "title": title,
        "course_id": course.id,
        "course_name": course_name,
        **_original_titles(activity, course, title, course_name),
        "status": current,
        "ends_at": activity.ends_at,
        "generated_at": at,
        "summary": {
            "enrolled": len(enrolled),
            "started": sum(1 for s in students if s["overall"] != "not_started"),
            "done": sum(1 for s in students if s["overall"] == "done"),
            "attention": sum(1 for s in students if s["attention"]),
        },
        "students": students,
    }
