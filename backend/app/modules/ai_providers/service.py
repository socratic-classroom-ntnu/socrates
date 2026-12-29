from __future__ import annotations
import base64
from copy import deepcopy
import json
import os
import secrets
import time
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Callable, Literal, cast
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import Request
from sqlalchemy import (
    delete,
    select,
)
import logging

from app.modules.platform.errors import DomainError
from app.modules.ai_providers.repositories import (
    AccountAISettings,
    DEFAULT_BUDGET,
    ProviderProfile,
    SessionProviderSecret,
    TeacherVoiceConnection,
)
from app.modules.identity_access.repositories import Account, LoginSession
from app.modules.ai_providers.repositories import CallAudit
from app.modules.platform.storage import digest, transaction
from app.modules.ai_providers import reasoning
from app.modules.ai_providers.contracts import (
    CreateProfile,
    Effort,
    SettingsUpdate,
    UpdateProfile,
)


logger = logging.getLogger(__name__)

DEFAULT_EFFORT = reasoning.DEFAULT_EFFORT

ROLE_KEYS = (
    "socratic_tutor",
    "ai_student",
    "dynamic_question",
    "question_summary",
    "class_summary",
    "personal_summary",
    "other_suggestion",
    "ai_script_authoring",
)


JOB_ROLE = {
    "focused_tutor": "socratic_tutor",
    "personal_tutor": "socratic_tutor",
    "llm_student_turn": "ai_student",
    "dynamic_question": "dynamic_question",
    "question_summary": "question_summary",
    "class_summary": "class_summary",
    "personal_summary": "personal_summary",
    "other_suggestion": "other_suggestion",
    "ai_script_authoring": "ai_script_authoring",
}


PROVIDER_OUTPUT_REASONS = frozenset(
    {
        "PROVIDER_EMPTY_CONTENT",
        "PROVIDER_OUTPUT_TRUNCATED",
        "PROVIDER_SCHEMA_MISMATCH",
        "SCRIPT_ASSIST_INVALID_OUTPUT",
    }
)


def provider_error_status(reason: str) -> int:
    """Keep typed provider errors in the application response body through the proxy."""
    if reason in PROVIDER_OUTPUT_REASONS:
        return 422
    if reason.startswith("PROVIDER_HTTP_"):
        return 424
    return 503


def record_direct_call_audit(
    *,
    actor_id: str,
    endpoint: str,
    role: str,
    binding: dict | None,
    state: str,
    audit: dict | None = None,
    reason_code: str | None = None,
    latency_ms: int | None = None,
    format_errors: list[dict] | None = None,
) -> dict:
    """Persist one interactive LLM attempt without requiring a classroom Job row.

    ``format_errors``: which fields of the reply broke the output format, as {try, path, rule} and
    never what was in them; a call that passed on its second try has them in its audit."""
    audit = deepcopy(audit or {})
    metadata = {
        "state": state,
        "endpoint": endpoint,
        "account_id": actor_id,
        "role": role,
        "provider": audit.get("provider") or (binding or {}).get("adapter"),
        "provider_profile_id": audit.get("provider_profile_id")
        or (binding or {}).get("profile_id"),
        "requested_model": audit.get("requested_model") or (binding or {}).get("model"),
        "actual_model": audit.get("actual_model"),
        "latency_ms": audit.get("latency_ms", latency_ms),
        "token_usage": deepcopy(audit.get("token_usage", {})),
        "reasoning_tokens": audit.get("reasoning_tokens"),
        "visible_output_tokens": audit.get("visible_output_tokens"),
        "output_budget_tokens": audit.get("output_budget_tokens"),
        "reasoning_budget_tokens": audit.get("reasoning_budget_tokens"),
        "reasoning_effort": audit.get("reasoning_effort"),
        "estimated_cost": audit.get("estimated_cost"),
        "voice_source": audit.get("voice_source"),
        "reason_code": reason_code,
        "format_errors": deepcopy(
            format_errors or (audit.get("iron_rules") or {}).get("format_errors") or []
        ),
        "recorded_at": time.time(),
    }
    with transaction() as db:
        row = CallAudit(job_id=None, metadata_json=metadata)
        db.add(row)
        db.flush()
        audit_id = row.id
    return {"audit_id": audit_id, **metadata}


DERIVED_VERSION = "derived-v1"


def _derived_key() -> bytes:
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF

    ikm = os.environ.get("DATABASE_URL", "").strip()
    if not ikm:
        raise DomainError("PROVIDER_KEY_SOURCE_REQUIRED", 503)
    return HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=b"socrates",
        info=b"socrates/provider-profiles/v1",
    ).derive(ikm.encode())


def _legacy_key() -> bytes | None:
    raw = os.environ.get("SOCRATES_PROVIDER_MASTER_KEY", "").strip()
    if not raw:
        return None
    try:
        key = base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4))
    except ValueError:
        return None
    return key if len(key) == 32 else None


def _master_key(version: str | None = None) -> tuple[bytes, str]:
    if version in (None, DERIVED_VERSION):
        return _derived_key(), DERIVED_VERSION
    legacy = _legacy_key()
    if legacy is None:
        raise DomainError("PROVIDER_CREDENTIAL_REENTRY_REQUIRED", 409)
    assert version is not None
    return legacy, version


def _seal(secret: str, *, profile_id: str, owner_id: str) -> tuple[str, str]:
    key, version = _master_key()
    nonce = secrets.token_bytes(12)
    aad = f"socrates-provider:{profile_id}:{owner_id}:{version}".encode()
    ciphertext = AESGCM(key).encrypt(nonce, secret.encode(), aad)
    payload = {
        "version": version,
        "nonce": base64.urlsafe_b64encode(nonce).decode().rstrip("="),
        "ciphertext": base64.urlsafe_b64encode(ciphertext).decode().rstrip("="),
    }
    return json.dumps(payload, separators=(",", ":")), version


def _open(payload: str, *, profile_id: str, owner_id: str) -> str:
    data = json.loads(payload)
    version = str(data.get("version") or DERIVED_VERSION)
    key, _ = _master_key(version)
    nonce = base64.urlsafe_b64decode(str(data["nonce"]) + "=" * (-len(str(data["nonce"])) % 4))
    ciphertext = base64.urlsafe_b64decode(
        str(data["ciphertext"]) + "=" * (-len(str(data["ciphertext"])) % 4)
    )
    aad = f"socrates-provider:{profile_id}:{owner_id}:{version}".encode()
    try:
        clear = AESGCM(key).decrypt(nonce, ciphertext, aad)
    except Exception as exc:
        raise DomainError("PROVIDER_CREDENTIAL_DECRYPTION", 503) from exc
    return clear.decode()


def account_from_request(db, request: Request, mutation=False):
    from app.modules.identity_access.service import account

    return account(db, request, mutation)


def ensure_profile_name_free(db, owner_id: str, name: str, keep_id: str | None = None) -> None:
    """同一個帳號的連線名稱不可重複（資料庫有 unique(owner_id, name)），先擋下來回 409。"""
    query = select(ProviderProfile.id).where(
        ProviderProfile.owner_id == owner_id, ProviderProfile.name == name
    )
    if keep_id is not None:
        query = query.where(ProviderProfile.id != keep_id)
    if db.scalar(query) is not None:
        raise DomainError("PROVIDER_PROFILE_NAME_TAKEN", 409)


