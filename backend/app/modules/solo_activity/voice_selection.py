"""Select the voice connection for one attempt.

Private practice always uses the platform connection. A teacher selecting their own key does not
fall back to the platform connection if that key cannot be decrypted.
"""

from dataclasses import dataclass
from typing import Literal

from sqlalchemy.orm import Session

from app.modules.ai_providers.service import VoiceConfig
from app.modules.ai_providers import service as ai_service
from app.modules.course_management.repositories import Activity, Course
from app.modules.course_management import service as course_service
from app.modules.platform.toggles import toggle_enabled
from app.modules.solo_activity import practice_records
from app.modules.solo_activity.repositories import SoloAttempt


@dataclass(frozen=True)
class SelectedVoice:
    config: VoiceConfig | None
    source: Literal["system", "teacher"] | None
    counts_toward_daily_limit: bool


def select_voice(
    *,
    private_practice: bool,
    teacher_mode: str | None,
    teacher_voice: VoiceConfig | None,
    system_voice: VoiceConfig | None,
) -> SelectedVoice:
    if private_practice or teacher_mode != "own":
        return SelectedVoice(system_voice, "system" if system_voice else None, True)
    if teacher_voice is None:
        return SelectedVoice(None, None, False)
    return SelectedVoice(teacher_voice, "teacher", False)


def for_attempt(db: Session, attempt: SoloAttempt) -> SelectedVoice:
    activity = db.get(Activity, attempt.activity_id)
    course = db.get(Course, activity.course_id) if activity else None
    if course is None or not toggle_enabled(db, "voice_mode"):
        return SelectedVoice(None, None, False)
    private = practice_records.private_course_for_attempt(db, attempt.account_id, attempt.id)
    if private is not None:
        system = ai_service.usable_voice_config(db, course_service.practice_owner(db).id)
        return select_voice(
            private_practice=True, teacher_mode=None, teacher_voice=None, system_voice=system
        )
    settings = ai_service.teacher_voice_settings(db, course.owner_id)
    if settings.mode == "own":
        return select_voice(
            private_practice=False,
            teacher_mode=settings.mode,
            teacher_voice=settings.config,
            system_voice=None,
        )
    system = ai_service.usable_voice_config(db, course_service.practice_owner(db).id)
    return select_voice(
        private_practice=False,
        teacher_mode=settings.mode,
        teacher_voice=settings.config,
        system_voice=system,
    )
