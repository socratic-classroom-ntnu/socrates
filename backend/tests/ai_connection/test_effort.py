"""思考強度（低／中／高）：每家送什麼、哪些模型不能調、存取與只改強度不用重貼金鑰。"""

import asyncio
import json

import httpx
import pytest

from app.modules.ai_connection import service as checks
from app.modules.ai_providers import classroom_gateway as gateway
from app.modules.ai_providers import reasoning
from app.modules.ai_providers.classroom_provider import ProviderHTTPError
from app.modules.ai_providers.service import PlatformConfig, probe_binding
from app.modules.llm_runtime.contracts import OtherSuggestionResult
from tests.admin.test_admin_api import make_admin
from tests.admin.test_system_ai_probe import transport
from tests.course_management.conftest import user
from tests.solo_activity.test_solo_attempts_api import configure_ai

KEY = "sk-or-v1-effort-key-0001"
TEACHER = "/api/v2/ai-settings/connection"
ADMIN = "/api/v2/admin/system-ai"
ANSWER = json.dumps({"suggestion_text": "新的角度"})
LEVELS = ["max", "high", "medium", "low"]


class SearchAnswer(OtherSuggestionResult):
    suggestion_text: str = ""
    text: str
    sources: list[dict] = []


BODIES = {
    "anthropic": {"content": [{"type": "text", "text": ANSWER}], "usage": {}},
    "gemini": {"candidates": [{"content": {"parts": [{"text": ANSWER}]}}]},
    "openai": {
        "choices": [{"message": {"content": ANSWER}}],
        "output": [{"type": "message", "content": [{"type": "output_text", "text": ANSWER}]}],
    },
}


def call(monkeypatch, adapter, model, *, effort="high", known=None, search=False, refuse=0):
    """One call; the payloads sent and its audit. The first `refuse` requests answer 400."""
    sent = []

    async def request(*_, **kwargs):
        sent.append(kwargs["payload"])
        if len(sent) <= refuse:
            raise ProviderHTTPError("PROVIDER_HTTP_400", status=400, error=None)
        return httpx.Response(200, json=BODIES.get(adapter, BODIES["openai"]))

    async def no_delta(_):
        return None

    monkeypatch.setenv("CLASSROOM_MAX_OUTPUT_TOKENS", "200")
    monkeypatch.setenv("CLASSROOM_REASONING_MAX_TOKENS", "50")
    monkeypatch.setenv("CLASSROOM_REASONING_EFFORT_MAX_TOKENS", "4000")
    monkeypatch.setattr(gateway, "_bounded_request", request)
    stored = {} if effort is None else reasoning.metadata(effort, model, known)
    binding = {
        "adapter": adapter,
        "model": model,
        "profile_id": "p",
        "owner_id": "o",
        "role": "r",
        "metadata": stored,
    }
    _, audit = asyncio.run(
        gateway.generate(
            binding,
            [{"role": "user", "content": "題目"}],
            SearchAnswer if search else OtherSuggestionResult,
            no_delta,
            **({"web_search": {"max_uses": 1}} if search else {}),
        )
    )
    return sent, audit


# ---- 各家送出的參數 --------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("effort", "sent_as"), [("low", "low"), ("high", "high"), (None, "medium")]
)
def test_claude_gets_the_effort_next_to_the_schema(monkeypatch, effort, sent_as):
    (payload,), audit = call(monkeypatch, "anthropic", "claude-sonnet-5-5", effort=effort)
    assert payload["output_config"]["effort"] == sent_as
    assert payload["output_config"]["format"]["type"] == "json_schema"
    assert payload["max_tokens"] == 4200
    assert (audit["reasoning_effort"], audit["reasoning_budget_tokens"]) == (sent_as, 4000)


def test_claude_keeps_the_effort_when_asked_again_without_the_schema(monkeypatch):
    sent, _ = call(monkeypatch, "anthropic", "claude-sonnet-5-6", refuse=1)
    assert sent[1]["output_config"] == {"effort": "high"}


def test_an_older_claude_is_sent_as_before(monkeypatch):
    sent, audit = call(monkeypatch, "anthropic", "claude-haiku-4-5-20251001", refuse=1)
    assert set(sent[0]["output_config"]) == {"format"}
    assert "output_config" not in sent[1]
    assert audit["reasoning_effort"] is None


@pytest.mark.parametrize(
    ("known", "expected", "cap", "reserve"),
    [
        (True, {"exclude": True, "effort": "high"}, 4200, 4000),
        (False, {"exclude": True, "max_tokens": 50}, 250, 50),
    ],
)
def test_openrouter_goes_by_its_own_list(monkeypatch, known, expected, cap, reserve):
    (payload,), audit = call(monkeypatch, "openrouter", "z-ai/some-model", known=known)
    assert payload["reasoning"] == expected
    assert payload["max_tokens"] == cap
    assert payload["provider"] == {"require_parameters": True}
    assert audit["reasoning_budget_tokens"] == reserve


