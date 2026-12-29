"""Check a connection form, then really send one request (後台 spec P32、P33、P37、P40).

Shared by the 後台「系統 AI」page (prefix `SYSTEM_AI`) and the teacher's AI 連線設定 (prefix
`AI_CONNECTION`): the same rules, each page with its own error codes. Every check answers with an
error code only; nothing here puts a key into an error, a log or an exception chain. The probe goes
through the iron rules like any other model call (AGENTS.md).
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, Literal

from pydantic import BaseModel

from app.modules.ai_connection.contracts import ModelOption
from app.modules.ai_providers import service as ai_service
from app.modules.ai_providers.contracts import ADAPTERS, Effort, clean_credential
from app.modules.ai_providers.service import DEFAULT_EFFORT
from app.modules.llm_runtime.service import guarded_generate
from app.modules.platform.errors import DomainError

if TYPE_CHECKING:
    from app.modules.ai_connection.voice import Draft as VoiceDraft

logger = logging.getLogger(__name__)

COMPATIBLE = "openai-compatible"
MODEL_LIMIT = 200  # provider_profiles.default_model
URL_LIMIT = 500  # provider_profiles.base_url
KEY_LIMIT = 500
# The whole test, /key included, stays under the ingress and tunnel limits (about 60–100 s), so
# a slow provider shows as 逾時 instead of the proxy's own error page.
PROBE_SECONDS = 45.0
# Within the test: how long OpenRouter's model list may take before the test goes on without it.
LIST_SECONDS = 10.0

# ai_providers.probe_errors sorts a failure into one of five kinds, named with this prefix.
_SORTED_PREFIX = "SYSTEM_AI_"

_ZERO_WIDTH = dict.fromkeys(map(ord, "​‌‍⁠﻿"))


class ConnectionProbe(BaseModel):
    ok: Literal[True]


PROBE_MESSAGES = [
    {"role": "system", "content": '這是後台的連線測試。請只回 {"ok": true}。'},
    {"role": "user", "content": "測試連線"},
]


@dataclass(frozen=True)
class Draft:
    """The form after the checks that need no database and no network. `api_key` None = keep
    the stored key (spec P32)."""

    adapter: str
    model: str
    api_key: str | None
    base_url: str | None
    # None = not sent: keep the saved connection's, else medium.
    effort: Effort | None = None


def _error(prefix: str, kind: str, status: int) -> DomainError:
    return DomainError(f"{prefix}_{kind}", status)


def blank(value: str | None) -> bool:
    return value is None or not value.translate(_ZERO_WIDTH).strip()


def check_fields(
    adapter: str,
    model: str,
    api_key: str | None,
    base_url: str | None,
    effort: Effort | None = None,
    *,
    prefix: str,
) -> Draft:
    source = check_source(adapter, api_key, base_url, prefix=prefix)
    model = model.strip()
    if not model:
        raise _error(prefix, "MODEL_REQUIRED", 422)
    if len(model) > MODEL_LIMIT:
        raise _error(prefix, "MODEL_INVALID", 422)
    return replace(source, model=model, effort=effort)


def check_source(adapter: str, api_key: str | None, base_url: str | None, *, prefix: str) -> Draft:
    """The service, key and URL checks shared by the test, the save and the model list."""
    adapter = adapter.strip()
    if adapter not in ADAPTERS:
        raise _error(prefix, "ADAPTER_INVALID", 422)
    key: str | None = None
    if not blank(api_key):
        assert api_key is not None
        if len(api_key) > KEY_LIMIT:
            raise _error(prefix, "KEY_MALFORMED", 422)
        try:
            key = clean_credential(api_key)
        except ValueError:
            raise _error(prefix, "KEY_MALFORMED", 422) from None
    url = None if blank(base_url) else (base_url or "").strip()
    if adapter == COMPATIBLE:
        if url is None:
            raise _error(prefix, "BASE_URL_REQUIRED", 422)
        if len(url) > URL_LIMIT:
            raise _error(prefix, "BASE_URL_INVALID", 422)
    elif url is not None:
        raise _error(prefix, "BASE_URL_NOT_ALLOWED", 422)
    return Draft(adapter=adapter, model="", api_key=key, base_url=url)


def with_key(
    draft: Draft, stored: ai_service.PlatformConfig | None, *, prefix: str
) -> ai_service.PlatformConfig:
    """The full connection to test. A blank key means the saved one, but only for the same
    service at the same address: the saved key never goes anywhere else (Fizzy 11/19)."""
    same_place = (
        stored is not None
        and stored.adapter == draft.adapter
        and (stored.base_url or None) == (draft.base_url or None)
    )
    key = draft.api_key or (stored.api_key if stored is not None and same_place else None)
    if not key:
        raise _error(prefix, "KEY_REQUIRED", 422)
    kept = stored.effort if stored is not None and same_place else DEFAULT_EFFORT
    return ai_service.PlatformConfig(
        adapter=draft.adapter,
        model=draft.model,
        api_key=key,
        base_url=draft.base_url,
        effort=draft.effort or kept,
    )


def check_base_url(config: ai_service.PlatformConfig, *, prefix: str) -> ai_service.PlatformConfig:
    """HTTPS on a public address. Resolves DNS, so call it outside any database transaction."""
    if config.adapter != COMPATIBLE:
        return config
    try:
        url = ai_service.check_base_url(config.adapter, config.base_url).strip()
    except DomainError:
        raise _error(prefix, "BASE_URL_INVALID", 422) from None
    return replace(config, base_url=url)


async def _no_delta(_: str) -> None:
    return None


async def _with_listed_effort(
    config: ai_service.PlatformConfig, owner_id: str
) -> ai_service.PlatformConfig:
    """OpenRouter's own answer to whether this model takes an effort, kept with the connection:
    its requests carry `require_parameters`, so a wrong guess would find no provider. A list that
    cannot be read, or without the model, is no failure: the model's id decides."""
    if config.adapter != "openrouter":
        return config
    try:
        async with asyncio.timeout(LIST_SECONDS):
            listed = await ai_service.list_models(ai_service.probe_binding(config, owner_id))
    except Exception as failure:  # noqa: BLE001 — the test itself decides pass or fail
        # The kind only: an error's text may carry the request, and the request the key.
        logger.warning("讀不到 OpenRouter 的模型清單（%s）", type(failure).__name__)
        return config
    for item in listed:
        if item.get("id") == config.model:
            return replace(config, effort_adjustable=bool(item.get("effort_adjustable")))
    return config


