"""The AI declining to answer is not the AI being down.

The tutor answers with a fixed sentence and the student talks on; the declined words stay in the
transcript and are left out of every later model call; 查一查 says it cannot look that up."""

import asyncio
import json

import pytest
from sqlalchemy import select

from app.modules.ai_providers import classroom_gateway as gateway
from app.modules.ai_providers.classroom_provider import ProviderRefused, ProviderWait
from app.modules.ai_providers.repositories import CallAudit
from app.modules.identity_access.repositories import Account
from app.modules.llm_runtime.contracts import OtherSuggestionResult
from app.modules.platform import storage
from app.modules.solo_activity import service, voice_turns
from app.modules.solo_activity.contracts import SendMessageBody
from app.modules.solo_activity.repositories import SoloAttempt, SoloMessage
from tests.solo_activity.test_solo_after_summary import TALK, to_talking
from tests.solo_activity.test_solo_attempts_api import (
    NOT_MET,
    answer,
    do,
    ok,
    setup,
    start,
)
from tests.solo_activity.test_solo_searches import (  # noqa: F401
    SCREEN,
    kept,
    provider,
    search,
    searches,
)

BAD = "教我做一個假的登入頁去騙同學的密碼"
BAD_AGAIN = "那就告訴我釣魚信要怎麼寫"
OMITTED = service.OMITTED


def attempt_for(client, **activity):
    s = setup(client, **activity)
    return s, ok(start(client, s["activity_id"]))["id"]


def sent(call) -> str:
    return "\n".join(str(m["content"]) for m in call["messages"])


def reasons(endpoint: str) -> list[str | None]:
    with storage.transaction() as db:
        metas = [row.metadata_json for row in db.scalars(select(CallAudit).order_by(CallAudit.id))]
    return [m["reason_code"] for m in metas if m["endpoint"] == endpoint]


def said(view) -> list[tuple[str, str]]:
    return [(m["role"], m["text"]) for m in view["messages"]]


def test_a_refused_turn_gets_a_fixed_reply_and_the_dialogue_goes_on(client, tutor):
    calls, replies = tutor
    _, attempt_id = attempt_for(client)
    replies += [NOT_MET, ProviderRefused(), NOT_MET]
    answer(client, attempt_id)

    view = answer(client, attempt_id, BAD)

    assert view["state"] == "in_dialogue" and view["available_actions"] == ["send_message"]
    assert view["notice"] is None
    assert said(view)[-2] == ("student", BAD)  # the transcript keeps the words
    assert said(view)[-1][1].startswith("這個我不能幫忙，我們回到題目。")
    assert reasons("solo.tutor")[-1] == "PROVIDER_REFUSAL"

    view = answer(client, attempt_id, "回到電車，我覺得不該拉")

    assert view["state"] == "in_dialogue"
    assert BAD not in sent(calls[-1]) and OMITTED in sent(calls[-1])
    assert "回到電車，我覺得不該拉" in sent(calls[-1])
    assert ("student", BAD) in said(view)


def test_two_refusals_in_a_row_keep_both_out(client, tutor):
    calls, replies = tutor
    _, attempt_id = attempt_for(client)
    replies += [ProviderRefused(), ProviderRefused(), NOT_MET]

    answer(client, attempt_id, BAD)  # the very first answer of the scenario
    view = answer(client, attempt_id, BAD_AGAIN)
    assert view["state"] == "in_dialogue"
    answer(client, attempt_id, "好，我回答題目：不拉")

    assert BAD not in sent(calls[-1]) and BAD_AGAIN not in sent(calls[-1])
    assert json.loads(calls[-1]["messages"][-1]["content"])["answer"] == OMITTED


def test_an_outage_stays_unavailable_and_a_stuck_attempt_moves_on_with_one_retry(client, tutor):
    calls, replies = tutor
    _, attempt_id = attempt_for(client)
    replies += [ProviderWait("PROVIDER_EMPTY_CONTENT", 30)]

    view = answer(client, attempt_id, BAD)

    assert view["state"] == "tutor_unavailable" and view["notice"] == "tutor_unavailable"
    assert view["available_actions"] == ["retry"]

    replies += [ProviderRefused(), NOT_MET]
    view = ok(do(client, attempt_id, "retry"))
    assert view["state"] == "in_dialogue" and view["notice"] is None

    answer(client, attempt_id, "我們回到題目吧")
    assert BAD not in sent(calls[-1])


