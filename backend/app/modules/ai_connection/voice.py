"""Teacher-owned realtime voice settings and provider form checks."""

import asyncio
from dataclasses import dataclass
from typing import cast

from sqlalchemy.orm import Session

from app.modules.ai_connection.contracts import ModelOption
from app.modules.ai_connection.service import KEY_LIMIT, MODEL_LIMIT, PROBE_SECONDS, blank
from app.modules.ai_providers import service as ai_service
from app.modules.ai_providers.contracts import clean_credential
from app.modules.course_management import service as course_service
from app.modules.platform.errors import DomainError

PREFIX = "AI_CONNECTION_VOICE"


def error(kind: str, status: int, prefix: str = PREFIX) -> DomainError:
    return DomainError(f"{prefix}_{kind}", status)


@dataclass(frozen=True)
class Draft:
    adapter: ai_service.VoiceAdapter
    model: str
    voice_name: str
    api_key: str | None


def _key(value: str | None, prefix: str) -> str | None:
    if blank(value):
        return None
    assert value is not None
    if len(value) > KEY_LIMIT:
        raise error("KEY_MALFORMED", 422, prefix)
    try:
        return clean_credential(value)
    except ValueError:
        raise error("KEY_MALFORMED", 422, prefix) from None


def check_fields(
    adapter: str,
    model: str,
    voice_name: str,
    api_key: str | None,
    *,
    prefix: str = PREFIX,
) -> Draft:
    adapter = adapter.strip()
    if adapter not in ai_service.VOICES:
        raise error("ADAPTER_INVALID", 422, prefix)
    model = model.strip()
    if not model:
        raise error("MODEL_REQUIRED", 422, prefix)
    if len(model) > MODEL_LIMIT:
        raise error("MODEL_INVALID", 422, prefix)
    voice_name = voice_name.strip()
    if voice_name not in ai_service.voices_for(cast(ai_service.VoiceAdapter, adapter), model):
        raise error("VOICE_INVALID", 422, prefix)
    return Draft(cast(ai_service.VoiceAdapter, adapter), model, voice_name, _key(api_key, prefix))


def check_source(adapter: str, api_key: str | None, *, prefix: str = PREFIX) -> Draft:
    adapter = adapter.strip()
    if adapter not in ai_service.VOICES:
        raise error("ADAPTER_INVALID", 422, prefix)
    return Draft(cast(ai_service.VoiceAdapter, adapter), "", "", _key(api_key, prefix))


def with_key(
    draft: Draft,
    stored: ai_service.TeacherVoiceSettings | ai_service.VoiceConfig | None,
    *,
    prefix: str = PREFIX,
) -> ai_service.VoiceConfig:
    stored_config = stored.config if isinstance(stored, ai_service.TeacherVoiceSettings) else stored
    key = draft.api_key or (
        stored_config.api_key if stored_config and stored_config.adapter == draft.adapter else None
    )
    if not key:
        raise error("KEY_REQUIRED", 422, prefix)
    return ai_service.VoiceConfig(draft.adapter, draft.model, draft.voice_name, key)


async def probe(config: ai_service.VoiceConfig, *, prefix: str = PREFIX) -> ai_service.VoiceConfig:
    kind = None
    try:
        async with asyncio.timeout(PROBE_SECONDS):
            await ai_service.probe_voice(config)
    except TimeoutError:
        kind = "TIMEOUT"
    except Exception as failure:  # noqa: BLE001 — provider exceptions can contain the key
        kind = ai_service.classify_voice_failure(config.adapter, failure)
    if kind:
        raise error(kind, 424, prefix)
    return config


async def models(adapter: str, api_key: str, *, prefix: str = PREFIX) -> list[ModelOption]:
    kind = None
    try:
        async with asyncio.timeout(PROBE_SECONDS):
            listed = await ai_service.voice_models(cast(ai_service.VoiceAdapter, adapter), api_key)
    except TimeoutError:
        kind, listed = "TIMEOUT", []
    except Exception as failure:  # noqa: BLE001
        try:
            kind = ai_service.classify_probe_failure(adapter, failure).removeprefix("SYSTEM_AI_")
        except Exception:  # noqa: BLE001
            kind = "UNREACHABLE"
        listed = []
    if kind:
        raise error(kind, 424, prefix)
    return [
        ModelOption(id=model.id, name=model.name, provider=None, free=False) for model in listed
    ]


def view(
    db: Session, owner_id: str, *, platform_enabled: bool, system_available: bool
) -> dict[str, object]:
    saved = ai_service.teacher_voice_settings(db, owner_id)
    voices, defaults = ai_service.voice_choices()
    return {
        "mode": saved.mode,
        "configured": saved.key_usable,
        "adapter": saved.config.adapter if saved.config else None,
        "model": saved.config.model if saved.config else None,
        "voice_name": saved.config.voice_name if saved.config else None,
        "key_last4": saved.key_last4,
        "key_usable": saved.key_usable,
        "platform_enabled": platform_enabled,
        "system_available": system_available,
        "voices": voices,
        "default_voices": defaults,
        "updated_at": saved.updated_at,
    }


def delete(db: Session, owner_id: str, expected_updated_at: float) -> None:
    if not ai_service.delete_teacher_voice_key(db, owner_id, expected_updated_at):
        raise error("CHANGED", 409)


def system_available(db: Session) -> bool:
    owner = course_service.practice_owner(db)
    return ai_service.usable_voice_config(db, owner.id) is not None
