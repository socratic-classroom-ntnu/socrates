"""Provider adapters with bounded networking, typed JSON results, and masked audits."""

from __future__ import annotations

import asyncio
import ipaddress
import json
import math
import os
import re
import socket
import time
from urllib.parse import quote, urljoin, urlparse

import httpx
from pydantic import ValidationError

from app.modules.platform.errors import DomainError
from app.modules.ai_providers.classroom_provider import (
    ProviderHTTPError,
    ProviderSchemaMismatch,
    ProviderWait,
)
from app.modules.platform.env import env_int
from app.modules.ai_providers.provider_schema import gemini_response_schema, openai_response_schema

KNOWN_BASE_URLS = {
    "openrouter": "https://openrouter.ai/api/v1",
    "openai": "https://api.openai.com/v1",
    "anthropic": "https://api.anthropic.com",
    "gemini": "https://generativelanguage.googleapis.com",
}
TRANSIENT_STATUS = {408, 409, 425, 429, 500, 502, 503, 504}


def _public_host(host: str) -> None:
    local_allow = {
        value.strip().casefold()
        for value in os.environ.get("SOCRATES_PROVIDER_LOCAL_ALLOWLIST", "").split(",")
        if value.strip()
    }
    environment = os.environ.get("SOCRATES_ENVIRONMENT", "local-dev")
    if environment != "stage" and host.casefold() in local_allow:
        return
    try:
        addresses = {item[4][0] for item in socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)}
    except socket.gaierror as exc:
        raise DomainError("PROVIDER_HOST_RESOLUTION", 422) from exc
    if not addresses:
        raise DomainError("PROVIDER_HOST_RESOLUTION", 422)
    for value in addresses:
        address = ipaddress.ip_address(value)
        if (
            address.is_private
            or address.is_loopback
            or address.is_link_local
            or address.is_multicast
            or address.is_reserved
            or address.is_unspecified
        ):
            raise DomainError("PROVIDER_PUBLIC_ADDRESS_REQUIRED", 422)


def validate_base_url(adapter: str, value: str | None) -> str:
    base = KNOWN_BASE_URLS.get(adapter) or (value or "")
    parsed = urlparse(base)
    if parsed.scheme != "https":
        local_allow = {
            item.strip().casefold()
            for item in os.environ.get("SOCRATES_PROVIDER_LOCAL_ALLOWLIST", "").split(",")
            if item.strip()
        }
        environment = os.environ.get("SOCRATES_ENVIRONMENT", "local-dev")
        if not (
            environment != "stage"
            and parsed.scheme == "http"
            and (parsed.hostname or "").casefold() in local_allow
        ):
            raise DomainError("PROVIDER_HTTPS_REQUIRED", 422)
    if parsed.username or parsed.password or not parsed.hostname:
        raise DomainError("PROVIDER_BASE_URL_REQUIRED", 422)
    if adapter == "openai-compatible":
        _public_host(parsed.hostname)
    return base.rstrip("/")


def _headers(binding: dict) -> dict[str, str]:
    adapter = binding["adapter"]
    secret = binding["secret"]
    if adapter == "anthropic":
        return {
            "x-api-key": secret,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
        }
    if adapter == "gemini":
        # A header, not ?key=: an error from httpx quotes the whole URL (spec P37).
        return {"x-goog-api-key": secret, "content-type": "application/json"}
    headers = {
        "authorization": "Bearer " + secret,
        "content-type": "application/json",
    }
    if adapter == "openrouter":
        headers["x-title"] = "Socrates"
        headers["http-referer"] = os.environ.get("SOCRATES_PUBLIC_ORIGIN", "http://localhost")
    if binding.get("organization"):
        headers["openai-organization"] = binding["organization"]
    if binding.get("project"):
        headers["openai-project"] = binding["project"]
    return headers


# A connect failure means the request never left: one more try cannot bill twice. A blip in
# reaching the provider (QA 11/23: one ConnectTimeout) should not cost the student a turn.
CONNECT_RETRY_PAUSE_SECONDS = 1.0


async def _send_with_connect_retry(
    method: str, url: str, *, payload, query, headers: dict[str, str], timeout
) -> httpx.Response:
    for attempt in (1, 2):
        try:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(timeout, connect=10),
                follow_redirects=False,
            ) as client:
                return await client.request(
                    method, url, json=payload, params=query, headers=headers
                )
        except (httpx.ConnectTimeout, httpx.ConnectError):
            if attempt == 2:
                raise
        await asyncio.sleep(CONNECT_RETRY_PAUSE_SECONDS)
    raise AssertionError("unreachable")


