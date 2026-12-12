"""Gemini Live takes its key, model and voice from the voice connection (後台 spec P45, P48)."""

import asyncio
import json

from app.modules.ai_providers import gemini_live
from app.modules.ai_providers.service import VoiceConfig

CONFIG = VoiceConfig("gemini", "gemini-next-live", "Kore", "AIza-test-gemini-4321")


class Socket:
    def __init__(self):
        self.sent = []

    async def send(self, raw):
        self.sent.append(json.loads(raw))

    async def recv(self):
        return json.dumps({"setupComplete": {}})


class Connector:
    def __init__(self):
        self.socket = Socket()
        self.url = ""
        self.headers = {}

    async def __call__(self, url, *, additional_headers=None, **_):
        self.url, self.headers = url, dict(additional_headers or {})
        return self.socket


def opened():
    connector = Connector()
    asyncio.run(gemini_live.open_session(CONFIG, "你是蘇格拉底", "zh-Hant", connect=connector))
    return connector


def test_gemini_sends_the_key_in_a_header_not_the_url():
    connector = opened()
    assert CONFIG.api_key not in connector.url
    assert "key=" not in connector.url
    assert connector.headers["x-goog-api-key"] == CONFIG.api_key


def test_gemini_setup_uses_the_configured_model_and_voice():
    (setup,) = opened().socket.sent
    assert setup["setup"]["model"] == "models/gemini-next-live"
    voice = setup["setup"]["generationConfig"]["speechConfig"]["voiceConfig"]
    assert voice["prebuiltVoiceConfig"]["voiceName"] == "Kore"
    assert setup["setup"]["systemInstruction"]["parts"][0]["text"] == "你是蘇格拉底"


def test_opening_dispatches_on_the_service(monkeypatch):
    from app.modules.ai_providers import openai_realtime
    from app.modules.ai_providers import service as ai_service

    opened_with = []

    async def gemini(config, instruction, locale):
        opened_with.append(("gemini", config.model))

    async def openai(config, instruction, locale):
        opened_with.append(("openai", config.model))

    monkeypatch.setattr(gemini_live, "open_session", gemini)
    monkeypatch.setattr(openai_realtime, "open_session", openai)
    asyncio.run(ai_service.open_voice_session(CONFIG, "x", "zh-Hant"))
    other = VoiceConfig("openai", "gpt-realtime", "marin", "sk-test")
    asyncio.run(ai_service.open_voice_session(other, "x", "zh-Hant"))
    assert opened_with == [("gemini", "gemini-next-live"), ("openai", "gpt-realtime")]
