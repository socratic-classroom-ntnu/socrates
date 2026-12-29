"""後台「語音連線」API（spec P42–P49）。"""

import pytest

from tests.admin.test_admin_api import make_admin
from tests.course_management.conftest import user
from tests.solo_activity.voice_connection import connect_voice, drop_voice

TOGGLE = "/api/v2/admin/toggles/voice_mode"


@pytest.fixture
def admin(client):
    account = user(client, "fizzy", account_role="teacher")
    make_admin("fizzy")
    return account


def voice_row(client):
    return next(r for r in client.get("/api/v2/admin/toggles").json() if r["key"] == "voice_mode")


# ---- 功能開關「語音模式」（P48 接 P41）----------------------------------------------------------


def test_voice_mode_cannot_be_turned_on_without_a_voice_connection(client, admin):
    assert voice_row(client)["enable_blocked"] == "VOICE_AI_NOT_CONFIGURED"
    response = client.put(TOGGLE, json={"enabled": True})
    assert (response.status_code, response.json()["detail"]) == (409, "VOICE_AI_NOT_CONFIGURED")
    connect_voice()
    assert voice_row(client)["enable_blocked"] is None
    response = client.put(TOGGLE, json={"enabled": True})
    assert response.status_code == 200, response.text
    assert response.json()["enabled"] is True


def test_voice_mode_left_on_can_be_turned_off(client, admin):
    connect_voice()
    client.put(TOGGLE, json={"enabled": True})
    drop_voice()
    response = client.put(TOGGLE, json={"enabled": False})
    assert response.status_code == 200, response.text
    assert response.json()["enabled"] is False


# ---- 語音連線 API（P42–P47、P49）-----------------------------------------------------------------

import logging  # noqa: E402

from app.modules.admin import voice_ai  # noqa: E402
from app.modules.ai_providers import service as ai_service  # noqa: E402
from app.modules.app_shell import practice_startup  # noqa: E402
from app.modules.course_management import service as course_service  # noqa: E402
from app.modules.platform import storage  # noqa: E402
from app.modules.platform.errors import DomainError  # noqa: E402

PATH = "/api/v2/admin/voice-ai"
KEY = "sk-test-voice-admin-7777"
ENV_KEY = "AIza-from-the-deploy-0001"
FORM = {"adapter": "openai", "model": "gpt-realtime", "voice_name": "marin", "api_key": KEY}


@pytest.fixture
def probes(monkeypatch):
    """Every connection the API tried, in order; set `fail` to a code to make the next one fail."""
    tried: list[ai_service.VoiceConfig] = []
    state = {"fail": None, "during": None}

    async def fake(config):
        tried.append(config)
        if state["during"]:
            state.pop("during")()
        if state["fail"]:
            raise DomainError(state["fail"], 424)
        return config

    monkeypatch.setattr(voice_ai, "probe", fake)
    return tried, state


def owner_id():
    with storage.transaction() as db:
        return course_service.practice_owner(db).id


def from_env():
    practice_startup.prepare_voice(
        lambda: ai_service.voice_profile_config({"VOICE_GEMINI_API_KEY": ENV_KEY})
    )


def saved():
    with storage.transaction() as db:
        return ai_service.usable_voice_config(db, owner_id())


def test_non_admins_get_not_found_even_with_a_malformed_body(client):
    for method, body in (("GET", None), ("POST", {"adapter": 17}), ("PUT", {"api_key": KEY})):
        url = PATH + ("/test" if method == "POST" else "")
        response = client.request(method, url, json=body)
        assert (response.status_code, response.json()["detail"]) == (404, "ADMIN_NOT_FOUND")
        assert KEY not in response.text


def test_writes_need_the_csrf_token(client, admin, probes):
    client.headers["X-CSRF-Token"] = "wrong"
    for url, method in ((PATH + "/test", "POST"), (PATH, "PUT"), (PATH + "/models", "POST")):
        response = client.request(method, url, json=FORM)
        assert (response.status_code, response.json()["detail"]) == (403, "SESSION_CSRF_REQUIRED")
    assert probes[0] == []


def test_nothing_set_up_yet(client, admin):
    body = client.get(PATH).json()
    assert {k: body[k] for k in body if k not in ("voices", "default_voices")} == {
        "configured": False,
        "adapter": None,
        "model": None,
        "voice_name": None,
        "key_last4": None,
        "updated_at": None,
        "updated_by": None,
        "voice_mode_enabled": False,
    }
    assert "Puck" in body["voices"]["gemini"] and "marin" in body["voices"]["openai"]
    assert body["default_voices"] == {"gemini": "Puck", "openai": "marin", "openai_live": "marin"}


def test_an_env_import_reads_as_the_deploy_setting_and_never_shows_the_key(client, admin):
    from_env()
    response = client.get(PATH)
    body = response.json()
    assert (body["configured"], body["adapter"], body["model"], body["voice_name"]) == (
        True,
        "gemini",
        "gemini-3.8-live",
        "Puck",
    )
    assert (body["key_last4"], body["updated_by"]) == ("0001", {"kind": "deploy"})
    assert ENV_KEY not in response.text


def test_testing_tries_the_form_without_saving(client, admin, probes):
    tried, _ = probes
    response = client.post(PATH + "/test", json=FORM)
    assert (response.status_code, response.json()) == (200, {"ok": True})
    assert tried == [ai_service.VoiceConfig("openai", "gpt-realtime", "marin", KEY)]
    assert saved() is None


