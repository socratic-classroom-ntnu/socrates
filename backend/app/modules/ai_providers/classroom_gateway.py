"""Provider adapters with bounded networking, typed JSON results, and masked audits."""

from __future__ import annotations

import asyncio
import ipaddress
import json
import logging
import math
import os
import re
import socket
import time
from urllib.parse import quote, unquote, urljoin, urlparse

import httpx
from pydantic import ValidationError

from app.modules.platform.errors import DomainError
from app.modules.ai_providers.classroom_provider import (
    ProviderHTTPError,
    ProviderRefused,
    ProviderSchemaMismatch,
    ProviderWait,
)
from app.modules.platform.env import env_int
from app.modules.ai_providers.reasoning import effort_for
from app.modules.ai_providers.provider_schema import (
    anthropic_response_schema,
    gemini_response_schema,
    openai_response_schema,
)

logger = logging.getLogger(__name__)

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


def _field_names(value) -> set[str]:
    """Every field name a JSON Schema defines, at any depth."""
    if isinstance(value, list):
        return {name for item in value for name in _field_names(item)}
    if not isinstance(value, dict):
        return set()
    names = set(value.get("properties") or {})
    return names.union(*(_field_names(item) for item in value.values()))


def _failed_fields(exc: ValidationError, schema) -> list[tuple[str, str]]:
    """(path, rule) of each failure. A field the contract does not have carries a name the model
    wrote, which could be anything: it is kept only when the contract uses that name elsewhere
    (guard put inside flags), else it is "?"."""
    known = _field_names(schema.model_json_schema())
    return [
        (
            ".".join(
                str(part) if isinstance(part, int) or part in known else "?" for part in e["loc"]
            ),
            e["type"],
        )
        for e in exc.errors(include_url=False, include_context=False, include_input=False)
    ]


