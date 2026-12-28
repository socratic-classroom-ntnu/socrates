"""給學生看的資料: PDFs and links a teacher adds to an activity for its students.

The editor adds a material before the activity may exist (新增活動 has no id yet): an upload or a
link makes an unattached row for the course, and saving the activity sends the whole list (which
ones, in what order, which are 給學生看), which attaches them. Rows nobody attached are removed
after UNATTACHED_SECONDS, the next time the teacher adds one or when the purge loop runs.

Only what the activity's students may see is kept, and only while the activity runs: the moment
it ends (its time is up or the teacher ends it) its materials are deleted, rows and file bytes.
``purge_ended`` does that for one activity, wherever an ended activity is ended or read
(結束活動, every materials read, 複製活動), and ``purge`` for all of them from a background loop,
so a time-up end is never missed. An ended activity therefore never has materials, and the pages
say they were removed. Deleting an activity (a draft never published too) removes them the same
way at once (``purge_activity``), deleting a course removes every one made for it
(``purge_course``), and the loop also takes any a deleted activity or course still holds. A 試答 (先試一次) gets copies of the editor's list (``copy_for_trial``),
removed after TRIAL_SECONDS.

What the student sees is decided here, when the teacher adds it, never by the page:

- an uploaded PDF (or a link to one) is stored and shown in the site's own viewer;
- a YouTube link is shown with YouTube's official embed;
- another page is shown in a frame only when its own headers allow that (X-Frame-Options and
  CSP frame-ancestors, read from the server's fetch), and otherwise as reader text: the page's
  main text, read once by the server with the same SSRF-safe fetch as AI 出題 (public addresses
  only, every redirect checked, a few seconds and a bounded size).
"""

from __future__ import annotations

import asyncio
import io
import json
import os
import re
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any
from urllib.parse import parse_qsl, unquote, urlencode, urlsplit

from sqlalchemy import delete, func, or_, select
from sqlalchemy.orm import Session, aliased

from app.modules.course_management import draft_materials
from app.modules.course_management.contracts import MATERIALS_PER_ACTIVITY
from app.modules.course_management.draft_materials import LinkRefused, Material
from app.modules.course_management.repositories import (
    Activity,
    ActivityMaterial,
    ActivityMaterialFile,
    Course,
)
from app.modules.platform.errors import DomainError

PDF_LIMIT = draft_materials.FILE_LIMIT
# The upload path takes one PDF plus the form around it; every other path keeps the app's limit.
UPLOAD_PATH = re.compile(r"^/api/v2/courses/[^/]+/activity-materials/upload$")
UPLOAD_REQUEST_LIMIT = 21 * 1024 * 1024
# A page's HTML read for its text: the rest of a larger page is not parsed.
HTML_LIMIT = draft_materials.LINK_BYTES
# The most fetched for a page a student opens from a search, a PDF included (a teacher's link may
# be up to PDF_LIMIT). Of a long article only the first HTML_LIMIT is parsed.
FOUND_PAGE_LIMIT = 6 * 1024 * 1024
TEXT_LIMIT = 60_000
PDF_TEXT_PAGES = 300
READ_SECONDS = 25.0
# Parsing a page's HTML is slow Python: many at once would hold up every other request of this
# process. Found pages (a whole class may open one together) are parsed FOUND_PARSERS at a time, and
# one not done within PARSE_SECONDS, waiting included, is refused as busy. A teacher's link has its
# own thread, so it never waits behind the students. Neither uses the loop's default executor, which
# name lookups need.
FOUND_PARSERS = 2
PARSE_SECONDS = 15.0
_found_parsers = ThreadPoolExecutor(FOUND_PARSERS, thread_name_prefix="found-page")
_link_parser = ThreadPoolExecutor(1, thread_name_prefix="teacher-link")
UNATTACHED_SECONDS = 2 * 24 * 3600
# 試答's copies of the editor's materials: one sitting, then gone.
TRIAL_SECONDS = 24 * 3600
TITLE_LIMIT = 200
_VIDEO_ID = re.compile(r"^[A-Za-z0-9_-]{6,20}$")


# ---- reading what the teacher added ----


