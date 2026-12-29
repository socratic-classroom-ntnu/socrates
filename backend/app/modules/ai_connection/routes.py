"""The teacher's AI 連線設定 under /ai-settings/connection (teacher accounts only).

The URL check (DNS) and every provider call run between two transactions, never inside one.
"""

from fastapi import APIRouter, Query, Request

from app.modules.ai_connection import connection, usage, voice
from app.modules.ai_connection import service as checks
from app.modules.ai_connection.contracts import (
    AIConnectionInput,
    AIConnectionModeInput,
    AIConnectionModelsInput,
    AIConnectionModelsView,
    AIConnectionTestView,
    AIConnectionUsageView,
    AIConnectionView,
    VoiceConnectionInput,
    VoiceConnectionModeInput,
    VoiceConnectionModelsInput,
    VoiceConnectionModelsView,
    VoiceConnectionView,
)
from app.modules.ai_providers import service as ai_service
from app.modules.identity_access.service import account
from app.modules.platform.storage import transaction
from app.modules.platform.toggles import toggle_enabled

router = APIRouter(prefix="/ai-settings/connection", tags=["ai-connection"])


def _teacher(db, request: Request, *, mutation: bool) -> str:
    current, _ = account(db, request, mutation)
    connection.require_teacher(current)
    return current.id


@router.get("", response_model=AIConnectionView)
def get_connection(request: Request) -> AIConnectionView:
    with transaction() as db:
        return connection.view(db, _teacher(db, request, mutation=False))


@router.post("/test", response_model=AIConnectionTestView)
async def test_connection(body: AIConnectionInput, request: Request) -> AIConnectionTestView:
    """Test only; nothing is saved."""
    with transaction() as db:
        owner_id = _teacher(db, request, mutation=True)
        stored = connection.current(db, owner_id).stored
    form = connection.check_form(body)
    await checks.probe(
        checks.with_key(form.draft, stored, prefix=connection.PREFIX),
        owner_id,
        prefix=connection.PREFIX,
    )
    return AIConnectionTestView()


@router.put("", response_model=AIConnectionView)
async def put_connection(body: AIConnectionInput, request: Request) -> AIConnectionView:
    """Test, and save only when the test passes; a failure leaves the connection as it was."""
    with transaction() as db:
        owner_id = _teacher(db, request, mutation=True)
        form = connection.check_form(body)
        before = connection.current(db, owner_id)
        connection.check_name_free(db, owner_id, form, before.kept_row(form.draft))
    config = await checks.probe(
        checks.with_key(form.draft, before.stored, prefix=connection.PREFIX),
        owner_id,
        prefix=connection.PREFIX,
    )
    with transaction() as db:
        # Checked again: the account is read anew after the test.
        _teacher(db, request, mutation=True)
        connection.save(db, owner_id, form, config, before.seen)
    with transaction() as db:
        return connection.view(db, owner_id)


@router.delete("", response_model=AIConnectionView)
def delete_connection(
    request: Request, expected_updated_at: float = Query(...)
) -> AIConnectionView:
    with transaction() as db:
        owner_id = _teacher(db, request, mutation=True)
        connection.delete(db, owner_id, expected_updated_at)
        return connection.view(db, owner_id)


@router.put("/mode", response_model=AIConnectionView)
def put_mode(body: AIConnectionModeInput, request: Request) -> AIConnectionView:
    """Switch between 系統提供 and the teacher's kept connection; nothing is sent to a provider."""
    with transaction() as db:
        owner_id = _teacher(db, request, mutation=True)
        connection.switch(db, owner_id, body.mode)
    with transaction() as db:
        return connection.view(db, owner_id)