async def _bounded_request(
    binding: dict,
    *,
    method: str,
    path: str,
    payload: dict | None = None,
    query: dict | None = None,
    timeout=45,
) -> httpx.Response:
    base = validate_base_url(binding["adapter"], binding.get("base_url"))
    url = urljoin(base + "/", path.lstrip("/"))
    headers = _headers(binding)
    for _ in range(3):
        parsed = urlparse(url)
        if binding["adapter"] == "openai-compatible":
            _public_host(parsed.hostname or "")
        response = await _send_with_connect_retry(
            method, url, payload=payload, query=query, headers=headers, timeout=timeout
        )
        if response.status_code in {301, 302, 303, 307, 308}:
            location = response.headers.get("location")
            if not location:
                raise ProviderWait("PROVIDER_REDIRECT_LOCATION", 60)
            url = urljoin(url, location)
            continue
        if response.status_code in TRANSIENT_STATUS:
            retry = response.headers.get("retry-after", "60")
            try:
                seconds = float(retry)
            except ValueError:
                seconds = 60
            raise ProviderHTTPError(
                "PROVIDER_AVAILABILITY",
                max(1, min(seconds, 3600)),
                status=response.status_code,
                error=_safe_error_body(response),
            )
        if not response.is_success:
            # Raised here rather than from an `except httpx.HTTPStatusError`: that exception holds
            # the request and its headers, and would ride along as __context__ (spec P37).
            raise ProviderHTTPError(
                "PROVIDER_HTTP_" + str(response.status_code),
                60,
                status=response.status_code,
                error=_safe_error_body(response),
            )
        if int(response.headers.get("content-length", "0") or 0) > 2_000_000:
            raise ProviderWait("PROVIDER_RESPONSE_SIZE", 60)
        return response
    raise ProviderWait("PROVIDER_REDIRECT_BOUND", 60)


ERROR_MESSAGE_LIMIT = 500


def _safe_error_body(response: httpx.Response) -> dict | None:
    """The provider's `error` object for sorting a failure, its message cut short; None when the
    body is not JSON or has no such object."""
    try:
        body = response.json()
    except ValueError:
        return None
    error = body.get("error") if isinstance(body, dict) else None
    if isinstance(body, list) and body and isinstance(body[0], dict):
        error = body[0].get("error")  # Gemini sometimes wraps the error in a list
    if not isinstance(error, dict):
        return None
    if isinstance(error.get("message"), str):
        error = {**error, "message": error["message"][:ERROR_MESSAGE_LIMIT]}
    return error


def _schema_instruction(schema) -> str:
    return "\n\nReturn one JSON object matching this schema exactly:\n" + json.dumps(
        schema.model_json_schema(),
        ensure_ascii=False,
        separators=(",", ":"),
    )


def _extract_json_text(value: str) -> str:
    text = value.strip()
    if text.startswith("```"):
        text = text.split("\n", 1)[-1]
        if text.endswith("```"):
            text = text[:-3]
    start = text.find("{")
    end = text.rfind("}")
    if start >= 0 and end >= start:
        return text[start : end + 1]
    return text


def _provider_json(response) -> dict:
    try:
        body = response.json()
    except (TypeError, ValueError) as exc:
        raise ProviderWait("PROVIDER_SCHEMA_MISMATCH", 30) from exc
    if not isinstance(body, dict):
        raise ProviderWait("PROVIDER_SCHEMA_MISMATCH", 30)
    return body


def _validated_structured_result(value, schema, usage: dict | None = None) -> dict:
    if value is None or (isinstance(value, str) and not value.strip()):
        raise ProviderWait("PROVIDER_EMPTY_CONTENT", 30)
    if not isinstance(value, str):
        raise ProviderWait("PROVIDER_SCHEMA_MISMATCH", 30)
    try:
        return schema.model_validate_json(_extract_json_text(value)).model_dump()
    except ValidationError as exc:
        errors = exc.errors()
        if any(e["type"] == "json_invalid" for e in errors):
            raise ProviderWait("PROVIDER_SCHEMA_MISMATCH", 30) from exc
        fields = [(".".join(map(str, e["loc"])), e["type"]) for e in errors]
        raise ProviderSchemaMismatch(fields, usage) from exc
    except (TypeError, ValueError) as exc:
        raise ProviderWait("PROVIDER_SCHEMA_MISMATCH", 30) from exc


_REASONING_EFFORTS = ("low", "medium", "high")
# OpenRouter routers that pick the upstream model per request: the model may be Gemini 4.
_OPENROUTER_ROUTERS = ("openrouter/auto", "openrouter/free")
_GEMINI_GENERATION = re.compile(r"gemini-(\d+)")


