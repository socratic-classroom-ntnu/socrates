"""The provider adapters' web search and images (AI 出題).

A search answer's sources are what the service attached to the text (grounding chunks, citations,
url_citation annotations), never links the model wrote; images ride on the last user message in
each service's own format; a caller's output cap replaces the deployment default."""

import asyncio

import pytest

from app.modules.ai_providers import classroom_gateway as gateway
from app.modules.ai_providers.classroom_provider import ProviderWait
from app.modules.llm_runtime.contracts import ActivityDraftOutput, WebResearch

MESSAGES = [{"role": "system", "content": "rules"}, {"role": "user", "content": "materials"}]
IMAGE = {"mime_type": "image/jpeg", "data": "QUJD"}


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
        "role": "socratic_tutor",
        "secret": "sk-test",
    }


@pytest.fixture
def sent(monkeypatch):
    """Answers each request with the next body and keeps what was sent."""
    requests: list[dict] = []
    bodies: list[dict] = []

    async def request(binding, **kwargs):
        requests.append(kwargs)
        return FakeResponse(bodies.pop(0))

    monkeypatch.setattr(gateway, "_bounded_request", request)
    return requests, bodies


def search(adapter: str, **options):
    async def no_delta(_):
        return None

    return asyncio.run(
        gateway.generate(
            binding(adapter),
            MESSAGES,
            WebResearch,
            no_delta,
            web_search={"max_uses": 4, **options},
            max_output_tokens=8192,
        )
    )


def test_gemini_grounding_sources_are_the_chunks_the_answer_rests_on(sent):
    requests, bodies = sent
    bodies.append(
        {
            "candidates": [
                {
                    "content": {"parts": [{"text": "背景一。"}, {"text": "正方二。"}]},
                    "groundingMetadata": {
                        "groundingChunks": [
                            {
                                "web": {
                                    "uri": "https://vertexaisearch.cloud.google.com/r/1",
                                    "title": "cna.com.tw",
                                }
                            },
                            {
                                "web": {
                                    "uri": "https://vertexaisearch.cloud.google.com/r/2",
                                    "title": "unused.example",
                                }
                            },
                            {
                                "web": {
                                    "uri": "https://vertexaisearch.cloud.google.com/r/3",
                                    "title": "pts.org.tw",
                                }
                            },
                        ],
                        "groundingSupports": [
                            {"segment": {"text": "背景一。"}, "groundingChunkIndices": [0, 2]},
                            {"segment": {"text": "正方二。"}, "groundingChunkIndices": [0]},
                        ],
                    },
                }
            ],
            "usageMetadata": {"promptTokenCount": 10},
        }
    )
    result, _ = search("gemini")
    payload = requests[0]["payload"]
    assert payload["tools"] == [{"google_search": {}}]
    assert "responseSchema" not in payload["generationConfig"]
    assert result["text"] == "背景一。正方二。"
    assert result["sources"] == [
        {
            "url": "https://vertexaisearch.cloud.google.com/r/1",
            "title": "cna.com.tw",
            "quote": "背景一。 正方二。",
        },
        {
            "url": "https://vertexaisearch.cloud.google.com/r/3",
            "title": "pts.org.tw",
            "quote": "背景一。",
        },
    ]


def test_anthropic_search_uses_the_basic_tool_and_its_citations(sent):
    requests, bodies = sent
    bodies += [
        {
            "stop_reason": "pause_turn",
            "content": [{"type": "server_tool_use", "name": "web_search"}],
            "usage": {"input_tokens": 5},
        },
        {
            "stop_reason": "end_turn",
            "model": "claude-test",
            "usage": {"input_tokens": 7, "output_tokens": 3},
            "content": [
                {"type": "web_search_tool_result", "content": []},
                {
                    "type": "text",
                    "text": "報導指出……",
                    "citations": [
                        {
                            "type": "web_search_result_location",
                            "url": "https://www.twreporter.org/a/x",
                            "title": "報導者的報導",
                            "cited_text": "原文一段",
                        }
                    ],
                },
                {"type": "text", "text": "反方認為……"},
            ],
        },
    ]
    result, audit = search("anthropic", allowed_domains=["twreporter.org"])
    [tool] = requests[0]["payload"]["tools"]
    assert tool == {
        "type": "web_search_20250305",
        "name": "web_search",
        "max_uses": 4,
        "allowed_domains": ["twreporter.org"],
    }
    # The paused turn is continued with what the model had so far.
    assert requests[1]["payload"]["messages"][-1]["role"] == "assistant"
    assert requests[0]["payload"]["max_tokens"] == 8192
    assert result["text"] == "報導指出……反方認為……"
    assert result["sources"] == [
        {"url": "https://www.twreporter.org/a/x", "title": "報導者的報導", "quote": "原文一段"}
    ]
    assert audit["token_usage"]["input_tokens"] == 12


