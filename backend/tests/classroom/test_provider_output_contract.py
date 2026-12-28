import asyncio
import json
import re

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.modules.llm_runtime.contracts import (
    CitedSummary,
    OtherSuggestionResult,
    SoloAfterSummaryTurn,
)
from app.modules.ai_providers.service import provider_error_status
from app.classroom_app import create_app
from app.modules.platform import storage as storage
from app.modules.ai_providers import classroom_gateway as gateway
from app.modules.ai_providers.classroom_provider import (
    ProviderHTTPError,
    ProviderSchemaMismatch,
    ProviderWait,
)
from app.modules.ai_providers.provider_schema import anthropic_response_schema
from app.modules.identity_access.repositories import Mail
from app.modules.ai_providers.repositories import CallAudit


class FakeResponse:
    def __init__(self, body):
        self._body = body

    def json(self):
        return self._body


def binding(adapter: str) -> dict:
    return {
        "adapter": adapter,
        "model": "fixture-model",
        "profile_id": "profile-1",
        "owner_id": "owner-1",
        "role": "other_suggestion",
    }


@pytest.mark.parametrize(
    ("adapter", "body", "runner"),
    [
        (
            "openrouter",
            {"choices": [{"message": {"content": None}}], "usage": {}, "model": "fixture"},
            gateway._openai_generate,
        ),
        (
            "anthropic",
            {"content": [], "usage": {}, "model": "fixture"},
            gateway._anthropic_generate,
        ),
        (
            "gemini",
            {"candidates": [{"content": {"parts": [{"text": None}]}}], "usageMetadata": {}},
            gateway._gemini_generate,
        ),
    ],
)
def test_provider_empty_content_becomes_provider_wait(monkeypatch, adapter, body, runner):
    async def request(*_, **__):
        return FakeResponse(body)

    monkeypatch.setattr(gateway, "_bounded_request", request)
    with pytest.raises(ProviderWait, match="PROVIDER_EMPTY_CONTENT"):
        asyncio.run(
            runner(binding(adapter), [{"role": "user", "content": "test"}], OtherSuggestionResult)
        )


@pytest.mark.parametrize("raw", ["not json", '{"unexpected": true}'])
def test_invalid_or_mismatched_json_becomes_provider_wait(raw):
    with pytest.raises(ProviderWait, match="PROVIDER_SCHEMA_MISMATCH"):
        gateway._validated_structured_result(raw, OtherSuggestionResult)


@pytest.mark.parametrize(
    ("raw", "schema", "fields"),
    [
        (
            '{"suggestion_text": ""}',
            OtherSuggestionResult,
            [("suggestion_text", "string_too_short")],
        ),
        (
            '{"points": [{"text": "", "sources": []}]}',
            CitedSummary,
            [("points.0.text", "string_too_short")],
        ),
        ("{}", OtherSuggestionResult, [("suggestion_text", "missing")]),
    ],
)
def test_a_schema_mismatch_names_the_fields_that_failed_and_keeps_its_code(raw, schema, fields):
    with pytest.raises(ProviderSchemaMismatch) as caught:
        gateway._validated_structured_result(raw, schema)
    assert (caught.value.reason, caught.value.seconds) == ("PROVIDER_SCHEMA_MISMATCH", 30)
    assert caught.value.fields == fields


def test_a_reply_that_is_not_json_is_named_as_a_whole():
    with pytest.raises(ProviderSchemaMismatch) as caught:
        gateway._validated_structured_result("not json", OtherSuggestionResult)
    assert caught.value.reason == "PROVIDER_SCHEMA_MISMATCH"
    assert caught.value.fields == [("", "json_invalid")]


FLAGS = {"off_topic": 0, "malicious_off_topic": 0, "danger_tendency": 0}
TALK = {"reply_text": "你覺得呢？", "flags": FLAGS, "guard": "on_topic"}


