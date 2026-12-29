"""AI 出題's materials: text out of each file type, bounded sizes, and links that cannot reach the
server's own network (SSRF), including through a redirect."""

import asyncio
import base64
import gzip
import io
import time
import tracemalloc
import zipfile
import zlib

import httpx
import pytest

from app.modules.course_management import draft_materials as dm
from app.modules.course_management.draft_materials import LinkRefused, Material


async def streamed(body: bytes, size: int = 16 * 1024):
    """A response body that arrives in pieces, as it does from a real server (a body given to
    httpx.Response whole is read ahead of the fetch code)."""
    for start in range(0, len(body), size):
        yield body[start : start + size]


def minimal_pdf(lines: list[str], pages: int = 1) -> bytes:
    """A PDF whose every page carries the same text layer (Helvetica, ASCII), or none when lines
    is empty."""
    text = "".join(
        f"BT /F1 18 Tf 72 {720 - 30 * i} Td ({line}) Tj ET\n" for i, line in enumerate(lines)
    )
    kids = b" ".join(b"%d 0 R" % (5 + n) for n in range(pages))
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [%s] /Count %d >>" % (kids, pages),
        b"<< /Length %d >>\nstream\n%s\nendstream" % (len(text), text.encode()),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        *[
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 3 0 R "
            b"/Resources << /Font << /F1 4 0 R >> >> >>"
        ]
        * pages,
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += b"%d 0 obj\n%s\nendobj\n" % (number, body)
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    out += b"".join(b"%010d 00000 n \n" % offset for offset in offsets)
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (
        len(objects) + 1,
        xref,
    )
    return bytes(out)


def office(parts: dict[str, str]) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        for name, xml in parts.items():
            archive.writestr(name, xml)
    return out.getvalue()


W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'


def docx(paragraphs: list[list[str]]) -> bytes:
    body = "".join(
        "<w:p>" + "".join(f"<w:r><w:t>{run}</w:t></w:r>" for run in runs) + "</w:p>"
        for runs in paragraphs
    )
    return office({"word/document.xml": f"<w:document {W}><w:body>{body}</w:body></w:document>"})


def slide(lines: list[str]) -> str:
    paragraphs = "".join(f"<a:p><a:r><a:t>{line}</a:t></a:r></a:p>" for line in lines)
    return f"<p:sld xmlns:p='p' {A}><p:txBody>{paragraphs}</p:txBody></p:sld>"


# ---- files ----


def test_pdf_text_is_read_page_by_page():
    material = dm.read_file(0, "lesson.pdf", minimal_pdf(["Organ donation: opt-in or opt-out?"]))
    assert material.ok and "opt-in or opt-out" in material.content
    assert material.name == "lesson.pdf"


def test_a_pdf_without_a_text_layer_is_noted_as_a_scan():
    material = dm.read_file(0, "scan.pdf", minimal_pdf([]))
    assert (material.ok, material.note) == (False, "scanned")


def test_a_broken_pdf_is_unreadable():
    assert dm.read_file(0, "broken.pdf", b"%PDF-1.4 nothing").note in ("unreadable", "scanned")


def test_word_paragraphs_keep_their_runs_together():
    material = dm.read_file(0, "講義.docx", docx([["器官捐贈", "應該預設同意嗎？"], ["第二段"]]))
    assert material.ok
    assert material.content == "器官捐贈應該預設同意嗎？\n第二段"


def test_slides_are_read_in_order_with_their_notes():
    data = office(
        {
            "ppt/slides/slide10.xml": slide(["最後一頁"]),
            "ppt/slides/slide2.xml": slide(["自駕車的五個等級"]),
            "ppt/notesSlides/notesSlide2.xml": slide(["老師備註：從工程師角度"]),
            "ppt/slides/slide1.xml": slide(["封面"]),
        }
    )
    material = dm.read_file(0, "自駕車.pptx", data)
    assert material.ok
    content = material.content
    assert content.index("封面") < content.index("五個等級") < content.index("從工程師角度")
    assert content.index("從工程師角度") < content.index("最後一頁")
    assert "（第 2 頁備註）" in content


def test_an_office_file_that_is_not_a_zip_is_unreadable():
    assert dm.read_file(0, "x.docx", b"not a zip").note == "unreadable"
    assert dm.read_file(0, "x.pptx", b"not a zip").note == "unreadable"


