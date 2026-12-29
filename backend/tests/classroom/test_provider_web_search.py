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


def test_anthropic_search_uses_the_basic_tool_and_its_citations(sent, monkeypatch):
    requests, bodies = sent
    monkeypatch.setenv("CLASSROOM_REASONING_EFFORT_MAX_TOKENS", "4000")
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
    assert requests[0]["payload"]["max_tokens"] == 8192 + 4000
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


def test_images_ride_on_the_last_user_message_in_each_format(sent, monkeypatch):
    requests, bodies = sent
    monkeypatch.setenv("CLASSROOM_REASONING_EFFORT_MAX_TOKENS", "4000")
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
    assert requests[1]["payload"]["max_tokens"] == 8192 + 4000
    gemini_parts = requests[2]["payload"]["contents"][0]["parts"]
    assert gemini_parts[1] == {"inline_data": {"mime_type": "image/jpeg", "data": "QUJD"}}


def test_anthropic_search_leaves_room_for_thinking_on_every_request(sent, monkeypatch):
    requests, bodies = sent
    monkeypatch.setenv("CLASSROOM_REASONING_EFFORT_MAX_TOKENS", "4000")
    bodies += [
        {"stop_reason": "pause_turn", "content": [], "usage": {}},
        {"stop_reason": "end_turn", "content": [{"type": "text", "text": "答"}], "usage": {}},
    ]
    _, audit = search("anthropic")
    assert [r["payload"]["max_tokens"] for r in requests] == [8192 + 4000] * 2
    assert audit["output_budget_tokens"] == 8192
    assert audit["reasoning_budget_tokens"] == 4000


def test_anthropic_search_cut_off_at_the_token_cap_is_truncated(sent):
    _, bodies = sent
    bodies.append(
        {"stop_reason": "max_tokens", "content": [{"type": "text", "text": "只"}], "usage": {}}
    )
    with pytest.raises(ProviderWait, match="PROVIDER_OUTPUT_TRUNCATED"):
        search("anthropic")


def test_without_options_the_call_is_unchanged(sent, monkeypatch):
    requests, bodies = sent
    monkeypatch.setenv("CLASSROOM_MAX_OUTPUT_TOKENS", "2048")
    monkeypatch.setenv("CLASSROOM_REASONING_EFFORT_MAX_TOKENS", "4000")
    bodies.append({"content": [{"type": "text", "text": DRAFT}], "usage": {}})
    draft("anthropic")
    assert requests[0]["payload"]["messages"] == [{"role": "user", "content": "materials"}]
    assert requests[0]["payload"]["max_tokens"] == 2048 + 4000  # the answer's room + thinking's
    assert "tools" not in requests[0]["payload"]


# ---- 查一查's answer is a JSON object: citations are missing, or sit on its keys and links ----

CNA = "https://www.cna.com.tw/news/1"
JSON_ANSWER = (
    '{"summary": "賀建奎事件……", "sources": ['
    f'{{"url": "{CNA}", "language": "zh-Hant"}}, '
    '{"url": "https://made-up.example.com/x", "language": "en"}]}'
)
LINKED_ANSWER = JSON_ANSWER.replace("賀建奎事件……", f"賀建奎事件……([cna.com.tw]({CNA}))")


def span(text: str, part: str) -> dict:
    start = text.index(part)
    return {"start_index": start, "end_index": start + len(part), "url": CNA, "title": "中央社"}


def openai_body(text: str, annotations: list, listed: list | None = None) -> dict:
    action: dict = {"type": "search", "query": "基因編輯"}
    if listed is not None:
        action["sources"] = [{"type": "url", "url": url} for url in listed]
    return {
        "status": "completed",
        "model": "gpt-test",
        "usage": {},
        "output": [
            {"type": "web_search_call", "id": "ws_1", "status": "completed", "action": action},
            {
                "type": "message",
                "content": [{"type": "output_text", "text": text, "annotations": annotations}],
            },
        ],
    }


def test_openai_asks_for_the_result_list_and_takes_the_listed_pages_a_json_answer_names(sent):
    requests, bodies = sent
    bodies.append(openai_body(JSON_ANSWER, [], listed=[CNA, "https://www.pts.org.tw/unused"]))
    result, _ = search("openai")
    assert requests[0]["payload"]["include"] == ["web_search_call.action.sources"]
    # The made-up address is not in the list, the unused page is not named.
    assert result["sources"] == [{"url": CNA, "title": "", "quote": ""}]