def test_an_openrouter_claude_saved_before_the_choice_thinks_at_medium(monkeypatch):
    (payload,), _ = call(monkeypatch, "openrouter", "anthropic/claude-sonnet-5.5", effort=None)
    assert payload["reasoning"] == {"exclude": True, "effort": "medium"}


def test_openai_gets_reasoning_effort_and_the_newer_token_cap(monkeypatch):
    (payload,), audit = call(monkeypatch, "openai", "gpt-6-luna")
    assert payload["reasoning_effort"] == "high"
    assert payload["max_completion_tokens"] == 4200 and "max_tokens" not in payload
    assert audit["reasoning_budget_tokens"] == 4000


@pytest.mark.parametrize(
    ("adapter", "model"),
    [("openai", "gpt-4.1-mini"), ("openai-compatible", "gpt-6-luna")],
)
def test_models_without_effort_are_sent_as_before(monkeypatch, adapter, model):
    (payload,), audit = call(monkeypatch, adapter, model)
    assert not {"reasoning", "reasoning_effort", "max_completion_tokens"} & set(payload)
    assert payload["max_tokens"] == 250
    assert audit["reasoning_effort"] is None


def test_gemini_4_gets_a_level_and_gemini_3_keeps_its_budget(monkeypatch):
    (new,), _ = call(monkeypatch, "gemini", "gemini-4-hydrogen")
    assert new["generationConfig"]["thinkingConfig"] == {"thinkingLevel": "HIGH"}
    (old,), _ = call(monkeypatch, "gemini", "gemini-3-flash-preview")
    assert old["generationConfig"]["thinkingConfig"] == {"thinkingBudget": 50}


# ---- 上網搜尋 --------------------------------------------------------------------------------


def test_searches_carry_the_same_effort(monkeypatch):
    def one(adapter, model):
        (payload,), audit = call(monkeypatch, adapter, model, search=True)
        assert (audit["reasoning_effort"], audit["reasoning_budget_tokens"]) == ("high", 4000)
        return payload

    assert one("anthropic", "claude-opus-5-6")["output_config"] == {"effort": "high"}
    assert one("openai", "gpt-6-luna")["reasoning"] == {"effort": "high"}
    router = one("openrouter", "anthropic/claude-haiku-5.5")
    assert router["reasoning"] == {"exclude": True, "effort": "high"}
    config = one("gemini", "gemini-4-hydrogen")["generationConfig"]
    assert config["thinkingConfig"] == {"thinkingLevel": "HIGH"}


def test_searches_with_models_without_effort_are_sent_as_before(monkeypatch):
    (claude,), _ = call(monkeypatch, "anthropic", "claude-haiku-4-5", search=True)
    assert "output_config" not in claude
    (openai,), _ = call(monkeypatch, "openai", "gpt-4.1", search=True)
    assert "reasoning" not in openai
    (router,), audit = call(monkeypatch, "openrouter", "x/plain", search=True)
    assert router["reasoning"] == {"exclude": True, "effort": "low"}
    # The search reserved the larger room even so; the audit says what was sent.
    assert audit["reasoning_budget_tokens"] == 4000


# ---- 哪些模型能調 ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("adapter", "model", "adjustable"),
    [
        ("anthropic", "claude-opus-4-5-20251101", True),
        ("anthropic", "claude-sonnet-4-6", True),
        ("anthropic", "claude-mythos-preview", True),
        ("anthropic", "claude-sonnet-4-5-20250929", False),
        ("anthropic", "claude-sonnet-4-20250514", False),
        ("anthropic", "claude-3-5-haiku-20241022", False),
        ("openrouter", "anthropic/claude-opus-4.5", False),
        ("openrouter", "openrouter/auto", True),
        ("openrouter", "openai/gpt-5-mini", True),
        ("openrouter", "deepseek/deepseek-v4-pro", False),
        ("openai", "gpt-5-2025-08-07", True),
        ("openai", "o3-mini", True),
        ("openai", "o1-mini", False),
        ("openai", "gpt-5-pro", False),
        ("openai", "gpt-4o", False),
        ("gemini", "gemini-helium", True),
        ("gemini", "gemini-2.5-flash-lite", False),
        ("openai-compatible", "claude-sonnet-5-6", False),
    ],
)
def test_the_models_id_decides_without_a_list(adapter, model, adjustable):
    assert reasoning.known_adjustable(adapter, model) is adjustable


@pytest.mark.parametrize(
    ("item", "adjustable"),
    [
        ({"reasoning": {"supported_efforts": LEVELS}}, True),
        ({"reasoning": {"supported_efforts": None}}, True),
        ({"reasoning": {"supported_efforts": ["high", "low"]}}, False),  # no medium
        ({"reasoning": {"mandatory": True}}, False),
        ({"reasoning": None}, False),
        ({"reasoning": {"supported_efforts": LEVELS}, "supported_parameters": []}, False),
        ({"id": "openrouter/auto", "reasoning": None}, True),
    ],
)
def test_openrouters_list_decides(item, adjustable):
    full = {"id": "x/model", "supported_parameters": ["reasoning"], **item}
    assert reasoning.listed_adjustable("openrouter", full) is adjustable


