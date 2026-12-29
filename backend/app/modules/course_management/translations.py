"""Translations of what a teacher wrote for students: an activity's title and scenario, a
course's name and intro.

They live apart from the draft and the revision, keyed by a hash of the original, so publishing,
content_hash and the lock are untouched by them. The AI only fills what is missing or what the
teacher asked to have written again; it never replaces a text that changed while it was writing.
A call runs between two transactions: claim (rows marked pending) and finish.
"""

from __future__ import annotations

import time
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.modules.course_management import practice
from app.modules.course_management.contracts import TITLE_MAX, fits_scenario
from app.modules.course_management.repositories import Activity, ContentTranslation, Course
from app.modules.llm_runtime.service import translation
from app.modules.platform.errors import DomainError

ACTIVITY = "activity"
COURSE = "course"
ANNOUNCEMENT = "announcement"  # the site's own words (site_translating.py)
# A translation past the usual length is kept and flagged; past MAX_LENGTH it is refused.
# A title has more room: a 40-character Chinese one can need over 160 letters in Spanish.
# In English and Spanish a title's usual length is what the teacher may type in them.
_USUAL = {"title": 80, "name": 120, "intro": 4000, "content": 2000}
MAX_LENGTH = {"title": 200, "scenario": 3000, "name": 240, "intro": 8000, "content": 4000}


def over_usual(field: str, text: str, locale: str) -> bool:
    if field == "scenario":
        return not fits_scenario(text)
    if field == "title" and not locale.startswith("zh"):
        return len(text) > TITLE_MAX
    return len(text) > _USUAL[field]


@dataclass(frozen=True)
class Claim:
    row_id: str
    token: float
    field: str


def _rows(db: Session, kind: str, owner_ids: Iterable[str]) -> list[ContentTranslation]:
    ids = list(owner_ids)
    if not ids:
        return []
    return list(
        db.scalars(
            select(ContentTranslation)
            .where(ContentTranslation.owner_kind == kind, ContentTranslation.owner_id.in_(ids))
            .order_by(ContentTranslation.updated_at, ContentTranslation.id)
            .execution_options(populate_existing=True)
        )
    )


def localized(
    db: Session, kind: str, field: str, originals: dict[str, str], locale: str | None
) -> dict[str, str]:
    """owner id → the field in the reader's language, the original where there is none."""
    out = dict(originals)
    if not originals or not translation.enabled():
        return out
    wanted = translation.locale_or_default(locale)
    hashes = {owner: translation.source_hash(text) for owner, text in originals.items()}
    for row in _rows(db, kind, originals):
        if row.field == field and row.locale == wanted and row.text:
            if row.source_hash == hashes[row.owner_id]:
                out[row.owner_id] = row.text
    return out


# For site_translating.py, which decides by itself what is still to be written.
rows_of = _rows


def one(
    db: Session, kind: str, owner_id: str, field: str, original: str, locale: str | None
) -> str:
    return localized(db, kind, field, {owner_id: original}, locale)[owner_id]


def only_translated(
    db: Session, kind: str, field: str, originals: dict[str, str], locale: str | None
) -> dict[str, str]:
    """``localized``, only the owners whose text is not the original."""
    shown = localized(db, kind, field, originals, locale)
    return {owner: text for owner, text in shown.items() if text != originals[owner]}


# The same words translated more than once: the teacher's own correction, then a person's, then AI.
_TRUST = {"ai": 0, "bank": 1, "teacher": 2}


