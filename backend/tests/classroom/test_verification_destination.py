"""A student who scans an activity's QR and registers goes on to that activity once verified: the
mail's link carries where they were going, checked here because it is written into a mail we send."""

from urllib.parse import parse_qs, urlsplit

import pytest
from sqlalchemy import select

from app.modules.identity_access import auth
from app.modules.identity_access.contracts import (
    NEXT_LIMIT,
    GuestUpgrade,
    Register,
    VerificationMailRequest,
    site_path,
)
from app.modules.identity_access.repositories import Mail, MailDelivery
from app.modules.platform.storage import configure, transaction

ORIGIN = "https://class.example.test"
ACTIVITY = "/activities/3f0c/join"


@pytest.fixture(autouse=True)
def database(monkeypatch):
    monkeypatch.setenv("SOCRATES_PUBLIC_ORIGIN", ORIGIN)
    configure("sqlite+pysqlite:///:memory:", create=True)


def register(**extra):
    body = {"username": "arthur", "email": "a@example.test", "password": "Correct-horse-9"}
    return auth.register(Register(**{**body, **extra}))[1]


def mails():
    """Every verification mail so far: the link, and the text and HTML it is written into."""
    with transaction() as db:
        rows = db.execute(
            select(Mail, MailDelivery)
            .join(MailDelivery, MailDelivery.mail_id == Mail.id)
            .order_by(MailDelivery.created_at)
        ).all()
        return [(d.preview_url, m.body, d.html_body) for m, d in rows]


def query(link):
    return parse_qs(urlsplit(link).query)


@pytest.mark.parametrize("path", [ACTIVITY, "/join?code=AB12CD34", "/learn/activities/a?x=1&y=2"])
def test_the_link_carries_where_the_student_was_going(path):
    register(next=path)
    [(link, text, html)] = mails()
    assert link.startswith(ORIGIN + "/?verify_token=")
    assert query(link)["next"] == [path]
    assert link in text
    assert link.replace("&", "&amp;") in html


def test_a_plain_registration_gets_the_link_it_always_had():
    register()
    [(link, _, _)] = mails()
    assert set(query(link)) == {"verify_token"}


@pytest.mark.parametrize(
    "raw",
    [
        "https://evil.example/x",
        "//evil.example",
        "/\\evil.example",
        "/ok\\..\\evil",
        "/\t/evil.example",
        "/\n/evil.example",
        "/\x00",
        "javascript:alert(1)",
        "activities/a/join",
        "/login?next=/x",
        "/verify?token=t",
        "/?reset_token=t",
        "/?verify_token=t",
        "/\ufffd",
        "/" + "a" * NEXT_LIMIT,
        "/",
        "",
    ],
)
def test_anything_but_a_path_of_this_site_never_reaches_the_mail(raw):
    assert site_path(raw) is None
    register(next=raw)
    [(link, text, html)] = mails()
    assert set(query(link)) == {"verify_token"}
    assert "evil" not in link + text + html


def test_a_mail_sent_again_keeps_the_destination_and_the_same_check():
    account = register(next=ACTIVITY)

    def again(raw):
        body = VerificationMailRequest(email="a@example.test", next=raw)
        auth.request_email(
            "a@example.test", "verify", expected_account_id=account["id"], next_path=body.next
        )
        return query(mails()[-1][0])

    assert again(ACTIVITY)["next"] == [ACTIVITY]
    assert "next" not in again("https://evil.example")


def test_a_guest_registering_keeps_it_too():
    credentials = {
        "username": "guest-one",
        "email": "g@example.test",
        "password": "Correct-horse-9",
    }
    assert GuestUpgrade(**credentials, next=ACTIVITY).next == ACTIVITY
    assert GuestUpgrade(**credentials, next="//evil.example").next is None
