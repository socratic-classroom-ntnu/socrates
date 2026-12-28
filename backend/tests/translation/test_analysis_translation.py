"""The analysis page in the teacher's language: what the class view and one student's view show."""

import json

import pytest
from sqlalchemy import select

from app.modules.ai_providers.service import ProviderWait
from app.modules.course_management import practice
from app.modules.course_management.repositories import ContentTranslation
from app.modules.platform import storage
from app.modules.solo_activity import translating
from app.modules.solo_activity.repositories import SoloAttempt, SoloMessage, SoloTranslation
from tests.course_management.conftest import switch, user
from tests.solo_activity.test_solo_analysis_api import confirmed, set_attempt
from tests.solo_activity.test_solo_attempts_api import NOT_MET, do, join, setup, start
from tests.translation.fake import PREFIX, rendered
from tests.translation.helpers import ok, set_locale

SAID = "我不會拉。拉了就是我讓那個人死的。"
QUOTE = "拉了就是我讓那個人死的"
SPACE = {
    "stances": [
        {"id": "s1", "label": "拉桿", "description": "救五個人"},
        {"id": "s2", "label": "不拉", "description": "不能主動害人"},
    ],
    "tutor_goal": "分辨",
    "probe_hints": ["為什麼？"],
    "reasons": [{"id": "r1", "label": "親手造成的傷害", "description": "自己動手"}],
}


def english(text):
    return rendered(text, "en").strip()


def said(client, ai, activity_id, text=SAID, quote=QUOTE, reason="r1", **fields):
    """The signed-in student answers once and confirms a viewpoint that quotes the answer."""
    attempt = ok(start(client, activity_id))
    ai.replies.append(NOT_MET)
    ok(do(client, attempt["id"], "send_message", {"text": text}))
    with storage.transaction() as db:
        message = db.scalar(
            select(SoloMessage).where(
                SoloMessage.attempt_id == attempt["id"], SoloMessage.role == "student"
            )
        )
        source = {"message_id": message.id, "quote": quote}
    at = text.index(quote)
    entry = confirmed(
        "主動造成和沒能救不同",
        ["如果他自願"],
        current_position="不拉拉桿",
        unresolved_issue="同意重要嗎",
    )
    entry["confirmed_summary"]["sources"] = [{**source, "start": at, "end": at + len(quote)}]
    entry["source_factors"] = [[reason]]
    entry["stances"] = [
        {"stance_id": "s2", "message_id": source["message_id"], "confidence": "high", "at": 1.0}
    ]
    set_attempt(attempt["id"], "between_scenarios", 0, {**entry, **fields})
    return {
        "attempt_id": attempt["id"],
        "message_id": source["message_id"],
        "quote": f"quote:{source['message_id']}:{at}:{at + len(quote)}",
    }


def classroom(client, ai, space=SPACE, students=("student",), locale="en", **activity):
    """An activity with these stances whose students each confirmed a viewpoint; the teacher, who
    reads ``locale``, is signed in."""
    s = setup(client, **activity)
    switch(client, s["teacher"])
    path = f"/api/v2/activities/{s['activity_id']}"
    if space:
        ok(client.put(f"{path}/expansion", json=space))
        ok(client.post(f"{path}/publish"))
    s["said"] = []
    for name in students:
        switch(client, s["student"]) if name == "student" else join(client, s["course"], name)
        s["said"].append(said(client, ai, s["activity_id"]))
    set_locale(s["teacher"]["username"], locale)
    switch(client, s["teacher"])
    s["path"] = f"/api/v2/solo/activities/{s['activity_id']}/decision-factors"
    roster = ok(client.get(f"/api/v2/solo/activities/{s['activity_id']}/progress"))
    s["enrollments"] = [row["enrollment_id"] for row in roster["students"]]
    s["attempt"] = (
        f"/api/v2/solo/activities/{s['activity_id']}/students/{s['enrollments'][0]}/attempt"
    )
    return s


def press(client, path, **body):
    return client.post(f"{path}/translations", json=body)


def press_all(client, path, **body):
    done = ok(press(client, path, **body))
    while done["remaining_batches"]:
        done = ok(press(client, path, **{**body, "retry": False}))
    return done


def sent(ai):
    return [text for items, _, _ in ai.calls for text in items.values()]


BESIDE = ("label_translations", "student_translations", "translation")


def evidence(view):
    return {key: value for key, value in view.items() if key not in BESIDE}


