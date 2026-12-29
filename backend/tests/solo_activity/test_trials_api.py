"""老師的「先試一次」（題庫 3/3）：用學生身分跟蘇格拉底聊一題，題庫的題目記下試答紀錄。

試答走學生單人對話的同一套流程，放在每位老師一門自己擁有的試答課程裡；AI 跟一般課程一樣用課程
擁有者（老師）的連線，沒有就照後台「沒金鑰改用系統 AI」開關。試答只有老師自己看得到，也不算進「我的對話」的每日上限。
"""

import json

import pytest
from sqlalchemy import func, select

from app.modules.course_management import service as course_service
from app.modules.course_management.repositories import Activity, Course, Enrollment, TeacherBankItem
from app.modules.identity_access.repositories import Account
from app.modules.platform import storage, toggles
from app.modules.solo_activity import service, voice_relay
from app.modules.solo_activity.repositories import SoloAttempt, SoloMessage
from tests.ai_connection.test_connection_old_data import break_key
from tests.course_management.conftest import user
from tests.course_management.test_activities_api import act
from tests.course_management.test_courses_api import create_course
from tests.identity_access.test_account_deletion import delete_account
from tests.solo_activity.test_practice_api import record_message
from tests.solo_activity.test_solo_attempts_api import (
    NOT_MET,
    configure_ai,
    create_activity,
    do,
    ok,
    start,
)
from tests.solo_activity.test_tutor_chain import fallback, system_ai
from tests.solo_activity.voice_connection import connect_voice

TITLE = "岔道上的選擇"
SCENARIO = "一輛失控的電車衝向五個人，你可以拉下拉桿讓它轉向，但另一條軌道上有一個人。"


def teacher(client, name="owner", ai=True):
    account = user(client, name, account_role="teacher")
    profile_id = configure_ai(client) if ai else None
    return {**account, "profile_id": profile_id}


def open_trial(client, **body):
    return client.post("/api/v2/solo/trials", json=body)


def started(client, **body) -> str:
    r = open_trial(client, **body)
    assert r.status_code == 201, r.text
    return r.json()["trial_id"]


def trial(client, trial_id, record=False):
    return client.get(f"/api/v2/solo/trials/{trial_id}", params={"record": 1} if record else None)


def records(client):
    r = client.get("/api/v2/solo/trials/records")
    assert r.status_code == 200, r.text
    return r.json()


def bank_item(client, title=TITLE, scenario=SCENARIO) -> str:
    r = client.post("/api/v2/teacher-bank/items", json={"title": title, "scenario": scenario})
    assert r.status_code == 200, r.text
    return r.json()["item"]["id"]


def store_topic(topic_id="trolley"):
    return course_service.practice_bank_item(topic_id)


def counts():
    with storage.transaction() as db:
        return tuple(
            db.scalar(select(func.count()).select_from(model))
            for model in (Course, Activity, SoloAttempt)
        )


def reply(client, trial_id, tutor, text="不能主動害人"):
    tutor[1].append(NOT_MET)
    return ok(do(client, trial_id, "send_message", {"text": text}))


# ---- 開試答 --------------------------------------------------------------------------------


def test_a_store_topic_opens_a_trial_on_its_own_text(client):
    teacher(client)
    topic = store_topic()
    trial_id = started(client, topic_id=topic.id)
    view = trial(client, trial_id)
    assert view.status_code == 200, view.text
    body = view.json()
    assert body["title"] == topic.title
    attempt = body["attempt"]
    assert attempt["id"] == trial_id
    # The first scenario is the scenario text word for word, the same as for a student.
    assert attempt["scenarios"][0]["text"] == topic.body
    assert "send_message" in attempt["available_actions"]


@pytest.mark.parametrize("locale", ["zh-Hans", "en", "es"])
def test_a_store_topic_is_tried_in_the_teachers_language(client, tutor, locale):
    """The opening, the tutor's scenario and the record are the same translation, whole."""
    teacher(client)
    assert client.put("/api/v2/account/locale", json={"locale": locale}).status_code == 200
    text = store_topic("forced-evacuation").text(locale)
    trial_id = started(client, topic_id="forced-evacuation")
    view = trial(client, trial_id).json()
    assert (view["title"], view["attempt"]["scenarios"][0]["text"]) == (text.title, text.body)
    reply(client, trial_id, tutor)
    sent = "".join(m["content"] for m in tutor[0][0]["messages"])
    assert text.body in sent or json.dumps(text.body, ensure_ascii=False)[1:-1] in sent
    (row,) = records(client)
    assert (row["title"], row["scenario"]) == (text.title, text.body)
    # 收進我的題目、再拿來建立活動都是整題，不截斷
    assert bank_item(client, text.title, text.body)


