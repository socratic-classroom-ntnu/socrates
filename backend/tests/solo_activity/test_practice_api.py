"""學生「我的對話」的 API（spec §10 M10–M16）：從題庫開對話、列表、每日上限、身分阻擋。"""

import json

import pytest
from sqlalchemy import event, func, select
from sqlalchemy.orm import Session

from app.modules.course_management import practice as course_practice
from app.modules.course_management.repositories import Activity, Course, Enrollment
from app.modules.identity_access.repositories import Account
from app.modules.platform import storage
from app.modules.solo_activity import own_transcript, service
from app.modules.solo_activity.repositories import SoloAttempt, SoloMessage
from tests.course_management.conftest import user
from tests.solo_activity.conftest import TAIPEI_LATE, TAIPEI_NEXT_DAY, prepare_practice
from tests.solo_activity.test_solo_attempts_api import NOT_MET, do, setup, start_and_answer


def start(client, topic="trolley"):
    return client.post("/api/v2/solo/practice", json={"bank_item_id": topic})


def finish_all():
    """Every dialogue so far finished, so the next start on a topic opens a new one (fb023)."""
    with storage.transaction() as db:
        for row in db.scalars(select(SoloAttempt)):
            row.state = "completed"


def start_new(client, topic="trolley"):
    finish_all()
    return start(client, topic)


def listing(client):
    r = client.get("/api/v2/solo/practice")
    assert r.status_code == 200, r.text
    return r.json()


def count(model):
    with storage.transaction() as db:
        return db.scalar(select(func.count()).select_from(model))


def record_message(attempt_id, timestamp, *, role="student"):
    with storage.transaction() as db:
        previous = db.scalar(
            select(func.count())
            .select_from(SoloMessage)
            .where(SoloMessage.attempt_id == attempt_id)
        )
        db.add(
            SoloMessage(
                attempt_id=attempt_id,
                seq=previous + 1,
                scenario_index=0,
                role=role,
                text="我想先考慮後果。",
                created_at=timestamp,
            )
        )


# ---- 題庫 ----


def test_anyone_signed_in_may_read_the_bank_even_a_guest(client):
    r = client.post("/api/v2/auth/guest", json={"nickname": "海獺", "locale": "zh-Hant"})
    client.headers["X-CSRF-Token"] = r.json()["csrf_token"]
    bank = client.get("/api/v2/solo/practice/bank")
    assert bank.status_code == 200, bank.text
    assert [t["id"] for t in bank.json()][:2] == ["llm-school", "trolley"]
    assert set(bank.json()[0]) == {"id", "title", "body", "category", "recommended"}


# ---- 開對話 ----


def test_starting_builds_a_private_course_an_open_activity_and_an_attempt(client, student, at):
    r = start(client)
    assert r.status_code == 201, r.text
    started = r.json()
    with storage.transaction() as db:
        activity = db.get(Activity, started["activity_id"])
        course = db.get(Course, activity.course_id)
        owner = course_practice.practice_owner(db)
        assert (course.owner_id, course.practice_account_id, course.code_enabled) == (
            owner.id,
            student["id"],
            False,
        )
        assert (course.name, course.teacher_name) == ("我的對話", "蘇格拉底")
        enrollment = db.scalar(select(Enrollment).where(Enrollment.course_id == course.id))
        assert (enrollment.account_id, enrollment.display_name) == (student["id"], "ming")
        assert activity.bank_item_id == "trolley"
        assert activity.title == "電車難題"
        assert activity.draft["scenario"].startswith("一輛失控的電車")
        assert (activity.starts_at, activity.ends_at, activity.created_at) == (
            TAIPEI_LATE,
            4102444800,
            TAIPEI_LATE,
        )
        attempt = db.get(SoloAttempt, started["attempt_id"])
        assert (attempt.activity_id, attempt.account_id) == (activity.id, student["id"])