def test_an_uncited_json_answer_takes_the_results_it_names(sent):
    """Claude cites prose only: a JSON answer (查一查) comes back without citations. Its sources
    are then the tool's own results whose address it names; a link no search returned is not."""
    requests, bodies = sent
    answer = (
        '```json\n{"summary": "賀建奎事件……", "sources": ['
        '{"url": "https://zh.wikipedia.org/wiki/%E8%B3%80%E5%BB%BA%E5%A5%8E", "language": "zh-Hant"},'
        '{"url": "https://www.cna.com.tw/news/1/", "language": "zh-Hant"},'
        '{"url": "https://made-up.example.com/x", "language": "en"}]}\n```'
    )
    bodies += [
        {
            "stop_reason": "pause_turn",
            "content": [
                {"type": "server_tool_use", "name": "web_search"},
                {
                    "type": "web_search_tool_result",
                    "content": [
                        {
                            "type": "web_search_result",
                            "url": "https://www.cna.com.tw/news/1",
                            "title": "中央社報導",
                        },
                        {
                            "type": "web_search_result",
                            "url": "https://www.pts.org.tw/unused",
                            "title": "沒用到",
                        },
                    ],
                },
            ],
            "usage": {},
        },
        {
            "stop_reason": "end_turn",
            "content": [
                {
                    "type": "web_search_tool_result",
                    "content": [
                        {
                            "type": "web_search_result",
                            "url": "https://zh.wikipedia.org/wiki/賀建奎",
                            "title": "賀建奎 - 維基百科",
                        },
                    ],
                },
                {"type": "text", "text": answer},
            ],
            "usage": {},
        },
    ]
    result, _ = search("anthropic")
    assert result["sources"] == [
        {"url": "https://zh.wikipedia.org/wiki/賀建奎", "title": "賀建奎 - 維基百科", "quote": ""},
        {"url": "https://www.cna.com.tw/news/1", "title": "中央社報導", "quote": ""},
    ]


def test_cited_prose_keeps_only_its_citations(sent):
    requests, bodies = sent
    bodies.append(
        {
            "stop_reason": "end_turn",
            "content": [
                {
                    "type": "web_search_tool_result",
                    "content": [
                        {"type": "web_search_result", "url": "https://b.example.org/", "title": "B"}
                    ],
                },
                {
                    "type": "text",
                    "text": "見 https://b.example.org/ 的說法",
                    "citations": [
                        {
                            "type": "web_search_result_location",
                            "url": "https://a.example.org/",
                            "title": "A",
                            "cited_text": "一段",
                        }
                    ],
                },
            ],
            "usage": {},
        }
    )
    result, _ = search("anthropic")
    assert [s["url"] for s in result["sources"]] == ["https://a.example.org/"]


def test_openai_search_reads_url_citation_annotations(sent):
    requests, bodies = sent
    bodies.append(
        {
            "status": "completed",
            "model": "gpt-test",
            "output": [
                {"type": "web_search_call"},
                {
                    "type": "message",
                    "content": [
                        {
                            "type": "output_text",
                            "text": "CNN 報導，某州通過法案。",
                            "annotations": [
                                {
                                    "type": "url_citation",
                                    "url": "https://edition.cnn.com/x",
                                    "title": "CNN",
                                    "start_index": 0,
                                    "end_index": 6,
                                }
                            ],
                        }
                    ],
                },
            ],
            "usage": {"input_tokens": 1, "output_tokens": 1},
        }
    )
    result, _ = search("openai")
    assert requests[0]["path"] == "/responses"
    assert requests[0]["payload"]["tools"] == [{"type": "web_search"}]
    assert requests[0]["payload"]["input"][0]["role"] == "developer"
    assert result["sources"] == [
        {"url": "https://edition.cnn.com/x", "title": "CNN", "quote": "CNN 報導"}
    ]


