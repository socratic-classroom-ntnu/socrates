"""Read the teacher's decision factors without re-running a model or changing an attempt."""

from collections import Counter, defaultdict
from typing import Any

from sqlalchemy import select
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
    FactorScenarioView,
    FactorStanceView,
    FactorStudentView,
)
from app.modules.solo_activity.factor_catalog import CATALOG, VERSION, legacy_factors
from app.modules.solo_activity.repositories import SoloAttempt, SoloMessage
from app.modules.solo_activity.teacher_attempt import _owned_course


def scenario_view(
    index: int,
    entry: dict[str, Any],
    labels: dict[str, str],
    messages: dict[str, str],
) -> FactorScenarioView:
    """Messages must belong to this student and this scenario. Recheck the exact substring."""
    summary = entry["confirmed_summary"]
    placements = entry.get("stances") or []
    stance = placements[-1]["stance_id"] if placements else None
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
        evidence = DecisionSourceView(
            **located.model_dump(), method="rule" if ids is None else "tutor"
        )
        for key in legacy_factors(quote, messages[mid]) if ids is None else ids:
            if key in CATALOG and evidence not in by_factor[key]:
                by_factor[key].append(evidence)
    return FactorScenarioView(
        scenario_index=index,
        current_position=summary["current_position"],
        stance_id=stance,
        stance_label=labels[stance] if stance is not None else "未歸類",
        evidence_status="classified"
        if by_factor
        else "unclassified"
        if verified
        else "no_verified_quote",
        factors=[
            DecisionFactorView(factor_id=k, label=CATALOG[k][0], sources=by_factor[k])
            for k in sorted(by_factor)
        ],
    )


def class_counts(students: list[FactorStudentView]) -> list[FactorStanceView]:
    """Only the shared problem is comparable. Count each enrollee once per factor."""
    groups: dict[str | None, dict[str, FactorScenarioView]] = defaultdict(dict)
    for student in students:
        for scenario in student.scenarios:
            if scenario.scenario_index == 0:
                groups[scenario.stance_id][student.enrollment_id] = scenario
    result = []
    for stance in sorted(groups, key=lambda key: (key is None, key or "")):
        rows = list(groups[stance].values())
        counts: Counter[str] = Counter()
        for row in rows:
            counts.update({f.factor_id for f in row.factors})
        result.append(
            FactorStanceView(
                stance_id=stance,
                stance_label=rows[0].stance_label,
                student_count=len(rows),
                classified_count=sum(bool(r.factors) for r in rows),
                factors=[
                    DecisionFactorCountView(
                        factor_id=k, label=CATALOG[k][0], student_count=counts[k]
                    )
                    for k in sorted(counts, key=lambda k: (-counts[k], k))
                ],
            )
        )
    return result


def report(db: Session, account: Account, activity_id: str) -> DecisionFactorsView:
    activity, course = _owned_course(db, account, activity_id)
    revision = activities.current_revision(db, activity)
    view = DecisionFactorsView(
        activity_id=activity.id,
        revision_id=revision.id if revision else None,
        taxonomy_version=VERSION,
        stances=[],
        students=[],
    )
    if revision is None:
        return view
    labels = {s["id"]: s["label"] for s in (revision.content or {}).get("stance_space") or []}
    rows = db.execute(
        select(Enrollment, SoloAttempt)
        .join(SoloAttempt, SoloAttempt.account_id == Enrollment.account_id)
        .where(
            Enrollment.course_id == course.id,
            Enrollment.account_id != course.owner_id,
            SoloAttempt.activity_id == activity.id,
            SoloAttempt.revision_id == revision.id,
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
    students: dict[str, FactorStudentView] = {}
    for student, attempt, i, entry in confirmed:
        if student.id not in students:
            students[student.id] = FactorStudentView(
                enrollment_id=student.id, display_name=student.display_name, scenarios=[]
            )
        students[student.id].scenarios.append(scenario_view(i, entry, labels, texts[attempt.id, i]))
    view.students = list(students.values())
    view.stances = class_counts(view.students)
    return view