def _reasoning_effort() -> str:
    """CLASSROOM_REASONING_EFFORT: low, medium or high; anything else means low."""
    value = os.environ.get("CLASSROOM_REASONING_EFFORT", "").strip().lower()
    return value if value in _REASONING_EFFORTS else "low"


def _gemini_generation(model: str) -> int | None:
    match = _GEMINI_GENERATION.search(model)
    return int(match.group(1)) if match else None


def _reasoning_by_effort(binding) -> bool:
    """Models whose thinking cannot be capped by a token budget.

    OpenRouter's Gemini 4 migration notes: reasoning.max_tokens is not supported and does not set
    a thinking budget, reasoning cannot be turned off, and reasoning.effort (low/medium/high) is the
    control. Sending max_tokens there let the thinking use the whole cap and cut the JSON off.
    openrouter/auto, openrouter/free and @preset/ models can route to Gemini 4, so they get the same.
    Google's Gemini API: thinkingBudget on Gemini 4 returns 400 INVALID_ARGUMENT; thinkingLevel is
    the control."""
    model = str(binding.get("model") or "").lower()
    generation = _gemini_generation(model)
    if binding.get("adapter") == "openrouter":
        return (
            (generation is not None and generation >= 4)
            or model in _OPENROUTER_ROUTERS
            or model.startswith("@preset/")
        )
    if binding.get("adapter") == "gemini":
        return generation is not None and generation >= 4
    return False


async def _openai_generate(binding, messages, schema):
    output_budget = env_int("CLASSROOM_MAX_OUTPUT_TOKENS", 2048)
    reasoning_budget = env_int("CLASSROOM_REASONING_MAX_TOKENS", 1024)
    by_effort = _reasoning_by_effort(binding)
    if by_effort:
        # Room for effort-controlled thinking on top of the answer; the thinking is not cappable.
        reasoning_budget = env_int("CLASSROOM_REASONING_EFFORT_MAX_TOKENS", 8192)
    payload = {
        "model": binding["model"],
        "messages": messages,
        "stream": False,
        "max_tokens": output_budget + reasoning_budget,
        "response_format": {
            "type": "json_schema",
            "json_schema": {
                "name": schema.__name__,
                "strict": True,
                "schema": openai_response_schema(schema),
            },
        },
    }
    if binding.get("adapter") == "openrouter":
        payload["provider"] = {"require_parameters": True}
        payload["reasoning"] = (
            {"exclude": True, "effort": _reasoning_effort()}
            if by_effort
            else {"exclude": True, "max_tokens": reasoning_budget}
        )
    response = await _bounded_request(
        binding,
        method="POST",
        path="/chat/completions",
        payload=payload,
        timeout=120,
    )
    body = _provider_json(response)
    try:
        choice = body["choices"][0]
        # Cut off at the token cap: the JSON is incomplete, which is not a schema mismatch.
        if choice.get("finish_reason") == "length":
            raise ProviderWait("PROVIDER_OUTPUT_TRUNCATED", 30)
        message = choice["message"]
        raw = message.get("content")
    except (AttributeError, IndexError, KeyError, TypeError) as exc:
        raise ProviderWait("PROVIDER_SCHEMA_MISMATCH", 30) from exc
    usage = body.get("usage", {})
    return _validated_structured_result(raw, schema, usage), usage, body.get("model")


async def _anthropic_generate(binding, messages, schema):
    system = "\n\n".join(item["content"] for item in messages if item.get("role") == "system")
    ordinary = [
        {
            "role": item["role"] if item["role"] in {"user", "assistant"} else "user",
            "content": item["content"],
        }
        for item in messages
        if item.get("role") != "system"
    ]
    response = await _bounded_request(
        binding,
        method="POST",
        path="/v1/messages",
        payload={
            "model": binding["model"],
            "max_tokens": env_int("CLASSROOM_MAX_OUTPUT_TOKENS", 2048),
            "system": system + _schema_instruction(schema),
            "messages": ordinary,
        },
        timeout=120,
    )
    body = _provider_json(response)
    content = body.get("content", [])
    if not isinstance(content, list):
        raise ProviderWait("PROVIDER_SCHEMA_MISMATCH", 30)
    text_parts = [
        item.get("text")
        for item in content
        if isinstance(item, dict) and item.get("type") == "text"
    ]
    if any(value is not None and not isinstance(value, str) for value in text_parts):
        raise ProviderWait("PROVIDER_SCHEMA_MISMATCH", 30)
    raw = "".join(value for value in text_parts if isinstance(value, str))
    usage = body.get("usage", {})
    return _validated_structured_result(raw, schema, usage), usage, body.get("model")


