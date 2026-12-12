import pytest
from types import SimpleNamespace

from app.modules.ai_providers.service import VoiceConfig
from app.modules.course_management.repositories import Activity, Course
from app.modules.solo_activity import voice_selection
from app.modules.solo_activity.voice_selection import select_voice

SYSTEM = VoiceConfig("gemini", "system-model", "Puck", "system-key")
TEACHER = VoiceConfig("openai", "teacher-model", "marin", "teacher-key")


@pytest.mark.parametrize(
    ("private", "mode", "teacher", "system", "expected", "source", "limited"),
    [
        (False, "own", TEACHER, SYSTEM, TEACHER, "teacher", False),
        (False, "system", TEACHER, SYSTEM, SYSTEM, "system", True),
        (False, None, TEACHER, SYSTEM, SYSTEM, "system", True),
        (False, "own", None, SYSTEM, None, None, False),
        (False, "own", None, None, None, None, False),
        (False, "system", None, None, None, None, True),
        (True, "own", TEACHER, SYSTEM, SYSTEM, "system", True),
        (True, "own", TEACHER, None, None, None, True),
    ],
)
def test_voice_source_and_daily_limit(private, mode, teacher, system, expected, source, limited):
    selected = select_voice(
        private_practice=private,
        teacher_mode=mode,
        teacher_voice=teacher,
        system_voice=system,
    )
    assert selected.config == expected
    assert selected.source == source
    assert selected.counts_toward_daily_limit is limited


def test_teacher_voice_does_not_read_system_connection(monkeypatch):
    attempt = SimpleNamespace(activity_id="activity", account_id="student", id="attempt")
    activity = SimpleNamespace(course_id="course")
    course = SimpleNamespace(owner_id="teacher")

    class Db:
        def get(self, model, key):
            return {Activity: activity, Course: course}[model]

    monkeypatch.setattr(voice_selection, "toggle_enabled", lambda *_: True)
    monkeypatch.setattr(
        voice_selection.practice_records, "private_course_for_attempt", lambda *_: None
    )
    monkeypatch.setattr(
        voice_selection.ai_service,
        "teacher_voice_settings",
        lambda *_: SimpleNamespace(mode="own", config=TEACHER),
    )

    def no_system_lookup(*_):
        raise AssertionError("teacher voice must not depend on system configuration")

    monkeypatch.setattr(voice_selection.ai_service, "usable_voice_config", no_system_lookup)

    selected = voice_selection.for_attempt(Db(), attempt)
    assert selected.config == TEACHER
    assert selected.source == "teacher"
    assert selected.counts_toward_daily_limit is False
