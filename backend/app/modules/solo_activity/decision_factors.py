"""Read the teacher's decision factors without re-running a model or changing an attempt."""

from collections import Counter, defaultdict
from collections.abc import Callable
from typing import Any

from sqlalchemy import select, tuple_
from sqlalchemy.orm import Session

from app.modules.course_management import service as activities
from app.modules.course_management.repositories import Enrollment
from app.modules.identity_access.repositories import Account
from app.modules.llm_runtime.contracts import Citation
from app.modules.llm_runtime.service import locate_citation
from app.modules.solo_activity.contracts import (
    DecisionFactorCountView,
    DecisionFactorsView,
    DecisionFactorView,
    DecisionSourceView,
    FactorOptionView,
    FactorScenarioView,
    FactorStanceOptionView,
    FactorStanceView,
    FactorStudentView,
)
from app.modules.solo_activity.factor_catalog import CATALOG, VERSION, legacy_factors
from app.modules.solo_activity.repositories import SoloAttempt, SoloMessage
from app.modules.solo_activity.teacher_attempt import _owned_course


def _label(key: str, reasons: dict[str, str] | None) -> str | None:
    return None if reasons is None else reasons[key]


def _order(reasons: dict[str, str] | None) -> Callable[[str], tuple[int, str]]:
    """The catalog's reasons by id; an activity's own as the list has them, 「其他」 last."""
    place = {key: index for index, key in enumerate(reasons or {})}
    return lambda key: (place.get(key, 0), key)


def scenario_view(
    index: int,
    entry: dict[str, Any],
    labels: dict[str, str],
    messages: dict[str, str],
    *,
    since_shift: set[str] | None = None,
    reasons: dict[str, str] | None = None,
) -> FactorScenarioView:
    """Messages must belong to this student and this scenario. Recheck the exact substring.

    ``reasons`` is the activity's own list, id to name. With one, only its ids count and the
    rules for historical quotes do not run: they know the catalog's reasons only.
    """
    known = CATALOG if reasons is None else reasons
    summary = entry["confirmed_summary"]
    placements = entry.get("stances") or []
    stance = placements[-1]["stance_id"] if placements else None
    if entry.get("last_shift_turn") is not None and placements:
        if not since_shift or placements[-1].get("message_id") not in since_shift:
            stance = None
    if stance not in labels:
        stance = None
    by_factor: dict[str, list[DecisionSourceView]] = defaultdict(list)
    tags = entry.get("source_factors") or []
    verified = False
    for i, source in enumerate(summary.get("sources") or []):
        mid, quote = source.get("message_id"), source.get("quote")
        if (
            mid not in messages
            or not isinstance(quote, str)
            or not quote.strip()
            or len(quote) > 500
        ):
            continue
        located = locate_citation(Citation(message_ref="source", quote=quote), mid, messages[mid])
        if located is None or located.quote != quote:
            continue
        verified = True
        ids = tags[i] if i < len(tags) else None
        if ids is None and reasons is not None:
            continue
        evidence = DecisionSourceView(
            **located.model_dump(), method="rule" if ids is None else "tutor"
        )
        for key in legacy_factors(quote, messages[mid]) if ids is None else ids:
            if key in known and evidence not in by_factor[key]:
                by_factor[key].append(evidence)
    return FactorScenarioView(
        scenario_index=index,
        current_position=summary["current_position"],
        stance_id=stance,
        stance_label=labels[stance] if stance is not None else None,
        evidence_status="classified"
        if by_factor
        else "unclassified"
        if verified
        else "no_verified_quote",
        factors=[
            DecisionFactorView(factor_id=k, factor_label=_label(k, reasons), sources=by_factor[k])
            for k in sorted(by_factor, key=_order(reasons))
        ],
    )


def class_counts(
    students: list[FactorStudentView], reasons: dict[str, str] | None = None
) -> list[FactorStanceView]:
    """Only the shared problem is comparable. Count each enrollee once per factor."""
    order = _order(reasons)
    groups: dict[str | None, dict[str, FactorScenarioView]] = defaultdict(dict)
    for student in students:
        for scenario in student.scenarios:
            if scenario.scenario_index == 0:
                groups[scenario.stance_id][student.enrollment_id] = scenario
    result = []
    for stance in sorted(groups, key=lambda key: (key is None, key or "")):
        rows = list(groups[stance].values())
        counts: Counter[str] = Counter()
        classified = 0
        for row in rows:
            ids = {
                f.factor_id
                for f in row.factors
                if any(source.method == "tutor" for source in f.sources)
            }
            counts.update(ids)
            if ids:
                classified += 1
        result.append(
            FactorStanceView(
                stance_id=stance,
                stance_label=rows[0].stance_label,
                student_count=len(rows),
                classified_count=classified,
                factors=[
                    DecisionFactorCountView(
                        factor_id=k, factor_label=_label(k, reasons), student_count=counts[k]
                    )
                    for k in sorted(counts, key=lambda k: (-counts[k], order(k)))
                ],
            )
        )
    return result


