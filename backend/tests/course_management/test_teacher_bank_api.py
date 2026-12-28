"""個人題庫 API：/teacher-bank/items（題庫 1/3）。"""

import pytest

from tests.course_management.conftest import switch, user

BASE = "/api/v2/teacher-bank/items"


def create_item(client, title="電車難題", scenario="一輛失控的電車正駛向五名工人。"):
    response = client.post(BASE, json={"title": title, "scenario": scenario})
    assert response.status_code == 200, response.text
    return response.json()


def titles(client):
    response = client.get(BASE)
    assert response.status_code == 200, response.text
    return [item["title"] for item in response.json()["items"]]


@pytest.fixture
def teacher(client):
    return user(client, "owner", account_role="teacher")


def test_create_returns_item_and_created_flag(client, teacher):
    body = create_item(client)
    assert body["created"] is True
    assert body["item"]["title"] == "電車難題"
    assert body["item"]["scenario"] == "一輛失控的電車正駛向五名工人。"
    assert body["item"]["translated_title"] is None
    assert body["item"]["translated_scenario"] is None


def test_list_puts_most_recently_banked_first(client, teacher):
    create_item(client, "一", "甲")
    create_item(client, "二", "乙")
    create_item(client, "三", "丙")
    assert titles(client) == ["三", "二", "一"]


def test_create_identical_returns_existing_and_moves_it_to_top(client, teacher):
    first = create_item(client, "一", "甲")
    create_item(client, "二", "乙")
    again = create_item(client, "一", "甲")
    assert again["created"] is False
    assert again["item"]["id"] == first["item"]["id"]
    assert titles(client) == ["一", "二"]


def test_create_strips_surrounding_whitespace_including_newlines_and_fullwidth(client, teacher):
    first = create_item(client, "　電車難題\n", " 一輛電車。\n\n")
    assert first["item"]["title"] == "電車難題"
    assert first["item"]["scenario"] == "一輛電車。"
    again = create_item(client, "電車難題", "一輛電車。")
    assert again["created"] is False
    assert again["item"]["id"] == first["item"]["id"]


def test_same_title_different_scenario_is_a_different_item(client, teacher):
    create_item(client, "一", "甲")
    assert create_item(client, "一", "乙")["created"] is True
    assert titles(client) == ["一", "一"]


@pytest.mark.parametrize(
    "body",
    [
        {"title": "", "scenario": "甲"},
        {"title": "一", "scenario": "   "},
        {"title": "字" * 41, "scenario": "甲"},
        {"title": "一", "scenario": "字" * 301},
        {"title": "一"},
    ],
)
def test_create_validates_lengths(client, teacher, body):
    assert client.post(BASE, json=body).status_code == 422


def test_get_one(client, teacher):
    item = create_item(client)["item"]
    response = client.get(f"{BASE}/{item['id']}")
    assert response.status_code == 200
    assert response.json() == item


def test_patch_updates_and_moves_to_top(client, teacher):
    first = create_item(client, "一", "甲")["item"]
    create_item(client, "二", "乙")
    response = client.patch(f"{BASE}/{first['id']}", json={"title": "一改", "scenario": "甲改"})
    assert response.status_code == 200, response.text
    assert response.json() == {**first, "title": "一改", "scenario": "甲改"}
    assert titles(client) == ["一改", "二"]


def test_patch_without_change_does_not_move(client, teacher):
    first = create_item(client, "一", "甲")["item"]
    create_item(client, "二", "乙")
    response = client.patch(f"{BASE}/{first['id']}", json={"title": " 一 ", "scenario": "甲\n"})
    assert response.status_code == 200
    assert titles(client) == ["二", "一"]


def test_patch_into_another_item_is_409(client, teacher):
    first = create_item(client, "一", "甲")["item"]
    create_item(client, "二", "乙")
    response = client.patch(f"{BASE}/{first['id']}", json={"title": "二", "scenario": "乙"})
    assert response.status_code == 409
    assert response.json()["detail"] == "TEACHER_BANK_DUPLICATE"
    assert titles(client) == ["二", "一"]


def test_patch_requires_both_fields(client, teacher):
    item = create_item(client)["item"]
    assert client.patch(f"{BASE}/{item['id']}", json={"title": "新"}).status_code == 422


def test_delete(client, teacher):
    item = create_item(client)["item"]
    assert client.delete(f"{BASE}/{item['id']}").status_code == 204
    assert titles(client) == []
    assert client.get(f"{BASE}/{item['id']}").status_code == 404


def test_other_teachers_items_are_404(client, teacher):
    item = create_item(client)["item"]
    user(client, "other", account_role="teacher")
    assert client.get(BASE).json()["items"] == []
    for response in (
        client.get(f"{BASE}/{item['id']}"),
        client.patch(f"{BASE}/{item['id']}", json={"title": "x", "scenario": "y"}),
        client.delete(f"{BASE}/{item['id']}"),
    ):
        assert response.status_code == 404
        assert response.json()["detail"] == "TEACHER_BANK_ITEM_NOT_FOUND"
    switch(client, teacher)
    assert titles(client) == ["電車難題"]


def test_missing_id_is_404(client, teacher):
    response = client.get(f"{BASE}/no-such-id")
    assert response.status_code == 404
    assert response.json()["detail"] == "TEACHER_BANK_ITEM_NOT_FOUND"


def test_students_are_forbidden(client):
    user(client, "pupil", account_role="student")
    for response in (
        client.get(BASE),
        client.post(BASE, json={"title": "一", "scenario": "甲"}),
        client.get(f"{BASE}/x"),
        client.delete(f"{BASE}/x"),
    ):
        assert response.status_code == 403
        assert response.json()["detail"] == "ACCOUNT_ROLE_FORBIDDEN"
