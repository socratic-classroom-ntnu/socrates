"""Translating what the site itself wrote (an announcement of the 後台) into every language it may
be read in, once, so no reader waits for a call or starts one.

The 系統 AI makes the calls, whatever the switch for teachers without a key says: these are the
site's own words, so no teacher's connection is ever used. Storage and rules are those of a
course's translations; like there, the provider is awaited outside any transaction.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

from sqlalchemy import delete
from sqlalchemy.orm import Session

from app.modules.ai_providers.service import platform_binding
from app.modules.course_management import translations
from app.modules.course_management.practice import practice_owner
from app.modules.course_management.repositories import ContentTranslation
from app.modules.llm_runtime.service import translation
from app.modules.platform.storage import transaction

# A language that failed is tried again this much later, so a provider's outage does not leave
# the original there for good, nor cost a call on every sweep.
RETRY_SECONDS = 24 * 60 * 60


@dataclass(frozen=True)
class SiteCall:
    """One language: its claimed rows and the compiled call."""

    actor_id: str
    kind: str
    claims: list[translations.Claim]
    bindings: list[dict[str, Any]]
    request: translation.Request


def _due(
    db: Session, kind: str, owner_id: str, sources: dict[str, str], at: float
) -> dict[str, dict[str, str]]:
    """locale → the originals still to be written in it: never tried, lost with their request, or
    failed long enough ago. A text's own language needs none."""
    rows = {
        (row.field, row.locale, row.source_hash): row
        for row in translations.rows_of(db, kind, [owner_id])
    }
    out: dict[str, dict[str, str]] = {}
    for field, text in sources.items():
        if not text.strip():
            continue
        written_in, source_hash = translation.guess_locale(text), translation.source_hash(text)
        for locale in translation.LOCALES:
            row = rows.get((field, locale, source_hash))
            waited = at - row.updated_at if row is not None else 0.0
            if locale != written_in and (
                row is None
                or (row.status == "pending" and waited >= translation.CLAIM_SECONDS)
                or (row.status == "failed" and waited >= RETRY_SECONDS)
            ):
                out.setdefault(locale, {})[field] = text
    return out


def is_due(db: Session, kind: str, owner_id: str, sources: dict[str, str]) -> bool:
    return bool(_due(db, kind, owner_id, sources, time.time()))


def available(db: Session) -> bool:
    """Translation is on and the 系統 AI can be used."""
    return bool(_bindings(db))


def _bindings(db: Session) -> list[dict[str, Any]]:
    if not translation.enabled():
        return []
    system = platform_binding(db, practice_owner(db).id, translation.ROLE)
    return [system] if system is not None else []


def prepare(
    db: Session, actor_id: str, kind: str, owner_id: str, sources: dict[str, str]
) -> list[SiteCall]:
    """Claim every language still to be written. Without a usable 系統 AI nothing is claimed, so a
    later sweep starts afresh once there is one."""
    bindings = _bindings(db)
    if not bindings:
        return []
    calls = []
    for locale, texts in _due(db, kind, owner_id, sources, time.time()).items():
        claims = translations.claim(db, kind, owner_id, locale, texts)
        if not claims:
            continue
        asked = {item.field: texts[item.field].strip() for item in claims}
        request = translation.prepare(db, asked, locale)
        calls.append(SiteCall(actor_id, kind, claims, bindings, request))
    return calls


async def run(calls: Iterable[SiteCall]) -> None:
    """The languages side by side; each is kept as soon as it is back, whatever the others do."""
    await asyncio.gather(*(_run_one(call) for call in calls))


async def _run_one(call: SiteCall) -> None:
    """Cancelled by a shutdown, the rows stay pending: the sweep takes them over after
    CLAIM_SECONDS, where a failure would wait RETRY_SECONDS."""
    try:
        results = await translation.translate(
            call.request,
            call.bindings,
            actor_id=call.actor_id,
            endpoint=f"translation.{call.kind}",
        )
    except Exception:
        _keep(call, {})
        raise
    _keep(call, results)


def _keep(call: SiteCall, results: dict[str, translation.Translated]) -> None:
    with transaction() as db:
        translations.finish(db, call.claims, results)


def discard(db: Session, kind: str, owner_id: str) -> None:
    """The original is deleted: its translations go too, and a call still running keeps nothing."""
    db.execute(
        delete(ContentTranslation).where(
            ContentTranslation.owner_kind == kind, ContentTranslation.owner_id == owner_id
        )
    )
