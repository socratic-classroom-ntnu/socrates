"""The voice connection's test, error sorting and model list (後台 spec P44–P46).

The sorting strings follow Google's and OpenAI's documentation; Task 8 checks them against real
keys and records what each service really sends.
"""

import asyncio

import httpx
import pytest
from websockets.datastructures import Headers
from websockets.exceptions import ConnectionClosedError, InvalidStatus
from websockets.frames import Close
from websockets.http11 import Response

from app.modules.admin import voice_ai
from app.modules.ai_connection import voice
from app.modules.ai_providers import classroom_gateway as gateway
from app.modules.ai_providers import service as ai_service
from app.modules.ai_providers.openai_realtime import RealtimeError
from app.modules.platform.errors import DomainError

GEMINI = ai_service.VoiceConfig("gemini", "gemini-3.8-live", "Puck", "AIza-test-probe-1111")
OPENAI = ai_service.VoiceConfig("openai", "gpt-realtime", "marin", "sk-test-probe-2222")


def handshake(status: int, body: bytes = b"{}") -> InvalidStatus:
    return InvalidStatus(Response(status, "x", Headers(), body))


def closed(code: int, reason: str) -> ConnectionClosedError:
    return ConnectionClosedError(Close(code, reason), None)


@pytest.mark.parametrize(
    ("failure", "kind"),
    [
        (closed(1011, "You exceeded your current quota, please check your plan"), "QUOTA"),
        (closed(1008, "RESOURCE_EXHAUSTED: quota exceeded"), "QUOTA"),
        (
            closed(1008, "models/nope is not found for API version v1beta, or is not supported"),
            "MODEL_NOT_FOUND",
        ),
        (closed(1007, "Invalid voice name: Nobody"), "VOICE_NOT_FOUND"),
        (closed(1007, "API key not valid. Please pass a valid API key."), "KEY_INVALID"),
        (handshake(400, b'{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}'), "KEY_INVALID"),
        (closed(1011, "Internal error encountered."), "UNREACHABLE"),
        (OSError("connection refused"), "UNREACHABLE"),
    ],
)
def test_gemini_failures_are_sorted(failure, kind):
    assert ai_service.classify_voice_failure("gemini", failure) == kind


@pytest.mark.parametrize(
    ("failure", "kind"),
    [
        (RealtimeError("insufficient_quota"), "QUOTA"),
        (RealtimeError("model_not_found"), "MODEL_NOT_FOUND"),
        (RealtimeError("invalid_value", param="session.audio.output.voice"), "VOICE_NOT_FOUND"),
        (RealtimeError("invalid_api_key"), "KEY_INVALID"),
        (handshake(401), "KEY_INVALID"),
        (handshake(404, b'{"error":{"code":"model_not_found"}}'), "MODEL_NOT_FOUND"),
        (handshake(429, b'{"error":{"code":"insufficient_quota"}}'), "QUOTA"),
        (handshake(429, b'{"error":{"code":"rate_limit_exceeded"}}'), "UNREACHABLE"),
        (handshake(500), "UNREACHABLE"),
        (RealtimeError("server_error"), "UNREACHABLE"),
    ],
)
def test_openai_failures_are_sorted(failure, kind):
    assert ai_service.classify_voice_failure("openai", failure) == kind


class Session:
    def __init__(self):
        self.audio, self.texts, self.closed = [], [], False

    async def send_audio(self, pcm):
        self.audio.append(pcm)

    async def send_text(self, text):
        self.texts.append(text)

    async def close(self):
        self.closed = True


def test_the_probe_opens_a_session_and_closes_it_without_saying_anything(monkeypatch):
    opened = []

    async def fake_open(config, instruction, locale):
        session = Session()
        opened.append((config, instruction, session))
        return session

    monkeypatch.setattr(ai_service, "open_voice_session", fake_open)
    asyncio.run(ai_service.probe_voice(OPENAI))
    ((config, instruction, session),) = opened
    assert (config, instruction) == (OPENAI, "")
    assert (session.audio, session.texts, session.closed) == ([], [], True)


def test_a_failed_probe_becomes_its_code_without_the_key(monkeypatch):
    async def fail(config):
        raise closed(1007, f"API key not valid: {config.api_key}")

    monkeypatch.setattr(ai_service, "probe_voice", fail)
    with pytest.raises(DomainError) as caught:
        asyncio.run(voice_ai.probe(GEMINI))
    assert (caught.value.code, caught.value.status) == ("VOICE_AI_KEY_INVALID", 424)
    assert caught.value.__context__ is None and caught.value.__cause__ is None
    assert GEMINI.api_key not in str(caught.value)