def test_opening_the_page_asks_nothing_and_a_press_changes_no_evidence_or_count(client, ai):
    s = classroom(client, ai)
    before = ok(client.get(s["path"]))
    ok(client.get(s["path"]))
    ok(client.get(f"{s['attempt']}?scope=analysis"))
    assert not ai.calls
    assert before["student_translations"] == {} and before["label_translations"] == {}
    # Two stances, one reason, one quote.
    assert before["translation"]["untranslated_count"] == 4

    done = press_all(client, s["path"])
    assert done["translation"]["untranslated_count"] == 0
    after = ok(client.get(s["path"]))
    assert evidence(after) == evidence(before)
    [source] = after["students"][0]["scenarios"][0]["factors"][0]["sources"]
    assert source["quote"] == QUOTE and SAID[source["start"] : source["end"]] == QUOTE
    [group] = after["stances"]
    assert (group["stance_id"], group["stance_label"], group["student_count"]) == ("s2", "不拉", 1)

    shown = after["student_translations"][s["enrollments"][0]]
    assert shown[s["said"][0]["quote"]] == {
        "status": "ready",
        "parts": {"text": english(QUOTE)},
    }
    assert after["label_translations"]["stance:s2"] == {
        "status": "ready",
        "text": english("不拉"),
        "origin": "ai",
    }
    assert set(after["label_translations"]) == {"stance:s1", "stance:s2", "reason:r1"}
    calls = len(ai.calls)
    ok(press(client, s["path"]))
    assert len(ai.calls) == calls
    # The student's words and summary are stored as they were.
    with storage.transaction() as db:
        row = db.get(SoloAttempt, s["said"][0]["attempt_id"])
        kept = json.dumps(row.progress, ensure_ascii=False)
        message = db.get(SoloMessage, s["said"][0]["message_id"])
        assert PREFIX["en"] not in kept and message.text == SAID


def test_the_calls_carry_no_name_and_no_id(client, ai):
    s = classroom(client, ai, students=("student", "another"))
    press_all(client, s["path"])
    press_all(client, s["attempt"], scope="analysis")
    assert all(key.startswith("t") for items, _, _ in ai.calls for key in items)
    body = json.dumps([call[2]["messages"] for call in ai.calls], ensure_ascii=False)
    for secret in ("another", "同學", *s["enrollments"], s["activity_id"]):
        assert secret not in body
    for one in s["said"]:
        assert one["attempt_id"] not in body and one["message_id"] not in body


def test_the_whole_class_goes_in_batches_and_a_failed_one_is_asked_again(client, ai, monkeypatch):
    s = classroom(client, ai, students=("student", "another", "third"))
    monkeypatch.setattr(translating, "BATCH_TEXTS", 1)
    monkeypatch.setattr(translating, "BATCHES_PER_REQUEST", 2)
    ai.answers += [ProviderWait("PROVIDER_HTTP_500", 30), None]
    first = ok(press(client, s["path"]))
    # One student's quote, and the names of the stances and reasons in one call.
    assert len(ai.calls) == 2 and first["remaining_batches"] == 2
    assert first["translation"]["failed_count"] == 1
    second = ok(press(client, s["path"], retry=False))
    assert second["remaining_batches"] == 0 and len(ai.calls) == 4
    assert second["translation"]["failed_count"] == 1
    done = ok(press(client, s["path"]))
    assert len(ai.calls) == 5 and done["translation"]["failed_count"] == 0
    assert len(done["student_translations"]) == 3


def test_failed_names_are_asked_again_too(client, ai):
    s = classroom(client, ai, students=())
    ai.answers.append(ProviderWait("PROVIDER_HTTP_500", 30))
    failed = ok(press(client, s["path"]))
    assert {label["status"] for label in failed["label_translations"].values()} == {"failed"}
    ok(press(client, s["path"], retry=False))
    assert len(ai.calls) == 1
    done = ok(press(client, s["path"]))
    assert {label["status"] for label in done["label_translations"].values()} == {"ready"}