async def probe(
    config: ai_service.PlatformConfig, owner_id: str, *, prefix: str
) -> ai_service.PlatformConfig:
    """Check the URL, then send one real request with this connection; any failure becomes one
    of the five kinds. Returns the connection as checked (the URL normalized), ready to save."""
    kind: str | None = None
    try:
        async with asyncio.timeout(PROBE_SECONDS):
            # The URL check resolves DNS: in a thread, so a slow resolver neither blocks the
            # event loop nor escapes the time limit.
            config = await asyncio.to_thread(check_base_url, config, prefix=prefix)
            binding = ai_service.probe_binding(config, owner_id)
            if config.adapter == "openrouter" and ai_service.openrouter_key_quota(
                await ai_service.openrouter_key_info(binding)
            ):
                kind = "QUOTA"
            else:
                config = await _with_listed_effort(config, owner_id)
                binding = ai_service.probe_binding(config, owner_id)
                await guarded_generate(
                    binding, PROBE_MESSAGES, ConnectionProbe, _no_delta, kind="connection_probe"
                )
    except TimeoutError:
        kind = "TIMEOUT"
    except DomainError as failure:
        if failure.code.startswith(f"{prefix}_"):
            raise  # a field error from the URL check, already in the page's terms
        kind = _sorted(config.adapter, failure)
    except Exception as failure:  # noqa: BLE001 — every failure is sorted, none escapes raw
        kind = _sorted(config.adapter, failure)
    # Raised out here so the provider's exception (which holds the request) is not __context__.
    if kind is not None:
        raise _error(prefix, kind, 424)
    return config


