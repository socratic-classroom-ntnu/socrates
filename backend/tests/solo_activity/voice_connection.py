"""Test helpers: give the system account a voice connection, or take it away (後台 spec P43)."""

import threading
from contextlib import contextmanager

from app.modules.ai_providers import service as ai_service
from app.modules.course_management import service as course_service
from app.modules.platform import storage

GEMINI = ai_service.VoiceConfig("gemini", "voice-model", "Puck", "AIza-test-voice-key")


class OneAtATime:
    """On SQLite every thread shares one connection, so the relay's look at the attempt and a reply
    being saved in another thread would read each other's rows: here they queue. PostgreSQL gives
    each transaction its own connection and needs nothing. The next storage.configure undoes it."""

    def __init__(self, factory):
        self.factory, self.lock = factory, threading.RLock()

    @contextmanager
    def begin(self):
        with self.lock, self.factory.begin() as db:
            yield db


def connect_voice(config: ai_service.VoiceConfig = GEMINI) -> None:
    if storage.engine().dialect.name == "sqlite" and not isinstance(storage._FACTORY, OneAtATime):
        storage._FACTORY = OneAtATime(storage._FACTORY)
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
