"""AI 出題: reading what the teacher handed in — files, pasted text and links — as plain text.

Everything here is bounded: a file is at most FILE_LIMIT bytes, every material is cut at
MATERIAL_CHARS characters and all of them together at TOTAL_CHARS; a cut is written on the
material's note so the teacher can see it. Images are not read here: they are shrunk and handed
to the model as they are.

Reading a file runs in a child process (isolated): one that overruns EXTRACT_SECONDS is killed,
and none can take more than EXTRACT_MEMORY of memory or a few seconds more than that of CPU, so
a crafted PDF, deck or picture cannot keep the server busy after the request has given up on it.

Links are fetched by the server, so a link must not reach the server's own network (SSRF): the
host must resolve to public addresses only, the request goes to the address that was checked
(not a second lookup), and every redirect is checked again. Only http(s) on the default ports,
a few seconds and a few megabytes per link.
"""

from __future__ import annotations

import asyncio
import base64
import codecs
import fcntl
import io
import ipaddress
import json
import multiprocessing
import re
import resource
import socket
import tempfile
import time
import zipfile
import zlib
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Literal
from urllib.parse import parse_qsl, quote, urlencode, urljoin, urlsplit, urlunsplit
from xml.etree import ElementTree

import httpx
from fastapi import UploadFile

from app.modules.platform.errors import DomainError

MaterialKind = Literal["file", "text", "url"]
# Why a material was cut or could not be read; the page words each one (stable codes).
Note = Literal[
    "truncated",
    "empty",
    "unreadable",
    "scanned",
    "encrypted",
    "too_many_images",
    "blocked",
    "timeout",
    "too_large",
    "unsupported",
    "fetch_failed",
    "not_used",
]

FILE_LIMIT = 20 * 1024 * 1024
TOTAL_FILE_LIMIT = 60 * 1024 * 1024
# The whole request body on the two AI 出題 paths: the same 64 MB the proxy allows on them
# (deploy/stage/nginx.conf.template). Every other path keeps the app's small limit
# (classroom_app.REQUEST_LIMIT); test_activity_draft_limits.py holds the three together.
REQUEST_LIMIT = 64 * 1024 * 1024
GENERATE_PATH = re.compile(
    r"^/api/v2/(courses/[^/]+/activity-drafts|teacher-bank/drafts)/generate$"
)
MAX_FILES = 10
MAX_TEXTS = 10
MAX_URLS = 5
TEXT_INPUT_LIMIT = 50_000
MATERIAL_CHARS = 12_000
TOTAL_CHARS = 40_000
MAX_IMAGES = 5
IMAGE_SIDE = 1600
PDF_PAGES = 300
PPTX_SLIDES = 300
UNZIPPED_LIMIT = 80 * 1024 * 1024
# Pictures decoded at full size (PNG, WebP): the largest one peaks at about 350 MB in its child
# (a 4K or 5K screenshot fits). A JPEG is decoded already shrunk (draft), so it may be larger.
IMAGE_PIXELS = 16_000_000
JPEG_PIXELS = 60_000_000
# One file's extraction (PDF, Office, picture) in its child process: a file that takes longer is
# reported unreadable and its process killed.
EXTRACT_SECONDS = 30.0
EXTRACT_MEMORY = 2 * 1024 * 1024 * 1024
# At most EXTRACTIONS children at once in the whole container: every request and every web worker
# (uvicorn --workers) shares these slots, so teachers sending big files at the same time wait for
# one another instead of adding up. A slot is a lock file; the lock goes with a process that dies.
EXTRACTIONS = 2
SLOT_DIR = Path(tempfile.gettempdir()) / "socrates-draft-extract"
SLOT_POLL = 0.1
# Reading everything (files and links, side by side) before the question is written.
READ_SECONDS = 60.0

LINK_TIMEOUT = 10.0
LINK_BYTES = 3 * 1024 * 1024
LINK_REDIRECTS = 5
# Resolving every Gemini source redirect together, one deadline for all of them.
REDIRECT_SECONDS = 5.0
USER_AGENT = "Mozilla/5.0 (compatible; SocratesClassroom/1.0; +classroom question drafting)"

EXTENSIONS: dict[str, str] = {
    "pdf": "pdf",
    "docx": "docx",
    "pptx": "pptx",
    "txt": "text",
    "md": "text",
    "markdown": "text",
    "jpg": "image",
    "jpeg": "image",
    "png": "image",
    "webp": "image",
}


@dataclass
class Material:
    """One thing the teacher handed in, as the model and the page see it."""

    kind: MaterialKind
    index: int  # its place among the materials of its kind in the request
    name: str
    url: str | None = None
    content: str = ""
    image: dict[str, str] | None = None  # {"mime_type", "data" (base64)} for a picture
    ok: bool = True
    note: Note | None = None

    def fail(self, note: Note) -> Material:
        self.ok, self.note, self.content, self.image = False, note, "", None
        return self


# ---- files ----


