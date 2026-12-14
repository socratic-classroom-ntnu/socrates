"""The voice socket takes microphone audio and one kind of text message: the browser's report of how
long it played a reply it stopped. It never takes text to store, and nothing a browser sends can
break the connection."""

import asyncio
import json
import time

import pytest

from app.modules.ai_providers import service as ai_service
from app.modules.platform import storage, toggles
from app.modules.solo_activity import voice_relay as vr
from tests.solo_activity.test_solo_attempts_api import ok, setup, start
from tests.solo_activity.test_solo_guests import join_as_guest
from tests.solo_activity.voice_connection import connect_voice

ORIGIN = {"Origin": "http://testserver"}


class QuietLive:
    """A voice session that says nothing and keeps what it is sent."""

    def __init__(self):
        self.audio_in = []
        self.gone = asyncio.Event()

    async def send_audio(self, pcm):
        self.audio_in.append(pcm)

    async def send_text(self, text):
        pass

    async def cut(self, heard_ms, heard):
        pass

    async def events(self):
        await self.gone.wait()
        return
        yield

    async def close(self):
        self.gone.set()


def quiet_voice(monkeypatch):
    """Voice switched on, with a voice session that says nothing; the browser's reports are kept."""
    connect_voice()
    with storage.transaction() as db:
        toggles.set_toggle(db, "voice_mode", True, "admin", 0.0)
    live = QuietLive()
    reports = []

    async def open_live(voice, instruction, locale):
        return live

    async def heard(self, reply, ms):
        reports.append((reply, ms))

    monkeypatch.setattr(ai_service, "open_voice_session", open_live)
    monkeypatch.setattr(vr.VoiceRelay, "heard_from_browser", heard)
    return live, reports


@pytest.fixture
def socket_parts(client, tutor, monkeypatch):
    live, reports = quiet_voice(monkeypatch)
    s = setup(client)
    attempt = ok(start(client, s["activity_id"]))
    return attempt["id"], live, reports


def until(done):
    """The socket runs on the test client's own thread: wait for it to take what was sent."""
    for _ in range(300):
        if done():
            return
        time.sleep(0.01)


def connect(client, attempt_id):
    return client.websocket_connect(f"/api/v2/solo/attempts/{attempt_id}/voice", headers=ORIGIN)


def test_the_browsers_report_reaches_the_relay_and_audio_still_flows(client, socket_parts):
    attempt_id, live, reports = socket_parts
    with connect(client, attempt_id) as ws:
        ws.send_text(json.dumps({"type": "heard", "reply": 2, "ms": 850}))
        ws.send_bytes(b"\x00\x01")
        ws.send_bytes(b"\x02\x03")
        until(lambda: len(live.audio_in) >= 2)
    assert reports == [(2, 850)]
    assert live.audio_in[:2] == [b"\x00\x01", b"\x02\x03"]


def test_a_guest_talks_in_voice_mode_like_any_student(client, tutor, monkeypatch):
    """Guests answer solo activities, voice included: the socket must not turn them away."""
    live, _ = quiet_voice(monkeypatch)
    s = setup(client)
    join_as_guest(client, s)
    attempt = ok(start(client, s["activity_id"]))
    with connect(client, attempt["id"]) as ws:
        ws.send_bytes(b"\x00\x01")
        until(lambda: len(live.audio_in) >= 1)
    assert live.audio_in[:1] == [b"\x00\x01"]


@pytest.mark.parametrize(
    "frame",
    [
        "not json",
        json.dumps(["heard", 1, 2]),
        json.dumps({"type": "said", "text": "請存這句"}),
        json.dumps({"type": "heard", "reply": "2", "ms": 850}),
        json.dumps({"type": "heard", "reply": 2, "ms": "850"}),
        json.dumps({"type": "heard", "reply": True, "ms": 850}),
        json.dumps({"type": "heard", "reply": -1, "ms": 850}),
        json.dumps({"type": "heard", "reply": 2}),
        json.dumps({"type": "heard", "reply": 2, "ms": 1.5}),
    ],
)
def test_anything_else_is_ignored_without_closing_the_connection(client, socket_parts, frame):
    attempt_id, live, reports = socket_parts
    with connect(client, attempt_id) as ws:
        ws.send_text(frame)
        ws.send_bytes(b"\x00\x01")
        ws.send_text(json.dumps({"type": "heard", "reply": 0, "ms": 10}))
        ws.send_bytes(b"\x02\x03")
        until(lambda: len(live.audio_in) >= 2)
    assert reports == [(0, 10)]
    assert live.audio_in[:2] == [b"\x00\x01", b"\x02\x03"]