@pytest.mark.parametrize(
    ("data", "expected"),
    [
        ("在台灣，".encode() + "零撲殺".encode(), "在台灣，零撲殺"),
        ("﻿零撲殺".encode(), "零撲殺"),
        ("零撲殺之後".encode("cp950"), "零撲殺之後"),
        ("零扑杀之后".encode("gb18030"), "零扑杀之后"),
        ("零撲殺".encode("utf-16"), "零撲殺"),
    ],
)
def test_text_files_in_the_encodings_teachers_use(data, expected):
    material = dm.read_file(0, "notes.txt", data)
    assert material.ok and material.content == expected


def test_markdown_is_read_as_text():
    assert dm.read_file(0, "題材.md", "# 標題\n\n內容".encode()).content == "# 標題\n\n內容"


def test_pictures_are_shrunk_to_a_jpeg():
    from PIL import Image

    png = io.BytesIO()
    Image.new("RGBA", (400, 2400), (0, 0, 0, 0)).save(png, format="PNG")
    material = dm.read_file(0, "poster.PNG", png.getvalue())
    assert material.ok and material.image is not None and material.content == ""
    picture = Image.open(io.BytesIO(base64.b64decode(material.image["data"])))
    assert picture.format == "JPEG" and picture.size == (267, 1600)
    assert dm.read_file(0, "fake.jpg", b"not an image").note == "unreadable"


def test_a_pdf_stream_that_inflates_past_the_limit_is_unreadable(monkeypatch):
    import pypdf
    from pypdf.errors import LimitReachedError

    class Page:
        def extract_text(self):
            raise LimitReachedError("stream inflates past the limit")

    class Reader:
        is_encrypted = False
        pages = [Page()]

        def __init__(self, stream):
            pass

    monkeypatch.setattr(pypdf, "PdfReader", Reader)
    assert dm.pdf_text(b"%PDF-1.4") == ("", "unreadable")


def _pdf_with(content: bytes, *, flate: bool = False, to_unicode: bytes | None = None) -> bytes:
    """A one-page PDF with this content stream, written by pypdf itself. With ``to_unicode`` its
    font is a composite one whose codes mean something only through that CMap."""
    from pypdf import PdfWriter
    from pypdf.generic import (
        ArrayObject,
        DictionaryObject,
        EncodedStreamObject,
        NameObject,
        StreamObject,
    )

    writer = PdfWriter()
    page = writer.add_blank_page(width=612, height=792)
    if flate:
        stream: StreamObject = EncodedStreamObject()
        stream[NameObject("/Filter")] = NameObject("/FlateDecode")
        stream._data = zlib.compress(content)
    else:
        stream = StreamObject()
        stream._data = content
    names = {"/Type": "/Font", "/Subtype": "/Type1", "/BaseFont": "/Helvetica"}
    if to_unicode is not None:
        names = {"/Type": "/Font", "/Subtype": "/Type0", "/BaseFont": "/Song"}
        names["/Encoding"] = "/Identity-H"
    font = DictionaryObject({NameObject(k): NameObject(v) for k, v in names.items()})
    if to_unicode is not None:
        cmap = StreamObject()
        cmap._data = to_unicode
        inner = {"/Type": "/Font", "/Subtype": "/CIDFontType2", "/BaseFont": "/Song"}
        descendant = DictionaryObject({NameObject(k): NameObject(v) for k, v in inner.items()})
        font[NameObject("/ToUnicode")] = writer._add_object(cmap)
        font[NameObject("/DescendantFonts")] = ArrayObject([writer._add_object(descendant)])
    fonts = DictionaryObject({NameObject("/F1"): writer._add_object(font)})
    page[NameObject("/Resources")] = DictionaryObject({NameObject("/Font"): fonts})
    page[NameObject("/Contents")] = writer._add_object(stream)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def test_a_small_pdf_that_really_inflates_too_far_is_unreadable():
    # pypdf's own limit, not a stand-in for it: an upgrade that raised or dropped it fails here.
    text = b"BT /F1 9 Tf 72 700 Td (hidden) Tj ET"
    assert dm.pdf_text(_pdf_with(text, flate=True)) == ("hidden", None)
    bomb = _pdf_with(b" " * (80 * 1024 * 1024) + text, flate=True)
    assert len(bomb) < 200 * 1024
    assert dm.pdf_text(bomb) == ("", "unreadable")


