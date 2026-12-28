"""The course owner reads a student's dialogue in the teacher's own language.

Every text a page shows is an item (``message:<id>``, ``summary:0`` …); what one page shows of one
student is a ``Page``, so the transcript and the analysis (analysis_translation.py) keep and share
the same rows. A translation is kept under the hash of the words it was made from, made when the
teacher's page asks for it (on opening), and only for the items whose language differs. The provider is awaited outside any
transaction. Nothing of the dialogue goes into records or logs (llm_runtime.translation), and the
call sees only numbered texts: no names, no database ids.
"""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.modules.course_management import service as activities
from app.modules.course_management.repositories import Course
from app.modules.identity_access.repositories import Account
from app.modules.llm_runtime.service import translation
from app.modules.platform.errors import DomainError
from app.modules.solo_activity.repositories import SoloTranslation

# Characters of originals in one call; a longer single text gets a call of its own.
BATCH_CHARS = 3000
# Texts in one call: the answer holds at most 200 (ContentTranslationResult), and a class's quotes
# are short.
BATCH_TEXTS = 100
BATCHES_PER_REQUEST = 3

_SUMMARY = ("current_position", "reason_summary", "unresolved_issue", "principle_note")
_FINAL = ("final_position", "reasoning_style", "open_question")


@dataclass(frozen=True)
class Item:
    key: str
    # part → original words; a plain text has the single part "text"
    parts: dict[str, str]
    # Student messages: the interface language the student wrote with.
    written_in: str | None = None
    # What the page calls it, where that is not the key it is kept under.
    shown_as: str | None = None

    @property
    def source_hash(self) -> str:
        return translation.source_hash(json.dumps(self.parts, ensure_ascii=False, sort_keys=True))

    @property
    def length(self) -> int:
        return sum(len(value) for value in self.parts.values())


def entry(
    key: str,
    parts: dict[str, Any],
    written_in: str | None = None,
    shown_as: str | None = None,
) -> list[Item]:
    """The item in a list, empty when it has no words."""
    kept = {
        name: value for name, value in parts.items() if isinstance(value, str) and value.strip()
    }
    return [Item(key, kept, written_in, shown_as)] if kept else []


def listed(name: str, values: list[Any]) -> dict[str, Any]:
    return {f"{name}.{index}": value for index, value in enumerate(values)}


def summary_item(key: str, summary: dict[str, Any] | None) -> list[Item]:
    if not summary:
        return []
    parts = {name: summary.get(name) for name in _SUMMARY}
    parts.update(listed("relevant_conditions", summary.get("relevant_conditions") or []))
    return entry(key, parts)


def _final(summary: dict[str, Any] | None) -> list[Item]:
    if not summary:
        return []
    parts = {name: summary.get(name) for name in _FINAL}
    for index, step in enumerate(summary.get("trajectory") or []):
        parts[f"trajectory.{index}.position"] = step.get("position")
        parts[f"trajectory.{index}.shift_reason"] = step.get("shift_reason")
    for index, point in enumerate(summary.get("points") or []):
        parts[f"points.{index}.text"] = point.get("text")
    return entry("final", parts)


def _stances(attempt: dict[str, Any]) -> list[Item]:
    """The confirmed positions the stance track shows where no summary card does.

    Only that line: the rest of the summary is not on the page. A row shows one while its cell is
    confirmed, or is being confirmed again, and never for a scenario that ran out of messages.
    """
    cells = attempt.get("cells") or []
    out: list[Item] = []
    for scenario in attempt["scenarios"]:
        index = scenario["index"]
        shown = index < len(cells) and cells[index]["status"] in ("confirmed", "confirming")
        summary = scenario.get("confirmed_summary")
        if shown and summary and scenario.get("status") != "capped":
            out += entry(f"stance:{index}", {"current_position": summary.get("current_position")})
    return out


def items_of(attempt: dict[str, Any], target: str) -> list[Item]:
    """What the teacher's transcript shows, in reading order. ``attempt`` is the teacher's view of
    it with every message."""
    out: list[Item] = []
    for scenario in attempt["scenarios"]:
        index = scenario["index"]
        original = scenario.get("original_text")
        # The teacher reads the original instead: nothing to translate then.
        if not (original and translation.reads_as(original, target)):
            out += entry(f"text:{index}", {"text": scenario["text"]})
        change = scenario.get("change")
        if change:
            out += entry(
                f"change:{index}", {k: change[k] for k in ("condition", "before", "after")}
            )
        out += entry(f"lead:{index}", {"text": scenario.get("lead")})
    for message in attempt["messages"]:
        written_in = message["locale"] if message["role"] == "student" else None
        out += entry(f"message:{message['id']}", {"text": message["text"]}, written_in)
    # Confirmed summaries are cards on the page only when the final one was never confirmed.
    if attempt.get("final_status") == "unconfirmed":
        for scenario in attempt["scenarios"]:
            out += summary_item(f"summary:{scenario['index']}", scenario.get("confirmed_summary"))
    else:
        out += _stances(attempt)
    out += summary_item("candidate", attempt.get("candidate_summary"))
    out += _final(attempt.get("final_summary"))
    return out