def test_private_course_uses_custom_display_name_without_overwriting_existing_enrollment(
    client, student, at
):
    # 學生先設定個人顯示名稱
    r = client.patch(
        "/api/v2/account/profile",
        json={"display_name": "小慧"},
    )
    assert r.status_code == 200, r.text
    assert r.json()["display_name"] == "小慧"

    # 首次建立私人課程
    first = start(client)
    assert first.status_code == 201, first.text

    with storage.transaction() as db:
        enrollment = db.scalar(select(Enrollment).where(Enrollment.account_id == student["id"]))
        assert enrollment is not None
        assert enrollment.display_name == "小慧"
        course_id = enrollment.course_id

    # 學生再次修改個人顯示名稱
    r = client.patch(
        "/api/v2/account/profile",
        json={"display_name": "慧馨"},
    )
    assert r.status_code == 200, r.text

    # 再次開始對話，應沿用既有私人課程
    second = start(client)
    assert second.status_code == 201, second.text

    with storage.transaction() as db:
        enrollments = db.scalars(
            select(Enrollment).where(Enrollment.account_id == student["id"])
        ).all()

        assert len(enrollments) == 1
        assert enrollments[0].course_id == course_id
        assert enrollments[0].display_name == "小慧"

    assert count(Course) == 1


def test_the_same_topic_can_be_started_again_in_the_same_private_course(client, student, at):
    first = start(client).json()
    finish_all()
    second = start(client).json()
    assert first["activity_id"] != second["activity_id"]
    assert (first["resumed"], second["resumed"]) == (False, False)
    assert count(Course) == 1
    assert count(Activity) == 2


def test_empty_attempt_is_reused_without_resumed_notice(client, student, at):
    first = start(client).json()
    again = start(client)
    assert again.status_code == 201
    assert again.json() == first
    assert first["resumed"] is False
    assert count(Activity) == 1
    assert listing(client)["quota"]["used_today"] == 0


def remove_platform_key():
    """What 後台「刪除系統 AI」does to the saved connection (admin system_ai.delete)."""
    from app.modules.ai_providers.repositories import ProviderProfile

    with storage.transaction() as db:
        row = db.scalar(select(ProviderProfile))
        row.enabled = False
        row.encrypted_secret = None


def test_an_untouched_practice_is_not_reused_without_a_platform_connection(client, student, at):
    """回饋：還沒開口的練習被沿用時沒檢查連線，學生進到對話頁、送出才發現 AI 不能用。"""
    start(client)
    remove_platform_key()
    r = start(client)
    assert (r.status_code, r.json()) == (503, {"detail": "PRACTICE_UNAVAILABLE"})
    assert count(Activity) == 1


def test_a_started_practice_still_resumes_without_a_platform_connection(client, student, at, tutor):
    """已經有對話紀錄的練習照樣能回去看。"""
    first = start(client).json()
    speak(client, tutor, first)
    remove_platform_key()
    again = start(client)
    assert again.status_code == 201
    assert again.json() == {**first, "resumed": True}


def test_started_attempt_resumes_at_zero_quota(client, student, at, tutor, monkeypatch):
    monkeypatch.setenv("SOCRATES_PRACTICE_DAILY_LIMIT", "1")
    first = start(client).json()
    speak(client, tutor, first)
    assert listing(client)["quota"]["remaining"] == 0
    again = start(client)
    assert again.status_code == 201
    assert again.json() == {**first, "resumed": True}
    assert count(Activity) == 1


def test_an_unknown_topic_is_not_found(client, student, at):
    r = start(client, "no-such-topic")
    assert (r.status_code, r.json()) == (404, {"detail": "PRACTICE_TOPIC_NOT_FOUND"})


@pytest.mark.parametrize("body", [{}, {"bank_item_id": ""}, {"bank_item_id": 3}, {"x": "trolley"}])
def test_a_malformed_start_is_rejected(client, student, body):
    assert client.post("/api/v2/solo/practice", json=body).status_code == 422


def test_without_a_platform_connection_nothing_is_created_or_counted(client, at):
    prepare_practice(None)
    user(client, "ming")
    r = start(client)
    assert (r.status_code, r.json()) == (503, {"detail": "PRACTICE_UNAVAILABLE"})
    assert count(Activity) == 0
    assert listing(client)["quota"] == {"limit": 5, "used_today": 0, "remaining": 5}


# ---- 每日上限（台北時間的一天） ----