def pdf_info(data: bytes) -> tuple[int, str] | None:
    """(pages, text layer) of a PDF the viewer can open; None when it is encrypted or broken.
    Runs in draft_materials.isolated's child process."""
    from pypdf import PdfReader
    from pypdf.errors import PyPdfError

    try:
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted:
            return None
        pages = len(reader.pages)
        texts: list[str] = []
        length = 0
        for page in reader.pages[:PDF_TEXT_PAGES]:
            text = page.extract_text() or ""
            texts.append(text)
            length += len(text)
            if length > TEXT_LIMIT:
                break
    except (PyPdfError, ValueError, KeyError, TypeError, OSError, NotImplementedError):
        return None
    if pages < 1:
        return None
    return pages, draft_materials._clean("\n\n".join(texts))[:TEXT_LIMIT]


async def read_pdf(data: bytes) -> tuple[int, str]:
    if b"%PDF-" not in data[:1024]:
        raise DomainError("MATERIAL_FILE_TYPE", 415)
    if len(data) > PDF_LIMIT:
        raise DomainError("MATERIAL_FILE_TOO_LARGE", 413)
    deadline = time.monotonic() + READ_SECONDS
    info: tuple[int, str] | None = None
    async with draft_materials.extraction_slot(deadline) as free:
        if not free:
            raise DomainError("MATERIAL_BUSY", 503)
        info = await draft_materials.isolated(
            pdf_info, (data,), min(draft_materials.EXTRACT_SECONDS, deadline - time.monotonic())
        )
    if info is None:
        raise DomainError("MATERIAL_PDF_UNREADABLE", 422)
    return info


def _public_origin() -> str:
    return os.environ.get("SOCRATES_PUBLIC_ORIGIN", "http://localhost:5173")


def _source_allows(source: str, origin: str) -> bool:
    """One CSP source expression against our origin (scheme://host[:port])."""
    ours = urlsplit(origin)
    scheme, host, port = ours.scheme, (ours.hostname or ""), ours.port
    source = source.strip().lower()
    if source == "*":
        return True
    if source.endswith(":") and "/" not in source:  # a scheme source such as https:
        return source[:-1] == scheme
    if source.startswith("'"):  # 'self', 'none': never this site
        return False
    match = re.match(r"^(?:([a-z][a-z0-9+.-]*)://)?([^/:]+)(?::(\d+|\*))?", source)
    if not match:
        return False
    want_scheme, want_host, want_port = match.groups()
    if want_scheme and want_scheme != scheme:
        return False
    if want_host.startswith("*."):
        if not host.endswith(want_host[1:]):
            return False
    elif want_host != host:
        return False
    if want_port and want_port != "*":
        default = 443 if scheme == "https" else 80
        return int(want_port) == (port or default)
    return True


def frame_allowed(headers: dict[str, str], page_url: str, origin: str | None = None) -> bool:
    """Whether a browser would show ``page_url`` in a frame on this site, from the page's own
    response headers. CSP frame-ancestors wins over X-Frame-Options, as browsers do; an http page
    never shows inside an https site."""
    origin = origin or _public_origin()
    if urlsplit(origin).scheme == "https" and urlsplit(page_url).scheme != "https":
        return False
    found = False
    for policy in headers.get("content-security-policy", "").split(","):
        for directive in policy.split(";"):
            parts = directive.split()
            if not parts or parts[0].lower() != "frame-ancestors":
                continue
            found = True
            if not any(_source_allows(source, origin) for source in parts[1:]):
                return False
    if found:
        return True
    # Sent twice, the header reads "SAMEORIGIN, SAMEORIGIN"; any one of them refuses.
    options = [o.strip().lower() for o in headers.get("x-frame-options", "").split(",")]
    return not any(o in ("deny", "sameorigin") or o.startswith("allow-from") for o in options)


def _host(url: str) -> str:
    host = (urlsplit(url).hostname or "").lower()
    return host[4:] if host.startswith("www.") else host


def _file_title(url: str) -> str:
    name = unquote(urlsplit(url).path.rstrip("/").rpartition("/")[2])
    return name[:TITLE_LIMIT] or _host(url)


async def _youtube(url: str, video: str) -> dict[str, Any]:
    if not _VIDEO_ID.match(video):
        raise DomainError("MATERIAL_LINK_INVALID", 422)
    watch = f"https://www.youtube.com/watch?v={video}"
    title, channel = "", ""
    try:
        embed = await draft_materials.fetch(
            "https://www.youtube.com/oembed?url=" + watch + "&format=json", 200_000
        )
        info = json.loads(embed.body.decode("utf-8", errors="replace"))
        title, channel = str(info.get("title") or ""), str(info.get("author_name") or "")
    except (LinkRefused, ValueError, AttributeError):
        pass
    return {
        "kind": "youtube",
        "display": "youtube",
        "title": (title or "YouTube")[:TITLE_LIMIT],
        "source": f"YouTube · {channel}" if channel else "YouTube",
        "url": watch,
        "video_id": video,
    }


