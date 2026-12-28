"""專家怎麼說's pages read on the site (GET …/searches/{id}/experts/{position}/page).

The request names a card of the student's own search, never an address; the page is fetched with
the same SSRF-safe reading as a teacher's link. Pages are canned here, except where the refusal
of an internal address is what is tested: that runs the real fetch and never connects."""

import asyncio
import socket

import httpx
import pytest

from app.modules.course_management import draft_materials, materials
from app.modules.course_management.draft_materials import Fetched, LinkRefused
from app.modules.platform import storage
from app.modules.solo_activity import research
from app.modules.solo_activity.repositories import SoloSearch
from tests.course_management.conftest import switch, user
from tests.course_management.test_activities_api import act
from tests.solo_activity.test_solo_attempts_api import join, ok, setup
from tests.solo_activity.test_solo_guests import join_as_guest
from tests.solo_activity.test_trials_api import SCENARIO, TITLE, started, teacher, trial

SEP = "https://plato.stanford.edu/entries/doing-allowing/"
WIKI = "https://zh.wikipedia.org/zh-tw/%E9%9B%BB%E8%BB%8A%E9%9B%A3%E9%A1%8C"
PAGE = (
    "<html><head><title>電車難題</title><script>alert(1)</script></head><body><article>"
    "<h1>電車難題</h1><p>一輛失控的電車<b>衝向</b>五個人，你會&lt;b&gt;扳動&lt;/b&gt;轉轍器嗎？</p>"
    "<p>這個難題由菲莉帕・芙特在一九六七年提出，後來許多哲學家都討論過不同的版本。</p>"
    "</article></body></html>"
).encode()


def expert(url, name="芙特"):
    return {
        "name": name,
        "identity": "哲學家",
        "view": "區分做與讓它發生。",
        "url": url,
        "outlet": draft_materials.outlet(url),
        "title": "電車難題",
    }


def keep(s, *urls, student=None, activity_id=None, outcome="results"):
    """A 專家怎麼說 the student did before, as the server keeps it."""
    with storage.transaction() as db:
        row = SoloSearch(
            activity_id=activity_id or s["activity_id"],
            account_id=(student or s["student"])["id"],
            kind="experts",
            query="",
            outcome=outcome,
            counted=True,
            result={"experts": [expert(url) for url in urls]},
        )
        db.add(row)
        db.flush()
        return row.id


def page(client, s, search_id, position=0, **params):
    return client.get(
        f"/api/v2/solo/activities/{s['activity_id']}/searches/{search_id}/experts/{position}/page",
        params=params,
    )


@pytest.fixture
def pages(monkeypatch):
    """url -> (content type, body, frame headers); and every url asked for."""
    served: dict[str, tuple[str, bytes, dict[str, str]]] = {}
    asked: list[str] = []

    async def fetch(url, limit=draft_materials.LINK_BYTES, *, follow=True):
        asked.append(url)
        assert limit <= materials.FOUND_PAGE_LIMIT
        if url not in served:
            raise LinkRefused("fetch_failed")
        kind, body, headers = served[url]
        return Fetched(url, kind, body, None, frame_headers=headers)

    monkeypatch.setattr(draft_materials, "fetch", fetch)
    return served, asked


def test_a_page_that_allows_frames_is_embedded_and_its_text_comes_along(client, pages):
    served, _ = pages
    s = setup(client)
    served[SEP] = ("text/html; charset=utf-8", PAGE, {})
    found = ok(page(client, s, keep(s, SEP)))
    assert (found["display"], found["frame_url"], found["url"]) == ("embed", SEP, SEP)
    assert (found["title"], found["outlet"]) == ("電車難題", "plato.stanford.edu")
    # Words only: no tag and no script of the page (an escaped tag is just text).
    assert found["paragraphs"][0] == "一輛失控的電車衝向五個人，你會<b>扳動</b>轉轍器嗎？"
    assert not any("alert" in line for line in found["paragraphs"])


