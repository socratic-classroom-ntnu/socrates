"""學生「我的對話」（spec §10 M10–M16）：從主流程題庫開對話，每位學生一門由系統帳號擁有的私人課程。

對話本身完全沿用單人作答（`service.start`、同一套狀態機與鐵則）；這裡只負責建私人課程與活動、
列出自己的對話、每日新對話上限，以及只讓註冊、驗證過的學生使用。
"""

from __future__ import annotations

import json
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.modules.ai_providers.service import resolve_owner_chain, usable_platform_profile
from app.modules.course_management import service as courses
from app.modules.identity_access.repositories import Account
from app.modules.platform import etag
from app.modules.platform.errors import DomainError
from app.modules.solo_activity import practice_records, service
from app.modules.solo_activity.repositories import SoloAttempt, SoloMessage

TUTOR_ROLE = "socratic_tutor"


def _require_student(account: Account) -> None:
    if account.account_role != "student":
        raise DomainError("ACCOUNT_ROLE_FORBIDDEN", 403)


_BANK_CACHE_ID: int | None = None
_BANK_CACHE: dict[str, tuple[bytes, str]] = {}


def bank_view(account: Account) -> list[dict]:
    """Every topic in the account's language."""
    rows = []
    for item in courses.practice_bank():
        text = item.text(account.locale)
        rows.append(
            {
                "id": item.id,
                "title": text.title,
                "body": text.body,
                "category": item.category,
                "recommended": item.recommended,
            }
        )
    return rows