# Gemini's finishReason values that mean it declined, not that it failed.
GEMINI_REFUSALS = frozenset({"SAFETY", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY"})


def _refuse_anthropic(body: dict) -> None:
    """A declined Claude request is HTTP 200 with stop_reason "refusal" and empty or partial
    content; what came with it is discarded."""
    if body.get("stop_reason") == "refusal":
        details = body.get("stop_details")
        category = details.get("category") if isinstance(details, dict) else None
        logger.warning("Claude declined the request: category=%s", category)
        raise ProviderRefused()


def _refuse_chat_choice(choice) -> None:
    """Chat Completions (OpenAI, OpenRouter): a refusal message or the content filter."""
    message = choice.get("message")
    refusal = message.get("refusal") if isinstance(message, dict) else None
    if choice.get("finish_reason") == "content_filter" or refusal:
        raise ProviderRefused()


def _refuse_gemini(body: dict) -> None:
    """A blocked prompt has no candidates; a blocked answer has its own finishReason."""
    feedback = body.get("promptFeedback")
    if isinstance(feedback, dict) and feedback.get("blockReason"):
        raise ProviderRefused()
    candidates = body.get("candidates")
    first = candidates[0] if isinstance(candidates, list) and candidates else None
    if isinstance(first, dict) and first.get("finishReason") in GEMINI_REFUSALS:
        raise ProviderRefused()


def _validated_structured_result(value, schema, usage: dict | None = None) -> dict:
    if value is None or (isinstance(value, str) and not value.strip()):
        raise ProviderWait("PROVIDER_EMPTY_CONTENT", 30)
    if not isinstance(value, str):
        raise ProviderWait("PROVIDER_SCHEMA_MISMATCH", 30)
    try:
        return schema.model_validate_json(_extract_json_text(value)).model_dump()
    except ValidationError as exc:
        raise ProviderSchemaMismatch(_failed_fields(exc, schema), usage) from exc
    except (TypeError, ValueError) as exc:
        raise ProviderWait("PROVIDER_SCHEMA_MISMATCH", 30) from exc


def _effort_reserve() -> int:
    """Room for thinking set by effort, which has no token cap of its own."""
    return env_int("CLASSROOM_REASONING_EFFORT_MAX_TOKENS", 8192)


def _output_budget(max_output_tokens: int | None) -> int:
    """The answer's token cap: the caller's own for a long answer (AI 出題), else the deployment's."""
    return max_output_tokens or env_int("CLASSROOM_MAX_OUTPUT_TOKENS", 2048)


def _anthropic_budgets(max_output_tokens: int | None) -> tuple[int, int]:
    """(answer, thinking) token reserves; the API gets only their sum, as max_tokens.

    Claude's thinking counts against max_tokens and current models think by default, so an answer
    budget alone lets the thinking cut the JSON off. The split is ours: the thinking number is room
    set aside, not a cap, and longer thinking can still eat into the answer."""
    return (
        _output_budget(max_output_tokens),
        _effort_reserve(),
    )


def _last_user_index(messages) -> int:
    for index in range(len(messages) - 1, -1, -1):
        if messages[index].get("role") == "user":
            return index
    raise ProviderWait("PROVIDER_SCHEMA_MISMATCH", 30)


def _openai_messages(messages, media):
    """Images ride on the last user message as data URLs (Chat Completions content parts)."""
    if not media:
        return messages
    out = [dict(item) for item in messages]
    index = _last_user_index(out)
    out[index]["content"] = [
        {"type": "text", "text": out[index]["content"]},
        *(
            {
                "type": "image_url",
                "image_url": {"url": f"data:{item['mime_type']};base64,{item['data']}"},
            }
            for item in media
        ),
    ]
    return out


def _anthropic_content(text: str, media) -> str | list[dict]:
    if not media:
        return text
    return [
        *(
            {
                "type": "image",
                "source": {"type": "base64", "media_type": item["mime_type"], "data": item["data"]},
            }
            for item in media
        ),
        {"type": "text", "text": text},
    ]


def _gemini_parts(prompt: str, media) -> list[dict]:
    return [
        {"text": prompt},
        *({"inline_data": {"mime_type": m["mime_type"], "data": m["data"]}} for m in media or ()),
    ]


async def _openai_generate(binding, messages, schema, media=None, max_output_tokens=None):
    output_budget = _output_budget(max_output_tokens)
    # OpenRouter takes effort or max_tokens, never both. Gemini 4 there ignores max_tokens: its
    # thinking used the whole cap and cut the JSON off, so effort also gets the larger reserve.
    effort = effort_for(binding)
    reasoning_budget = (
        _effort_reserve() if effort else env_int("CLASSROOM_REASONING_MAX_TOKENS", 1024)
    )
    # OpenAI's reasoning models refuse the older max_tokens.
    cap = "max_completion_tokens" if effort and binding["adapter"] == "openai" else "max_tokens"
    payload = {
        "model": binding["model"],
        "messages": _openai_messages(messages, media),
        "stream": False,
        cap: output_budget + reasoning_budget,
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
            {"exclude": True, "effort": effort}
            if effort
            else {"exclude": True, "max_tokens": reasoning_budget}
        )
    elif effort:
        payload["reasoning_effort"] = effort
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
        _refuse_chat_choice(choice)
        # Cut off at the token cap: the JSON is incomplete, which is not a schema mismatch.
        if choice.get("finish_reason") == "length":
            raise ProviderWait("PROVIDER_OUTPUT_TRUNCATED", 30)
        message = choice["message"]
        raw = message.get("content")
    except (AttributeError, IndexError, KeyError, TypeError) as exc:
        raise ProviderWait("PROVIDER_SCHEMA_MISMATCH", 30) from exc
    usage = body.get("usage", {})
    return _validated_structured_result(raw, schema, usage), usage, body.get("model")


def _anthropic_messages(messages, media) -> tuple[str, list[dict]]:
    system = "\n\n".join(item["content"] for item in messages if item.get("role") == "system")
    ordinary = [
        {
            "role": item["role"] if item["role"] in {"user", "assistant"} else "user",
            "content": item["content"],
        }
        for item in messages
        if item.get("role") != "system"
    ]
    if media:
        index = _last_user_index(ordinary)
        ordinary[index]["content"] = _anthropic_content(ordinary[index]["content"], media)
    return system, ordinary


def _anthropic_effort(binding) -> dict:
    """The part of the payload that sets the effort; empty for a model without one."""
    effort = effort_for(binding)
    return {"output_config": {"effort": effort}} if effort else {}


async def _anthropic_send(binding, payload: dict, schema) -> httpx.Response:
    """Claude held to the schema by the API (structured outputs), not by the prompt alone: asked
    only in words, Claude Haiku 5.5 answered most messages after the final summary in plain prose.

    A model or account without structured outputs answers 400 before writing anything (not
    billed); it is then asked the way it was before, with the schema in the prompt. The effort in
    the payload's own output_config stays in both requests."""
    native = {
        **payload.get("output_config", {}),
        "format": {"type": "json_schema", "schema": anthropic_response_schema(schema)},
    }
    try:
        return await _bounded_request(
            binding,
            method="POST",
            path="/v1/messages",
            payload={**payload, "output_config": native},
            timeout=120,
        )
    except ProviderHTTPError as exc:
        if exc.status != 400:
            raise
    logger.warning(
        "Claude refused the structured output request, asking without it: model=%s schema=%s",
        binding["model"],
        schema.__name__,
    )
    return await _bounded_request(
        binding, method="POST", path="/v1/messages", payload=payload, timeout=120
    )


async def _anthropic_generate(binding, messages, schema, media=None, max_output_tokens=None):
    system, ordinary = _anthropic_messages(messages, media)
    payload = {
        "model": binding["model"],
        "max_tokens": sum(_anthropic_budgets(max_output_tokens)),
        "system": system + _schema_instruction(schema),
        "messages": ordinary,
        **_anthropic_effort(binding),
    }
    response = await _anthropic_send(binding, payload, schema)
    body = _provider_json(response)
    _refuse_anthropic(body)
    # Models after 5.5 say so when the output never matched; what came back may be cut short.
    if body.get("stop_reason") == "schema_enforcement_failed":
        raise ProviderSchemaMismatch([("", "schema_enforcement_failed")], body.get("usage", {}))
    # Cut off at the token cap: the JSON is incomplete, which is not a schema mismatch.
    if body.get("stop_reason") == "max_tokens":
        raise ProviderWait("PROVIDER_OUTPUT_TRUNCATED", 30)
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


def _gemini_thinking(binding, output_budget: int) -> tuple[dict, int]:
    """Gemini's thinking counts against maxOutputTokens, so a lone output budget can end the JSON
    early. As on the OpenAI path, the cap is both budgets and thinking gets its own."""
    reasoning_budget = env_int("CLASSROOM_REASONING_MAX_TOKENS", 1024)
    thinking: dict = {"thinkingBudget": reasoning_budget}
    effort = effort_for(binding)
    if effort:
        # Gemini 4 rejects thinkingBudget; thinkingLevel has no token cap, so leave it room.
        reasoning_budget = _effort_reserve()
        thinking = {"thinkingLevel": effort.upper()}
    return thinking, output_budget + reasoning_budget


def _gemini_prompt(messages) -> str:
    return "\n\n".join(
        f"{item.get('role', 'user')}: {item.get('content', '')}" for item in messages
    )


async def _gemini_generate(binding, messages, schema, media=None, max_output_tokens=None):
    output_budget = _output_budget(max_output_tokens)
    thinking, cap = _gemini_thinking(binding, output_budget)
    model = quote(binding["model"], safe="-._/")
    prompt = _gemini_prompt(messages)
    response = await _bounded_request(
        binding,
        method="POST",
        path=f"/v1beta/models/{model}:generateContent",
        payload={
            "contents": [{"role": "user", "parts": _gemini_parts(prompt, media)}],
            "generationConfig": {
                "responseMimeType": "application/json",
                "responseSchema": gemini_response_schema(schema),
                "maxOutputTokens": cap,
                "thinkingConfig": thinking,
            },
        },
        timeout=120,
    )
    body = _provider_json(response)
    _refuse_gemini(body)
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


# ---- web search (AI 出題 looks up reports when the teacher's materials are thin) ----
#
# A search call answers in free text; the sources are what the service attached to that text
# (Gemini's grounding chunks, Anthropic's citations, OpenAI's url_citation annotations), never
# links the model wrote. The result is {"text": ..., "sources": [{url, title, quote}]}.

SEARCH_ADAPTERS = frozenset({"gemini", "anthropic", "openai", "openrouter"})
SEARCH_SOURCE_LIMIT = 20
QUOTE_LIMIT = 1500


def supports_web_search(binding: dict) -> bool:
    """openai-compatible services differ in whether and how they search: not offered there."""
    return binding.get("adapter") in SEARCH_ADAPTERS


def _source(sources: dict[str, dict], url, title, quote) -> None:
    if not isinstance(url, str) or not url.startswith(("https://", "http://")):
        return
    entry = sources.setdefault(url, {"url": url, "title": str(title or "")[:300], "quote": ""})
    if isinstance(quote, str) and quote.strip() and quote.strip() not in entry["quote"]:
        joined = (entry["quote"] + " ／ " + quote.strip()) if entry["quote"] else quote.strip()
        entry["quote"] = joined[:QUOTE_LIMIT]


def _passage(said: str) -> str:
    """A cited span as a page's passage: none when it is a link or a piece of JSON (an answer
    written as a JSON object, as 查一查's is, gets its citations on its keys and addresses)."""
    said = said.strip()
    if "://" in said or '":' in said or said[:1] in {"{", "[", "(", '"'}:
        return ""
    return said


def _search_result(text: str, sources: dict[str, dict], schema) -> dict:
    if not text.strip():
        raise ProviderWait("PROVIDER_EMPTY_CONTENT", 30)
    try:
        return schema.model_validate(
            {"text": text.strip(), "sources": list(sources.values())[:SEARCH_SOURCE_LIMIT]}
        ).model_dump()
    except ValidationError as exc:
        raise ProviderWait("PROVIDER_SCHEMA_MISMATCH", 30) from exc


async def _gemini_search(binding, messages, schema, web_search, media, max_output_tokens):
    """Grounding with Google Search: the chunks are the pages, the supports say which sentence
    each one backs. The chunk uri is Google's redirect link; the caller resolves it."""
    thinking, cap = _gemini_thinking(binding, _output_budget(max_output_tokens))
    model = quote(binding["model"], safe="-._/")
    response = await _bounded_request(
        binding,
        method="POST",
        path=f"/v1beta/models/{model}:generateContent",
        payload={
            "contents": [{"role": "user", "parts": _gemini_parts(_gemini_prompt(messages), media)}],
            "tools": [{"google_search": {}}],
            "generationConfig": {"maxOutputTokens": cap, "thinkingConfig": thinking},
        },
        timeout=180,
    )
    body = _provider_json(response)
    _refuse_gemini(body)
    try:
        candidate = body["candidates"][0]
        if candidate.get("finishReason") == "MAX_TOKENS":
            raise ProviderWait("PROVIDER_OUTPUT_TRUNCATED", 30)
        parts = candidate.get("content", {}).get("parts") or []
        text = "".join(
            p.get("text", "") for p in parts if isinstance(p, dict) and not p.get("thought")
        )
        grounding = candidate.get("groundingMetadata") or {}
    except (AttributeError, IndexError, KeyError, TypeError) as exc:
        raise ProviderWait("PROVIDER_SCHEMA_MISMATCH", 30) from exc
    chunks = [
        c.get("web") or {} for c in grounding.get("groundingChunks") or [] if isinstance(c, dict)
    ]
    backed: dict[int, list[str]] = {}
    for support in grounding.get("groundingSupports") or []:
        if not isinstance(support, dict):
            continue
        said = (support.get("segment") or {}).get("text") or ""
        for index in support.get("groundingChunkIndices") or []:
            if isinstance(index, int):
                backed.setdefault(index, []).append(said)
    sources: dict[str, dict] = {}
    for index, chunk in enumerate(chunks):
        if index in backed:  # only pages the answer actually rests on
            said = " ".join(p for p in map(_passage, backed[index]) if p)
            _source(sources, chunk.get("uri"), chunk.get("title"), said)
    if not sources:
        # No supports (a JSON answer): the chunks whose article the answer names.
        for url, chunk in await _named_chunks(text, chunks):
            _source(sources, url, chunk.get("title"), "")
    return _search_result(text, sources, schema), body.get("usageMetadata", {}), binding["model"]


# Gemini's chunks link to the article through Google's redirect; their title is only the site.
GROUNDING_REDIRECT_HOST = "vertexaisearch.cloud.google.com"
GROUNDING_REDIRECT_SECONDS = 8


async def _grounding_target(uri: str) -> str | None:
    """Where one of Google's grounding redirect links points (its Location, not followed); None
    when it cannot be read. Only Google's own redirect host is asked: a chunk link elsewhere is
    the article itself."""
    if (urlparse(uri).hostname or "").casefold() != GROUNDING_REDIRECT_HOST:
        return uri
    try:
        async with httpx.AsyncClient(timeout=5, follow_redirects=False) as client:
            response = await client.get(uri)
    except httpx.HTTPError:
        return None
    location = response.headers.get("location") or ""
    if response.is_redirect and location.startswith(("https://", "http://")):
        return location
    return None


async def _grounding_targets(uris: list[str]) -> list[str | None]:
    """_grounding_target of every link at once, within GROUNDING_REDIRECT_SECONDS: a link not read
    by then is None."""
    tasks = [asyncio.ensure_future(_grounding_target(uri)) for uri in uris]
    if not tasks:
        return []
    try:
        await asyncio.wait(tasks, timeout=GROUNDING_REDIRECT_SECONDS)
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
    return [
        task.result() if not task.cancelled() and task.exception() is None else None
        for task in tasks
    ]


async def _named_chunks(answer: str, chunks: list[dict]) -> list[tuple[str, dict]]:
    """Grounding chunks whose article the answer names, in the answer's order, each with that
    article's own address. A chunk is matched by the whole address (its redirect resolved first),
    never by its site alone: two articles of one site are two pages, and a chunk whose redirect
    cannot be read matches only its own link. Every chunk is one the search returned."""
    addresses = [match.rstrip(".,;") for match in _NAMED_URL.findall(answer)]
    if not addresses:
        return []
    uris = [str(chunk.get("uri") or "") for chunk in chunks]
    targets = await _grounding_targets(uris)
    named: list[tuple[str, dict]] = []
    taken: set[int] = set()
    for address in addresses:
        key = _url_key(address)
        for index, (chunk, uri, target) in enumerate(zip(chunks, uris, targets, strict=True)):
            if index in taken or not uri:
                continue
            if (target and _url_key(target) == key) or _url_key(uri) == key:
                taken.add(index)
                named.append((target or uri, chunk))
                break
    return named


async def _anthropic_search(binding, messages, schema, web_search, media, max_output_tokens):
    """The basic web_search tool (20250305): its text blocks carry web_search_result_location
    citations. A long search pauses the turn (pause_turn); it is continued a few times, and each
    response carries only what came after the pause.

    An answer written as a JSON object (查一查) gets no citations: Claude cites prose only. The
    sources are then the pages of the tool's own results whose address the answer names, so they
    are still pages the service returned, never a link the model made up."""
    system, ordinary = _anthropic_messages(messages, media)
    tool: dict = {
        "type": "web_search_20250305",
        "name": "web_search",
        "max_uses": int(web_search.get("max_uses", 5)),
    }
    if web_search.get("allowed_domains"):
        tool["allowed_domains"] = list(web_search["allowed_domains"])
    conversation = list(ordinary)
    usage: dict = {}
    body: dict = {}
    replies: list[dict] = []
    for _ in range(4):
        response = await _bounded_request(
            binding,
            method="POST",
            path="/v1/messages",
            payload={
                "model": binding["model"],
                "max_tokens": sum(_anthropic_budgets(max_output_tokens)),
                "system": system,
                "messages": conversation,
                "tools": [tool],
                **_anthropic_effort(binding),
            },
            timeout=180,
        )
        body = _provider_json(response)
        if isinstance(body, dict):
            replies.append(body)
        for key, value in (body.get("usage") or {}).items():
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                usage[key] = usage.get(key, 0) + value
        if body.get("stop_reason") != "pause_turn":
            break
        conversation = [*conversation, {"role": "assistant", "content": body.get("content", [])}]
    _refuse_anthropic(body)
    if body.get("stop_reason") == "max_tokens":
        raise ProviderWait("PROVIDER_OUTPUT_TRUNCATED", 30)
    if not isinstance(body.get("content"), list):
        raise ProviderWait("PROVIDER_SCHEMA_MISMATCH", 30)
    text: list[str] = []
    sources: dict[str, dict] = {}
    results: dict[str, str] = {}
    searched = failed = 0
    for reply in replies:
        for block in reply.get("content") or []:
            if not isinstance(block, dict):
                continue
            found = block.get("content")
            if block.get("type") == "web_search_tool_result":
                searched += 1
                failed += not isinstance(found, list)
            if block.get("type") == "web_search_tool_result" and isinstance(found, list):
                for item in found:
                    if isinstance(item, dict) and isinstance(item.get("url"), str):
                        results.setdefault(item["url"], str(item.get("title") or ""))
            if block.get("type") != "text":
                continue
            text.append(str(block.get("text") or ""))
            for cite in block.get("citations") or []:
                if isinstance(cite, dict) and cite.get("type") == "web_search_result_location":
                    _source(sources, cite.get("url"), cite.get("title"), cite.get("cited_text"))
    if searched and failed == searched:
        # Every search came back as web_search_tool_result_error (a refused domain, the service
        # down): the answer is written without the web, so it is a failure, not "nothing found".
        raise ProviderWait("PROVIDER_AVAILABILITY", 30)
    answer = "".join(text)
    if not sources:
        for url in _named_results(answer, results):
            _source(sources, url, results[url], "")
    return _search_result(answer, sources, schema), usage, body.get("model")


_NAMED_URL = re.compile(r"https?://[^\s\"'<>)\]}，。、」]+")


# Wikipedia serves one article under its script variants (/zh-tw/, /zh-hant/, /wiki/ …).
_WIKI_VARIANT = re.compile(r"(wikipedia\.org)/(?:wiki|zh(?:-[a-z]+)?)/")


_TRACKING_PARAM = re.compile(r"^(utm_[a-z]+|fbclid|gclid)=", re.IGNORECASE)


def _url_key(url: str) -> str:
    """One article's address however it was written: scheme, www./m., a fragment, tracking
    parameters and a trailing slash aside. The host and the whole path still count: another
    article of the same site is another key."""
    parts = urlparse(unquote(url).strip())
    host = (parts.hostname or "").casefold()
    for prefix in ("www.", "m."):
        if host.startswith(prefix):
            host = host[len(prefix) :]
    query = "&".join(
        item for item in parts.query.split("&") if item and not _TRACKING_PARAM.match(item)
    )
    key = f"{host}{parts.path}".rstrip("/").casefold() + (f"?{query}" if query else "")
    return _WIKI_VARIANT.sub(r"\1/wiki/", key)


def _named_results(answer: str, results: dict[str, str]) -> list[str]:
    """The search results whose address the answer names, in the answer's order."""
    by_key = {_url_key(url): url for url in results}
    named: list[str] = []
    for match in _NAMED_URL.findall(answer):
        url = by_key.get(_url_key(match.rstrip(".,;")))
        if url is not None and url not in named:
            named.append(url)
    return named


def _annotated_sources(text: str, annotations) -> dict[str, dict]:
    sources: dict[str, dict] = {}
    for note in annotations or []:
        if not isinstance(note, dict) or note.get("type") != "url_citation":
            continue
        nested = note.get("url_citation")
        cite: dict = nested if isinstance(nested, dict) else note
        start, end = cite.get("start_index"), cite.get("end_index")
        said = text[start:end] if isinstance(start, int) and isinstance(end, int) else ""
        _source(sources, cite.get("url"), cite.get("title"), cite.get("content") or _passage(said))
    return sources


async def _openai_search(binding, messages, schema, web_search, media, max_output_tokens):
    """OpenAI's Responses API with its web_search tool; citations are url_citation annotations.

    The search's own result list (web_search_call.action.sources, asked for with include) stands
    in when the answer is not annotated (a JSON answer): the listed pages the answer names."""
    chat = _openai_messages(messages, None)
    inputs: list[dict] = []
    for item in chat:
        role = "developer" if item.get("role") == "system" else item.get("role", "user")
        inputs.append({"role": role, "content": item.get("content", "")})
    if media:
        index = _last_user_index(inputs)
        inputs[index]["content"] = [
            {"type": "input_text", "text": inputs[index]["content"]},
            *(
                {"type": "input_image", "image_url": f"data:{m['mime_type']};base64,{m['data']}"}
                for m in media
            ),
        ]
    effort = effort_for(binding)
    response = await _bounded_request(
        binding,
        method="POST",
        path="/responses",
        payload={
            "model": binding["model"],
            "input": inputs,
            "tools": [{"type": "web_search"}],
            "include": ["web_search_call.action.sources"],
            "max_output_tokens": _output_budget(max_output_tokens) + _effort_reserve(),
            **({"reasoning": {"effort": effort}} if effort else {}),
        },
        timeout=180,
    )
    body = _provider_json(response)
    incomplete = body.get("incomplete_details")
    if isinstance(incomplete, dict) and incomplete.get("reason") == "content_filter":
        raise ProviderRefused()
    if any(
        isinstance(part, dict) and part.get("type") == "refusal"
        for item in body.get("output") or []
        if isinstance(item, dict) and item.get("type") == "message"
        for part in item.get("content") or []
    ):
        raise ProviderRefused()
    if body.get("status") == "incomplete":
        raise ProviderWait("PROVIDER_OUTPUT_TRUNCATED", 30)
    text = ""
    sources: dict[str, dict] = {}
    results: dict[str, str] = {}
    for item in body.get("output") or []:
        if not isinstance(item, dict):
            continue
        if item.get("type") == "web_search_call":
            action = item.get("action")
            listed = action.get("sources") if isinstance(action, dict) else None
            for found in listed if isinstance(listed, list) else []:
                if isinstance(found, dict) and isinstance(found.get("url"), str):
                    results.setdefault(found["url"], str(found.get("title") or ""))
            continue
        if item.get("type") != "message":
            continue
        for part in item.get("content") or []:
            if isinstance(part, dict) and part.get("type") == "output_text":
                said = str(part.get("text") or "")
                for url, entry in _annotated_sources(said, part.get("annotations")).items():
                    sources.setdefault(url, entry)
                text += said
    if not sources:
        for url in _named_results(text, results):
            _source(sources, url, results[url], "")
    return _search_result(text, sources, schema), body.get("usage", {}), body.get("model")


async def _openrouter_search(binding, messages, schema, web_search, media, max_output_tokens):
    """OpenRouter's web plugin on Chat Completions; citations come back as message annotations.

    The annotations are the only pages the service vouches for (there is no separate result
    list): an answer without them has no source, whatever addresses it writes."""
    response = await _bounded_request(
        binding,
        method="POST",
        path="/chat/completions",
        payload={
            "model": binding["model"],
            "messages": _openai_messages(messages, media),
            "stream": False,
            "max_tokens": _output_budget(max_output_tokens) + _effort_reserve(),
            "plugins": [{"id": "web", "max_results": int(web_search.get("max_uses", 5))}],
            # No require_parameters here: a model without effort ignores it, so it keeps "low".
            "reasoning": {"exclude": True, "effort": effort_for(binding) or "low"},
        },
        timeout=180,
    )
    body = _provider_json(response)
    try:
        choice = body["choices"][0]
        _refuse_chat_choice(choice)
        if choice.get("finish_reason") == "length":
            raise ProviderWait("PROVIDER_OUTPUT_TRUNCATED", 30)
        message = choice["message"]
        text = str(message.get("content") or "")
    except (AttributeError, IndexError, KeyError, TypeError) as exc:
        raise ProviderWait("PROVIDER_SCHEMA_MISMATCH", 30) from exc
    sources = _annotated_sources(text, message.get("annotations"))
    return _search_result(text, sources, schema), body.get("usage", {}), body.get("model")


_SEARCHERS = {
    "gemini": _gemini_search,
    "anthropic": _anthropic_search,
    "openai": _openai_search,
    "openrouter": _openrouter_search,
}


async def generate(
    binding,
    messages,
    schema,
    on_delta,
    *,
    media: list[dict] | None = None,
    web_search: dict | None = None,
    max_output_tokens: int | None = None,
):
    """One provider call. ``media``: images ({mime_type, data: base64}) sent with the last user
    message. ``web_search``: answer with the service's own web search ({max_uses,
    allowed_domains}); the schema then takes {"text", "sources"} (see supports_web_search)."""
    started = time.monotonic()
    adapter = binding["adapter"]
    # 只在有給的時候才帶：一般呼叫跟以前完全一樣
    extra: dict[str, object] = {}
    if media:
        extra["media"] = media
    if max_output_tokens is not None:
        extra["max_output_tokens"] = max_output_tokens
    try:
        if web_search is not None:
            searcher = _SEARCHERS.get(adapter)
            if searcher is None:
                raise ProviderWait("PROVIDER_ADAPTER_REQUIRED", 60)
            result, usage, actual_model = await searcher(
                binding, messages, schema, web_search, media, max_output_tokens
            )
        elif adapter in {
            "openrouter",
            "openai",
            "openai-compatible",
        }:
            result, usage, actual_model = await _openai_generate(binding, messages, schema, **extra)
        elif adapter == "anthropic":
            result, usage, actual_model = await _anthropic_generate(
                binding, messages, schema, **extra
            )
        elif adapter == "gemini":
            result, usage, actual_model = await _gemini_generate(binding, messages, schema, **extra)
        else:
            raise ProviderWait("PROVIDER_ADAPTER_REQUIRED", 60)
    except ProviderSchemaMismatch as exc:
        exc.audit = _audit(
            binding, exc.usage, None, started, max_output_tokens, searched=web_search is not None
        )
        raise

    visible = result.get("reply_text") or result.get("text") or ""
    if visible:
        await on_delta(visible)
    audit = _audit(
        binding, usage, actual_model, started, max_output_tokens, searched=web_search is not None
    )
    # Successful calls only: a failed one records no cost (需求，維持現狀).
    cost = _reported_cost(adapter, usage)
    if cost is not None:
        audit["estimated_cost"] = cost
    return result, audit


def _audit(
    binding,
    usage: dict,
    actual_model,
    started: float,
    max_output_tokens: int | None = None,
    *,
    searched: bool = False,
) -> dict:
    adapter = binding["adapter"]
    output_budget = env_int("CLASSROOM_MAX_OUTPUT_TOKENS", 2048)
    effort = effort_for(binding)
    # A search on OpenRouter or OpenAI sets the larger reserve aside whatever the model.
    reasoning_budget = (
        _effort_reserve()
        if effort or (searched and adapter in {"openrouter", "openai"})
        else env_int("CLASSROOM_REASONING_MAX_TOKENS", 1024)
        if adapter in {"openrouter", "gemini"}
        else None
    )
    if adapter == "anthropic":
        output_budget, reasoning_budget = _anthropic_budgets(max_output_tokens)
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
        "output_budget_tokens": output_budget,
        "reasoning_budget_tokens": reasoning_budget,
        "reasoning_effort": effort,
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
