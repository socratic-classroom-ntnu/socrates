"""The analysis page in the teacher's own language: the class's and one student's.

Everything goes through translating.py, so a text the transcript page already translated is not
sent again, and the other way round. Only what the page shows is sent, in the page's own words:
the quotes are those of decision_factors.report. Its evidence, places and counts are read here and
never written; translations are handed over beside them.

The names of the stances and reasons belong to the activity, not to a student
(course_management.labels); a name from the built-in bank needs no AI and no asking.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable
from dataclasses import replace
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.modules.course_management import service as activities
from app.modules.course_management.repositories import Activity, Course, Enrollment
from app.modules.identity_access.repositories import Account
from app.modules.llm_runtime.service import translation
from app.modules.platform.errors import DomainError
from app.modules.solo_activity import decision_factors, translating
from app.modules.solo_activity.contracts import DecisionFactorsView
from app.modules.solo_activity.repositories import SoloAttempt, SoloMessage
from app.modules.solo_activity.service import final_status
from app.modules.solo_activity.teacher_attempt import (
    NOT_FOUND,
    _attempt,
    _owned_course,
    _row,
    _student,
    now,
)
from app.modules.solo_activity.translating import Item, Page

# message id → (its text, the language it was written with)
Said = dict[str, tuple[str, str | None]]


def _content(db: Session, activity_id: str) -> dict[str, Any]:
    """What the students answer: its stances and reasons are the names on the page."""
    revision = activities.current_revision(db, activities.get_activity(db, activity_id))
    return (revision.content or {}) if revision is not None else {}


def _quotes(sources: Iterable[dict[str, Any]], said: Said) -> list[Item]:
    """Each quote once, under its message and place. A quote that is the whole message is that
    message: the transcript's translation of it serves."""
    out: dict[str, Item] = {}
    for source in sources:
        message_id, quote = source["message_id"], source["quote"]
        name = f"quote:{message_id}:{source['start']}:{source['end']}"
        if message_id not in said or name in out or not quote.strip():
            continue
        text, written_in = said[message_id]
        whole = quote.strip() == text.strip()
        key, words = (f"message:{message_id}", text) if whole else (name, quote)
        out[name] = Item(key, {"text": words}, written_in, name)
    return list(out.values())


def _position(index: int, summary: dict[str, Any]) -> list[Item]:
    found: list[Item] = translating.entry(
        f"stance:{index}", {"current_position": summary.get("current_position")}
    )
    return found


def _reason(index: int, summary: dict[str, Any]) -> list[Item]:
    found: list[Item] = translating.entry(
        f"reason:{index}", {"reason_summary": summary.get("reason_summary")}
    )
    return found


def _conditions(index: int, summary: dict[str, Any]) -> list[Item]:
    conditions = summary.get("relevant_conditions") or []
    found: list[Item] = translating.entry(
        f"conditions:{index}", translating.listed("relevant_conditions", conditions)
    )
    return found


# ---- the class -------------------------------------------------------------------------------