async def models(
    config: ai_service.PlatformConfig,
    owner_id: str,
    *,
    prefix: str,
    openrouter_reasoning: bool = False,
) -> list[ModelOption]:
    """The models this connection offers that we can use (spec P40): the URL check and the
    provider call share the probe's time limit, and a failure is sorted like a test's.

    `openrouter_reasoning`: also drop OpenRouter models that do not take `reasoning`, which
    every request of ours to OpenRouter carries with `require_parameters` (the teacher's list;
    the 後台 list is left as it was)."""
    kind: str | None = None
    listed: list[dict] = []
    try:
        async with asyncio.timeout(PROBE_SECONDS):
            config = await asyncio.to_thread(check_base_url, config, prefix=prefix)
            listed = await ai_service.list_models(ai_service.probe_binding(config, owner_id))
    except TimeoutError:
        kind = "TIMEOUT"
    except DomainError as failure:
        if failure.code.startswith(f"{prefix}_"):
            raise
        kind = _sorted(config.adapter, failure)
    except Exception as failure:  # noqa: BLE001 — every failure is sorted, none escapes raw
        kind = _sorted(config.adapter, failure)
    if kind is not None:
        raise _error(prefix, kind, 424)
    return [
        _option(config.adapter, item)
        for item in listed
        if item.get("id")
        and item.get("structured_outputs") is not False
        and _can_chat(item)
        and (not openrouter_reasoning or _takes_reasoning(config.adapter, item))
    ]


def _takes_reasoning(adapter: str, item: dict) -> bool:
    return adapter != "openrouter" or "reasoning" in (item.get("supported_parameters") or [])


# Lists that say nothing about structured output (OpenAI, most compatible services) still name
# models that can never answer a chat: embeddings, speech, images, moderation, legacy completions.
_NOT_CHAT = (
    "embedding",
    "whisper",
    "tts",
    "dall-e",
    "moderation",
    "transcribe",
    "gpt-image",
    "realtime",
    "gpt-live",
    "davinci",
    "babbage",
    "audio",
)


def _can_chat(item: dict) -> bool:
    """Guess from the id and name only when the provider says nothing about structured output."""
    if item.get("structured_outputs") is True:
        return True
    words = f"{item.get('id')} {item.get('name') or ''}".lower()
    return not any(word in words.replace(" ", "-") or word in words for word in _NOT_CHAT)


def _option(adapter: str, item: dict) -> ModelOption:
    model_id = str(item["id"])
    adjustable = bool(item.get("effort_adjustable"))
    name = str(item.get("name") or model_id)
    if adapter != "openrouter":
        return ModelOption(
            id=model_id, name=name, provider=None, free=False, effort_adjustable=adjustable
        )
    # OpenRouter names read "Anthropic: Claude Haiku 5.5"; the provider has its own line.
    _, _, short = name.partition(": ")
    return ModelOption(
        id=model_id,
        name=short or name,
        provider=model_id.split("/", 1)[0] if "/" in model_id else None,
        free=model_id.endswith(":free") or model_id == "openrouter/free",
        effort_adjustable=adjustable,
    )


def _sorted(adapter: str, failure: BaseException) -> str:
    """One of the five kinds (QUOTA, MODEL_NOT_FOUND, KEY_INVALID, TIMEOUT, UNREACHABLE)."""
    try:
        code = ai_service.classify_probe_failure(adapter, failure)
    except Exception:  # noqa: BLE001 — an error body nobody foresaw is still "unreachable"
        return "UNREACHABLE"
    return code.removeprefix(_SORTED_PREFIX)


# The backend admin uses this module's public service boundary as well; the detailed voice
# implementation stays private to ai-connection and preserves the caller's error-code namespace.
def check_voice_fields(
    adapter: str, model: str, voice_name: str, api_key: str | None, *, prefix: str
) -> VoiceDraft:
    from app.modules.ai_connection import voice

    return voice.check_fields(adapter, model, voice_name, api_key, prefix=prefix)


def check_voice_source(adapter: str, api_key: str | None, *, prefix: str) -> VoiceDraft:
    from app.modules.ai_connection import voice

    return voice.check_source(adapter, api_key, prefix=prefix)


def voice_with_key(
    draft: VoiceDraft,
    stored: ai_service.VoiceConfig | None,
    *,
    prefix: str,
) -> ai_service.VoiceConfig:
    from app.modules.ai_connection import voice

    return voice.with_key(draft, stored, prefix=prefix)


async def probe_voice_connection(
    config: ai_service.VoiceConfig, *, prefix: str
) -> ai_service.VoiceConfig:
    from app.modules.ai_connection import voice

    return await voice.probe(config, prefix=prefix)


async def list_voice_models(
    adapter: ai_service.VoiceAdapter, api_key: str, *, prefix: str
) -> list[ModelOption]:
    from app.modules.ai_connection import voice

    return await voice.models(adapter, api_key, prefix=prefix)