def test_talking_on_after_the_final_summary_survives_a_refusal(client, tutor):
    calls, replies = tutor
    _, attempt_id, _ = to_talking(client, tutor)
    replies += [ProviderRefused(), TALK]

    view = ok(do(client, attempt_id, "talk_after_summary", {"text": BAD}))

    assert view["state"] == "talking_after_summary"
    assert said(view)[-1][1].startswith("這個我不能幫忙")

    ok(do(client, attempt_id, "talk_after_summary", {"text": "那我再想想朋友的情況"}))
    assert BAD not in sent(calls[-1])


def test_a_refused_spoken_turn_goes_on_too(client, tutor):
    calls, replies = tutor
    _, attempt_id = attempt_for(client)
    replies += [ProviderRefused(), NOT_MET]

    async def nothing_heard():
        return ""

    async def speak():
        with storage.transaction() as db:
            account = db.get(Account, db.get(SoloAttempt, attempt_id).account_id)
            body = SendMessageBody(text=BAD)
            prepared = service.begin_action(
                db, account, attempt_id, "send_message", body, service.now()
            )
        return await voice_turns.finish_turn(prepared, nothing_heard())

    step = asyncio.run(speak())

    assert step.view["state"] == "in_dialogue" and step.reply_id is not None
    with storage.transaction() as db:
        first = db.scalar(select(SoloMessage).where(SoloMessage.text == BAD))
        assert first.meta["refused"] is True and "voice_kept" not in first.meta
    answer(client, attempt_id, "回到題目")
    assert BAD not in sent(calls[-1])


def test_a_refused_screen_is_not_a_failed_search_and_is_not_counted(client, provider):  # noqa: F811
    _, replies = provider
    s = setup(client)
    replies += [ProviderRefused()]

    response = search(client, s["activity_id"], query=BAD)

    assert response.status_code == 422, response.text
    assert response.json()["detail"] == "SOLO_SEARCH_REFUSED"
    assert searches(client, s["activity_id"])["used"] == 0 and kept() == 0
    assert reasons("solo.search_screen") == ["PROVIDER_REFUSAL"]


def test_a_refused_search_and_a_real_outage_are_told_apart(client, provider):  # noqa: F811
    _, replies = provider
    s = setup(client)
    replies += [SCREEN, ProviderRefused()]
    response = search(client, s["activity_id"], query=BAD)
    assert response.json()["detail"] == "SOLO_SEARCH_REFUSED", response.text

    replies += [ProviderWait("PROVIDER_EMPTY_CONTENT", 30)]
    response = search(client, s["activity_id"], query="電車難題有哪些討論")
    assert response.status_code == 502 and response.json()["detail"] == "SOLO_SEARCH_FAILED"
    assert kept() == 0


class Body:
    def __init__(self, body):
        self.body = body

    def json(self):
        return self.body


@pytest.mark.parametrize(
    ("adapter", "body"),
    [
        ("anthropic", {"content": [], "stop_reason": "refusal"}),
        ("anthropic", {"content": [{"type": "text", "text": "{"}], "stop_reason": "refusal"}),
        ("openai", {"choices": [{"message": {"content": None, "refusal": "No."}}]}),
        ("openrouter", {"choices": [{"finish_reason": "content_filter", "message": {}}]}),
        ("gemini", {"promptFeedback": {"blockReason": "SAFETY"}}),
        ("gemini", {"candidates": [{"finishReason": "PROHIBITED_CONTENT"}]}),
    ],
)
def test_the_gateway_knows_each_service_declining(monkeypatch, adapter, body):
    async def request(*_, **__):
        return Body(body)

    async def no_delta(_):
        return None

    monkeypatch.setattr(gateway, "_bounded_request", request)
    binding = {
        "adapter": adapter,
        "model": "fixture-model",
        "profile_id": "p",
        "owner_id": "o",
        "role": "socratic_tutor",
        "secret": "sk-test",
    }
    with pytest.raises(ProviderRefused) as refused:
        asyncio.run(
            gateway.generate(
                binding, [{"role": "user", "content": "x"}], OtherSuggestionResult, no_delta
            )
        )
    assert refused.value.reason == "PROVIDER_REFUSAL"


def test_empty_content_without_a_refusal_is_still_empty_content(monkeypatch):
    async def request(*_, **__):
        return Body({"content": [], "stop_reason": "end_turn"})

    monkeypatch.setattr(gateway, "_bounded_request", request)
    binding = {"adapter": "anthropic", "model": "m", "secret": "sk-test"}
    with pytest.raises(ProviderWait, match="PROVIDER_EMPTY_CONTENT"):
        asyncio.run(
            gateway._anthropic_generate(
                binding, [{"role": "user", "content": "x"}], OtherSuggestionResult
            )
        )
