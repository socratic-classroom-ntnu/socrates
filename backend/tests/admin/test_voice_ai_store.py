"""語音連線的儲存與讀取（後台 spec P43）：系統帳號底下第二筆連線，永遠不是預設連線。"""

import logging

from sqlalchemy import select

from app.modules.ai_providers import service as ai_service
from app.modules.ai_providers.repositories import AccountAISettings, ProviderProfile
from app.modules.course_management import service as course_service
from app.modules.platform import storage

OPENAI = ai_service.VoiceConfig("openai", "gpt-realtime", "marin", "sk-test-voice-1234")
GEMINI = ai_service.VoiceConfig("gemini", "gemini-3.8-live", "Puck", "AIza-test-voice-5678")
SYSTEM = ai_service.PlatformConfig("openrouter", "some/model", "sk-or-v1-system-0000", None)


def owner_id():
    with storage.transaction() as db:
        return course_service.practice_owner(db).id


def voice_rows():
    with storage.transaction() as db:
        return db.scalars(
            select(ProviderProfile).where(ProviderProfile.name == ai_service.VOICE_PROFILE_NAME)
        ).all()


def test_saving_a_voice_connection_reads_back_usable(client):
    owner = owner_id()
    with storage.transaction() as db:
        ai_service.save_voice_profile(db, owner, OPENAI, "admin-1")
    with storage.transaction() as db:
        assert ai_service.usable_voice_config(db, owner) == OPENAI
        row = ai_service.voice_profile(db, owner)
        assert row is not None
        assert row.secret_last4 == "1234"
        assert row.adapter == "openai"
        assert row.default_model == "gpt-realtime"
        assert row.metadata_json["voice_name"] == "marin"
        assert ai_service.platform_author(row) == "admin-1"
        assert ai_service.usable_voice_profile(db, owner) is row


def test_the_voice_connection_never_becomes_the_default(client):
    owner = owner_id()
    with storage.transaction() as db:
        ai_service.save_platform_profile(db, owner, SYSTEM, "admin-1")
    with storage.transaction() as db:
        system_id = ai_service.platform_profile(db, owner).id
        ai_service.save_voice_profile(db, owner, GEMINI, "admin-1")
    with storage.transaction() as db:
        assert db.get(AccountAISettings, owner).default_profile_id == system_id
        assert ai_service.platform_profile(db, owner).id == system_id
        assert ai_service.usable_platform_config(db, owner) == SYSTEM


def test_a_voice_connection_saved_first_creates_no_default(client):
    owner = owner_id()
    with storage.transaction() as db:
        settings = db.get(AccountAISettings, owner)
        before = (settings.default_profile_id, settings.fallback_profile_id) if settings else None
        ai_service.save_voice_profile(db, owner, GEMINI, "deploy")
    with storage.transaction() as db:
        settings = db.get(AccountAISettings, owner)
        after = (settings.default_profile_id, settings.fallback_profile_id) if settings else None
        assert after == before
        voice_id = ai_service.voice_profile(db, owner).id
        assert voice_id not in (after or ())
        chain, _ = ai_service.resolve_owner_chain(db, owner, "socratic_tutor")
        assert all(binding.get("profile_id") != voice_id for binding in chain)
        assert ai_service.usable_platform_config(db, owner) is None


def test_saving_again_replaces_in_place(client):
    owner = owner_id()
    with storage.transaction() as db:
        ai_service.save_voice_profile(db, owner, GEMINI, "admin-1")
    with storage.transaction() as db:
        ai_service.save_voice_profile(db, owner, OPENAI, "admin-2")
    rows = voice_rows()
    assert len(rows) == 1
    with storage.transaction() as db:
        assert ai_service.usable_voice_config(db, owner) == OPENAI


def test_a_disabled_voice_connection_is_not_usable(client):
    owner = owner_id()
    with storage.transaction() as db:
        ai_service.save_voice_profile(db, owner, GEMINI, "admin-1")
        ai_service.voice_profile(db, owner).enabled = False
    with storage.transaction() as db:
        assert ai_service.usable_voice_config(db, owner) is None
        assert ai_service.usable_voice_profile(db, owner) is None
        assert ai_service.voice_profile(db, owner) is not None


def test_an_undecryptable_voice_connection_is_not_usable(client, caplog):
    owner = owner_id()
    with storage.transaction() as db:
        ai_service.save_voice_profile(db, owner, GEMINI, "admin-1")
        ai_service.voice_profile(db, owner).encrypted_secret = "damaged"
    with caplog.at_level(logging.WARNING), storage.transaction() as db:
        assert ai_service.usable_voice_config(db, owner) is None
    assert "語音" in caplog.text
    assert GEMINI.api_key not in caplog.text