def test_chinese_pdf_text_is_read_through_the_fonts_cmap():
    title = "電車難題：該不該扳動轉轍器？"
    pairs = "\n".join(f"<{n:04X}> <{ord(c):04X}>" for n, c in enumerate(title, start=1))
    cmap = (
        "begincmap\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n"
        f"{len(title)} beginbfchar\n{pairs}\nendbfchar\nendcmap"
    )
    codes = "".join(f"{n:04X}" for n in range(1, len(title) + 1))
    content = f"BT /F1 18 Tf 72 700 Td <{codes}> Tj ET".encode()
    assert dm.pdf_text(_pdf_with(content, to_unicode=cmap.encode())) == (title, None)


@pytest.mark.parametrize("algorithm", ["RC4-128", "AES-256"])
def test_only_a_pdf_that_needs_a_password_is_refused_as_encrypted(algorithm):
    from pypdf import PdfWriter

    def locked(password: str) -> bytes:
        writer = PdfWriter(clone_from=io.BytesIO(minimal_pdf(["Page one"])))
        writer.encrypt(password, "owner", algorithm=algorithm)
        out = io.BytesIO()
        writer.write(out)
        return out.getvalue()

    # Printing or copying locked, but it opens without a password.
    assert dm.pdf_text(locked("")) == ("Page one", None)
    assert dm.pdf_text(locked("secret")) == ("", "encrypted")


def test_a_deck_of_many_tiny_slides_opens_the_archive_once_and_stops(monkeypatch):
    deck = office({f"ppt/slides/slide{n}.xml": slide([f"第{n}張"]) for n in range(1, 41)})
    opened = []
    real = zipfile.ZipFile

    def counted(*args, **kwargs):
        opened.append(1)
        return real(*args, **kwargs)

    monkeypatch.setattr(dm.zipfile, "ZipFile", counted)
    monkeypatch.setattr(dm, "PPTX_SLIDES", 30)
    text, note = dm.pptx_text(deck)
    # The slides past the limit are not read, and the teacher is told so.
    assert note == "truncated" and len(opened) == 1
    assert "第30張" in text and "第31張" not in text


def test_a_picture_with_too_many_pixels_is_refused_before_decoding(monkeypatch):
    from PIL import Image, ImageFile

    png = io.BytesIO()
    Image.new("L", (200, 200)).save(png, format="PNG")
    monkeypatch.setattr(dm, "IMAGE_PIXELS", 200 * 200 - 1)
    monkeypatch.setattr(ImageFile.ImageFile, "load", lambda self: pytest.fail("decoded"))
    assert dm.read_file(0, "huge.png", png.getvalue()).note == "unreadable"


def test_a_large_jpeg_is_decoded_already_shrunk():
    from PIL import Image

    jpeg = io.BytesIO()
    Image.new("RGB", (8000, 2000), (40, 80, 120)).save(jpeg, format="JPEG")
    decoded = []
    real = Image.Image.load

    def watched(self):
        decoded.append(self.size)
        return real(self)

    import unittest.mock

    with unittest.mock.patch.object(Image.Image, "load", watched):
        material = dm.read_file(0, "photo.jpg", jpeg.getvalue())
    assert material.ok
    picture = Image.open(io.BytesIO(base64.b64decode(material.image["data"])))
    assert picture.size == (1600, 400)
    # draft: the decoder never builds the 16-megapixel picture, only a quarter of each side.
    assert decoded and max(w * h for w, h in decoded) <= 2000 * 500


def test_a_jpeg_may_be_larger_than_a_png_because_it_is_decoded_shrunk():
    from PIL import Image

    jpeg, png = io.BytesIO(), io.BytesIO()
    Image.new("RGB", (5000, 4000)).save(jpeg, format="JPEG")
    Image.new("L", (5000, 4000)).save(png, format="PNG")
    assert 5000 * 4000 > dm.IMAGE_PIXELS and 5000 * 4000 <= dm.JPEG_PIXELS
    assert dm.read_file(0, "photo.jpg", jpeg.getvalue()).ok
    assert dm.read_file(0, "scan.png", png.getvalue()).note == "unreadable"


