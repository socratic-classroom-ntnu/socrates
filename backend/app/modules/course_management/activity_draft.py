"""AI 出題: a new activity's title and scenario written from the teacher's materials.

Nothing is stored: the page puts the result into the 新增活動 form, and only 建立活動 saves it.
The call uses the teacher's own AI connection (default, then fallback), not the 系統 AI, and runs
outside any transaction. For each connection:

1. activity_draft reads the materials (text, and pictures as images) and either writes the
   question or, when the materials cannot carry a dispute with two strong sides, asks for a
   search with a research_focus.
2. activity_research answers that focus with the provider's own web search (Gemini's Google
   Search grounding, Anthropic's web_search tool, OpenAI's or OpenRouter's web search). The pages
   are the ones the provider cites, never links the model wrote.
3. activity_draft runs again with the reports as kind=search materials, and may not ask again.
   When that answer fails an iron-rule check even after its retry (most often WRONG_LANGUAGE:
   the reports drew it into English or simplified Chinese), the question is written once more
   from the teacher's materials alone, and research_focus goes back as the suggestion.

The search in step 2 is not tied to the connection writing the question: it goes to the first of
the teacher's connections that can search (that one first when it can), and on to the next one
that can when a search fails or finds nothing. Only when none of them can, or all fail, is the
question written from what there is, and research_focus goes back to the teacher as what is
worth adding.

The whole request — reading, searching, writing — has REQUEST_SECONDS; every call takes its time
from that budget, and a search only starts when it leaves enough for the writing after it.
"""

from __future__ import annotations

import asyncio
import functools
import time
from dataclasses import dataclass, field
from typing import Any

from fastapi import UploadFile
from sqlalchemy.orm import Session

from app.modules.ai_providers.service import (
    provider_generate,
    record_direct_call_audit,
    resolve_owner_chain,
    supports_web_search,
)
from app.modules.course_management import draft_materials
from app.modules.course_management.contracts import (
    ActivityDraftGenerated,
    ActivityDraftSource,
    title_limit,
)
from app.modules.course_management.draft_materials import Material
from app.modules.identity_access.repositories import Account
from app.modules.llm_runtime.contracts import ActivityDraftOutput, WebResearch
from app.modules.llm_runtime.service import IronRuleViolation, compile_program, guarded_generate
from app.modules.platform.errors import DomainError
from app.modules.platform.storage import transaction

PROGRAM = "activity_draft"
RESEARCH = "activity_research"
# The solo activity's model role, as for the stance space: the tutor's model reads the question.
ROLE = "socratic_tutor"
DEFAULT_LOCALE = "zh-Hant"
SCENARIO_LIMIT = 300
# Long enough for a thinking model to finish the JSON (the deployment default is 2048).
OUTPUT_TOKENS = 8192
# Time. The whole request ends within REQUEST_SECONDS (AI_DRAFT_TIMEOUT after that). The proxy in
# front waits PROXY_SECONDS on this path only (deploy/stage/nginx.conf.template) and the page gives
# up a little after the proxy (ACTIVITY_DRAFT_TIMEOUT_MS in frontend/src/contract/classroomClient.ts);
# tests/course_management/test_activity_draft_limits.py keeps the three in this order.
REQUEST_SECONDS = 270
PROXY_SECONDS = 300
DRAFT_SECONDS = 90  # one activity_draft call at most
RESEARCH_SECONDS = 120  # one search at most
DRAFT_RESERVE = 60  # a search only starts when it leaves this much for the writing after it
MIN_CALL_SECONDS = 15  # a call with less time left than this is not started
SEARCH_USES = 6
# Anthropic's web_search only: the reports it may use. BBC, Reuters, AP and The Guardian refuse
# Anthropic's crawler (a 400 for the whole search), so they are not on this list.
ANTHROPIC_DOMAINS = (
    "twreporter.org",
    "pts.org.tw",
    "cna.com.tw",
    "cw.com.tw",
    "theinitium.com",
    "cnn.com",
)
SOURCE_QUOTE = 1200


