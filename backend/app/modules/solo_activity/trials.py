"""老師的「先試一次」：用學生的身分跟蘇格拉底把一題聊一次，題庫的題目記下試答紀錄。

試答完全沿用單人作答（`service.start`、同一套狀態機與鐵則），放在每位老師一門自己擁有的
試答課程裡（`practice_kind` = trial），老師同時是學生；AI 跟一般課程一樣走課程擁有者（老師）的連線。
試答不算進「我的對話」的每日上限，也不出現在任何課程、統計或通知裡。
題目跟老師的介面語言不同時，先翻好再開（QUESTION_SECONDS 內翻不出來就用原文），跟那個語言的學生
看到的一樣；`TeacherTrial` 記的一律是原文。
從新增活動頁試答時帶上表單「給學生看的資料」的 id：複製到這場試答的活動上，成為它的「老師的資料」。
離開後對同一題（原文、資料、介面語言都相同）再試，接回還沒聊完的那一場（TRIAL_SECONDS 內）；
「重新開始」（restart_of）才照原來那場的內容另開一場。
查一查照學生的規則走（每個活動 SEARCH_LIMIT 次），試答是自己的活動，所以次數另外算，用的是老師的連線。
"""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.modules.course_management import service as courses
from app.modules.course_management.repositories import Activity
from app.modules.identity_access.repositories import Account
from app.modules.platform.errors import DomainError
from app.modules.solo_activity import practice_records, service, tutor_chain
from app.modules.solo_activity.contracts import TrialStart
from app.modules.solo_activity.repositories import (
    SoloAttempt,
    SoloMessage,
    SoloSearch,
    TeacherTrial,
)

TUTOR_ROLE = "socratic_tutor"
# In the trial activity's draft: the interface language it was opened in. No column holds it, and a
# question shown as written looks the same in every language.
OPENED_IN = "trial_locale"
# Beside it: how many materials it opened with, so a restart can tell they were cleared since.
MATERIALS = "trial_materials"


def require_teacher(account: Account) -> None:
    if account.account_role != "teacher":
        raise DomainError("ACCOUNT_ROLE_FORBIDDEN", 403)


def _own_trial(db: Session, account: Account, trial_id: str) -> TeacherTrial:
    row = db.get(TeacherTrial, trial_id)
    if row is None or row.teacher_id != account.id:
        raise DomainError("SOLO_ATTEMPT_NOT_FOUND", 404)
    return row


def _question(db: Session, account: Account, body: TrialStart) -> tuple[str, str, bool, list[str]]:
    """Title, scenario, whether it came from a bank, and the ids of its materials."""
    if body.restart_of is not None:
        row = _own_trial(db, account, body.restart_of)
        materials = courses.trial_material_ids(db, _activity_id(db, row))
        return row.title, row.scenario, row.from_bank, materials
    if body.topic_id is not None:
        topic = courses.practice_bank_item(body.topic_id)
        if topic is None:
            raise DomainError("PRACTICE_TOPIC_NOT_FOUND", 404)
        text = topic.text(account.locale)
        return text.title, text.body, True, []
    if body.bank_item_id is not None:
        item = courses.teacher_bank_item(db, account.id, body.bank_item_id)
        return item.title, item.scenario, True, []
    assert body.title is not None and body.scenario is not None
    return body.title, body.scenario, False, body.material_ids


@dataclass(frozen=True)
class Prepared:
    title: str
    scenario: str
    from_bank: bool
    material_ids: list[str]
    # None for a 題庫商店 topic: its text already is in the teacher's language.
    translation: courses.QuestionTranslation | None
    # Set by 重新開始: the trial left behind.
    restart_of: str | None
    at: float