def speak(client, tutor, attempt):
    tutor[1].append(NOT_MET)
    response = do(client, attempt["attempt_id"], "send_message", {"text": "不能主動害人"})
    assert response.status_code == 200, response.text
    return response.json()


def test_five_new_dialogues_a_day_then_429(client, student, at, tutor):
    for _ in range(5):
        response = start_new(client)
        assert response.status_code == 201, response.text
        speak(client, tutor, response.json())
    response = start_new(client)
    assert (response.status_code, response.json()) == (429, {"detail": "PRACTICE_DAILY_LIMIT"})
    assert listing(client)["quota"] == {"limit": 5, "used_today": 5, "remaining": 0}
    assert count(Activity) == 5


def test_first_message_counts_once_and_followups_are_free(client, student, at, tutor):
    opened = start(client).json()
    assert listing(client)["quota"]["used_today"] == 0
    speak(client, tutor, opened)
    assert listing(client)["quota"]["used_today"] == 1
    speak(client, tutor, opened)
    assert listing(client)["quota"]["used_today"] == 1


def test_first_message_provider_failure_still_counts(client, student, at, tutor):
    opened = start(client).json()
    tutor[1].append(RuntimeError("provider unavailable"))
    response = do(client, opened["attempt_id"], "send_message", {"text": "不能主動害人"})
    assert response.status_code == 200, response.text
    assert "retry" in response.json()["available_actions"]
    assert listing(client)["quota"]["used_today"] == 1
    with storage.transaction() as db:
        kept = db.scalar(select(SoloMessage).where(SoloMessage.role == "student"))
        assert kept.text == "不能主動害人"
        assert kept.created_at == at["now"]
    tutor[1].append(NOT_MET)
    assert do(client, opened["attempt_id"], "retry").status_code == 200
    assert listing(client)["quota"]["used_today"] == 1


def test_empty_attempt_is_not_free_continuation_at_zero_quota(
    client, student, at, tutor, monkeypatch
):
    monkeypatch.setenv("SOCRATES_PRACTICE_DAILY_LIMIT", "1")
    opened = start(client).json()
    competing = start(client, "ship-of-theseus")
    assert competing.status_code == 201, competing.text
    speak(client, tutor, competing.json())
    assert start(client).status_code == 429
    assert start(client, "ai-actor").status_code == 429
    asked = len(tutor[0])
    before = client.get(f"/api/v2/solo/attempts/{opened['attempt_id']}").json()
    response = do(client, opened["attempt_id"], "send_message", {"text": "不能主動害人"})
    assert (response.status_code, response.json()) == (429, {"detail": "PRACTICE_DAILY_LIMIT"})
    assert len(tutor[0]) == asked  # the refused message asks no AI
    assert client.get(f"/api/v2/solo/attempts/{opened['attempt_id']}").json() == before
    assert listing(client)["quota"]["used_today"] == 1


def test_rejected_first_message_does_not_count_or_call_provider(client, student, at, tutor):
    opened = start(client).json()
    response = do(client, opened["attempt_id"], "send_message", {"text": ""})
    assert response.status_code == 422
    assert listing(client)["quota"]["used_today"] == 0
    assert tutor[0] == []
    assert count(SoloMessage) == 0


def test_opened_yesterday_started_today_counts_today(client, student, at, tutor):
    opened = start(client).json()
    at["now"] = TAIPEI_NEXT_DAY
    speak(client, tutor, opened)
    assert listing(client)["quota"]["used_today"] == 1
    at["now"] = TAIPEI_LATE
    assert listing(client)["quota"]["used_today"] == 0


def test_opening_uses_new_day_if_course_lock_wait_crosses_midnight(
    client, student, at, tutor, monkeypatch
):
    monkeypatch.setenv("SOCRATES_PRACTICE_DAILY_LIMIT", "1")
    opened = start(client).json()
    speak(client, tutor, opened)
    assert listing(client)["quota"]["remaining"] == 0

    from app.modules.course_management import service as courses

    lock = courses.lock_practice_course

    def cross_midnight(db, course):
        lock(db, course)
        at["now"] = TAIPEI_NEXT_DAY

    monkeypatch.setattr(courses, "lock_practice_course", cross_midnight)
    response = start(client, "ship-of-theseus")
    assert response.status_code == 201, response.text
    assert listing(client)["quota"]["used_today"] == 0