def of_same_words(
    db: Session, teacher_id: str, texts: Iterable[tuple[str, str]], locale: str | None
) -> dict[tuple[str, str], tuple[str, str]]:
    """(field, original) → (text, who wrote it) for words that have no translations of their own
    (個人題庫): taken from this teacher's activities or the built-in bank, where the original is the
    same word for word. Never from another teacher's; no AI call. One query for any number."""
    wanted = translation.locale_or_default(locale)
    asked = {(field, translation.source_hash(text)): (field, text) for field, text in texts}
    if not asked or not translation.enabled():
        return {}
    found: dict[tuple[str, str], tuple[str, str]] = {}
    for item in practice.bank():
        target = item.text(wanted)
        for source in map(item.text, translation.LOCALES):
            for field, original, text in (
                ("title", source.title, target.title),
                ("scenario", source.body, target.body),
            ):
                key = (field, translation.source_hash(original))
                if key in asked:
                    found.setdefault(key, (text, "bank"))
    rows = db.execute(
        select(
            ContentTranslation.field,
            ContentTranslation.source_hash,
            ContentTranslation.text,
            ContentTranslation.origin,
        )
        .join(Activity, Activity.id == ContentTranslation.owner_id)
        .join(Course, Course.id == Activity.course_id)
        .where(
            Course.owner_id == teacher_id,
            ContentTranslation.owner_kind == ACTIVITY,
            ContentTranslation.locale == wanted,
            ContentTranslation.source_hash.in_({source for _, source in asked}),
            ContentTranslation.text != "",
        )
        .order_by(ContentTranslation.updated_at, ContentTranslation.id)
    )
    for field, source_hash, text, written_by in rows:
        key = (field, source_hash)
        kept = found.get(key)
        if key in asked and (kept is None or _TRUST[written_by] >= _TRUST[kept[1]]):
            found[key] = (text, written_by)
    return {asked[key]: value for key, value in found.items() if value[0] != asked[key][1].strip()}


def same_already(db: Session, teacher_id: str, sources: dict[str, str], locale: str) -> set[str]:
    """The fields whose words need no translation into this language (a name, a code), as an
    earlier translation of the same words for this teacher found."""
    hashes = {field: translation.source_hash(text) for field, text in sources.items()}
    rows = db.execute(
        select(ContentTranslation.field, ContentTranslation.source_hash)
        .join(Activity, Activity.id == ContentTranslation.owner_id)
        .join(Course, Course.id == Activity.course_id)
        .where(
            Course.owner_id == teacher_id,
            ContentTranslation.owner_kind == ACTIVITY,
            ContentTranslation.locale == locale,
            ContentTranslation.source_hash.in_(set(hashes.values())),
            ContentTranslation.status == "same",
        )
    )
    return {field for field, source_hash in rows if hashes.get(field) == source_hash}


def origin(
    db: Session, kind: str, owner_id: str, field: str, original: str, locale: str | None
) -> str | None:
    """Who wrote what ``one`` gives this reader (ai, teacher or bank); None: it is the original."""
    read = reading(db, kind, owner_id, field, original, locale)
    return read[1] if read is not None else None


def copy_to(db: Session, source_id: str, target_id: str, texts: dict[str, str]) -> None:
    """A copied activity starts with the finished translations of the words it was copied with
    (``texts``: field → original). None is in use there, so the teacher may still change them; an
    original edited afterwards needs a new one, as on any activity."""
    hashes = {field: translation.source_hash(text) for field, text in texts.items()}
    for row in _rows(db, ACTIVITY, [source_id]):
        if hashes.get(row.field) != row.source_hash or not (row.text or row.status == "same"):
            continue
        _insert_if_absent(
            db,
            owner_kind=ACTIVITY,
            owner_id=target_id,
            field=row.field,
            locale=row.locale,
            source_hash=row.source_hash,
            text=row.text,
            status="ready" if row.text else "same",
            origin=row.origin,
            updated_at=time.time(),
        )


def reading(
    db: Session, kind: str, owner_id: str, field: str, original: str, locale: str | None
) -> tuple[str, str] | None:
    """What ``start_reading`` would give, looked up without holding or marking anything."""
    if not translation.enabled():
        return None
    wanted, source = translation.locale_or_default(locale), translation.source_hash(original)
    for row in _rows(db, kind, [owner_id]):
        if (row.field, row.locale, row.source_hash) == (field, wanted, source) and row.text:
            return row.text, row.origin
    return None


def start_reading(
    db: Session, kind: str, owner_id: str, field: str, original: str, locale: str | None
) -> tuple[str, str] | None:
    """(text, who wrote it) of the translation a student who has started reads, None when they
    read the original. The row is marked in use in this transaction: from then on that language's
    words for this version of the original stay (save_teacher, claim, finish)."""
    if not translation.enabled():
        return None
    row = _current(db, kind, owner_id, field, translation.locale_or_default(locale), original)
    if row is None or not row.text:
        return None
    row.in_use = True
    return row.text, row.origin


