"""Solo activities run on courses and activities; reuse course_management's app fixture."""

import json
from datetime import datetime, timezone

import pytest

from app.modules.ai_providers import classroom_gateway, service as ai_service
from app.modules.app_shell import practice_startup
from app.modules.llm_runtime import policy as solo_policy
from app.modules.solo_activity import service as solo_service
from tests.course_management.conftest import client  # noqa: F401
from tests.course_management.conftest import user


@pytest.fixture
def tutor(monkeypatch):
    """A scripted provider: each call pops the next reply; an Exception entry is raised."""
    calls: list[dict] = []
    replies: list = []

    async def generate(binding, messages, schema, on_delta):
        calls.append({"binding": binding, "messages": messages, "schema": schema})
        reply = replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        if callable(reply):
            reply = reply()
        return json.loads(json.dumps(reply)), {"provider": binding["adapter"]}

    monkeypatch.setattr(classroom_gateway, "generate", generate)
    return calls, replies


KEY = {
    "SOCRATES_PRACTICE_LLM_API_KEY": "sk-or-v1-platform-key-0001",
    "SOCRATES_PRACTICE_LLM_MODEL": "m",
}
# 2026-11-15 15:00 UTC＝台北 23:00；16:30 UTC＝台北隔天 00:30，但 UTC 仍是同一天
TAIPEI_LATE = datetime(2026, 11, 15, 15, 0, tzinfo=timezone.utc).timestamp()
TAIPEI_NEXT_DAY = datetime(2026, 11, 15, 16, 30, tzinfo=timezone.utc).timestamp()


def prepare_practice(config=KEY):
    cfg = ai_service.platform_profile_config(config) if config else None
    practice_startup.prepare_practice(lambda: cfg)


@pytest.fixture
def at(monkeypatch):
    clock = {"now": TAIPEI_LATE}
    monkeypatch.setattr(solo_service, "now", lambda: clock["now"])
    return clock


@pytest.fixture
def student(client):  # noqa: F811 — shared pytest fixture
    prepare_practice()
    return user(client, "ming")


@pytest.fixture(autouse=True)
def one_turn_solo_floor(request, monkeypatch):
    """The flow tests here (confirm, revise, extension, final summary, voice…) script one reply
    before the summary may be confirmed, as when the solo floor was one turn. They test those
    flows, not the floor, so they keep a floor of one; the real floor (MIN_SOLO_TURNS, fb024) is
    tested by the tests marked ``real_solo_floor``."""
    if request.node.get_closest_marker("real_solo_floor") is None:
        monkeypatch.setattr(solo_policy, "MIN_SOLO_TURNS", 1)