def test_what_the_transcript_translated_is_not_sent_again_nor_the_other_way(client, ai):
    s = classroom(client, ai)
    press_all(client, s["attempt"])
    transcript = sent(ai)
    assert SAID in transcript and "不拉拉桿" in transcript and QUOTE not in transcript
    before = ok(client.get(f"{s['attempt']}?scope=analysis"))
    assert before["translations"][f"message:{s['said'][0]['message_id']}"]["status"] == "ready"
    press_all(client, s["attempt"], scope="analysis")
    more = sent(ai)[len(transcript) :]
    assert not set(more) & set(transcript)
    assert {QUOTE, "主動造成和沒能救不同", "如果他自願", "同意重要嗎", "不拉"} <= set(more)
    calls = len(ai.calls)
    press_all(client, s["path"])
    press_all(client, s["attempt"])
    assert len(ai.calls) == calls


def test_a_quote_that_is_the_whole_message_is_that_message(client, ai):
    s = classroom(client, ai, students=())
    switch(client, s["student"])
    one = said(client, ai, s["activity_id"], SAID, SAID)
    set_locale(s["teacher"]["username"], "en")
    switch(client, s["teacher"])
    press_all(client, s["path"])
    seen = ok(client.get(s["path"]))["student_translations"]
    assert seen[s["enrollments"][0]][one["quote"]]["parts"]["text"] == english(SAID)
    with storage.transaction() as db:
        keys = list(db.scalars(select(SoloTranslation.item_key)))
    assert keys == [f"message:{one['message_id']}"]


def write_with(s, locale):
    """The student's interface was in ``locale`` when they wrote."""
    with storage.transaction() as db:
        db.get(SoloMessage, s["said"][0]["message_id"]).locale = locale


def test_a_quote_in_another_language_than_the_interface_is_offered(client, ai):
    s = classroom(client, ai)
    everything = ok(client.get(s["path"]))["translation"]["untranslated_count"]
    write_with(s, "en")
    assert ok(client.get(s["path"]))["translation"]["untranslated_count"] == everything
    press_all(client, s["path"])
    assert QUOTE in sent(ai)
    view = ok(client.get(s["path"]))
    [quotes] = view["student_translations"].values()
    assert quotes[s["said"][0]["quote"]]["parts"] == {"text": english(QUOTE)}


def test_the_transcript_page_counts_and_sends_only_its_own_texts(client, ai):
    s = classroom(client, ai)
    plain, analysis = (
        ok(client.get(s["attempt"] + query))["translation"] for query in ("", "?scope=analysis")
    )
    assert plain["untranslated_count"] < analysis["untranslated_count"]
    press_all(client, s["attempt"])
    assert not {QUOTE, "如果他自願", "不拉"} & set(sent(ai))


@pytest.mark.parametrize("whole", [False, True])
def test_without_stances_the_class_reads_each_confirmed_viewpoint(client, ai, whole):
    s = classroom(client, ai, space=None)
    if whole:  # turned down twice: the transcript shows, and keeps, the whole summary
        with storage.transaction() as db:
            row = db.get(SoloAttempt, s["said"][0]["attempt_id"])
            row.state, row.final = "completed", {"status": "unconfirmed", "summary": None}
    done = press_all(client, s["path"])
    [parts] = [
        {part: item for entry in student.values() for part, item in entry["parts"].items()}
        for student in done["student_translations"].values()
    ]
    assert parts["current_position"] == english("不拉拉桿")
    assert parts["reason_summary"] == english("主動造成和沒能救不同")
    assert parts["relevant_conditions.0"] == english("如果他自願")
    assert QUOTE not in sent(ai) and SAID not in sent(ai)


def test_only_the_course_owner(client, ai):
    s = classroom(client, ai)
    switch(client, s["student"])
    for path in (s["path"], s["attempt"]):
        assert press(client, path).status_code == 404
    assert client.get(f"{s['attempt']}?scope=analysis").status_code == 404
    user(client, "other", account_role="teacher")
    assert press(client, s["path"]).status_code == 404
    assert press(client, s["attempt"], scope="analysis").status_code == 404
    switch(client, s["teacher"])
    refused = client.post(f"{s['path']}/translations", json={}, headers={"X-CSRF-Token": ""})
    assert refused.status_code == 403 and not ai.calls