@pytest.mark.parametrize(
    ("reply", "fields"),
    [
        ({k: v for k, v in TALK.items() if k != "guard"}, [("guard", "missing")]),
        (
            {"reply_text": "好", "flags": {**FLAGS, "guard": "on_topic"}},
            [("flags.guard", "extra_forbidden"), ("guard", "missing")],
        ),
        ({**TALK, "guard": {"status": "on_topic"}}, [("guard", "literal_error")]),
        ({**TALK, "flags": {**FLAGS, "gave_reason": 1}}, [("flags.?", "extra_forbidden")]),
        ({**TALK, "flags": {**FLAGS, "off_topic": 2}}, [("flags.off_topic", "less_than_equal")]),
        ({**TALK, "學生說他很難過": "x"}, [("?", "extra_forbidden")]),
    ],
    ids=["no-guard", "guard-in-flags", "guard-object", "more-flags", "flag-2", "made-up-key"],
)
def test_each_way_a_talk_reply_breaks_the_format_is_named_without_its_words(reply, fields):
    """A key the model made up could be the student's words: only the contract's own names stay."""
    with pytest.raises(ProviderSchemaMismatch) as caught:
        gateway._validated_structured_result(
            json.dumps(reply, ensure_ascii=False), SoloAfterSummaryTurn
        )
    assert caught.value.fields == fields


@pytest.mark.parametrize("zero", [False, "0", 0])
def test_a_flag_written_as_false_or_as_text_is_the_same_flag(zero):
    reply = {**TALK, "flags": {**FLAGS, "off_topic": zero}}
    result = gateway._validated_structured_result(json.dumps(reply), SoloAfterSummaryTurn)
    assert result["flags"] == FLAGS


def test_a_schema_mismatch_carries_the_failed_calls_audit(monkeypatch):
    """The re-ask after an empty field counts both calls, so the first one's usage must survive."""
    usage = {"prompt_tokens": 40, "completion_tokens": 5, "total_tokens": 45}

    async def request(*_, **__):
        return FakeResponse(
            {"choices": [{"message": {"content": '{"suggestion_text": ""}'}}], "usage": usage}
        )

    monkeypatch.setattr(gateway, "_bounded_request", request)
    with pytest.raises(ProviderSchemaMismatch) as caught:
        asyncio.run(
            gateway.generate(
                binding("openrouter"),
                [{"role": "user", "content": "test"}],
                OtherSuggestionResult,
                None,
            )
        )
    assert caught.value.audit["token_usage"] == usage
    assert caught.value.audit["provider_profile_id"] == "profile-1"


def test_openrouter_requires_structured_output_capability(monkeypatch):
    monkeypatch.setenv("CLASSROOM_MAX_OUTPUT_TOKENS", "200")
    monkeypatch.setenv("CLASSROOM_REASONING_MAX_TOKENS", "50")
    captured = {}

    async def request(*_, **kwargs):
        captured.update(kwargs["payload"])
        return FakeResponse(
            {
                "choices": [{"message": {"content": json.dumps({"suggestion_text": "新的角度"})}}],
                "usage": {},
                "model": "fixture-model",
            }
        )

    monkeypatch.setattr(gateway, "_bounded_request", request)
    asyncio.run(
        gateway._openai_generate(
            binding("openrouter"),
            [{"role": "user", "content": "test"}],
            OtherSuggestionResult,
        )
    )
    assert captured["provider"] == {"require_parameters": True}
    assert captured["reasoning"] == {"exclude": True, "max_tokens": 50}
    assert captured["max_tokens"] == 250


def test_openrouter_gemini_4_thinks_by_effort_with_room_for_the_answer(monkeypatch):
    """Gemini 4 on OpenRouter ignores reasoning.max_tokens; its thinking took the whole 3,072-token
    cap and cut the JSON off (production 11-27). It gets reasoning.effort and a larger cap instead."""
    monkeypatch.setenv("CLASSROOM_MAX_OUTPUT_TOKENS", "200")
    monkeypatch.setenv("CLASSROOM_REASONING_MAX_TOKENS", "50")
    monkeypatch.setenv("CLASSROOM_REASONING_EFFORT_MAX_TOKENS", "4000")
    captured = {}

    async def request(*_, **kwargs):
        captured.update(kwargs["payload"])
        return FakeResponse(
            {
                "choices": [
                    {
                        "message": {"content": json.dumps({"suggestion_text": "新的角度"})},
                        "finish_reason": "stop",
                    }
                ],
                "usage": {},
                "model": "google/gemini-4-hydrogen",
            }
        )

    monkeypatch.setattr(gateway, "_bounded_request", request)
    gemini4 = {**binding("openrouter"), "model": "google/gemini-4-hydrogen"}
    result, _, _ = asyncio.run(
        gateway._openai_generate(
            gemini4, [{"role": "user", "content": "test"}], OtherSuggestionResult
        )
    )
    assert result == {"suggestion_text": "新的角度"}
    assert captured["reasoning"] == {"exclude": True, "effort": "low"}
    assert captured["max_tokens"] == 4200


