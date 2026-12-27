"""The course owner reads a student's dialogue in the teacher's own language.

Every text the transcript shows is an item (``message:<id>``, ``summary:0`` …). A translation is
kept under the hash of the words it was made from, only when the teacher asks, and only for the
items whose language differs. The provider is awaited outside any transaction. Nothing of the
dialogue goes into records or logs (llm_runtime.translation), and the call sees only numbered
texts: no names, no database ids.
"""

from __future__ import annotations

import asyncio
import json
import time
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.modules.llm_runtime.service import translation
from app.modules.solo_activity.repositories import SoloTranslation

# Characters of originals in one call; a longer single text gets a call of its own.
BATCH_CHARS = 3000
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

    @property
    def source_hash(self) -> str:
        return translation.source_hash(json.dumps(self.parts, ensure_ascii=False, sort_keys=True))

    @property
    def length(self) -> int:
        return sum(len(value) for value in self.parts.values())


def _item(key: str, parts: dict[str, Any], written_in: str | None = None) -> list[Item]:
    kept = {
        name: value for name, value in parts.items() if isinstance(value, str) and value.strip()
    }
    return [Item(key, kept, written_in)] if kept else []


def _listed(name: str, values: list[Any]) -> dict[str, Any]:
    return {f"{name}.{index}": value for index, value in enumerate(values)}


def _summary(key: str, summary: dict[str, Any] | None) -> list[Item]:
    if not summary:
        return []
    parts = {name: summary.get(name) for name in _SUMMARY}
    parts.update(_listed("relevant_conditions", summary.get("relevant_conditions") or []))
    return _item(key, parts)


def _final(summary: dict[str, Any] | None) -> list[Item]:
    if not summary:
        return []
    parts = {name: summary.get(name) for name in _FINAL}
    for index, step in enumerate(summary.get("trajectory") or []):
        parts[f"trajectory.{index}.position"] = step.get("position")
        parts[f"trajectory.{index}.shift_reason"] = step.get("shift_reason")
    for index, point in enumerate(summary.get("points") or []):
        parts[f"points.{index}.text"] = point.get("text")
    return _item("final", parts)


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
            out += _item(f"stance:{index}", {"current_position": summary.get("current_position")})
    return out


def items_of(attempt: dict[str, Any], target: str) -> list[Item]:
    """What the teacher's transcript shows, in reading order. ``attempt`` is the teacher's view of
    it with every message."""
    out: list[Item] = []
    for scenario in attempt["scenarios"]:
        index = scenario["index"]
        original = scenario.get("original_text")
        # The teacher reads the original beside it: nothing to translate then.
        if not (original and translation.reads_as(original, target)):
            out += _item(f"text:{index}", {"text": scenario["text"]})
        change = scenario.get("change")
        if change:
            out += _item(
                f"change:{index}", {k: change[k] for k in ("condition", "before", "after")}
            )
        out += _item(f"lead:{index}", {"text": scenario.get("lead")})
    for message in attempt["messages"]:
        written_in = message["locale"] if message["role"] == "student" else None
        out += _item(f"message:{message['id']}", {"text": message["text"]}, written_in)
    # Confirmed summaries are cards on the page only when the final one was never confirmed.
    if attempt.get("final_status") == "unconfirmed":
        for scenario in attempt["scenarios"]:
            out += _summary(f"summary:{scenario['index']}", scenario.get("confirmed_summary"))
    else:
        out += _stances(attempt)
    out += _summary("candidate", attempt.get("candidate_summary"))
    out += _final(attempt.get("final_summary"))
    return out


def _mixed(items: list[Item], target: str) -> bool:
    """Whether the student wrote in another language than the teacher's."""
    return any(
        item.written_in in translation.LOCALES and item.written_in != target for item in items
    )


def _differs(item: Item, target: str, mixed: bool) -> bool:
    """Whether this text is in another language than the teacher's, as far as can be told.

    The tutor's words and the summaries follow the student's language, and English and Spanish
    look alike from their letters: in a mixed dialogue they are all asked, and the model says
    which are already in the teacher's language.
    """
    if item.written_in in translation.LOCALES:
        return item.written_in != target
    return mixed or not all(translation.reads_as(value, target) for value in item.parts.values())


