"""AI 出題's limits agree everywhere they are written: the backend (sizes, REQUEST_SECONDS), the
proxy in front of it (deploy/stage/nginx.conf.template, this path only) and the page
(DRAFT_LIMITS, ACTIVITY_DRAFT_TIMEOUT_MS). A 20 MB upload or a long search that the backend
accepts must not be cut by the proxy first, and the page must not give up before the proxy."""

import re
from pathlib import Path

from app.modules.course_management import activity_draft, draft_materials

ROOT = Path(__file__).resolve().parents[3]
NGINX = ROOT / "deploy" / "stage" / "nginx.conf.template"
CLIENT = ROOT / "frontend" / "src" / "contract" / "classroomClient.ts"
PANEL = ROOT / "frontend" / "src" / "features" / "course" / "bank" / "AiDraftPanel.tsx"
# Both AI 出題 paths: 新增活動's (per course) and 個人題庫's (no course).
PATHS = ("/api/v2/courses/c-1/activity-drafts/generate", "/api/v2/teacher-bank/drafts/generate")
MB = 1024 * 1024


def _template() -> str:
    # ${BACKEND_HOST} is filled in when the container starts; its braces are not blocks.
    return NGINX.read_text().replace("${BACKEND_HOST}", "BACKEND_HOST")


def _blocks(text: str) -> list[tuple[str, str]]:
    """Every location block as (its selector, its own directives without nested blocks)."""
    out = []
    for match in re.finditer(r"location\s+([^{]+?)\s*\{", text):
        depth, start = 1, match.end()
        own, i = [], start
        while depth:
            char = text[i]
            if char == "{":
                depth += 1
            elif char == "}":
                depth -= 1
            elif depth == 1:
                own.append(char)
            i += 1
        out.append((match.group(1).strip(), "".join(own)))
    return out


def _directive(body: str, name: str) -> str | None:
    found = re.search(rf"^\s*{name}\s+([^;]+);", body, re.MULTILINE)
    return found.group(1).strip() if found else None


def _size(value: str) -> int:
    number, unit = re.fullmatch(r"(\d+)([kKmM]?)", value).groups()
    return int(number) * {"": 1, "k": 1024, "m": MB}[unit.lower()]


def _generate_block(path: str = PATHS[0]) -> str:
    text = _template()
    [body] = [
        body
        for selector, body in _blocks(text)
        if selector.startswith("~") and re.search(selector[1:].strip(), path)
    ]
    return body


def test_both_generate_paths_share_the_large_block_and_nothing_else_does():
    assert _generate_block(PATHS[0]) == _generate_block(PATHS[1])
    others = (
        "/api/v2/teacher-bank/items",
        "/api/v2/courses/c-1/activities",
        "/api/v2/teacher-bank/drafts/generate/x",
    )
    for path in others:
        assert not [
            selector
            for selector, _ in _blocks(_template())
            if selector.startswith("~") and re.search(selector[1:].strip(), path)
        ]


def test_only_the_generate_path_takes_large_uploads():
    text = _template()
    server = re.sub(r"location[^{]*\{(?:[^{}]|\{[^{}]*\})*\}", "", text)
    # Everywhere else keeps the small limit.
    assert _size(_directive(server, "client_max_body_size")) == 2 * MB
    body = _size(_directive(_generate_block(), "client_max_body_size"))
    # All the files, every pasted text as the page sends it (at most textChars + 1 characters,
    # up to 4 bytes each in UTF-8), and room for the multipart framing.
    texts = draft_materials.MAX_TEXTS * (draft_materials.TEXT_INPUT_LIMIT + 1) * 4
    assert body >= draft_materials.TOTAL_FILE_LIMIT + texts + MB
    assert body <= 100 * MB  # Cloudflare's own request limit on the plans below Enterprise


def test_the_backend_ends_well_before_the_proxy_and_the_page_waits_longer():
    proxy = _directive(_generate_block(), "proxy_read_timeout")
    assert proxy == f"{activity_draft.PROXY_SECONDS}s"
    assert activity_draft.REQUEST_SECONDS + 20 <= activity_draft.PROXY_SECONDS
    client = re.search(r"ACTIVITY_DRAFT_TIMEOUT_MS = ([\d_]+)", CLIENT.read_text())
    assert int(client.group(1).replace("_", "")) > activity_draft.PROXY_SECONDS * 1000
    # Reading, one search and the writing after it fit in the request's time.
    assert draft_materials.READ_SECONDS + activity_draft.DRAFT_RESERVE < (
        activity_draft.REQUEST_SECONDS
    )
    assert activity_draft.DRAFT_RESERVE >= activity_draft.MIN_CALL_SECONDS


def test_the_generate_path_still_reaches_the_backend():
    body = _generate_block()
    assert _directive(body, "proxy_pass") == "http://BACKEND_HOST:8000"


def test_the_page_checks_the_same_sizes_and_counts_as_the_backend():
    limits = re.search(r"DRAFT_LIMITS = \{(.*?)\}", PANEL.read_text(), re.DOTALL).group(1)

    def value(key: str) -> int:
        raw = re.search(rf"{key}: ([\d_ *]+)", limits).group(1)
        total = 1
        for part in raw.replace("_", "").split("*"):
            total *= int(part)
        return total

    assert value("fileBytes") == draft_materials.FILE_LIMIT
    assert value("totalBytes") == draft_materials.TOTAL_FILE_LIMIT
    assert value("files") == draft_materials.MAX_FILES
    assert value("texts") == draft_materials.MAX_TEXTS
    assert value("urls") == draft_materials.MAX_URLS
    assert value("textChars") == draft_materials.TEXT_INPUT_LIMIT


def test_the_app_takes_on_the_generate_paths_what_the_proxy_takes():
    # classroom_app refuses large bodies before any route; on these two paths it must not cut
    # what the proxy let through, and everywhere else it keeps its own small limit.
    from app import classroom_app

    proxy = _size(_directive(_generate_block(), "client_max_body_size"))
    assert draft_materials.REQUEST_LIMIT == proxy
    for path in PATHS:
        assert classroom_app.request_limit(path) == proxy
    assert classroom_app.request_limit("/api/v2/teacher-bank/items") == classroom_app.REQUEST_LIMIT
    assert classroom_app.REQUEST_LIMIT < 2 * MB  # the proxy's limit everywhere else
