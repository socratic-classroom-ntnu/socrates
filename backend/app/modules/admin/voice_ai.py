"""後台「語音連線」(spec P42–P49): the form checks, the test, the model list, reading and saving.

The connection itself (storage, the env import, opening a session, sorting a failure) lives in
ai-providers; this page answers with its own `VOICE_AI_*` codes, like the 系統 AI page does with
`SYSTEM_AI_*`. Provider calls happen between transactions, never inside one.
"""

import asyncio
from dataclasses import dataclass
from typing import cast

from sqlalchemy.orm import Session

from app.modules.admin.contracts import AdminAuthor, DeployAuthor, VoiceAIView
from app.modules.ai_connection.contracts import ModelOption
from app.modules.ai_connection.service import KEY_LIMIT, MODEL_LIMIT, PROBE_SECONDS, blank
from app.modules.ai_providers import service as ai_service
from app.modules.ai_providers.contracts import clean_credential
from app.modules.course_management import service as course_service
from app.modules.identity_access.repositories import Account
from app.modules.platform.errors import DomainError
from app.modules.platform.toggles import toggle_enabled

PREFIX = "VOICE_AI"


def _error(kind: str, status: int) -> DomainError:
    return DomainError(f"{PREFIX}_{kind}", status)


@dataclass(frozen=True)
class VoiceDraft:
    """The form after the checks that need no database and no network; `api_key` None = keep
    the stored key, only for the same service (P44)."""

    adapter: ai_service.VoiceAdapter
    model: str
    voice_name: str
    api_key: str | None


def _adapter(value: str) -> ai_service.VoiceAdapter:
    adapter = value.strip()
    if adapter not in ai_service.VOICES:
        raise _error("ADAPTER_INVALID", 422)
    return cast(ai_service.VoiceAdapter, adapter)


def _key(value: str | None) -> str | None:
    if blank(value):
        return None
    assert value is not None
    if len(value) > KEY_LIMIT:
        raise _error("KEY_MALFORMED", 422)
    try:
        return clean_credential(value)
    except ValueError:
        raise _error("KEY_MALFORMED", 422) from None


def check_fields(adapter: str, model: str, voice_name: str, api_key: str | None) -> VoiceDraft:
    service = _adapter(adapter)
    key = _key(api_key)
    model = model.strip()
    if not model:
        raise _error("MODEL_REQUIRED", 422)
    if len(model) > MODEL_LIMIT:
        raise _error("MODEL_INVALID", 422)
    voice = voice_name.strip()
    if voice not in ai_service.VOICES[service]:
        raise _error("VOICE_INVALID", 422)
    return VoiceDraft(service, model, voice, key)


def check_source(adapter: str, api_key: str | None) -> VoiceDraft:
    """The service and key checks the model list needs."""
    return VoiceDraft(_adapter(adapter), "", "", _key(api_key))


def with_key(draft: VoiceDraft, stored: ai_service.VoiceConfig | None) -> ai_service.VoiceConfig:
    """A blank key means the saved one, and only for the same service: the saved key never goes
    to the other service (P44)."""
    same = stored is not None and stored.adapter == draft.adapter
    key = draft.api_key or (stored.api_key if stored is not None and same else None)
    if not key:
        raise _error("KEY_REQUIRED", 422)
    return ai_service.VoiceConfig(draft.adapter, draft.model, draft.voice_name, key)


async def probe(config: ai_service.VoiceConfig) -> ai_service.VoiceConfig:
    """Open a real session and close it (P45); any failure becomes one of the kinds (P46)."""
    kind: str | None = None
    try:
        async with asyncio.timeout(PROBE_SECONDS):
            await ai_service.probe_voice(config)
    except TimeoutError:
        kind = "TIMEOUT"
    except Exception as failure:  # noqa: BLE001 — every failure is sorted, none escapes raw
        kind = ai_service.classify_voice_failure(config.adapter, failure)
    # Raised out here so the provider's exception (which may quote the key) is not __context__.
    if kind is not None:
        raise _error(kind, 424)
    return config


async def models(adapter: ai_service.VoiceAdapter, api_key: str) -> list[ModelOption]:
    kind: str | None = None
    listed: list[ai_service.VoiceModel] = []
    try:
        async with asyncio.timeout(PROBE_SECONDS):
            listed = await ai_service.voice_models(adapter, api_key)
    except TimeoutError:
        kind = "TIMEOUT"
    except Exception as failure:  # noqa: BLE001
        try:
            code = ai_service.classify_probe_failure(adapter, failure)
            kind = code.removeprefix("SYSTEM_AI_")
        except Exception:  # noqa: BLE001 — an error body nobody foresaw is still unreachable
            kind = "UNREACHABLE"
    if kind is not None:
        raise _error(kind, 424)
    return [ModelOption(id=m.id, name=m.name, provider=None, free=False) for m in listed]


# ---- 讀取與寫入（transaction 內）----


def configured(db: Session) -> bool:
    """A usable voice connection: what voice mode and its switch need (P48)."""
    owner_id = course_service.practice_owner(db).id
    return ai_service.usable_voice_profile(db, owner_id) is not None


def current(db: Session) -> tuple[ai_service.VoiceConfig | None, float | None]:
    """The saved connection (for a blank form key) and when it was last written."""
    owner_id = course_service.practice_owner(db).id
    row = ai_service.voice_profile(db, owner_id)
    return ai_service.usable_voice_config(db, owner_id), (
        row.updated_at if row is not None else None
    )


def save(db: Session, config: ai_service.VoiceConfig, actor_id: str, seen: float | None) -> None:
    """Write a tested connection unless someone wrote it since `seen` (another admin's save or
    a startup import): theirs wins over a form tested against the older one."""
    owner = course_service.lock_practice_owner(db)
    row = ai_service.voice_profile(db, owner.id)
    if (row.updated_at if row is not None else None) != seen:
        raise _error("CHANGED", 409)
    ai_service.save_voice_profile(db, owner.id, config, actor_id)


def view(db: Session) -> VoiceAIView:
    enabled = toggle_enabled(db, "voice_mode")
    voices = {adapter: list(names) for adapter, names in ai_service.VOICES.items()}
    defaults = dict(ai_service.DEFAULT_VOICE)
    owner_id = course_service.practice_owner(db).id
    row = ai_service.usable_voice_profile(db, owner_id)
    config = ai_service.usable_voice_config(db, owner_id)
    if row is None or config is None:
        return VoiceAIView(
            configured=False,
            adapter=None,
            model=None,
            voice_name=None,
            key_last4=None,
            updated_at=None,
            updated_by=None,
            voice_mode_enabled=enabled,
            voices=voices,
            default_voices=defaults,
        )
    author = ai_service.platform_author(row)
    by: AdminAuthor | DeployAuthor = DeployAuthor()
    if author != ai_service.DEPLOY_AUTHOR:
        account = db.get(Account, author)
        by = AdminAuthor(name=account.username if account is not None else "—")
    return VoiceAIView(
        configured=True,
        adapter=config.adapter,
        model=config.model,
        voice_name=config.voice_name,
        key_last4=row.secret_last4,
        updated_at=row.updated_at,
        updated_by=by,
        voice_mode_enabled=enabled,
        voices=voices,
        default_voices=defaults,
    )