def _class_pages(db: Session, view: DecisionFactorsView, target: str) -> dict[str, Page]:
    """enrollment → what the class view shows of that student: the quotes the tutor tagged in the
    first scenario, or, for an activity without stances, the latest confirmed viewpoint."""
    attempts = {
        enrollment_id: attempt
        for enrollment_id, attempt in db.execute(
            select(Enrollment.id, SoloAttempt)
            .join(SoloAttempt, SoloAttempt.account_id == Enrollment.account_id)
            .join(Course, Course.id == Enrollment.course_id)
            .where(
                Enrollment.account_id != Course.owner_id,
                SoloAttempt.activity_id == view.activity_id,
                SoloAttempt.revision_id == view.revision_id,
                Enrollment.course_id.in_(
                    select(Activity.course_id).where(Activity.id == view.activity_id)
                ),
            )
            .order_by(Enrollment.created_at, Enrollment.id)
        ).tuples()
    }
    ids = [attempt.id for attempt in attempts.values()]
    languages: dict[str, set[str | None]] = defaultdict(set)
    if ids:
        for attempt_id, locale in db.execute(
            select(SoloMessage.attempt_id, SoloMessage.locale)
            .where(SoloMessage.attempt_id.in_(ids), SoloMessage.role == "student")
            .distinct()
        ):
            languages[attempt_id].add(locale)
    items: dict[str, list[Item]] = {}
    if view.stance_space:
        sources = {
            student.enrollment_id: [
                source.model_dump()
                for scenario in student.scenarios
                if scenario.scenario_index == 0
                for factor in scenario.factors
                for source in factor.sources
                if source.method == "tutor"
            ]
            for student in view.students
        }
        cited = {source["message_id"] for found in sources.values() for source in found}
        said: Said = {}
        if cited:
            for message in db.scalars(select(SoloMessage).where(SoloMessage.id.in_(cited))):
                said[message.id] = (message.text, message.locale)
        items = {student: _quotes(found, said) for student, found in sources.items()}
    else:
        for enrollment_id, attempt in attempts.items():
            confirmed = [
                (index, entry["confirmed_summary"])
                for index, entry in enumerate(attempt.progress)
                if entry.get("confirmed_summary")
            ]
            if not confirmed:
                continue
            index, summary = confirmed[-1]
            found = (
                translating.summary_item(f"summary:{index}", summary)
                if final_status(attempt) == "unconfirmed"
                else [
                    *_position(index, summary),
                    *_reason(index, summary),
                    *_conditions(index, summary),
                ]
            )
            # The page (analysis.py) does not know which scenario it was, so: stance:latest …
            items[enrollment_id] = [
                replace(item, shown_as=f"{item.key.split(':')[0]}:latest") for item in found
            ]
    return {
        enrollment_id: translating.page_of(
            attempts[enrollment_id].id, found, target, languages[attempts[enrollment_id].id]
        )
        for enrollment_id, found in items.items()
        if found and enrollment_id in attempts
    }


# ---- one student -----------------------------------------------------------------------------


def _student_page(
    view: DecisionFactorsView, row: SoloAttempt, attempt: dict[str, Any], target: str
) -> Page:
    """The conversation, as the transcript page shows it, and what the other tabs add: each
    confirmed viewpoint, and the quotes on their own. ``view``: the report of this student."""
    items = translating.items_of(attempt, target)
    kept = {item.key for item in items}
    final = attempt["final_summary"]
    steps = (final or {}).get("trajectory") or []
    known = len(steps) == len(attempt["scenarios"])  # as journey.ts: else no step is matched
    confirmed = [s for s in attempt["scenarios"] if s["confirmed_summary"]]
    sources: list[dict[str, Any]] = [
        source for point in (final or {}).get("points") or [] for source in point["sources"]
    ]
    for scenario in confirmed:
        index, summary = scenario["index"], scenario["confirmed_summary"]
        turned = known and index > 0 and bool(steps[index]["shift_reason"].strip())
        if turned:  # 思考脈絡 shows the final summary's steps there, and the student's words
            sources += (summary.get("sources") or steps[index]["sources"] or [])[:1]
        if attempt["final_status"] == "unconfirmed":
            continue  # items_of has the whole summary
        last = scenario is confirmed[-1]
        added: list[Item] = []
        if not turned or (last and final is None):
            added += [*_position(index, summary), *_reason(index, summary)]
        if last:
            added += _conditions(index, summary)
            if not (final and final["open_question"].strip()):
                issue = {"unresolved_issue": summary.get("unresolved_issue")}
                added += translating.entry(f"unresolved:{index}", issue)
        items += [item for item in added if item.key not in kept]
    if view.stance_space:  # without stances the page has no 決策因素
        sources += [
            source.model_dump()
            for student in view.students
            for scenario in student.scenarios
            for factor in scenario.factors
            for source in factor.sources
        ]
    said: Said = {
        m["id"]: (m["text"], m["locale"]) for m in attempt["messages"] if m["role"] == "student"
    }
    return translating.page_of(row.id, items + _quotes(sources, said), target)


# ---- reading ---------------------------------------------------------------------------------


def _read(
    db: Session,
    account: Account,
    course: Course,
    view: DecisionFactorsView,
    pages: list[Page],
) -> tuple[translating.Shown, dict[str, Any], dict[str, Any]]:
    """(the students' texts, the names to show, what is left to translate of both)."""
    target = translation.locale_or_default(account.locale)
    shown = translating.read(db, pages, target)
    names = activities.read_labels(db, view.activity_id, _content(db, view.activity_id), target)
    shown.untranslated += sum(name.status == "missing" for name in names.values())
    shown.failed += sum(name.status == "failed" for name in names.values())
    connected = bool(activities.translation_bindings(db, course))
    labels = {
        key: {"status": name.status, "text": name.text, "origin": name.origin}
        for key, name in names.items()
        if name.status in ("ready", "pending", "failed")
    }
    return shown, labels, shown.state(target, connected=connected)


