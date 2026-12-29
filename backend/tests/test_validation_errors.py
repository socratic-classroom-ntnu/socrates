"""A request the 422 handler cannot quote back must still get a 422.

When the handler raised instead, the server printed the traceback, and FastAPI's
`RequestValidationError` prints everything that was sent, passwords and keys included.
"""

import json
import traceback

import pytest
from fastapi.testclient import TestClient

from app.classroom_app import AI_CONNECTION_PATH, create_app
from app.modules.platform import storage
from app.modules.platform.env import env_str

MARK = "MARK-not-a-real-secret"
LOGIN = "/api/v2/auth/login"
# \xff is never valid UTF-8.
NOT_UTF8 = b'\xff{"login":"a","password":"%s"}' % MARK.encode()


@pytest.fixture
def client():
    storage.configure(env_str("CLASSROOM_TEST_DATABASE_URL", "sqlite://"), create=True)
    storage.Base.metadata.drop_all(storage.engine())
    storage.Base.metadata.create_all(storage.engine())
    with TestClient(create_app(background=False)) as test_client:
        yield test_client


def send(client, method, path, body, content_type):
    headers = {"Content-Type": content_type} if content_type else {}
    try:
        return client.request(method, path, content=body, headers=headers)
    except Exception as error:
        # TestClient re-raises what a real server would print to its log.
        printed = "".join(traceback.format_exception(error))
        pytest.fail(
            f"{type(error).__name__} escaped; body in the traceback: {MARK in printed}",
            pytrace=False,
        )


@pytest.mark.parametrize(
    "content_type",
    [None, "text/plain", "application/x-www-form-urlencoded", "application/octet-stream"],
)
@pytest.mark.parametrize(
    "body",
    [NOT_UTF8, ('{"login":"王","password":"%s"}' % MARK).encode("big5")],
    ids=["not-utf8", "big5"],
)
def test_a_body_that_is_not_utf8_is_refused_without_being_quoted(
    client, caplog, body, content_type
):
    response = send(client, "POST", LOGIN, body, content_type)

    assert response.status_code == 422
    assert response.json()["detail"][0]["loc"] == ["body"]
    assert MARK not in response.text and MARK not in caplog.text


@pytest.mark.parametrize(
    "body",
    [
        '{"login":"a","password":"%s\\ud800"}' % MARK,
        '{"password":"%s","x\\ud800":1}' % MARK,
        '{"password":"%s","x":NaN}' % MARK,
        '{"password":"%s","x":1e999}' % MARK,
        '{"login":%s"%s"%s,"password":"a"}' % ("[" * 1500, MARK, "]" * 1500),
    ],
    ids=["lone-surrogate", "surrogate-field-name", "nan", "infinity", "deeply-nested"],
)
def test_json_that_cannot_be_written_back_is_refused_without_being_quoted(client, caplog, body):
    response = send(client, "POST", LOGIN, body.encode(), "application/json")

    assert response.status_code == 422
    assert {"type", "loc", "msg"} == set(response.json()["detail"][0])
    assert MARK not in response.text and MARK not in caplog.text


@pytest.mark.parametrize("content_type", ["application/json", "text/plain"])
def test_an_ordinary_validation_error_still_quotes_what_was_sent(client, content_type):
    response = send(client, "POST", LOGIN, b'{"login":"a"}', content_type)

    assert response.status_code == 422
    assert response.json()["detail"][0]["input"]


def test_a_key_form_still_leaves_out_what_was_sent(client):
    body = json.dumps({"api_key": MARK}).encode()

    response = send(client, "PUT", AI_CONNECTION_PATH, body, "application/json")

    assert response.status_code == 422
    assert all("input" not in error and "ctx" not in error for error in response.json()["detail"])
    assert MARK not in response.text
