"""建立／複製活動時自動存一份到個人題庫；課程卡片的最近一次建立活動時間（題庫 1/3）。"""

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.modules.ai_providers import service as ai_service
from app.modules.app_shell import practice_startup
from app.modules.course_management import teacher_bank
from app.modules.course_management.repositories import Activity, TeacherBankItem
from app.modules.platform import storage
from tests.course_management.conftest import switch, user
from tests.course_management.test_activities_api import act, create_activity, draft
from tests.course_management.test_courses_api import create_course

BANK = "/api/v2/teacher-bank/items"


def bank(client):
    response = client.get(BANK)
    assert response.status_code == 200, response.text
    return [(item["title"], item["scenario"]) for item in response.json()["items"]]


@pytest.fixture
def course(client):
    user(client, "owner", account_role="teacher")
    return create_course(client)


def test_creating_an_activity_banks_its_title_and_scenario(client, course):
    create_activity(client, course["id"], title=" 電車 ", scenario="五名工人。\n")
    assert bank(client) == [("電車", "五名工人。")]


def test_banking_an_existing_question_moves_it_to_top_without_a_new_row(client, course):
    create_activity(client, course["id"], title="一", scenario="甲")
    client.post(BANK, json={"title": "二", "scenario": "乙"})
    create_activity(client, course["id"], title="一", scenario="甲")
    assert bank(client) == [("一", "甲"), ("二", "乙")]


def test_copying_an_unchanged_activity_adds_nothing_but_moves_it_to_top(client, course):
    activity = create_activity(client, course["id"], title="一", scenario="甲")
    client.post(BANK, json={"title": "二", "scenario": "乙"})
    assert act(client, activity["id"], "copy").status_code == 201
    assert bank(client) == [("一", "甲"), ("二", "乙")]


def test_editing_the_activity_later_leaves_the_bank_alone(client, course):
    activity = create_activity(client, course["id"], title="一", scenario="甲")
    response = client.put(
        f"/api/v2/activities/{activity['id']}", json=draft(title="改", scenario="改過")
    )
    assert response.status_code == 200, response.text
    assert bank(client) == [("一", "甲")]


def test_deleting_the_bank_item_leaves_the_activity_alone(client, course):
    activity = create_activity(client, course["id"], title="一", scenario="甲")
    item = client.get(BANK).json()["items"][0]
    assert client.delete(f"{BANK}/{item['id']}").status_code == 204
    assert client.get(f"/api/v2/activities/{activity['id']}").status_code == 200


def test_a_students_practice_banks_nothing(client):
    practice_startup.prepare_practice(
        lambda: ai_service.platform_profile_config(
            {
                "SOCRATES_PRACTICE_LLM_API_KEY": "sk-or-v1-platform-key-0001",
                "SOCRATES_PRACTICE_LLM_MODEL": "m",
            }
        )
    )
    user(client, "ming")
    started = client.post("/api/v2/solo/practice", json={"bank_item_id": "trolley"})
    assert started.status_code == 201, started.text
    with storage.transaction() as db:
        assert db.scalars(select(TeacherBankItem)).all() == []


def test_a_failed_bank_save_does_not_fail_the_activity(client, course, monkeypatch):
    def explode(*_args, **_kwargs):
        raise IntegrityError("insert", {}, Exception("unique"))

    monkeypatch.setattr(teacher_bank, "save", explode)
    created = client.post(f"/api/v2/courses/{course['id']}/activities", json=draft())
    assert created.status_code == 201, created.text
    with storage.transaction() as db:
        assert db.get(Activity, created.json()["id"]) is not None


def test_a_lost_race_reads_the_winner_and_the_activity_succeeds(client, course, monkeypatch):
    """Another request banked the same pair between our lookup and our insert."""
    if storage.engine().dialect.name == "sqlite":
        pytest.skip("needs a second connection")
    real_find = teacher_bank._find
    calls = {"n": 0}

    def find_after_race(db, owner_id, title, scenario):
        calls["n"] += 1
        if calls["n"] == 1:
            with storage.transaction() as other:
                other.add(
                    TeacherBankItem(
                        owner_id=owner_id, title=title, scenario=scenario, banked_at=1.0
                    )
                )
            return None
        return real_find(db, owner_id, title, scenario)

    monkeypatch.setattr(teacher_bank, "_find", find_after_race)
    create_activity(client, course["id"], title="一", scenario="甲")
    assert bank(client) == [("一", "甲")]


# ---- 課程卡片：最近一次建立活動的時間 ---------------------------------------------------------


def teaching(client):
    response = client.get("/api/v2/courses")
    assert response.status_code == 200, response.text
    return {card["id"]: card for card in response.json()["teaching"]}


def test_course_card_has_no_last_activity_time_without_activities(client, course):
    assert teaching(client)[course["id"]]["last_activity_created_at"] is None


def _set_created_at(activity_id, at):
    with storage.transaction() as db:
        db.get(Activity, activity_id).created_at = at


def test_course_card_last_activity_time_counts_copies_not_deleted(client, course):
    other = create_course(client, name="另一門")
    first = create_activity(client, course["id"])
    _set_created_at(first["id"], 1000.0)
    _set_created_at(create_activity(client, other["id"])["id"], 2000.0)
    copied = act(client, first["id"], "copy")
    assert copied.status_code == 201
    _set_created_at(copied.json()["id"], 3000.0)
    cards = teaching(client)
    assert cards[course["id"]]["last_activity_created_at"] == 3000.0
    assert cards[other["id"]]["last_activity_created_at"] == 2000.0

    with storage.transaction() as db:
        db.get(Activity, copied.json()["id"]).deleted = True
    assert teaching(client)[course["id"]]["last_activity_created_at"] == 1000.0


def test_other_teachers_activities_do_not_change_my_bank(client, course):
    user(client, "other", account_role="teacher")
    other_course = create_course(client)
    create_activity(client, other_course["id"], title="別人的", scenario="乙")
    switch(client, {"username": "owner"})
    assert bank(client) == []