def bank_payload(account: Account) -> tuple[bytes, str]:
    """Pre-encoded JSON bytes and weak ETag for the static practice bank, per locale."""
    global _BANK_CACHE_ID
    items = courses.practice_bank()
    bank_id = id(items)
    if _BANK_CACHE_ID != bank_id:
        _BANK_CACHE.clear()
        _BANK_CACHE_ID = bank_id
    locale_key = account.locale or ""
    cached = _BANK_CACHE.get(locale_key)
    if cached is not None:
        return cached
    raw = json.dumps(bank_view(account), ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    entry = (raw, etag.weak_etag(raw))
    _BANK_CACHE[locale_key] = entry
    return entry


def _quota(used: int) -> dict:
    limit = courses.practice_daily_limit()
    return {"limit": limit, "used_today": used, "remaining": max(0, limit - used)}


def practice_list(db: Session, account: Account, at: float) -> dict:
    _require_student(account)
    course = courses.practice_course(db, account.id)
    activities = courses.practice_activities(db, course)
    attempts = (
        {
            row.activity_id: row
            for row in db.scalars(
                select(SoloAttempt).where(
                    SoloAttempt.account_id == account.id,
                    SoloAttempt.activity_id.in_([a.id for a in activities]),
                )
            )
        }
        if activities
        else {}
    )
    first_times = practice_records.first_student_times(db, [row.id for row in attempts.values()])
    rows: list[dict[str, Any]] = []
    for activity in activities:
        attempt = attempts.get(activity.id)
        if attempt is None or attempt.id not in first_times:
            continue
        item = courses.practice_bank_item(activity.bank_item_id or "")
        text = service.practice_text(activity, attempt, account.locale)
        concluded, unconfirmed = service.conclusion(attempt)
        rows.append(
            {
                "activity_id": activity.id,
                "attempt_id": attempt.id,
                "topic_id": activity.bank_item_id or "",
                "title": service.practice_title(activity, attempt, account.locale),
                "body": text.body if text is not None else attempt.progress[0]["text"],
                "category": item.category if item is not None else None,
                "status": "completed" if service.is_done(attempt.state) else "in_progress",
                "created_at": first_times[attempt.id],
                "updated_at": attempt.updated_at,
                "conclusion": concluded,
                "conclusion_unconfirmed": unconfirmed,
                "available_actions": ["delete"],
            }
        )
    rows.sort(key=lambda row: float(row["updated_at"] or 0.0), reverse=True)
    return {"dialogues": rows, "quota": _quota(practice_records.used_today(db, account.id, at))}


def start_practice(
    db: Session, account: Account, bank_item_id: str, at: float | None = None
) -> dict:
    """Check everything before writing anything: no platform connection or an unknown topic
    creates nothing and costs nothing from the day's limit."""
    _require_student(account)
    item = courses.practice_bank_item(bank_item_id)
    if item is None:
        raise DomainError("PRACTICE_TOPIC_NOT_FOUND", 404)
    course = courses.practice_course(db, account.id)
    if course is None:
        owner = _connected_owner(db)
        course = courses.ensure_practice_course(db, account, owner)
        checked_connection = True
    else:
        checked_connection = False
    courses.lock_practice_course(db, course)
    ongoing = _ongoing(db, account, bank_item_id)
    if ongoing is not None and practice_records.started_at(db, ongoing.id) is not None:
        return {"activity_id": ongoing.activity_id, "attempt_id": ongoing.id, "resumed": True}
    at = service.now() if at is None else at
    practice_records.ensure_quota(db, account.id, at)
    # A dialogue with the student's words resumes above even without a connection, so they can
    # read it; an untouched one would only fail at the first message, so it is refused like a new one.
    if not checked_connection:
        _connected_owner(db)
    if ongoing is not None:
        opened = courses.get_activity(db, ongoing.activity_id)
        if not _in_another_language(item, opened.draft["scenario"], account.locale):
            return {"activity_id": opened.id, "attempt_id": ongoing.id, "resumed": False}
        # Opened before the language changed and never answered: replaced, so the opening is in
        # the language the student reads now and the topic still has one unfinished dialogue.
        courses.delete_activity(db, opened)
    activity = courses.create_practice_activity(db, course, item, account.locale, at)
    attempt = service.start(db, account, activity.id, at)
    return {"activity_id": activity.id, "attempt_id": attempt["id"], "resumed": False}


def _in_another_language(item: courses.BankItem, scenario: str, locale: str | None) -> bool:
    return scenario != item.text(locale).body and scenario in item.bodies()


def _connected_owner(db: Session) -> Account:
    owner = courses.practice_owner(db)
    # A key that no longer decrypts counts as no connection too.
    if usable_platform_profile(db, owner.id) is None:
        raise DomainError("PRACTICE_UNAVAILABLE", 503)
    bindings, _ = resolve_owner_chain(db, owner.id, TUTOR_ROLE)
    if not bindings:
        raise DomainError("PRACTICE_UNAVAILABLE", 503)
    return owner


def _ongoing(db: Session, account: Account, bank_item_id: str) -> SoloAttempt | None:
    """The student's unfinished dialogue on this topic, the most recent if there are several."""
    course = courses.practice_course(db, account.id)
    ids = [a.id for a in courses.practice_activities(db, course) if a.bank_item_id == bank_item_id]
    if not ids:
        return None
    has_student_message = (
        select(SoloMessage.id)
        .where(SoloMessage.attempt_id == SoloAttempt.id, SoloMessage.role == "student")
        .exists()
    )
    return db.scalar(
        select(SoloAttempt)
        .where(
            SoloAttempt.account_id == account.id,
            SoloAttempt.activity_id.in_(ids),
            SoloAttempt.state.not_in(service.DONE_STATES),
        )
        .order_by(has_student_message.desc(), SoloAttempt.updated_at.desc())
        .limit(1)
    )


def delete_practice(db: Session, account: Account, attempt_id: str) -> None:
    _require_student(account)
    if practice_records.private_course_for_attempt(db, account.id, attempt_id) is None:
        raise DomainError("SOLO_ATTEMPT_NOT_FOUND", 404)
    row = service._locked_attempt(db, account, attempt_id)
    courses.delete_activity(db, courses.get_activity(db, row.activity_id))
