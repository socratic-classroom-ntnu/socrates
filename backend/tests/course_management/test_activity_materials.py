"""給學生看的資料: the teacher uploads PDFs or pastes links for an activity, ticks which ones
students see, and the activity's students open them under 老師的資料.

Links are not fetched from the internet here: draft_materials.fetch is replaced with canned pages
(headers included), except for the address checks, which run as they are."""

import io
import time

import pytest
from pypdf import PdfWriter
from sqlalchemy import func, select

from app import classroom_app
from app.modules.course_management import draft_materials, materials
from app.modules.course_management.draft_materials import Fetched, LinkRefused
from app.modules.course_management.repositories import ActivityMaterial, ActivityMaterialFile
from app.modules.platform import storage
from tests.course_management.conftest import switch, user
from tests.course_management.test_activities_api import (
    act,
    create_activity,
    enrolled_student,
    teacher_with_course,
)
from tests.course_management.test_courses_api import create_course


def pdf_bytes(pages: int = 3) -> bytes:
    writer = PdfWriter()
    for _ in range(pages):
        writer.add_blank_page(width=200, height=200)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def upload(client, course_id, data=None, name="第 3 週講義.pdf"):
    return client.post(
        f"/api/v2/courses/{course_id}/activity-materials/upload",
        files={"file": (name, data if data is not None else pdf_bytes(), "application/pdf")},
    )


def add_link(client, course_id, url):
    return client.post(f"/api/v2/courses/{course_id}/activity-materials/link", json={"url": url})


def choose(client, activity_id, items):
    return client.put(f"/api/v2/activities/{activity_id}/materials", json={"items": items})


def count(model):
    with storage.transaction() as db:
        return db.scalar(select(func.count()).select_from(model))


PAGE = (
    "<html><head><title>第 3 週補充：做與允許</title></head><body><nav>選單</nav>"
    "<article><h1>第 3 週補充：做與允許</h1>"
    "<p>效益主義只看結果：五條命多於一條命，扳動轉轍器就是對的選擇。</p>"
    "<p>義務論會追問另一件事：你是讓一個人死去，還是親手殺了一個人？同樣是一個人死去，許多人覺得兩者並不一樣。</p>"
    "<p>想一想：「不作為」也是一種選擇嗎？這是這一週要討論的問題，請先讀過再來上課。</p>"
    "</article></body></html>"
).encode()


@pytest.fixture
def pages(monkeypatch):
    """url -> (content type, body, frame headers) the fake fetch answers with."""
    served: dict[str, tuple[str, bytes, dict[str, str]]] = {}

    async def fetch(url, limit=draft_materials.LINK_BYTES, *, follow=True):
        draft_materials.checked_url(url)
        if url not in served:
            raise LinkRefused("fetch_failed")
        kind, body, headers = served[url]
        return Fetched(url, kind, body, None, frame_headers=headers)

    monkeypatch.setattr(draft_materials, "fetch", fetch)
    return served


def test_an_uploaded_pdf_is_stored_and_attached_when_the_activity_is_saved(client):
    _, course = teacher_with_course(client)
    response = upload(client, course["id"])
    assert response.status_code == 201, response.text
    material = response.json()
    assert material["kind"] == "pdf" and material["display"] == "pdf"
    assert material["page_count"] == 3
    assert material["title"] == "第 3 週講義.pdf"
    assert count(ActivityMaterialFile) == 1

    activity = create_activity(client, course["id"])
    response = choose(client, activity["id"], [{"id": material["id"], "visible": True}])
    assert response.status_code == 200, response.text
    assert [item["id"] for item in response.json()["items"]] == [material["id"]]
    listed = client.get(f"/api/v2/activities/{activity['id']}/materials").json()["items"]
    assert listed[0]["visible"] is True


