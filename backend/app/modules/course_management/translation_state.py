"""Where the translation of one text stands for one reader. Reads only: no row is locked or
written and no provider is called."""

from __future__ import annotations

import time

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.modules.course_management.repositories import ContentTranslation
from app.modules.llm_runtime.service import translation


def _rows(
    db: Session, kind: str, owner_id: str, field: str, original: str
) -> dict[str, ContentTranslation]:
    """locale → the row of this version of the original."""
    found = db.scalars(
        select(ContentTranslation).where(
            ContentTranslation.owner_kind == kind,
            ContentTranslation.owner_id == owner_id,
            ContentTranslation.field == field,
            ContentTranslation.source_hash == translation.source_hash(original),
        )
    )
    return {row.locale: row for row in found}


def being_written(
    db: Session, kind: str, owner_id: str, field: str, original: str, locale: str | None
) -> bool:
    """Whether a translation into the reader's language is being made now. Not one that failed, was
    lost with its request (CLAIM_SECONDS), or already has words to read."""
    if not translation.enabled():
        return False
    row = _rows(db, kind, owner_id, field, original).get(translation.locale_or_default(locale))
    return (
        row is not None
        and row.status == "pending"
        and not row.text
        and time.time() - row.updated_at < translation.CLAIM_SECONDS
    )


def reads_original(
    db: Session, kind: str, owner_id: str, field: str, original: str, locale: str | None
) -> bool:
    """Whether the original is in the reader's language, so no translation is missing: what the
    model reported for this text, else the same guess the teacher's view makes."""
    wanted = translation.locale_or_default(locale)
    rows = _rows(db, kind, owner_id, field, original)
    own = rows.get(wanted)
    if own is not None and (own.text or own.status == "same"):
        return own.status == "same"
    reported = {code for code, row in rows.items() if row.status == "same"}
    return wanted in (reported or {translation.guess_locale(original)})