def _paragraphs(material: Material, title: str) -> str:
    """The page's main text without the title it starts with."""
    lines = material.content.split("\n")
    while lines and lines[0].strip() in ("", title.strip()):
        lines = lines[1:]
    return draft_materials._clean("\n".join(lines))[:TEXT_LIMIT]


def _lines(text: str) -> list[str]:
    return [line.strip() for line in text.split("\n") if line.strip()]


def _page_text(fetched: draft_materials.Fetched) -> tuple[str, str]:
    """(title, main text) of an HTML page. Runs in one of the parser threads."""
    page = draft_materials.Fetched(fetched.url, fetched.content_type, fetched.body[:HTML_LIMIT])
    host = _host(fetched.url)
    material = draft_materials.html_material(Material(kind="url", index=0, name=host), page)
    title = material.name or host
    return title, _paragraphs(material, title) if material.ok else ""


async def _parse(fetched: draft_materials.Fetched, found: bool) -> tuple[str, str]:
    loop = asyncio.get_running_loop()
    if not found:
        return await loop.run_in_executor(_link_parser, _page_text, fetched)
    try:
        # Giving up takes a page still waiting out of the line; one being parsed is finished.
        return await asyncio.wait_for(
            loop.run_in_executor(_found_parsers, _page_text, fetched), PARSE_SECONDS
        )
    except TimeoutError:
        raise DomainError("MATERIAL_BUSY", 503) from None


async def read_link(url: str, *, found: bool = False) -> tuple[dict[str, Any], bytes | None]:
    """The row's fields for a pasted link, and a linked PDF's bytes. found: a page a search found
    (read_page), under its own size limit and tried once more when the site was not reached."""
    try:
        target, _, _ = draft_materials.checked_url(url)
    except LinkRefused:
        raise DomainError("MATERIAL_LINK_INVALID", 422) from None
    video = draft_materials.youtube_id(target)
    if video:
        return await _youtube(target, video), None
    try:
        reading = (
            _fetch_found(target, FOUND_PAGE_LIMIT)
            if found
            else draft_materials.fetch(target, PDF_LIMIT)
        )
        fetched = await asyncio.wait_for(reading, READ_SECONDS)
    except LinkRefused as refused:
        if refused.note == "blocked":
            raise DomainError("MATERIAL_LINK_BLOCKED", 422) from None
        raise DomainError("MATERIAL_LINK_UNREADABLE", 422) from None
    except TimeoutError:
        raise DomainError("MATERIAL_LINK_UNREADABLE", 422) from None
    kind = fetched.content_type.split(";")[0].strip().lower()
    if kind == "application/pdf" or (not kind and fetched.body.startswith(b"%PDF-")):
        pages, text = await read_pdf(fetched.body)
        fields = {
            "kind": "pdf",
            "display": "pdf",
            "title": _file_title(fetched.url),
            "source": _host(fetched.url),
            "url": target,
            "page_count": pages,
            "text": text,
        }
        return fields, fetched.body
    if kind in ("text/html", "application/xhtml+xml") or (
        not kind and b"<html" in fetched.body[:2048].lower()
    ):
        title, text = await _parse(fetched, found)
    elif kind.startswith("text/"):
        title = _file_title(fetched.url)
        text = draft_materials._clean(draft_materials.decode_text(fetched.body[:HTML_LIMIT]))
        text = text[:TEXT_LIMIT]
    else:
        raise DomainError("MATERIAL_LINK_UNSUPPORTED", 422)
    embed = kind != "" and not kind.startswith("text/plain")
    embed = embed and frame_allowed(fetched.frame_headers, fetched.url)
    return {
        "kind": "link",
        "display": "embed" if embed else "reader",
        "title": title[:TITLE_LIMIT],
        "source": _host(fetched.url),
        "url": fetched.url if embed else target,
        "text": text,
    }, None


async def _fetch_found(url: str, limit: int) -> draft_materials.Fetched:
    """One more try when the site was never reached (a slow name lookup); a site that answered
    with a refusal is not asked again."""
    try:
        return await draft_materials.fetch(url, limit)
    except LinkRefused as refused:
        if not refused.unreached:
            raise
    return await draft_materials.fetch(url, limit)