def test_a_blank_key_tests_the_saved_one_for_the_same_service(client, admin, probes):
    tried, _ = probes
    from_env()
    for blank in ({}, {"api_key": None}, {"api_key": ""}):
        body = {"adapter": "gemini", "model": "gemini-3.8-live", "voice_name": "Kore", **blank}
        assert client.post(PATH + "/test", json=body).status_code == 200
    assert {c.api_key for c in tried} == {ENV_KEY}


def test_switching_service_needs_the_key_again(client, admin, probes):
    from_env()
    body = {"adapter": "openai", "model": "gpt-realtime", "voice_name": "marin", "api_key": ""}
    response = client.post(PATH + "/test", json=body)
    assert (response.status_code, response.json()["detail"]) == (422, "VOICE_AI_KEY_REQUIRED")
    assert probes[0] == []


@pytest.mark.parametrize(
    ("change", "code"),
    [
        ({"adapter": "elevenlabs"}, "VOICE_AI_ADAPTER_INVALID"),
        ({"model": "  "}, "VOICE_AI_MODEL_REQUIRED"),
        ({"model": "m" * 201}, "VOICE_AI_MODEL_INVALID"),
        ({"voice_name": "Puck"}, "VOICE_AI_VOICE_INVALID"),  # a Gemini voice on OpenAI
        ({"api_key": "x" * 501}, "VOICE_AI_KEY_MALFORMED"),
    ],
)
def test_field_errors_are_codes(client, admin, probes, change, code):
    response = client.post(PATH + "/test", json={**FORM, **change})
    assert (response.status_code, response.json()["detail"]) == (422, code)
    assert probes[0] == []


def test_a_malformed_body_does_not_echo_the_key(client, admin, caplog):
    caplog.set_level(logging.DEBUG)
    response = client.put(PATH, json={**FORM, "api_key": ["sk-echo-me-please-5555"]})
    assert response.status_code == 422
    assert "sk-echo-me-please-5555" not in response.text
    assert "sk-echo-me-please-5555" not in caplog.text


def test_a_failed_test_answers_with_its_kind(client, admin, probes):
    probes[1]["fail"] = "VOICE_AI_VOICE_NOT_FOUND"
    response = client.post(PATH + "/test", json=FORM)
    assert (response.status_code, response.json()["detail"]) == (424, "VOICE_AI_VOICE_NOT_FOUND")


def test_saving_tests_again_then_takes_effect_at_once(client, admin, probes):
    tried, _ = probes
    from_env()
    response = client.put(PATH, json=FORM)
    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["adapter"], body["voice_name"], body["key_last4"], body["updated_by"]) == (
        "openai",
        "marin",
        "7777",
        {"kind": "admin", "name": "fizzy"},
    )
    assert len(tried) == 1  # the backend tests it again; it does not trust the page
    assert saved() == ai_service.VoiceConfig("openai", "gpt-realtime", "marin", KEY)


def test_a_failed_save_changes_nothing(client, admin, probes):
    from_env()
    probes[1]["fail"] = "VOICE_AI_QUOTA"
    response = client.put(PATH, json=FORM)
    assert (response.status_code, response.json()["detail"]) == (424, "VOICE_AI_QUOTA")
    assert saved().adapter == "gemini"


def test_a_save_that_lands_during_the_test_wins_over_the_older_form(client, admin, probes):
    _, state = probes
    other = ai_service.VoiceConfig("gemini", "gemini-3.8-live", "Kore", "AIza-other-0002")

    def someone_else_saves():
        with storage.transaction() as db:
            ai_service.save_voice_profile(db, owner_id(), other, "someone")

    state["during"] = someone_else_saves
    response = client.put(PATH, json=FORM)
    assert (response.status_code, response.json()["detail"]) == (409, "VOICE_AI_CHANGED")
    assert saved() == other


def test_a_saved_key_is_never_in_any_response(client, admin, probes):
    client.put(PATH, json=FORM)
    for response in (client.get(PATH), client.get("/api/v2/admin/toggles")):
        assert KEY not in response.text


def test_the_voice_mode_switch_is_reported(client, admin):
    from_env()
    client.put(TOGGLE, json={"enabled": True})
    assert client.get(PATH).json()["voice_mode_enabled"] is True


def test_models_are_listed_for_the_chosen_service(client, admin, monkeypatch):
    asked = []

    async def fake(adapter, key):
        asked.append((adapter, key))
        return [ai_service.VoiceModel("gpt-realtime", "gpt-realtime")]

    monkeypatch.setattr(ai_service, "voice_models", fake)
    response = client.post(PATH + "/models", json={"adapter": "openai", "api_key": KEY})
    assert response.status_code == 200, response.text
    assert response.json() == {
        "models": [
            {
                "id": "gpt-realtime",
                "name": "gpt-realtime",
                "provider": None,
                "free": False,
                "effort_adjustable": False,
            }
        ]
    }
    from_env()
    client.post(PATH + "/models", json={"adapter": "gemini"})
    assert asked == [("openai", KEY), ("gemini", ENV_KEY)]
    response = client.post(PATH + "/models", json={"adapter": "openai"})
    assert (response.status_code, response.json()["detail"]) == (422, "VOICE_AI_KEY_REQUIRED")
