"""The translate request of a teacher (an activity or a course): claim, call, keep.

The provider is awaited outside any transaction, like expansion.py.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session

from app.modules.course_management import translations
from app.modules.course_management.expansion import course_bindings
from app.modules.course_management.repositories import Course
from app.modules.llm_runtime.service import translation
from app.modules.platform.errors import DomainError
from app.modules.platform.rate_limit import enforce_rate_limit

# Requests one teacher may make in an hour.
LIMIT = 120


def limit(db: Session, account_id: str) -> None:
    enforce_rate_limit(db, f"translation:{account_id}", LIMIT, 3600, error_code="RATE_LIMITED")


def bindings_of(db: Session, course: Course) -> list[dict[str, Any]]:
    """The connections that would translate for this course; none when it is switched off."""
    if not translation.enabled():
        return []
    try:
        return course_bindings(db, course)
    except DomainError:  # a broken key of the teacher's own: nothing usable
        return []


def prepare(
    db: Session,
    account_id: str,
    course: Course,
    kind: str,
    owner_id: str,
    locale: str,
    sources: dict[str, str],
    *,
    force: bool,
) -> dict[str, Any] | None:
    """None when there is nothing to write (no call, nothing counted)."""
    if not translation.enabled():
        raise DomainError("TRANSLATION_UNAVAILABLE", 424)
    claims = translations.claim(db, kind, owner_id, locale, sources, force=force)
    if not claims:
        return None
    bindings = bindings_of(db, course)
    if not bindings:
        raise DomainError("TRANSLATION_UNAVAILABLE", 424)
    limit(db, account_id)
    texts = {item.field: sources[item.field].strip() for item in claims}
    return {
        "account_id": account_id,
        "kind": kind,
        "claims": claims,
        "bindings": bindings,
        # "name" is the course's; a question's title is judged like any other text.
        "request": translation.prepare(db, texts, locale, names=frozenset({"name"})),
    }


async def write(prepared: dict[str, Any]) -> dict[str, translation.Translated]:
    return await translation.translate(
        prepared["request"],
        prepared["bindings"],
        actor_id=prepared["account_id"],
        endpoint=f"translation.{prepared['kind']}",
    )