def _narrow(url: str) -> str:
    """The page laid out for a narrow column: Wikipedia's own phone layout, in the same language
    and script (its m. addresses now lead back to the wide page)."""
    parts = urlsplit(url)
    if not (parts.hostname or "").lower().endswith(".wikipedia.org"):
        return url
    query = [(k, v) for k, v in parse_qsl(parts.query) if k != "useformat"]
    return parts._replace(query=urlencode([*query, ("useformat", "mobile")])).geturl()


async def read_page(url: str) -> dict[str, Any]:
    """A page a search found, for the student to read beside the dialogue. Nothing is kept.

    ``url`` must come from what the server kept, never from the request. The same reading as a
    teacher's link: a frame when the page's headers allow it, YouTube's player, otherwise its
    main text; ``none`` when it cannot be read or shown. The text comes with a frame too, for
    when the frame stays blank."""
    shown: dict[str, Any] = {
        "display": "none",
        "frame_url": None,
        "video_id": None,
        "paragraphs": [],
    }
    try:
        fields, _ = await read_link(_narrow(url), found=True)
    except DomainError as refused:
        if refused.code == "MATERIAL_BUSY":  # worth trying again, unlike the others
            raise
        return shown
    shown["paragraphs"] = _lines(fields.get("text", ""))
    if fields["display"] == "youtube":
        shown.update(display="youtube", video_id=fields["video_id"])
    elif fields["display"] == "embed" and _host(fields["url"]) != _host(_public_origin()):
        # Never this site itself: allow-scripts with allow-same-origin would undo the sandbox.
        # The section the link points at (#…) is not part of what was fetched: put back.
        section = urlsplit(url).fragment
        frame_url = urlsplit(fields["url"])._replace(fragment=section).geturl()
        shown.update(display="embed", frame_url=frame_url)
    elif shown["paragraphs"]:
        shown["display"] = "reader"
    return shown


# ---- rows ----


def _cleanup(db: Session, course_id: str) -> None:
    """Unattached materials the editor left behind (the teacher never saved)."""
    stale = list(
        db.scalars(
            select(ActivityMaterial.id).where(
                ActivityMaterial.course_id == course_id,
                ActivityMaterial.activity_id.is_(None),
                ActivityMaterial.created_at < time.time() - UNATTACHED_SECONDS,
            )
        )
    )
    _remove(db, stale)


def _ended(activity: Activity, at: float) -> bool:
    return activity.ends_at is not None and activity.ends_at <= at


def purge_ended(db: Session, activity: Activity, at: float) -> bool:
    """An ended activity's materials, deleted now; whether it has ended."""
    if not _ended(activity, at):
        return False
    purge_activity(db, activity.id)
    return True


def purge_activity(db: Session, activity_id: str) -> None:
    """Every material of one activity, file bytes included: it ended or was deleted."""
    ids = list(
        db.scalars(select(ActivityMaterial.id).where(ActivityMaterial.activity_id == activity_id))
    )
    _remove(db, ids)


def purge_course(db: Session, course_id: str) -> None:
    """Every material of a deleted course: its activities', drafts' too, and those not attached."""
    ids = list(
        db.scalars(select(ActivityMaterial.id).where(ActivityMaterial.course_id == course_id))
    )
    _remove(db, ids)


def purge(db: Session, at: float) -> int:
    """Every ended or deleted activity's materials, a deleted course's, 試答 copies past TRIAL_SECONDS, and rows never
    attached past UNATTACHED_SECONDS: the background loop's sweep. Safe to run again, on every pod.

    Deleting an activity removes its materials at once (activities.delete); the deleted ones here
    are what was left before that, or by a delete whose cleanup did not finish."""
    gone = select(Activity.id).where(
        or_(
            Activity.deleted.is_(True),
            Activity.ends_at.is_not(None) & (Activity.ends_at <= at),
        )
    )
    trials = (
        select(Activity.id)
        .join(Course, Course.id == Activity.course_id)
        .where(Course.practice_kind == "trial")
    )
    ids = list(
        db.scalars(
            select(ActivityMaterial.id).where(
                or_(
                    ActivityMaterial.activity_id.in_(gone),
                    ActivityMaterial.course_id.in_(
                        select(Course.id).where(Course.deleted.is_(True))
                    ),
                    (ActivityMaterial.activity_id.in_(trials))
                    & (ActivityMaterial.created_at < at - TRIAL_SECONDS),
                    ActivityMaterial.activity_id.is_(None)
                    & (ActivityMaterial.created_at < at - UNATTACHED_SECONDS),
                )
            )
        )
    )
    _remove(db, ids)
    return len(ids)