def _capture_openrouter(monkeypatch, model):
    captured = {}

    async def request(*_, **kwargs):
        captured.update(kwargs["payload"])
        return FakeResponse(
            {
                "choices": [
                    {
                        "message": {"content": json.dumps({"suggestion_text": "新的角度"})},
                        "finish_reason": "stop",
                    }
                ],
                "usage": {},
                "model": "google/gemini-4-argon",
            }
        )

    monkeypatch.setattr(gateway, "_bounded_request", request)
    asyncio.run(
        gateway._openai_generate(
            {**binding("openrouter"), "model": model},
            [{"role": "user", "content": "test"}],
            OtherSuggestionResult,
        )
    )
    return captured


@pytest.mark.parametrize("model", ["openrouter/auto", "openrouter/free", "@preset/classroom"])
def test_openrouter_routers_that_may_pick_gemini_4_think_by_effort(monkeypatch, model):
    """The router picks the upstream model per request, so a reasoning.max_tokens cap can land on
    Gemini 4, which ignores it and runs out of room for the JSON."""
    monkeypatch.setenv("CLASSROOM_MAX_OUTPUT_TOKENS", "200")
    monkeypatch.setenv("CLASSROOM_REASONING_EFFORT_MAX_TOKENS", "4000")
    captured = _capture_openrouter(monkeypatch, model)
    assert captured["reasoning"] == {"exclude": True, "effort": "low"}
    assert captured["max_tokens"] == 4200


@pytest.mark.parametrize(
    ("setting", "effort"),
    [("high", "high"), ("Medium", "medium"), ("extreme", "low"), ("", "low")],
)
def test_reasoning_effort_follows_the_setting_and_falls_back_to_low(monkeypatch, setting, effort):
    monkeypatch.setenv("CLASSROOM_REASONING_EFFORT", setting)
    captured = _capture_openrouter(monkeypatch, "google/gemini-4-argon")
    assert captured["reasoning"] == {"exclude": True, "effort": effort}


def test_openrouter_cut_off_at_the_token_cap_is_truncated_not_a_schema_mismatch(monkeypatch):
    async def request(*_, **__):
        return FakeResponse(
            {
                "choices": [
                    {"message": {"content": '{"suggestion_text": "新的'}, "finish_reason": "length"}
                ],
                "usage": {"completion_tokens": 3072},
            }
        )

    monkeypatch.setattr(gateway, "_bounded_request", request)
    with pytest.raises(ProviderWait, match="PROVIDER_OUTPUT_TRUNCATED"):
        asyncio.run(
            gateway._openai_generate(
                binding("openrouter"), [{"role": "user", "content": "test"}], OtherSuggestionResult
            )
        )


def gemini_body(text, finish="STOP"):
    return {
        "candidates": [{"content": {"parts": [{"text": text}]}, "finishReason": finish}],
        "usageMetadata": {},
    }


def test_gemini_thinking_has_its_own_budget_on_top_of_the_output(monkeypatch):
    monkeypatch.setenv("CLASSROOM_MAX_OUTPUT_TOKENS", "200")
    monkeypatch.setenv("CLASSROOM_REASONING_MAX_TOKENS", "50")
    captured = {}

    async def request(*_, **kwargs):
        captured.update(kwargs["payload"]["generationConfig"])
        return FakeResponse(gemini_body(json.dumps({"suggestion_text": "新的角度"})))

    monkeypatch.setattr(gateway, "_bounded_request", request)
    result, _, _ = asyncio.run(
        gateway._gemini_generate(
            binding("gemini"), [{"role": "user", "content": "test"}], OtherSuggestionResult
        )
    )
    assert result == {"suggestion_text": "新的角度"}
    assert captured["maxOutputTokens"] == 250
    assert captured["thinkingConfig"] == {"thinkingBudget": 50}