def test_transparency_is_laid_on_white_after_shrinking():
    from PIL import Image

    png = io.BytesIO()
    picture = Image.new("P", (3200, 400), 0)
    picture.putpalette([255, 0, 0] * 256)
    picture.save(png, format="PNG", transparency=0)
    material = dm.read_file(0, "logo.png", png.getvalue())
    shrunk = Image.open(io.BytesIO(base64.b64decode(material.image["data"])))
    assert shrunk.size == (1600, 200) and shrunk.mode == "RGB"
    assert all(channel > 245 for channel in shrunk.getpixel((800, 100)))


def test_extraction_slots_are_shared_and_the_wait_ends_at_the_deadline(tmp_path, monkeypatch):
    monkeypatch.setattr(dm, "SLOT_DIR", tmp_path)
    monkeypatch.setattr(dm, "EXTRACTIONS", 2)
    monkeypatch.setattr(dm, "SLOT_POLL", 0.01)

    async def run():
        holding = asyncio.Event()
        release = asyncio.Event()

        async def hold():
            async with dm.extraction_slot(time.monotonic() + 5) as free:
                assert free
                holding.set()
                await release.wait()

        holders = [asyncio.create_task(hold()) for _ in range(dm.EXTRACTIONS)]
        while sum(1 for _ in tmp_path.iterdir()) < dm.EXTRACTIONS or not holding.is_set():
            await asyncio.sleep(0.01)
        await asyncio.sleep(0.05)
        # Every slot is taken (by another request, or another web worker): the third waits
        # until its deadline and is told no slot was free.
        started = time.monotonic()
        async with dm.extraction_slot(time.monotonic() + 0.2) as free:
            assert free is False
        assert 0.15 <= time.monotonic() - started < 2
        # A slot that is given back is taken by the next one waiting.
        waiting = asyncio.create_task(_takes_a_slot())
        await asyncio.sleep(0.05)
        assert not waiting.done()
        release.set()
        await asyncio.gather(*holders)
        assert await asyncio.wait_for(waiting, 2) is True

    asyncio.run(run())


async def _takes_a_slot() -> bool:
    async with dm.extraction_slot(time.monotonic() + 5) as free:
        return free


def test_a_slot_held_by_another_process_counts(tmp_path, monkeypatch):
    import fcntl

    monkeypatch.setattr(dm, "SLOT_DIR", tmp_path)
    monkeypatch.setattr(dm, "EXTRACTIONS", 1)
    # flock is per open file, so another descriptor stands in for another worker process.
    with open(tmp_path / "0.lock", "a") as other:
        fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)

        async def try_once():
            async with dm.extraction_slot(time.monotonic()) as free:
                return free

        assert asyncio.run(try_once()) is False
    assert asyncio.run(_takes_a_slot()) is True


# Module level, so a child process can import them by name.
def _pid_then_sleep(path: str) -> None:
    import os
    import time
    from pathlib import Path

    Path(path).write_text(str(os.getpid()))
    time.sleep(60)


def _slow_read(index: int, name: str, data: bytes) -> Material:
    import time

    time.sleep(60)
    return Material(kind="file", index=index, name=name, content="讀得到")


def _gone(pid: int) -> bool:
    import os

    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    return False


def _child_pid(path) -> int:
    import time

    for _ in range(100):
        if path.exists() and path.read_text():
            return int(path.read_text())
        time.sleep(0.05)
    raise AssertionError("the child never started")


def test_reading_in_a_child_process_returns_what_it_read():
    material = asyncio.run(dm.isolated(dm.read_file, (0, "a.pdf", minimal_pdf(["Page one"])), 20))
    assert material.ok and "Page one" in material.content


def test_an_extraction_that_overruns_is_killed(tmp_path):
    import time

    started = time.monotonic()
    path = tmp_path / "pid"
    assert asyncio.run(dm.isolated(_pid_then_sleep, (str(path),), 1.0)) is None
    assert time.monotonic() - started < 10
    assert _gone(_child_pid(path))


def test_an_extraction_the_request_gave_up_on_is_killed(tmp_path):
    path = tmp_path / "pid"

    async def give_up():
        await asyncio.wait_for(dm.isolated(_pid_then_sleep, (str(path),), 60), 1.0)

    with pytest.raises(TimeoutError):
        asyncio.run(give_up())
    assert _gone(_child_pid(path))


def test_an_extraction_cannot_take_more_than_its_memory():
    assert asyncio.run(dm.isolated(bytearray, (dm.EXTRACT_MEMORY + 1,), 20)) is None