def test_a_bank_item_opens_a_trial_on_its_title_and_scenario(client):
    teacher(client)
    item_id = bank_item(client)
    view = trial(client, started(client, bank_item_id=item_id)).json()
    assert view["title"] == TITLE
    assert view["attempt"]["activity_title"] == TITLE
    assert view["attempt"]["scenarios"][0]["text"] == SCENARIO


def test_a_title_of_100_letters_is_banked_and_tried(client):
    teacher(client)
    title = "t" * 100
    view = trial(client, started(client, bank_item_id=bank_item(client, title))).json()
    assert view["title"] == title


def test_a_typed_title_and_scenario_open_a_trial_unsaved(client):
    teacher(client)
    view = trial(client, started(client, title=f"  {TITLE} ", scenario=f"\n{SCENARIO}  ")).json()
    assert (view["title"], view["attempt"]["scenarios"][0]["text"]) == (TITLE, SCENARIO)
    with storage.transaction() as db:
        # Trying a question out does not put it into the teacher's 個人題庫.
        assert db.scalar(select(func.count()).select_from(TeacherBankItem)) == 0


def test_every_trial_is_in_the_teachers_one_trial_course(client):
    account = teacher(client)
    first = started(client, topic_id="trolley")
    second = started(client, restart_of=first)
    assert first != second
    with storage.transaction() as db:
        # Both in the teacher's one trial course: the teacher owns it and is its only student.
        courses = db.scalars(select(Course).where(Course.practice_kind == "trial")).all()
        assert len(courses) == 1
        assert courses[0].owner_id == account["id"]
        assert courses[0].practice_account_id == account["id"]
        assert courses[0].name == "試答"
        students = db.scalars(
            select(Enrollment.account_id).where(Enrollment.course_id == courses[0].id)
        ).all()
        assert students == [account["id"]]
    assert trial(client, first).json()["attempt"]["available_actions"] == ["send_message"]


def test_the_owner_of_an_ordinary_course_is_still_not_its_student(client):
    """Only the teacher's own 試答 course lets its owner answer; an ordinary course does not,
    even with an enrollment row for its teacher."""
    account = teacher(client)
    course = create_course(client)
    activity = create_activity(client, course["id"], title=TITLE, scenario=SCENARIO)
    assert act(client, activity["id"], "publish").status_code == 200
    with storage.transaction() as db:
        db.add(Enrollment(course_id=course["id"], account_id=account["id"], display_name="owner"))
    r = start(client, activity["id"])
    assert (r.status_code, r.json()["detail"]) == (404, "ACTIVITY_NOT_FOUND")


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"topic_id": "trolley", "bank_item_id": "x"},
        {"topic_id": "trolley", "title": TITLE, "scenario": SCENARIO},
        {"title": TITLE},
        {"scenario": SCENARIO},
        {"title": "", "scenario": SCENARIO},
        {"title": "字" * 41, "scenario": SCENARIO},
        {"title": TITLE, "scenario": "字" * 301},
        {"title": "   ", "scenario": SCENARIO},
        {"topic_id": "trolley", "extra": 1},
    ],
)
def test_one_source_exactly_or_422(client, body):
    teacher(client)
    before = counts()
    assert open_trial(client, **body).status_code == 422
    assert counts() == before


def test_an_unknown_topic_or_bank_item_is_404(client):
    teacher(client)
    r = open_trial(client, topic_id="no-such-topic")
    assert (r.status_code, r.json()["detail"]) == (404, "PRACTICE_TOPIC_NOT_FOUND")
    r = open_trial(client, bank_item_id="no-such-item")
    assert (r.status_code, r.json()["detail"]) == (404, "TEACHER_BANK_ITEM_NOT_FOUND")


def test_another_teachers_bank_item_is_404(client):
    teacher(client, "other")
    item_id = bank_item(client)
    teacher(client)
    r = open_trial(client, bank_item_id=item_id)
    assert (r.status_code, r.json()["detail"]) == (404, "TEACHER_BANK_ITEM_NOT_FOUND")