def file_kind(filename: str) -> str | None:
    """pdf, docx, pptx, text or image from the extension; None for anything else."""
    _, dot, extension = filename.rpartition(".")
    return EXTENSIONS.get(extension.lower()) if dot else None


def check_files(files: list[tuple[str, int]]) -> None:
    """Refuse a request the page would never send: unknown type, too big, or too many."""
    if len(files) > MAX_FILES:
        raise DomainError("AI_DRAFT_TOO_MANY", 422)
    for name, size in files:
        if file_kind(name) is None:
            raise DomainError("AI_DRAFT_FILE_TYPE", 415)
        if size > FILE_LIMIT:
            raise DomainError("AI_DRAFT_FILE_TOO_LARGE", 413)
    if sum(size for _, size in files) > TOTAL_FILE_LIMIT:
        raise DomainError("AI_DRAFT_FILE_TOO_LARGE", 413)


def _clean(text: str) -> str:
    lines = [re.sub(r"[ \t　\xa0]+", " ", line).strip() for line in text.splitlines()]
    out: list[str] = []
    for line in lines:
        if line or (out and out[-1]):
            out.append(line)
    return "\n".join(out).strip()


def decode_text(data: bytes) -> str:
    """UTF-8 (with or without BOM), UTF-16 with BOM, then the Big5 and GB encodings teachers'
    older files still use."""
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16", errors="replace")
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        pass
    # Big5 and GB bytes often decode as each other; the wrong one turns into kana, symbols and
    # rare characters, so the reading with more ordinary text wins (Big5 on a tie).
    readings = []
    for encoding in ("cp950", "gb18030"):
        try:
            readings.append(data.decode(encoding))
        except UnicodeDecodeError:
            continue
    if not readings:
        return data.decode("utf-8", errors="replace")
    return max(readings, key=_ordinary_share)


def _ordinary_share(text: str) -> float:
    ordinary = sum(
        c.isascii()
        or "\u4e00" <= c <= "\u9fa5"
        or "\u3000" <= c <= "\u303f"
        or "\uff00" <= c <= "\uffef"
        for c in text
    )
    return ordinary / max(1, len(text))


def pdf_text(data: bytes) -> tuple[str, Note | None]:
    from pypdf import PdfReader
    from pypdf.errors import PyPdfError

    try:
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted and not reader.decrypt(""):
            return "", "encrypted"
        pages: list[str] = []
        length = 0
        cut = len(reader.pages) > PDF_PAGES
        for page in reader.pages[:PDF_PAGES]:
            text = page.extract_text() or ""
            pages.append(text)
            length += len(text)
            if length > MATERIAL_CHARS * 2:
                break
    # PyPdfError covers LimitReachedError: pypdf refuses streams that inflate past 75 MB.
    except (PyPdfError, ValueError, KeyError, TypeError, OSError, NotImplementedError):
        return "", "unreadable"
    text = _clean("\n\n".join(pages))
    # A scan has pages but no text layer.
    return (text, "truncated" if cut else None) if text else ("", "scanned")


def _office(data: bytes) -> zipfile.ZipFile:
    """An Office file opened once, refusing archives that unpack to something huge."""
    archive = zipfile.ZipFile(io.BytesIO(data))
    if sum(info.file_size for info in archive.infolist()) > UNZIPPED_LIMIT:
        archive.close()
        raise ValueError("unpacks too large")
    return archive


def _zip_xml(data: bytes, names: list[str]) -> list[ElementTree.Element]:
    """The named parts of an Office file."""
    with _office(data) as archive:
        present = set(archive.namelist())
        return [ElementTree.fromstring(archive.read(name)) for name in names if name in present]


def _paragraphs(root: ElementTree.Element, namespace: str) -> list[str]:
    """Text of each paragraph (w:p or a:p), its runs (w:t or a:t) joined."""
    out = []
    for paragraph in root.iter(f"{{{namespace}}}p"):
        text = "".join(node.text or "" for node in paragraph.iter(f"{{{namespace}}}t"))
        if text.strip():
            out.append(text)
    return out


WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
DRAWING = "http://schemas.openxmlformats.org/drawingml/2006/main"


def docx_text(data: bytes) -> tuple[str, Note | None]:
    try:
        roots = _zip_xml(data, ["word/document.xml", "word/footnotes.xml"])
    except (zipfile.BadZipFile, ElementTree.ParseError, ValueError, KeyError, OSError):
        return "", "unreadable"
    text = _clean("\n".join(line for root in roots for line in _paragraphs(root, WORD)))
    return (text, None) if text else ("", "empty")


