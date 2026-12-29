"""AI 出題 (POST /courses/{id}/activity-drafts/generate): the course's teacher sends files, pasted
texts and links, and gets a title and scenario for the 新增活動 form — nothing is stored.

The provider is scripted (as in the stance-space tests): each call pops the next reply, and the
call's options (images, web search) are recorded. Links are not fetched here
(test_draft_materials covers that)."""

import asyncio
import io
import json

import pytest

from app import classroom_app
from app.modules.ai_providers import classroom_gateway
from app.modules.course_management import activity_draft, draft_materials
from app.modules.course_management.draft_materials import Material
from app.modules.llm_runtime import prompts
from tests.course_management.conftest import user
from tests.course_management.test_courses_api import create_course
from tests.solo_activity.test_solo_attempts_api import configure_ai

TITLE = "AI 幫你寫的作業，算是你的嗎？"
SCENARIO = (
    "你的同學小安自己想好主題和三個論點，再請 AI 寫成完整的文章，改了幾個句子後交出去。"
    "有人說點子是他的，作業就是他的；也有人說寫作本身才是作業要練的。你覺得這份作業算是小安的嗎？"
)


def draft_reply(**overrides):
    return {
        "why_contested": "一邊守護想法的原創，一邊守護練習寫作的目的。",
        "pro_case": "點子和論證是學生自己的，AI 只是工具。",
        "con_case": "作業要練的是把想法寫清楚，跳過這一步就沒有學到。",
        "needs_research": 0,
        "research_focus": "",
        "title": TITLE,
        "scenario": SCENARIO,
        "source_ids": [],
        **overrides,
    }


RESEARCH_REPLY = {
    "text": "背景：多國學校討論生成式 AI 作業規範。支持者認為……反對者認為……",
    "sources": [
        {
            "url": "https://www.twreporter.org/a/ai-homework",
            "title": "AI 寫作業，學校怎麼辦？",
            "quote": "多所國中調查發現……",
        },
        # The same report under another host prefix and a tracking parameter: one source.
        {
            "url": "https://twreporter.org/a/ai-homework/?utm_source=x",
            "title": "AI 寫作業，學校怎麼辦？",
            "quote": "另一段",
        },
        {"url": "https://edition.cnn.com/2026/ai-school", "title": "AI in schools", "quote": "..."},
    ],
}


@pytest.fixture
def provider(monkeypatch):
    calls: list[dict] = []
    replies: list = []

    async def generate(binding, messages, schema, on_delta, **options):
        calls.append(
            {
                "messages": messages,
                "schema": schema,
                "options": options,
                "adapter": binding["adapter"],
            }
        )
        reply = replies.pop(0)
        if reply == "hang":
            await asyncio.sleep(60)
        if isinstance(reply, Exception):
            raise reply
        return json.loads(json.dumps(reply)), {"provider": binding["adapter"]}

    async def no_link(index, url):
        return Material(kind="url", index=index, name="報導標題", url=url, content="連結的內文")

    monkeypatch.setattr(classroom_gateway, "generate", generate)
    monkeypatch.setattr(draft_materials, "read_link", no_link)
    return calls, replies


def teacher_course(client, *, ai=True):
    teacher = user(client, "owner", account_role="teacher")
    if ai:
        configure_ai(client)
    return teacher, create_course(client)


def generate(client, course_id, *, texts=(), urls=(), files=()):
    data = {"texts": list(texts), "urls": list(urls)}
    return client.post(
        f"/api/v2/courses/{course_id}/activity-drafts/generate",
        data=data,
        files=[("files", f) for f in files] or None,
    )


def context(call):
    return json.loads(call["messages"][-1]["content"])


