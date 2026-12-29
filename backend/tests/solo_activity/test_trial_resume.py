"""先試一次 again on the same question goes back to the trial left unfinished: its dialogue, its
scenarios and what was looked up in it (查一查) are all still there."""

from concurrent.futures import ThreadPoolExecutor

import pytest
from sqlalchemy import func, select

from app.modules.course_management import materials
from app.modules.platform import storage
from app.modules.solo_activity.repositories import SoloAttempt, SoloSearch, TeacherTrial
from tests.solo_activity.test_practice_api import record_message
from tests.solo_activity.test_solo_attempts_api import ok
from tests.solo_activity.test_trials_api import (
    SCENARIO,
    TITLE,
    bank_item,
    editor_materials,
    open_trial,
    records,
    reply,
    store_topic,
    teacher,
    trial,
)
from tests.translation.helpers import set_locale

TYPED = {"title": TITLE, "scenario": SCENARIO}


def press(client, **body) -> tuple[str, bool]:
    r = open_trial(client, **body)
    assert r.status_code == 201, r.text
    return r.json()["trial_id"], r.json()["resumed"]


def looked_up(trial_id: str) -> str:
    """One finished 查一查 in the trial; its activity id."""
    with storage.transaction() as db:
        row = db.get(SoloAttempt, trial_id)
        db.add(
            SoloSearch(
                activity_id=row.activity_id,
                account_id=row.account_id,
                kind="free",
                query="真實案例",
                outcome="empty",
                counted=False,
                result={"summary": "", "sources": [], "suggestions": []},
            )
        )
        return row.activity_id


def trials_made() -> int:
    with storage.transaction() as db:
        return db.scalar(select(func.count()).select_from(TeacherTrial))


def change(trial_id: str, **values) -> None:
    with storage.transaction() as db:
        row = db.get(TeacherTrial, trial_id)
        for name, value in values.items():
            setattr(row, name, value)


@pytest.mark.parametrize("entry", ["store", "bank", "typed"])
def test_the_same_question_goes_back_to_the_unfinished_trial(client, tutor, entry):
    teacher(client)
    body = {
        "store": lambda: {"topic_id": "trolley"},
        "bank": lambda: {"bank_item_id": bank_item(client)},
        "typed": lambda: TYPED,
    }[entry]()
    first, resumed = press(client, **body)
    assert resumed is False
    reply(client, first, tutor)
    activity_id = looked_up(first)
    before = ok(trial(client, first))
    assert press(client, **body) == (first, True)
    assert ok(trial(client, first))["attempt"]["messages"] == before["attempt"]["messages"]
    listed = ok(client.get(f"/api/v2/solo/activities/{activity_id}/searches"))
    assert [item["query"] for item in listed["items"]] == ["真實案例"]
    assert trials_made() == 1


def test_a_trial_with_only_a_search_is_gone_back_to(client):
    teacher(client)
    first, _ = press(client, **TYPED)
    looked_up(first)
    assert press(client, **TYPED) == (first, True)


def test_one_question_is_one_trial_from_every_entry(client):
    teacher(client)
    topic = store_topic()
    typed, _ = press(client, title=topic.title, scenario=topic.body)
    record_message(typed, 1000.0)
    assert records(client) == []
    assert press(client, topic_id=topic.id) == (typed, True)
    assert press(client, bank_item_id=bank_item(client, topic.title, topic.body)) == (typed, True)
    # Now tried from a bank too, and still one trial.
    [row] = records(client)
    assert (row["count"], row["latest_trial_id"]) == (1, typed)


def test_going_back_does_not_count_again(client, tutor):
    teacher(client)
    first, _ = press(client, topic_id="trolley")
    reply(client, first, tutor)
    before = records(client)
    press(client, topic_id="trolley")
    assert records(client) == before
    assert before[0]["count"] == 1


@pytest.mark.parametrize("changed", [{"title": "另一個題名"}, {"scenario": SCENARIO + "怎麼辦？"}])
def test_other_words_open_a_new_trial(client, changed):
    teacher(client)
    first, _ = press(client, **TYPED)
    looked_up(first)
    second, resumed = press(client, **{**TYPED, **changed})
    assert (second != first, resumed) == (True, False)


def test_another_interface_language_opens_a_new_trial(client, monkeypatch):
    # Off: both open on the same original, so only the language tells them apart.
    monkeypatch.setenv("SOCRATES_TRANSLATION", "off")
    teacher(client)
    first, _ = press(client, **TYPED)
    looked_up(first)
    set_locale("owner", "en")
    second, resumed = press(client, **TYPED)
    assert (second != first, resumed) == (True, False)
    looked_up(second)
    set_locale("owner", "zh-Hant")
    assert press(client, **TYPED) == (first, True)


def test_the_materials_are_part_of_the_question(client):
    teacher(client)
    _, ids = editor_materials(client)
    first, _ = press(client, **TYPED, material_ids=ids)
    looked_up(first)
    assert press(client, **TYPED, material_ids=ids) == (first, True)
    for other in ([], ids[:1], ids[::-1]):
        assert press(client, **TYPED, material_ids=other)[0] != first