def pptx_text(data: bytes) -> tuple[str, Note | None]:
    """Every slide in order, then its speaker notes."""
    try:
        with _office(data) as archive:
            number = re.compile(r"ppt/(slides|notesSlides)/(?:slide|notesSlide)(\d+)\.xml$")
            slides: dict[int, list[str]] = {}
            for name in archive.namelist():
                match = number.match(name)
                if match:
                    slides.setdefault(int(match[2]), []).append(name)
            parts: list[str] = []
            cut = len(slides) > PPTX_SLIDES
            # The archive is opened once; a deck with thousands of tiny slides stops here.
            for slide in sorted(slides)[:PPTX_SLIDES]:
                ordered = sorted(slides[slide], key=lambda n: "notesSlides" in n)
                for name in ordered:
                    root = ElementTree.fromstring(archive.read(name))
                    lines = _paragraphs(root, DRAWING)
                    if lines:
                        page = f"第 {slide} 頁備註" if "notesSlides" in name else f"第 {slide} 頁"
                        parts.append(f"（{page}）\n" + "\n".join(lines))
    except (zipfile.BadZipFile, ElementTree.ParseError, ValueError, KeyError, OSError):
        return "", "unreadable"
    text = _clean("\n\n".join(parts))
    return (text, "truncated" if cut else None) if text else ("", "empty")


def shrink_image(data: bytes) -> dict[str, str] | None:
    """A JPEG at most IMAGE_SIDE on its long side, base64; None when it is not a picture.

    Memory stays near one full-size copy of the picture: a JPEG is decoded already shrunk
    (draft), and a picture with transparency is shrunk before it is laid on white."""
    from PIL import Image, UnidentifiedImageError

    try:
        with Image.open(io.BytesIO(data)) as opened:
            # Opening reads only the header. Pillow merely warns below twice its own limit,
            # so a small, highly compressed picture is refused here before any pixel is decoded.
            width, height = opened.size
            limit = JPEG_PIXELS if opened.format == "JPEG" else IMAGE_PIXELS
            if width * height > limit:
                return None
            # JPEG only: decode at 1/2, 1/4 or 1/8 of the size, never below the size it ends at.
            scale = min(1.0, IMAGE_SIDE / max(width, height))
            opened.draft("RGB", (max(1, int(width * scale)), max(1, int(height * scale))))
            picture: Image.Image = opened
            if picture.mode == "P":
                picture = picture.convert("RGBA" if "transparency" in picture.info else "RGB")
            elif picture.mode not in ("RGB", "RGBA", "L", "LA"):
                picture = picture.convert("RGB")
            picture.thumbnail((IMAGE_SIDE, IMAGE_SIDE))
            if picture.mode in ("RGBA", "LA"):
                picture = picture.convert("RGBA")
                flat = Image.new("RGB", picture.size, (255, 255, 255))
                flat.paste(picture, mask=picture.getchannel("A"))
                picture = flat
            elif picture.mode != "RGB":
                picture = picture.convert("RGB")
            out = io.BytesIO()
            picture.save(out, format="JPEG", quality=85)
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        return None
    return {"mime_type": "image/jpeg", "data": base64.b64encode(out.getvalue()).decode("ascii")}


def read_file(index: int, filename: str, data: bytes) -> Material:
    material = Material(kind="file", index=index, name=filename or f"file-{index + 1}")
    kind = file_kind(material.name)
    if kind == "image":
        image = shrink_image(data)
        if image is None:
            return material.fail("unreadable")
        material.image = image
        return material
    text, note = "", None
    if kind == "pdf":
        text, note = pdf_text(data)
    elif kind == "docx":
        text, note = docx_text(data)
    elif kind == "pptx":
        text, note = pptx_text(data)
    elif kind == "text":
        text = _clean(decode_text(data))
        note = None if text else "empty"
    else:
        return material.fail("unsupported")
    if not text:
        return material.fail(note or "empty")
    material.content, material.note = text, note
    return material


def read_text(index: int, text: str) -> Material:
    cleaned = _clean(text)
    first = cleaned.splitlines()[0] if cleaned else ""
    material = Material(kind="text", index=index, name=first[:40], content=cleaned)
    return material if cleaned else material.fail("empty")


def bound(materials: list[Material]) -> list[Material]:
    """Cut each material at MATERIAL_CHARS and all of them at TOTAL_CHARS (noted as truncated);
    images past MAX_IMAGES are left out (too_many_images)."""
    left = TOTAL_CHARS
    images = 0
    for material in materials:
        if not material.ok:
            continue
        if material.image is not None:
            images += 1
            if images > MAX_IMAGES:
                material.fail("too_many_images")
            continue
        if left <= 0:
            material.fail("not_used")
            continue
        limit = min(MATERIAL_CHARS, left)
        if len(material.content) > limit:
            material.content = material.content[:limit]
            material.note = "truncated"
        left -= len(material.content)
    return materials


# ---- reading in a child process ----

# forkserver: children are forked from a small server process that imported this module once
# (a child starts in milliseconds), never from the web server's own threads.
_CHILDREN = multiprocessing.get_context("forkserver")
_CHILDREN.set_forkserver_preload([__name__, "pypdf", "PIL.Image"])