def test_openrouter_search_uses_the_web_plugin(sent):
    requests, bodies = sent
    bodies.append(
        {
            "choices": [
                {
                    "finish_reason": "stop",
                    "message": {
                        "content": "整理……",
                        "annotations": [
                            {
                                "type": "url_citation",
                                "url_citation": {
                                    "url": "https://www.cna.com.tw/n",
                                    "title": "中央社",
                                    "content": "摘錄",
                                },
                            }
                        ],
                    },
                }
            ],
            "usage": {},
            "model": "openrouter/model",
        }
    )
    result, _ = search("openrouter")
    assert requests[0]["payload"]["plugins"] == [{"id": "web", "max_results": 4}]
    assert result["sources"] == [
        {"url": "https://www.cna.com.tw/n", "title": "中央社", "quote": "摘錄"}
    ]


def test_a_link_the_model_wrote_is_not_a_source(sent):
    _, bodies = sent
    bodies.append(
        {
            "choices": [
                {"message": {"content": "見 https://made-up.example/x", "annotations": []}}
            ],
            "usage": {},
        }
    )
    result, _ = search("openrouter")
    assert result["sources"] == []


def test_an_empty_search_answer_is_a_provider_wait(sent):
    _, bodies = sent
    bodies.append({"candidates": [{"content": {"parts": []}}]})
    with pytest.raises(ProviderWait, match="PROVIDER_EMPTY_CONTENT"):
        search("gemini")


def test_openai_compatible_services_are_not_asked_to_search():
    assert not gateway.supports_web_search(binding("openai-compatible"))
    for adapter in ("gemini", "anthropic", "openai", "openrouter"):
        assert gateway.supports_web_search(binding(adapter))
    with pytest.raises(ProviderWait, match="PROVIDER_ADAPTER_REQUIRED"):
        search("openai-compatible")


DRAFT = (
    '{"why_contested":"a","pro_case":"b","con_case":"c","needs_research":0,'
    '"research_focus":"","title":"t","scenario":"s","source_ids":[]}'
)


def draft(adapter: str, **options):
    async def no_delta(_):
        return None

    return asyncio.run(
        gateway.generate(binding(adapter), MESSAGES, ActivityDraftOutput, no_delta, **options)
    )


def test_images_ride_on_the_last_user_message_in_each_format(sent):
    requests, bodies = sent
    bodies += [
        {"choices": [{"message": {"content": DRAFT}}], "usage": {}},
        {"content": [{"type": "text", "text": DRAFT}], "usage": {}},
        {"candidates": [{"content": {"parts": [{"text": DRAFT}]}}], "usageMetadata": {}},
    ]
    draft("openrouter", media=[IMAGE], max_output_tokens=8192)
    draft("anthropic", media=[IMAGE], max_output_tokens=8192)
    draft("gemini", media=[IMAGE], max_output_tokens=8192)
    openai_user = requests[0]["payload"]["messages"][-1]["content"]
    assert openai_user == [
        {"type": "text", "text": "materials"},
        {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,QUJD"}},
    ]
    assert requests[0]["payload"]["max_tokens"] >= 8192
    anthropic_user = requests[1]["payload"]["messages"][-1]["content"]
    assert anthropic_user[0] == {
        "type": "image",
        "source": {"type": "base64", "media_type": "image/jpeg", "data": "QUJD"},
    }
    assert anthropic_user[1] == {"type": "text", "text": "materials"}
    assert requests[1]["payload"]["max_tokens"] == 8192
    gemini_parts = requests[2]["payload"]["contents"][0]["parts"]
    assert gemini_parts[1] == {"inline_data": {"mime_type": "image/jpeg", "data": "QUJD"}}


def test_without_options_the_call_is_unchanged(sent, monkeypatch):
    requests, bodies = sent
    monkeypatch.setenv("CLASSROOM_MAX_OUTPUT_TOKENS", "2048")
    bodies.append({"content": [{"type": "text", "text": DRAFT}], "usage": {}})
    draft("anthropic")
    assert requests[0]["payload"]["messages"] == [{"role": "user", "content": "materials"}]
    assert requests[0]["payload"]["max_tokens"] == 2048
    assert "tools" not in requests[0]["payload"]