def test_a_file_that_takes_too_long_to_read_is_unreadable(monkeypatch):
    import time

    from fastapi import UploadFile

    monkeypatch.setattr(dm, "read_file", _slow_read)
    monkeypatch.setattr(dm, "EXTRACT_SECONDS", 1.0)
    upload = UploadFile(io.BytesIO(b"%PDF-1.4"), filename="slow.pdf", size=8)
    started = time.monotonic()
    [material] = asyncio.run(dm.read_materials([], [], [upload]))
    assert (material.name, material.ok, material.note) == ("slow.pdf", False, "unreadable")
    assert time.monotonic() - started < 10


def test_only_known_extensions_are_accepted():
    for name in ("a.pdf", "b.DOCX", "c.pptx", "d.txt", "e.md", "f.jpeg", "g.png", "h.webp"):
        assert dm.file_kind(name) is not None, name
    for name in ("a.doc", "b.ppt", "c.exe", "noextension", "d.pdf.zip"):
        assert dm.file_kind(name) is None, name


def test_each_material_and_all_of_them_are_cut_and_noted():
    long = Material(kind="text", index=0, name="長", content="字" * (dm.MATERIAL_CHARS + 50))
    rest = [
        Material(kind="text", index=i, name=str(i), content="字" * dm.MATERIAL_CHARS)
        for i in range(1, 5)
    ]
    out = dm.bound([long, *rest])
    assert len(out[0].content) == dm.MATERIAL_CHARS and out[0].note == "truncated"
    assert sum(len(m.content) for m in out) == dm.TOTAL_CHARS
    assert out[-1].ok is False and out[-1].note == "not_used"


def test_pictures_past_the_limit_are_left_out():
    pictures = [
        Material(
            kind="file", index=i, name=f"{i}.png", image={"mime_type": "image/jpeg", "data": ""}
        )
        for i in range(dm.MAX_IMAGES + 1)
    ]
    out = dm.bound(pictures)
    assert [m.ok for m in out] == [True] * dm.MAX_IMAGES + [False]
    assert out[-1].note == "too_many_images"


def test_a_pasted_text_is_named_by_its_first_line():
    material = dm.read_text(
        0, "  某國中近三成心得作業句型相似，學生坦承先用 AI 生成再修改。\n第二行"
    )
    assert material.name == "某國中近三成心得作業句型相似，學生坦承先用 AI 生成再修改。"[:40]


# ---- links: SSRF ----


@pytest.mark.parametrize(
    "address",
    [
        "127.0.0.1",
        "10.1.2.3",
        "172.16.0.1",
        "192.168.1.1",
        "169.254.169.254",  # cloud metadata
        "100.64.0.1",  # carrier-grade NAT
        "0.0.0.0",
        "224.0.0.1",
        "::1",
        "fe80::1",
        "fc00::1",
        "::ffff:127.0.0.1",
        "::ffff:10.0.0.1",
        "2002:7f00:1::",  # 6to4 around 127.0.0.1
        "not an address",
    ],
)
def test_private_and_special_addresses_are_not_public(address):
    assert dm.public_address(address) is False


@pytest.mark.parametrize("address", ["8.8.8.8", "1.1.1.1", "2001:4860:4860::8888"])
def test_public_addresses_are(address):
    assert dm.public_address(address) is True


@pytest.mark.parametrize(
    "url",
    [
        "ftp://example.org/file",
        "file:///etc/passwd",
        "javascript:alert(1)",
        "https://user:pass@example.org/",
        "https://example.org:8443/",
        "http://example.org:22/",
        "https:///nohost",
        "not a url",
    ],
)
def test_only_http_links_on_default_ports(url):
    with pytest.raises(LinkRefused) as refused:
        dm.checked_url(url)
    assert refused.value.note == "blocked"


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1/admin",
        "http://localhost/",
        "http://[::1]/",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.5/",
    ],
)
def test_links_to_the_servers_own_network_are_blocked(url):
    material = asyncio.run(dm.read_link(0, url))
    assert (material.ok, material.note) == (False, "blocked")
    assert material.url == url


def test_a_redirect_into_the_private_network_is_blocked(monkeypatch):
    real = dm._get_pinned

    async def redirecting(client, url, limit):
        if url.startswith("https://news.example.org/"):
            return dm.Fetched(url, "", b"", "http://10.0.0.1/admin")
        return await real(client, url, limit)

    monkeypatch.setattr(dm, "_get_pinned", redirecting)
    material = asyncio.run(dm.read_link(0, "https://news.example.org/story"))
    assert (material.ok, material.note) == (False, "blocked")