def test_the_voice_lists_hold_each_default():
    for adapter, voice in ai_service.DEFAULT_VOICE.items():
        assert voice in ai_service.VOICES[adapter]
    assert ai_service.DEFAULT_VOICE == {"gemini": "Puck", "openai": "marin"}


# ---- 啟動時從 env 匯入（P43）-----------------------------------------------------------------

import threading  # noqa: E402

import pytest  # noqa: E402

from app.modules.app_shell import practice_startup  # noqa: E402
from tests.invariants.test_solo_attempt_row_lock import postgres_client  # noqa: E402, F401

ENV = {"VOICE_GEMINI_API_KEY": "AIza-from-the-deploy-0001"}


def test_the_env_reads_as_a_gemini_connection_with_the_old_defaults():
    assert ai_service.voice_profile_config({}) is None
    assert ai_service.voice_profile_config({"VOICE_GEMINI_API_KEY": "  "}) is None
    assert ai_service.voice_profile_config(ENV) == ai_service.VoiceConfig(
        "gemini", "gemini-3.8-live", "Puck", "AIza-from-the-deploy-0001"
    )
    custom = {**ENV, "VOICE_MODEL": "gemini-next-live", "VOICE_NAME": "Kore"}
    assert ai_service.voice_profile_config(custom) == ai_service.VoiceConfig(
        "gemini", "gemini-next-live", "Kore", "AIza-from-the-deploy-0001"
    )


def test_a_bad_voice_name_in_env_stops_startup_without_echoing_values():
    with pytest.raises(ValueError) as caught:
        ai_service.voice_profile_config({**ENV, "VOICE_NAME": "Nobody"})
    assert "VOICE_NAME" in str(caught.value)
    assert ENV["VOICE_GEMINI_API_KEY"] not in str(caught.value)
    assert "Nobody" not in str(caught.value)


def test_a_fresh_database_imports_the_env_as_deploy(client):
    practice_startup.prepare_voice(lambda: ai_service.voice_profile_config(ENV))
    owner = owner_id()
    with storage.transaction() as db:
        config = ai_service.usable_voice_config(db, owner)
        assert config == ai_service.VoiceConfig(
            "gemini", "gemini-3.8-live", "Puck", ENV["VOICE_GEMINI_API_KEY"]
        )
        assert ai_service.platform_author(ai_service.voice_profile(db, owner)) == "deploy"


def test_a_usable_connection_is_not_overwritten_and_env_is_not_read(client):
    owner = owner_id()
    with storage.transaction() as db:
        ai_service.save_voice_profile(db, owner, OPENAI, "admin-1")

    def must_not_read():
        raise AssertionError("env read although a usable connection exists")

    practice_startup.prepare_voice(must_not_read)
    with storage.transaction() as db:
        assert ai_service.usable_voice_config(db, owner) == OPENAI


def test_an_unusable_row_is_repaired_from_env(client):
    owner = owner_id()
    with storage.transaction() as db:
        ai_service.save_voice_profile(db, owner, OPENAI, "admin-1")
        ai_service.voice_profile(db, owner).enabled = False
    practice_startup.prepare_voice(lambda: ai_service.voice_profile_config(ENV))
    with storage.transaction() as db:
        assert ai_service.usable_voice_config(db, owner).adapter == "gemini"
    assert len(voice_rows()) == 1


def test_an_empty_env_leaves_the_connection_alone(client):
    owner = owner_id()
    with storage.transaction() as db:
        ai_service.save_voice_profile(db, owner, OPENAI, "admin-1")
    practice_startup.prepare_voice(lambda: ai_service.voice_profile_config({}))
    with storage.transaction() as db:
        assert ai_service.usable_voice_config(db, owner) == OPENAI


def test_two_imports_at_once_write_one_row(postgres_client):  # noqa: F811
    """Two real Postgres connections: the system account's row lock lets only one write."""
    owner_id()  # the system account exists before both start
    errors: list[BaseException] = []

    def run():
        try:
            practice_startup.prepare_voice(lambda: ai_service.voice_profile_config(ENV))
        except BaseException as failure:  # noqa: BLE001
            errors.append(failure)

    threads = [threading.Thread(target=run) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert errors == []
    assert len(voice_rows()) == 1