def owned_profile(db, owner_id: str, profile_id: str, lock=False) -> ProviderProfile:
    query = select(ProviderProfile).where(
        ProviderProfile.id == profile_id,
        ProviderProfile.owner_id == owner_id,
    )
    if lock:
        query = query.with_for_update()
    row = db.scalar(query)
    if row is None:
        raise DomainError("PROVIDER_PROFILE_OWNER_REQUIRED", 404)
    return row


def request_session_hash(request: Request) -> str:
    from app.modules.identity_access import service as auth

    token = request.cookies.get(auth.COOKIE)
    if not token:
        raise DomainError("LOGIN_REQUIRED", 401)
    return digest(token)


def profile_view(row: ProviderProfile, *, has_session_secret=False) -> dict:
    return {
        "id": row.id,
        "name": row.name,
        "adapter": row.adapter,
        "base_url": row.base_url,
        "organization": row.organization,
        "project": row.project,
        "default_model": row.default_model,
        "credential_mode": row.credential_mode,
        "has_credential": bool(row.encrypted_secret) or has_session_secret,
        "secret_last4": row.secret_last4,
        "enabled": row.enabled,
        "metadata": row.metadata_json,
        "updated_at": row.updated_at,
    }


def validate_matrix(matrix: dict[str, str]) -> dict[str, str]:
    result = {}
    for key, model in matrix.items():
        if key not in ROLE_KEYS:
            raise DomainError("AI_ROLE_REQUIRED", 422)
        value = str(model).strip()
        if not value or len(value) > 200:
            raise DomainError("AI_MODEL_ID_REQUIRED", 422)
        result[key] = value
    return result


def validate_budget(value: dict[str, Any]) -> dict:
    result: dict[str, Any] = deepcopy(DEFAULT_BUDGET)
    result.update(value or {})
    result["max_calls"] = int(result["max_calls"])
    result["max_tokens"] = int(result["max_tokens"])
    if result["max_calls"] < 0 or result["max_tokens"] < 0:
        raise DomainError("AI_BUDGET_REQUIRED", 422)
    ceiling = result.get("estimated_cost_ceiling")
    result["estimated_cost_ceiling"] = None if ceiling is None or ceiling == "" else float(ceiling)
    result["fallback_policy"] = "owner-profile-then-deterministic"
    return result


def settings_view(row: AccountAISettings | None) -> dict:
    return {
        "default_profile_id": row.default_profile_id if row else None,
        "fallback_profile_id": row.fallback_profile_id if row else None,
        "model_matrix": deepcopy(row.model_matrix) if row else {},
        "budgets": deepcopy(row.budgets) if row else deepcopy(DEFAULT_BUDGET),
        "revision": row.revision if row else 0,
    }


def ensure_owner_profiles(db, owner_id: str, profile_ids: list[str | None]) -> None:
    for profile_id in profile_ids:
        if profile_id:
            owned_profile(db, owner_id, profile_id)


def store_credential(
    db,
    profile: ProviderProfile,
    session: LoginSession,
    credential: str,
    mode: str,
) -> None:
    encrypted, version = _seal(credential, profile_id=profile.id, owner_id=profile.owner_id)
    profile.credential_mode = mode
    profile.secret_last4 = credential[-4:]
    profile.key_version = version
    profile.updated_at = time.time()
    if mode == "PERSISTENT":
        profile.encrypted_secret = encrypted
        old = db.get(SessionProviderSecret, (profile.id, session.token_hash))
        if old:
            db.delete(old)
    else:
        profile.encrypted_secret = None
        row = db.get(SessionProviderSecret, (profile.id, session.token_hash))
        if row is None:
            row = SessionProviderSecret(
                profile_id=profile.id,
                session_token_hash=session.token_hash,
                encrypted_secret=encrypted,
                secret_last4=credential[-4:],
                key_version=version,
                expires_at=session.expires_at,
            )
            db.add(row)
        else:
            row.encrypted_secret = encrypted
            row.secret_last4 = credential[-4:]
            row.key_version = version
            row.expires_at = session.expires_at
            row.updated_at = time.time()


def profile_secret(
    db,
    profile: ProviderProfile,
    *,
    session_token_hash: str | None,
) -> str | None:
    if profile.credential_mode == "PERSISTENT" and profile.encrypted_secret:
        return _open(
            profile.encrypted_secret,
            profile_id=profile.id,
            owner_id=profile.owner_id,
        )
    if profile.credential_mode == "SESSION" and session_token_hash:
        row = db.get(SessionProviderSecret, (profile.id, session_token_hash))
        if row and row.expires_at > time.time():
            return _open(
                row.encrypted_secret,
                profile_id=profile.id,
                owner_id=profile.owner_id,
            )
    return None


def classroom_settings_view(ai: dict | None) -> dict:
    value = deepcopy(ai or {})
    value.pop("session_token_hash", None)
    value.setdefault("default_profile_id", None)
    value.setdefault("fallback_profile_id", None)
    value.setdefault("model_matrix", {})
    value.setdefault("scenario_overrides", {})
    value.setdefault("budgets", deepcopy(DEFAULT_BUDGET))
    value.setdefault("revision", 0)
    return value


def binding_from_profile(
    profile: ProviderProfile,
    *,
    secret: str,
    model: str,
    role: str,
    owner_id: str,
) -> dict:
    return {
        "profile_id": profile.id,
        "owner_id": owner_id,
        "adapter": profile.adapter,
        "base_url": profile.base_url,
        "organization": profile.organization,
        "project": profile.project,
        "model": model or profile.default_model,
        "secret": secret,
        "role": role,
        "metadata": deepcopy(profile.metadata_json),
    }


def public_binding(binding: dict) -> dict:
    return {key: value for key, value in binding.items() if key not in {"secret"}}


def merged_ai_settings(db, owner_id: str, classroom_ai: dict) -> tuple[dict, str | None]:
    """Classroom-level AI settings layered over the owner's account settings."""
    ai = deepcopy(classroom_ai)
    account_settings = db.get(AccountAISettings, owner_id)
    if account_settings is None:
        return ai, None
    fallback = settings_view(account_settings)
    merged = deepcopy(fallback)
    merged.update({key: value for key, value in ai.items() if value is not None})
    merged["model_matrix"] = {
        **fallback.get("model_matrix", {}),
        **ai.get("model_matrix", {}),
    }
    merged["budgets"] = {
        **fallback.get("budgets", {}),
        **ai.get("budgets", {}),
    }
    return merged, account_settings.session_token_hash


