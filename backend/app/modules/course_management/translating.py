"""The translate request of a teacher (an activity or a course): claim, call, keep. And a
question somebody is waiting to open (先試一次), translated before its activity exists.

The provider is awaited outside any transaction, like expansion.py.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from sqlalchemy.orm import Session

from app.modules.course_management import practice, translations
from app.modules.course_management.expansion import course_bindings
from app.modules.course_management.repositories import Course
from app.modules.llm_runtime.service import translation
from app.modules.platform.errors import DomainError
from app.modules.platform.rate_limit import enforce_rate_limit

# Requests one teacher may make in an hour.
LIMIT = 120
# How long 先試一次 waits for its translation before it opens on the original.
QUESTION_SECONDS = 15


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
    missing_only: bool = False,
) -> dict[str, Any] | None:
    """None when there is nothing to write (no call, nothing counted)."""
    if not translation.enabled():
        raise DomainError("TRANSLATION_UNAVAILABLE", 424)
    claims = translations.claim(
        db, kind, owner_id, locale, sources, force=force, missing_only=missing_only
    )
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


QuestionResults = dict[str, translation.Translated]


@dataclass(frozen=True)
class Question:
    """What a question's new activity will be given: nothing when it already is in the reader's
    language or cannot be translated now."""

    account_id: str
    locale: str
    sources: dict[str, str]
    from_bank: bool = False
    found: dict[str, tuple[str, str]] = field(default_factory=dict)
    request: translation.Request | None = None
    bindings: list[dict[str, Any]] = field(default_factory=list)


def prepare_question(
    db: Session,
    account_id: str,
    title: str,
    scenario: str,
    locale: str | None,
    bindings: list[dict[str, Any]],
) -> Question:
    """Translations this teacher already has are used again; only the rest is asked for."""
    wanted = translation.locale_or_default(locale)
    sources = {"title": title, "scenario": scenario}
    if not translation.enabled() or not translations.needed(sources, wanted):
        return Question(account_id, wanted, sources)
    if practice.bank_match(title, scenario) is not None:
        return Question(account_id, wanted, sources, from_bank=True)
    known = translations.of_same_words(db, account_id, sources.items(), wanted)
    found = {name: known[name, text] for name, text in sources.items() if (name, text) in known}
    missing = {name: text for name, text in sources.items() if name not in found}
    for name in translations.same_already(db, account_id, missing, wanted) if missing else ():
        found[name] = ("", "ai")
        del missing[name]
    request = None
    if missing and bindings:
        try:
            limit(db, account_id)
            request = translation.prepare(db, missing, wanted)
        except DomainError:  # too many this hour: the question opens as it was written
            pass
    return Question(account_id, wanted, sources, False, found, request, bindings)


async def write_question(question: Question) -> QuestionResults:
    if question.request is None:
        return {}
    return await translation.translate(
        question.request,
        question.bindings,
        actor_id=question.account_id,
        endpoint="translation.trial",
        within=QUESTION_SECONDS,
    )


def keep_question(
    db: Session,
    activity_id: str,
    question: Question,
    results: QuestionResults,
) -> None:
    if question.from_bank:
        translations.fill_from_bank(db, activity_id, **question.sources)
    else:
        translations.fill_question(
            db, activity_id, question.locale, question.sources, question.found, results
        )
