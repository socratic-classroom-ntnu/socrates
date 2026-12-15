"""後台「語音連線」(spec P42–P49): the form checks, the test, the model list, reading and saving.

The connection itself (storage, the env import, opening a session, sorting a failure) lives in
ai-providers; this page answers with its own `VOICE_AI_*` codes, like the 系統 AI page does with
`SYSTEM_AI_*`. Provider calls happen between transactions, never inside one.
"""

from __future__ import annotations

import time
from typing import cast

from sqlalchemy.orm import Session

from app.modules.admin.contracts import AdminAuthor, DeployAuthor, VoiceAIView
from app.modules.ai_connection.contracts import ModelOption
from app.modules.ai_connection import service as connection_service
from app.modules.ai_providers import service as ai_service
from app.modules.course_management import service as course_service
from app.modules.identity_access.repositories import Account
from app.modules.platform.errors import DomainError
from app.modules.platform.toggles import toggle_enabled

PREFIX = "VOICE_AI"


def _error(kind: str, status: int) -> DomainError:
    return DomainError(f"{PREFIX}_{kind}", status)


def check_fields(
    adapter: str, model: str, voice_name: str, api_key: str | None
) -> connection_service.VoiceDraft:
    return cast(
        "connection_service.VoiceDraft",
        connection_service.check_voice_fields(adapter, model, voice_name, api_key, prefix=PREFIX),
    )


def check_source(adapter: str, api_key: str | None) -> connection_service.VoiceDraft:
    return cast(
        "connection_service.VoiceDraft",
        connection_service.check_voice_source(adapter, api_key, prefix=PREFIX),
    )


def with_key(
    draft: connection_service.VoiceDraft, stored: ai_service.VoiceConfig | None
) -> ai_service.VoiceConfig:
    return connection_service.voice_with_key(draft, stored, prefix=PREFIX)


async def probe(config: ai_service.VoiceConfig) -> ai_service.VoiceConfig:
    return await connection_service.probe_voice_connection(config, prefix=PREFIX)


async def models(adapter: ai_service.VoiceAdapter, api_key: str) -> list[ModelOption]:
    listed = await connection_service.list_voice_models(adapter, api_key, prefix=PREFIX)
    return [
        ModelOption(id=model.id, name=model.name, provider=None, free=False) for model in listed
    ]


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


def delete(db: Session, actor_id: str, seen: float) -> None:
    """Forget the saved voice key; the timestamp prevents deleting a newer admin's change."""
    owner = course_service.lock_practice_owner(db)
    row = ai_service.voice_profile(db, owner.id)
    if row is None or row.updated_at != seen:
        raise _error("CHANGED", 409)
    row.enabled = False
    row.encrypted_secret = None
    row.secret_last4 = None
    row.updated_at = time.time()
    row.metadata_json = {
        **(row.metadata_json or {}),
        "admin_deleted": True,
        "updated_by_account_id": actor_id,
    }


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