def _owner_bindings(
    db,
    owner_id: str,
    candidates: list[tuple[str, str | None]],
    session_hash: str | None,
    role: str,
) -> list[dict]:
    """Bindings for (profile_id, model) pairs the owner can use; disabled or keyless ones drop."""
    bindings = []
    for profile_id, model in candidates:
        profile = db.scalar(
            select(ProviderProfile).where(
                ProviderProfile.id == profile_id,
                ProviderProfile.owner_id == owner_id,
                ProviderProfile.enabled.is_(True),
            )
        )
        if profile is None:
            continue
        secret = profile_secret(db, profile, session_token_hash=session_hash)
        if not secret:
            continue
        bindings.append(
            binding_from_profile(
                profile,
                secret=secret,
                model=model or profile.default_model,
                role=role,
                owner_id=owner_id,
            )
        )
    return bindings


def resolve_owner_chain(db, owner_id: str, role: str) -> tuple[list[dict], dict]:
    """An owner's default then fallback profile with the role's model, outside any room.

    Used where the owner is not the requester (a course's teacher routes a student's solo
    dialogue), so SESSION secrets come from the session that last saved the settings, as in
    a room.
    """
    account_settings = db.get(AccountAISettings, owner_id)
    settings = settings_view(account_settings)
    session_hash = account_settings.session_token_hash if account_settings else None
    model = settings["model_matrix"].get(role)
    profile_ids: list[str] = []
    for candidate in (settings["default_profile_id"], settings["fallback_profile_id"]):
        if candidate and candidate not in profile_ids:
            profile_ids.append(candidate)
    bindings = _owner_bindings(
        db, owner_id, [(pid, model) for pid in profile_ids], session_hash, role
    )
    return bindings, {
        "owner_id": owner_id,
        "role": role,
        "budgets": validate_budget(settings.get("budgets", {})),
        "selected_profile_id": settings["default_profile_id"],
        "fallback_profile_id": settings["fallback_profile_id"],
        "requested_model": model,
    }


def resolve_provider_chain(
    db,
    owner_id: str,
    classroom_ai: dict,
    job_kind: str,
    context: dict,
) -> tuple[list[dict], dict]:
    """Provider bindings for one job; the caller supplies the classroom's AI settings."""
    settings, session_hash = merged_ai_settings(db, owner_id, classroom_ai)
    role = JOB_ROLE.get(job_kind, job_kind)
    model_matrix = settings.get("model_matrix", {})
    # A question's scenario_ai (lifted into the job context by the orchestrator) names one
    # profile+model pair; the fallback profile keeps the classroom/role model.
    scenario = context.get("scenario_ai") or {}
    profile_id = (
        context.get("provider_profile_id")
        or scenario.get("provider_profile_id")
        or settings.get("default_profile_id")
    )
    model = context.get("model") or scenario.get("model") or model_matrix.get(role)
    fallback_model = context.get("model") or model_matrix.get(role)
    fallback_id = settings.get("fallback_profile_id")
    profile_ids = []
    # When a question routes to its own profile, the classroom default still backs it up
    # (with the role model) before the fallback profile, so a removed or disabled override
    # profile degrades to 沿用課堂設定 instead of leaving the question without a tutor.
    backups = [settings.get("default_profile_id")] if scenario else []
    for candidate in [profile_id, *backups, fallback_id]:
        if candidate and candidate not in profile_ids:
            profile_ids.append(candidate)

    bindings = _owner_bindings(
        db,
        owner_id,
        [
            (candidate, model if candidate == profile_id else fallback_model)
            for candidate in profile_ids
        ],
        session_hash,
        role,
    )
    budgets = validate_budget(settings.get("budgets", {}))
    return bindings, {
        "owner_id": owner_id,
        "role": role,
        "budgets": budgets,
        "selected_profile_id": profile_id,
        "fallback_profile_id": fallback_id,
        "requested_model": model,
        "scenario_ai": bool(scenario),
    }


def resolve_request_chain(
    db,
    *,
    account: Account,
    session: LoginSession,
    role: str,
    classroom: tuple[str, dict] | None = None,
    model: str | None = None,
) -> tuple[list[dict], dict]:
    if classroom:
        owner_id, classroom_ai = classroom
        return resolve_provider_chain(db, owner_id, classroom_ai, role, {"model": model})
    settings = db.get(AccountAISettings, account.id)
    view = settings_view(settings)
    profile_ids = []
    for profile_id in [
        view.get("default_profile_id"),
        view.get("fallback_profile_id"),
    ]:
        if profile_id and profile_id not in profile_ids:
            profile_ids.append(profile_id)
    bindings = []
    for profile_id in profile_ids:
        profile = owned_profile(db, account.id, profile_id)
        if not profile.enabled:
            continue
        secret = profile_secret(db, profile, session_token_hash=session.token_hash)
        if secret:
            bindings.append(
                binding_from_profile(
                    profile,
                    secret=secret,
                    model=model or view.get("model_matrix", {}).get(role) or profile.default_model,
                    role=role,
                    owner_id=account.id,
                )
            )
    return bindings, {
        "owner_id": account.id,
        "role": role,
        "budgets": validate_budget(view.get("budgets", {})),
        "selected_profile_id": view.get("default_profile_id"),
        "fallback_profile_id": view.get("fallback_profile_id"),
        "requested_model": model or view.get("model_matrix", {}).get(role),
    }


# Other modules that store a provider profile id register a check here (wired by the app shell);
# a check returns the reason code that blocks deleting the profile, or None.
ProfileUsageCheck = Callable[[Any, str, str], "str | None"]
PROFILE_USAGE_CHECKS: list[ProfileUsageCheck] = []


def register_profile_usage_check(check: ProfileUsageCheck) -> None:
    if check not in PROFILE_USAGE_CHECKS:
        PROFILE_USAGE_CHECKS.append(check)


def profile_in_use(db, owner_id: str, profile_id: str) -> str | None:
    settings = db.get(AccountAISettings, owner_id)
    if settings and profile_id in {settings.default_profile_id, settings.fallback_profile_id}:
        return "PROVIDER_PROFILE_IN_ACCOUNT_SETTINGS"
    for check in PROFILE_USAGE_CHECKS:
        reason = check(db, owner_id, profile_id)
        if reason:
            return reason
    return None


# Public surface for other modules (they import from service, not from these files).
from app.modules.ai_providers.classroom_provider import (  # noqa: E402
    ProviderSchemaMismatch as ProviderSchemaMismatch,
    ProviderWait as ProviderWait,
)
from app.modules.ai_providers.embeddings import embed as embed  # noqa: E402


def supports_web_search(binding: dict) -> bool:
    """Whether provider_generate(..., web_search=...) can search on this connection."""
    from app.modules.ai_providers import classroom_gateway

    return classroom_gateway.supports_web_search(binding)


def provider_generate(*args: Any, **kwargs: Any) -> Any:
    """The provider call other modules may use; only llm_runtime.iron_rules calls it (test_iron_rules)."""
    from app.modules.ai_providers import classroom_gateway

    return classroom_gateway.generate(*args, **kwargs)


def list_provider_profiles(db, account, session):
    rows = db.scalars(
        select(ProviderProfile)
        .where(ProviderProfile.owner_id == account.id)
        .order_by(ProviderProfile.created_at)
    ).all()
    session_ids = {
        row.profile_id
        for row in db.scalars(
            select(SessionProviderSecret).where(
                SessionProviderSecret.session_token_hash == session.token_hash,
                SessionProviderSecret.expires_at > time.time(),
            )
        )
    }
    return [profile_view(row, has_session_secret=row.id in session_ids) for row in rows]