def test_the_request_goes_to_the_checked_address_not_a_second_lookup(monkeypatch):
    seen: list[httpx.Request] = []

    def handler(request):
        seen.append(request)
        html = "<html><head><title>報導標題</title></head><body><nav>選單選單</nav>"
        html += (
            "<article><p>" + "這是一篇關於校園人臉辨識攝影機的報導內容。" * 20 + "</p></article>"
        )
        html += "<script>var secret = 1</script></body></html>"
        return httpx.Response(
            200,
            headers={"content-type": "text/html; charset=utf-8"},
            content=streamed(html.encode()),
        )

    class Client(httpx.AsyncClient):
        def __init__(self, **kwargs):
            super().__init__(transport=httpx.MockTransport(handler), **kwargs)

    async def resolved(host, port):
        return "93.184.215.14"

    monkeypatch.setattr(dm.httpx, "AsyncClient", Client)
    monkeypatch.setattr(dm, "resolve_public", resolved)
    material = asyncio.run(dm.read_link(0, "https://News.Example.org/story?id=1"))
    assert material.ok, material.note
    [request] = seen
    assert request.url.host == "93.184.215.14"
    assert request.headers["host"] == "news.example.org"
    assert request.extensions["sni_hostname"] == "news.example.org"
    assert material.name == "報導標題"
    assert "人臉辨識攝影機" in material.content
    assert "選單" not in material.content and "secret" not in material.content


def test_a_page_over_the_size_limit_is_not_read(monkeypatch):
    def handler(request):
        return httpx.Response(200, headers={"content-type": "text/html"}, content=b"x" * 2000)

    class Client(httpx.AsyncClient):
        def __init__(self, **kwargs):
            super().__init__(transport=httpx.MockTransport(handler), **kwargs)

    async def resolved(host, port):
        return "93.184.215.14"

    monkeypatch.setattr(dm.httpx, "AsyncClient", Client)
    monkeypatch.setattr(dm, "resolve_public", resolved)
    monkeypatch.setattr(dm, "LINK_BYTES", 1000)
    material = asyncio.run(dm.read_link(0, "https://example.org/big"))
    assert (material.ok, material.note) == (False, "too_large")


def test_a_linked_pdf_past_the_page_limit_tells_the_teacher_it_was_cut(monkeypatch):
    # Over PDF_PAGES pages but well under MATERIAL_CHARS of text: only the page limit cut it.
    body = minimal_pdf(["Page"], pages=dm.PDF_PAGES + 1)

    async def pdf(client, url, limit):
        return dm.Fetched(url, "application/pdf", body)

    monkeypatch.setattr(dm, "_get_pinned", pdf)
    material = asyncio.run(dm.read_link(0, "https://example.org/reader.pdf"))
    assert material.ok and len(material.content) < dm.MATERIAL_CHARS
    assert material.note == "truncated"
    [bounded] = dm.bound([material])
    assert (bounded.ok, bounded.note) == (True, "truncated")


def test_a_slow_page_times_out(monkeypatch):
    async def slow(client, url, limit):
        await asyncio.sleep(5)

    monkeypatch.setattr(dm, "_get_pinned", slow)
    monkeypatch.setattr(dm, "LINK_TIMEOUT", 0.05)
    material = asyncio.run(dm.read_link(0, "https://example.org/slow"))
    assert (material.ok, material.note) == (False, "timeout")


def test_youtube_links_read_title_and_description(monkeypatch):
    pages = {
        "https://www.youtube.com/oembed": dm.Fetched(
            "",
            "application/json",
            b'{"title": "AI \\u8a72\\u4e0d\\u8a72\\u5beb\\u4f5c\\u696d", "author_name": "PTS"}',
        ),
        "https://www.youtube.com/watch": dm.Fetched(
            "",
            "text/html",
            b'<html>"shortDescription":"\\u7bc0\\u76ee\\u4ecb\\u7d39\\nline two"</html>',
        ),
    }

    async def fake_fetch(url, limit=0, *, follow=True):
        return pages[url.split("?")[0]]

    monkeypatch.setattr(dm, "fetch", fake_fetch)
    assert dm.youtube_id("https://youtu.be/abc123?t=4") == "abc123"
    assert dm.youtube_id("https://www.youtube.com/watch?v=xyz&list=1") == "xyz"
    assert dm.youtube_id("https://www.youtube.com/shorts/s1") == "s1"
    assert dm.youtube_id("https://example.org/watch?v=xyz") is None
    material = asyncio.run(dm.read_link(0, "https://youtu.be/abc123"))
    assert material.ok and material.name == "AI 該不該寫作業"
    assert "頻道：PTS" in material.content and "節目介紹\nline two" in material.content