def prepare(db: Session, teacher: Account) -> dict[str, Any]:
    """The teacher's own connections; AI_DRAFT_UNAVAILABLE before anything is read."""
    bindings: list[dict[str, Any]]
    bindings, _ = resolve_owner_chain(db, teacher.id, ROLE)
    if not bindings:
        raise DomainError("AI_DRAFT_UNAVAILABLE", 424)
    return {
        "account_id": teacher.id,
        "bindings": bindings,
        "locale": teacher.locale or DEFAULT_LOCALE,
    }


class OutOfTime(Exception):
    """The request's time is used up: no further call is started."""


class Budget:
    """The time left of one request (monotonic clock)."""

    def __init__(self, seconds: float) -> None:
        self.end = time.monotonic() + seconds

    def left(self) -> float:
        return self.end - time.monotonic()

    def take(self, cap: float, keep: float = 0.0) -> float:
        """Seconds for the next call: at most ``cap``, leaving ``keep`` for what comes after it."""
        seconds = min(cap, self.left() - keep)
        if seconds < MIN_CALL_SECONDS:
            raise OutOfTime
        return seconds


@dataclass
class Report:
    id: str
    url: str
    title: str
    outlet: str
    content: str


@dataclass
class Draft:
    title: str
    scenario: str
    research_focus: str
    reports: list[Report] = field(default_factory=list)
    cited: list[str] = field(default_factory=list)
    searched: bool = False


def _payload(materials: list[Material]) -> list[dict[str, str]]:
    out = []
    for number, material in enumerate((m for m in materials if m.ok), start=1):
        item = {"id": f"m{number}", "kind": material.kind, "name": material.name}
        if material.image is not None:
            item["kind"] = "image"
            item["content"] = "（圖片附在訊息裡）"
        else:
            item["content"] = material.content
        if material.url:
            item["url"] = material.url
        out.append(item)
    return out


def _report_payload(reports: list[Report]) -> list[dict[str, str]]:
    return [
        {
            "id": r.id,
            "kind": "search",
            "name": r.title,
            "outlet": r.outlet,
            "url": r.url,
            "content": r.content,
        }
        for r in reports
    ]


def _with_note(messages: list[dict[str, Any]], note: str) -> list[dict[str, Any]]:
    out = [dict(m) for m in messages]
    for message in out:
        if message.get("role") == "system":
            message["content"] = f"{message['content']}\n\n{note}"
            break
    return out


def _too_long(result: ActivityDraftOutput) -> str:
    over = []
    limit = title_limit(result.title)
    if len(result.title) > limit:
        over.append(f"title 寫了 {len(result.title)} 字，上限 {limit} 字")
    if len(result.scenario) > SCENARIO_LIMIT:
        over.append(f"scenario 寫了 {len(result.scenario)} 字，上限 {SCENARIO_LIMIT} 字")
    return "；".join(over)