async def _gemini_generate(binding, messages, schema):
    # Gemini's thinking counts against maxOutputTokens, so a lone output budget can end the JSON
    # early. As on the OpenAI path, the cap is both budgets and thinking gets its own.
    output_budget = env_int("CLASSROOM_MAX_OUTPUT_TOKENS", 2048)
    reasoning_budget = env_int("CLASSROOM_REASONING_MAX_TOKENS", 1024)
    thinking: dict = {"thinkingBudget": reasoning_budget}
    if _reasoning_by_effort(binding):
        # Gemini 4 rejects thinkingBudget; thinkingLevel has no token cap, so leave it room.
        reasoning_budget = env_int("CLASSROOM_REASONING_EFFORT_MAX_TOKENS", 8192)
        thinking = {"thinkingLevel": _reasoning_effort().upper()}
    model = quote(binding["model"], safe="-._/")
    prompt = "\n\n".join(
        f"{item.get('role', 'user')}: {item.get('content', '')}" for item in messages
    )
    response = await _bounded_request(
        binding,
        method="POST",
        path=f"/v1beta/models/{model}:generateContent",
        payload={
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {
                "responseMimeType": "application/json",
                "responseSchema": gemini_response_schema(schema),
                "maxOutputTokens": output_budget + reasoning_budget,
                "thinkingConfig": thinking,
            },
        },
        timeout=120,
    )
    body = _provider_json(response)
    try:
        candidate = body["candidates"][0]
        # Cut off at the token cap: the JSON is incomplete, which is not a schema mismatch.
        if candidate.get("finishReason") == "MAX_TOKENS":
            raise ProviderWait("PROVIDER_OUTPUT_TRUNCATED", 30)
        raw = candidate["content"]["parts"][0].get("text")
    except (AttributeError, IndexError, KeyError, TypeError) as exc:
        raise ProviderWait("PROVIDER_SCHEMA_MISMATCH", 30) from exc
    usage = body.get("usageMetadata", {})
    return _validated_structured_result(raw, schema, usage), usage, binding["model"]


def _token_breakdown(usage: dict) -> tuple[int, int]:
    details = usage.get("completion_tokens_details") or usage.get("output_tokens_details") or {}
    reasoning = (
        details.get("reasoning_tokens")
        or usage.get("reasoning_tokens")
        or usage.get("thoughtsTokenCount")
        or 0
    )
    output = (
        usage.get("completion_tokens")
        or usage.get("output_tokens")
        or usage.get("candidatesTokenCount")
        or 0
    )
    try:
        reasoning_value = max(0, int(reasoning))
        output_value = max(0, int(output))
    except (TypeError, ValueError):
        return 0, 0
    return reasoning_value, max(0, output_value - reasoning_value)


def _estimated_cost(binding: dict, usage: dict) -> float | None:
    metadata = binding.get("metadata", {})
    input_rate = metadata.get("input_cost_per_million")
    output_rate = metadata.get("output_cost_per_million")
    if input_rate is None or output_rate is None:
        return None
    input_tokens = (
        usage.get("prompt_tokens")
        or usage.get("input_tokens")
        or usage.get("promptTokenCount")
        or 0
    )
    output_tokens = (
        usage.get("completion_tokens")
        or usage.get("output_tokens")
        or usage.get("candidatesTokenCount")
        or 0
    )
    return round(
        (float(input_tokens) * float(input_rate) + float(output_tokens) * float(output_rate))
        / 1_000_000,
        8,
    )


def _reported_cost(adapter: str, usage: dict) -> float | None:
    """What OpenRouter charged for this call (`usage.cost`, US dollars, sent on every response);
    None when it did not say or for another service, whose `cost` would mean something else."""
    cost = usage.get("cost") if adapter == "openrouter" and isinstance(usage, dict) else None
    if isinstance(cost, bool) or not isinstance(cost, (int, float)):
        return None
    return float(cost) if math.isfinite(cost) and cost >= 0 else None


async def generate(binding, messages, schema, on_delta):
    started = time.monotonic()
    adapter = binding["adapter"]
    try:
        if adapter in {
            "openrouter",
            "openai",
            "openai-compatible",
        }:
            result, usage, actual_model = await _openai_generate(binding, messages, schema)
        elif adapter == "anthropic":
            result, usage, actual_model = await _anthropic_generate(binding, messages, schema)
        elif adapter == "gemini":
            result, usage, actual_model = await _gemini_generate(binding, messages, schema)
        else:
            raise ProviderWait("PROVIDER_ADAPTER_REQUIRED", 60)
    except ProviderSchemaMismatch as exc:
        exc.audit = _audit(binding, exc.usage, None, started)
        raise

    visible = result.get("reply_text") or result.get("text") or ""
    if visible:
        await on_delta(visible)
    audit = _audit(binding, usage, actual_model, started)
    # Successful calls only: a failed one records no cost (需求，維持現狀).
    cost = _reported_cost(adapter, usage)
    if cost is not None:
        audit["estimated_cost"] = cost
    return result, audit


