import asyncio
import json

import pytest

from app.modules.llm_runtime.contracts import (
    DynamicResult,
    LLMStudentTurn,
    Observations,
    OtherSuggestionResult,
    PersonalSummary,
    PersonalTutorTurn,
    ScenarioExtension,
    SummaryResult,
    TutorTurn,
)
from app.modules.content_authoring.contracts import ScriptAssistResult
from app.modules.ai_providers import classroom_gateway as gateway
from app.modules.ai_providers.provider_schema import (
    anthropic_response_schema,
    gemini_response_schema,
    openai_response_schema,
)
from app.modules.llm_runtime.prompts import SCHEMAS


MODELS = (
    TutorTurn,
    Observations,
    PersonalTutorTurn,
    PersonalSummary,
    SummaryResult,
    DynamicResult,
    LLMStudentTurn,
    OtherSuggestionResult,
    ScriptAssistResult,
    ScenarioExtension,
)


def walk(value):
    yield value
    if isinstance(value, dict):
        for item in value.values():
            yield from walk(item)
    elif isinstance(value, list):
        for item in value:
            yield from walk(item)


@pytest.mark.parametrize("model", MODELS, ids=lambda model: model.__name__)
def test_openai_strict_schema_is_inline_closed_and_fully_required(model):
    schema = openai_response_schema(model)
    for value in walk(schema):
        if not isinstance(value, dict):
            continue
        assert "$ref" not in value and "$defs" not in value and "default" not in value
        if isinstance(value.get("properties"), dict):
            assert value["required"] == list(value["properties"])
            assert value["additionalProperties"] is False


@pytest.mark.parametrize("model", SCHEMAS.values(), ids=lambda model: model.__name__)
def test_claude_schema_stays_within_what_structured_outputs_accept(model):
    """Unsupported keywords are a 400, and so are more than 16 union types (models up to 5.5):
    the call would then run without the guarantee (classroom_gateway._anthropic_send)."""
    unions = 0
    for value in walk(anthropic_response_schema(model)):
        if not isinstance(value, dict):
            continue
        if isinstance(value.get("properties"), dict):
            assert value["required"] == list(value["properties"])
            continue
        assert value.get("type") != "object" or "properties" in value
        assert not {"$ref", "$defs", "oneOf", "not"} & set(value)
        for keyword in ("minimum", "maximum", "minLength", "maxLength", "maxItems", "multipleOf"):
            assert not isinstance(value.get(keyword), int), keyword
        assert value.get("minItems", 0) in (0, 1)
        unions += "anyOf" in value
    assert unions <= 16


def test_claude_flags_and_guard_are_lists_of_their_values():
    schema = anthropic_response_schema(SCHEMAS["SoloAfterSummaryTurn"])
    assert set(schema["properties"]) == {"reply_text", "flags", "guard"}
    assert schema["additionalProperties"] is False
    flags = schema["properties"]["flags"]
    assert flags["additionalProperties"] is False
    assert [flag["enum"] for flag in flags["properties"].values()] == [[0, 1]] * 3
    assert schema["properties"]["guard"]["enum"] == [
        "on_topic",
        "off_topic",
        "instruction_override",
    ]


@pytest.mark.parametrize("model", MODELS, ids=lambda model: model.__name__)
def test_gemini_schema_is_inline_and_uses_nullable_instead_of_null_union(model):
    schema = gemini_response_schema(model)
    for value in walk(schema):
        if not isinstance(value, dict):
            continue
        assert "$ref" not in value and "$defs" not in value
        assert "default" not in value and "additionalProperties" not in value
        any_of = value.get("anyOf")
        if isinstance(any_of, list):
            assert all(item.get("type") != "null" for item in any_of)


def test_optional_field_contracts_differ_by_provider():
    openai = openai_response_schema(LLMStudentTurn)
    gemini = gemini_response_schema(LLMStudentTurn)
    assert "option_id" in openai["required"]
    assert openai["properties"]["option_id"]["type"] == "string"
    assert gemini["properties"]["option_id"]["type"] == "string"


class FakeResponse:
    def __init__(self, body):
        self._body = body

    def json(self):
        return self._body


def test_openai_adapter_payload_uses_strict_projection(monkeypatch):
    captured = {}

    async def request(binding, **kwargs):
        captured.update(kwargs["payload"])
        content = json.dumps(
            {
                "action_mode": "answer",
                "option_id": "a",
                "text": "理由",
                "relation": "qualifies",
                "should_confirm": True,
            }
        )
        return FakeResponse(
            {"choices": [{"message": {"content": content}}], "usage": {}, "model": "fixture"}
        )

    monkeypatch.setattr(gateway, "_bounded_request", request)
    asyncio.run(
        gateway._openai_generate(
            {"model": "fixture"},
            [{"role": "user", "content": "answer"}],
            LLMStudentTurn,
        )
    )
    schema = captured["response_format"]["json_schema"]["schema"]
    assert captured["response_format"]["json_schema"]["strict"] is True
    assert schema == openai_response_schema(LLMStudentTurn)


def test_gemini_adapter_payload_uses_nullable_projection(monkeypatch):
    captured = {}

    async def request(binding, **kwargs):
        captured.update(kwargs["payload"])
        content = json.dumps(
            {
                "action_mode": "answer",
                "option_id": "a",
                "text": "理由",
                "relation": "qualifies",
                "should_confirm": True,
            }
        )
        return FakeResponse(
            {
                "candidates": [{"content": {"parts": [{"text": content}]}}],
                "usageMetadata": {},
            }
        )

    monkeypatch.setattr(gateway, "_bounded_request", request)
    asyncio.run(
        gateway._gemini_generate(
            {"model": "gemini-fixture"},
            [{"role": "user", "content": "answer"}],
            LLMStudentTurn,
        )
    )
    schema = captured["generationConfig"]["responseSchema"]
    assert schema == gemini_response_schema(LLMStudentTurn)


def _object_nodes(value):
    return [
        node
        for node in walk(value)
        if isinstance(node, dict) and isinstance(node.get("properties"), dict)
    ]


@pytest.mark.parametrize("model", MODELS)
def test_openai_schema_keeps_every_model_field_required(model):
    # 欄位名稱叫 title／default 時也要留在 properties 與 required（否則 strict schema 讓模型省略 title，AI 出題驗證失敗）。
    schema = openai_response_schema(model)
    expected = set(model.model_json_schema()["properties"])
    assert set(schema["properties"]) == expected
    assert set(schema["required"]) == expected
    for node in _object_nodes(schema):
        assert set(node["required"]) == set(node["properties"])


@pytest.mark.parametrize("model", MODELS)
def test_gemini_schema_keeps_every_model_field(model):
    schema = gemini_response_schema(model)
    assert set(schema["properties"]) == set(model.model_json_schema()["properties"])


def test_title_field_survives_while_title_annotations_go():
    schema = openai_response_schema(ScriptAssistResult)
    assert "title" in schema["properties"] and "title" in schema["required"]
    assert "title" not in schema["properties"]["title"]
    gemini = gemini_response_schema(ScriptAssistResult)
    assert "title" in gemini["properties"] and "title" not in gemini["properties"]["title"]


def test_the_scenario_opening_is_required_by_every_provider():
    """A written scenario always comes with Socrates' opening for it; no provider may leave it out."""
    assert "lead" in openai_response_schema(ScenarioExtension)["required"]
    assert "lead" in gemini_response_schema(ScenarioExtension)["required"]