class _Calls:
    """One connection's calls, each audited like the stance space's (activity.draft)."""

    def __init__(self, prepared: dict[str, Any], binding: dict[str, Any], budget: Budget) -> None:
        self.prepared = prepared
        self.binding = binding
        self.budget = budget

    def _audit(
        self, endpoint: str, started: float, audit: dict[str, Any] | None, reason: str | None
    ) -> None:
        record_direct_call_audit(
            actor_id=self.prepared["account_id"],
            endpoint=endpoint,
            role=ROLE,
            binding=self.binding,
            state="FAILED" if reason else "READY",
            audit=audit,
            reason_code=reason,
            latency_ms=round((time.monotonic() - started) * 1000),
        )

    async def _call(
        self,
        kind: str,
        context: dict[str, Any],
        *,
        cap: float,
        keep: float = 0.0,
        note: str = "",
        **options: Any,
    ) -> dict[str, Any]:
        seconds = self.budget.take(cap, keep)
        with transaction() as db:
            messages, schema, _ = compile_program(db, kind, context)
        if note:
            messages = _with_note(messages, note)

        async def no_delta(_: str) -> None:
            return None

        endpoint = "activity.draft" if kind == PROGRAM else "activity.draft_research"
        started = time.monotonic()
        try:
            result, audit = await asyncio.wait_for(
                guarded_generate(
                    self.binding,
                    messages,
                    schema,
                    no_delta,
                    kind=kind,
                    context=context,
                    generate=functools.partial(
                        provider_generate, max_output_tokens=OUTPUT_TOKENS, **options
                    ),
                ),
                seconds,
            )
        except Exception as exc:
            reason = (
                getattr(exc, "reason", None)
                or getattr(exc, "code", None)
                or ("PROVIDER_TIMEOUT" if isinstance(exc, TimeoutError) else type(exc).__name__)
            )
            self._audit(endpoint, started, None, str(reason))
            raise
        self._audit(endpoint, started, audit, None)
        return dict(result)

    async def draft(
        self,
        materials: list[dict[str, str]],
        media: list[dict[str, str]],
        *,
        allow_research: bool,
    ) -> ActivityDraftOutput:
        """One activity_draft; asked once more when the answer is unusable (empty, too long, or
        asking for a search it may not have)."""
        context = {
            "materials": materials,
            "allow_research": 1 if allow_research else 0,
            "output_locale": self.prepared["locale"],
        }
        note = ""
        for _ in range(2):
            raw = await self._call(
                PROGRAM, context, cap=DRAFT_SECONDS, note=note, media=media or None
            )
            result = ActivityDraftOutput.model_validate(raw)
            if result.needs_research and allow_research and result.research_focus.strip():
                return result
            if result.needs_research or not (result.title.strip() and result.scenario.strip()):
                note = (
                    "格式提醒：上一個回應沒有寫出題目。這次 needs_research 必須給 0，"
                    "用現有教材盡力寫出 title 與 scenario。"
                )
                continue
            over = _too_long(result)
            if not over:
                return result
            note = f"長度提醒：上一個回應的 {over}。這次縮短到上限以內，其餘照原本的要求。"
        raise DomainError("AI_DRAFT_FAILED", 502)

    async def research(
        self, materials: list[dict[str, str]], focus: str, media: list[dict[str, str]]
    ) -> list[Report]:
        """Reports for ``focus`` from the provider's web search; [] when it finds nothing."""
        search: dict[str, Any] = {"max_uses": SEARCH_USES}
        if self.binding.get("adapter") == "anthropic":
            search["allowed_domains"] = list(ANTHROPIC_DOMAINS)
        context = {
            "materials": materials,
            "research_focus": focus,
            "output_locale": self.prepared["locale"],
        }
        raw = await self._call(
            RESEARCH,
            context,
            cap=RESEARCH_SECONDS,
            keep=DRAFT_RESERVE,
            media=media or None,
            web_search=search,
        )
        found = WebResearch.model_validate(raw)
        reports: list[Report] = []
        seen: set[str] = set()
        urls = await draft_materials.original_urls([source.url for source in found.sources])
        for source, url in zip(found.sources, urls, strict=True):
            key = draft_materials.same_page_key(url)
            if key in seen:
                continue
            seen.add(key)
            name = draft_materials.outlet(url, self.prepared["locale"])
            unnamed = not source.title or source.title in draft_materials.outlet_names(url)
            title = name if unnamed else source.title
            reports.append(
                Report(
                    id=f"s{len(reports) + 1}",
                    url=url,
                    title=title,
                    outlet=name,
                    content=f"報導摘錄：{source.quote[:SOURCE_QUOTE]}" if source.quote else "",
                )
            )
        if reports:
            # The briefing ties the reports together; each sentence of it rests on them.
            reports[0].content = f"{reports[0].content}\n整理：{found.text}".strip()
        return reports

    async def search(
        self,
        payload: list[dict[str, str]],
        focus: str,
        media: list[dict[str, str]],
        searchers: list[dict[str, Any]],
    ) -> list[Report]:
        """The first search that finds reports, trying each connection that can search in turn;
        [] when none of them can, or there is no time left for one."""
        for binding in searchers:
            try:
                reports = await _Calls(self.prepared, binding, self.budget).research(
                    payload, focus, media
                )
            except OutOfTime:
                return []
            except Exception:  # noqa: BLE001 — a failed search moves on to the next connection
                continue
            if reports:
                return reports
        return []

    async def write(self, materials: list[Material], searchers: list[dict[str, Any]]) -> Draft:
        """``searchers``: the teacher's connections that can search, the one to try first first."""
        payload = _payload(materials)
        media = [m.image for m in materials if m.ok and m.image is not None]
        can_search = bool(searchers)
        first = await self.draft(payload, media, allow_research=can_search)
        if not first.needs_research:
            return Draft(first.title, first.scenario, "" if can_search else first.research_focus)
        reports = await self.search(payload, first.research_focus, media, searchers)
        try:
            second = await self.draft(
                payload + _report_payload(reports), media, allow_research=False
            )
        except IronRuleViolation as exc:
            if not reports:
                raise
            # The reports (often English, or simplified Chinese) pulled the question out of the
            # teacher's language twice: write it from the teacher's materials alone, and give the
            # search focus back as a suggestion, as when no search could be made.
            _log("ACTIVITY_DRAFT_RESEARCH_DROPPED", self.binding, exc)
            alone = await self.draft(payload, media, allow_research=False)
            return Draft(alone.title, alone.scenario, first.research_focus)
        known = {r.id for r in reports}
        cited = [i for i in second.source_ids if i in known]
        return Draft(
            second.title,
            second.scenario,
            "" if reports else first.research_focus,
            reports=reports,
            cited=cited,
            searched=bool(reports),
        )


