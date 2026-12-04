"""Solo activities run on courses and activities; reuse course_management's app fixture."""

import json

import pytest

from app.modules.ai_providers import classroom_gateway
from app.modules.llm_runtime import policy as solo_policy
from tests.course_management.conftest import client  # noqa: F401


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


@pytest.fixture(autouse=True)
def one_turn_solo_floor(request, monkeypatch):
    """The flow tests here (confirm, revise, extension, final summary, voice…) script one reply
    before the summary may be confirmed, as when the solo floor was one turn. They test those
    flows, not the floor, so they keep a floor of one; the real floor (MIN_SOLO_TURNS, fb024) is
    tested by the tests marked ``real_solo_floor``."""
    if request.node.get_closest_marker("real_solo_floor") is None:
        monkeypatch.setattr(solo_policy, "MIN_SOLO_TURNS", 1)