def _capture_gemini(monkeypatch, model):
    captured = {}

    async def request(*_, **kwargs):
        captured.update(kwargs["payload"]["generationConfig"])
        return FakeResponse(gemini_body(json.dumps({"suggestion_text": "新的角度"})))

    monkeypatch.setattr(gateway, "_bounded_request", request)
    asyncio.run(
        gateway._gemini_generate(
            {**binding("gemini"), "model": model},
            [{"role": "user", "content": "test"}],
            OtherSuggestionResult,
        )
    )
    return captured


def test_gemini_4_thinks_by_level_because_it_rejects_a_thinking_budget(monkeypatch):
    """Google's Gemini API returns 400 INVALID_ARGUMENT for thinkingBudget on Gemini 4; the
    control is thinkingLevel, which has no token cap, so the request leaves room for it."""
    monkeypatch.setenv("CLASSROOM_MAX_OUTPUT_TOKENS", "200")
    monkeypatch.setenv("CLASSROOM_REASONING_MAX_TOKENS", "50")
    monkeypatch.setenv("CLASSROOM_REASONING_EFFORT_MAX_TOKENS", "4000")
    monkeypatch.setenv("CLASSROOM_REASONING_EFFORT", "medium")
    captured = _capture_gemini(monkeypatch, "gemini-4-argon")
    assert captured["thinkingConfig"] == {"thinkingLevel": "MEDIUM"}
    assert captured["maxOutputTokens"] == 4200


def test_gemini_3_keeps_the_measured_thinking_budget(monkeypatch):
    monkeypatch.setenv("CLASSROOM_MAX_OUTPUT_TOKENS", "200")
    monkeypatch.setenv("CLASSROOM_REASONING_MAX_TOKENS", "50")
    captured = _capture_gemini(monkeypatch, "gemini-3-flash-preview")
    assert captured["thinkingConfig"] == {"thinkingBudget": 50}
    assert captured["maxOutputTokens"] == 250


def test_gemini_4_audit_records_the_effort_budget(monkeypatch):
    monkeypatch.setenv("CLASSROOM_REASONING_EFFORT_MAX_TOKENS", "4000")
    gemini4 = {**binding("gemini"), "model": "gemini-4-argon"}
    audit = gateway._audit(gemini4, {}, None, 0.0)
    assert audit["reasoning_budget_tokens"] == 4000


def test_gemini_cut_off_at_the_token_cap_is_truncated_not_a_schema_mismatch(monkeypatch):
    async def request(*_, **__):
        return FakeResponse(gemini_body('{"suggestion_text": "新的', finish="MAX_TOKENS"))

    monkeypatch.setattr(gateway, "_bounded_request", request)
    with pytest.raises(ProviderWait, match="PROVIDER_OUTPUT_TRUNCATED"):
        asyncio.run(
            gateway._gemini_generate(
                binding("gemini"), [{"role": "user", "content": "test"}], OtherSuggestionResult
            )
        )


def anthropic_body(text, stop_reason="end_turn"):
    return {
        "content": [{"type": "text", "text": text}],
        "stop_reason": stop_reason,
        "usage": {"output_tokens": 30},
        "model": "claude-fixture",
    }


@pytest.mark.parametrize(("asked", "answer_budget"), [(None, 200), (900, 900)])
def test_claude_thinking_has_its_own_budget_and_the_audit_records_what_was_sent(
    monkeypatch, asked, answer_budget
):
    """Claude's thinking counts against max_tokens: on a lone answer budget the summary turn's
    JSON was cut off. The audit has the same two numbers, a caller's own answer budget too."""
    monkeypatch.setenv("CLASSROOM_MAX_OUTPUT_TOKENS", "200")
    monkeypatch.setenv("CLASSROOM_REASONING_MAX_TOKENS", "50")
    monkeypatch.setenv("CLASSROOM_REASONING_EFFORT_MAX_TOKENS", "4000")
    captured = {}

    async def request(*_, **kwargs):
        captured.update(kwargs["payload"])
        return FakeResponse(anthropic_body(json.dumps({"suggestion_text": "新的角度"})))

    async def no_delta(_):
        return None

    monkeypatch.setattr(gateway, "_bounded_request", request)
    result, audit = asyncio.run(
        gateway.generate(
            binding("anthropic"),
            [{"role": "user", "content": "test"}],
            OtherSuggestionResult,
            no_delta,
            max_output_tokens=asked,
        )
    )
    assert result == {"suggestion_text": "新的角度"}
    assert captured["max_tokens"] == answer_budget + 4000
    assert audit["output_budget_tokens"] == answer_budget
    assert audit["reasoning_budget_tokens"] == 4000