def test_a_listed_answer_counts_for_its_own_model_only():
    stored = reasoning.metadata("low", "x/one", True)
    assert reasoning.is_adjustable("openrouter", "x/one", stored) is True
    assert reasoning.is_adjustable("openrouter", "x/two", stored) is False


# ---- 測試連線 --------------------------------------------------------------------------------


def probe(monkeypatch, listing, model="x/model"):
    def answer(request):
        if request.url.path.endswith("/key"):
            return httpx.Response(200, json={"data": {}})
        if request.url.path.endswith("/models"):
            return listing
        body = {"choices": [{"message": {"content": '{"ok": true}'}}], "usage": {}}
        return httpx.Response(200, json=body)

    seen = transport(monkeypatch, answer)
    config = PlatformConfig("openrouter", model, KEY, None, "high")
    checked = asyncio.run(checks.probe(config, "o", prefix="AI_CONNECTION"))
    return checked, json.loads(seen[-1].content)


def test_the_test_asks_openrouter_and_sends_what_will_be_used(monkeypatch):
    item = {
        "id": "x/model",
        "supported_parameters": ["reasoning"],
        "reasoning": {"supported_efforts": LEVELS},
    }
    checked, payload = probe(monkeypatch, httpx.Response(200, json={"data": [item]}))
    assert checked.effort_adjustable is True
    assert payload["reasoning"] == {"exclude": True, "effort": "high"}


@pytest.mark.parametrize(
    "listing", [httpx.Response(503, json={}), httpx.Response(200, json={"data": []})]
)
def test_an_unreadable_list_does_not_fail_the_test(monkeypatch, listing):
    checked, payload = probe(monkeypatch, listing)
    assert checked.effort_adjustable is None
    assert "effort" not in payload["reasoning"]


def test_the_probe_binding_carries_the_effort():
    config = PlatformConfig("anthropic", "claude-sonnet-5-6", KEY, None, "low")
    assert reasoning.effort_for(probe_binding(config, "o")) == "low"


# ---- 儲存與讀回 ------------------------------------------------------------------------------


@pytest.fixture
def owner(client, monkeypatch):
    """A teacher who is also an admin, with every connection test passing."""
    tried = []

    async def passes(config, owner_id, *, prefix):
        tried.append(config)
        return config

    monkeypatch.setattr(checks, "probe", passes)
    user(client, "owner", account_role="teacher")
    make_admin("owner")
    return tried


def saved(client, path):
    body = client.get(path).json()
    return body["own"] if path == TEACHER else body


FORM = {"adapter": "anthropic", "model": "claude-sonnet-5-6"}


@pytest.mark.parametrize("path", [TEACHER, ADMIN])
def test_the_effort_is_saved_and_changed_without_the_key(client, owner, path):
    assert client.put(path, json={**FORM, "api_key": KEY}).status_code == 200
    assert (saved(client, path)["effort"], saved(client, path)["effort_adjustable"]) == (
        "medium",
        True,
    )
    response = client.put(path, json={**FORM, "effort": "high"})
    assert response.status_code == 200, response.text
    assert saved(client, path)["effort"] == "high"
    assert owner[-1].api_key == KEY
    # Left out: the saved level stays.
    client.put(path, json=FORM)
    assert saved(client, path)["effort"] == "high"


@pytest.mark.parametrize("path", [TEACHER, ADMIN])
def test_an_unknown_level_is_refused_without_echoing_the_key(client, owner, path):
    response = client.put(path, json={**FORM, "api_key": KEY, "effort": "max"})
    assert response.status_code == 422
    assert KEY not in response.text
    assert owner == []


def test_a_connection_from_before_the_choice_reads_as_medium(client, owner):
    configure_ai(client, model="openai/gpt-5-mini")
    own = saved(client, TEACHER)
    assert (own["effort"], own["effort_adjustable"]) == ("medium", True)


def test_teachers_see_the_system_effort(client, owner):
    client.put(ADMIN, json={**FORM, "api_key": KEY, "effort": "low"})
    system = client.get(TEACHER).json()["system"]
    assert (system["effort"], system["effort_adjustable"]) == ("low", True)


def test_a_compatible_service_cannot_be_adjusted(client, owner):
    form = {
        "adapter": "openai-compatible",
        "model": "gpt-6-luna",
        "base_url": "https://llm.example.com/v1",
        "api_key": KEY,
    }
    assert client.put(TEACHER, json=form).status_code == 200
    assert saved(client, TEACHER)["effort_adjustable"] is False