def test_first_message_uses_new_day_if_course_lock_wait_crosses_midnight(
    client, student, at, tutor, monkeypatch
):
    monkeypatch.setenv("SOCRATES_PRACTICE_DAILY_LIMIT", "1")
    pending = start(client).json()
    other = start(client, "ship-of-theseus").json()
    speak(client, tutor, other)
    assert listing(client)["quota"]["remaining"] == 0

    locked_attempt = service._locked_attempt

    def cross_midnight(db, account, attempt_id):
        row = locked_attempt(db, account, attempt_id)
        if row.id == pending["attempt_id"]:
            at["now"] = TAIPEI_NEXT_DAY
        return row

    monkeypatch.setattr(service, "_locked_attempt", cross_midnight)
    speak(client, tutor, pending)
    assert listing(client)["quota"]["used_today"] == 1
    with storage.transaction() as db:
        first = db.scalar(
            select(SoloMessage).where(
                SoloMessage.attempt_id == pending["attempt_id"],
                SoloMessage.role == "student",
            )
        )
        assert first.created_at == TAIPEI_NEXT_DAY


def test_started_practice_continues_tomorrow_without_new_usage(client, student, at, tutor):
    opened = start(client).json()
    speak(client, tutor, opened)
    at["now"] = TAIPEI_NEXT_DAY
    speak(client, tutor, opened)
    assert listing(client)["quota"]["used_today"] == 0


def test_the_limit_can_be_changed(client, student, at, tutor, monkeypatch):
    monkeypatch.setenv("SOCRATES_PRACTICE_DAILY_LIMIT", "2")
    for _ in range(2):
        response = start_new(client)
        assert response.status_code == 201, response.text
        speak(client, tutor, response.json())
    assert start_new(client).status_code == 429


def test_the_ongoing_check_runs_again_after_locking_the_private_course(client, student, at):
    """Two tabs pressing start at once both pass the first look; the look that decides runs after
    the private course row is locked, so the second request finds the first one's dialogue
    (review of #269). SQLite ignores FOR UPDATE, so this guards the order of statements."""
    start(client)
    finish_all()
    seen = []

    def record(state):
        statement = state.statement
        if not state.is_select:
            return
        # A join has no name; the statements this looks for read one table each.
        tables = {getattr(t, "name", None) for t in statement.get_final_froms()}
        if "courses" in tables and statement._for_update_arg is not None:
            seen.append("lock")
        # The look for an unfinished dialogue: its state is not one of the done ones (is_done).
        elif "solo_attempts" in tables and "solo_attempts.state NOT IN" in str(statement):
            seen.append("ongoing")

    event.listen(Session, "do_orm_execute", record)
    try:
        assert start(client).status_code == 201
    finally:
        event.remove(Session, "do_orm_execute", record)
    assert "lock" in seen
    assert seen.index("lock") < len(seen) - 1 - seen[::-1].index("ongoing")


def test_two_first_requests_racing_leave_one_private_course(client, student, at, monkeypatch):
    start(client)
    lookup = course_practice.practice_course
    calls = {"n": 0}

    def miss_once(db, account_id):
        calls["n"] += 1
        return None if calls["n"] == 1 else lookup(db, account_id)

    monkeypatch.setattr(course_practice, "practice_course", miss_once)
    assert start(client).status_code == 201
    assert count(Course) == 1


def test_a_code_collision_while_creating_the_private_course_retries(
    client, student, at, monkeypatch
):
    user(client, "owner", account_role="teacher")
    taken = client.post("/api/v2/courses", json={"name": "科技倫理", "teacher_name": "王"}).json()[
        "code"
    ]
    codes = iter([taken, "ZZZZ2345"])
    monkeypatch.setattr(course_practice, "new_code", lambda: next(codes))
    client.post("/api/v2/auth/login", json={"login": "ming", "password": "Socratic-123456"})
    client.headers["X-CSRF-Token"] = client.get("/api/v2/auth/me").json()["csrf_token"]
    assert start(client).status_code == 201