def _of_class(
    db: Session, account: Account, activity_id: str
) -> tuple[Course, DecisionFactorsView, dict[str, Page]]:
    _, course = _owned_course(db, account, activity_id)
    view = decision_factors.report(db, account, activity_id)
    return course, view, _class_pages(db, view, translation.locale_or_default(account.locale))


def _beside(
    db: Session,
    account: Account,
    course: Course,
    view: DecisionFactorsView,
    pages: dict[str, Page],
) -> dict[str, Any]:
    shown, labels, state = _read(db, account, course, view, list(pages.values()))
    return {
        "label_translations": labels,
        "student_translations": {
            enrollment_id: shown.items[page.attempt_id]
            for enrollment_id, page in pages.items()
            if shown.items[page.attempt_id]
        },
        "translation": state,
    }


def class_view(db: Session, account: Account, activity_id: str) -> dict[str, Any]:
    """The class's decision factors as they are, with the translations beside them."""
    course, view, pages = _of_class(db, account, activity_id)
    return {**view.model_dump(), **_beside(db, account, course, view, pages)}


def student_translated(
    db: Session,
    account: Account,
    activity: Activity,
    course: Course,
    enrollment: Enrollment,
    row: SoloAttempt,
    attempt: dict[str, Any],
) -> dict[str, Any]:
    """The reader of teacher_attempt.transcript_view for the analysis page."""
    view = decision_factors.report(db, account, activity.id, enrollment_id=enrollment.id)
    page = _student_page(view, row, attempt, translation.locale_or_default(account.locale))
    shown, _, state = _read(db, account, course, view, [page])
    return {"translations": shown.items[row.id], "translation": state}


# ---- writing ---------------------------------------------------------------------------------


def _of_student(
    db: Session, account: Account, activity_id: str, enrollment_id: str
) -> tuple[Course, DecisionFactorsView, SoloAttempt, Page]:
    activity, course = _owned_course(db, account, activity_id)
    enrollment = _student(db, course, enrollment_id)
    row = _row(db, activity, enrollment)
    if row is None:
        raise DomainError(*NOT_FOUND)
    view = decision_factors.report(db, account, activity_id, enrollment_id=enrollment_id)
    target = translation.locale_or_default(account.locale)
    return course, view, row, _student_page(view, row, _attempt(db, row, now(), None), target)


def start(
    db: Session,
    account: Account,
    activity_id: str,
    enrollment_id: str | None = None,
    *,
    force: bool,
    retry: bool,
) -> translating.Claimed:
    """Claim the next batches: of the class, or of one student. The names of the stances and
    reasons, which both pages show, go first."""
    target = translation.locale_or_default(account.locale)
    if enrollment_id is None:
        course, _, of_class = _of_class(db, account, activity_id)
        pages = list(of_class.values())
    else:
        course, _, _, page = _of_student(db, account, activity_id, enrollment_id)
        pages = [page]
    labels = None
    if translation.enabled():
        content = _content(db, activity_id)
        labels = activities.claim_labels(db, activity_id, content, target, retry=retry)
    return translating.begin(
        db, account, course, pages, target, force=force, retry=retry, labels=labels
    )


def class_result(db: Session, account: Account, activity_id: str, *, force: bool) -> dict[str, Any]:
    """What is translated now, and how many batches are still to ask for."""
    course, view, pages = _of_class(db, account, activity_id)
    target = translation.locale_or_default(account.locale)
    left = translating.remaining(db, list(pages.values()), target, force=force)
    return {**_beside(db, account, course, view, pages), "remaining_batches": left}


def student_result(
    db: Session, account: Account, activity_id: str, enrollment_id: str, *, force: bool
) -> dict[str, Any]:
    course, view, row, page = _of_student(db, account, activity_id, enrollment_id)
    shown, _, state = _read(db, account, course, view, [page])
    target = translation.locale_or_default(account.locale)
    return {
        "translations": shown.items[row.id],
        "translation": state,
        "remaining_batches": translating.remaining(db, [page], target, force=force),
    }