def test_no_connection_or_switched_off_is_said_and_keeps_nothing(client, ai, monkeypatch):
    s = classroom(client, ai)
    with monkeypatch.context() as m:
        m.setattr("app.modules.course_management.translating.course_bindings", lambda db, c: [])
        state = ok(client.get(s["path"]))["translation"]
        assert state["connected"] is False and state["untranslated_count"] == 4
        refused = press(client, s["path"])
        assert (refused.status_code, refused.json()["detail"]) == (424, "TRANSLATION_UNAVAILABLE")
    monkeypatch.setenv("SOCRATES_TRANSLATION", "off")
    state = ok(client.get(s["path"]))["translation"]
    # Still says something is in another language, so the page can say why it stays so.
    assert state["enabled"] is False and state["untranslated_count"] == 4
    assert press(client, s["path"]).status_code == 424
    assert press(client, s["attempt"], scope="analysis").status_code == 424
    with storage.transaction() as db:
        assert not list(db.scalars(select(SoloTranslation)))
        kinds = db.scalars(select(ContentTranslation.field)).all()
    assert not {"stance", "reason"} & set(kinds) and not ai.calls


# ---- questions of the built-in bank ------------------------------------------------------------

TOPIC = practice.load_bank()[0]


def test_switched_off_hides_the_names_already_translated(client, ai, monkeypatch):
    s = classroom(client, ai)
    press_all(client, s["path"])
    assert ok(client.get(s["path"]))["label_translations"]["stance:s1"]["status"] == "ready"
    monkeypatch.setenv("SOCRATES_TRANSLATION", "off")
    view = ok(client.get(s["path"]))
    assert "ready" not in {label["status"] for label in view["label_translations"].values()}
    assert view["student_translations"] == {}


def bank_space(locale="zh-Hant"):
    written = practice.bank_expansion(TOPIC, locale)
    return written.model_dump()


def from_the_bank(client, ai, space=None, locale="en", **over):
    text = TOPIC.text("zh-Hant")
    question = {"title": text.title, "scenario": text.body, **over}
    return classroom(client, ai, space, students=(), locale=locale, **question)


@pytest.mark.parametrize("locale", ["en", "es", "zh-Hans"])
def test_a_bank_question_has_the_banks_names_without_asking(client, ai, locale):
    s = from_the_bank(client, ai, locale=locale)
    view = ok(client.get(s["path"]))
    wanted = practice.bank_expansion(TOPIC, locale)
    names = {f"stance:{x.id}": x.label for x in wanted.stances}
    names |= {f"reason:{x.id}": x.label for x in wanted.reasons}
    written = {f"stance:{x['stance_id']}": x["stance_label"] for x in view["stance_space"]}
    written |= {f"reason:{x['factor_id']}": x["factor_label"] for x in view["factors"]}
    del written["reason:other"]
    # The evidence keeps the words it was published with; a word the same in both needs no other.
    assert {k: v["text"] for k, v in view["label_translations"].items()} == {
        key: name for key, name in names.items() if name != written[key]
    }
    assert {v["origin"] for v in view["label_translations"].values()} == {"bank"}
    assert view["stance_space"][0]["stance_label"] == bank_space()["stances"][0]["label"]
    assert view["translation"]["untranslated_count"] == 0
    ok(press(client, s["path"], force=True))
    assert not ai.calls


@pytest.mark.parametrize("part", ["label", "description"])
def test_a_name_the_teacher_changed_is_translated_and_the_others_stay_the_banks(client, ai, part):
    space = bank_space()
    space["stances"][0][part] = "老師自己改寫的說法"
    s = from_the_bank(client, ai, space)
    before = ok(client.get(s["path"]))
    changed = space["stances"][0]["label"]
    assert "stance:s1" not in before["label_translations"]
    assert before["label_translations"]["stance:s2"]["origin"] == "bank"
    assert before["translation"]["untranslated_count"] == 1
    done = press_all(client, s["path"])
    assert sent(ai) == [changed]
    assert done["label_translations"]["stance:s1"] == {
        "status": "ready",
        "text": english(changed),
        "origin": "ai",
    }


def test_a_bank_name_under_another_id_is_not_taken_for_the_banks(client, ai):
    space = bank_space()
    space["stances"] = [
        {**stance, "id": other["id"]}
        for stance, other in zip(space["stances"], reversed(space["stances"]), strict=True)
    ]
    s = from_the_bank(client, ai, space)
    labels = ok(client.get(s["path"]))["label_translations"]
    assert not any(key in ("stance:s1", "stance:s2") for key in labels)


def test_the_banks_names_on_another_question_are_the_teachers_own(client, ai):
    s = from_the_bank(client, ai, bank_space(), scenario="老師自己寫的另一個情境。")
    view = ok(client.get(s["path"]))
    assert view["label_translations"] == {}
    assert view["translation"]["untranslated_count"] == len(bank_space()["stances"]) + len(
        bank_space()["reasons"]
    )