def test_openai_without_annotations_or_a_list_has_no_source(sent):
    _, bodies = sent
    bodies.append(openai_body(JSON_ANSWER, []))
    result, _ = search("openai")
    assert result["sources"] == []


@pytest.mark.parametrize(
    ("text", "part"),
    [(LINKED_ANSWER, f"([cna.com.tw]({CNA}))"), (JSON_ANSWER, f'"url": "{CNA}"')],
)
def test_a_citation_on_a_link_or_a_json_piece_is_no_passage(sent, text, part):
    _, bodies = sent
    bodies.append(openai_body(text, [{"type": "url_citation", **span(text, part)}]))
    result, _ = search("openai")
    assert result["sources"] == [{"url": CNA, "title": "中央社", "quote": ""}]


def openrouter_body(text: str, annotations: list) -> dict:
    return {
        "model": "router-test",
        "usage": {},
        "choices": [
            {
                "finish_reason": "stop",
                "message": {"role": "assistant", "content": text, "annotations": annotations},
            }
        ],
    }


def test_openrouter_keeps_its_annotations_even_inside_a_json_answer(sent):
    _, bodies = sent
    note = {**span(LINKED_ANSWER, f"([cna.com.tw]({CNA}))"), "content": "中央社報導的原文。"}
    bodies.append(openrouter_body(LINKED_ANSWER, [{"type": "url_citation", "url_citation": note}]))
    result, _ = search("openrouter")
    assert result["sources"] == [{"url": CNA, "title": "中央社", "quote": "中央社報導的原文。"}]


def test_openrouter_without_annotations_trusts_no_address_the_answer_writes(sent):
    _, bodies = sent
    bodies.append(openrouter_body(JSON_ANSWER, []))
    result, _ = search("openrouter")
    assert result["sources"] == []


def gemini_body(text: str, supports: list) -> dict:
    chunks = [
        {"web": {"uri": "https://vertexaisearch.cloud.google.com/r/1", "title": "cna.com.tw"}},
        {"web": {"uri": "https://vertexaisearch.cloud.google.com/r/2", "title": "pts.org.tw"}},
    ]
    return {
        "usageMetadata": {},
        "candidates": [
            {
                "content": {"parts": [{"text": text}]},
                "groundingMetadata": {"groundingChunks": chunks, "groundingSupports": supports},
            }
        ],
    }


def test_gemini_without_supports_takes_the_chunks_whose_article_the_answer_names(sent, monkeypatch):
    targets = {
        "https://vertexaisearch.cloud.google.com/r/1": CNA,
        "https://vertexaisearch.cloud.google.com/r/2": "https://news.pts.org.tw/article/1",
    }

    async def target(uri):
        return targets.get(uri)

    monkeypatch.setattr(gateway, "_grounding_target", target, raising=False)
    _, bodies = sent
    bodies.append(gemini_body(JSON_ANSWER, []))
    result, _ = search("gemini")
    # The article's own address, not Google's redirect: the answer named that address.
    assert result["sources"] == [{"url": CNA, "title": "cna.com.tw", "quote": ""}]


CNA_OTHER = "https://www.cna.com.tw/news/2"
REDIRECTS = {
    "https://vertexaisearch.cloud.google.com/r/1": CNA_OTHER,
    "https://vertexaisearch.cloud.google.com/r/2": CNA,
}


def two_cna_articles(text: str) -> dict:
    """Two articles of one site among the chunks; the answer names the second."""
    body = gemini_body(text, [])
    chunks = body["candidates"][0]["groundingMetadata"]["groundingChunks"]
    chunks[1]["web"]["title"] = "cna.com.tw"
    return body


@pytest.fixture
def redirects(monkeypatch):
    """Google's redirect links, each pointing at its article; what was looked up is kept."""
    looked_up: list[str] = []

    async def target(uri):
        looked_up.append(uri)
        return REDIRECTS.get(uri)

    monkeypatch.setattr(gateway, "_grounding_target", target, raising=False)
    return looked_up


def test_gemini_without_supports_takes_the_article_the_answer_names_not_its_site(sent, redirects):
    _, bodies = sent
    bodies.append(two_cna_articles(JSON_ANSWER))
    result, _ = search("gemini")
    # The second chunk is the article the answer names; the first is another of the same site.
    assert result["sources"] == [{"url": CNA, "title": "cna.com.tw", "quote": ""}]