def create_provider_profile(db, account, session, body: CreateProfile):
    from app.modules.ai_providers.classroom_gateway import validate_base_url

    validated_base = (
        validate_base_url(body.adapter, body.base_url)
        if body.adapter == "openai-compatible"
        else body.base_url
    )
    ensure_profile_name_free(db, account.id, body.name.strip())
    row = ProviderProfile(
        owner_id=account.id,
        name=body.name.strip(),
        adapter=body.adapter,
        base_url=validated_base.strip() if validated_base else None,
        organization=body.organization,
        project=body.project,
        default_model=body.default_model.strip(),
        credential_mode=body.credential_mode,
    )
    db.add(row)
    db.flush()
    if body.credential:
        store_credential(
            db,
            row,
            session,
            body.credential,
            body.credential_mode,
        )
    return profile_view(row, has_session_secret=bool(body.credential))


def update_provider_profile(db, account, _, profile_id: str, body: UpdateProfile):
    row = owned_profile(db, account.id, profile_id, True)
    values = body.model_dump(exclude_unset=True)
    if "base_url" in values and row.adapter == "openai-compatible":
        from app.modules.ai_providers.classroom_gateway import validate_base_url

        values["base_url"] = validate_base_url(row.adapter, values["base_url"])
    for key, value in values.items():
        if key == "name" and value is not None:
            value = value.strip()
            ensure_profile_name_free(db, row.owner_id, value, keep_id=row.id)
        if key == "default_model" and value is not None:
            value = value.strip()
        if key == "base_url" and value is not None:
            value = value.strip()
        setattr(row, key, value)
    row.updated_at = time.time()
    return profile_view(row)


def update_account_ai_settings(db, account, session, body: SettingsUpdate):
    ensure_owner_profiles(
        db,
        account.id,
        [body.default_profile_id, body.fallback_profile_id],
    )
    row = db.get(AccountAISettings, account.id)
    if row is None:
        row = AccountAISettings(owner_id=account.id)
        db.add(row)
    row.default_profile_id = body.default_profile_id
    row.fallback_profile_id = body.fallback_profile_id
    row.model_matrix = validate_matrix(body.model_matrix)
    row.budgets = validate_budget(body.budgets)
    row.session_token_hash = session.token_hash
    row.revision = int(row.revision or 0) + 1
    row.updated_at = time.time()
    return settings_view(row)


# ---- 學生「我的對話」的平台連線（spec §10 M3） ----
# 金鑰由部署的環境變數帶入，啟動時寫成系統帳號的一組 PERSISTENT 連線設定並設為預設；
# 我的對話課程的擁有者是系統帳號，所以單人作答照舊走 resolve_owner_chain(course.owner_id)。

PLATFORM_PROFILE_NAME = "我的對話平台連線"


@dataclass(frozen=True)
class PlatformConfig:
    adapter: str
    model: str
    api_key: str
    base_url: str | None
    # 思考強度：低／中／高
    effort: Effort = reasoning.DEFAULT_EFFORT
    # What OpenRouter's list said about this model; None = not asked, judged by the model's id.
    effort_adjustable: bool | None = None


def _effort_metadata(config: PlatformConfig) -> dict[str, Any]:
    return reasoning.metadata(config.effort, config.model, config.effort_adjustable)


def profile_effort(row: ProviderProfile, model: str) -> tuple[Effort, bool]:
    """The connection's 思考強度, and whether `model` can be adjusted at all."""
    return (
        reasoning.saved_effort(row.metadata_json),
        reasoning.is_adjustable(row.adapter, model, row.metadata_json),
    )


def platform_profile_config(env: Mapping[str, str] | None = None) -> PlatformConfig | None:
    """Read SOCRATES_PRACTICE_LLM_*: None without a key; any invalid value raises ValueError so
    a misconfigured deploy fails at startup instead of at a student's first message."""
    from pydantic import ValidationError

    from app.modules.ai_providers.classroom_gateway import validate_base_url
    from app.modules.ai_providers.contracts import CreateProfile

    source = os.environ if env is None else env
    key = (source.get("SOCRATES_PRACTICE_LLM_API_KEY") or "").strip()
    if not key:
        return None
    base_url = (source.get("SOCRATES_PRACTICE_LLM_BASE_URL") or "").strip() or None
    invalid: list[str] = []
    try:
        body = CreateProfile(
            name=PLATFORM_PROFILE_NAME,
            adapter=(source.get("SOCRATES_PRACTICE_LLM_ADAPTER") or "openrouter"),
            default_model=(source.get("SOCRATES_PRACTICE_LLM_MODEL") or ""),
            credential=key,
            base_url=base_url,
        )
    except ValidationError as exc:
        # Field names and reasons only: the error's own text quotes the input, the key included,
        # and it would ride along as the traceback's cause (後台 spec P37).
        invalid = [
            f"{'.'.join(str(part) for part in error['loc'])}: {error['msg']}"
            for error in exc.errors(include_input=False, include_url=False)
        ]
    if invalid:
        raise ValueError("SOCRATES_PRACTICE_LLM_* 設定不合法：" + "；".join(invalid))
    if body.adapter == "openai-compatible":
        if not body.base_url:
            raise ValueError("SOCRATES_PRACTICE_LLM_BASE_URL：openai-compatible 一定要設")
        try:
            base_url = validate_base_url(body.adapter, body.base_url).strip()
        except DomainError as exc:
            raise ValueError(f"SOCRATES_PRACTICE_LLM_BASE_URL 不合法：{exc.code}") from exc
    elif body.base_url:
        raise ValueError("SOCRATES_PRACTICE_LLM_BASE_URL 只給 openai-compatible 用")
    assert body.credential is not None
    return PlatformConfig(
        adapter=body.adapter,
        model=body.default_model.strip(),
        api_key=body.credential,
        base_url=base_url if body.adapter == "openai-compatible" else None,
    )


def _find_platform_profile(db, owner_id: str) -> ProviderProfile | None:
    return db.scalar(
        select(ProviderProfile).where(
            ProviderProfile.owner_id == owner_id, ProviderProfile.name == PLATFORM_PROFILE_NAME
        )
    )


