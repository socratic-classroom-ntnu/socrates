from tests.course_management.conftest import PASSWORD, user


def test_student_onboarding_completion_is_returned_after_relogin(client):
    learner = user(client, "tourlearner")
    assert learner["student_tour_completed"] is False
    assert learner["teacher_tour_completed"] is False

    completed = client.patch("/api/v2/account/onboarding", json={"audience": "student"})
    assert completed.status_code == 200, completed.text
    assert completed.json()["student_tour_completed"] is True
    assert completed.json()["teacher_tour_completed"] is False

    client.post("/api/v2/auth/logout")
    logged_in = client.post(
        "/api/v2/auth/login", json={"login": "tourlearner", "password": PASSWORD}
    )
    assert logged_in.status_code == 200
    assert logged_in.json()["student_tour_completed"] is True


def test_teacher_and_guest_can_only_complete_their_role_tour(client):
    user(client, "tourteacher", "teacher")
    denied = client.patch("/api/v2/account/onboarding", json={"audience": "student"})
    assert denied.status_code == 403
    completed = client.patch("/api/v2/account/onboarding", json={"audience": "teacher"})
    assert completed.status_code == 200
    assert completed.json()["teacher_tour_completed"] is True

    client.post("/api/v2/auth/logout")
    guest = client.post("/api/v2/auth/guest", json={"nickname": "Tour guest", "locale": "en"})
    assert guest.status_code == 200
    assert guest.json()["kind"] == "guest"
    assert guest.json()["student_tour_completed"] is False
    client.headers["X-CSRF-Token"] = guest.json()["csrf_token"]
    completed_guest = client.patch("/api/v2/account/onboarding", json={"audience": "student"})
    assert completed_guest.status_code == 200
    assert completed_guest.json()["student_tour_completed"] is True