def test_gemini_without_supports_names_nothing_when_no_article_is_the_one_named(
    sent, redirects, monkeypatch
):
    _, bodies = sent
    bodies.append(two_cna_articles(JSON_ANSWER.replace("/news/1", "/news/3")))
    result, _ = search("gemini")
    # Same site, another article: not a page the search returned.
    assert result["sources"] == []


def test_gemini_redirects_that_cannot_be_read_name_nothing(sent, monkeypatch):
    async def unreadable(uri):
        return None

    monkeypatch.setattr(gateway, "_grounding_target", unreadable, raising=False)
    _, bodies = sent
    bodies.append(two_cna_articles(JSON_ANSWER))
    result, _ = search("gemini")
    assert result["sources"] == []


def test_gemini_redirects_are_looked_up_only_without_supports(sent, redirects):
    _, bodies = sent
    supports = [{"segment": {"text": "賀建奎事件"}, "groundingChunkIndices": [1]}]
    bodies.append(gemini_body(JSON_ANSWER, supports))
    search("gemini")
    assert redirects == []


def test_gemini_support_on_a_json_piece_keeps_the_page_without_the_piece(sent):
    _, bodies = sent
    supports = [
        {"segment": {"text": '"summary": "賀建奎事件……",'}, "groundingChunkIndices": [1]},
    ]
    bodies.append(gemini_body(JSON_ANSWER, supports))
    result, _ = search("gemini")
    assert result["sources"] == [
        {"url": "https://vertexaisearch.cloud.google.com/r/2", "title": "pts.org.tw", "quote": ""}
    ]


def search_error(code: str) -> dict:
    return {
        "type": "web_search_tool_result",
        "content": {"type": "web_search_tool_result_error", "error_code": code},
    }


def test_an_anthropic_answer_written_after_every_search_failed_is_a_failure(sent):
    _, bodies = sent
    bodies.append(
        {
            "stop_reason": "end_turn",
            "usage": {},
            "content": [
                search_error("invalid_tool_input"),
                search_error("max_uses_exceeded"),
                {"type": "text", "text": "我目前無法進行網路搜尋。"},
            ],
        }
    )
    with pytest.raises(ProviderWait, match="PROVIDER_AVAILABILITY"):
        search("anthropic")


def test_one_failed_search_beside_results_is_still_an_answer(sent):
    _, bodies = sent
    bodies.append(
        {
            "stop_reason": "end_turn",
            "usage": {},
            "content": [
                search_error("max_uses_exceeded"),
                {
                    "type": "web_search_tool_result",
                    "content": [{"type": "web_search_result", "url": CNA, "title": "中央社"}],
                },
                {"type": "text", "text": f'{{"summary": "…", "sources": [{{"url": "{CNA}"}}]}}'},
            ],
        }
    )
    result, _ = search("anthropic")
    assert [s["url"] for s in result["sources"]] == [CNA]


def test_a_wikipedia_article_named_under_another_script_variant_is_the_same_result(sent):
    _, bodies = sent
    returned = "https://zh.wikipedia.org/zh-hant/%E6%95%88%E7%9B%8A%E4%B8%BB%E7%BE%A9"
    bodies.append(
        {
            "stop_reason": "end_turn",
            "usage": {},
            "content": [
                {
                    "type": "web_search_tool_result",
                    "content": [
                        {"type": "web_search_result", "url": returned, "title": "效益主義"}
                    ],
                },
                {
                    "type": "text",
                    "text": '{"sources": [{"url": "https://zh.wikipedia.org/zh-tw/效益主義"}]}',
                },
            ],
        }
    )
    result, _ = search("anthropic")
    assert [s["url"] for s in result["sources"]] == [returned]


@pytest.mark.parametrize(
    ("one", "other", "same"),
    [
        ("https://www.cna.com.tw/news/1", "http://cna.com.tw/news/1/", True),
        ("https://www.cna.com.tw/news/1?utm_source=x#top", "https://cna.com.tw/news/1", True),
        ("https://www.cna.com.tw/news/1", "https://www.cna.com.tw/news/2", False),
        ("https://www.cna.com.tw/news?id=1", "https://www.cna.com.tw/news?id=2", False),
        ("https://cna.com.tw/news/1", "https://pts.org.tw/news/1", False),
    ],
)
def test_url_key_tells_articles_apart_not_spellings(one, other, same):
    assert (gateway._url_key(one) == gateway._url_key(other)) is same