def test_a_file_with_other_bytes_is_another_material(client):
    from app.modules.course_management.repositories import ActivityMaterialFile

    teacher(client)
    _, ids = editor_materials(client)
    first, _ = press(client, **TYPED, material_ids=ids)
    looked_up(first)
    with storage.transaction() as db:
        stored = db.get(ActivityMaterialFile, ids[0])
        stored.data = stored.data + b"\n"
    assert press(client, **TYPED, material_ids=ids)[0] != first


def test_a_finished_trial_is_not_gone_back_to(client):
    teacher(client)
    older, _ = press(client, **TYPED)
    looked_up(older)
    newer, _ = press(client, restart_of=older)
    looked_up(newer)
    with storage.transaction() as db:
        db.get(SoloAttempt, newer).state = "completed"
    third, resumed = press(client, **TYPED)
    # Nor the one left behind by 重新開始.
    assert (third in (older, newer), resumed) == (False, False)


def test_after_a_day_a_new_trial_opens(client):
    teacher(client)
    first, _ = press(client, **TYPED)
    looked_up(first)
    with storage.transaction() as db:
        opened = db.get(TeacherTrial, first).created_at
    change(first, created_at=opened - materials.TRIAL_SECONDS + 60)
    assert press(client, **TYPED) == (first, True)
    change(first, created_at=opened - materials.TRIAL_SECONDS - 1)
    assert press(client, **TYPED)[0] != first


def test_another_teachers_trial_is_not_gone_back_to(client):
    teacher(client, "other")
    first, _ = press(client, **TYPED)
    looked_up(first)
    teacher(client)
    assert press(client, **TYPED)[0] != first


def test_pressing_twice_at_once_opens_one_trial(client):
    teacher(client)
    with ThreadPoolExecutor(2) as pool:
        opened = list(pool.map(lambda _: press(client, **TYPED), range(2)))
    assert opened[0][0] == opened[1][0]
    assert trials_made() == 1


def test_a_trial_with_words_in_it_is_reached_without_a_connection(client, monkeypatch):
    teacher(client)
    first, _ = press(client, **TYPED)
    monkeypatch.setattr("app.modules.solo_activity.tutor_chain.owner_bindings", lambda *_: [])
    r = open_trial(client, **TYPED)
    assert (r.status_code, r.json()["detail"]) == (503, "TRIAL_UNAVAILABLE")
    looked_up(first)
    assert press(client, **TYPED) == (first, True)


# ---- 重新開始 --------------------------------------------------------------------------------


def test_restarting_opens_the_same_question_afresh(client, tutor):
    teacher(client)
    first, _ = press(client, bank_item_id=bank_item(client))
    reply(client, first, tutor)
    second, resumed = press(client, restart_of=first)
    assert (second != first, resumed) == (True, False)
    view = ok(trial(client, second))
    assert (view["title"], view["attempt"]["scenarios"][0]["text"]) == (TITLE, SCENARIO)
    assert "student" not in [m["role"] for m in view["attempt"]["messages"]]
    # 先試一次 now goes to the new one, and both count once the teacher replied.
    reply(client, second, tutor)
    assert press(client, **TYPED) == (second, True)
    assert records(client)[0]["count"] == 2


def test_restarting_twice_opens_one_trial(client):
    teacher(client)
    first, _ = press(client, **TYPED)
    looked_up(first)
    second, _ = press(client, restart_of=first)
    assert press(client, restart_of=first) == (second, False)
    # Once something was said in it, a restart from the old page is again a fresh one.
    looked_up(second)
    assert press(client, restart_of=first)[0] not in (first, second)


def test_restarting_keeps_the_materials(client):
    teacher(client)
    _, ids = editor_materials(client)
    first, _ = press(client, **TYPED, material_ids=ids)
    restarted = ok_restart(client, first)
    assert restarted["materials_expired"] is False
    activity_id = ok(trial(client, restarted["trial_id"]))["attempt"]["activity_id"]
    items = ok(client.get(f"/api/v2/activities/{activity_id}/materials"))["items"]
    assert [item["title"] for item in items] == ["補充.pdf", "電車難題講義.pdf"]


def test_restarting_after_the_materials_were_swept_says_so(client):
    teacher(client)
    _, ids = editor_materials(client)
    first, _ = press(client, **TYPED, material_ids=ids)
    with storage.transaction() as db:
        opened = db.get(TeacherTrial, first).created_at
        assert materials.purge(db, opened + materials.TRIAL_SECONDS + 60) == 2
    again = ok_restart(client, first)
    assert again["materials_expired"] is True
    # The same answer to a second press; and one that never had any has lost none.
    assert ok_restart(client, first) == again
    assert ok_restart(client, again["trial_id"])["materials_expired"] is False


def ok_restart(client, trial_id: str) -> dict:
    r = open_trial(client, restart_of=trial_id)
    assert r.status_code == 201, r.text
    return r.json()


def test_only_the_teachers_own_trial_restarts(client):
    teacher(client, "other")
    first, _ = press(client, **TYPED)
    teacher(client)
    r = open_trial(client, restart_of=first)
    assert (r.status_code, r.json()["detail"]) == (404, "SOLO_ATTEMPT_NOT_FOUND")
    assert open_trial(client, restart_of=first, topic_id="trolley").status_code == 422