@asynccontextmanager
async def extraction_slot(deadline: float) -> AsyncIterator[bool]:
    """Hold one of the container's EXTRACTIONS slots; False when ``deadline`` (monotonic) came
    before one was free."""
    SLOT_DIR.mkdir(mode=0o700, exist_ok=True)
    while True:
        for number in range(EXTRACTIONS):
            handle = open(SLOT_DIR / f"{number}.lock", "a")  # noqa: SIM115 — held across the yield
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                handle.close()
                continue
            try:
                yield True
            finally:
                handle.close()  # closing the only descriptor releases the lock
            return
        if time.monotonic() >= deadline:
            yield False
            return
        await asyncio.sleep(SLOT_POLL)


def _child(send: Any, target: Callable[..., Any], args: tuple[Any, ...], seconds: float) -> None:
    """In the child: cap memory and CPU, run, hand back the result (None when it failed)."""
    result = None
    try:
        resource.setrlimit(resource.RLIMIT_AS, (EXTRACT_MEMORY, EXTRACT_MEMORY))
        cpu = int(seconds) + 5
        resource.setrlimit(resource.RLIMIT_CPU, (cpu, cpu + 1))
        result = target(*args)
    except BaseException:  # noqa: BLE001 — MemoryError, a broken file: the parent sees None
        result = None
    try:
        send.send(result)
    finally:
        send.close()


async def isolated(target: Callable[..., Any], args: tuple[Any, ...], seconds: float) -> Any:
    """``target(*args)`` in a child process. None when it raised, ran out of memory, or did not
    answer within ``seconds``; the child is killed then, and also when the caller gives up."""
    receive, send = _CHILDREN.Pipe(duplex=False)
    child = _CHILDREN.Process(target=_child, args=(send, target, args, seconds), daemon=True)
    started = False
    try:
        child.start()
        started = True
        send.close()
        if seconds <= 0 or not await asyncio.to_thread(receive.poll, seconds):
            return None
        return await asyncio.to_thread(receive.recv)
    except (EOFError, OSError):
        return None
    finally:
        if started:
            if child.is_alive():
                child.kill()
            await asyncio.to_thread(child.join, 5)
        else:
            send.close()


# ---- links ----


class LinkRefused(Exception):
    """A link that may not or could not be fetched; ``note`` says why. ``unreached``: the site was
    never reached (its name did not resolve, no connection), so another try may work."""

    def __init__(self, note: Note, *, unreached: bool = False) -> None:
        super().__init__(note)
        self.note: Note = note
        self.unreached = unreached


def public_address(value: str) -> bool:
    """Only addresses on the public internet: no private, loopback, link-local, carrier-grade
    NAT, multicast, reserved or documentation ranges, and no IPv4 hidden in an IPv6 address."""
    try:
        address = ipaddress.ip_address(value.split("%", 1)[0])
    except ValueError:
        return False
    if isinstance(address, ipaddress.IPv6Address):
        embedded = address.ipv4_mapped or address.sixtofour or (address.teredo or (None, None))[1]
        if embedded is not None and not public_address(str(embedded)):
            return False
    return address.is_global and not address.is_multicast


def checked_url(value: str) -> tuple[str, str, int]:
    """(normalised url, host, port) for an http(s) link on a default port; LinkRefused else."""
    try:
        parts = urlsplit(value.strip())
        port = parts.port
    except ValueError as exc:
        raise LinkRefused("blocked") from exc
    scheme = parts.scheme.lower()
    host = (parts.hostname or "").rstrip(".").lower()
    if scheme not in ("http", "https") or not host or parts.username or parts.password:
        raise LinkRefused("blocked")
    default = 443 if scheme == "https" else 80
    if port not in (None, default):
        raise LinkRefused("blocked")
    if not host.isascii():
        try:
            host = host.encode("idna").decode("ascii")
        except UnicodeError as exc:
            raise LinkRefused("blocked") from exc
    netloc = f"[{host}]" if ":" in host else host
    return urlunsplit((scheme, netloc, parts.path or "/", parts.query, "")), host, default


async def resolve_public(host: str, port: int) -> str:
    """The first address of ``host`` when every address it resolves to is public."""
    try:
        ipaddress.ip_address(host.strip("[]"))
        addresses = [host.strip("[]")]
    except ValueError:
        try:
            infos = await asyncio.get_running_loop().getaddrinfo(
                host, port, type=socket.SOCK_STREAM
            )
        except socket.gaierror as exc:
            raise LinkRefused("fetch_failed", unreached=True) from exc
        except UnicodeError as exc:
            raise LinkRefused("fetch_failed") from exc
        addresses = list(dict.fromkeys(str(info[4][0]) for info in infos))
    if not addresses or not all(public_address(a) for a in addresses):
        raise LinkRefused("blocked")
    return addresses[0]


@dataclass
class Fetched:
    url: str
    content_type: str
    body: bytes
    location: str | None = None
    # The headers that say whether another site may show the page in a frame (給學生看的資料)
    frame_headers: dict[str, str] = field(default_factory=dict)


