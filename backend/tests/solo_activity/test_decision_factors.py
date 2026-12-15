"""From the tutor's citations to a teacher's class totals, without exposing private tags."""

import json

from sqlalchemy import select

from app.modules.course_management.repositories import Activity, ActivityRevision
from app.modules.platform import storage
from app.modules.solo_activity.contracts import FactorStudentView
from app.modules.solo_activity.decision_factors import class_counts, scenario_view
from app.modules.solo_activity.factor_catalog import CATALOG
from app.modules.solo_activity.repositories import SoloAttempt, SoloMessage
from tests.course_management.conftest import switch, user
from tests.solo_activity.test_solo_analysis_api import answered_student, confirmed, set_attempt
from tests.solo_activity.test_solo_attempts_api import (
    MET,
    NOT_MET,
    answer,
    confirm,
    do,
    ok,
    setup,
    start,
    start_and_answer,
)
from tests.solo_activity.test_solo_extension import EXTENSION


def read(client, s):
    return client.get(f"/api/v2/solo/activities/{s['activity_id']}/decision-factors")


def tagged(*sources):
    return {**MET, "summary": {**MET["summary"], "sources": list(sources)}}


def test_tags_follow_valid_sources_only_and_only_after_confirmation(client, tutor):
    calls, replies = tutor
    s = setup(client)
    aid = ok(start(client, s["activity_id"]))["id"]
    replies.append(NOT_MET)
    answer(client, aid)
    replies.append(
        tagged(
            {"message_ref": "m1", "quote": "編造", "factor_ids": ["law"]},
            {
                "message_ref": "m2",
                "quote": "不能由我決定",
                "factor_ids": ["consent", "consent", "bogus"],
            },
            {"message_ref": "m9", "quote": "不能由我決定", "factor_ids": ["agency"]},
        )
    )
    view = answer(client, aid, "🎈不能由我決定")
    assert view["state"] == "confirming"
    assert "factor_ids" not in json.dumps(view)
    assert "source_factors" not in json.dumps(view)
    assert read(client, s).status_code == 404
    switch(client, s["teacher"])
    assert ok(read(client, s))["students"] == []
    switch(client, s["student"])
    replies.append(EXTENSION)
    done = confirm(client, aid, view)
    assert "consent" not in json.dumps(done)
    assert "factor_ids" not in json.dumps(calls[-1]["messages"])
    switch(client, s["teacher"])
    before = len(calls)
    result = ok(read(client, s))
    assert result == ok(read(client, s))
    assert len(calls) == before
    (student,) = result["students"]
    (scenario,) = student["scenarios"]
    assert scenario["stance_id"] is None
    (factor,) = scenario["factors"]
    assert factor == {
        "factor_id": "consent",
        "label": "尊重當事人決定",
        "sources": [
            {
                "message_id": view["messages"][-2]["id"],
                "quote": "不能由我決定",
                "start": 2,
                "end": 8,
                "method": "tutor",
            }
        ],
    }
    assert result["stances"][0]["classified_count"] == 1
    user(client, "another", account_role="teacher")
    assert read(client, s).status_code == 404


def test_rejected_factors_never_survive_a_revision(client, tutor):
    _, replies = tutor
    s = setup(client)
    aid = ok(start(client, s["activity_id"]))["id"]
    replies.append(NOT_MET)
    answer(client, aid)
    replies.append(tagged({"message_ref": "m2", "quote": "要看法律", "factor_ids": ["law"]}))
    view = answer(client, aid, "要看法律")
    assert view["state"] == "confirming"
    ok(do(client, aid, "revise_viewpoint"))
    with storage.transaction() as db:
        assert db.get(SoloAttempt, aid).progress[0]["source_factors"] == []
    switch(client, s["teacher"])
    assert ok(read(client, s))["stances"] == []