def test_a_slow_service_is_a_timeout(monkeypatch):
    async def slow(config):
        await asyncio.sleep(1)

    monkeypatch.setattr(ai_service, "probe_voice", slow)
    monkeypatch.setattr(voice, "PROBE_SECONDS", 0.01)
    with pytest.raises(DomainError) as caught:
        asyncio.run(voice_ai.probe(OPENAI))
    assert caught.value.code == "VOICE_AI_TIMEOUT"


def models_from(monkeypatch, body):
    real = httpx.AsyncClient
    seen = []

    def answer(request):
        seen.append(request)
        return httpx.Response(200, json=body)

    transport = httpx.MockTransport(answer)
    monkeypatch.setattr(
        gateway.httpx, "AsyncClient", lambda *a, **k: real(*a, transport=transport, **k)
    )
    return seen


def test_gemini_lists_only_live_models(monkeypatch):
    seen = models_from(
        monkeypatch,
        {
            "models": [
                {
                    "name": "models/gemini-3.8-live",
                    "displayName": "Gemini 3.8 Live",
                    "supportedGenerationMethods": ["bidiGenerateContent"],
                },
                {
                    "name": "models/gemini-3-flash",
                    "supportedGenerationMethods": ["generateContent"],
                },
            ]
        },
    )
    listed = asyncio.run(ai_service.voice_models("gemini", GEMINI.api_key))
    assert listed == [ai_service.VoiceModel("gemini-3.8-live", "Gemini 3.8 Live")]
    assert GEMINI.api_key not in str(seen[0].url)


def test_openai_lists_realtime_but_not_transcribe_or_translate(monkeypatch):
    ids = [
        "gpt-realtime",
        "gpt-realtime-mini",
        "gpt-4o-transcribe",
        "gpt-realtime-whisper",
        "gpt-realtime-translate",
        "gpt-5",
    ]
    models_from(monkeypatch, {"data": [{"id": i} for i in ids]})
    listed = asyncio.run(ai_service.voice_models("openai", OPENAI.api_key))
    assert [m.id for m in listed] == ["gpt-realtime", "gpt-realtime-mini"]


LIVE = ai_service.VoiceConfig("openai", "gpt-live-1.2", "marin", "sk-test-probe-3333")


def test_gpt_live_is_listed_without_its_transcribe_model(monkeypatch):
    ids = ["gpt-live-1.2", "gpt-live-transcribe", "gpt-realtime-mini", "gpt-5"]
    models_from(monkeypatch, {"data": [{"id": i} for i in ids]})
    listed = asyncio.run(ai_service.voice_models("openai", LIVE.api_key))
    assert [m.id for m in listed] == ["gpt-live-1.2", "gpt-realtime-mini"]


def test_each_model_takes_only_its_own_voices():
    live = voice.check_fields("openai", "gpt-live-1.2", "bailin", None)
    assert live.voice_name == "bailin"
    for model, name in (("gpt-live-1.2", "alloy"), ("gpt-realtime-2.1-mini", "bailin")):
        with pytest.raises(DomainError) as caught:
            voice.check_fields("openai", model, name, None)
        assert caught.value.code == "AI_CONNECTION_VOICE_VOICE_INVALID"
    voices, defaults = ai_service.voice_choices()
    assert "bailin" in voices["openai_live"] and "bailin" not in voices["openai"]
    assert defaults["openai_live"] in voices["openai_live"]


def test_gpt_live_opens_on_the_live_service_and_the_old_model_stays_on_realtime(monkeypatch):
    opened = []

    def opener(service):
        async def open_session(config, instruction, locale):
            opened.append((service, config.model))

        return open_session

    monkeypatch.setattr(ai_service.openai_live, "open_session", opener("live"))
    monkeypatch.setattr(ai_service.openai_realtime, "open_session", opener("realtime"))
    for config in (LIVE, OPENAI):
        asyncio.run(ai_service.open_voice_session(config, "", "zh-Hant"))
    assert opened == [("live", "gpt-live-1.2"), ("realtime", "gpt-realtime")]


@pytest.mark.parametrize(
    ("code", "param", "kind"),
    [
        ("insufficient_quota", "", "QUOTA"),
        ("model_not_found", "", "MODEL_NOT_FOUND"),
        ("invalid_value", "session.audio.output.voice", "VOICE_NOT_FOUND"),
        ("invalid_api_key", "", "KEY_INVALID"),
        ("server_error", "", "UNREACHABLE"),
    ],
)
def test_live_errors_sort_like_realtime_errors(code, param, kind):
    failure = ai_service.openai_live.LiveError(code, param=param)
    assert ai_service.classify_voice_failure("openai", failure) == kind