def _remove(db: Session, ids: list[str]) -> None:
    if not ids:
        return
    db.execute(delete(ActivityMaterialFile).where(ActivityMaterialFile.material_id.in_(ids)))
    db.execute(delete(ActivityMaterial).where(ActivityMaterial.id.in_(ids)))


def create(
    db: Session, course: Course, owner_id: str, fields: dict[str, Any], data: bytes | None
) -> ActivityMaterial:
    _cleanup(db, course.id)
    row = ActivityMaterial(course_id=course.id, owner_id=owner_id, visible=True, **fields)
    row.fetched_at = time.time()
    db.add(row)
    db.flush()
    if data is not None:
        db.add(
            ActivityMaterialFile(
                material_id=row.id, content_type="application/pdf", size=len(data), data=data
            )
        )
        db.flush()
    return row


def pdf_fields(filename: str, pages: int, text: str) -> dict[str, Any]:
    title = (filename or "").strip()[:TITLE_LIMIT] or "PDF"
    return {
        "kind": "pdf",
        "display": "pdf",
        "title": title,
        "source": "",
        "url": None,
        "page_count": pages,
        "text": text,
    }


def of_activity(db: Session, activity_id: str, *, visible_only: bool) -> list[ActivityMaterial]:
    query = select(ActivityMaterial).where(ActivityMaterial.activity_id == activity_id)
    if visible_only:
        query = query.where(ActivityMaterial.visible.is_(True))
    return list(db.scalars(query.order_by(ActivityMaterial.position, ActivityMaterial.created_at)))


def get(
    db: Session, activity: Activity, material_id: str, *, visible_only: bool
) -> ActivityMaterial:
    row = db.get(ActivityMaterial, material_id)
    if row is None or row.activity_id != activity.id or (visible_only and not row.visible):
        raise DomainError("MATERIAL_NOT_FOUND", 404)
    return row


def file_of(db: Session, row: ActivityMaterial) -> ActivityMaterialFile:
    stored = db.get(ActivityMaterialFile, row.id)
    if stored is None:
        raise DomainError("MATERIAL_NOT_FOUND", 404)
    return stored


def choose(db: Session, activity: Activity, choices: list[tuple[str, bool]]) -> None:
    """The activity's whole list, in order: attach what is new, remove what is gone."""
    ids = [material_id for material_id, _ in choices]
    if len(set(ids)) != len(ids) or len(ids) > MATERIALS_PER_ACTIVITY:
        raise DomainError("MATERIAL_SELECTION_INVALID", 422)
    rows = {
        row.id: row
        for row in db.scalars(select(ActivityMaterial).where(ActivityMaterial.id.in_(ids)))
    }
    for material_id in ids:
        row = rows.get(material_id)
        if (
            row is None
            or row.course_id != activity.course_id
            or row.activity_id not in (None, activity.id)
        ):
            raise DomainError("MATERIAL_NOT_FOUND", 404)
    gone = [
        row.id for row in of_activity(db, activity.id, visible_only=False) if row.id not in rows
    ]
    _remove(db, gone)
    for position, (material_id, visible) in enumerate(choices):
        row = rows[material_id]
        row.activity_id = activity.id
        row.visible = visible
        row.position = position
    db.flush()


def copy_to(db: Session, source: Activity, duplicate: Activity, at: float) -> None:
    """複製活動 keeps its materials, file bytes included; an ended one has none left to copy."""
    if purge_ended(db, source, at):
        return
    for row in of_activity(db, source.id, visible_only=False):
        _twin(db, row, duplicate.course_id, duplicate.id, row.visible, row.position)
    db.flush()


def trial_materials(db: Session, owner_id: str, material_ids: list[str]) -> list[ActivityMaterial]:
    """先試一次 from 新增活動: the editor's 給學生看的資料, in this order. Only materials of a
    course this teacher owns; any other is refused, not skipped. Checked before the trial opens."""
    if len(set(material_ids)) != len(material_ids) or len(material_ids) > MATERIALS_PER_ACTIVITY:
        raise DomainError("MATERIAL_SELECTION_INVALID", 422)
    rows = {
        row.id: row
        for row in db.scalars(select(ActivityMaterial).where(ActivityMaterial.id.in_(material_ids)))
    }
    for material_id in material_ids:
        row = rows.get(material_id)
        course = db.get(Course, row.course_id) if row is not None else None
        if row is None or course is None or course.deleted or course.owner_id != owner_id:
            raise DomainError("MATERIAL_NOT_FOUND", 404)
    return [rows[material_id] for material_id in material_ids]