def upsert_platform_profile(db, owner_id: str, config: PlatformConfig) -> None:
    """Create or update the platform connection and make it the owner's default. Needs no login
    session (the system account cannot log in); a lost race with another worker re-reads."""
    from sqlalchemy.exc import IntegrityError

    row = _find_platform_profile(db, owner_id)
    if row is None:
        try:
            with db.begin_nested():
                row = ProviderProfile(
                    owner_id=owner_id,
                    name=PLATFORM_PROFILE_NAME,
                    adapter=config.adapter,
                    default_model=config.model,
                    credential_mode="PERSISTENT",
                )
                db.add(row)
        except IntegrityError:
            row = _find_platform_profile(db, owner_id)
            if row is None:
                raise
    row.adapter = config.adapter
    row.base_url = config.base_url
    row.default_model = config.model
    row.metadata_json = {**(row.metadata_json or {}), **_effort_metadata(config)}
    row.enabled = True
    row.credential_mode = "PERSISTENT"
    encrypted, version = _seal(config.api_key, profile_id=row.id, owner_id=owner_id)
    row.encrypted_secret = encrypted
    row.secret_last4 = config.api_key[-4:]
    row.key_version = version
    row.updated_at = time.time()
    settings = db.get(AccountAISettings, owner_id)
    if settings is None:
        try:
            with db.begin_nested():
                settings = AccountAISettings(owner_id=owner_id)
                db.add(settings)
        except IntegrityError:
            settings = db.get(AccountAISettings, owner_id)
            if settings is None:
                raise
    if settings.default_profile_id != row.id:
        settings.default_profile_id = row.id
        settings.revision = int(settings.revision or 0) + 1
        settings.updated_at = time.time()


DEPLOY_AUTHOR = "deploy"


def platform_profile(db, owner_id: str) -> ProviderProfile | None:
    """The 系統 AI connection row, usable or not."""
    return _find_platform_profile(db, owner_id)


def _usable_platform(db, owner_id: str) -> tuple[ProviderProfile, str] | None:
    """The 系統 AI row and its key when it can be used: present, enabled, and the key decrypts
    (後台 spec P30)."""
    row = _find_platform_profile(db, owner_id)
    if row is None or not row.enabled:
        return None
    try:
        secret = profile_secret(db, row, session_token_hash=None)
    except (DomainError, ValueError, KeyError, TypeError, AttributeError):
        # A key that no longer decrypts (master key rotated, ciphertext damaged) counts as no
        # connection: the 後台 can set a new one and startup can import the env again.
        logger.warning("系統 AI 的金鑰解不開，視為還沒設定（provider_profile %s）", row.id)
        return None
    return (row, secret) if secret else None


def usable_platform_profile(db, owner_id: str) -> ProviderProfile | None:
    found = _usable_platform(db, owner_id)
    return found[0] if found is not None else None


def usable_platform_config(db, owner_id: str) -> PlatformConfig | None:
    """The saved 系統 AI connection with its key, for a test or save that keeps the key."""
    found = _usable_platform(db, owner_id)
    if found is None:
        return None
    row, secret = found
    effort, _ = profile_effort(row, row.default_model)
    return PlatformConfig(row.adapter, row.default_model, secret, row.base_url, effort)


def platform_binding(db, owner_id: str, role: str) -> dict | None:
    """The 系統 AI as a binding for a teacher's course (spec P36): its own model, never a
    model_matrix (neither the teacher's nor the system account's)."""
    found = _usable_platform(db, owner_id)
    if found is None:
        return None
    row, secret = found
    binding = binding_from_profile(
        row, secret=secret, model=row.default_model, role=role, owner_id=owner_id
    )
    # Who saved it is the back office's business, not every call's audit.
    binding["metadata"].pop("updated_by_account_id", None)
    return binding


def platform_author(row: ProviderProfile) -> str:
    """Who saved the 系統 AI last: an admin's account id, or "deploy". A connection from before
    P30 has no author recorded; only the env could create it then, so it counts as deploy."""
    return str((row.metadata_json or {}).get("updated_by_account_id") or DEPLOY_AUTHOR)


def save_platform_profile(db, owner_id: str, config: PlatformConfig, updated_by: str) -> None:
    """Write the 系統 AI connection (enabled, the system account's default) and its author."""
    upsert_platform_profile(db, owner_id, config)
    row = _find_platform_profile(db, owner_id)
    assert row is not None
    # A new dict: the JSON column does not notice changes made in place.
    metadata = {**(row.metadata_json or {}), "updated_by_account_id": updated_by}
    metadata.pop("admin_deleted", None)
    row.metadata_json = metadata


# ---- 語音連線（後台 spec P43）：系統帳號底下第二筆連線，永遠不是任何人的預設連線 ----

VOICE_PROFILE_NAME = "語音平台連線"
VoiceAdapter = Literal["gemini", "openai"]
# The voices each realtime service offers by name (product names, not translated). Checked
# against Google's and OpenAI's published lists on 2026-12-04; a voice outside them is a field
# error before any call is made.
VOICES: dict[VoiceAdapter, tuple[str, ...]] = {
    "gemini": (
        "Zephyr",
        "Puck",
        "Charon",
        "Kore",
        "Fenrir",
        "Leda",
        "Orus",
        "Aoede",
        "Callirrhoe",
        "Autonoe",
        "Enceladus",
        "Iapetus",
        "Umbriel",
        "Algieba",
        "Despina",
        "Erinome",
        "Algenib",
        "Rasalgethi",
        "Laomedeia",
        "Achernar",
        "Alnilam",
        "Schedar",
        "Gacrux",
        "Pulcherrima",
        "Achird",
        "Zubenelgenubi",
        "Vindemiatrix",
        "Sadachbia",
        "Sadaltager",
        "Sulafat",
    ),  # fmt: skip
    "openai": (
        "alloy",
        "ash",
        "ballad",
        "coral",
        "echo",
        "sage",
        "shimmer",
        "verse",
        "marin",
        "cedar",
    ),  # fmt: skip
}
DEFAULT_VOICE: dict[VoiceAdapter, str] = {"gemini": "Puck", "openai": "marin"}
# OpenAI's GPT-Live models (gpt-live-*) take their own voice list; bailin and tanyang are the
# Chinese voices.
LIVE_VOICES: tuple[str, ...] = ("marin", "cedar", "coral", "ballad", "verse", "bailin", "tanyang")


def voices_for(adapter: VoiceAdapter, model: str) -> tuple[str, ...]:
    """The voices this connection's model can speak in."""
    if adapter == "openai" and openai_live.is_live_model(model):
        return LIVE_VOICES
    return VOICES[adapter]


def voice_choices() -> tuple[dict[str, list[str]], dict[str, str]]:
    """Voices and defaults for the settings pages: one entry per service, plus "openai_live" for
    the GPT-Live models."""
    voices = {str(adapter): list(names) for adapter, names in VOICES.items()}
    defaults = {str(adapter): name for adapter, name in DEFAULT_VOICE.items()}
    return (
        {**voices, "openai_live": list(LIVE_VOICES)},
        {**defaults, "openai_live": DEFAULT_VOICE["openai"]},
    )


@dataclass(frozen=True)
class VoiceConfig:
    adapter: VoiceAdapter
    model: str
    voice_name: str
    api_key: str


@dataclass(frozen=True)
class TeacherVoiceSettings:
    mode: Literal["system", "own"]
    config: VoiceConfig | None
    key_last4: str | None
    key_usable: bool
    updated_at: float | None