@pytest.mark.parametrize(
    "content",
    [
        [{"type": "text", "text": '{"suggestion_text": "新的'}],
        [{"type": "thinking", "thinking": "", "signature": "x"}],  # no room left for any answer
    ],
)
def test_claude_cut_off_at_the_token_cap_is_truncated_not_a_schema_mismatch(monkeypatch, content):
    async def request(*_, **__):
        return FakeResponse({**anthropic_body(""), "content": content, "stop_reason": "max_tokens"})

    monkeypatch.setattr(gateway, "_bounded_request", request)
    with pytest.raises(ProviderWait, match="PROVIDER_OUTPUT_TRUNCATED"):
        asyncio.run(
            gateway._anthropic_generate(
                binding("anthropic"), [{"role": "user", "content": "test"}], OtherSuggestionResult
            )
        )


def claude(monkeypatch, *answers, schema=SoloAfterSummaryTurn):
    """One Claude call against scripted answers; returns the payloads sent and the outcome."""
    sent, queue = [], list(answers)

    async def request(*_, **kwargs):
        sent.append(kwargs["payload"])
        answer = queue.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return FakeResponse(answer)

    monkeypatch.setattr(gateway, "_bounded_request", request)
    call = gateway._anthropic_generate(
        binding("anthropic"), [{"role": "user", "content": "test"}], schema
    )
    try:
        return sent, asyncio.run(call)[0]
    except ProviderWait as error:
        return sent, error


def test_claude_is_held_to_the_schema_by_the_api_and_still_told_it(monkeypatch):
    sent, result = claude(monkeypatch, anthropic_body(json.dumps(TALK)))
    assert result == TALK and len(sent) == 1
    native = sent[0]["output_config"]["format"]
    assert native == {
        "type": "json_schema",
        "schema": anthropic_response_schema(SoloAfterSummaryTurn),
    }
    assert "matching this schema exactly" in sent[0]["system"]


def test_a_claude_model_without_structured_outputs_is_asked_with_the_prompt_alone(monkeypatch):
    refused = ProviderHTTPError("PROVIDER_HTTP_400", status=400, error=None)
    sent, result = claude(monkeypatch, refused, anthropic_body(json.dumps(TALK)))
    assert result == TALK
    assert [("output_config" in p) for p in sent] == [True, False]
    assert sent[1] == {k: v for k, v in sent[0].items() if k != "output_config"}


@pytest.mark.parametrize("status", [401, 403, 429, 529])
def test_other_claude_errors_are_not_sent_again(monkeypatch, status):
    sent, error = claude(monkeypatch, ProviderHTTPError("X", status=status, error=None))
    assert len(sent) == 1 and error.status == status


def test_claude_giving_up_on_the_schema_is_a_format_failure(monkeypatch):
    """Even when what came back happens to parse: the API says to discard it."""
    body = anthropic_body(json.dumps(TALK), stop_reason="schema_enforcement_failed")
    _, error = claude(monkeypatch, body)
    assert isinstance(error, ProviderSchemaMismatch)
    assert error.fields == [("", "schema_enforcement_failed")]
    assert error.usage == {"output_tokens": 30}


def test_openrouter_model_capabilities_are_exposed(monkeypatch):
    async def request(*_, **__):
        return FakeResponse(
            {
                "data": [
                    {
                        "id": "structured-model",
                        "name": "Structured",
                        "supported_parameters": ["response_format", "tools"],
                        "reasoning": {
                            "supports_max_tokens": True,
                            "default_enabled": True,
                        },
                    },
                    {
                        "id": "plain-model",
                        "name": "Plain",
                        "supported_parameters": ["tools"],
                    },
                ]
            }
        )

    monkeypatch.setattr(gateway, "_bounded_request", request)
    result = asyncio.run(gateway.discover_models(binding("openrouter")))
    first, second = result["models"]
    assert first["structured_outputs"] is True
    assert first["supported_parameters"] == ["response_format", "tools"]
    assert first["reasoning"] == {
        "supports_max_tokens": True,
        "default_enabled": True,
    }
    assert second["structured_outputs"] is False
    assert second["reasoning"] is None