def _rows(db: Session, attempt_id: str, locale: str) -> dict[tuple[str, str], SoloTranslation]:
    found = db.scalars(
        select(SoloTranslation)
        .where(SoloTranslation.attempt_id == attempt_id, SoloTranslation.locale == locale)
        .execution_options(populate_existing=True)
    )
    return {(row.item_key, row.source_hash): row for row in found}


def _status(row: SoloTranslation, at: float) -> str:
    lost = row.status == "pending" and at - row.updated_at >= translation.CLAIM_SECONDS
    return "failed" if lost else row.status


def view(
    db: Session, attempt_id: str, attempt: dict[str, Any], target: str, *, connected: bool
) -> dict[str, Any]:
    """``translations``: item key → what to show under the original. ``translation``: what the
    page's button says."""
    enabled = translation.enabled()
    items = items_of(attempt, target) if enabled else []
    rows = _rows(db, attempt_id, target) if enabled else {}
    at = time.time()
    mixed = _mixed(items, target)
    shown: dict[str, dict[str, Any]] = {}
    untranslated = failed = 0
    for item in items:
        row = rows.get((item.key, item.source_hash))
        status = _status(row, at) if row is not None else None
        if status in ("ready", "failed", "pending") and row is not None:
            parts = json.loads(row.text) if status == "ready" else {}
            shown[item.key] = {"status": status, "parts": parts}
        if status == "failed":
            failed += 1
        elif status is None and _differs(item, target, mixed):
            untranslated += 1
    return {
        "translations": shown,
        "translation": {
            "locale": target,
            "enabled": enabled,
            "connected": connected,
            "available": bool(shown or untranslated),
            "untranslated_count": untranslated,
            "failed_count": failed,
        },
    }


def _wanted(
    db: Session,
    attempt_id: str,
    attempt: dict[str, Any],
    target: str,
    *,
    force: bool,
    retry: bool,
) -> list[Item]:
    rows = _rows(db, attempt_id, target)
    at = time.time()
    out = []
    items = items_of(attempt, target)
    mixed = _mixed(items, target)
    for item in items:
        row = rows.get((item.key, item.source_hash))
        if row is None:
            if force or _differs(item, target, mixed):
                out.append(item)
        elif _status(row, at) == "failed" and retry:
            out.append(item)
    return out


def batches(items: list[Item]) -> list[list[Item]]:
    out: list[list[Item]] = []
    size = 0
    for item in items:
        if not out or size + item.length > BATCH_CHARS:
            out.append([])
            size = 0
        out[-1].append(item)
        size += item.length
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
class Prepared:
    batches: list[Batch]
    token: float


def prepare(
    db: Session,
    attempt_id: str,
    attempt: dict[str, Any],
    target: str,
    *,
    force: bool,
    retry: bool,
) -> Prepared:
    """Claim the next batches; an empty list when there is nothing left to take."""
    token = time.time()
    waiting = _wanted(db, attempt_id, attempt, target, force=force, retry=retry)
    out: list[Batch] = []
    for group in batches(waiting)[:BATCHES_PER_REQUEST]:
        ids: dict[str, tuple[str, str]] = {}
        texts: dict[str, str] = {}
        for item in group:
            row_id = _claim(db, attempt_id, item, target, token, retry)
            if row_id is None:
                continue
            for part, value in item.parts.items():
                key = f"t{len(texts) + 1}"
                ids[key] = (row_id, part)
                texts[key] = value.strip()
        if texts:
            out.append(Batch(ids, translation.prepare(db, texts, target)))
    return Prepared(out, token)


def remaining(
    db: Session, attempt_id: str, attempt: dict[str, Any], target: str, *, force: bool
) -> int:
    """Batches a following request would still take (failed ones wait to be asked again)."""
    return len(batches(_wanted(db, attempt_id, attempt, target, force=force, retry=False)))


async def write(
    prepared: Prepared, bindings: list[dict[str, Any]], *, actor_id: str
) -> list[dict[str, translation.Translated]]:
    return await asyncio.gather(
        *(
            translation.translate(
                batch.request, bindings, actor_id=actor_id, endpoint="translation.transcript"
            )
            for batch in prepared.batches
        )
    )


def finish(
    db: Session, prepared: Prepared, results: list[dict[str, translation.Translated]]
) -> None:
    """Keep what came back; a claim with no answer becomes failed, so it can be asked again."""
    for index, batch in enumerate(prepared.batches):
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
                    SoloTranslation.updated_at == prepared.token,
                )
                .values(status=status, text=text, updated_at=time.time())
            )