def _current(
    db: Session, kind: str, owner_id: str, field: str, locale: str, original: str
) -> ContentTranslation | None:
    return db.scalar(
        select(ContentTranslation)
        .where(
            ContentTranslation.owner_kind == kind,
            ContentTranslation.owner_id == owner_id,
            ContentTranslation.field == field,
            ContentTranslation.locale == locale,
            ContentTranslation.source_hash == translation.source_hash(original),
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def _insert_if_absent(db: Session, **values: Any) -> str | None:
    """The new row's id, or None when another one already holds this place."""
    insert = pg_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
    return db.scalar(
        insert(ContentTranslation)
        .values(**values)
        .on_conflict_do_nothing()
        .returning(ContentTranslation.id)
    )


def _fresh_pending(row: ContentTranslation, at: float) -> bool:
    return row.status == "pending" and at - row.updated_at < translation.CLAIM_SECONDS


# ---- the teacher's view ----------------------------------------------------------------------


def needed(sources: dict[str, str], locale: str) -> bool:
    """Whether a question is in another language than this reader's. Chinese that reads the same
    in both scripts is not."""
    if _source_guess(sources) == locale:
        return False
    return not (
        locale.startswith("zh") and translation.reads_as("\n".join(sources.values()), locale)
    )


def _source_guess(sources: dict[str, str]) -> str:
    return translation.guess_locale(max(sources.values(), key=len))


def view(
    db: Session,
    kind: str,
    owner_id: str,
    sources: dict[str, str],
    *,
    connected: bool,
) -> dict[str, Any]:
    """``sources``: field → the original as it stands now; an empty field is left out."""
    at = time.time()
    sources = {field: text for field, text in sources.items() if text.strip()}
    rows = _rows(db, kind, [owner_id])
    hashes = {field: translation.source_hash(text) for field, text in sources.items()}
    current = {
        (row.field, row.locale): row
        for row in rows
        if row.field in sources and row.source_hash == hashes[row.field]
    }
    previous: dict[tuple[str, str], ContentTranslation] = {}
    corrected: dict[tuple[str, str], ContentTranslation] = {}  # the teacher's own, kept in sight
    for row in rows:  # oldest first, so the latest wins
        if row.field in sources and row.source_hash != hashes[row.field] and row.text:
            previous[(row.field, row.locale)] = row
            if row.origin == "teacher":
                corrected[(row.field, row.locale)] = row
    # The languages that need no translation: what the model reported, else a guess.
    originals = {
        locale
        for locale in translation.LOCALES
        if sources
        and all(
            (found := current.get((field, locale))) is not None and found.status == "same"
            for field in sources
        )
    }
    if sources and not any(row.status == "same" for row in current.values()):
        guess = _source_guess(sources)
        if not any((hit := current.get((field, guess))) and hit.text for field in sources):
            originals = {guess}
    can_write = connected and translation.enabled()
    locales = []
    for locale in translation.LOCALES:
        if locale in originals or not sources:
            continue
        fields = []
        for field, source in sources.items():
            shown = current.get((field, locale))
            old = previous.get((field, locale))
            if shown is None:
                status, text = ("stale" if old else "missing"), ""
            else:
                status, text = shown.status, shown.text
                if status == "pending" and not _fresh_pending(shown, at):
                    status = "ready" if text else "failed"
            locked = shown is not None and shown.in_use and bool(text)
            kept = corrected.get((field, locale))
            if text and (shown is None or shown.origin == "teacher"):
                earlier = None
            elif kept is not None:
                earlier = kept.text
            else:
                earlier = old.text if old is not None and not text else None
            fields.append(
                {
                    "field": field,
                    "status": status,
                    "origin": shown.origin if shown is not None and text else None,
                    "text": text,
                    "source_hash": hashes[field],
                    "previous_text": earlier,
                    "previous_by_teacher": old is not None and old.origin == "teacher",
                    "over_limit": bool(text) and over_usual(field, text, locale),
                    "max_length": MAX_LENGTH[field],
                    "editable": not locked and status not in ("pending", "same"),
                }
            )
        actions = []
        if not any(f["status"] == "pending" for f in fields):
            if can_write and any(f["status"] in ("missing", "stale", "failed") for f in fields):
                actions.append("generate")
            if can_write and any(f["status"] == "ready" and f["editable"] for f in fields):
                actions.append("regenerate")
            if any(f["editable"] for f in fields):
                actions.append("edit")
        locales.append({"locale": locale, "fields": fields, "available_actions": actions})
    return {"enabled": translation.enabled(), "connected": connected, "locales": locales}


# ---- writing ---------------------------------------------------------------------------------


def _translated_fields(db: Session, kind: str, owner_id: str, locale: str) -> set[str]:
    """The fields with a translation in this language, of whichever version of the original."""
    return {row.field for row in _rows(db, kind, [owner_id]) if row.locale == locale and row.text}


def claim(
    db: Session,
    kind: str,
    owner_id: str,
    locale: str,
    sources: dict[str, str],
    *,
    force: bool = False,
    missing_only: bool = False,
) -> list[Claim]:
    """Mark what this request will translate. TRANSLATION_IN_PROGRESS while another request is at
    it; a translation the teacher or the AI already wrote is left alone unless ``force``. ``missing_only``: neither what failed nor what
    has a translation of an older original is claimed."""
    claims: list[Claim] = []
    outdated = _translated_fields(db, kind, owner_id, locale) if missing_only else set()
    for field, source in sources.items():
        if not source.strip():
            continue
        at = time.time()
        row = _current(db, kind, owner_id, field, locale, source)
        if row is None:
            if field in outdated:
                continue
            row_id = _insert_if_absent(
                db,
                owner_kind=kind,
                owner_id=owner_id,
                field=field,
                locale=locale,
                source_hash=translation.source_hash(source),
                text="",
                status="pending",
                origin="ai",
                updated_at=at,
            )
            if row_id is not None:
                claims.append(Claim(row_id, at, field))
                continue
            row = _current(db, kind, owner_id, field, locale, source)
            assert row is not None
        if _fresh_pending(row, at):
            raise DomainError("TRANSLATION_IN_PROGRESS", 409)
        if missing_only:
            continue
        if row.status in ("ready", "same") and not force:
            continue
        # Students of one language must keep reading the same words.
        if row.in_use and row.text:
            continue
        row.status, row.updated_at = "pending", at
        claims.append(Claim(row.id, at, field))
    db.flush()
    return claims


def finish(
    db: Session, claims: list[Claim], results: dict[str, translation.Translated]
) -> list[str]:
    """Keep what came back, only on rows nobody has touched since they were claimed: a teacher's
    correction made meanwhile stays. A failure leaves an earlier text as it was, and so does a
    student who started with it while the call was running. The fields returned are the ones that
    failed and still show that earlier text: their status does not tell of the failure."""
    not_rewritten: list[str] = []
    for item in claims:
        result = results.get(item.field, translation.Translated("failed"))
        row = db.get(ContentTranslation, item.row_id, with_for_update=True, populate_existing=True)
        if row is None or row.status != "pending" or row.updated_at != item.token:
            continue
        values: dict[str, Any]
        if row.in_use and row.text:
            values = {"status": "ready"}
        elif result.status == "ready" and len(result.text) <= MAX_LENGTH[item.field]:
            values = {"status": "ready", "text": result.text, "origin": "ai"}
        elif result.status == "same":
            values = {"status": "same", "text": "", "origin": "ai"}
        else:
            values = {"status": "ready" if row.text else "failed"}
            if row.text:
                not_rewritten.append(item.field)
        db.execute(
            update(ContentTranslation)
            .where(ContentTranslation.id == row.id)
            .values(**values, updated_at=time.time())
        )
    return not_rewritten


def save_teacher(
    db: Session,
    kind: str,
    owner_id: str,
    locale: str,
    sources: dict[str, str],
    edits: list[tuple[str, str, str]],
    replaces: dict[str, str] | None = None,
) -> None:
    """``edits``: (field, text, the source_hash the teacher was looking at). ``replaces``: field →
    the translation they were changing, "" for none; a field left out is written over."""
    for field, text, seen in edits:
        replaced = (replaces or {}).get(field)
        source = sources.get(field, "")
        if not source.strip():
            raise DomainError("TRANSLATION_SOURCE_CHANGED", 409)
        if translation.source_hash(source) != seen:
            raise DomainError("TRANSLATION_SOURCE_CHANGED", 409)
        if len(text) > MAX_LENGTH[field]:
            raise DomainError("TRANSLATION_TOO_LONG", 422)
        row = _current(db, kind, owner_id, field, locale, source)
        if row is not None and row.text == text and row.status == "ready":
            continue
        if row is not None and row.in_use and row.text:
            raise DomainError("TRANSLATION_LOCKED", 409)
        _refuse_older(row, replaced)
        if row is None:
            inserted = _insert_if_absent(
                db,
                owner_kind=kind,
                owner_id=owner_id,
                field=field,
                locale=locale,
                source_hash=seen,
                text=text,
                status="ready",
                origin="teacher",
                updated_at=time.time(),
            )
            row = _current(db, kind, owner_id, field, locale, source)
            assert row is not None
            if inserted is None:  # someone else wrote this place in between
                _refuse_older(row, replaced)
        row.text, row.status, row.origin, row.updated_at = text, "ready", "teacher", time.time()
    db.flush()


def _refuse_older(row: ContentTranslation | None, replaces: str | None) -> None:
    """A translation changed since the teacher read it (another tab, the AI) is not written over."""
    if replaces is None:
        return
    if (row.text if row is not None else "").strip() != replaces.strip():
        raise DomainError("TRANSLATION_CHANGED", 409)


def fill_question(
    db: Session,
    activity_id: str,
    locale: str,
    sources: dict[str, str],
    found: dict[str, tuple[str, str]],
    results: dict[str, translation.Translated],
) -> None:
    """A new activity starts with the translations made before it existed: ``found`` (field →
    text and who wrote it) and the AI's ``results``. A failed one leaves no row."""
    texts = dict(found)
    for field, result in results.items():
        if result.status == "same":
            texts[field] = ("", "ai")
        elif result.status == "ready" and len(result.text) <= MAX_LENGTH[field]:
            texts[field] = (result.text, "ai")
    for field, (text, written_by) in texts.items():
        _insert_if_absent(
            db,
            owner_kind=ACTIVITY,
            owner_id=activity_id,
            field=field,
            locale=locale,
            source_hash=translation.source_hash(sources[field]),
            text=text,
            status="ready" if text else "same",
            origin=written_by,
            updated_at=time.time(),
        )


def fill_from_bank(db: Session, activity_id: str, title: str, scenario: str) -> bool:
    """A question that is one of the built-in bank's, word for word in any language, takes the
    bank's human translations: no AI call. Only places still empty are filled."""
    found = practice.bank_match(title, scenario)
    if found is None:
        return False
    item, written_in = found
    texts = {locale: item.text(locale) for locale in translation.LOCALES}
    fill_written(
        db, activity_id, written_in, {locale: (t.title, t.body) for locale, t in texts.items()}
    )
    return True


def fill_written(
    db: Session,
    owner_id: str,
    written_in: str,
    texts: dict[str, tuple[str, ...]],
    *,
    kind: str = ACTIVITY,
    fields: tuple[str, ...] = ("title", "scenario"),
) -> None:
    """Keep translations written beforehand (``texts``: locale → one text per field, title and
    scenario unless ``fields`` says otherwise, the original under ``written_in``), only where
    there is none yet."""
    originals = texts[written_in]
    for target, values in texts.items():
        same = target == written_in
        for field, original, value in zip(fields, originals, values, strict=True):
            _insert_if_absent(
                db,
                owner_kind=kind,
                owner_id=owner_id,
                field=field,
                locale=target,
                source_hash=translation.source_hash(original),
                text="" if same else value,
                status="same" if same else "ready",
                origin="bank",
                updated_at=time.time(),
            )