def test_five_code_collisions_give_up(client, student, at, monkeypatch):
    user(client, "owner", account_role="teacher")
    taken = client.post("/api/v2/courses", json={"name": "科技倫理", "teacher_name": "王"}).json()[
        "code"
    ]
    monkeypatch.setattr(course_practice, "new_code", lambda: taken)
    client.post("/api/v2/auth/login", json={"login": "ming", "password": "Socratic-123456"})
    client.headers["X-CSRF-Token"] = client.get("/api/v2/auth/me").json()["csrf_token"]
    r = start(client)
    assert (r.status_code, r.json()) == (503, {"detail": "COURSE_CODE_EXHAUSTED"})


# ---- 列表 ----


def test_the_list_resolves_titles_and_puts_the_latest_answered_first(client, student, at):
    older = start(client, "trolley").json()
    record_message(older["attempt_id"], at["now"])
    at["now"] = TAIPEI_LATE + 60
    newer = start(client, "ship-of-theseus").json()
    record_message(newer["attempt_id"], at["now"])
    # 回到較舊的那段繼續作答：它的作答更新時間變新，排到最前（直接改時間，不呼叫 LLM）
    with storage.transaction() as db:
        newest = db.scalar(select(func.max(SoloAttempt.updated_at)))
        db.get(SoloAttempt, older["attempt_id"]).updated_at = newest + 10
    rows = listing(client)["dialogues"]
    assert [r["activity_id"] for r in rows] == [older["activity_id"], newer["activity_id"]]
    first = rows[0]
    assert (first["topic_id"], first["title"], first["category"], first["status"]) == (
        "trolley",
        "電車難題",
        "life",
        "in_progress",
    )
    assert first["body"].startswith("一輛失控的電車")
    assert first["attempt_id"] == older["attempt_id"]
    assert first["created_at"] == TAIPEI_LATE


def test_only_a_completed_attempt_counts_as_completed(client, student, at):
    started = start(client).json()
    record_message(started["attempt_id"], at["now"])
    with storage.transaction() as db:
        db.get(SoloAttempt, started["attempt_id"]).state = "reviewing"
    assert listing(client)["dialogues"][0]["status"] == "in_progress"
    with storage.transaction() as db:
        db.get(SoloAttempt, started["attempt_id"]).state = "completed"
    assert listing(client)["dialogues"][0]["status"] == "completed"


def _summary(position: str) -> dict:
    return {
        "current_position": position,
        "reason_summary": "理由",
        "relevant_conditions": [],
        "unresolved_issue": "",
    }


def test_a_completed_dialogue_lists_its_conclusion(client, student, at):
    """fb014: the list shows what a finished dialogue concluded, so it need not be opened."""
    started = start(client).json()
    record_message(started["attempt_id"], at["now"])
    assert listing(client)["dialogues"][0]["conclusion"] is None
    with storage.transaction() as db:
        row = db.get(SoloAttempt, started["attempt_id"])
        row.progress = [{**row.progress[0], "confirmed_summary": _summary("救五個人")}]
    # Still in progress: no conclusion yet, even with a confirmed scenario.
    assert listing(client)["dialogues"][0]["conclusion"] is None
    with storage.transaction() as db:
        db.get(SoloAttempt, started["attempt_id"]).state = "completed"
    # Finished without a final summary: the last confirmed position.
    assert listing(client)["dialogues"][0]["conclusion"] == "救五個人"
    with storage.transaction() as db:
        db.get(SoloAttempt, started["attempt_id"]).final = {
            "summary": {"final_position": "看情況，但人數不是唯一的理由"},
            "status": "confirmed",
        }
    assert listing(client)["dialogues"][0]["conclusion"] == "看情況，但人數不是唯一的理由"
    assert listing(client)["dialogues"][0]["conclusion_unconfirmed"] is False


def test_a_rejected_final_summary_is_not_the_conclusion(client, student, at):
    """A final summary the student turned down and left (no status) is not shown as their
    conclusion; the dialogue page does not show it either. The last confirmed position is."""
    started = start(client).json()
    record_message(started["attempt_id"], at["now"])
    with storage.transaction() as db:
        row = db.get(SoloAttempt, started["attempt_id"])
        row.progress = [{**row.progress[0], "confirmed_summary": _summary("救五個人")}]
        row.state = "completed"
        row.final = {"summary": {"final_position": "被他否定的整理"}, "rejections": 1}
    dialogue = listing(client)["dialogues"][0]
    assert dialogue["conclusion"] == "救五個人"
    assert dialogue["conclusion_unconfirmed"] is False


