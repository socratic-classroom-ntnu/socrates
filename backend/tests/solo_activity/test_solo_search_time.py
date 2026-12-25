"""查一查 against its clock (REQUEST_SECONDS): what was found is kept when putting it in the
student's language, or saying a term plainly, takes too long.

Time is a counter: each scripted call says how many seconds it takes, and research's wait_for cuts
it at the tightest limit around it. No test here waits.
"""

import json
from types import SimpleNamespace

import pytest

from app.modules.ai_providers import classroom_gateway
from app.modules.solo_activity import research
from tests.solo_activity import test_solo_search_digest as digest
from tests.solo_activity import test_solo_searches as searching
from tests.solo_activity.test_solo_attempts_api import setup

SCREEN, search, searches, kept = (
    searching.SCREEN,
    searching.search,
    searching.searches,
    searching.kept,
)
HANGS = 10_000
ENGLISH = digest.found(
    json.dumps(digest.copied("Trolley problem", "The **act–omission** doctrine."))
)


class _Cut(BaseException):
    """The time of one wait_for is up; not an Exception, like the cancellation it stands for."""


class Clock:
    def __init__(self):
        self.now = 1000.0
        self.limits: list[float] = []

    def pass_(self, seconds):
        tightest = min(self.limits)
        if self.now + seconds > tightest:
            self.now = tightest
            raise _Cut(tightest)
        self.now += seconds

    async def wait_for(self, work, seconds):
        limit = self.now + seconds
        self.limits.append(limit)
        try:
            return await work
        except _Cut as cut:
            if cut.args[0] == limit:
                raise TimeoutError from None
            raise
        finally:
            self.limits.remove(limit)


@pytest.fixture
def timed(monkeypatch):
    """(clock, calls, replies): replies are (seconds, reply); a call is (when it began, options)."""
    clock, calls, replies = Clock(), [], []

    async def generate(binding, messages, schema, on_delta, **options):
        calls.append((clock.now, options))
        seconds, reply = replies.pop(0)
        clock.pass_(seconds)
        if isinstance(reply, Exception):
            raise reply
        return json.loads(json.dumps(reply)), {"provider": binding["adapter"]}

    monkeypatch.setattr(classroom_gateway, "generate", generate)
    monkeypatch.setattr(research, "time", SimpleNamespace(monotonic=lambda: clock.now))
    monkeypatch.setattr(
        research,
        "asyncio",
        SimpleNamespace(wait_for=clock.wait_for, gather=research.asyncio.gather),
    )
    return clock, calls, replies


def connections(monkeypatch, count):
    """The course's one connection, ``count`` times."""
    real = research.course_bindings
    monkeypatch.setattr(research, "course_bindings", lambda *args: real(*args) * count)


@pytest.mark.parametrize("count", [1, 3])
def test_what_was_found_is_kept_when_its_translation_never_answers(
    client, timed, monkeypatch, count
):
    clock, calls, replies = timed
    s = setup(client)
    connections(monkeypatch, count)
    started = clock.now
    replies += [(28, SCREEN), (75, ENGLISH)] + [(HANGS, {})] * count

    response = search(client, s["activity_id"], query="主動和不作為有差嗎")

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["outcome"] == "results" and body["counted"] is True
    page = body["sources"][0]
    assert (page["title"], page["translated_from"]) == ("Trolley problem", None)
    assert clock.now - started <= research.REQUEST_SECONDS - research.KEEP_SECONDS
    # The first translation used up what was left: no other connection is started on it.
    assert len(calls) == 3
    listed = searches(client, s["activity_id"])
    assert listed["used"] == 1 and listed["items"][0]["sources"][0]["title"] == "Trolley problem"


def test_a_translation_with_time_left_still_goes_to_the_next_connection(client, timed, monkeypatch):
    clock, _, replies = timed
    s = setup(client)
    connections(monkeypatch, 2)
    page = {"index": 0, "language": "en", "title": "電車難題", "excerpt": "作為與不作為。"}
    replies += [(5, SCREEN), (30, ENGLISH), (HANGS, {}), (4, {"pages": [page]})]

    body = search(client, s["activity_id"], query="主動和不作為有差嗎").json()

    assert (body["sources"][0]["title"], body["sources"][0]["translated_from"]) == (
        "電車難題",
        "en",
    )


def test_no_translation_is_started_without_time_for_it(client, timed, monkeypatch):
    _, calls, replies = timed
    s = setup(client)
    connections(monkeypatch, 2)
    # The first screen and the first search fail; the second search comes back at 114 seconds.
    replies += [(20, RuntimeError("no")), (4, SCREEN), (60, RuntimeError("no")), (30, ENGLISH)]

    body = search(client, s["activity_id"], query="主動和不作為有差嗎").json()

    assert body["outcome"] == "results" and len(calls) == 4
    assert body["sources"][0]["translated_from"] is None


def test_terms_are_kept_when_saying_them_plainly_and_translating_never_answer(client, timed):
    clock, _, replies = timed
    s = setup(client)
    started = clock.now
    found = {
        **searching.TERMS_FOUND,
        "text": json.dumps({"terms": searching.TERMS_ANSWER["terms"][:2]}, ensure_ascii=False),
    }
    replies += [(28, SCREEN), (75, found), (HANGS, {}), (HANGS, {})]

    response = search(client, s["activity_id"], kind="terms")

    assert response.status_code == 201, response.text
    body = response.json()
    assert [item["term"] for item in body["glossary"]] == ["效益主義", "義務論"]
    assert body["counted"] is True and kept() == 1
    assert body["sources"][0]["translated_from"] is None
    assert clock.now - started <= research.REQUEST_SECONDS - research.KEEP_SECONDS


def test_a_terms_own_search_never_uses_up_the_time_of_the_terms_already_found(
    client, timed, monkeypatch
):
    clock, _, replies = timed
    s = setup(client)
    connections(monkeypatch, 3)
    started = clock.now
    # 義務論 is on no returned page; its own search hangs on whichever connection it is asked.
    replies += [(5, SCREEN), (15, searching.MISSED_FOUND)] + [(HANGS, {})] * 9

    response = search(client, s["activity_id"], kind="terms")

    assert response.status_code == 201, response.text
    assert [item["term"] for item in response.json()["glossary"]] == ["效益主義"]
    assert clock.now - started <= research.REQUEST_SECONDS - research.KEEP_SECONDS


def test_experts_found_late_are_kept_without_any_translation(client, timed):
    _, calls, replies = timed
    s = setup(client)
    replies += [(29, SCREEN), (79, searching.EXPERTS_FOUND)]

    body = search(client, s["activity_id"], kind="experts").json()

    assert body["outcome"] == "results" and body["experts"] and len(calls) == 2


def test_nothing_found_in_time_still_fails_and_is_not_kept(client, timed, monkeypatch):
    _, _, replies = timed
    s = setup(client)
    connections(monkeypatch, 2)
    replies += [(28, SCREEN), (HANGS, {}), (HANGS, {})]
    assert search(client, s["activity_id"], query="例子").status_code == 502
    assert kept() == 0