def prepare_trial(db: Session, account: Account, body: TrialStart) -> Prepared | dict:
    """Check everything before the translation is asked for and anything is written: an unknown
    question or no usable connection creates nothing. A teacher's key that no longer decrypts is
    the teacher's error to fix. An unfinished trial to go back to is the answer itself: nothing is
    translated, and one with something in it can be read even without a connection."""
    require_teacher(account)
    at = service.now()
    title, scenario, from_bank, material_ids = _question(db, account, body)
    materials = courses.trial_materials(db, account.id, material_ids)
    left = None
    if body.restart_of is None:
        left = _latest(db, account, title, scenario, materials, at)
        if left is not None and _touched(db, left):
            return _go_back(db, left, from_bank)
    bindings = tutor_chain.owner_bindings(db, account.id, TUTOR_ROLE)
    if not bindings:
        raise DomainError("TRIAL_UNAVAILABLE", 503)
    translation = None
    if body.topic_id is None:
        translation = courses.prepare_question_translation(
            db, account.id, title, scenario, account.locale, bindings
        )
    # Nothing in it yet: the same trial again, unless its translation failed and is asked for anew.
    if left is not None and (translation is None or translation.request is None):
        return _go_back(db, left, from_bank)
    return Prepared(title, scenario, from_bank, material_ids, translation, body.restart_of, at)


async def translate_trial(prepared: Prepared) -> courses.QuestionResults:
    """The provider call, outside any transaction."""
    if prepared.translation is None:
        return {}
    return await courses.write_question_translation(prepared.translation)


def open_trial(
    db: Session,
    account: Account,
    prepared: Prepared,
    results: courses.QuestionResults,
) -> dict:
    require_teacher(account)
    title, scenario = prepared.title, prepared.scenario
    material_ids, expired = prepared.material_ids, False
    if prepared.restart_of is not None:
        # Read again: the sweep may have run while the question was translated.
        material_ids, expired = _materials_left(db, account, prepared.restart_of)
    materials = courses.trial_materials(db, account.id, material_ids)
    course = courses.ensure_practice_course(db, account, account, courses.PRACTICE_TRIAL)
    # Two presses at once: the second waits here, then finds the trial the first one opened.
    courses.lock_practice_course(db, course)
    at = service.now()
    twin = _latest(db, account, title, scenario, materials, at)
    if twin is not None and _opened_meanwhile(db, twin, prepared):
        return {**_go_back(db, twin, prepared.from_bank), "materials_expired": expired}
    activity = courses.create_private_activity(db, course, title, scenario, at)
    activity.draft = {**activity.draft, OPENED_IN: _locale(account), MATERIALS: len(materials)}
    if prepared.translation is not None:
        courses.keep_question_translation(db, activity.id, prepared.translation, results)
    courses.copy_materials_for_trial(db, materials, activity, at)
    attempt = service.start(db, account, activity.id, at)
    db.add(
        TeacherTrial(
            attempt_id=attempt["id"],
            teacher_id=account.id,
            title=title,
            scenario=scenario,
            from_bank=prepared.from_bank,
            created_at=at,
        )
    )
    db.flush()
    return {"trial_id": attempt["id"], "resumed": False, "materials_expired": expired}


def _materials_left(db: Session, account: Account, trial_id: str) -> tuple[list[str], bool]:
    """The materials a trial still has, and whether it opened with more."""
    activity = db.get(Activity, _activity_id(db, _own_trial(db, account, trial_id)))
    assert activity is not None  # solo_attempts.activity_id is a foreign key
    left = courses.trial_material_ids(db, activity.id)
    return left, len(left) < activity.draft.get(MATERIALS, 0)


def _locale(account: Account) -> str:
    return account.locale or service.DEFAULT_LOCALE


def _activity_id(db: Session, row: TeacherTrial) -> str:
    attempt = db.get(SoloAttempt, row.attempt_id)
    assert attempt is not None  # teacher_trials.attempt_id is a foreign key
    return attempt.activity_id


def _same_words(title: str, scenario: str) -> tuple[str, ...]:
    """What the question is matched by: the original, or the built-in bank's topic, which 題庫商店
    opens in the teacher's language and 個人題庫 in the language it was kept in."""
    built_in = courses.practice_bank_match(title, scenario)
    return (title, scenario) if built_in is None else (built_in[0].id,)