def test_a_final_summary_turned_down_twice_keeps_its_unconfirmed_mark(client, student, at):
    """Turned down twice, the summary is kept as 未確認: the list shows it with that mark."""
    started = start(client).json()
    record_message(started["attempt_id"], at["now"])
    with storage.transaction() as db:
        row = db.get(SoloAttempt, started["attempt_id"])
        row.progress = [{**row.progress[0], "confirmed_summary": _summary("救五個人")}]
        row.state = "completed"
        row.final = {
            "summary": {"final_position": "看情況"},
            "rejections": 2,
            "status": "unconfirmed",
        }
    dialogue = listing(client)["dialogues"][0]
    assert dialogue["conclusion"] == "看情況"
    assert dialogue["conclusion_unconfirmed"] is True


def test_a_removed_topic_still_lists_with_the_stored_name(client, student, at, monkeypatch):
    opened = start(client, "trolley").json()
    record_message(opened["attempt_id"], at["now"])
    monkeypatch.setattr(
        course_practice, "_bank", tuple(i for i in course_practice.bank() if i.id != "trolley")
    )
    (row,) = listing(client)["dialogues"]
    assert row["category"] is None
    assert row["body"].startswith("一輛失控的電車")
    assert row["title"] == "電車難題"


def test_editing_a_topic_does_not_rewrite_what_was_discussed(client, student, at, monkeypatch):
    opened = start(client, "trolley").json()
    record_message(opened["attempt_id"], at["now"])
    edited = tuple(
        i.model_copy(update={"body": "改寫過的情境"}) if i.id == "trolley" else i
        for i in course_practice.bank()
    )
    monkeypatch.setattr(course_practice, "_bank", edited)
    (row,) = listing(client)["dialogues"]
    assert row["body"].startswith("一輛失控的電車")
    assert row["title"] == "電車難題"


def test_an_old_activity_named_by_its_scenario_shows_the_topic_or_a_cut():
    trolley = course_practice.bank_item("trolley")
    assert course_practice.display_title(trolley, "字" * 21, "字" * 21) == "電車難題"
    assert course_practice.display_title(None, "字" * 20, "字" * 20) == "字" * 20
    assert course_practice.display_title(None, "字" * 21, "字" * 21) == "字" * 20 + "…"
    assert course_practice.display_title(None, "T" * 40, "body") == "T" * 40


# ---- 題目的語言 ----

LOCALES = ["zh-Hant", "zh-Hans", "en", "es"]


def speaks(client, locale):
    assert client.put("/api/v2/account/locale", json={"locale": locale}).status_code == 200


def attempt_of(client, started):
    return client.get(f"/api/v2/solo/attempts/{started['attempt_id']}").json()


@pytest.mark.parametrize("locale", LOCALES)
def test_the_bank_the_opening_and_the_tutor_share_one_text(client, student, at, tutor, locale):
    speaks(client, locale)
    text = course_practice.bank_item("forced-evacuation").text(locale)
    shown = {t["id"]: t for t in client.get("/api/v2/solo/practice/bank").json()}
    assert (shown["forced-evacuation"]["title"], shown["forced-evacuation"]["body"]) == (
        text.title,
        text.body,
    )
    opened = start(client, "forced-evacuation").json()
    attempt = attempt_of(client, opened)
    assert tutor[0] == []  # 開場白不經 LLM
    assert (attempt["activity_title"], attempt["scenarios"][0]["text"]) == (text.title, text.body)
    speak(client, tutor, opened)
    sent = "".join(m["content"] for m in tutor[0][0]["messages"])
    assert json.dumps(text.body, ensure_ascii=False)[1:-1] in sent or text.body in sent
    (row,) = listing(client)["dialogues"]
    assert (row["title"], row["body"]) == (text.title, text.body)


def test_an_unset_or_unknown_language_reads_zh_hant(client, student):
    for locale in (None, "fr"):
        with storage.transaction() as db:
            db.get(Account, student["id"]).locale = locale
        bank = client.get("/api/v2/solo/practice/bank").json()
        assert bank[1]["title"] == "電車難題"


