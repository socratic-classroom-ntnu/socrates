"""What a teacher only reads (course names, activity titles, 個人題庫) comes in their interface
language when a stored translation exists. What they edit stays the original, and no AI is called."""

import pytest
from sqlalchemy import event

from app.modules.course_management import practice
from app.modules.platform import storage
from tests.course_management.conftest import switch, user
from tests.course_management.test_activities_api import create_activity
from tests.solo_activity.test_solo_attempts_api import setup, start
from tests.translation.helpers import cell, edit, ok, set_locale

BANK = "/api/v2/teacher-bank/items"


def write(client, kind, owner_id, field, text, locale="en"):
    """The teacher's own translation: no AI involved."""
    view = ok(client.get(f"/api/v2/{kind}/{owner_id}/translations"))
    source = cell(view, locale, field)["source_hash"]
    ok(edit(client, kind, owner_id, locale, field, text, source))


@pytest.fixture
def s(client, ai):
    """A published activity with one answer; its course and title have an English translation."""
    s = setup(client)
    start(client, s["activity_id"])
    switch(client, s["teacher"])
    write(client, "courses", s["course"]["id"], "name", "Tech ethics")
    write(client, "activities", s["activity_id"], "title", "Week one")
    s["title"] = ok(client.get(f"/api/v2/activities/{s['activity_id']}"))["draft"]["title"]
    set_locale(s["teacher"]["username"], "en")
    yield s
    assert ai.calls == [] and ai.other == []


def reading(client, s):
    """Every teacher page that shows the names, as (course, activity)."""
    course, activity = s["course"]["id"], s["activity_id"]
    [home] = ok(client.get("/api/v2/courses"))["teaching"]
    page = ok(client.get(f"/api/v2/courses/{course}?role=teacher"))
    [card] = ok(client.get(f"/api/v2/courses/{course}/activities?role=teacher"))["items"]
    projector = ok(client.get(f"/api/v2/activities/{activity}"))
    # What is edited or compared by name is the original on all of them.
    assert home["name"] == page["name"] == "科技倫理"
    assert card["title"] == projector["draft"]["title"] == s["title"]
    roster = ok(client.get(f"/api/v2/solo/courses/{course}/students"))
    student = roster["students"][0]["enrollment_id"]
    live = ok(client.get(f"/api/v2/solo/activities/{activity}/progress"))
    analysis = ok(client.get(f"/api/v2/solo/activities/{activity}/analysis"))
    transcript = ok(client.get(f"/api/v2/solo/activities/{activity}/students/{student}/attempt"))
    return {
        "home": home["translated_name"],
        "page": page["translated_name"],
        "card": card["translated_title"],
        "projector": projector["translated_title"],
        "roster": roster["course_name"],
        "live": (live["course_name"], live["title"]),
        "analysis": (analysis["course_name"], analysis["title"]),
        "transcript": (
            transcript["activity"]["course_name"],
            transcript["activity"]["title"],
        ),
    }


def test_every_teacher_page_reads_in_the_interface_language(client, s):
    names = ("Tech ethics", "Week one")
    assert reading(client, s) == {
        "home": "Tech ethics",
        "page": "Tech ethics",
        "card": "Week one",
        "projector": "Week one",
        "roster": "Tech ethics",
        "live": names,
        "analysis": names,
        "transcript": names,
    }


@pytest.mark.parametrize("locale", ["zh-Hant", "es"])
def test_without_a_translation_it_is_the_original(client, s, locale):
    set_locale(s["teacher"]["username"], locale)
    names = ("科技倫理", s["title"])
    assert reading(client, s) == {
        "home": None,
        "page": None,
        "card": None,
        "projector": None,
        "roster": "科技倫理",
        "live": names,
        "analysis": names,
        "transcript": names,
    }


def originals(client, s):
    """The names as written, for a page that lets the teacher look at the originals."""
    course, activity = s["course"]["id"], s["activity_id"]
    [student] = ok(client.get(f"/api/v2/solo/courses/{course}/students"))["students"]
    live = ok(client.get(f"/api/v2/solo/activities/{activity}/progress"))
    path = f"/api/v2/solo/activities/{activity}/students/{student['enrollment_id']}/attempt"
    transcript = ok(client.get(path))["activity"]
    return [(view["original_course_name"], view["original_title"]) for view in (live, transcript)]


def test_the_original_names_come_along_only_where_a_translation_is_shown(client, s):
    assert originals(client, s) == [("科技倫理", s["title"])] * 2
    set_locale(s["teacher"]["username"], "es")
    assert originals(client, s) == [(None, None)] * 2


def test_saving_what_the_teacher_was_given_keeps_the_original(client, s):
    course, activity = s["course"]["id"], s["activity_id"]
    page = ok(client.get(f"/api/v2/courses/{course}"))
    saved = ok(client.patch(f"/api/v2/courses/{course}", json={"name": page["name"]}))
    assert (saved["name"], saved["translated_name"]) == ("科技倫理", "Tech ethics")
    draft = ok(client.get(f"/api/v2/activities/{activity}"))["draft"]
    ok(client.patch(f"/api/v2/activities/{activity}", json={"title": draft["title"]}))
    assert ok(client.get(f"/api/v2/activities/{activity}"))["draft"]["title"] == s["title"]