def test_students_see_only_the_visible_materials_of_an_opened_activity(client):
    teacher, course = teacher_with_course(client)
    shown = upload(client, course["id"], name="shown.pdf").json()
    hidden = upload(client, course["id"], name="hidden.pdf").json()
    activity = create_activity(client, course["id"])
    choose(
        client,
        activity["id"],
        [{"id": shown["id"], "visible": True}, {"id": hidden["id"], "visible": False}],
    )
    enrolled_student(client, course)
    # A draft is not the students' yet.
    assert client.get(f"/api/v2/activities/{activity['id']}/materials").status_code == 404

    switch(client, teacher)
    assert act(client, activity["id"], "publish").status_code == 200
    switch(client, {"username": "student"})
    items = client.get(f"/api/v2/activities/{activity['id']}/materials").json()["items"]
    assert [item["id"] for item in items] == [shown["id"]]

    file = client.get(f"/api/v2/activities/{activity['id']}/materials/{shown['id']}/file")
    assert file.status_code == 200
    assert file.headers["content-type"] == "application/pdf"
    assert file.content.startswith(b"%PDF-")
    assert (
        client.get(f"/api/v2/activities/{activity['id']}/materials/{hidden['id']}/file").status_code
        == 404
    )


def test_someone_outside_the_course_cannot_read_the_materials(client):
    _, course = teacher_with_course(client)
    material = upload(client, course["id"]).json()
    activity = create_activity(client, course["id"])
    choose(client, activity["id"], [{"id": material["id"], "visible": True}])
    act(client, activity["id"], "publish")
    user(client, "stranger")
    assert client.get(f"/api/v2/activities/{activity['id']}/materials").status_code == 404
    path = f"/api/v2/activities/{activity['id']}/materials/{material['id']}/file"
    assert client.get(path).status_code == 404


def ended_activity_with_materials(client, pages):
    """The seed's two hand-added materials (電車講義 PDF, Trolley wiki) on a published activity."""
    teacher, course = teacher_with_course(client)
    pdf = upload(client, course["id"], name="電車難題講義.pdf").json()
    pages["https://en.wikipedia.org/wiki/Trolley_problem"] = ("text/html", PAGE, {})
    wiki = add_link(client, course["id"], "https://en.wikipedia.org/wiki/Trolley_problem").json()
    activity = create_activity(client, course["id"])
    choose(
        client,
        activity["id"],
        [{"id": pdf["id"], "visible": True}, {"id": wiki["id"], "visible": True}],
    )
    act(client, activity["id"], "publish")
    return teacher, course, activity, pdf


def test_ending_an_activity_deletes_its_materials_at_once(client, pages):
    teacher, course, activity, pdf = ended_activity_with_materials(client, pages)
    assert count(ActivityMaterial) == 2 and count(ActivityMaterialFile) == 1
    assert act(client, activity["id"], "end_now").status_code == 200
    assert count(ActivityMaterial) == 0 and count(ActivityMaterialFile) == 0

    enrolled_student(client, course)
    assert client.get(f"/api/v2/activities/{activity['id']}/materials").json()["items"] == []
    path = f"/api/v2/activities/{activity['id']}/materials/{pdf['id']}/file"
    assert client.get(path).status_code == 404
    switch(client, teacher)
    assert client.get(f"/api/v2/activities/{activity['id']}/materials").json()["items"] == []


def test_an_activity_whose_time_is_up_serves_no_materials_even_before_the_sweep(
    client, pages, monkeypatch
):
    teacher, course, activity, pdf = ended_activity_with_materials(client, pages)
    from app.modules.course_management import activities as activity_service

    later = time.time() + 10 * 24 * 3600
    monkeypatch.setattr(activity_service, "now", lambda: later)
    enrolled_student(client, course)
    path = f"/api/v2/activities/{activity['id']}/materials/{pdf['id']}/file"
    assert client.get(path).status_code == 404
    assert count(ActivityMaterial) == 0 and count(ActivityMaterialFile) == 0


def test_the_sweep_deletes_ended_activities_materials_and_keeps_running_ones(client, pages):
    _, course, activity, _ = ended_activity_with_materials(client, pages)
    running = create_activity(client, course["id"])
    kept = upload(client, course["id"], name="kept.pdf").json()
    choose(client, running["id"], [{"id": kept["id"], "visible": True}])
    act(client, running["id"], "publish")
    now = time.time()
    with storage.transaction() as db:
        assert materials.purge(db, now) == 0
        # Its time ran out a minute ago; nobody reads it again, so only the sweep finds it.
        db.get(materials.Activity, activity["id"]).ends_at = now - 60
    with storage.transaction() as db:
        assert materials.purge(db, now) == 2
    assert count(ActivityMaterial) == 1 and count(ActivityMaterialFile) == 1
    with storage.transaction() as db:
        assert db.get(ActivityMaterial, kept["id"]) is not None


