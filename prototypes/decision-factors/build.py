"""Render the simulated class with the same citation validation and counts as the API."""

import json
import runpy
from pathlib import Path

from app.modules.llm_runtime.contracts import ReasonCitation
from app.modules.solo_activity.contracts import FactorStudentView
from app.modules.solo_activity.decision_factors import class_counts, scenario_view
from app.modules.solo_activity.service import _located

HERE = Path(__file__).resolve().parent
FIXTURE = runpy.run_path(str(HERE.parent / "radar-evaluation/students.py"))
READINGS = json.loads((HERE / "observations.json").read_text())
LABELS = {"pull": "拉桿", "hold": "不拉桿", "conditional": "依條件決定", "alternative": "另選方案"}


def student(i, row):
    sid = f"S{i:02d}"
    case = READINGS[sid]
    _, messages, summary = row["scenarios"][0]
    texts = {f"m{n}": (f"{sid}-m{n}", text) for n, text in enumerate(messages, 1)}
    citations = [
        ReasonCitation(message_ref=ref, quote=texts[ref][1], factor_ids=tags)
        for ref, tags in case["quotes"].items()
    ]
    sources = _located(citations, texts)
    assert len(sources) == len(citations)
    entry = {
        "confirmed_summary": {**summary, "sources": sources},
        "source_factors": [source.factor_ids for source in citations],
        "stances": [{"stance_id": case["stance"]}],
    }
    result = scenario_view(0, entry, LABELS, dict(texts.values()))
    return FactorStudentView(enrollment_id=sid, display_name=sid, scenarios=[result])


def render():
    rows = FIXTURE["STUDENTS"]
    students = [student(i, row) for i, row in enumerate(rows, 1)]
    counts = class_counts(students)
    assert len(students) == len(READINGS) == sum(x.student_count for x in counts)
    again = [student(i, row) for i, row in enumerate(rows, 1)]
    assert students == again and counts == class_counts(again[::-1])
    for n in range(1, len(students)):
        # The arrival of another classmate may affect only that stance and their own factors.
        prior = {g.stance_id: g for g in class_counts(students[:n])}
        added = students[n].scenarios[0]
        for group in class_counts(students[:n + 1]):
            old = prior.get(group.stance_id)
            if group.stance_id != added.stance_id:
                assert old == group
                continue
            assert group.student_count == (old.student_count if old else 0) + 1
            expected = {f.factor_id: f.student_count for f in old.factors} if old else {}
            for factor in added.factors:
                expected[factor.factor_id] = expected.get(factor.factor_id, 0) + 1
            assert {f.factor_id: f.student_count for f in group.factors} == expected
    payload = {
        "question": FIXTURE["S1"],
        "groups": [item.model_dump() for item in counts],
        "people": [
            {"id": p.enrollment_id, **p.scenarios[0].model_dump(),
             **READINGS[p.enrollment_id], "messages": row["scenarios"][0][1]}
            for p, row in zip(students, rows, strict=True)
        ],
    }
    data = json.dumps(payload, ensure_ascii=False).replace("<", "\\u003c")
    return (HERE / "template.html").read_text().replace("__DATA__", data)


if __name__ == "__main__":
    print(render())