def test_an_edited_original_is_not_shown_with_its_old_translation(client, s):
    course = s["course"]["id"]
    saved = ok(client.patch(f"/api/v2/courses/{course}", json={"name": "新課名"}))
    assert (saved["name"], saved["translated_name"]) == ("新課名", None)


def test_the_student_still_reads_as_before(client, s):
    switch(client, s["student"])
    [card] = ok(client.get("/api/v2/courses"))["learning"]
    assert card["name"] == "科技倫理" and "translated_name" not in card


# ---- 個人題庫 --------------------------------------------------------------------------------


def bank_items(client):
    return {item["title"]: item for item in ok(client.get(BANK))["items"]}


def test_the_bank_takes_the_translation_of_the_same_words(client, s):
    activity = s["activity_id"]
    write(client, "activities", activity, "scenario", "A trolley is running away.")
    scenario = ok(client.get(f"/api/v2/activities/{activity}"))["draft"]["scenario"]
    item = bank_items(client)[s["title"]]
    assert item["scenario"] == scenario
    assert item["translated_title"] == "Week one"
    assert item["translated_scenario"] == "A trolley is running away."
    assert (item["translation_origin"], item["text_lang"], item["original_lang"]) == (
        "teacher",
        "en",
        "zh-Hant",
    )
    assert ok(client.get(f"{BANK}/{item['id']}")) == item

    # Saved again as it was given: nothing changes. One other character: no translation.
    body = {"title": item["title"], "scenario": item["scenario"]}
    assert ok(client.patch(f"{BANK}/{item['id']}", json=body)) == item
    body["scenario"] += "！"
    changed = ok(client.patch(f"{BANK}/{item['id']}", json=body))
    assert changed["scenario"] == body["scenario"]
    assert changed["translated_scenario"] is None and changed["original_lang"] is None
    assert changed["translated_title"] == "Week one"


def test_the_bank_never_shows_another_teachers_translation(client, s):
    body = {"title": "只有我寫的題目", "scenario": "只有我寫的情境。"}
    made = create_activity(client, s["course"]["id"], **body)
    write(client, "activities", made["id"], "title", "Only mine")
    write(client, "activities", made["id"], "scenario", "Only my scenario.")
    assert bank_items(client)[body["title"]]["translated_title"] == "Only mine"
    user(client, "other", account_role="teacher")
    set_locale("other", "en")
    theirs = ok(client.post(BANK, json=body))["item"]
    assert (theirs["title"], theirs["scenario"]) == (body["title"], body["scenario"])
    assert theirs["translated_title"] is None and theirs["translated_scenario"] is None
    assert bank_items(client)[body["title"]] == theirs


def test_a_built_in_question_reads_in_the_banks_own_translation(client, s):
    topic = practice.bank()[0]
    item = ok(client.post(BANK, json={"title": topic.title, "scenario": topic.body}))["item"]
    english = topic.text("en")
    assert (item["title"], item["scenario"]) == (topic.title, topic.body)
    assert item["translated_title"] == english.title
    assert item["translated_scenario"] == english.body
    assert item["translation_origin"] == "bank"
    # Saved in English and read in Chinese, the other way round.
    set_locale(s["teacher"]["username"], "zh-Hant")
    body = {"title": english.title, "scenario": english.body}
    item = ok(client.post(BANK, json=body))["item"]
    assert (item["title"], item["translated_title"]) == (english.title, topic.title)


def test_the_teachers_own_correction_comes_before_the_built_in_one(client, s):
    topic = practice.bank()[0]
    made = create_activity(client, s["course"]["id"], title=topic.title, scenario=topic.body)
    write(client, "activities", made["id"], "title", "My own title")
    item = bank_items(client)[topic.title]
    assert item["translated_title"] == "My own title"
    assert item["translated_scenario"] == topic.text("en").body


def test_switched_off_everyone_reads_the_original(client, s, monkeypatch):
    monkeypatch.setenv("SOCRATES_TRANSLATION", "off")
    assert reading(client, s)["live"] == ("科技倫理", s["title"])
    assert bank_items(client)[s["title"]]["translated_title"] is None


def test_the_lists_take_as_many_queries_however_long(client, s):
    course = s["course"]["id"]
    paths = ("/api/v2/courses", f"/api/v2/courses/{course}/activities?role=teacher", BANK)

    def count(path):
        seen = []

        def before(conn, cursor, statement, *_):
            seen.append(statement)

        event.listen(storage.engine(), "before_cursor_execute", before)
        try:
            ok(client.get(path))
        finally:
            event.remove(storage.engine(), "before_cursor_execute", before)
        return len(seen)

    few = [count(path) for path in paths]
    for n in range(6):
        create_activity(client, course, title=f"活動 {n}", scenario=f"情境 {n}")
        ok(client.post("/api/v2/courses", json={"name": f"課 {n}", "teacher_name": "王"}), 201)
    assert [count(path) for path in paths] == few
