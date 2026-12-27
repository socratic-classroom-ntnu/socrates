"""老師的「先試一次」：用學生的身分跟蘇格拉底把一題聊一次，題庫的題目記下試答紀錄。

試答完全沿用單人作答（`service.start`、同一套狀態機與鐵則），放在每位老師一門自己擁有的
試答課程裡（`practice_kind` = trial），老師同時是學生；AI 跟一般課程一樣走課程擁有者（老師）的連線。
試答不算進「我的對話」的每日上限，也不出現在任何課程、統計或通知裡。
從新增活動頁試答時帶上表單「給學生看的資料」的 id：複製到這場試答的活動上，成為它的「老師的資料」。
查一查照學生的規則走（每個活動 SEARCH_LIMIT 次），試答是自己的活動，所以次數另外算，用的是老師的連線。
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.modules.course_management import service as courses
from app.modules.identity_access.repositories import Account
from app.modules.platform.errors import DomainError
from app.modules.solo_activity import practice_records, service, tutor_chain
from app.modules.solo_activity.contracts import TrialStart
from app.modules.solo_activity.repositories import TeacherTrial

TUTOR_ROLE = "socratic_tutor"


def require_teacher(account: Account) -> None:
    if account.account_role != "teacher":
        raise DomainError("ACCOUNT_ROLE_FORBIDDEN", 403)


def _question(db: Session, account: Account, body: TrialStart) -> tuple[str, str, bool]:
    if body.topic_id is not None:
        topic = courses.practice_bank_item(body.topic_id)
        if topic is None:
            raise DomainError("PRACTICE_TOPIC_NOT_FOUND", 404)
        text = topic.text(account.locale)
        return text.title, text.body, True
    if body.bank_item_id is not None:
        item = courses.teacher_bank_item(db, account.id, body.bank_item_id)
        return item.title, item.scenario, True
    assert body.title is not None and body.scenario is not None
    return body.title, body.scenario, False


def start_trial(db: Session, account: Account, body: TrialStart, at: float | None = None) -> dict:
    """Check everything before writing anything: an unknown question or no usable connection
    creates nothing. A teacher's key that no longer decrypts is the teacher's error to fix."""
    require_teacher(account)
    title, scenario, from_bank = _question(db, account, body)
    materials = courses.trial_materials(db, account.id, body.material_ids)
    if not tutor_chain.owner_bindings(db, account.id, TUTOR_ROLE):
        raise DomainError("TRIAL_UNAVAILABLE", 503)
    at = service.now() if at is None else at
    course = courses.ensure_practice_course(db, account, account, courses.PRACTICE_TRIAL)
    activity = courses.create_private_activity(db, course, title, scenario, at)
    courses.copy_materials_for_trial(db, materials, activity, at)
    attempt = service.start(db, account, activity.id, at)
    db.add(
        TeacherTrial(
            attempt_id=attempt["id"],
            teacher_id=account.id,
            title=title,
            scenario=scenario,
            from_bank=from_bank,
            created_at=at,
        )
    )
    db.flush()
    return {"trial_id": attempt["id"]}


def trial_view(
    db: Session, account: Account, trial_id: str, record: bool, at: float | None = None
) -> dict:
    """The dialogue as the student's page shows it. As a record (看試答紀錄) it offers nothing:
    the page then reads it once and shows no buttons."""
    require_teacher(account)
    row = db.get(TeacherTrial, trial_id)
    if row is None or row.teacher_id != account.id:
        raise DomainError("SOLO_ATTEMPT_NOT_FOUND", 404)
    view = service.attempt_view(db, account, trial_id, service.now() if at is None else at)
    if record:
        view["available_actions"] = []
    return {"title": row.title, "attempt": view}


def records(db: Session, account: Account) -> list[dict]:
    """Per question, newest first: trials opened from a bank that the teacher replied in."""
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
        row = grouped.setdefault(
            (trial.title, trial.scenario),
            {
                "title": trial.title,
                "scenario": trial.scenario,
                "count": 0,
                "last_at": at,
                "latest_trial_id": trial.attempt_id,
            },
        )
        row["count"] += 1
        if at > row["last_at"]:
            row["last_at"], row["latest_trial_id"] = at, trial.attempt_id
    return sorted(grouped.values(), key=lambda row: row["last_at"], reverse=True)