def test_the_sweep_runs_in_the_background():
    from app.modules.app_shell import llm_workers

    assert llm_workers.MATERIAL_PURGE_SECONDS <= 60
    assert "material_purge_loop" in classroom_app.lifespan.__wrapped__.__code__.co_names


def test_deleting_a_running_activity_deletes_its_materials_at_once(client, pages):
    teacher, course, activity, pdf = ended_activity_with_materials(client, pages)
    running = create_activity(client, course["id"])
    kept = upload(client, course["id"], name="kept.pdf").json()
    choose(client, running["id"], [{"id": kept["id"], "visible": True}])
    assert count(ActivityMaterial) == 3 and count(ActivityMaterialFile) == 2

    assert client.delete(f"/api/v2/activities/{activity['id']}").status_code == 204
    # Same rule as ending it: the teacher's files go now; the other activity's stay.
    assert count(ActivityMaterial) == 1 and count(ActivityMaterialFile) == 1
    with storage.transaction() as db:
        assert db.get(ActivityMaterial, kept["id"]) is not None
        # The activity itself is only soft deleted: its record stays.
        assert db.get(materials.Activity, activity["id"]).deleted is True
    enrolled_student(client, course)
    path = f"/api/v2/activities/{activity['id']}/materials/{pdf['id']}/file"
    assert client.get(path).status_code == 404


def test_deleting_a_draft_that_was_never_published_deletes_its_materials(client):
    _, course = teacher_with_course(client)
    material = upload(client, course["id"]).json()
    draft = create_activity(client, course["id"])
    choose(client, draft["id"], [{"id": material["id"], "visible": True}])
    assert count(ActivityMaterial) == 1 and count(ActivityMaterialFile) == 1

    assert client.delete(f"/api/v2/activities/{draft['id']}").status_code == 204
    assert count(ActivityMaterial) == 0 and count(ActivityMaterialFile) == 0
    with storage.transaction() as db:
        assert db.get(materials.Activity, draft["id"]).deleted is True


def test_the_sweep_deletes_materials_left_on_activities_deleted_before(client, pages):
    """Activities deleted before deleting cleaned up at once still hold their files; the sweep
    takes them, and leaves the soft-deleted activity itself in place."""
    _, course, activity, _ = ended_activity_with_materials(client, pages)
    draft = create_activity(client, course["id"])
    kept = upload(client, course["id"], name="kept.pdf").json()
    choose(client, draft["id"], [{"id": kept["id"], "visible": True}])
    with storage.transaction() as db:
        db.get(materials.Activity, activity["id"]).deleted = True
    now = time.time()
    with storage.transaction() as db:
        assert materials.purge(db, now) == 2
    assert count(ActivityMaterial) == 1 and count(ActivityMaterialFile) == 1
    with storage.transaction() as db:
        assert db.get(ActivityMaterial, kept["id"]) is not None
        assert db.get(materials.Activity, activity["id"]) is not None
        assert materials.purge(db, now) == 0


def test_copying_an_ended_activity_copies_no_materials(client, pages):
    _, _, activity, _ = ended_activity_with_materials(client, pages)
    act(client, activity["id"], "end_now")
    copied = client.post(f"/api/v2/activities/{activity['id']}/copy")
    assert copied.status_code == 201, copied.text
    items = client.get(f"/api/v2/activities/{copied.json()['id']}/materials").json()["items"]
    assert items == []
    assert count(ActivityMaterial) == 0


def test_only_pdfs_are_taken(client):
    _, course = teacher_with_course(client)
    response = upload(client, course["id"], data=b"hello", name="notes.pdf")
    assert response.status_code == 415
    assert response.json()["detail"] == "MATERIAL_FILE_TYPE"
    assert count(ActivityMaterial) == 0


