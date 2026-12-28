"""個人題庫: each teacher's own questions. Title and scenario are compared after stripping, so
"the same question" means the same stripped pair; the table keeps one row per pair per teacher."""

from __future__ import annotations

import time

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.modules.course_management import translations
from app.modules.course_management.repositories import TeacherBankItem
from app.modules.llm_runtime.service import translation
from app.modules.platform.errors import DomainError


def views(
    db: Session, owner_id: str, items: list[TeacherBankItem], locale: str | None
) -> list[dict]:
    """The questions as written, and how a teacher reading ``locale`` reads them."""
    texts = [("title", item.title) for item in items]
    texts += [("scenario", item.scenario) for item in items]
    found = translations.of_same_words(db, owner_id, texts, locale)
    out = []
    for item in items:
        row = {"id": item.id, "title": item.title, "scenario": item.scenario}
        title = found.get(("title", item.title))
        scenario = found.get(("scenario", item.scenario))
        if title is not None:
            row["translated_title"] = title[0]
        if scenario is not None:
            row["translated_scenario"], row["translation_origin"] = scenario
            row["text_lang"] = translation.locale_or_default(locale)
            row["original_lang"] = translation.guess_locale(item.scenario)
        out.append(row)
    return out


def view(db: Session, owner_id: str, item: TeacherBankItem, locale: str | None) -> dict:
    return views(db, owner_id, [item], locale)[0]


def items(db: Session, owner_id: str) -> list[TeacherBankItem]:
    return list(
        db.scalars(
            select(TeacherBankItem)
            .where(TeacherBankItem.owner_id == owner_id)
            .order_by(TeacherBankItem.banked_at.desc(), TeacherBankItem.created_at.desc())
        )
    )


def get(db: Session, owner_id: str, item_id: str) -> TeacherBankItem:
    item = db.get(TeacherBankItem, item_id)
    if item is None or item.owner_id != owner_id:
        raise DomainError("TEACHER_BANK_ITEM_NOT_FOUND", 404)
    return item


def _find(db: Session, owner_id: str, title: str, scenario: str) -> TeacherBankItem | None:
    return db.scalar(
        select(TeacherBankItem).where(
            TeacherBankItem.owner_id == owner_id,
            TeacherBankItem.title == title,
            TeacherBankItem.scenario == scenario,
        )
    )


def _stamp(db: Session, owner_id: str) -> float:
    """Now, but strictly after this teacher's latest banking, so two quick saves keep their order
    even when the clock does not move between them."""
    latest = db.scalar(
        select(func.max(TeacherBankItem.banked_at)).where(TeacherBankItem.owner_id == owner_id)
    )
    at = time.time()
    return at if latest is None or at > latest else latest + 0.001


def save(db: Session, owner_id: str, title: str, scenario: str) -> tuple[TeacherBankItem, bool]:
    """Put a question into the bank: a new row, or the existing identical one moved to the top.
    Runs in a savepoint, so a lost race on the unique pair reads the winner's row and leaves the
    caller's transaction usable (creating an activity must not fail because of this)."""
    title, scenario = title.strip(), scenario.strip()
    found = _find(db, owner_id, title, scenario)
    if found is not None:
        found.banked_at = _stamp(db, owner_id)
        return found, False
    try:
        with db.begin_nested():
            row = TeacherBankItem(
                owner_id=owner_id,
                title=title,
                scenario=scenario,
                banked_at=_stamp(db, owner_id),
            )
            db.add(row)
        return row, True
    except IntegrityError:
        winner = _find(db, owner_id, title, scenario)
        if winner is None:
            raise
        return winner, False


def bank_activity(db: Session, owner_id: str, activity_draft: dict) -> None:
    """Creating or copying an activity banks the new activity's title and scenario. Never fails
    the activity: any unique-pair clash (already savepointed in save) counts as already banked."""
    try:
        save(db, owner_id, activity_draft["title"], activity_draft["scenario"])
    except IntegrityError:
        pass


def update(db: Session, owner_id: str, item_id: str, title: str, scenario: str) -> TeacherBankItem:
    item = get(db, owner_id, item_id)
    title, scenario = title.strip(), scenario.strip()
    if (item.title, item.scenario) == (title, scenario):
        return item
    other = _find(db, owner_id, title, scenario)
    if other is not None:
        raise DomainError("TEACHER_BANK_DUPLICATE", 409)
    try:
        with db.begin_nested():
            item.title, item.scenario = title, scenario
            item.banked_at = _stamp(db, owner_id)
    except IntegrityError as exc:
        raise DomainError("TEACHER_BANK_DUPLICATE", 409) from exc
    return item


def delete(db: Session, owner_id: str, item_id: str) -> None:
    db.delete(get(db, owner_id, item_id))
    db.flush()


def forget_owner(db: Session, owner_id: str) -> None:
    """The account is being deleted: its bank goes with it."""
    for item in items(db, owner_id):
        db.delete(item)