@router.post("/models", response_model=AIConnectionModelsView)
async def list_models(body: AIConnectionModelsInput, request: Request) -> AIConnectionModelsView:
    """The models the form's service offers; a blank key lists with the saved one."""
    with transaction() as db:
        owner_id = _teacher(db, request, mutation=True)
        stored = connection.current(db, owner_id).stored
    draft = connection.check_source(body)
    config = checks.with_key(draft, stored, prefix=connection.PREFIX)
    return AIConnectionModelsView(
        models=await checks.models(
            config, owner_id, prefix=connection.PREFIX, openrouter_reasoning=True
        )
    )


@router.get("/usage", response_model=AIConnectionUsageView)
async def get_usage(request: Request) -> AIConnectionUsageView:
    """我的用量 of the teacher's connection in use; asked anew on every call (no polling)."""
    with transaction() as db:
        owner_id = _teacher(db, request, mutation=False)
        config = connection.usage_config(db, owner_id)
    return await usage.ask(config, owner_id)


def _voice_view(db, owner_id: str) -> VoiceConnectionView:
    enabled = toggle_enabled(db, "voice_mode")
    system_ready = voice.system_available(db)
    return VoiceConnectionView.model_validate(
        voice.view(db, owner_id, platform_enabled=enabled, system_available=system_ready)
    )


@router.get("/voice", response_model=VoiceConnectionView)
def get_voice_connection(request: Request) -> VoiceConnectionView:
    with transaction() as db:
        return _voice_view(db, _teacher(db, request, mutation=False))


@router.post("/voice/test", response_model=AIConnectionTestView)
async def test_voice_connection(
    body: VoiceConnectionInput, request: Request
) -> AIConnectionTestView:
    with transaction() as db:
        owner_id = _teacher(db, request, mutation=True)
        before = ai_owner_voice(db, owner_id)
    draft = voice.check_fields(body.adapter, body.model, body.voice_name, body.api_key)
    await voice.probe(voice.with_key(draft, before))
    return AIConnectionTestView()


@router.put("/voice", response_model=VoiceConnectionView)
async def put_voice_connection(body: VoiceConnectionInput, request: Request) -> VoiceConnectionView:
    with transaction() as db:
        owner_id = _teacher(db, request, mutation=True)
        before = ai_owner_voice(db, owner_id)
    draft = voice.check_fields(body.adapter, body.model, body.voice_name, body.api_key)
    config = await voice.probe(voice.with_key(draft, before))
    with transaction() as db:
        owner_id = _teacher(db, request, mutation=True)
        ai_service.save_teacher_voice(db, owner_id, config, seen=before.updated_at)
    with transaction() as db:
        return _voice_view(db, owner_id)


@router.delete("/voice", response_model=VoiceConnectionView)
def delete_voice_connection(
    request: Request, expected_updated_at: float = Query(...)
) -> VoiceConnectionView:
    with transaction() as db:
        owner_id = _teacher(db, request, mutation=True)
        voice.delete(db, owner_id, expected_updated_at)
        return _voice_view(db, owner_id)


@router.put("/voice/mode", response_model=VoiceConnectionView)
def put_voice_mode(body: VoiceConnectionModeInput, request: Request) -> VoiceConnectionView:
    with transaction() as db:
        owner_id = _teacher(db, request, mutation=True)
        if body.mode == "system" and not voice.system_available(db):
            raise voice.error("SYSTEM_UNAVAILABLE", 409)
        ai_service.set_teacher_voice_mode(db, owner_id, body.mode)
    with transaction() as db:
        return _voice_view(db, owner_id)


@router.post("/voice/models", response_model=VoiceConnectionModelsView)
async def list_voice_models(
    body: VoiceConnectionModelsInput, request: Request
) -> VoiceConnectionModelsView:
    with transaction() as db:
        owner_id = _teacher(db, request, mutation=True)
        before = ai_owner_voice(db, owner_id)
    draft = voice.check_source(body.adapter, body.api_key)
    config = voice.with_key(draft, before)
    return VoiceConnectionModelsView(models=await voice.models(config.adapter, config.api_key))


def ai_owner_voice(db, owner_id: str):
    return ai_service.teacher_voice_settings(db, owner_id)