def _since_shift(db: Session, shifted: set[tuple[str, int]]) -> dict[tuple[str, int], set[str]]:
    """Match placements by message order, regardless of when background jobs finished.

    Voice confirmations are also student messages, so a turn index is not a message index.
    Only a recorded shift can establish the new boundary for an affected scenario.
    """
    eligible: dict[tuple[str, int], set[str]] = {}
    if not shifted:
        return eligible
    latest: dict[tuple[str, int], str] = {}
    m = SoloMessage
    for aid, index, mid, role, changed in db.execute(
        select(
            m.attempt_id,
            m.scenario_index,
            m.id,
            m.role,
            m.observations["position_shifted"].as_boolean(),
        )
        .where(tuple_(m.attempt_id, m.scenario_index).in_(shifted))
        .order_by(m.attempt_id, m.seq)
    ):
        key = (aid, index)
        if role == "student":
            latest[key] = mid
            if key in eligible:
                eligible[key].add(mid)
        elif role == "tutor" and changed:
            eligible[key] = {latest[key]} if key in latest else set()
    return eligible


def report(
    db: Session, account: Account, activity_id: str, *, enrollment_id: str | None = None
) -> DecisionFactorsView:
    """``enrollment_id``: only this student; the class counts are then theirs alone."""
    activity, course = _owned_course(db, account, activity_id)
    revision = activities.current_revision(db, activity)
    view = DecisionFactorsView(
        activity_id=activity.id,
        revision_id=revision.id if revision else None,
        taxonomy_source="catalog",
        taxonomy_version=VERSION,
        factors=[],
        stance_space=[],
        stances=[],
        students=[],
    )
    if revision is None:
        return view
    content = revision.content or {}
    labels = {s["id"]: s["label"] for s in content.get("stance_space") or []}
    reasons = {r["id"]: r["label"] for r in content.get("reason_space") or []} or None
    if reasons is not None:
        view.taxonomy_source = "activity"
        view.taxonomy_version = revision.id
    view.factors = [
        FactorOptionView(factor_id=k, factor_label=_label(k, reasons)) for k in reasons or CATALOG
    ]
    view.stance_space = [
        FactorStanceOptionView(stance_id=k, stance_label=label) for k, label in labels.items()
    ]
    rows = db.execute(
        select(Enrollment, SoloAttempt)
        .join(SoloAttempt, SoloAttempt.account_id == Enrollment.account_id)
        .where(
            Enrollment.course_id == course.id,
            Enrollment.account_id != course.owner_id,
            SoloAttempt.activity_id == activity.id,
            SoloAttempt.revision_id == revision.id,
            *([] if enrollment_id is None else [Enrollment.id == enrollment_id]),
        )
        .order_by(Enrollment.created_at, Enrollment.id)
    ).all()
    confirmed = [
        (student, attempt, i, entry)
        for student, attempt in rows
        for i, entry in enumerate(attempt.progress[: attempt.scenario_index + 1])
        if entry.get("confirmed_summary") and entry.get("status") == "goal_met"
    ]
    cited = {
        source["message_id"]
        for _, _, _, entry in confirmed
        for source in entry["confirmed_summary"].get("sources") or []
        if source.get("message_id")
    }
    texts: dict[tuple[str, int], dict[str, str]] = defaultdict(dict)
    if cited:
        for m in db.scalars(
            select(SoloMessage).where(
                SoloMessage.id.in_(cited),
                SoloMessage.attempt_id.in_({a.id for _, a in rows}),
                SoloMessage.role == "student",
            )
        ):
            if not (m.meta or {}).get("final_feedback") and not (m.flags or {}).get("off_topic"):
                texts[m.attempt_id, m.scenario_index][m.id] = m.text
    eligible = _since_shift(
        db,
        {
            (a.id, i)
            for _, a, i, entry in confirmed
            if entry.get("last_shift_turn") is not None and entry.get("stances")
        },
    )
    students: dict[str, FactorStudentView] = {}
    for student, attempt, i, entry in confirmed:
        if student.id not in students:
            students[student.id] = FactorStudentView(
                enrollment_id=student.id, display_name=student.display_name, scenarios=[]
            )
        students[student.id].scenarios.append(
            scenario_view(
                i,
                entry,
                labels,
                texts[attempt.id, i],
                since_shift=eligible.get((attempt.id, i)),
                reasons=reasons,
            )
        )
    view.students = list(students.values())
    view.stances = class_counts(view.students, reasons)
    return view