def test_one_report_under_two_addresses_is_one_source():
    same = dm.same_page_key
    assert same("https://edition.cnn.com/2018/07/31/us/x/index.html") == same(
        "https://www.cnn.com/2018/07/31/us/x"
    )
    assert same("https://www.twreporter.org/a/x/?utm_source=fb#top") == same(
        "https://twreporter.org/a/x"
    )
    assert same("https://example.org/a?id=1") != same("https://example.org/a?id=2")
    assert dm.outlet("https://www.twreporter.org/a/x") == "報導者"
    assert dm.outlet("https://edition.cnn.com/x") == "CNN"
    assert dm.outlet("https://www.example.org/x") == "example.org"


@pytest.mark.parametrize(
    ("url", "hant", "hans", "latin"),
    [
        ("https://www.nytimes.com/x", "紐約時報", "纽约时报", "The New York Times"),
        ("https://www.cna.com.tw/x", "中央社", "中央社", "Central News Agency"),
        ("https://www.twreporter.org/a", "報導者", "报导者", "The Reporter"),
        # Its own English name is not certain: the site, never a made-up name.
        ("https://udn.com/news/1", "聯合新聞網", "联合新闻网", "udn.com"),
        ("https://edition.cnn.com/x", "CNN", "CNN", "CNN"),
    ],
)
def test_an_outlet_is_named_in_the_readers_language(url, hant, hans, latin):
    named = [dm.outlet(url, locale) for locale in ("zh-Hant", "zh-Hans", "en", "es")]
    assert named == [hant, hans, latin, latin]


def test_every_outlet_has_a_name_without_chinese_for_other_readers():
    for domain in dm.OUTLETS:
        assert dm.outlet(f"https://{domain}/x", "en").isascii(), domain


def test_gemini_redirect_links_resolve_to_the_report(monkeypatch):
    async def fake_fetch(url, limit=0, *, follow=True):
        assert follow is False
        return dm.Fetched(url, "", b"", "https://www.cna.com.tw/news/1.aspx")

    monkeypatch.setattr(dm, "fetch", fake_fetch)
    redirect = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/AbC"
    assert asyncio.run(dm.original_url(redirect)) == "https://www.cna.com.tw/news/1.aspx"
    assert asyncio.run(dm.original_url("https://www.pts.org.tw/x")) == "https://www.pts.org.tw/x"