def test_students_and_guests_may_not_try(client):
    user(client, "ming")
    for call in (
        lambda: open_trial(client, topic_id="trolley"),
        lambda: client.get("/api/v2/solo/trials/records"),
        lambda: client.get("/api/v2/solo/trials/anything"),
    ):
        r = call()
        assert (r.status_code, r.json()["detail"]) == (403, "ACCOUNT_ROLE_FORBIDDEN")
    client.cookies.clear()
    r = client.post("/api/v2/auth/guest", json={"nickname": "海獺", "locale": "zh-Hant"})
    client.headers["X-CSRF-Token"] = r.json()["csrf_token"]
    r = open_trial(client, topic_id="trolley")
    assert (r.status_code, r.json()["detail"]) == (403, "GUEST_NOT_ALLOWED")


def test_no_connection_and_the_switch_off_opens_nothing(client):
    teacher(client, ai=False)
    system_ai()
    before = counts()
    r = open_trial(client, topic_id="trolley")
    assert (r.status_code, r.json()["detail"]) == (503, "TRIAL_UNAVAILABLE")
    assert counts() == before


def test_no_connection_and_the_switch_on_tries_on_the_system_ai(client, tutor):
    teacher(client, ai=False)
    owner_id = system_ai()
    fallback()
    trial_id = started(client, topic_id="trolley")
    reply(client, trial_id, tutor)
    assert tutor[0][-1]["binding"]["owner_id"] == owner_id


def test_a_key_that_no_longer_decrypts_is_the_teachers_error(client):
    account = teacher(client)
    break_key(account["profile_id"])
    system_ai()
    fallback()
    before = counts()
    r = open_trial(client, topic_id="trolley")
    assert (r.status_code, r.json()["detail"]) == (503, "PROVIDER_CREDENTIAL_DECRYPTION")
    assert counts() == before


# ---- 對話 ----------------------------------------------------------------------------------


def test_the_dialogue_runs_on_the_teachers_own_connection(client, tutor):
    account = teacher(client)
    system_ai()
    fallback()
    trial_id = started(client, topic_id="trolley")
    view = reply(client, trial_id, tutor)
    assert [m["role"] for m in view["messages"]][-2:] == ["student", "tutor"]
    assert tutor[0][-1]["binding"]["owner_id"] == account["id"]


def test_trials_are_not_held_to_the_daily_limit(client, tutor, monkeypatch):
    monkeypatch.setenv("SOCRATES_PRACTICE_DAILY_LIMIT", "1")
    teacher(client)
    trial_id = started(client, topic_id="trolley")
    for _ in range(3):
        reply(client, trial_id, tutor)
        trial_id = started(client, restart_of=trial_id)


def test_voice_opens_on_a_trial_past_the_daily_limit(client, tutor, monkeypatch):
    monkeypatch.setenv("SOCRATES_PRACTICE_DAILY_LIMIT", "1")
    account = teacher(client)
    connect_voice()
    with storage.transaction() as db:
        toggles.set_toggle(db, "voice_mode", True, "admin", 0.0)
    first = started(client, topic_id="trolley")
    reply(client, first, tutor)
    fresh = started(client, restart_of=first)
    with storage.transaction() as db:
        state = voice_relay.available(db, db.get(Account, account["id"]), fresh, service.now())
    assert state.state == "answering"


# ---- 試答紀錄 ------------------------------------------------------------------------------


def test_a_trial_counts_once_the_teacher_has_replied(client, tutor):
    teacher(client)
    topic = store_topic()
    started(client, topic_id=topic.id)
    assert records(client) == []
    trial_id = started(client, topic_id=topic.id)
    reply(client, trial_id, tutor)
    (row,) = records(client)
    assert (row["title"], row["scenario"], row["count"], row["latest_trial_id"]) == (
        topic.title,
        topic.body,
        1,
        trial_id,
    )
    with storage.transaction() as db:
        first = db.scalar(
            select(func.min(SoloMessage.created_at)).where(
                SoloMessage.attempt_id == trial_id, SoloMessage.role == "student"
            )
        )
    assert row["last_at"] == first


def test_a_typed_trial_is_never_recorded(client, tutor):
    teacher(client)
    reply(client, started(client, title=TITLE, scenario=SCENARIO), tutor)
    assert records(client) == []


def test_the_same_title_and_scenario_share_one_record(client):
    teacher(client)
    topic = store_topic()
    from_store = started(client, topic_id=topic.id)
    with storage.transaction() as db:
        db.get(SoloAttempt, from_store).state = "completed"
    from_bank = started(client, bank_item_id=bank_item(client, topic.title, topic.body))
    other = started(client, bank_item_id=bank_item(client))
    record_message(from_store, 1000.0)
    record_message(from_bank, 3000.0)
    record_message(other, 2000.0)
    rows = {row["title"]: row for row in records(client)}
    assert (rows[topic.title]["count"], rows[topic.title]["last_at"]) == (2, 3000.0)
    assert rows[topic.title]["latest_trial_id"] == from_bank
    assert (rows[TITLE]["count"], rows[TITLE]["latest_trial_id"]) == (1, other)


