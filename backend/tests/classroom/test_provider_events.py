import pytest
from app.modules.classroom_core.realtime import RealtimeBus
from app.modules.llm_runtime.contracts import SummaryResult


@pytest.mark.asyncio
async def test_ephemeral_offset_dedup():
    b = RealtimeBus()
    p = {
        "room": "r",
        "ephemeral": True,
        "type": "tutor.delta",
        "generation_id": "g",
        "offset": 0,
        "text": "你好",
    }
    await b.receive(p)
    await b.receive(p)
    assert b.buffers[("r", "g")] == "你好"
    await b.receive({**p, "offset": 2, "text": "世界"})
    assert b.buffers[("r", "g")] == "你好世界"
    b.close_generation("r", "g")
    assert ("r", "g") not in b.buffers
    await b.receive(p)
    assert ("r", "g") not in b.buffers


def test_summary_schema_is_structured():
    assert SummaryResult.model_validate(
        {"text": "課堂觀點", "key_points": ["理由"]}
    ).key_points == ["理由"]