def test_an_encrypted_pdf_is_refused(client):
    _, course = teacher_with_course(client)
    writer = PdfWriter()
    writer.add_blank_page(width=200, height=200)
    writer.encrypt("secret")
    out = io.BytesIO()
    writer.write(out)
    response = upload(client, course["id"], data=out.getvalue())
    assert response.status_code == 422
    assert response.json()["detail"] == "MATERIAL_PDF_UNREADABLE"


def test_a_page_that_refuses_frames_is_read_as_reader_text(client, pages):
    url = "https://course.example.org/week3"
    pages[url] = ("text/html; charset=utf-8", PAGE, {"x-frame-options": "SAMEORIGIN"})
    _, course = teacher_with_course(client)
    response = add_link(client, course["id"], url)
    assert response.status_code == 201, response.text
    material = response.json()
    assert material["kind"] == "link"
    assert material["display"] == "reader"
    assert material["title"] == "第 3 週補充：做與允許"
    assert material["source"] == "course.example.org"
    assert material["readable"] is True

    activity = create_activity(client, course["id"])
    choose(client, activity["id"], [{"id": material["id"], "visible": True}])
    reader = client.get(f"/api/v2/activities/{activity['id']}/materials/{material['id']}/reader")
    assert reader.status_code == 200, reader.text
    paragraphs = reader.json()["paragraphs"]
    assert paragraphs[0].startswith("效益主義只看結果")
    assert "選單" not in " ".join(paragraphs)
    assert reader.json()["url"] == url


def test_a_page_that_allows_frames_is_embedded(client, pages):
    url = "https://plato.example.edu/entries/doing-allowing/"
    pages[url] = ("text/html", PAGE, {"content-security-policy": "frame-ancestors *"})
    _, course = teacher_with_course(client)
    material = add_link(client, course["id"], url).json()
    assert material["display"] == "embed"
    assert material["url"] == url


def test_a_youtube_link_uses_the_official_player(client, pages):
    oembed = (
        "https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=kBdfcR-8hEY&format=json"
    )
    pages[oembed] = (
        "application/json",
        b'{"title": "Justice: Episode 01", "author_name": "Harvard University"}',
        {},
    )
    _, course = teacher_with_course(client)
    response = add_link(client, course["id"], "https://youtu.be/kBdfcR-8hEY")
    assert response.status_code == 201, response.text
    material = response.json()
    assert material["display"] == "youtube"
    assert material["video_id"] == "kBdfcR-8hEY"
    assert material["title"] == "Justice: Episode 01"
    assert material["source"] == "YouTube · Harvard University"


def test_a_linked_pdf_is_stored_like_an_upload(client, pages):
    url = "https://course.example.org/files/handout.pdf"
    pages[url] = ("application/pdf", pdf_bytes(2), {})
    _, course = teacher_with_course(client)
    material = add_link(client, course["id"], url).json()
    assert material["display"] == "pdf" and material["page_count"] == 2
    assert material["title"] == "handout.pdf"
    assert count(ActivityMaterialFile) == 1


@pytest.mark.parametrize(
    "url", ["http://127.0.0.1/admin", "http://10.0.0.5/", "file:///etc/passwd", "ftp://x.org/"]
)
def test_links_into_the_servers_own_network_are_refused(client, url):
    _, course = teacher_with_course(client)
    response = add_link(client, course["id"], url)
    assert response.status_code == 422
    assert response.json()["detail"] in ("MATERIAL_LINK_BLOCKED", "MATERIAL_LINK_INVALID")
    assert count(ActivityMaterial) == 0


def test_leaving_a_material_out_of_the_list_removes_it(client):
    _, course = teacher_with_course(client)
    first = upload(client, course["id"], name="a.pdf").json()
    second = upload(client, course["id"], name="b.pdf").json()
    activity = create_activity(client, course["id"])
    choose(
        client,
        activity["id"],
        [{"id": first["id"], "visible": True}, {"id": second["id"], "visible": True}],
    )
    response = choose(client, activity["id"], [{"id": second["id"], "visible": False}])
    assert [item["id"] for item in response.json()["items"]] == [second["id"]]
    assert count(ActivityMaterial) == 1
    assert count(ActivityMaterialFile) == 1