def _log(event: str, binding: dict[str, Any], exc: Exception) -> None:
    """One line for the backend log: which connection, why, and for a failed iron-rule check the
    start of what failed (the model's own text only; never the key or who asked)."""
    reason = getattr(exc, "reason", None) or getattr(exc, "code", None) or type(exc).__name__
    sample = getattr(exc, "sample", "")
    line = f"{event} {binding.get('adapter')}/{binding.get('model')} {reason}"
    print(f"{line} {sample!r}" if sample else line, flush=True)


def _sources(materials: list[Material], draft: Draft) -> list[ActivityDraftSource]:
    out = [
        ActivityDraftSource(
            kind=m.kind,
            index=m.index,
            name=m.name,
            url=m.url,
            ok=m.ok,
            note=m.note,
            chars=len(m.content) if m.ok and m.image is None else None,
        )
        for m in materials
    ]
    # The reports it says it used; when it names none, every report it was given informed it.
    used = [r for r in draft.reports if r.id in draft.cited] or draft.reports
    out += [
        ActivityDraftSource(
            kind="search", index=i, name=r.title, url=r.url, outlet=r.outlet, ok=True
        )
        for i, r in enumerate(used)
    ]
    return out


async def answer(
    prepared: dict[str, Any], texts: list[str], urls: list[str], files: list[UploadFile]
) -> ActivityDraftGenerated:
    """The whole request: read the materials, then write; AI_DRAFT_TIMEOUT past REQUEST_SECONDS."""
    budget = Budget(REQUEST_SECONDS)

    async def run() -> ActivityDraftGenerated:
        materials = await draft_materials.read_materials(texts, urls, files)
        return await write(prepared, materials, budget)

    try:
        return await asyncio.wait_for(run(), REQUEST_SECONDS)
    except TimeoutError:
        raise DomainError("AI_DRAFT_TIMEOUT", 504) from None


async def write(
    prepared: dict[str, Any], materials: list[Material], budget: Budget | None = None
) -> ActivityDraftGenerated:
    """Each connection in order until one writes a question; AI_DRAFT_FAILED when none does,
    AI_DRAFT_TIMEOUT when the time ran out first."""
    if not any(m.ok for m in materials):
        raise DomainError("AI_DRAFT_UNREADABLE", 422)
    budget = budget or Budget(REQUEST_SECONDS)
    bindings: list[dict[str, Any]] = prepared["bindings"]
    searchers = [b for b in bindings if supports_web_search(b)]
    for binding in bindings:
        # The writer searches first when it can, then the others in the teacher's order.
        ordered = sorted(searchers, key=lambda b: b is not binding)
        try:
            draft = await _Calls(prepared, binding, budget).write(materials, ordered)
        except OutOfTime:
            raise DomainError("AI_DRAFT_TIMEOUT", 504) from None
        except Exception as exc:  # noqa: BLE001 — any failure moves on to the next connection
            _log("ACTIVITY_DRAFT_FAILED", binding, exc)
            continue
        return ActivityDraftGenerated(
            title=draft.title.strip(),
            scenario=draft.scenario.strip(),
            sources=_sources(materials, draft),
            suggestion=draft.research_focus.strip() or None,
        )
    if budget.left() < MIN_CALL_SECONDS:
        raise DomainError("AI_DRAFT_TIMEOUT", 504)
    raise DomainError("AI_DRAFT_FAILED", 502)