@dataclass(frozen=True)
class Page:
    """What a page shows of one attempt. ``mixed``: the student wrote in another language than the
    teacher's."""

    attempt_id: str
    items: list[Item]
    mixed: bool


def page_of(
    attempt_id: str, items: list[Item], target: str, written_in: Iterable[str | None] = ()
) -> Page:
    """``written_in``: the languages of the student's messages, where the items do not carry them."""
    known = {*written_in, *(i.written_in for i in items)}
    return Page(attempt_id, items, any(x in translation.LOCALES and x != target for x in known))


def transcript_page(attempt_id: str, attempt: dict[str, Any], target: str) -> Page:
    return page_of(attempt_id, items_of(attempt, target), target)


def _differs(item: Item, target: str, mixed: bool) -> bool:
    """Whether this text is in another language than the teacher's, as far as can be told.

    What has no words ("5", "OK") never is. The tutor's words and the summaries follow the
    student's language: in a mixed dialogue they are all asked, and the model says which are
    already in the teacher's language (kept as "same", not asked again). A student's own words are
    in the language of their interface, unless they read as another one.
    """
    if not any(translation.has_words(value) for value in item.parts.values()):
        return False
    if item.written_in in translation.LOCALES:
        return item.written_in != target or any(
            translation.clearly_foreign(value, target) for value in item.parts.values()
        )
    return mixed or any(
        not translation.reads_as(value, target)
        or (target in ("en", "es") and translation.clearly_foreign(value, target))
        for value in item.parts.values()
    )


# (attempt, item key, source_hash) → its row
Rows = dict[tuple[str, str, str], SoloTranslation]


def _rows(db: Session, pages: list[Page], locale: str) -> Rows:
    if not pages:
        return {}
    found = db.scalars(
        select(SoloTranslation)
        .where(
            SoloTranslation.attempt_id.in_({page.attempt_id for page in pages}),
            SoloTranslation.locale == locale,
        )
        .execution_options(populate_existing=True)
    )
    return {(row.attempt_id, row.item_key, row.source_hash): row for row in found}


def _status(row: SoloTranslation, at: float) -> str:
    lost = row.status == "pending" and at - row.updated_at >= translation.CLAIM_SECONDS
    return "failed" if lost else row.status


@dataclass
class Shown:
    """``items``: attempt → item → what to show in place of the original."""

    items: dict[str, dict[str, dict[str, Any]]]
    untranslated: int = 0
    failed: int = 0

    def state(self, target: str, *, connected: bool) -> dict[str, Any]:
        """What the page translates by itself, or why it cannot. Switched off, it still says there is something in another
        language, so the page can tell the teacher why it stays so."""
        enabled = translation.enabled()
        return {
            "locale": target,
            "enabled": enabled,
            "connected": connected,
            "available": enabled and bool(any(self.items.values()) or self.untranslated),
            "untranslated_count": self.untranslated,
            "failed_count": self.failed,
        }


def read(db: Session, pages: list[Page], target: str) -> Shown:
    rows = _rows(db, pages, target) if translation.enabled() else {}
    at = time.time()
    out = Shown({page.attempt_id: {} for page in pages})
    counted: set[tuple[str, str, str]] = set()
    for page in pages:
        for item in page.items:
            place = (page.attempt_id, item.key, item.source_hash)
            row = rows.get(place)
            status = _status(row, at) if row is not None else None
            if status in ("ready", "failed", "pending") and row is not None:
                parts = json.loads(row.text) if status == "ready" else {}
                shown = {"status": status, "parts": parts}
                out.items[page.attempt_id][item.shown_as or item.key] = shown
            if place in counted:
                continue
            counted.add(place)
            if status == "failed":
                out.failed += 1
            elif status is None and _differs(item, target, page.mixed):
                out.untranslated += 1
    return out


Waiting = tuple[str, Item]  # attempt id, item


def _wanted(
    db: Session, pages: list[Page], target: str, *, force: bool, retry: bool
) -> list[Waiting]:
    rows = _rows(db, pages, target)
    at = time.time()
    out: dict[tuple[str, str, str], Waiting] = {}
    for page in pages:
        for item in page.items:
            place = (page.attempt_id, item.key, item.source_hash)
            row = rows.get(place)
            if row is None:
                wanted = force or _differs(item, target, page.mixed)
            else:
                wanted = retry and _status(row, at) == "failed"
            if wanted:
                out.setdefault(place, (page.attempt_id, item))
    return list(out.values())


def batches(waiting: list[Waiting]) -> list[list[Waiting]]:
    out: list[list[Waiting]] = []
    size = texts = 0
    for attempt_id, item in waiting:
        full = size + item.length > BATCH_CHARS or texts + len(item.parts) > BATCH_TEXTS
        if not out or full:
            out.append([])
            size = texts = 0
        out[-1].append((attempt_id, item))
        size += item.length
        texts += len(item.parts)
    return out