def teacher_voice_settings(db, owner_id: str) -> TeacherVoiceSettings:
    row = db.get(TeacherVoiceConnection, owner_id)
    if row is None:
        return TeacherVoiceSettings("system", None, None, False, None)
    config = None
    usable = False
    if row.encrypted_secret and row.adapter in VOICES and row.model and row.voice_name:
        try:
            secret = _open(
                row.encrypted_secret,
                profile_id=f"teacher-voice:{owner_id}",
                owner_id=owner_id,
            )
            if secret:
                config = VoiceConfig(row.adapter, row.model, row.voice_name, secret)
                usable = True
        except (DomainError, ValueError, KeyError, TypeError, AttributeError):
            logger.warning("老師語音連線金鑰無法解密（account %s）", owner_id)
    return TeacherVoiceSettings(
        row.mode if row.mode in ("system", "own") else "system",
        config,
        row.secret_last4,
        usable,
        row.updated_at,
    )


def save_teacher_voice(db, owner_id: str, config: VoiceConfig, *, seen: float | None) -> None:
    lock_owner(db, owner_id)
    row = db.get(TeacherVoiceConnection, owner_id)
    if (row.updated_at if row else None) != seen:
        raise DomainError("AI_CONNECTION_VOICE_CHANGED", 409)
    if row is None:
        row = TeacherVoiceConnection(owner_id=owner_id, mode="own")
        db.add(row)
    encrypted, version = _seal(
        config.api_key, profile_id=f"teacher-voice:{owner_id}", owner_id=owner_id
    )
    row.mode = "own"
    row.adapter = config.adapter
    row.model = config.model
    row.voice_name = config.voice_name
    row.encrypted_secret = encrypted
    row.secret_last4 = config.api_key[-4:]
    row.key_version = version
    row.updated_at = time.time()
    db.flush()


def delete_teacher_voice_key(db, owner_id: str, expected_updated_at: float) -> bool:
    """Forget the teacher's voice key and switch to system mode if this row is unchanged."""
    lock_owner(db, owner_id)
    row = db.get(TeacherVoiceConnection, owner_id)
    if row is None or row.updated_at != expected_updated_at:
        return False
    row.mode = "system"
    row.encrypted_secret = None
    row.secret_last4 = None
    row.key_version = "v1"
    row.updated_at = time.time()
    db.flush()
    return True


def set_teacher_voice_mode(db, owner_id: str, mode: Literal["system", "own"]) -> None:
    lock_owner(db, owner_id)
    row = db.get(TeacherVoiceConnection, owner_id)
    if mode == "own" and (row is None or not teacher_voice_settings(db, owner_id).key_usable):
        raise DomainError("AI_CONNECTION_VOICE_NO_KEPT_KEY", 409)
    if row is None:
        row = TeacherVoiceConnection(owner_id=owner_id)
        db.add(row)
    row.mode = mode
    row.updated_at = time.time()
    db.flush()


def voice_profile_config(env: Mapping[str, str] | None = None) -> VoiceConfig | None:
    """Read VOICE_GEMINI_API_KEY (+ VOICE_MODEL, VOICE_NAME): None without a key. The env only
    ever holds a Gemini connection; OpenAI is set in the 後台. A voice that Gemini does not offer
    raises ValueError naming the variable only, so a bad deploy stops at startup."""
    source = os.environ if env is None else env
    key = (source.get("VOICE_GEMINI_API_KEY") or "").strip()
    if not key:
        return None
    model = (source.get("VOICE_MODEL") or "").strip() or "gemini-3.8-live"
    voice = (source.get("VOICE_NAME") or "").strip() or DEFAULT_VOICE["gemini"]
    if voice not in VOICES["gemini"]:
        raise ValueError("VOICE_NAME 不是 Gemini Live 提供的聲音")
    return VoiceConfig("gemini", model, voice, key)


def _find_voice_profile(db, owner_id: str) -> ProviderProfile | None:
    return db.scalar(
        select(ProviderProfile).where(
            ProviderProfile.owner_id == owner_id, ProviderProfile.name == VOICE_PROFILE_NAME
        )
    )


def voice_profile(db, owner_id: str) -> ProviderProfile | None:
    """The voice connection row, usable or not."""
    return _find_voice_profile(db, owner_id)


def _usable_voice(db, owner_id: str) -> tuple[ProviderProfile, str] | None:
    """The voice row and its key when present, enabled and decryptable (same rule as P30)."""
    row = _find_voice_profile(db, owner_id)
    if row is None or not row.enabled:
        return None
    try:
        secret = profile_secret(db, row, session_token_hash=None)
    except (DomainError, ValueError, KeyError, TypeError, AttributeError):
        logger.warning("語音連線的金鑰解不開，視為還沒設定（provider_profile %s）", row.id)
        return None
    return (row, secret) if secret else None


def usable_voice_profile(db, owner_id: str) -> ProviderProfile | None:
    found = _usable_voice(db, owner_id)
    return found[0] if found is not None else None


def usable_voice_config(db, owner_id: str) -> VoiceConfig | None:
    found = _usable_voice(db, owner_id)
    if found is None:
        return None
    row, secret = found
    adapter = cast(VoiceAdapter, row.adapter)
    voice = str((row.metadata_json or {}).get("voice_name") or DEFAULT_VOICE[adapter])
    return VoiceConfig(adapter, row.default_model, voice, secret)


def save_voice_profile(db, owner_id: str, config: VoiceConfig, updated_by: str) -> None:
    """Create or replace the voice connection. Unlike the 系統 AI it never touches the owner's
    AccountAISettings, so no text call can ever resolve to it."""
    from sqlalchemy.exc import IntegrityError

    row = _find_voice_profile(db, owner_id)
    if row is None:
        try:
            with db.begin_nested():
                row = ProviderProfile(
                    owner_id=owner_id,
                    name=VOICE_PROFILE_NAME,
                    adapter=config.adapter,
                    default_model=config.model,
                    credential_mode="PERSISTENT",
                )
                db.add(row)
        except IntegrityError:
            row = _find_voice_profile(db, owner_id)
            if row is None:
                raise
    row.adapter = config.adapter
    row.base_url = None
    row.default_model = config.model
    row.enabled = True
    row.credential_mode = "PERSISTENT"
    encrypted, version = _seal(config.api_key, profile_id=row.id, owner_id=owner_id)
    row.encrypted_secret = encrypted
    row.secret_last4 = config.api_key[-4:]
    row.key_version = version
    row.updated_at = time.time()
    # A new dict: the JSON column does not notice changes made in place.
    metadata = {
        **(row.metadata_json or {}),
        "voice_name": config.voice_name,
        "updated_by_account_id": updated_by,
    }
    metadata.pop("admin_deleted", None)
    row.metadata_json = metadata


# ---- 後台「系統 AI」的測試連線（後台 spec P32、P33、P37）：admin 只從這裡取用 ----


def probe_binding(config: PlatformConfig, owner_id: str) -> dict:
    """A one-off binding for a connection test: nothing is stored, so there is no profile id."""
    return {
        "profile_id": None,
        "owner_id": owner_id,
        "adapter": config.adapter,
        "base_url": config.base_url,
        "organization": None,
        "project": None,
        "model": config.model,
        "secret": config.api_key,
        "role": "connection_probe",
        # The test is sent exactly as the saved connection will be used.
        "metadata": _effort_metadata(config),
    }