def _latest(
    db: Session, account: Account, title: str, scenario: str, materials: list, at: float
) -> TeacherTrial | None:
    """The teacher's latest trial of this question, with these materials, in the language they read
    now, opened within TRIAL_SECONDS; None when it is finished. An earlier one was left behind by
    重新開始, so it is never looked at."""
    rows = db.execute(
        select(TeacherTrial, SoloAttempt.state, Activity.id, Activity.draft)
        .join(SoloAttempt, SoloAttempt.id == TeacherTrial.attempt_id)
        .join(Activity, Activity.id == SoloAttempt.activity_id)
        .where(
            TeacherTrial.teacher_id == account.id,
            TeacherTrial.created_at >= at - courses.TRIAL_SECONDS,
            Activity.deleted.is_(False),
        )
        .order_by(TeacherTrial.created_at.desc())
    )
    wanted = _same_words(title, scenario)
    for row, state, activity_id, draft in rows:
        if (
            draft.get(OPENED_IN) == _locale(account)
            and _same_words(row.title, row.scenario) == wanted
            and courses.same_materials_as_trial(db, materials, activity_id)
        ):
            return None if service.is_done(state) else row
    return None


def _touched(db: Session, row: TeacherTrial) -> bool:
    """The teacher said or looked up something in it."""
    said = select(SoloMessage.id).where(
        SoloMessage.attempt_id == row.attempt_id, SoloMessage.role == "student"
    )
    looked_up = select(SoloSearch.id).where(SoloSearch.activity_id == _activity_id(db, row))
    return any(db.scalar(query.limit(1)) is not None for query in (said, looked_up))


def _opened_meanwhile(db: Session, row: TeacherTrial, prepared: Prepared) -> bool:
    """Opened by another press of the same button, so this one opens nothing. A restart takes the
    one an earlier restart opened, as long as it still is fresh."""
    if prepared.restart_of is None:
        return row.created_at >= prepared.at or _touched(db, row)
    left = db.get(TeacherTrial, prepared.restart_of)
    return left is not None and row.created_at > left.created_at and not _touched(db, row)


def _go_back(db: Session, row: TeacherTrial, from_bank: bool) -> dict:
    # First tried from 新增活動, now from a bank: it counts in the trial record, as one trial.
    row.from_bank = row.from_bank or from_bank
    return {"trial_id": row.attempt_id, "resumed": _touched(db, row)}


def trial_view(
    db: Session, account: Account, trial_id: str, record: bool, at: float | None = None
) -> dict:
    """The dialogue as the student's page shows it. As a record (看試答紀錄) it offers nothing:
    the page then reads it once and shows no buttons."""
    require_teacher(account)
    _own_trial(db, account, trial_id)
    view = service.attempt_view(db, account, trial_id, service.now() if at is None else at)
    if record:
        view["available_actions"] = []
    return {"title": view["activity_title"], "attempt": view}


def records(db: Session, account: Account) -> list[dict]:
    """Per question, newest first: trials opened from a bank that the teacher replied in. One of
    the built-in bank's is one question whatever language it was tried in, and is given in the
    teacher's; any other is given as it was written."""
    require_teacher(account)
    trials = list(
        db.scalars(
            select(TeacherTrial).where(
                TeacherTrial.teacher_id == account.id, TeacherTrial.from_bank.is_(True)
            )
        )
    )
    first = practice_records.first_student_times(db, [t.attempt_id for t in trials])
    grouped: dict[tuple[str, str], dict] = {}
    for trial in trials:
        at = first.get(trial.attempt_id)
        if at is None:
            continue
        title, scenario = trial.title, trial.scenario
        built_in = courses.practice_bank_match(title, scenario)
        if built_in is not None:
            text = built_in[0].text(account.locale)
            title, scenario = text.title, text.body
        row = grouped.setdefault(
            (title, scenario),
            {
                "title": title,
                "scenario": scenario,
                "count": 0,
                "last_at": at,
                "latest_trial_id": trial.attempt_id,
            },
        )
        row["count"] += 1
        if at > row["last_at"]:
            row["last_at"], row["latest_trial_id"] = at, trial.attempt_id
    return sorted(grouped.values(), key=lambda row: row["last_at"], reverse=True)