def test_generate_audit_separates_reasoning_and_visible_output(monkeypatch):
    async def generate(_binding, _messages, _schema):
        return (
            {"suggestion_text": "新的角度"},
            {
                "completion_tokens": 120,
                "completion_tokens_details": {"reasoning_tokens": 80},
            },
            "actual-model",
        )

    monkeypatch.setattr(gateway, "_openai_generate", generate)
    monkeypatch.setenv("CLASSROOM_MAX_OUTPUT_TOKENS", "200")
    monkeypatch.setenv("CLASSROOM_REASONING_MAX_TOKENS", "50")

    async def no_delta(_):
        return None

    _, audit = asyncio.run(
        gateway.generate(
            binding("openrouter"),
            [{"role": "user", "content": "test"}],
            OtherSuggestionResult,
            no_delta,
        )
    )
    assert audit["reasoning_tokens"] == 80
    assert audit["visible_output_tokens"] == 40
    assert audit["output_budget_tokens"] == 200
    assert audit["reasoning_budget_tokens"] == 50


def test_gemini_audit_records_the_reasoning_budget(monkeypatch):
    async def generate(_binding, _messages, _schema):
        return {"suggestion_text": "新的角度"}, {}, "fixture-model"

    async def no_delta(_):
        return None

    monkeypatch.setattr(gateway, "_gemini_generate", generate)
    monkeypatch.setenv("CLASSROOM_REASONING_MAX_TOKENS", "50")
    _, audit = asyncio.run(
        gateway.generate(
            binding("gemini"),
            [{"role": "user", "content": "test"}],
            OtherSuggestionResult,
            no_delta,
        )
    )
    assert audit["reasoning_budget_tokens"] == 50


def test_provider_error_status_preserves_typed_application_bodies():
    assert provider_error_status("PROVIDER_EMPTY_CONTENT") == 422
    assert provider_error_status("PROVIDER_OUTPUT_TRUNCATED") == 422
    assert provider_error_status("PROVIDER_SCHEMA_MISMATCH") == 422
    assert provider_error_status("SCRIPT_ASSIST_INVALID_OUTPUT") == 422
    assert provider_error_status("PROVIDER_HTTP_401") == 424
    assert provider_error_status("PROVIDER_TIMEOUT") == 503


DOC = {
    "title": "倫理",
    "mode": "static",
    "questions": [
        {
            "id": "q",
            "title": "題目",
            "scenario": "抉擇",
            "options": [{"id": "a", "text": "甲"}, {"id": "b", "text": "乙"}],
            "duration_seconds": 120,
            "max_focus_turns": 2,
            "scenario_ai": None,
        }
    ],
}


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("CLASSROOM_COOKIE_SECURE", "false")
    monkeypatch.setenv("SOCRATES_ALLOWED_ORIGINS", "http://testserver")
    monkeypatch.setenv("DATABASE_URL", "postgresql://test:test@db/socrates")
    monkeypatch.delenv("SOCRATES_PROVIDER_MASTER_KEY", raising=False)
    storage.configure("sqlite://", create=True)
    storage.Base.metadata.drop_all(storage.engine())
    storage.Base.metadata.create_all(storage.engine())
    with TestClient(create_app(background=False)) as test_client:
        yield test_client


def login(test_client, name: str) -> None:
    password = "Socratic-123456"
    if (
        test_client.post(
            "/api/v2/auth/login", json={"login": name, "password": password}
        ).status_code
        != 200
    ):
        body = {"username": name, "email": name + "@example.org", "password": password}
        assert test_client.post("/api/v2/auth/register", json=body).status_code == 200
        with storage.transaction() as db:
            mail = db.scalars(select(Mail)).all()[-1]
            token = re.search(r"verify_token=(\S+)", mail.body)[1]
        assert test_client.post("/api/v2/auth/verify", json={"token": token}).status_code == 200
    response = test_client.post("/api/v2/auth/login", json={"login": name, "password": password})
    assert response.status_code == 200
    test_client.headers["X-CSRF-Token"] = response.json()["csrf_token"]


