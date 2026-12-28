"""The names of an activity's stances and reasons in the teacher's language, for the analysis page.

They are written once, in the language the teacher had when publishing, and never change with the
reader: what is made here is only shown beside them. A name that still is the built-in
bank's takes the bank's own words in the reader's language, with no AI call. Any other name is
translated when the teacher's page asks for it (on opening), and kept with the activity's other translations.

A name goes by the key ``stance:<id>`` or ``reason:<id>``. ``content`` is that of the revision the
students answer (activities._expansion_content), never the draft.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Any, Literal

from sqlalchemy import update
from sqlalchemy.orm import Session

from app.modules.course_management import practice, translations
from app.modules.course_management.repositories import ContentTranslation
from app.modules.llm_runtime.contracts import OTHER_REASON_ID
from app.modules.llm_runtime.service import translation

STANCE, REASON = "stance", "reason"
MAX_LENGTH = 400

Content = dict[str, Any]


def names(content: Content) -> dict[str, str]:
    """key → name as written. 「其他」 is the page's own word in every language."""
    return {key: entry["label"] for key, entry in _entries(content).items()}


def _entries(content: Content) -> dict[str, dict[str, str]]:
    kinds = ((STANCE, "stance_space"), (REASON, "reason_space"))
    return {
        f"{kind}:{entry['id']}": entry
        for kind, space in kinds
        for entry in content.get(space) or []
        if entry["id"] != OTHER_REASON_ID
    }


def from_bank(content: Content, target: str) -> dict[str, str]:
    """The names in ``target``, for a question of the built-in bank. Only the stances and reasons
    that are still the bank's, id and words, in one of its languages: one the teacher changed, or
    whose id now stands for another, is left out."""
    found = practice.bank_match(content.get("title") or "", content.get("scenario") or "")
    if found is None:
        return {}
    ours, best = _entries(content), dict[str, str]()
    wanted = _bank_entries(found[0], target)
    for locale in translation.LOCALES:
        written = _bank_entries(found[0], locale)
        same = {
            key: wanted[key]["label"]
            for key, entry in ours.items()
            if key in written
            and all(entry[part] == written[key][part] for part in ("label", "description"))
        }
        best = same if len(same) > len(best) else best
    return best


def _bank_entries(item: practice.BankItem, locale: str) -> dict[str, dict[str, str]]:
    written = practice.bank_expansion(item, locale)
    return _entries(
        {
            "stance_space": [s.model_dump() for s in written.stances],
            "reason_space": [r.model_dump() for r in written.written_reasons()],
        }
    )


@dataclass(frozen=True)
class Label:
    """``missing``: in another language, nobody has asked. ``same``: nothing to translate."""

    status: Literal["ready", "same", "missing", "pending", "failed"]
    text: str = ""
    origin: Literal["bank", "ai"] = "ai"


def _differs(labels: dict[str, str], target: str) -> bool:
    """English and Spanish look alike letter by letter, so they are told apart over all names."""
    return target in ("en", "es") and translation.guess_locale(" ".join(labels.values())) != target


def read(db: Session, activity_id: str, content: Content, target: str) -> dict[str, Label]:
    labels = names(content)
    if not labels:
        return {}
    # Switched off, the names stay as written: neither the bank's nor what was translated before.
    enabled = translation.enabled()
    banked = from_bank(content, target) if enabled else {}
    kept = translations._rows(db, translations.ACTIVITY, [activity_id]) if enabled else []
    rows = {
        (row.field, row.source_hash): row
        for row in kept
        if row.field in (STANCE, REASON) and row.locale == target
    }
    at, differs = time.time(), _differs(labels, target)
    out: dict[str, Label] = {}
    for key, label in labels.items():
        row = rows.get((key.split(":", 1)[0], translation.source_hash(label)))
        if key in banked:
            same = banked[key] == label
            out[key] = Label("same") if same else Label("ready", banked[key], "bank")
        elif row is not None:
            lost = row.status == "pending" and not translations._fresh_pending(row, at)
            out[key] = Label("failed" if lost else row.status, row.text)
        else:
            other = differs or not translation.reads_as(label, target)
            out[key] = Label("missing" if other else "same")
    return out


@dataclass(frozen=True)
class LabelBatch:
    ids: dict[str, str]  # call id → row id
    token: float
    request: translation.Request


def claim(
    db: Session, activity_id: str, content: Content, target: str, *, retry: bool
) -> LabelBatch | None:
    """Mark the names this request will translate, all in one call; None when there are none."""
    token = time.time()
    ids: dict[str, str] = {}
    texts: dict[str, str] = {}
    labels = names(content)
    for key, state in read(db, activity_id, content, target).items():
        if state.status != "missing" and not (retry and state.status == "failed"):
            continue
        kind, label = key.split(":", 1)[0], labels[key]
        row_id = translations._insert_if_absent(
            db,
            owner_kind=translations.ACTIVITY,
            owner_id=activity_id,
            field=kind,
            locale=target,
            source_hash=translation.source_hash(label),
            text="",
            status="pending",
            origin="ai",
            updated_at=token,
        )
        if row_id is None:
            row = translations._current(db, translations.ACTIVITY, activity_id, kind, target, label)
            if row is None or row.status in ("ready", "same"):
                continue
            # Another request has it, or this one a moment ago (two names in the same words).
            if translations._fresh_pending(row, token) or not retry:
                continue
            row.status, row.updated_at, row_id = "pending", token, row.id
        call_id = f"t{len(ids) + 1}"
        ids[call_id], texts[call_id] = row_id, label.strip()
    db.flush()
    return LabelBatch(ids, token, translation.prepare(db, texts, target)) if ids else None


def finish(db: Session, batch: LabelBatch, results: dict[str, translation.Translated]) -> None:
    for call_id, row_id in batch.ids.items():
        result = results.get(call_id, translation.Translated("failed"))
        values: dict[str, Any] = {"status": result.status, "text": ""}
        if result.status == "ready":
            fits = len(result.text) <= MAX_LENGTH
            values = {"status": "ready", "text": result.text} if fits else {"status": "failed"}
        db.execute(
            update(ContentTranslation)
            .where(
                ContentTranslation.id == row_id,
                ContentTranslation.status == "pending",
                ContentTranslation.updated_at == batch.token,
            )
            .values(**values, updated_at=time.time())
        )