def copy_for_trial(db: Session, rows: list[ActivityMaterial], trial: Activity, at: float) -> None:
    """The checked materials, copied onto the 試答 activity as its 老師的資料."""
    for position, row in enumerate(rows):
        twin = _twin(db, row, trial.course_id, trial.id, True, position)
        twin.created_at = at
    db.flush()


def of_trial(db: Session, trial_activity_id: str) -> list[str]:
    """The ids of a 試答's copies, in order: 重新開始 gives them to the new trial."""
    return [row.id for row in _ordered(db, trial_activity_id)]


def _ordered(db: Session, activity_id: str) -> list[ActivityMaterial]:
    return list(
        db.scalars(
            select(ActivityMaterial)
            .where(ActivityMaterial.activity_id == activity_id)
            .order_by(ActivityMaterial.position)
        )
    )


def same_as_trial(db: Session, rows: list[ActivityMaterial], trial_activity_id: str) -> bool:
    """Whether a 試答's copies still are what these materials would give it: what a student is
    shown, in the same order, an uploaded file by its bytes."""
    copies = _ordered(db, trial_activity_id)
    if [_shown(row) for row in rows] != [_shown(row) for row in copies]:
        return False
    return all(_same_file(db, row.id, copy.id) for row, copy in zip(rows, copies, strict=True))


def _same_file(db: Session, one: str, other: str) -> bool:
    """Compared in the database: up to 20 MB each, and never needed here."""
    mine, theirs = aliased(ActivityMaterialFile), aliased(ActivityMaterialFile)
    ids = [one, other]
    if not db.scalar(select(func.count()).where(ActivityMaterialFile.material_id.in_(ids))):
        return True  # a link has none
    same = select(mine.material_id).join(theirs, theirs.data == mine.data)
    return db.scalar(same.where(mine.material_id == one, theirs.material_id == other)) is not None


def _shown(row: ActivityMaterial) -> tuple[Any, ...]:
    return (
        row.kind,
        row.display,
        row.title,
        row.url,
        row.source,
        row.video_id,
        row.page_count,
        row.text,
    )


def _twin(
    db: Session,
    row: ActivityMaterial,
    course_id: str,
    activity_id: str,
    visible: bool,
    position: int,
) -> ActivityMaterial:
    twin = ActivityMaterial(
        course_id=course_id,
        owner_id=row.owner_id,
        activity_id=activity_id,
        kind=row.kind,
        display=row.display,
        title=row.title,
        url=row.url,
        source=row.source,
        video_id=row.video_id,
        page_count=row.page_count,
        text=row.text,
        fetched_at=row.fetched_at,
        visible=visible,
        position=position,
    )
    db.add(twin)
    db.flush()
    stored = db.get(ActivityMaterialFile, row.id)
    if stored is not None:
        db.add(
            ActivityMaterialFile(
                material_id=twin.id,
                content_type=stored.content_type,
                size=stored.size,
                data=stored.data,
            )
        )
    return twin


def view(row: ActivityMaterial) -> dict[str, Any]:
    return {
        "id": row.id,
        "kind": row.kind,
        "display": row.display,
        "title": row.title,
        "source": row.source,
        "url": row.url,
        "video_id": row.video_id,
        "page_count": row.page_count,
        "visible": row.visible,
        "readable": bool(row.text.strip()) if row.display == "reader" else True,
    }


def reader_view(row: ActivityMaterial) -> dict[str, Any]:
    if row.display != "reader":
        raise DomainError("MATERIAL_NOT_FOUND", 404)
    return {
        "id": row.id,
        "title": row.title,
        "url": row.url,
        "fetched_at": row.fetched_at,
        "paragraphs": _lines(row.text),
    }


def visible_texts(db: Session, activity_id: str) -> list[dict[str, str]]:
    """The text a student may search in 查一查: the visible materials' own words."""
    return [
        {"id": row.id, "title": row.title, "text": row.text}
        for row in of_activity(db, activity_id, visible_only=True)
        if row.text.strip()
    ]