def configure_ai(test_client) -> None:
    profile = test_client.post(
        "/api/v2/provider-profiles",
        json={
            "name": "OpenRouter",
            "adapter": "openrouter",
            "default_model": "openrouter/free",
            "credential": "sk-or-test",
        },
    )
    assert profile.status_code == 200, profile.text
    response = test_client.put(
        "/api/v2/ai-settings/account",
        json={
            "default_profile_id": profile.json()["id"],
            "model_matrix": {
                "ai_script_authoring": "openrouter/free",
                "other_suggestion": "openrouter/free",
            },
        },
    )
    assert response.status_code == 200, response.text


def test_provider_contract_failures_surface_as_typed_codes_and_audits(client, monkeypatch):
    async def fail(_binding, _messages, schema, _on_delta):
        reason = (
            "PROVIDER_EMPTY_CONTENT"
            if schema.__name__ == "ScriptAssistResult"
            else "PROVIDER_SCHEMA_MISMATCH"
        )
        raise ProviderWait(reason, 30)

    monkeypatch.setattr(gateway, "generate", fail)
    login(client, "teacher")
    configure_ai(client)

    assist = client.post(
        "/api/v2/scripts/assist",
        json={"request": "提出新角度", "document": DOC},
    )
    assert assist.status_code == 422
    assert assist.json()["detail"] == "PROVIDER_EMPTY_CONTENT"

    suggestion = client.post(
        "/api/v2/suggestions/other",
        json={
            "question_id": "q",
            "title": "題目",
            "scenario": "抉擇",
            "existing_options": ["甲", "乙"],
        },
    )
    assert suggestion.status_code == 422
    assert suggestion.json()["detail"] == "PROVIDER_SCHEMA_MISMATCH"

    with storage.transaction() as db:
        rows = db.scalars(select(CallAudit).order_by(CallAudit.created_at)).all()
    assert [(row.job_id, row.metadata_json["endpoint"]) for row in rows] == [
        (None, "scripts.assist"),
        (None, "suggestions.other"),
    ]
    assert [row.metadata_json["reason_code"] for row in rows] == [
        "PROVIDER_EMPTY_CONTENT",
        "PROVIDER_SCHEMA_MISMATCH",
    ]
    assert all(row.metadata_json["state"] == "FAILED" for row in rows)


def test_successful_interactive_calls_write_audits(client, monkeypatch):
    async def success(_binding, _messages, schema, _on_delta):
        result = (
            {
                "title": "新題目",
                "scenario": "新的抉擇",
                "options": ["甲", "乙"],
                "tutor_goal": "辨認原則",
                "probe_hints": ["為什麼？"],
                "rationale": "測試",
            }
            if schema.__name__ == "ScriptAssistResult"
            else {"suggestion_text": "另一個角度"}
        )
        return result, {
            "provider": "openrouter",
            "provider_profile_id": "profile-1",
            "requested_model": "openrouter/free",
            "actual_model": "provider/model",
            "latency_ms": 12,
            "token_usage": {"completion_tokens": 20},
            "reasoning_tokens": 5,
            "visible_output_tokens": 15,
            "output_budget_tokens": 2048,
            "reasoning_budget_tokens": 1024,
        }

    monkeypatch.setattr(gateway, "generate", success)
    login(client, "teacher-success")
    configure_ai(client)

    assist = client.post(
        "/api/v2/scripts/assist",
        json={"request": "提出新角度", "document": DOC},
    )
    assert assist.status_code == 200, assist.text
    suggestion = client.post(
        "/api/v2/suggestions/other",
        json={
            "question_id": "q",
            "title": "題目",
            "scenario": "抉擇",
            "existing_options": ["甲", "乙"],
        },
    )
    assert suggestion.status_code == 200, suggestion.text

    with storage.transaction() as db:
        rows = db.scalars(select(CallAudit).order_by(CallAudit.created_at)).all()
    assert [row.metadata_json["state"] for row in rows] == ["READY", "READY"]
    assert [row.metadata_json["endpoint"] for row in rows] == [
        "scripts.assist",
        "suggestions.other",
    ]
    assert all(row.metadata_json["actual_model"] == "provider/model" for row in rows)
    assert all(row.metadata_json["reasoning_tokens"] == 5 for row in rows)