def test_latest_means_the_latest_first_reply(client):
    teacher(client)
    early_start = started(client, topic_id="trolley")
    late_start = started(client, restart_of=early_start)
    # Opened second but answered first: the first opened one is the latest.
    record_message(late_start, 1000.0)
    record_message(early_start, 2000.0)
    record_message(late_start, 5000.0)
    (row,) = records(client)
    assert (row["count"], row["last_at"], row["latest_trial_id"]) == (2, 2000.0, early_start)


def test_records_are_each_teachers_own(client):
    teacher(client, "other")
    record_message(started(client, topic_id="trolley"), 1000.0)
    teacher(client)
    assert records(client) == []


# ---- 只有老師自己看得到 --------------------------------------------------------------------


def test_another_teachers_trial_is_not_found(client):
    teacher(client, "other")
    trial_id = started(client, topic_id="trolley")
    teacher(client)
    assert trial(client, trial_id).status_code == 404
    assert trial(client, "no-such-trial").status_code == 404


def tried(client, tutor) -> tuple[str, str]:
    """A teacher's trial with one reply: (activity id, trial course id)."""
    trial_id = started(client, topic_id="trolley")
    reply(client, trial_id, tutor)
    with storage.transaction() as db:
        activity_id = db.get(SoloAttempt, trial_id).activity_id
        return activity_id, db.get(Activity, activity_id).course_id


# The trial course is the teacher's own, so none of these may treat it as a course they teach.
def test_a_trial_course_is_not_in_the_teachers_course_lists(client, tutor):
    teacher(client)
    tried(client, tutor)
    listing = client.get("/api/v2/courses").json()
    assert listing["teaching"] == [] and listing["learning"] == []


def test_a_trial_course_has_no_course_page_or_teacher_views(client, tutor):
    teacher(client)
    activity_id, course_id = tried(client, tutor)
    for path in (
        f"/api/v2/courses/{course_id}",
        f"/api/v2/courses/{course_id}/activities",
        f"/api/v2/solo/courses/{course_id}/students",
        f"/api/v2/solo/activities/{activity_id}/progress",
        f"/api/v2/solo/activities/{activity_id}/analysis",
        f"/api/v2/solo/activities/{activity_id}/radar",
        f"/api/v2/activities/{activity_id}",
    ):
        assert client.get(path).status_code == 404, path


def test_a_trial_sends_no_activity_notifications(client, tutor):
    teacher(client)
    tried(client, tutor)
    assert client.get("/api/v2/notifications").json() == []


def test_trying_leaves_the_course_pickers_preselection_alone(client):
    teacher(client)
    course = create_course(client)
    create_activity(client, course["id"], title=TITLE, scenario=SCENARIO)
    before = client.get("/api/v2/courses").json()["teaching"]
    started(client, topic_id="trolley")
    assert client.get("/api/v2/courses").json()["teaching"] == before


def test_a_teacher_who_only_tried_can_delete_the_account(client):
    teacher(client)
    record_message(started(client, topic_id="trolley"), 1000.0)
    assert client.get("/api/v2/account/deletion-check").json()["can_delete"] is True
    assert delete_account(client, "owner").status_code == 200


def test_a_students_dialogue_course_and_a_trial_course_live_side_by_side(client):
    """Two private courses may point at one account, one of each kind."""
    account = teacher(client)
    started(client, topic_id="trolley")
    with storage.transaction() as db:
        owner = course_service.practice_owner(db)
        learner = db.get(type(owner), account["id"])
        course_service.ensure_practice_course(db, learner, owner)
        kinds = sorted(
            db.scalars(
                select(Course.practice_kind).where(Course.practice_account_id == account["id"])
            )
        )
    assert kinds == ["dialogue", "trial"]


# ---- 唯讀 ----------------------------------------------------------------------------------


def test_record_reads_the_same_trial_with_no_actions(client, tutor):
    teacher(client)
    trial_id = started(client, topic_id="trolley")
    reply(client, trial_id, tutor)
    live = trial(client, trial_id).json()
    shown = trial(client, trial_id, record=True).json()
    assert live["attempt"]["available_actions"]
    assert shown["attempt"]["available_actions"] == []
    assert shown["attempt"]["messages"] == live["attempt"]["messages"]


# ---- 老師的資料與查一查 ----------------------------------------------------------------------