def _audit(binding, usage: dict, actual_model, started: float) -> dict:
    adapter = binding["adapter"]
    reasoning_tokens, visible_output_tokens = _token_breakdown(usage)
    return {
        "provider": adapter,
        "provider_profile_id": binding["profile_id"],
        "classroom_owner_id": binding["owner_id"],
        "requested_model": binding["model"],
        "actual_model": actual_model or binding["model"],
        "use_case": binding["role"],
        "latency_ms": round((time.monotonic() - started) * 1000),
        "token_usage": usage,
        "reasoning_tokens": reasoning_tokens,
        "visible_output_tokens": visible_output_tokens,
        "output_budget_tokens": env_int("CLASSROOM_MAX_OUTPUT_TOKENS", 2048),
        "reasoning_budget_tokens": (
            env_int("CLASSROOM_REASONING_EFFORT_MAX_TOKENS", 8192)
            if _reasoning_by_effort(binding)
            else env_int("CLASSROOM_REASONING_MAX_TOKENS", 1024)
            if adapter in {"openrouter", "gemini"}
            else None
        ),
        "estimated_cost": _estimated_cost(binding, usage),
        "fallback_used": False,
    }


def _model_capabilities(item: dict, adapter: str) -> dict:
    raw_parameters = item.get("supported_parameters", item.get("supportedParameters"))
    reasoning = item.get("reasoning") if isinstance(item.get("reasoning"), dict) else None
    parameters = (
        [str(value) for value in raw_parameters if value]
        if isinstance(raw_parameters, list)
        else []
    )
    structured_outputs = None
    if adapter == "openrouter" and isinstance(raw_parameters, list):
        structured_outputs = any(
            value in {"response_format", "structured_outputs", "json_schema"}
            for value in parameters
        )
    elif parameters:
        structured_outputs = any(
            value in {"response_format", "responseSchema", "structured_outputs", "json_schema"}
            for value in parameters
        )
    return {
        "supported_parameters": parameters,
        "structured_outputs": structured_outputs,
        "reasoning": reasoning,
    }


async def discover_models(binding: dict) -> dict:
    adapter = binding["adapter"]
    if adapter == "gemini":
        response = await _bounded_request(binding, method="GET", path="/v1beta/models")
        body = _provider_json(response)
        models = [
            {
                "id": item.get("name", "").removeprefix("models/"),
                "name": item.get("displayName") or item.get("name"),
                **_model_capabilities(item, adapter),
            }
            for item in body.get("models", [])
            if isinstance(item, dict)
            and "generateContent" in item.get("supportedGenerationMethods", [])
        ]
    elif adapter == "anthropic":
        response = await _bounded_request(binding, method="GET", path="/v1/models")
        body = _provider_json(response)
        models = [
            {
                "id": item.get("id"),
                "name": item.get("display_name") or item.get("id"),
                **_model_capabilities(item, adapter),
            }
            for item in body.get("data", [])
            if isinstance(item, dict)
        ]
    else:
        response = await _bounded_request(binding, method="GET", path="/models")
        body = _provider_json(response)
        models = [
            {
                "id": item.get("id"),
                "name": item.get("name") or item.get("id"),
                "pricing": item.get("pricing"),
                **_model_capabilities(item, adapter),
            }
            for item in body.get("data", [])
            if isinstance(item, dict)
        ]
    return {
        "provider_profile_id": binding["profile_id"],
        "adapter": adapter,
        "models": [item for item in models if item.get("id")],
        "manual_model_id_allowed": True,
        "observed_at": time.time(),
    }


async def test_connection(binding: dict) -> dict:
    # OpenRouter 的 /models 不需要金鑰，只列模型無法證明金鑰有效；先打 /key 驗證金鑰。
    if binding["adapter"] == "openrouter":
        await _bounded_request(binding, method="GET", path="/key")
    result = await discover_models(binding)
    return {
        "status": "READY",
        "provider_profile_id": binding["profile_id"],
        "adapter": binding["adapter"],
        "model_count": len(result["models"]),
        "sample": result["models"][:10],
        "observed_at": result["observed_at"],
    }