async def _get_pinned(client: httpx.AsyncClient, url: str, limit: int) -> Fetched:
    """One GET to the checked address of the url's host, without following redirects."""
    target, host, port = checked_url(url)
    address = await resolve_public(host, port)
    parts = urlsplit(target)
    literal = f"[{address}]" if ":" in address else address
    pinned = urlunsplit((parts.scheme, literal, parts.path, parts.query, ""))
    request = client.build_request(
        "GET",
        pinned,
        headers={
            "Host": parts.netloc,
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml,text/plain,application/pdf;q=0.9,*/*;q=0.5",
            "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
            "Accept-Encoding": "gzip, deflate",
        },
        extensions={"sni_hostname": host} if parts.scheme == "https" else {},
    )
    response = await client.send(request, stream=True)
    try:
        if response.status_code in (301, 302, 303, 307, 308):
            return Fetched(target, "", b"", response.headers.get("location") or "")
        if response.status_code >= 400:
            raise LinkRefused("fetch_failed")
        declared = int(response.headers.get("content-length") or 0)
        if declared > limit:
            raise LinkRefused("too_large")
        decoder = _decoder(response.headers.get("content-encoding", ""))
        body = bytearray()
        received = 0
        async for chunk in response.aiter_raw():
            received += len(chunk)
            if received > limit:
                raise LinkRefused("too_large")
            if decoder is None:
                body += chunk
            else:
                decoder.feed(chunk, body, limit)
            if len(body) > limit:
                raise LinkRefused("too_large")
        framing = {
            name: response.headers[name]
            for name in ("x-frame-options", "content-security-policy")
            if name in response.headers
        }
        return Fetched(
            target, response.headers.get("content-type", ""), bytes(body), frame_headers=framing
        )
    finally:
        await response.aclose()


def _decoder(encoding: str) -> _Inflater | None:
    """A decoder for a gzip/deflate body, None for an uncompressed one. The body is decoded here
    rather than by httpx so its decoded size can be capped as it is produced."""
    codings = [c.strip().lower() for c in encoding.split(",")]
    codings = [c for c in codings if c and c != "identity"]
    if not codings:
        return None
    if len(codings) > 1 or codings[0] not in ("gzip", "x-gzip", "deflate"):
        raise LinkRefused("unsupported")
    return _Inflater(raw_fallback=codings[0] == "deflate")


class _Inflater:
    """Inflates a gzip or zlib body (32 + MAX_WBITS reads either header). Some servers send
    "deflate" without the zlib header; for those, a body whose header does not read is read
    again as raw deflate (wbits -MAX_WBITS), under the same size cap."""

    def __init__(self, *, raw_fallback: bool) -> None:
        self.decoder: Any = zlib.decompressobj(32 + zlib.MAX_WBITS)
        self.raw_fallback = raw_fallback
        # What was fed before any output, to read again as raw deflate (at most the raw limit).
        self.fed = bytearray()

    def feed(self, chunk: bytes, body: bytearray, limit: int) -> None:
        if self.raw_fallback:
            self.fed += chunk
        try:
            _inflate(self.decoder, chunk, body, limit)
        except zlib.error as exc:
            if not self.raw_fallback or body:
                raise LinkRefused("fetch_failed") from exc
            self.raw_fallback = False
            self.decoder = zlib.decompressobj(-zlib.MAX_WBITS)
            fed, self.fed = bytes(self.fed), bytearray()
            try:
                _inflate(self.decoder, fed, body, limit)
            except zlib.error as again:
                raise LinkRefused("fetch_failed") from again
            return
        if body and self.raw_fallback:
            self.raw_fallback = False
            self.fed = bytearray()


def _inflate(decoder: Any, chunk: bytes, body: bytearray, limit: int) -> None:
    """Decode ``chunk`` onto ``body`` never producing more than one byte past ``limit``, so a
    small compressed body that would expand to gigabytes is stopped before it is held."""
    data = chunk
    while data and not decoder.eof:
        body += decoder.decompress(data, limit + 1 - len(body))
        if len(body) > limit:
            raise LinkRefused("too_large")
        data = decoder.unconsumed_tail


async def fetch(url: str, limit: int = LINK_BYTES, *, follow: bool = True) -> Fetched:
    """GET a public page, checking the address again at every redirect."""
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(LINK_TIMEOUT, connect=5), follow_redirects=False
        ) as client:
            current = url
            for _ in range(LINK_REDIRECTS + 1):
                fetched = await asyncio.wait_for(_get_pinned(client, current, limit), LINK_TIMEOUT)
                if fetched.location is None:
                    return fetched
                if not fetched.location:
                    raise LinkRefused("fetch_failed")
                current = urljoin(fetched.url, fetched.location)
                if not follow:
                    return Fetched(current, "", b"", current)
    except LinkRefused:
        raise
    except (TimeoutError, httpx.TimeoutException) as exc:
        raise LinkRefused("timeout") from exc
    except httpx.ConnectError as exc:
        raise LinkRefused("fetch_failed", unreached=True) from exc
    except (httpx.HTTPError, OSError, ValueError) as exc:
        raise LinkRefused("fetch_failed") from exc
    raise LinkRefused("fetch_failed")


class _PageText(HTMLParser):
    """Title, description and the readable text of a page, skipping scripts and site chrome."""

    SKIP = frozenset(
        {
            "script",
            "style",
            "noscript",
            "svg",
            "nav",
            "header",
            "footer",
            "aside",
            "form",
            "iframe",
            "template",
            "button",
            "select",
            "figure",
        }  # fmt: skip
    )
    BLOCK = frozenset(
        {
            "p",
            "div",
            "br",
            "li",
            "h1",
            "h2",
            "h3",
            "h4",
            "h5",
            "h6",
            "blockquote",
            "pre",
            "tr",
            "section",
            "article",
            "main",
            "figcaption",
            "dd",
            "dt",
        }  # fmt: skip
    )

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.meta: dict[str, str] = {}
        self.title = ""
        self._in_title = False
        self._skip = 0
        self._chunks: list[str] = []
        self._article: list[str] | None = None
        self._article_depth = 0
        self.article_text = ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "meta":
            values = {k.lower(): (v or "") for k, v in attrs}
            key = (values.get("property") or values.get("name") or "").lower()
            if key and values.get("content"):
                self.meta.setdefault(key, values["content"])
            return
        if tag == "title":
            self._in_title = True
        if tag in self.SKIP:
            self._skip += 1
        if tag in ("article", "main"):
            if self._article is None:
                self._article = []
            self._article_depth += 1
        if tag in self.BLOCK:
            self._add("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag == "title":
            self._in_title = False
        if tag in self.SKIP and self._skip:
            self._skip -= 1
        if tag in self.BLOCK:
            self._add("\n")
        if tag in ("article", "main") and self._article_depth:
            self._article_depth -= 1
            if not self._article_depth and self._article is not None:
                text = _clean("".join(self._article))
                if len(text) > len(self.article_text):
                    self.article_text = text
                self._article = None

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self.title += data
            return
        if not self._skip:
            self._add(data)

    def _add(self, text: str) -> None:
        self._chunks.append(text)
        if self._article is not None and self._article_depth:
            self._article.append(text)

    def text(self) -> str:
        body = _clean("".join(self._chunks))
        # Short lines in the body are mostly menus and buttons; keep paragraphs.
        if len(self.article_text) >= 200:
            return self.article_text
        lines = [line for line in body.splitlines() if len(line) >= 12 or not line]
        return _clean("\n".join(lines))


# Names Python decodes but no browser reads a page with: some raise whatever the errors argument,
# some give characters that cannot be sent on, some take very long on a large page.
_NOT_PAGE_CHARSETS = frozenset(
    {"idna", "punycode", "undefined", "utf-7", "unicode-escape", "raw-unicode-escape"}
)


def _html_text(fetched: Fetched) -> str:
    """The page's HTML in the charset it declares, or UTF-8 when that is not one."""
    try:
        name = codecs.lookup(_charset(fetched.content_type, fetched.body)).name
        if name.replace("_", "-") not in _NOT_PAGE_CHARSETS:
            return fetched.body.decode(name, errors="replace")
    except (LookupError, UnicodeError):
        pass
    return fetched.body.decode("utf-8", errors="replace")


def _charset(content_type: str, body: bytes) -> str:
    match = re.search(r"charset=([\w-]+)", content_type, re.I) or re.search(
        rb"<meta[^>]+charset=[\"']?([\w-]+)", body[:4096], re.I
    )
    if match:
        value = match[1]
        return value.decode("ascii", "ignore") if isinstance(value, bytes) else value
    return "utf-8"


def html_material(material: Material, fetched: Fetched) -> Material:
    page = _PageText()
    page.feed(_html_text(fetched))
    page.close()
    title = _clean(page.meta.get("og:title") or page.title)
    description = _clean(page.meta.get("og:description") or page.meta.get("description") or "")
    text = page.text()
    parts = [p for p in (title, description if description not in text else "", text) if p]
    content = _clean("\n\n".join(parts))
    material.name = title[:120] or material.name
    if not content:
        return material.fail("empty")
    material.content = content
    return material


YOUTUBE_HOSTS = frozenset({"youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"})
_SHORT_DESCRIPTION = re.compile(r'"shortDescription":"((?:[^"\\]|\\.)*)"')


def youtube_id(url: str) -> str | None:
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    if host not in YOUTUBE_HOSTS:
        return None
    if host == "youtu.be":
        return parts.path.strip("/").split("/")[0] or None
    if parts.path.startswith(("/shorts/", "/live/", "/embed/")):
        return parts.path.split("/")[2] or None
    return dict(parse_qsl(parts.query)).get("v")


async def youtube_material(material: Material, video: str) -> Material:
    """Title and channel from oEmbed, the description from the watch page; captions are not read."""
    watch = f"https://www.youtube.com/watch?v={quote(video)}"
    title, channel, description = "", "", ""
    try:
        embed = await fetch(
            "https://www.youtube.com/oembed?" + urlencode({"url": watch, "format": "json"}),
            200_000,
        )
        info = json.loads(embed.body.decode("utf-8", errors="replace"))
        title, channel = str(info.get("title") or ""), str(info.get("author_name") or "")
    except (LinkRefused, ValueError, AttributeError):
        pass
    try:
        page = await fetch(watch, LINK_BYTES)
        html = page.body.decode("utf-8", errors="replace")
        found = _SHORT_DESCRIPTION.search(html)
        if found:
            description = json.loads(f'"{found[1]}"')
        if not title:
            title = html_material(Material(kind="url", index=0, name=""), page).name
    except (LinkRefused, ValueError):
        pass
    if not title and not description:
        return material.fail("fetch_failed")
    material.name = title[:120] or material.name
    lines = [
        f"YouTube 影片：{title}" if title else "YouTube 影片",
        f"頻道：{channel}" if channel else "",
    ]
    material.content = _clean("\n".join([*lines, "", description]))
    return material


async def read_link(index: int, url: str) -> Material:
    material = Material(kind="url", index=index, name=url.strip()[:200], url=url.strip())
    try:
        checked_url(url)
        video = youtube_id(url)
        if video:
            return await youtube_material(material, video)
        fetched = await fetch(
            url, FILE_LIMIT if url.lower().split("?")[0].endswith(".pdf") else LINK_BYTES
        )
    except LinkRefused as refused:
        return material.fail(refused.note)
    kind = fetched.content_type.split(";")[0].strip().lower()
    if kind in ("text/html", "application/xhtml+xml") or (
        not kind and b"<html" in fetched.body[:2048].lower()
    ):
        return html_material(material, fetched)
    if kind == "application/pdf":
        # The link's own deadline (read_materials' wait_for) bounds the wait for a slot.
        async with extraction_slot(float("inf")):
            read: tuple[str, Note | None] | None = await isolated(
                pdf_text, (fetched.body,), EXTRACT_SECONDS
            )
        text, note = read or ("", "unreadable")
        if not text:
            return material.fail(note or "empty")
        # Past PDF_PAGES the rest is not read; bound() keeps the note even when the text is short.
        material.content, material.note = text, note
        return material
    if kind.startswith("text/"):
        material.content = _clean(decode_text(fetched.body))
        return material if material.content else material.fail("empty")
    return material.fail("unsupported")


GROUNDING_REDIRECT_HOSTS = frozenset({"vertexaisearch.cloud.google.com"})


async def original_url(url: str) -> str:
    """Gemini cites its pages through Google's redirect links; the report's own address is where
    that link points. Anything else, or a redirect that cannot be read, stays as it is."""
    if (urlsplit(url).hostname or "").lower() not in GROUNDING_REDIRECT_HOSTS:
        return url
    try:
        fetched = await fetch(url, 200_000, follow=False)
    except LinkRefused:
        return url
    return fetched.location or url


async def original_urls(urls: list[str], seconds: float | None = None) -> list[str]:
    """``original_url`` of every link at once, all within one deadline (REDIRECT_SECONDS): a
    redirect that is slow, or fails, keeps its link as it is rather than holding up the draft."""
    if not urls:
        return []
    tasks = [asyncio.ensure_future(original_url(url)) for url in urls]
    try:
        await asyncio.wait(tasks, timeout=REDIRECT_SECONDS if seconds is None else seconds)
    finally:
        # Also when the caller is cancelled or times out: no lookup outlives this call.
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
    resolved: list[str] = []
    for url, task in zip(urls, tasks, strict=True):
        ok = not task.cancelled() and task.exception() is None
        resolved.append(task.result() if ok else url)
    return resolved


_TRACKING = re.compile(r"^(utm_|fbclid$|gclid$|ref$|ref_src$|output$|from$)")
_HOST_PREFIXES = ("www.", "edition.", "m.", "amp.", "mobile.")


def same_page_key(url: str) -> str:
    """Two links to one report compare equal: www./edition./m. hosts, tracking parameters,
    fragments and a trailing slash are ignored."""
    parts = urlsplit(url.strip())
    host = (parts.hostname or "").lower()
    for prefix in _HOST_PREFIXES:
        if host.startswith(prefix):
            host = host[len(prefix) :]
    query = urlencode(sorted((k, v) for k, v in parse_qsl(parts.query) if not _TRACKING.match(k)))
    path = re.sub(r"/(amp|index\.html?)?$", "", parts.path) or "/"
    return f"{host}{path}?{query}" if query else f"{host}{path}"


OUTLETS: dict[str, str] = {
    "twreporter.org": "報導者",
    "pts.org.tw": "公視新聞",
    "cna.com.tw": "中央社",
    "cw.com.tw": "天下雜誌",
    "theinitium.com": "端傳媒",
    "bbc.com": "BBC",
    "bbc.co.uk": "BBC",
    "cnn.com": "CNN",
    "nytimes.com": "紐約時報",
    "reuters.com": "Reuters",
    "apnews.com": "AP",
    "theguardian.com": "The Guardian",
    "storm.mg": "風傳媒",
    "udn.com": "聯合新聞網",
    "ltn.com.tw": "自由時報",
    "chinatimes.com": "中時新聞網",
    "rti.org.tw": "中央廣播電臺",
    "dw.com": "DW",
    "nhk.or.jp": "NHK",
}


# The Chinese names above, for a reader of Simplified Chinese and for one who reads no Chinese: the
# outlet's own name for itself. One whose own name is not certain is left out, and goes by its site.
OUTLETS_HANS: dict[str, str] = {
    "twreporter.org": "报导者",
    "pts.org.tw": "公视新闻",
    "cw.com.tw": "天下杂志",
    "theinitium.com": "端传媒",
    "nytimes.com": "纽约时报",
    "storm.mg": "风传媒",
    "udn.com": "联合新闻网",
    "ltn.com.tw": "自由时报",
    "chinatimes.com": "中时新闻网",
    "rti.org.tw": "中央广播电台",
}
OUTLETS_LATIN: dict[str, str] = {
    "twreporter.org": "The Reporter",
    "pts.org.tw": "PTS",
    "cna.com.tw": "Central News Agency",
    "cw.com.tw": "CommonWealth Magazine",
    "theinitium.com": "Initium Media",
    "nytimes.com": "The New York Times",
    "ltn.com.tw": "Liberty Times Net",
    "chinatimes.com": "China Times",
    "rti.org.tw": "Radio Taiwan International",
}


def _outlet_in(domain: str, name: str, locale: str) -> str:
    if locale == "zh-Hans":
        return OUTLETS_HANS.get(domain, name)
    if locale.startswith("zh") or name.isascii():
        return name
    return OUTLETS_LATIN.get(domain, domain)


def outlet_names(url: str) -> frozenset[str]:
    """Every name the page's outlet goes by here, for telling a title that is only that name."""
    return frozenset(outlet(url, locale) for locale in ("zh-Hant", "zh-Hans", "en"))


def outlet(url: str, locale: str = "zh-Hant") -> str:
    """The outlet's name for a reader of ``locale``; the site when it is not one listed above."""
    host = (urlsplit(url).hostname or "").lower()
    for domain, name in OUTLETS.items():
        if host == domain or host.endswith("." + domain):
            return _outlet_in(domain, name, locale)
    for prefix in _HOST_PREFIXES:
        if host.startswith(prefix):
            return host[len(prefix) :]
    return host


# ---- the request ----


async def _file_bytes(upload: UploadFile) -> bytes:
    data = await upload.read(FILE_LIMIT + 1)
    if len(data) > FILE_LIMIT:
        raise DomainError("AI_DRAFT_FILE_TOO_LARGE", 413)
    return data


async def read_materials(
    texts: list[str], urls: list[str], files: list[UploadFile]
) -> list[Material]:
    """Everything the teacher added, read and bounded: files, then pasted texts, then links.
    A material that cannot be read stays in the list with ok=False and a note."""
    texts = [t for t in texts if t.strip()]
    urls = [u for u in urls if u.strip()]
    if not (texts or urls or files):
        raise DomainError("AI_DRAFT_MATERIALS_REQUIRED", 422)
    if len(texts) > MAX_TEXTS or len(urls) > MAX_URLS:
        raise DomainError("AI_DRAFT_TOO_MANY", 422)
    check_files([(f.filename or "", f.size or 0) for f in files])
    uploads: list[tuple[int, str, bytes]] = []
    total = 0
    for index, upload in enumerate(files):
        data = await _file_bytes(upload)
        total += len(data)
        if total > TOTAL_FILE_LIMIT:
            raise DomainError("AI_DRAFT_FILE_TOO_LARGE", 413)
        uploads.append((index, upload.filename or "", data))
    deadline = time.monotonic() + READ_SECONDS

    async def one_file(index: int, name: str, data: bytes) -> Material:
        material: Material | None = None
        async with extraction_slot(deadline) as free:
            if free:
                seconds = min(EXTRACT_SECONDS, deadline - time.monotonic())
                material = await isolated(read_file, (index, name, data), seconds)
        if material is None:
            return Material(kind="file", index=index, name=name or f"file-{index + 1}").fail(
                "unreadable"
            )
        return material

    async def one_link(index: int, url: str) -> Material:
        try:
            return await asyncio.wait_for(read_link(index, url), deadline - time.monotonic())
        except TimeoutError:
            return Material(kind="url", index=index, name=url.strip()[:200], url=url.strip()).fail(
                "timeout"
            )

    texts_read: list[Material] = []
    for index, text in enumerate(texts):
        material = read_text(index, text[:TEXT_INPUT_LIMIT])
        if len(text) > TEXT_INPUT_LIMIT and material.ok:
            material.note = "truncated"
        texts_read.append(material)
    # Files and links side by side: each file in its own child process, in one of the container's
    # EXTRACTIONS slots.
    read = await asyncio.gather(
        *(one_file(*upload) for upload in uploads),
        *(one_link(index, url) for index, url in enumerate(urls)),
    )
    return bound([*read[: len(uploads)], *texts_read, *read[len(uploads) :]])
