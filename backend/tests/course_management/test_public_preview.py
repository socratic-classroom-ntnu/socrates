"""Anonymous join previews: the J0 banner gets the course name and nothing else (M2)."""

from tests.course_management.test_activities_api import act, create_activity, teacher_with_course


def anonymous(client):
    client.cookies.clear()
    client.headers.pop("X-CSRF-Token", None)


def test_public_course_preview_returns_the_name_and_whether_guests_may_join(client):
    teacher, course = teacher_with_course(client)
    anonymous(client)

    response = client.get(f"/api/v2/course-join/public-preview?code={course['code'].lower()}")

    assert response.status_code == 200, response.text
    assert response.json() == {"course_name": "科技倫理", "allow_guest": True}


def test_public_course_preview_hides_bad_codes(client):
    teacher, course = teacher_with_course(client)
    assert client.post(f"/api/v2/courses/{course['id']}/disable_code").status_code == 200
    anonymous(client)

    for code in ("ZZZZZZZZ", course["code"]):
        response = client.get(f"/api/v2/course-join/public-preview?code={code}")
        assert response.status_code == 404
        assert response.json() == {"detail": "ENROLL_CODE_NOT_FOUND"}


def test_public_activity_preview(client):
    teacher, course = teacher_with_course(client)
    published = create_activity(client, course["id"])
    assert act(client, published["id"], "publish").status_code == 200
    unpublished = create_activity(client, course["id"])
    anonymous(client)

    ok = client.get(f"/api/v2/activities/{published['id']}/public-preview")
    assert ok.status_code == 200, ok.text
    assert ok.json() == {"course_name": "科技倫理", "allow_guest": True, "status": "open"}
    for activity_id in (unpublished["id"], "no-such-activity"):
        response = client.get(f"/api/v2/activities/{activity_id}/public-preview")
        assert response.status_code == 404
        assert response.json() == {"detail": "ACTIVITY_NOT_FOUND"}


def test_public_preview_rate_limited(client, monkeypatch):
    import time
    from types import SimpleNamespace

    from app.modules.platform import rate_limit

    # All 101 requests must land in one fixed minute, even on a slow runner.
    start = int(time.time()) // 60 * 60 + 30
    monkeypatch.setattr(rate_limit, "time", SimpleNamespace(time=lambda: start))
    anonymous(client)

    statuses = [
        client.get("/api/v2/course-join/public-preview?code=ZZZZZZZZ").status_code
        for _ in range(100)
    ]
    blocked = client.get("/api/v2/activities/whatever/public-preview")

    assert set(statuses) == {404}
    assert blocked.status_code == 429
    assert blocked.json() == {"detail": "RATE_LIMITED"}


def test_public_preview_limit_resets_at_next_minute(client, monkeypatch):
    import time
    from types import SimpleNamespace

    from app.modules.platform import rate_limit

    anonymous(client)
    now = int(time.time()) // 60 * 60 + 59
    monkeypatch.setattr(rate_limit, "time", SimpleNamespace(time=lambda: now))
    path = "/api/v2/course-join/public-preview?code=ZZZZZZZZ"
    for _ in range(100):
        assert client.get(path).status_code == 404
    assert client.get(path).status_code == 429
    now += 1
    assert client.get(path).status_code == 404