def test_another_courses_material_cannot_be_attached(client):
    _, course = teacher_with_course(client)
    other = create_course(client, name="另一門課")
    material = upload(client, other["id"]).json()
    activity = create_activity(client, course["id"])
    response = choose(client, activity["id"], [{"id": material["id"], "visible": True}])
    assert response.status_code == 404
    assert response.json()["detail"] == "MATERIAL_NOT_FOUND"


def test_a_student_cannot_upload_or_choose(client):
    teacher, course = teacher_with_course(client)
    activity = create_activity(client, course["id"])
    enrolled_student(client, course)
    assert upload(client, course["id"]).status_code == 404
    assert choose(client, activity["id"], []).status_code == 404


def test_copying_an_activity_copies_its_materials(client):
    _, course = teacher_with_course(client)
    material = upload(client, course["id"]).json()
    activity = create_activity(client, course["id"])
    choose(client, activity["id"], [{"id": material["id"], "visible": False}])
    copied = client.post(f"/api/v2/activities/{activity['id']}/copy").json()
    items = client.get(f"/api/v2/activities/{copied['id']}/materials").json()["items"]
    assert len(items) == 1 and items[0]["id"] != material["id"]
    assert items[0]["visible"] is False
    assert count(ActivityMaterialFile) == 2


def test_unattached_materials_are_cleaned_up_later(client):
    _, course = teacher_with_course(client)
    old = upload(client, course["id"]).json()
    with storage.transaction() as db:
        db.get(ActivityMaterial, old["id"]).created_at = time.time() - 3 * 24 * 3600
    upload(client, course["id"])
    with storage.transaction() as db:
        assert db.get(ActivityMaterial, old["id"]) is None
    assert count(ActivityMaterial) == 1


def test_the_sweep_also_removes_materials_never_attached(client):
    _, course = teacher_with_course(client)
    old = upload(client, course["id"]).json()
    with storage.transaction() as db:
        db.get(ActivityMaterial, old["id"]).created_at = time.time() - 3 * 24 * 3600
    with storage.transaction() as db:
        assert materials.purge(db, time.time()) == 1


def test_the_upload_path_takes_a_pdf_sized_body():
    path = "/api/v2/courses/abc/activity-materials/upload"
    assert classroom_app.request_limit(path) == materials.UPLOAD_REQUEST_LIMIT
    assert materials.UPLOAD_REQUEST_LIMIT > materials.PDF_LIMIT
    assert classroom_app.request_limit("/api/v2/courses/abc/activity-materials/link") == (
        classroom_app.REQUEST_LIMIT
    )


ORIGIN = "https://socrates.example.com"


@pytest.mark.parametrize(
    ("headers", "url", "allowed"),
    [
        ({}, "https://a.org/", True),
        ({"x-frame-options": "DENY"}, "https://a.org/", False),
        ({"x-frame-options": "sameorigin"}, "https://a.org/", False),
        ({"content-security-policy": "frame-ancestors 'self'"}, "https://a.org/", False),
        ({"content-security-policy": "frame-ancestors 'none'"}, "https://a.org/", False),
        (
            {"content-security-policy": "default-src 'self'; frame-ancestors *"},
            "https://a.org/",
            True,
        ),
        ({"content-security-policy": "frame-ancestors https:"}, "https://a.org/", True),
        ({"content-security-policy": "frame-ancestors *.example.com"}, "https://a.org/", True),
        ({"content-security-policy": "frame-ancestors https://other.org"}, "https://a.org/", False),
        # frame-ancestors wins over X-Frame-Options, as in browsers
        (
            {"x-frame-options": "DENY", "content-security-policy": "frame-ancestors *"},
            "https://a.org/",
            True,
        ),
        # an http page never shows inside an https site
        ({}, "http://a.org/", False),
    ],
)
def test_frame_allowed_reads_the_pages_own_headers(headers, url, allowed):
    assert materials.frame_allowed(headers, url, ORIGIN) is allowed