def editor_materials(client) -> tuple[str, list[str]]:
    """新增活動's 給學生看的資料: an upload and a link, still unattached, on a course of the teacher."""
    from tests.course_management.test_activity_materials import upload

    course = create_course(client)
    first = upload(client, course["id"], name="電車難題講義.pdf").json()
    second = upload(client, course["id"], name="補充.pdf").json()
    return course["id"], [second["id"], first["id"]]


def test_a_typed_trial_shows_the_editors_materials(client):
    from app.modules.course_management.repositories import ActivityMaterial

    teacher(client)
    _, ids = editor_materials(client)
    trial_id = started(client, title=TITLE, scenario=SCENARIO, material_ids=ids)
    activity_id = trial(client, trial_id).json()["attempt"]["activity_id"]

    listed = client.get(f"/api/v2/activities/{activity_id}/materials")
    assert listed.status_code == 200, listed.text
    items = listed.json()["items"]
    assert [item["title"] for item in items] == ["補充.pdf", "電車難題講義.pdf"]
    assert all(item["visible"] and item["id"] not in ids for item in items)
    file = client.get(f"/api/v2/activities/{activity_id}/materials/{items[0]['id']}/file")
    assert file.status_code == 200 and file.content.startswith(b"%PDF-")
    # The editor's own rows stay as they were: unattached, for the activity still to be saved.
    with storage.transaction() as db:
        assert all(db.get(ActivityMaterial, i).activity_id is None for i in ids)


def test_a_trial_from_a_bank_has_no_materials(client):
    teacher(client)
    trial_id = started(client, bank_item_id=bank_item(client))
    activity_id = trial(client, trial_id).json()["attempt"]["activity_id"]
    assert client.get(f"/api/v2/activities/{activity_id}/materials").json()["items"] == []


def test_materials_go_only_with_the_typed_fields(client):
    teacher(client)
    _, ids = editor_materials(client)
    before = counts()
    r = open_trial(client, bank_item_id=bank_item(client), material_ids=ids)
    assert r.status_code == 422
    assert counts() == before


def test_another_teachers_materials_open_nothing(client):
    teacher(client, "other")
    _, ids = editor_materials(client)
    teacher(client, "owner")
    before = counts()
    r = open_trial(client, title=TITLE, scenario=SCENARIO, material_ids=ids)
    assert r.status_code == 404 and r.json()["detail"] == "MATERIAL_NOT_FOUND"
    assert counts() == before


def test_a_trials_copies_are_swept_after_a_day(client):
    import time as clock

    from app.modules.course_management import materials
    from app.modules.course_management.repositories import ActivityMaterial

    teacher(client)
    _, ids = editor_materials(client)
    started(client, title=TITLE, scenario=SCENARIO, material_ids=ids)
    with storage.transaction() as db:
        assert db.scalar(select(func.count()).select_from(ActivityMaterial)) == 4
        assert materials.purge(db, clock.time()) == 0
    with storage.transaction() as db:
        assert materials.purge(db, clock.time() + materials.TRIAL_SECONDS + 1) == 2
    with storage.transaction() as db:
        left = set(db.scalars(select(ActivityMaterial.id)))
    assert left == set(ids)


def test_a_trial_searches_on_its_own_count(client, monkeypatch):
    """查一查 in a trial: the teacher's connection, SEARCH_LIMIT per trial, apart from students'."""
    import json

    from app.modules.ai_providers import classroom_gateway
    from app.modules.solo_activity.contracts import SEARCH_LIMIT
    from tests.solo_activity.test_solo_searches import FOUND, SCREEN

    replies = [SCREEN, FOUND]

    async def generate(binding, messages, schema, on_delta, **options):
        return json.loads(json.dumps(replies.pop(0))), {"provider": binding["adapter"]}

    monkeypatch.setattr(classroom_gateway, "generate", generate)
    teacher(client)
    trial_id = started(client, title=TITLE, scenario=SCENARIO)
    activity_id = trial(client, trial_id).json()["attempt"]["activity_id"]
    r = client.post(f"/api/v2/solo/activities/{activity_id}/searches", json={"query": "真實案例"})
    assert r.status_code == 201, r.text
    listed = client.get(f"/api/v2/solo/activities/{activity_id}/searches").json()
    assert (listed["limit"], listed["used"]) == (SEARCH_LIMIT, 1)
    # The next trial starts again from nothing.
    other = trial(client, started(client, restart_of=trial_id)).json()
    again = client.get(f"/api/v2/solo/activities/{other['attempt']['activity_id']}/searches")
    assert again.json()["used"] == 0