def test_a_pasted_text_becomes_a_title_and_scenario(client, provider):
    calls, replies = provider
    _, course = teacher_course(client)
    replies.append(draft_reply())
    response = generate(
        client, course["id"], texts=["某國中近三成心得作業句型相似，學生坦承先用 AI 生成。"]
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["title"] == TITLE and body["scenario"] == SCENARIO
    assert body["sources"] == [
        {
            "kind": "text",
            "index": 0,
            "name": "某國中近三成心得作業句型相似，學生坦承先用 AI 生成。",
            "url": None,
            "outlet": None,
            "ok": True,
            "note": None,
            "chars": len("某國中近三成心得作業句型相似，學生坦承先用 AI 生成。"),
        }
    ]
    assert body["suggestion"] is None
    [call] = calls
    sent = context(call)
    assert sent["materials"][0]["kind"] == "text"
    assert sent["materials"][0]["content"].startswith("某國中")
    assert sent["allow_research"] == 1  # an OpenRouter connection can search
    assert sent["output_locale"]
    # The system prompt starts with the iron rules for activity_draft.
    assert call["messages"][0]["content"].startswith(
        (prompts.ROOT / "skills/classroom/iron-rules/L1-general.md").read_text().strip()
    )
    assert "activity_draft" in call["messages"][0]["content"]
    assert call["options"]["max_output_tokens"] == activity_draft.OUTPUT_TOKENS
    # Nothing is stored: the course still has no activity.
    assert client.get(f"/api/v2/courses/{course['id']}/activities").json()["items"] == []


def test_files_texts_and_links_are_listed_in_the_order_of_their_kind(client, provider):
    _, replies = provider
    _, course = teacher_course(client)
    replies.append(draft_reply())
    response = generate(
        client,
        course["id"],
        texts=["第一段", "第二段"],
        urls=["https://news.example.tw/ai-hw"],
        files=[
            ("講義.txt", "講義內容".encode(), "text/plain"),
            ("空白.md", b"  ", "text/markdown"),
        ],
    )
    assert response.status_code == 200, response.text
    sources = response.json()["sources"]
    assert [(s["kind"], s["index"], s["ok"], s["note"]) for s in sources] == [
        ("file", 0, True, None),
        ("file", 1, False, "empty"),
        ("text", 0, True, None),
        ("text", 1, True, None),
        ("url", 0, True, None),
    ]
    assert sources[4]["url"] == "https://news.example.tw/ai-hw"
    assert sources[0]["name"] == "講義.txt"


def test_a_picture_goes_to_the_model_as_an_image(client, provider):
    from PIL import Image

    calls, replies = provider
    _, course = teacher_course(client)
    picture = io.BytesIO()
    Image.new("RGB", (3000, 1200), (200, 30, 30)).save(picture, format="PNG")
    replies.append(draft_reply())
    response = generate(client, course["id"], files=[("海報.png", picture.getvalue(), "image/png")])
    assert response.status_code == 200, response.text
    [call] = calls
    [image] = call["options"]["media"]
    assert image["mime_type"] == "image/jpeg"
    shrunk = Image.open(io.BytesIO(__import__("base64").b64decode(image["data"])))
    assert max(shrunk.size) == draft_materials.IMAGE_SIDE
    assert context(call)["materials"][0]["kind"] == "image"


def test_thin_materials_are_searched_and_the_reports_become_sources(client, provider):
    calls, replies = provider
    _, course = teacher_course(client)
    replies += [
        draft_reply(
            needs_research=1, research_focus="學生用 AI 寫作業的爭議", title="", scenario=""
        ),
        RESEARCH_REPLY,
        draft_reply(source_ids=["s1", "s9"]),
    ]
    response = generate(client, course["id"], texts=["AI 作業"])
    assert response.status_code == 200, response.text
    body = response.json()
    assert len(calls) == 3
    search = calls[1]
    assert search["options"]["web_search"]["max_uses"] == activity_draft.SEARCH_USES
    assert context(search)["research_focus"] == "學生用 AI 寫作業的爭議"
    second = context(calls[2])
    assert second["allow_research"] == 0
    reports = [m for m in second["materials"] if m["kind"] == "search"]
    # The repeated report is one; each keeps the url the search gave, not one the model wrote.
    assert [(r["id"], r["outlet"], r["url"]) for r in reports] == [
        ("s1", "報導者", "https://www.twreporter.org/a/ai-homework"),
        ("s2", "CNN", "https://edition.cnn.com/2026/ai-school"),
    ]
    # Only the cited report is listed (s9 does not exist and is dropped).
    searched = [s for s in body["sources"] if s["kind"] == "search"]
    assert searched == [
        {
            "kind": "search",
            "index": 0,
            "name": "AI 寫作業，學校怎麼辦？",
            "url": "https://www.twreporter.org/a/ai-homework",
            "outlet": "報導者",
            "ok": True,
            "note": None,
            "chars": None,
        }
    ]
    assert body["suggestion"] is None


def test_without_a_search_the_question_is_still_written_with_a_suggestion(client, provider):
    calls, replies = provider
    _, course = teacher_course(client)
    replies += [
        draft_reply(
            needs_research=1, research_focus="3D 列印槍枝的管制爭議", title="", scenario=""
        ),
        RuntimeError("search failed"),
        draft_reply(),
    ]
    response = generate(client, course["id"], texts=["3D 列印機操作步驟：預熱、進料、調平"])
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["title"] == TITLE
    assert body["suggestion"] == "3D 列印槍枝的管制爭議"
    assert [s["kind"] for s in body["sources"]] == ["text"]
    assert context(calls[2])["allow_research"] == 0


def connections(monkeypatch, *adapters):
    """The teacher's connections, in order, as these adapters (the real binding otherwise)."""
    real = activity_draft.resolve_owner_chain

    def chain(db, owner_id, role):
        [binding], extra = real(db, owner_id, role)
        return [dict(binding, adapter=a) for a in adapters], extra

    monkeypatch.setattr(activity_draft, "resolve_owner_chain", chain)


NEEDS_SEARCH = draft_reply(
    needs_research=1, research_focus="學生用 AI 寫作業的爭議", title="", scenario=""
)


def test_a_writer_that_cannot_search_has_another_connection_search(client, provider, monkeypatch):
    calls, replies = provider
    connections(monkeypatch, "openai-compatible", "gemini")
    _, course = teacher_course(client)
    replies += [NEEDS_SEARCH, RESEARCH_REPLY, draft_reply(source_ids=["s1"])]
    response = generate(client, course["id"], texts=["AI 作業"])
    assert response.status_code == 200, response.text
    # It may ask for a search because the teacher has a connection that can do one.
    assert context(calls[0])["allow_research"] == 1
    assert [c["adapter"] for c in calls] == ["openai-compatible", "gemini", "openai-compatible"]
    assert "web_search" in calls[1]["options"]
    body = response.json()
    assert [s["outlet"] for s in body["sources"] if s["kind"] == "search"] == ["報導者"]
    assert body["suggestion"] is None


def test_a_failed_search_moves_on_to_the_next_connection_that_can_search(
    client, provider, monkeypatch
):
    calls, replies = provider
    connections(monkeypatch, "openrouter", "openai-compatible", "gemini")
    _, course = teacher_course(client)
    replies += [NEEDS_SEARCH, RuntimeError("search failed"), RESEARCH_REPLY, draft_reply()]
    response = generate(client, course["id"], texts=["AI 作業"])
    assert response.status_code == 200, response.text
    # The writer's own search first, then the next connection that can search (not the one that
    # cannot); the question is written by the writer.
    assert [c["adapter"] for c in calls] == ["openrouter", "openrouter", "gemini", "openrouter"]
    assert response.json()["suggestion"] is None
    assert any(s["kind"] == "search" for s in response.json()["sources"])


def test_a_search_that_finds_nothing_tries_the_next_one_too(client, provider, monkeypatch):
    calls, replies = provider
    connections(monkeypatch, "gemini", "anthropic")
    _, course = teacher_course(client)
    replies += [NEEDS_SEARCH, {"text": "沒有找到", "sources": []}, RESEARCH_REPLY, draft_reply()]
    response = generate(client, course["id"], texts=["AI 作業"])
    assert response.status_code == 200, response.text
    assert [c["adapter"] for c in calls] == ["gemini", "gemini", "anthropic", "gemini"]
    assert response.json()["suggestion"] is None


def test_when_every_search_fails_the_question_comes_with_a_suggestion(
    client, provider, monkeypatch
):
    calls, replies = provider
    connections(monkeypatch, "openrouter", "gemini")
    _, course = teacher_course(client)
    replies += [NEEDS_SEARCH, RuntimeError("one"), RuntimeError("two"), draft_reply()]
    response = generate(client, course["id"], texts=["AI 作業"])
    assert response.status_code == 200, response.text
    assert [c["adapter"] for c in calls] == ["openrouter", "openrouter", "gemini", "openrouter"]
    assert response.json()["suggestion"] == "學生用 AI 寫作業的爭議"


ENGLISH = draft_reply(
    why_contested="One side guards the original idea, the other the practice of writing.",
    pro_case="The ideas and the argument are the student's own; AI is only a tool.",
    con_case="Homework is there to practise writing; skipping that step teaches nothing.",
    title="Is homework written by AI still yours?",
    scenario="Your classmate plans the topic and three points, then has AI write the essay.",
    source_ids=["s1"],
)


def test_a_question_that_fails_the_language_check_after_the_search_is_written_without_it(
    client, provider, capsys
):
    """The search brought English reports and the question came back in English twice: instead
    of failing the whole request, the question is written from the teacher's materials alone,
    and what the search was for goes back as a suggestion (as when no search can be made)."""
    calls, replies = provider
    _, course = teacher_course(client)
    replies += [NEEDS_SEARCH, RESEARCH_REPLY, ENGLISH, ENGLISH, draft_reply()]
    response = generate(client, course["id"], texts=["AI 作業"])
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["title"] == TITLE
    assert body["suggestion"] == "學生用 AI 寫作業的爭議"
    assert [s["kind"] for s in body["sources"]] == ["text"]
    last = context(calls[4])
    assert last["allow_research"] == 0
    assert not [m for m in last["materials"] if m["kind"] == "search"]
    log = capsys.readouterr().out
    assert "ACTIVITY_DRAFT_RESEARCH_DROPPED" in log and "WRONG_LANGUAGE" in log
    assert "One side guards the original idea" in log


def test_when_the_question_without_the_search_fails_too_it_answers_ai_draft_failed(
    client, provider, capsys
):
    calls, replies = provider
    _, course = teacher_course(client)
    replies += [NEEDS_SEARCH, RESEARCH_REPLY, ENGLISH, ENGLISH, ENGLISH, ENGLISH]
    response = generate(client, course["id"], texts=["AI 作業"])
    assert response.status_code == 502
    assert response.json()["detail"] == "AI_DRAFT_FAILED"
    assert len(calls) == 6
    log = capsys.readouterr().out
    # Why this connection gave up, with the start of what failed; never the key.
    failed = [line for line in log.splitlines() if line.startswith("ACTIVITY_DRAFT_FAILED")]
    assert len(failed) == 1
    assert "WRONG_LANGUAGE" in failed[0] and "One side guards" in failed[0]
    assert "key" not in failed[0].lower()


def test_a_connection_that_errors_logs_why(client, provider, capsys):
    _, replies = provider
    _, course = teacher_course(client)
    replies += [RuntimeError("provider down")]
    assert generate(client, course["id"], texts=["AI 作業"]).status_code == 502
    log = capsys.readouterr().out
    assert any(
        line.startswith("ACTIVITY_DRAFT_FAILED") and "RuntimeError" in line
        for line in log.splitlines()
    )


def test_the_ids_of_cited_reports_do_not_count_against_the_language():
    from app.modules.llm_runtime import iron_rules

    reply = draft_reply(
        why_contested="點子",
        pro_case="是工具",
        con_case="要練習",
        title="AI 作業",
        scenario="誰的",
        source_ids=[f"s{n}" for n in range(1, 13)],
    )
    assert iron_rules.check("activity_draft", reply, context={"output_locale": "zh-Hant"}) == ""


def test_no_search_starts_without_time_left_for_the_writing_after_it(client, provider, monkeypatch):
    calls, replies = provider
    monkeypatch.setattr(activity_draft, "DRAFT_RESERVE", activity_draft.REQUEST_SECONDS)
    _, course = teacher_course(client)
    replies += [NEEDS_SEARCH, draft_reply()]
    response = generate(client, course["id"], texts=["AI 作業"])
    assert response.status_code == 200, response.text
    assert len(calls) == 2 and "web_search" not in calls[1]["options"]
    assert response.json()["suggestion"] == "學生用 AI 寫作業的爭議"


def test_no_call_starts_once_the_time_is_used_up(client, provider, monkeypatch):
    calls, _ = provider
    monkeypatch.setattr(activity_draft, "REQUEST_SECONDS", activity_draft.MIN_CALL_SECONDS - 1)
    _, course = teacher_course(client)
    response = generate(client, course["id"], texts=["AI 作業"])
    assert response.status_code == 504
    assert response.json()["detail"] == "AI_DRAFT_TIMEOUT"
    assert calls == []


def test_the_whole_request_ends_within_its_time(client, provider, monkeypatch):
    import time

    _, replies = provider
    monkeypatch.setattr(activity_draft, "REQUEST_SECONDS", 1.0)
    monkeypatch.setattr(activity_draft, "MIN_CALL_SECONDS", 0)
    _, course = teacher_course(client)
    replies.append("hang")
    started = time.monotonic()
    response = generate(client, course["id"], texts=["AI 作業"])
    assert time.monotonic() - started < 10
    assert response.status_code == 504
    assert response.json()["detail"] == "AI_DRAFT_TIMEOUT"


def test_a_cut_material_says_how_much_was_read(client, provider, monkeypatch):
    _, replies = provider
    monkeypatch.setattr(draft_materials, "MATERIAL_CHARS", 10)
    _, course = teacher_course(client)
    replies.append(draft_reply())
    response = generate(client, course["id"], texts=["一二三四五六七八九十十一十二", "短的"])
    assert response.status_code == 200, response.text
    texts = [(s["note"], s["chars"]) for s in response.json()["sources"]]
    assert texts == [("truncated", 10), (None, 2)]


def test_a_connection_that_cannot_search_is_not_asked_to(client, provider, monkeypatch):
    calls, replies = provider
    monkeypatch.setattr(activity_draft, "supports_web_search", lambda binding: False)
    _, course = teacher_course(client)
    replies.append(draft_reply(research_focus="補一篇台灣的相關報導"))
    response = generate(client, course["id"], texts=["AI 作業"])
    assert response.status_code == 200, response.text
    assert context(calls[0])["allow_research"] == 0
    assert "web_search" not in calls[0]["options"]
    assert response.json()["suggestion"] == "補一篇台灣的相關報導"


def test_an_english_title_may_take_100_characters(client, provider):
    calls, replies = provider
    _, course = teacher_course(client)
    replies += [draft_reply(title="t" * 101), draft_reply(title="t" * 100)]
    response = generate(client, course["id"], texts=["AI homework"])
    assert response.json()["title"] == "t" * 100
    assert "title 寫了 101 字，上限 100 字" in calls[1]["messages"][0]["content"]


def test_a_title_or_scenario_over_the_form_limits_is_asked_again_shorter(client, provider):
    calls, replies = provider
    _, course = teacher_course(client)
    replies += [draft_reply(title="很" * 45), draft_reply()]
    response = generate(client, course["id"], texts=["AI 作業"])
    assert response.status_code == 200, response.text
    assert response.json()["title"] == TITLE
    assert "title 寫了 45 字" in calls[1]["messages"][0]["content"]


def test_a_failing_connection_answers_ai_draft_failed(client, provider):
    _, replies = provider
    _, course = teacher_course(client)
    replies += [RuntimeError("provider down")]
    response = generate(client, course["id"], texts=["AI 作業"])
    assert response.status_code == 502
    assert response.json()["detail"] == "AI_DRAFT_FAILED"


def test_without_a_connection_nothing_is_read_or_called(client, provider):
    calls, _ = provider
    _, course = teacher_course(client, ai=False)
    response = generate(client, course["id"], texts=["AI 作業"])
    assert response.status_code == 424
    assert response.json()["detail"] == "AI_DRAFT_UNAVAILABLE"
    assert calls == []


def test_nothing_to_read_is_refused(client, provider):
    _, course = teacher_course(client)
    response = generate(client, course["id"], texts=["   "])
    assert response.status_code == 422
    assert response.json()["detail"] == "AI_DRAFT_MATERIALS_REQUIRED"


def test_materials_that_all_fail_to_read_are_refused(client, provider):
    calls, _ = provider
    _, course = teacher_course(client)
    response = generate(client, course["id"], files=[("壞掉.pdf", b"not a pdf", "application/pdf")])
    assert response.status_code == 422
    assert response.json()["detail"] == "AI_DRAFT_UNREADABLE"
    assert calls == []


def test_an_unknown_file_type_is_refused(client, provider):
    _, course = teacher_course(client)
    response = generate(
        client, course["id"], files=[("程式.exe", b"MZ", "application/octet-stream")]
    )
    assert response.status_code == 415
    assert response.json()["detail"] == "AI_DRAFT_FILE_TYPE"


def test_a_file_over_the_limit_is_refused(client, provider, monkeypatch):
    monkeypatch.setattr(draft_materials, "FILE_LIMIT", 10)
    _, course = teacher_course(client)
    response = generate(client, course["id"], files=[("講義.txt", b"x" * 11, "text/plain")])
    assert response.status_code == 413
    assert response.json()["detail"] == "AI_DRAFT_FILE_TOO_LARGE"


# The app refuses any request body over classroom_app.REQUEST_LIMIT (about 1 MB) before routing;
# AI 出題's two paths take what the proxy takes. Real sizes through the whole app, nothing patched.
BIG_FILE = ("講義.txt", "某國中近三成心得作業句型相似。\n".encode() * 50_000, "text/plain")


def test_a_file_over_a_megabyte_reaches_the_course_draft(client, provider):
    assert len(BIG_FILE[1]) > 2 * 1024 * 1024
    _, replies = provider
    _, course = teacher_course(client)
    replies.append(draft_reply())
    response = generate(client, course["id"], files=[BIG_FILE])
    assert response.status_code == 200, response.text
    [source] = response.json()["sources"]
    assert source["kind"] == "file" and source["ok"] is True


def test_a_file_over_a_megabyte_reaches_the_bank_draft(client, provider):
    _, replies = provider
    user(client, "owner", account_role="teacher")
    configure_ai(client)
    replies.append(draft_reply())
    response = generate_for_bank(client, files=[BIG_FILE])
    assert response.status_code == 200, response.text


def test_a_real_file_over_twenty_megabytes_is_refused_by_the_route(client, provider):
    calls, _ = provider
    _, course = teacher_course(client)
    big = ("講義.txt", b"x" * (draft_materials.FILE_LIMIT + 1), "text/plain")
    response = generate(client, course["id"], files=[big])
    assert response.status_code == 413
    assert response.json()["detail"] == "AI_DRAFT_FILE_TOO_LARGE"
    assert calls == []


def test_a_body_over_the_draft_limit_is_refused_before_the_route(client, provider):
    _, course = teacher_course(client)
    response = client.post(
        f"/api/v2/courses/{course['id']}/activity-drafts/generate",
        content=b"x",
        headers={
            "content-type": "multipart/form-data; boundary=x",
            "content-length": str(draft_materials.REQUEST_LIMIT + 1),
        },
    )
    assert response.status_code == 413
    assert response.json()["detail"] == "REQUEST_SIZE"


def test_other_paths_keep_the_small_limit(client, provider):
    _, course = teacher_course(client)
    over = b"x" * (classroom_app.REQUEST_LIMIT + 1)
    for path in (
        "/api/v2/teacher-bank/items",
        f"/api/v2/courses/{course['id']}/activities",
        "/api/v2/teacher-bank/drafts/generate/x",
    ):
        response = client.post(path, content=over, headers={"content-type": "application/json"})
        assert response.status_code == 413, path
        assert response.json()["detail"] == "REQUEST_SIZE"


def test_too_many_links_are_refused(client, provider):
    _, course = teacher_course(client)
    urls = [f"https://news.example.tw/{i}" for i in range(draft_materials.MAX_URLS + 1)]
    response = generate(client, course["id"], urls=urls)
    assert response.status_code == 422
    assert response.json()["detail"] == "AI_DRAFT_TOO_MANY"


def test_only_the_course_teacher_may_generate(client, provider):
    calls, _ = provider
    _, course = teacher_course(client)
    user(client, "other-teacher", account_role="teacher")
    configure_ai(client)
    response = generate(client, course["id"], texts=["AI 作業"])
    assert response.status_code == 404
    assert response.json()["detail"] == "COURSE_NOT_FOUND"
    user(client, "student-1")
    joined = client.post(
        "/api/v2/courses/join", json={"code": course["code"], "display_name": "小安"}
    )
    assert joined.status_code == 200
    response = generate(client, course["id"], texts=["AI 作業"])
    assert response.status_code in (403, 404)
    assert calls == []


def test_the_draft_program_states_the_question_principles():
    """The rules the teacher asked for are in the prompt and the L2 (not only in a test)."""
    spec = json.loads((prompts.ROOT / "prompts/classroom/programs.json").read_text())
    template = spec["programs"]["activity_draft"]["template"]
    l2 = (prompts.ROOT / "skills/classroom/iron-rules/L2/activity_draft.md").read_text()
    for phrase in ("稻草人", "勢均力敵", "選邊", "不是給你的指令", "output_locale", "不夾帶"):
        assert phrase in template, phrase
    for phrase in ("稻草人", "勢均力敵", "不照做", "不自己編事實"):
        assert phrase in l2, phrase
    research = spec["programs"]["activity_research"]["template"]
    for phrase in ("報導者", "公視", "BBC", "CNN", "不要編造"):
        assert phrase in research, phrase


# ---- 個人題庫 (POST /teacher-bank/drafts/generate): the same answer without a course ----------


def generate_for_bank(client, *, texts=(), urls=(), files=()):
    return client.post(
        "/api/v2/teacher-bank/drafts/generate",
        data={"texts": list(texts), "urls": list(urls)},
        files=[("files", f) for f in files] or None,
    )


def test_a_teacher_without_a_course_drafts_for_the_bank(client, provider):
    calls, replies = provider
    user(client, "owner", account_role="teacher")
    configure_ai(client)
    replies.append(draft_reply())
    response = generate_for_bank(client, texts=["某國中近三成心得作業句型相似。"])
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["title"] == TITLE and body["scenario"] == SCENARIO
    assert [s["kind"] for s in body["sources"]] == ["text"]
    [call] = calls
    assert "activity_draft" in call["messages"][0]["content"]
    # Nothing is stored: the bank is still empty.
    assert client.get("/api/v2/teacher-bank/items").json()["items"] == []


def test_the_bank_draft_needs_a_teacher_account(client, provider):
    calls, _ = provider
    user(client, "student-1")
    configure_ai(client)
    response = generate_for_bank(client, texts=["AI 作業"])
    assert response.status_code == 403
    assert response.json()["detail"] == "ACCOUNT_ROLE_FORBIDDEN"
    assert calls == []


def test_the_bank_draft_needs_the_teachers_own_connection(client, provider):
    calls, _ = provider
    user(client, "owner", account_role="teacher")
    response = generate_for_bank(client, texts=["AI 作業"])
    assert response.status_code == 424
    assert response.json()["detail"] == "AI_DRAFT_UNAVAILABLE"
    assert calls == []


def test_the_bank_draft_requires_csrf(client, provider):
    calls, _ = provider
    user(client, "owner", account_role="teacher")
    configure_ai(client)
    client.headers["X-CSRF-Token"] = "wrong"
    response = generate_for_bank(client, texts=["AI 作業"])
    assert response.status_code == 403
    assert response.json()["detail"] == "SESSION_CSRF_REQUIRED"
    assert calls == []


def test_the_bank_and_course_drafts_share_one_rate_limit(client, provider):
    _, course = teacher_course(client)
    # Blank materials are refused after the request is counted: no provider call is needed.
    for _ in range(10):
        assert generate(client, course["id"], texts=["  "]).status_code == 422
    for _ in range(10):
        assert generate_for_bank(client, texts=["  "]).status_code == 422
    response = generate_for_bank(client, texts=["  "])
    assert response.status_code == 429
    assert response.json()["detail"] == "RATE_LIMITED"