def shown_to(client, started):
    """(title, first scenario) in the list, the activity and the dialogue: one text everywhere."""
    (row,) = listing(client)["dialogues"]
    attempt = attempt_of(client, started)
    activity = client.get(f"/api/v2/solo/activities/{started['activity_id']}").json()
    assert row["title"] == activity["title"] == attempt["activity_title"]
    assert row["body"] == attempt["scenarios"][0]["text"]
    return row["title"], row["body"]


def stored(started):
    with storage.transaction() as db:
        activity = db.get(Activity, started["activity_id"])
        row = db.get(SoloAttempt, started["attempt_id"])
        messages = db.scalars(select(SoloMessage).order_by(SoloMessage.seq))
        return json.dumps(
            [activity.draft, row.progress, row.final, row.updated_at]
            + [[m.id, m.role, m.text, m.locale] for m in messages],
            ensure_ascii=False,
        )


def test_a_started_dialogue_shows_its_topic_in_the_language_read_now(client, student, at, tutor):
    first = start(client).json()
    speak(client, tutor, first)
    before, said = stored(first), attempt_of(client, first)["messages"]
    speaks(client, "en")
    assert start(client).json() == {**first, "resumed": True}
    assert count(Activity) == 1
    for locale in ("en", "es", "zh-Hans", "zh-Hant"):
        speaks(client, locale)
        text = course_practice.bank_item("trolley").text(locale)
        assert shown_to(client, first) == (text.title, text.body)
        attempt = attempt_of(client, first)
        assert attempt["messages"] == said
        # The bank's own text in every language: no 看原文, no AI label.
        assert attempt["scenarios"][0]["original_text"] is None
        assert attempt["scenarios"][0]["translation_origin"] is None
    # Shown, never written down.
    assert stored(first) == before


def test_a_completed_dialogue_and_its_export_follow_the_language_too(client, student, at, tutor):
    first = start(client).json()
    speak(client, tutor, first)
    finish_all()
    before = stored(first)
    speaks(client, "en")
    text = course_practice.bank_item("trolley").text("en")
    assert shown_to(client, first) == (text.title, text.body)
    assert listing(client)["dialogues"][0]["status"] == "completed"
    with storage.transaction() as db:
        account = db.get(Account, student["id"])
        markdown = own_transcript.export(db, account, first["attempt_id"], at["now"])["markdown"]
    assert text.title in markdown
    assert text.body.splitlines()[0] in markdown
    assert stored(first) == before


def test_the_tutor_still_reads_the_words_the_dialogue_began_with(client, student, at, tutor):
    first = start(client).json()
    speak(client, tutor, first)
    speaks(client, "en")
    speak(client, tutor, first)
    item = course_practice.bank_item("trolley")
    read = [json.loads(call["messages"][1]["content"]) for call in tutor[0]]
    began, *_, later = [sent for sent in read if "scenario" in sent]
    assert later["scenario"] == began["scenario"] == item.body
    assert item.text("en").body not in json.dumps(later, ensure_ascii=False)


def test_a_later_scenario_stays_in_its_own_words(client, student, at, tutor):
    first = start(client).json()
    speak(client, tutor, first)
    # Even one that happens to be the topic's own text.
    body = course_practice.bank_item("trolley").body
    with storage.transaction() as db:
        row = db.get(SoloAttempt, first["attempt_id"])
        row.progress = [*row.progress, {**row.progress[0], "scenario_id": "s2", "text": body}]
        row.scenario_index = 1
    speaks(client, "en")
    scenarios = attempt_of(client, first)["scenarios"]
    assert [s["text"] for s in scenarios] == [
        course_practice.bank_item("trolley").text("en").body,
        body,
    ]


def test_words_that_are_not_the_banks_stay_as_stored(client, student, at, monkeypatch):
    opened = start(client).json()
    record_message(opened["attempt_id"], at["now"])
    kept = shown_to(client, opened)
    speaks(client, "en")
    bank = course_practice.bank()
    changed = tuple(
        i.model_copy(update={"body": "改寫過的情境"}) if i.id == "trolley" else i for i in bank
    )
    monkeypatch.setattr(course_practice, "_bank", changed)
    assert shown_to(client, opened) == kept
    monkeypatch.setattr(course_practice, "_bank", tuple(i for i in bank if i.id != "trolley"))
    assert shown_to(client, opened) == kept