def _gzip_bomb(size: int) -> bytes:
    """``size`` zero bytes, gzipped, built a megabyte at a time so the test never holds them."""
    packer = zlib.compressobj(9, zlib.DEFLATED, 16 + zlib.MAX_WBITS)
    block = bytes(1024 * 1024)
    packed = b"".join(packer.compress(block) for _ in range(size // len(block)))
    return packed + packer.flush()


def test_a_compressed_page_is_capped_as_it_is_decoded(monkeypatch):
    bomb = _gzip_bomb(80 * 1024 * 1024)
    assert len(bomb) < 100_000

    def handler(request):
        return httpx.Response(
            200,
            headers={"content-type": "text/html", "content-encoding": "gzip"},
            content=streamed(bomb),
        )

    class Client(httpx.AsyncClient):
        def __init__(self, **kwargs):
            super().__init__(transport=httpx.MockTransport(handler), **kwargs)

    async def resolved(host, port):
        return "93.184.215.14"

    monkeypatch.setattr(dm.httpx, "AsyncClient", Client)
    monkeypatch.setattr(dm, "resolve_public", resolved)
    tracemalloc.start()
    try:
        with pytest.raises(LinkRefused) as refused:
            asyncio.run(dm.fetch("https://example.org/bomb"))
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert refused.value.note == "too_large"
    # Never much more than the page limit, nowhere near the 80 MB the body expands to.
    assert peak < dm.LINK_BYTES * 4, peak


def test_a_compressed_page_under_the_limit_is_read(monkeypatch):
    html = "<html><head><title>壓縮的報導</title></head><body><p>內容</p></body></html>"

    def handler(request):
        assert "gzip" in request.headers["accept-encoding"]
        return httpx.Response(
            200,
            headers={"content-type": "text/html; charset=utf-8", "content-encoding": "gzip"},
            content=streamed(gzip.compress(html.encode())),
        )

    class Client(httpx.AsyncClient):
        def __init__(self, **kwargs):
            super().__init__(transport=httpx.MockTransport(handler), **kwargs)

    async def resolved(host, port):
        return "93.184.215.14"

    monkeypatch.setattr(dm.httpx, "AsyncClient", Client)
    monkeypatch.setattr(dm, "resolve_public", resolved)
    fetched = asyncio.run(dm.fetch("https://example.org/small"))
    assert fetched.body.decode() == html


def test_a_stuck_redirect_keeps_its_link_and_does_not_hold_up_the_rest(monkeypatch):
    stuck = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/Stuck"
    quick = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/Quick"
    failing = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/Bad"

    async def fake_fetch(url, limit=0, *, follow=True):
        if url == stuck:
            await asyncio.sleep(60)
        if url == failing:
            raise LinkRefused("fetch_failed")
        await asyncio.sleep(0.05)
        return dm.Fetched(url, "", b"", "https://www.cna.com.tw/news/1.aspx")

    monkeypatch.setattr(dm, "fetch", fake_fetch)
    monkeypatch.setattr(dm, "REDIRECT_SECONDS", 0.3)
    urls = [stuck, quick, failing, "https://www.pts.org.tw/x"]
    started = time.monotonic()
    resolved = asyncio.run(dm.original_urls(urls))
    assert time.monotonic() - started < 1.0
    assert resolved == [stuck, "https://www.cna.com.tw/news/1.aspx", failing, urls[3]]
    assert asyncio.run(dm.original_urls([])) == []


def test_a_cancelled_redirect_lookup_leaves_no_task_behind(monkeypatch):
    redirect = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/{}"

    async def stuck(url, limit=0, *, follow=True):
        await asyncio.sleep(60)

    monkeypatch.setattr(dm, "fetch", stuck)
    monkeypatch.setattr(dm, "REDIRECT_SECONDS", 30)

    async def caller():
        before = asyncio.all_tasks()
        urls = [redirect.format(n) for n in range(20)]
        with pytest.raises(TimeoutError):
            await asyncio.wait_for(dm.original_urls(urls), 0.1)
        return asyncio.all_tasks() - before

    assert asyncio.run(caller()) == set()


def _raw_deflate(data: bytes) -> bytes:
    packer = zlib.compressobj(6, zlib.DEFLATED, -zlib.MAX_WBITS)
    return packer.compress(data) + packer.flush()


@pytest.mark.parametrize("piece", [1, 16 * 1024])
def test_a_deflate_page_without_the_zlib_header_is_still_read_and_capped(monkeypatch, piece):
    html = "<html><head><title>沒有標頭的 deflate</title></head><body>內容</body></html>"
    bodies = {
        "/small": _raw_deflate(html.encode()),
        "/zlib": zlib.compress(html.encode()),
        "/big": _raw_deflate(bytes(8 * 1024 * 1024)),
    }

    def handler(request):
        return httpx.Response(
            200,
            headers={"content-type": "text/html; charset=utf-8", "content-encoding": "deflate"},
            content=streamed(bodies[request.url.path], piece),
        )

    class Client(httpx.AsyncClient):
        def __init__(self, **kwargs):
            super().__init__(transport=httpx.MockTransport(handler), **kwargs)

    async def resolved(host, port):
        return "93.184.215.14"

    monkeypatch.setattr(dm.httpx, "AsyncClient", Client)
    monkeypatch.setattr(dm, "resolve_public", resolved)
    assert asyncio.run(dm.fetch("https://example.org/small")).body.decode() == html
    assert asyncio.run(dm.fetch("https://example.org/zlib")).body.decode() == html
    if piece > 1:  # one byte at a time is slow for 8 MB of zeros; the cap is the same either way
        with pytest.raises(LinkRefused) as refused:
            asyncio.run(dm.fetch("https://example.org/big"))
        assert refused.value.note == "too_large"
