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


def cut(heard_ms, heard):
    connector = Connector()

    async def run():
        session = await gemini_live.open_session(CONFIG, "x", "zh-Hant", connect=connector)
        await session.cut(heard_ms, heard)

    asyncio.run(run())
    return connector.socket.sent[1:]


def test_a_cut_reply_tells_gemini_what_the_student_heard_without_asking_for_a_reply():
    """Gemini cannot truncate what it said: it is told, in a turn that is not complete (so it does
    not answer it), which part the student heard and that the rest went unheard."""
    (message,) = cut(800, "你說不能主動害人，")
    content = message["clientContent"]
    assert content["turnComplete"] is False
    (turn,) = content["turns"]
    assert turn["role"] == "user"
    note = turn["parts"][0]["text"]
    assert "「你說不能主動害人，」" in note
    assert "沒有聽到" in note
    assert "realtimeInput" not in message


def test_a_reply_cut_before_any_word_says_the_student_heard_nothing():
    (message,) = cut(0, "")
    note = message["clientContent"]["turns"][0]["parts"][0]["text"]
    assert "一個字都沒有聽到" in note
    assert message["clientContent"]["turnComplete"] is False