def test_an_old_activity_named_by_its_scenario_is_not_translated(client, student, at, tutor):
    opened = start(client).json()
    speak(client, tutor, opened)
    with storage.transaction() as db:
        activity = db.get(Activity, opened["activity_id"])
        activity.title = activity.draft["scenario"]
    kept = shown_to(client, opened)
    assert kept == ("電車難題", course_practice.bank_item("trolley").body)
    speaks(client, "en")
    assert shown_to(client, opened) == kept


def test_a_started_dialogue_reads_zh_hant_without_a_known_language(client, student, at):
    speaks(client, "en")
    opened = start(client).json()
    record_message(opened["attempt_id"], at["now"])
    item = course_practice.bank_item("trolley")
    for locale in (None, "fr"):
        with storage.transaction() as db:
            db.get(Account, student["id"]).locale = locale
        assert shown_to(client, opened) == (item.title, item.body)


def test_a_teachers_course_with_a_bank_topic_keeps_the_words_answered(client, tutor):
    item = course_practice.bank_item("trolley")
    s = setup(client, title=item.title, scenario=item.body)
    speaks(client, "zh-Hant")
    attempt = start_and_answer(client, s["activity_id"], tutor)
    speaks(client, "en")
    assert attempt_of(client, {"attempt_id": attempt["id"]})["scenarios"][0]["text"] == item.body


def test_an_unanswered_dialogue_is_replaced_in_the_new_language(client, student, at):
    first = start(client).json()
    speaks(client, "es")
    second = start(client).json()
    assert second["attempt_id"] != first["attempt_id"]
    assert attempt_of(client, second)["activity_title"] == "El dilema del tranvía"
    assert start(client).json() == second
    with storage.transaction() as db:
        kept = db.scalars(select(Activity.id).where(Activity.deleted.is_(False))).all()
    assert kept == [second["activity_id"]]


# ---- 誰能用 ----


def test_a_guest_cannot_list_or_start(client, at):
    prepare_practice()
    r = client.post("/api/v2/auth/guest", json={"nickname": "海獺", "locale": "zh-Hant"})
    client.headers["X-CSRF-Token"] = r.json()["csrf_token"]
    for response in (client.get("/api/v2/solo/practice"), start(client)):
        assert (response.status_code, response.json()) == (403, {"detail": "GUEST_NOT_ALLOWED"})
    assert count(Course) == 0


def test_a_teacher_account_cannot_list_or_start(client, at):
    prepare_practice()
    user(client, "owner", account_role="teacher")
    for response in (client.get("/api/v2/solo/practice"), start(client)):
        assert (response.status_code, response.json()) == (
            403,
            {"detail": "ACCOUNT_ROLE_FORBIDDEN"},
        )


# ---- 作答頁看到的名稱與 practice 旗標（M16） ----


def test_the_activity_and_attempt_views_show_the_short_title(client, student, at):
    started = start(client).json()
    view = client.get(f"/api/v2/solo/activities/{started['activity_id']}").json()
    assert (view["title"], view["practice"]) == ("電車難題", True)
    attempt = client.get(f"/api/v2/solo/attempts/{started['attempt_id']}").json()
    assert attempt["activity_title"] == "電車難題"
    assert attempt["scenarios"][0]["text"].startswith("一輛失控的電車")


def test_a_platform_key_that_no_longer_decrypts_is_unavailable(client, at):
    """Same answer as no connection (後台 spec P30, P34), not a decryption error."""
    from app.modules.ai_providers.repositories import ProviderProfile

    prepare_practice()
    with storage.transaction() as db:
        db.scalar(
            select(ProviderProfile)
        ).encrypted_secret = '{"nonce": "AAAA", "ciphertext": "AAAA"}'
    user(client, "ming")
    r = start(client)
    assert (r.status_code, r.json()) == (503, {"detail": "PRACTICE_UNAVAILABLE"})