async def openrouter_key_info(binding: dict) -> Any:
    """OpenRouter's /key for this binding's key (raises the gateway's usual errors)."""
    from app.modules.ai_providers import classroom_gateway

    response = await classroom_gateway._bounded_request(binding, method="GET", path="/key")
    try:
        return response.json()
    except ValueError:
        return None


def openrouter_key_quota(body: Any) -> bool:
    from app.modules.ai_providers import probe_errors

    return probe_errors.openrouter_key_quota(body)


def classify_probe_failure(adapter: str, failure: BaseException) -> str:
    from app.modules.ai_providers import probe_errors

    return probe_errors.classify(adapter, failure)


def check_base_url(adapter: str, value: str | None) -> str:
    """The URL a request would go to, refused unless HTTPS on a public address (raises DomainError)."""
    from app.modules.ai_providers.classroom_gateway import validate_base_url

    return validate_base_url(adapter, value)


async def list_models(binding: dict) -> list[dict]:
    """The provider's model list for this binding: id, name, whether it takes structured output
    (True, False, or None when the provider does not say) and whether its 思考強度 can be set."""
    from app.modules.ai_providers import classroom_gateway

    result = await classroom_gateway.discover_models(binding)
    adapter = binding["adapter"]
    return [
        {**item, "effort_adjustable": reasoning.listed_adjustable(adapter, item)}
        for item in result["models"]
    ]


# ---- 老師的 AI 連線設定（一組連線、全部 AI 共用；ai_connection 模組讀寫用）----


@dataclass(frozen=True)
class OwnerConnection:
    """A teacher's one connection as the AI 連線設定 page shows it. Never carries the key."""

    profile_id: str
    adapter: str
    model: str
    base_url: str | None
    name: str
    key_last4: str | None
    enabled: bool
    # False when a student's dialogue cannot use the key: a login-session key that is gone, no
    # key at all, or one that no longer decrypts.
    key_usable: bool
    # Compared again under the lock before a save, with profile_id.
    updated_at: float
    effort: Effort
    effort_adjustable: bool


def _owner_profile(db, owner_id: str) -> tuple[AccountAISettings, ProviderProfile] | None:
    """The connection a student's dialogue uses, picked as `_owner_bindings` does: default then
    fallback, past a disabled or keyless one (a key that no longer decrypts stops there: students
    get its error). When students can use neither, the first one, kept for the page to show."""
    settings = db.get(AccountAISettings, owner_id)
    if settings is None:
        return None
    found = []
    for profile_id in (settings.default_profile_id, settings.fallback_profile_id):
        if profile_id:
            profile = db.scalar(
                select(ProviderProfile).where(
                    ProviderProfile.id == profile_id, ProviderProfile.owner_id == owner_id
                )
            )
            if profile is not None:
                found.append(profile)
    for profile in found:
        if profile.enabled and _students_reach(db, settings, profile):
            return settings, profile
    return (settings, found[0]) if found else None


def _students_reach(db, settings: AccountAISettings, profile: ProviderProfile) -> bool:
    """Whether a student's dialogue stops at this profile: a key, or one that fails to decrypt."""
    try:
        return bool(profile_secret(db, profile, session_token_hash=settings.session_token_hash))
    except (DomainError, ValueError, KeyError, TypeError, AttributeError):
        return True


def _owner_secret(db, settings: AccountAISettings, profile: ProviderProfile) -> str | None:
    try:
        return profile_secret(db, profile, session_token_hash=settings.session_token_hash)
    except (DomainError, ValueError, KeyError, TypeError, AttributeError):
        logger.warning("老師的金鑰解不開（provider_profile %s）", profile.id)
        return None


def owner_connection(db, owner_id: str) -> OwnerConnection | None:
    """The teacher's connection with the tutor's model from the matrix before the profile's own
    (what a student's dialogue uses)."""
    found = _owner_profile(db, owner_id)
    if found is None:
        return None
    settings, profile = found
    model = (settings.model_matrix or {}).get("socratic_tutor") or profile.default_model
    effort, adjustable = profile_effort(profile, model)
    return OwnerConnection(
        profile_id=profile.id,
        adapter=profile.adapter,
        model=model,
        base_url=profile.base_url,
        name=profile.name,
        key_last4=profile.secret_last4,
        enabled=profile.enabled,
        key_usable=bool(_owner_secret(db, settings, profile)),
        updated_at=profile.updated_at,
        effort=effort,
        effort_adjustable=adjustable,
    )


def owner_connection_config(db, owner_id: str) -> PlatformConfig | None:
    """The teacher's connection with its key, for a test or save that keeps the key; None when
    there is none or its key cannot be used."""
    found = _owner_profile(db, owner_id)
    if found is None:
        return None
    settings, profile = found
    secret = _owner_secret(db, settings, profile)
    if not secret:
        return None
    model = (settings.model_matrix or {}).get("socratic_tutor") or profile.default_model
    effort, _ = profile_effort(profile, model)
    return PlatformConfig(profile.adapter, model, secret, profile.base_url, effort)


def lock_owner(db, owner_id: str) -> None:
    """Serialize one teacher's connection writes (two tabs saving at once)."""
    db.scalar(select(Account.id).where(Account.id == owner_id).with_for_update())


def profile_name_taken(db, owner_id: str, name: str, keep_id: str | None) -> bool:
    query = select(ProviderProfile.id).where(
        ProviderProfile.owner_id == owner_id, ProviderProfile.name == name
    )
    if keep_id is not None:
        query = query.where(ProviderProfile.id != keep_id)
    return db.scalar(query) is not None


def write_owner_connection(
    db, owner_id: str, config: PlatformConfig, *, name: str, profile_id: str | None
) -> None:
    """Save a tested connection as the teacher's only one: into `profile_id` (same service and
    address), or a new row when None, the old row left alone (other settings may point at it).
    The key is always kept encrypted; every role gets the model and the fallback is cleared."""
    from sqlalchemy.exc import IntegrityError

    if profile_id is not None:
        row = owned_profile(db, owner_id, profile_id, lock=True)
    else:
        row = ProviderProfile(
            owner_id=owner_id,
            name=name,
            adapter=config.adapter,
            default_model=config.model,
            credential_mode="PERSISTENT",
        )
        db.add(row)
        db.flush()
    row.name = name
    row.adapter = config.adapter
    row.base_url = config.base_url
    row.default_model = config.model
    row.metadata_json = {**(row.metadata_json or {}), **_effort_metadata(config)}
    row.enabled = True
    row.credential_mode = "PERSISTENT"
    encrypted, version = _seal(config.api_key, profile_id=row.id, owner_id=owner_id)
    row.encrypted_secret = encrypted
    row.secret_last4 = config.api_key[-4:]
    row.key_version = version
    row.updated_at = time.time()
    settings = db.get(AccountAISettings, owner_id)
    if settings is None:
        try:
            with db.begin_nested():
                settings = AccountAISettings(owner_id=owner_id)
                db.add(settings)
        except IntegrityError:
            settings = db.get(AccountAISettings, owner_id)
            if settings is None:
                raise
    settings.default_profile_id = row.id
    settings.fallback_profile_id = None
    # Every role, never {}: 個人題庫's AI 協助出題 refuses without ai_script_authoring's model.
    settings.model_matrix = dict.fromkeys(ROLE_KEYS, config.model)
    settings.revision = int(settings.revision or 0) + 1
    settings.updated_at = time.time()


