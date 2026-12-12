"""Test helpers: give the system account a voice connection, or take it away (後台 spec P43)."""

from app.modules.ai_providers import service as ai_service
from app.modules.course_management import service as course_service
from app.modules.platform import storage

GEMINI = ai_service.VoiceConfig("gemini", "voice-model", "Puck", "AIza-test-voice-key")


def connect_voice(config: ai_service.VoiceConfig = GEMINI) -> None:
    with storage.transaction() as db:
        owner = course_service.practice_owner(db).id
        ai_service.save_voice_profile(db, owner, config, "admin")


def drop_voice() -> None:
    """Disable the voice connection, as if its key stopped working."""
    with storage.transaction() as db:
        owner = course_service.practice_owner(db).id
        row = ai_service.voice_profile(db, owner)
        if row is not None:
            row.enabled = False