def _claim(
    db: Session, attempt_id: str, item: Item, target: str, token: float, retry: bool
) -> str | None:
    """The row this request now holds, or None when another one does or it is already written."""
    insert = pg_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
    created = db.scalar(
        insert(SoloTranslation)
        .values(
            attempt_id=attempt_id,
            item_key=item.key,
            locale=target,
            source_hash=item.source_hash,
            text="",
            status="pending",
            updated_at=token,
        )
        .on_conflict_do_nothing()
        .returning(SoloTranslation.id)
    )
    if created is not None:
        return created
    row = db.scalar(
        select(SoloTranslation)
        .where(
            SoloTranslation.attempt_id == attempt_id,
            SoloTranslation.item_key == item.key,
            SoloTranslation.locale == target,
            SoloTranslation.source_hash == item.source_hash,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if row is None or not (retry and _status(row, token) == "failed"):
        return None
    row.status, row.updated_at = "pending", token
    db.flush()
    return row.id


@dataclass
class Batch:
    # call id → (row id, part name)
    ids: dict[str, tuple[str, str]]
    request: translation.Request


@dataclass
class Claimed:
    """What one request holds and sends: the students' texts, and the names of the activity's
    stances and reasons where the page shows them."""

    batches: list[Batch]
    token: float
    labels: activities.LabelBatch | None
    bindings: list[dict[str, Any]]
    actor_id: str


def begin(
    db: Session,
    account: Account,
    course: Course,
    pages: list[Page],
    target: str,
    *,
    force: bool,
    retry: bool,
    labels: activities.LabelBatch | None = None,
) -> Claimed:
    """Claim the next batches (none when there is nothing left to take). TRANSLATION_UNAVAILABLE
    without a usable connection; the caller's transaction then takes the claims back."""
    if not translation.enabled():
        raise DomainError("TRANSLATION_UNAVAILABLE", 424)
    token = time.time()
    out: list[Batch] = []
    room = BATCHES_PER_REQUEST - (labels is not None)
    for group in batches(_wanted(db, pages, target, force=force, retry=retry))[:room]:
        ids: dict[str, tuple[str, str]] = {}
        texts: dict[str, str] = {}
        for attempt_id, item in group:
            row_id = _claim(db, attempt_id, item, target, token, retry)
            if row_id is None:
                continue
            for part, value in item.parts.items():
                key = f"t{len(texts) + 1}"
                ids[key] = (row_id, part)
                texts[key] = value.strip()
        if texts:
            out.append(Batch(ids, translation.prepare(db, texts, target)))
    bindings: list[dict[str, Any]] = []
    if out or labels is not None:
        bindings = activities.translation_bindings(db, course)
        if not bindings:
            raise DomainError("TRANSLATION_UNAVAILABLE", 424)
        activities.translation_limit(db, account.id)
    return Claimed(out, token, labels, bindings, account.id)


def remaining(db: Session, pages: list[Page], target: str, *, force: bool) -> int:
    """Batches a following request would still take (failed ones wait to be asked again)."""
    return len(batches(_wanted(db, pages, target, force=force, retry=False)))


async def write(claimed: Claimed, *, endpoint: str) -> list[dict[str, translation.Translated]]:
    """The answers of the batches in order, then the labels' where there are any."""
    requests = [batch.request for batch in claimed.batches]
    if claimed.labels is not None:
        requests.append(claimed.labels.request)
    return await asyncio.gather(
        *(
            translation.translate(
                request, claimed.bindings, actor_id=claimed.actor_id, endpoint=endpoint
            )
            for request in requests
        )
    )


def finish(db: Session, claimed: Claimed, results: list[dict[str, translation.Translated]]) -> None:
    """Keep what came back; a claim with no answer becomes failed, so it can be asked again."""
    if claimed.labels is not None:
        last = results[-1] if len(results) > len(claimed.batches) else {}
        activities.finish_labels(db, claimed.labels, last)
    for index, batch in enumerate(claimed.batches):
        answers = results[index] if index < len(results) else {}
        rows: dict[str, dict[str, tuple[str, translation.Translated]]] = {}
        for key, (row_id, part) in batch.ids.items():
            answer = answers.get(key, translation.Translated("failed"))
            rows.setdefault(row_id, {})[part] = (batch.request.texts[key], answer)
        for row_id, parts in rows.items():
            outcomes = {answer.status for _, answer in parts.values()}
            text = ""
            if "failed" in outcomes:
                status = "failed"
            elif outcomes == {"same"}:
                status = "same"
            else:
                status = "ready"
                text = json.dumps(
                    {
                        part: answer.text if answer.status == "ready" else original
                        for part, (original, answer) in parts.items()
                    },
                    ensure_ascii=False,
                )
            db.execute(
                update(SoloTranslation)
                .where(
                    SoloTranslation.id == row_id,
                    SoloTranslation.status == "pending",
                    SoloTranslation.updated_at == claimed.token,
                )
                .values(status=status, text=text, updated_at=time.time())
            )