def test_no_cross_student_scenario_revision_or_tutor_evidence(client, tutor):
    s = setup(client)
    first = start_and_answer(client, s["activity_id"], tutor)
    other = answered_student(client, s, "another", tutor)
    set_attempt(other["id"], "completed", 0, confirmed("舊版"))
    with storage.transaction() as db:
        rev = db.get(ActivityRevision, db.get(Activity, s["activity_id"]).current_revision_id)
        new = ActivityRevision(
            activity_id=s["activity_id"],
            number=rev.number + 1,
            content=rev.content,
            content_hash="different",
        )
        db.add(new)
        db.flush()
        db.get(SoloAttempt, other["id"]).revision_id = new.id
        db.add(
            SoloMessage(
                attempt_id=first["id"], seq=90, role="student", scenario_index=1, text="親手造成"
            )
        )
        db.add(
            SoloMessage(
                attempt_id=first["id"],
                seq=91,
                role="student",
                scenario_index=0,
                text="親手造成",
                meta={"final_feedback": True},
            )
        )
        db.add(
            SoloMessage(
                attempt_id=first["id"],
                seq=92,
                role="student",
                scenario_index=0,
                text="親手造成",
                flags={"off_topic": 1},
            )
        )
        db.flush()
        bad = [
            {"message_id": m.id, "quote": m.text}
            for m in db.scalars(
                select(SoloMessage).where(SoloMessage.attempt_id.in_([first["id"], other["id"]]))
            )
            if m.attempt_id != first["id"] or m.role != "student" or m.seq >= 90
        ]
        assert len(bad) >= 5
    entry = confirmed()
    entry["confirmed_summary"]["sources"] = bad
    entry["source_factors"] = [["agency"]] * len(bad)
    set_attempt(first["id"], "completed", 0, entry)
    switch(client, s["teacher"])
    (only,) = ok(read(client, s))["students"]
    assert only["scenarios"][0]["evidence_status"] == "no_verified_quote"
    assert only["scenarios"][0]["factors"] == []


def scenario(text, tags=None, index=0):
    entry = {
        "confirmed_summary": {
            "current_position": "拉桿",
            "sources": [{"message_id": "a", "quote": text}] * 2,
        },
        "stances": [{"stance_id": "old"}, {"stance_id": "pull"}],
        "source_factors": [tags, tags],
    }
    return scenario_view(index, entry, {"old": "不拉", "pull": "拉桿"}, {"a": text})


def test_count_people_not_quotes_and_keep_followups_separate():
    students = [
        FactorStudentView(
            enrollment_id=str(i),
            display_name="同名",
            scenarios=[scenario(text), scenario("要看法律", index=1)],
        )
        for i, text in enumerate(["救比較多人", "能少死四個人", "就這樣"])
    ]
    result = class_counts(students)
    assert result == class_counts(list(reversed(students)))
    assert result == class_counts(students + students)
    (stance,) = result
    assert (stance.stance_id, stance.student_count, stance.classified_count) == ("pull", 3, 2)
    (factor,) = stance.factors
    assert (factor.factor_id, factor.student_count) == ("lives", 2)
    assert students[0].scenarios[0].factors[0].sources[0].method == "rule"
    assert len(students[0].scenarios[0].factors[0].sources) == 1
    assert students[2].scenarios[0].evidence_status == "unclassified"
    assert not scenario("有人說「多救四個」，我不同意").factors
    assert not scenario("多救四個", []).factors


def test_prompt_uses_the_catalog():
    from app.modules.llm_runtime.prompts import ROOT

    template = json.loads((ROOT / "prompts/classroom/programs.json").read_text())["programs"][
        "solo_tutor"
    ]["template"]
    assert all(f"{key}（{label}）" in template for key, (label, _) in CATALOG.items())


def test_spoken_turn_keeps_the_same_tags(client, tutor):
    from tests.solo_activity.test_solo_voice_turns import answered, judged, said

    _, replies = tutor
    s = setup(client)
    aid = ok(start(client, s["activity_id"]))["id"]
    replies.append(NOT_MET)
    said(aid, "不能主動害人")
    replies.append(
        tagged({"message_ref": "m2", "quote": "是我親手造成的", "factor_ids": ["agency"]})
    )
    step = said(aid, "因為是我親手造成的")
    answered(aid, step, "對", replies, model=judged())
    switch(client, s["teacher"])
    (student,) = ok(read(client, s))["students"]
    (factor,) = student["scenarios"][0]["factors"]
    assert factor["factor_id"] == "agency"
    assert factor["sources"][0]["method"] == "tutor"


def test_every_factor_code_can_travel_with_a_quote_without_blocking_the_reply():
    from app.modules.llm_runtime.iron_rules import check

    context = {"student_messages": [{"ref": "m1", "text": "我自己來"}], "output_locale": "zh-Hant"}
    for key in CATALOG:
        turn = tagged({"message_ref": "m1", "quote": "我自己來", "factor_ids": [key]})
        assert check("solo_tutor", turn, context=context) == "", key