def switch_owner_connection(db, owner_id: str, *, enabled: bool) -> None:
    """系統提供 (False) or the teacher's kept connection back on (True); the key stays as it is.

    The connection becomes the default and the fallback is cleared either way, so a student's
    dialogue uses exactly what the page shows: the 系統 AI, or this connection. A change bumps
    `updated_at`, so a save tested against the old state is refused."""
    found = _owner_profile(db, owner_id)
    if found is None:
        return
    settings, profile = found
    if (
        profile.enabled == enabled
        and settings.default_profile_id == profile.id
        and settings.fallback_profile_id is None
    ):
        return
    row = owned_profile(db, owner_id, profile.id, lock=True)
    row.enabled = enabled
    row.updated_at = time.time()
    settings.default_profile_id = row.id
    settings.fallback_profile_id = None
    settings.revision = int(settings.revision or 0) + 1
    settings.updated_at = time.time()


def delete_owner_connection(db, owner_id: str, expected_updated_at: float) -> bool:
    """Disable and clear the selected teacher connection, removing it from account settings."""
    lock_owner(db, owner_id)
    own = owner_connection(db, owner_id)
    if own is None or own.updated_at != expected_updated_at:
        return False
    row = owned_profile(db, owner_id, own.profile_id, lock=True)
    if row.updated_at != expected_updated_at:
        return False
    row.enabled = False
    row.encrypted_secret = None
    row.secret_last4 = None
    row.updated_at = time.time()
    db.execute(delete(SessionProviderSecret).where(SessionProviderSecret.profile_id == row.id))
    settings = db.get(AccountAISettings, owner_id)
    if settings is not None:
        changed = False
        if settings.default_profile_id == row.id:
            settings.default_profile_id = None
            changed = True
        if settings.fallback_profile_id == row.id:
            settings.fallback_profile_id = None
            changed = True
        if changed:
            settings.revision = int(settings.revision or 0) + 1
            settings.updated_at = time.time()
    db.flush()
    return True


# Voice mode: the Gemini Live session the solo dialogue's relay opens (key read from platform
# config, never sent to the browser).
from app.modules.ai_providers import gemini_live, openai_live, openai_realtime  # noqa: E402
from app.modules.ai_providers.gemini_live import LiveEvent  # noqa: E402


async def open_voice_session(config: VoiceConfig, instruction: str, locale: str) -> Any:
    """A voice model session on the connection's service (後台 spec P48); the relay does not
    know which one it talks to."""
    if config.adapter == "openai":
        if openai_live.is_live_model(config.model):
            return await openai_live.open_session(config, instruction, locale)
        return await openai_realtime.open_session(config, instruction, locale)
    return await gemini_live.open_session(config, instruction, locale)


# ---- 語音連線的測試、錯誤分類與模型清單（後台 spec P44–P46）：admin 只從這裡取用 ----


@dataclass(frozen=True)
class VoiceModel:
    id: str
    name: str


async def probe_voice(config: VoiceConfig) -> None:
    """Open a session on this connection and close it at once: the service accepted the key,
    the model and the voice. No instruction, audio or text is sent (P45)."""
    session = await open_voice_session(config, "", "zh-Hant")
    await session.close()


VoiceFailure = Literal["QUOTA", "MODEL_NOT_FOUND", "VOICE_NOT_FOUND", "KEY_INVALID", "UNREACHABLE"]


def _voice_kind(text: str) -> VoiceFailure:
    """Sort a service's words, in P33's order: quota, model, voice, key; else unreachable."""
    words = text.lower()
    if "quota" in words or "resource_exhausted" in words or "insufficient_quota" in words:
        return "QUOTA"
    if "model_not_found" in words or ("models/" in words and "not" in words):
        return "MODEL_NOT_FOUND"
    if "voice" in words:
        return "VOICE_NOT_FOUND"
    if "api key not valid" in words or "api_key_invalid" in words or "invalid_api_key" in words:
        return "KEY_INVALID"
    return "UNREACHABLE"


def classify_voice_failure(adapter: VoiceAdapter, failure: BaseException) -> VoiceFailure:
    """Gemini fails with a WebSocket close (code and reason) or a refused handshake; OpenAI with a
    refused handshake (HTTP status and body) or an `error` event. The strings follow Google's
    and OpenAI's documentation (後台 spec P46); anything not matched is unreachable."""
    from websockets.exceptions import ConnectionClosed, InvalidStatus

    if isinstance(failure, (openai_realtime.RealtimeError, openai_live.LiveError)):
        return _voice_kind(f"{failure.code} {failure.param}")
    if isinstance(failure, InvalidStatus):
        status = failure.response.status_code
        body = bytes(failure.response.body or b"").decode("utf-8", "replace")
        kind = _voice_kind(body)
        if kind != "UNREACHABLE":
            return kind
        return "KEY_INVALID" if status == 401 else "UNREACHABLE"
    if isinstance(failure, ConnectionClosed) and failure.rcvd is not None:
        return _voice_kind(failure.rcvd.reason)
    return "UNREACHABLE"


# OpenAI's realtime family also holds models that only transcribe or translate.
_NOT_A_VOICE_CHAT = ("transcribe", "whisper", "translat")


async def voice_models(adapter: VoiceAdapter, api_key: str) -> list[VoiceModel]:
    """The models this service offers for realtime voice (P44). Raises like a provider call;
    the caller sorts the failure."""
    from app.modules.ai_providers import classroom_gateway

    binding: dict[str, Any] = {
        "profile_id": None,
        "adapter": adapter,
        "base_url": None,
        "organization": None,
        "project": None,
        "secret": api_key,
        "metadata": {},
    }
    if adapter == "gemini":
        response = await classroom_gateway._bounded_request(
            binding, method="GET", path="/v1beta/models"
        )
        body = classroom_gateway._provider_json(response)
        return [
            VoiceModel(
                str(item["name"]).removeprefix("models/"),
                str(item.get("displayName") or item["name"]).removeprefix("models/"),
            )
            for item in body.get("models", [])
            if isinstance(item, dict)
            and item.get("name")
            and "bidiGenerateContent" in item.get("supportedGenerationMethods", [])
        ]
    response = await classroom_gateway._bounded_request(binding, method="GET", path="/models")
    body = classroom_gateway._provider_json(response)
    return [
        VoiceModel(str(item["id"]), str(item.get("name") or item["id"]))
        for item in body.get("data", [])
        if isinstance(item, dict)
        and item.get("id")
        and ("realtime" in str(item["id"]) or openai_live.is_live_model(str(item["id"])))
        and not any(word in str(item["id"]) for word in _NOT_A_VOICE_CHAT)
    ]


__voice__ = (LiveEvent, open_voice_session)