def test_wikipedia_is_opened_in_its_phone_layout_in_the_same_script(client, pages):
    served, asked = pages
    s = setup(client)
    narrow = WIKI + "?useformat=mobile"
    # As Wikipedia sends it now: frame-ancestors only where it is reported, not enforced.
    served[narrow] = ("text/html", PAGE, {"content-security-policy": "script-src 'self'"})
    found = ok(page(client, s, keep(s, WIKI)))
    assert asked == [narrow]
    assert (found["display"], found["frame_url"], found["url"]) == ("embed", narrow, WIKI)


@pytest.mark.parametrize(
    "headers",
    [
        {"content-security-policy": "frame-ancestors 'self'"},
        {"x-frame-options": "SAMEORIGIN"},
        {"x-frame-options": "SAMEORIGIN, SAMEORIGIN"},
    ],
)
def test_a_page_that_refuses_frames_is_read_as_text(client, pages, headers):
    served, _ = pages
    s = setup(client)
    served[SEP] = ("text/html", PAGE, headers)
    found = ok(page(client, s, keep(s, SEP)))
    assert (found["display"], found["frame_url"]) == ("reader", None)
    assert len(found["paragraphs"]) == 2


def test_a_page_neither_framed_nor_read_only_offers_the_original(client, pages):
    served, _ = pages
    s = setup(client)
    empty = "https://spa.example.org/app"
    image = "https://spa.example.org/a.png"
    served[empty] = ("text/html", b"<html><body></body></html>", {"x-frame-options": "DENY"})
    served[image] = ("image/png", b"\x89PNG", {})
    kept = keep(s, empty, image, "https://down.example.org/")
    for position in range(3):
        found = ok(page(client, s, kept, position))
        assert (found["display"], found["frame_url"], found["paragraphs"]) == ("none", None, [])
        assert found["url"].startswith("https://")


def test_a_video_plays_in_youtubes_player(client, pages):
    s = setup(client)
    kept = keep(s, "https://www.youtube.com/watch?v=kBdfcR-8hEY")
    found = ok(page(client, s, kept))
    assert (found["display"], found["video_id"]) == ("youtube", "kBdfcR-8hEY")


def test_this_site_itself_is_never_framed(client, pages, monkeypatch):
    served, _ = pages
    s = setup(client)
    monkeypatch.setenv("SOCRATES_PUBLIC_ORIGIN", "https://socrates.example.org")
    served["https://socrates.example.org/courses"] = ("text/html", PAGE, {})
    found = ok(page(client, s, keep(s, "https://socrates.example.org/courses")))
    assert (found["display"], found["frame_url"]) == ("reader", None)


def test_an_address_that_is_not_in_the_search_is_never_fetched(client, pages):
    served, asked = pages
    s = setup(client)
    served[SEP] = ("text/html", PAGE, {})
    served["https://evil.example/"] = ("text/html", PAGE, {})
    kept = keep(s, SEP)
    # Sent along anyway, an address changes nothing.
    found = ok(
        page(client, s, kept, url="https://evil.example/", frame_url="https://evil.example/")
    )
    assert found["url"] == SEP and asked == [SEP]
    for position in (1, 50):
        assert page(client, s, kept, position).status_code == 404
    for position in (-1, 51, "https:%2F%2Fevil.example%2F"):
        assert page(client, s, kept, position).status_code in (404, 422)
    assert page(client, s, "no-such-search").json() == {"detail": "SOLO_SEARCH_NOT_FOUND"}
    # A reservation not finished, or a search that found no one, has no card to open.
    assert page(client, s, keep(s, outcome="pending")).status_code == 404
    assert asked == [SEP]


def test_another_students_search_is_refused(client, pages):
    served, asked = pages
    s = setup(client)
    served[SEP] = ("text/html", PAGE, {})
    kept = keep(s, SEP)
    switch(client, s["teacher"])
    join(client, s["course"], "classmate")
    response = page(client, s, kept)
    assert (response.status_code, response.json()) == (404, {"detail": "SOLO_SEARCH_NOT_FOUND"})
    # Nor the teacher, someone outside the course, or no one at all.
    switch(client, s["teacher"])
    assert page(client, s, kept).status_code == 404
    user(client, "outsider")
    assert page(client, s, kept).json() == {"detail": "ACTIVITY_NOT_FOUND"}
    client.cookies.clear()
    assert page(client, s, kept).status_code == 401
    assert asked == []


