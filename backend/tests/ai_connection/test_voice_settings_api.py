"""Teacher voice settings are private, encrypted, and saved only after a passing probe."""

import pytest

from app.modules.ai_connection import voice
from app.modules.ai_providers import service as ai_service
from app.modules.ai_providers.repositories import ProviderProfile, TeacherVoiceConnection
from app.modules.platform import storage
from app.modules.platform.errors import DomainError
from tests.course_management.conftest import user
from tests.solo_activity.voice_connection import connect_voice

PATH = "/api/v2/ai-settings/connection/voice"
KEY = "sk-teacher-voice-test-4A7K"
FORM = {"adapter": "openai", "model": "gpt-realtime", "voice_name": "marin", "api_key": KEY}


@pytest.fixture
def teacher(client):
    return user(client, "voice-owner", account_role="teacher")["id"]


@pytest.fixture
def probes(monkeypatch):
    tried = []

    async def succeed(config):
        tried.append(config)
        return config

    monkeypatch.setattr(voice, "probe", succeed)
    return tried


def test_teacher_settings_return_only_metadata_and_key_suffix(client, teacher):
    response = client.get(PATH)
    assert response.status_code == 200, response.text
    assert response.json()["mode"] == "system"
    assert response.json()["key_last4"] is None
    assert KEY not in response.text


def test_student_cannot_read_or_write_voice_settings(client, probes):
    user(client, "student")
    assert client.get(PATH).status_code == 403
    response = client.put(PATH, json=FORM)
    assert response.status_code == 403
    assert KEY not in response.text
    assert probes == []


def test_test_does_not_save_and_successful_put_saves_encrypted_key(client, teacher, probes):
    assert client.post(PATH + "/test", json=FORM).status_code == 200
    with storage.transaction() as db:
        assert db.get(TeacherVoiceConnection, teacher) is None
    response = client.put(PATH, json=FORM)
    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["mode"], body["adapter"], body["model"], body["voice_name"]) == (
        "own",
        "openai",
        "gpt-realtime",
        "marin",
    )
    assert body["key_last4"] == KEY[-4:]
    assert KEY not in response.text
    with storage.transaction() as db:
        row = db.get(TeacherVoiceConnection, teacher)
        assert row.encrypted_secret != KEY
        assert ai_service.teacher_voice_settings(db, teacher).config.api_key == KEY
        assert db.query(ProviderProfile).filter_by(owner_id=teacher).count() == 0
    listed = client.get("/api/v2/provider-profiles")
    assert listed.status_code == 200, listed.text
    assert KEY not in listed.text
    assert all(item["name"] != "語音平台連線" for item in listed.json())
    assert len(probes) == 2


def test_failed_probe_does_not_replace_saved_voice_connection(client, teacher, probes, monkeypatch):
    first = client.put(PATH, json=FORM)
    assert first.status_code == 200, first.text
    old = first.json()["key_last4"]

    async def fail(config):
        raise DomainError("AI_CONNECTION_VOICE_KEY_INVALID", 424)

    monkeypatch.setattr(voice, "probe", fail)
    replacement = {**FORM, "api_key": "sk-replacement-secret"}
    response = client.put(PATH, json=replacement)
    assert response.status_code == 424
    assert response.json() == {"detail": "AI_CONNECTION_VOICE_KEY_INVALID"}
    assert "sk-replacement-secret" not in response.text
    assert client.get(PATH).json()["key_last4"] == old


def test_switching_to_system_keeps_key_and_can_switch_back(client, teacher, probes):
    connect_voice()
    assert client.put(PATH, json=FORM).status_code == 200
    response = client.put(PATH + "/mode", json={"mode": "system"})
    assert response.status_code == 200, response.text
    assert (response.json()["mode"], response.json()["key_last4"]) == ("system", KEY[-4:])
    response = client.put(PATH + "/mode", json={"mode": "own"})
    assert response.status_code == 200, response.text
    assert response.json()["mode"] == "own"