def test_a_search_of_another_activity_is_refused(client, student, at, pages):
    from tests.solo_activity.test_practice_api import start_new

    served, asked = pages
    served[SEP] = ("text/html", PAGE, {})
    one, two = start_new(client).json(), start_new(client).json()
    kept = keep(None, SEP, student=student, activity_id=one["activity_id"])
    assert page(client, two, kept).status_code == 404 and asked == []
    # 我的練習: the dialogue it belongs to opens it.
    assert ok(page(client, one, kept))["display"] == "embed"


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1/admin",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]/",
        "http://inside.example.org/",  # a public name on a private address
        "https://example.org:8443/",
        "file:///etc/passwd",
    ],
)
def test_an_internal_address_is_blocked_even_when_a_search_returned_it(client, monkeypatch, url):
    async def resolved(self, host, port, **kwargs):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.0.0.7", port))]

    async def sent(self, request, **kwargs):
        raise AssertionError(f"connected to {request.url}")

    s = setup(client)
    kept = keep(s, url)
    monkeypatch.setattr(asyncio.base_events.BaseEventLoop, "getaddrinfo", resolved)
    monkeypatch.setattr(httpx.AsyncClient, "send", sent)
    found = ok(page(client, s, kept))
    assert (found["display"], found["frame_url"], found["paragraphs"]) == ("none", None, [])


@pytest.mark.parametrize(
    ("unreached", "display", "tries"), [(True, "embed", 2), (False, "none", 1)]
)
def test_only_a_site_never_reached_is_tried_again(client, monkeypatch, unreached, display, tries):
    asked: list[str] = []

    async def fetch(url, limit, *, follow=True):
        asked.append(url)
        if len(asked) == 1:
            raise LinkRefused("fetch_failed", unreached=unreached)
        return Fetched(url, "text/html", PAGE, None)

    s = setup(client)
    monkeypatch.setattr(draft_materials, "fetch", fetch)
    assert ok(page(client, s, keep(s, SEP)))["display"] == display
    assert len(asked) == tries


def test_a_guest_opens_the_pages_of_their_own_search(client, pages):
    served, _ = pages
    s = setup(client)
    served[SEP] = ("text/html", PAGE, {})
    kept = keep(s, SEP, student=join_as_guest(client, s))
    assert ok(page(client, s, kept))["display"] == "embed"


def test_a_teacher_opens_them_in_a_trial(client, pages):
    served, _ = pages
    served[SEP] = ("text/html", PAGE, {})
    owner = teacher(client)
    shown = ok(trial(client, started(client, title=TITLE, scenario=SCENARIO)))
    where = {"activity_id": shown["attempt"]["activity_id"]}
    kept = keep(None, SEP, student=owner, activity_id=where["activity_id"])
    assert ok(page(client, where, kept))["display"] == "embed"


def test_opening_pages_is_rate_limited(client, pages, monkeypatch):
    served, asked = pages
    s = setup(client)
    served[SEP] = ("text/html", PAGE, {})
    kept = keep(s, SEP)
    monkeypatch.setattr(research, "PAGES_HOURLY", 2)
    assert [page(client, s, kept).status_code for _ in range(3)] == [200, 200, 429]
    assert len(asked) == 2


def test_an_ended_activity_opens_no_page(client, pages):
    served, asked = pages
    s = setup(client)
    served[SEP] = ("text/html", PAGE, {})
    kept = keep(s, SEP)
    switch(client, s["teacher"])
    assert act(client, s["activity_id"], "end_now").status_code == 200
    switch(client, s["student"])
    response = page(client, s, kept)
    assert (response.status_code, response.json()) == (409, {"detail": "ACTIVITY_ENDED"})
    assert asked == []
