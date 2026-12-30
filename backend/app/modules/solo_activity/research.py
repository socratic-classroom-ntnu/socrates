"""查一查: a solo student looks things up beside the dialogue, in an open activity.

One search runs in three steps, like a tutor turn: Tx1 checks the student may search (enrolled,
the activity open, under SEARCH_LIMIT, a connection that can search) and prepares the request; the
provider is awaited outside any transaction, through the iron rules; Tx2 keeps the result.
Tx1 reserves a durable slot under a student row lock; pending slots expire after the request
deadline plus a minute for cleanup, so a crashed worker cannot consume quota permanently.

1. student_research_screen reads what the student typed. A request for the answer itself (what to
   think, which side is right) is not searched: the page sends the student back to the tutor.
   Nor is a question that has nothing to do with the scenario or its issue (off_topic: a game,
   a celebrity, another subject's homework); one in the scenario's own words never is (_on_scenario),
   and an extension of the issue the scenario does not mention is on topic. It otherwise picks
   the search terms, and shorter ones for when nothing is found.
2. The teacher's visible materials are matched against those words on the server (no AI), so the
   page can point at a passage of 老師的資料. Only the material's id is kept; the passage is found
   again on each read, and only while the material is still there and shown to students.
3. student_research searches the web with the provider's own search, on the first of the course's
   connections that can, then the next one when a search fails. The sources are the pages the
   provider cites, never links the model wrote. The same call writes the 重點卡 (a lead, up to
   three labelled points, a 想一想 question) and each cited page's title and excerpt in the
   student's language (research_digest); a page it did not translate is shown as cited.
   Whatever the answer says in another language than the student's (research_language: every
   kind of search) is translated once, with the pages left untranslated, by source_translation.

4. 專家怎麼說 (kind experts) searches the web with student_experts: who has spoken on this
   issue (philosophers for a philosophical question, otherwise people known for a view on it,
   then the field's experts or institutions), each on a page the provider returned. A person the
   answer names on no such page is dropped; no one left is "nothing found".

Only searches that found something count toward the limit; declines (own_thinking and off_topic)
and searches that found nothing are kept but not counted, failures are not kept. The limit is per
activity; in 我的練習 it is per topic (_counted_activities): starting a topic again, or deleting
its dialogue, does not give its searches back. 我的練習 searches on the 系統 AI, the owner of its
private course. The tutor never sees any of it, and neither does the teacher.

The same question asked again by the same account (_asked: direction, words, scenario, language and
the search it follows up) is answered with what was kept (_remembered): no AI, not counted, also
with the limit used up. Another account's searches are never used. Nothing found is searched again.
"""

from __future__ import annotations

import asyncio
import functools
import hashlib
import json
import re
import time
import unicodedata
from collections import Counter
from collections.abc import Awaitable, Callable, Iterable
from typing import Any, Literal, TypeVar
from urllib.parse import unquote

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.modules.ai_providers.service import (
    ProviderRefused,
    provider_generate,
    record_direct_call_audit,
    supports_web_search,
)
from app.modules.course_management import service as course_service
from app.modules.course_management.repositories import Activity, ActivityRevision, Course
from app.modules.identity_access.repositories import Account
from app.modules.llm_runtime.contracts import (
    ResearchScreen,
    SourceTranslation,
    TermRewrite,
    WebResearch,
)
from app.modules.llm_runtime.service import compile_program, guarded_generate
from app.modules.platform.errors import DomainError
from app.modules.platform.rate_limit import enforce_rate_limit
from app.modules.platform.storage import transaction
from app.modules.solo_activity import research_digest, research_language, service
from app.modules.solo_activity.contracts import SEARCH_LIMIT, SoloSearchBody
from app.modules.solo_activity.repositories import SoloSearch
from app.modules.solo_activity.tutor_chain import course_bindings

T = TypeVar("T")

SCREEN = "student_research_screen"
RESEARCH = "student_research"
EXPERTS = "student_experts"
TERMS = "student_terms"
TRANSLATION = "source_translation"
REWRITE = "term_rewrite"
# The whole search ends within REQUEST_SECONDS, under the proxy's 130 seconds
# (deploy/stage/nginx.conf.template); each call has its own cap inside it.
REQUEST_SECONDS = 120
SCREEN_SECONDS = 30
RESEARCH_SECONDS = 80
TRANSLATION_SECONDS = 20
# source_translation when it also has the answer's own texts to put in the student's language.
ANSWER_TRANSLATION_SECONDS = 30
# What was found is never lost to a slow rewrite or translation: each gets at most what is left
# before the last KEEP_SECONDS, and is skipped with under POLISH_MIN_SECONDS to run in.
KEEP_SECONDS = 5
POLISH_MIN_SECONDS = 3
OUTPUT_TOKENS = 4096
SEARCH_USES = 4
# Anthropic's web_search only, as in AI 出題: sources that do not refuse its crawler.
ANTHROPIC_DOMAINS = (
    "twreporter.org",
    "pts.org.tw",
    "cna.com.tw",
    "cw.com.tw",
    "theinitium.com",
    "cnn.com",
    "wikipedia.org",
    "plato.stanford.edu",
    "iep.utm.edu",
    # britannica.com is left out: since 2026-12 the tool refuses it (invalid_tool_input), and one
    # refused domain fails every search of the call.
)
SOURCES_SHOWN = 5
# The lists of a kept search whose results open on the site (found_page).
FoundList = Literal["experts", "sources"]
EXPERTS_SHOWN = 4
TERMS_SHOWN = 4
EXCERPT = 360
PREVIOUS_SUMMARY = 600
# Every search, whatever its outcome, per student per hour: declines and empty searches are free
# for the limit but not for the provider.
HOURLY = 30
# Found pages opened on the site, per student per hour: each one is fetched by the server.
PAGES_HOURLY = 60
# The outcomes that answer the same question again; one that found nothing may find something later.
REMEMBERED = ("results", "declined", "off_topic")


# ---- Tx1 ---------------------------------------------------------------------------------------


def _open_activity(
    db: Session, account: Account, activity_id: str, at: float
) -> tuple[Activity, ActivityRevision, Course]:
    activity, revision = service._published_activity(db, activity_id)
    course = db.get(Course, activity.course_id)
    service._enrollment(db, account, course, "ACTIVITY_NOT_FOUND")
    return activity, revision, course


def _counted_activities(activity: Activity, course: Course) -> Any:
    """The activities whose searches count toward this one's limit: itself; in 我的練習, every
    start of the same topic, deleted ones included (deleting a dialogue gives nothing back)."""
    if (
        course.practice_kind != course_service.PRACTICE_DIALOGUE
        or course.practice_account_id is None
        or not activity.bank_item_id
    ):
        return [activity.id]
    return select(Activity.id).where(
        Activity.course_id == course.id, Activity.bank_item_id == activity.bank_item_id
    )


def _used(
    db: Session, activity: Activity, course: Course, account_id: str, *, pending: bool = True
) -> int:
    """Counted searches; pending ones hold their slot (pending=False: only those kept, as the
    page lists them)."""
    query = (
        select(func.count())
        .select_from(SoloSearch)
        .where(
            SoloSearch.activity_id.in_(_counted_activities(activity, course)),
            SoloSearch.account_id == account_id,
            SoloSearch.counted.is_(True),
        )
    )
    if not pending:
        query = query.where(SoloSearch.outcome != "pending")
    return int(db.scalar(query) or 0)


def _searchers(db: Session, course: Course) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """(the course's connections, those that can search). 我的練習 whose 系統 AI was removed or
    whose key no longer decrypts has none."""
    bindings = course_bindings(db, course, service.ROLE)
    return bindings, [b for b in bindings if supports_web_search(b)]


def _can_search(db: Session, course: Course) -> bool:
    try:
        return bool(_searchers(db, course)[1])
    except DomainError:
        # A teacher's broken key: the search itself reports it.
        return False


def _scenario(db: Session, activity_id: str, account_id: str, revision: ActivityRevision) -> str:
    """The scenario the student is on now; the activity's first one before they start."""
    row = service._own_attempt(db, activity_id, account_id)
    if row is not None:
        state = service._state(row)
        if 0 <= state.scenario_index < len(state.progress):
            return str(state.progress[state.scenario_index].text)
    return str((revision.content or {}).get("scenario", ""))


def _remembered_in(activity: Activity, course: Course) -> Any:
    """The activities whose kept searches may answer this one: itself; in 我的練習, every start of
    the same topic; in 先試一次, the teacher's other trials (_asked tells the question). A deleted
    dialogue's are not brought back."""
    mine = course.practice_account_id is not None
    same_topic = Activity.bank_item_id == activity.bank_item_id
    if course.practice_kind == course_service.PRACTICE_DIALOGUE and mine and activity.bank_item_id:
        others = [same_topic]
    elif course.practice_kind == course_service.PRACTICE_TRIAL and mine:
        others = []
    else:
        return [activity.id]
    return select(Activity.id).where(
        Activity.course_id == course.id, Activity.deleted.is_(False), *others
    )


def _origin(row: SoloSearch) -> str:
    """The search a copy was made from; its own id otherwise."""
    return str((row.result or {}).get("origin") or row.id)


def _asked(body: SoloSearchBody, before: SoloSearch | None, *read: str) -> str:
    """What makes two searches the same question: the direction, the words (spacing, width and case
    aside), the search followed up, and what the student ``read`` then (title, scenario, language).
    Kept in result["asked"]; searches kept before it have none and are never used again."""
    words = " ".join(unicodedata.normalize("NFKC", body.query).casefold().split())
    parts = [body.kind, words, _origin(before) if before is not None else "", *read]
    return hashlib.sha256(json.dumps(parts, ensure_ascii=False).encode()).hexdigest()


def _remembered(
    db: Session, account: Account, activity: Activity, course: Course, asked: str
) -> SoloSearch | None:
    """This account's own kept search of the same question, this activity's before another's."""
    rows = db.scalars(
        select(SoloSearch)
        .where(
            SoloSearch.activity_id.in_(_remembered_in(activity, course)),
            SoloSearch.account_id == account.id,
            SoloSearch.outcome.in_(REMEMBERED),
        )
        .order_by((SoloSearch.activity_id == activity.id).desc(), SoloSearch.created_at.desc())
    )
    return next((row for row in rows if (row.result or {}).get("asked") == asked), None)


def _again(
    db: Session, kept: SoloSearch, activity: Activity, query: str, locale: str, at: float
) -> dict[str, Any]:
    """A kept search as the answer: itself in its own activity, a copy (not counted) in another.
    老師的資料 is matched again, against what this activity shows now."""
    materials = _visible_materials(db, activity.id)
    matched = None
    if kept.outcome == "results":
        terms = kept.result.get("search_terms", "")
        matched = match_material(list(materials.values()), terms, query)
    material = {"material_id": matched["material_id"]} if matched else None
    if kept.activity_id == activity.id:
        if material is not None:
            kept.result = {**kept.result, "material": material}
        return view(kept, locale, materials)
    copy = SoloSearch(
        activity_id=activity.id,
        account_id=kept.account_id,
        kind=kept.kind,
        query=query,
        outcome=kept.outcome,
        counted=False,
        result={**kept.result, "material": material, "origin": _origin(kept)},
        created_at=at,
    )
    db.add(copy)
    db.flush()
    return view(copy, locale, materials)


def prepare(
    db: Session, account: Account, activity_id: str, body: SoloSearchBody, at: float
) -> dict[str, Any]:
    activity, revision, course = _open_activity(db, account, activity_id, at)
    if service._ended(activity, at):
        raise DomainError("ACTIVITY_ENDED", 409)
    if service._status(activity, at) != "open":
        raise DomainError("ACTIVITY_NOT_OPEN", 409)
    before: SoloSearch | None = None
    if body.after is not None:
        before = db.get(SoloSearch, body.after)
        if (
            before is None
            or before.activity_id != activity.id
            or before.account_id != account.id
            or before.outcome != "results"
        ):
            raise DomainError("SOLO_SEARCH_NOT_FOUND", 404)
    locale = service._student_locale(account)
    scenario = _scenario(db, activity.id, account.id, revision)
    # As the student reads it, like the scenario beside it.
    title = course_service.translated(
        db,
        course_service.TRANSLATION_ACTIVITY,
        activity.id,
        "title",
        activity.title,
        account.locale,
    )
    asked = _asked(body, before, title, scenario, locale)
    # Serialize reservations across tabs/processes; no lock spans the provider call.
    db.scalar(select(Account).where(Account.id == account.id).with_for_update())
    # Stale slots are reclaimed over the same activities the limit counts: in 我的練習 a slot left
    # by an earlier start of the topic (deleted or finished since) would otherwise hold forever.
    db.execute(
        delete(SoloSearch).where(
            SoloSearch.activity_id.in_(_counted_activities(activity, course)),
            SoloSearch.account_id == account.id,
            SoloSearch.outcome == "pending",
            SoloSearch.created_at < at - REQUEST_SECONDS - 60,
        )
    )
    kept = _remembered(db, account, activity, course, asked)
    if kept is not None:
        return {"kept": _again(db, kept, activity, body.query, locale, at)}
    if _used(db, activity, course, account.id) >= SEARCH_LIMIT:
        raise DomainError("SOLO_SEARCH_LIMIT", 429)
    enforce_rate_limit(db, f"solo-search:{account.id}", HOURLY, 3600, error_code="RATE_LIMITED")
    bindings, searchers = _searchers(db, course)
    if not searchers:
        raise DomainError("SOLO_SEARCH_UNAVAILABLE", 424)
    previous: dict[str, str] | None = None
    if before is not None:
        previous = {
            "query": before.result.get("search_terms", ""),
            "summary": before.result.get("summary", "")[:PREVIOUS_SUMMARY],
        }
    context: dict[str, Any] = {
        # A teacher key (llm_runtime's TEACHER_KEYS): never screened as student input.
        "scenario": scenario,
        "student_query": body.query,
        "search_kind": body.kind,
        "output_locale": locale,
    }
    if previous is not None:
        context["previous"] = previous
    reservation = SoloSearch(
        activity_id=activity.id,
        account_id=account.id,
        kind=body.kind,
        query=body.query,
        outcome="pending",
        counted=True,
        result={},
        created_at=at,
    )
    db.add(reservation)
    db.flush()
    return {
        "reservation_id": reservation.id,
        "locale": locale,
        "asked": asked,
        "account_id": account.id,
        "activity_id": activity.id,
        "kind": body.kind,
        "query": body.query,
        "title": title,
        # The course's connections, in order: any of them screens; only searchers search.
        "bindings": bindings,
        "searchers": searchers,
        "context": context,
        "materials": course_service.visible_material_texts(db, activity.id),
    }


# ---- the provider ----------------------------------------------------------------------------


async def _call(
    prepared: dict[str, Any],
    binding: dict[str, Any],
    kind: str,
    context: dict[str, Any],
    seconds: float,
    **options: Any,
) -> dict[str, Any]:
    with transaction() as db:
        messages, schema, _ = compile_program(db, kind, context)

    async def no_delta(_: str) -> None:
        return None

    endpoint = {
        SCREEN: "solo.search_screen",
        EXPERTS: "solo.search_experts",
        TERMS: "solo.search_terms",
        TRANSLATION: "solo.search_translation",
        REWRITE: "solo.search_term_rewrite",
    }.get(kind, "solo.search")
    started = time.monotonic()
    try:
        result, audit = await asyncio.wait_for(
            guarded_generate(
                binding,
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
        _audit(prepared, binding, endpoint, started, None, str(reason))
        raise
    _audit(prepared, binding, endpoint, started, audit, None)
    return dict(result)


def _audit(
    prepared: dict[str, Any],
    binding: dict[str, Any],
    endpoint: str,
    started: float,
    audit: dict[str, Any] | None,
    reason: str | None,
) -> None:
    record_direct_call_audit(
        actor_id=prepared["account_id"],
        endpoint=endpoint,
        role=service.ROLE,
        binding=binding,
        state="FAILED" if reason else "READY",
        audit=audit,
        reason_code=reason,
        latency_ms=round((time.monotonic() - started) * 1000),
    )


def _left(prepared: dict[str, Any]) -> float:
    """Seconds until this search must be done (REQUEST_SECONDS after it started)."""
    now = time.monotonic()
    return float(prepared.get("deadline", now + REQUEST_SECONDS)) - now


def _polish_seconds(prepared: dict[str, Any], most: float = TRANSLATION_SECONDS) -> float | None:
    """How long a rewrite or translation of what was found may run now; None: not at all."""
    seconds = min(most, _left(prepared) - KEEP_SECONDS)
    return seconds if seconds >= POLISH_MIN_SECONDS else None


async def _screen(prepared: dict[str, Any]) -> ResearchScreen:
    refused = False
    for binding in prepared["bindings"]:
        try:
            raw = await _call(prepared, binding, SCREEN, prepared["context"], SCREEN_SECONDS)
            return ResearchScreen.model_validate(raw)
        except ProviderRefused:
            refused = True
        except Exception:  # noqa: BLE001 — a failed call moves on to the next connection
            continue
    raise _failure(refused)


def _failure(refused: bool) -> DomainError:
    """No connection gave a result. A declined question is not an outage: the student is told to
    ask another way. Either way nothing is kept or counted."""
    if refused:
        return DomainError("SOLO_SEARCH_REFUSED", 422)
    return DomainError("SOLO_SEARCH_FAILED", 502)


def _excerpt(text: str, limit: int = EXCERPT) -> str:
    text = " ".join(text.split())
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def _page_text(
    pages: list[research_digest.PageText], *urls: str
) -> research_digest.PageText | None:
    """The model's text for a cited page: matched by the page (host prefix, tracking parameters
    and the provider's redirect aside), never by position."""
    keys = {_page_key(url) for url in urls if url}
    for page in pages:
        if _page_key(page.url) in keys:
            return page
    return None


_SITE_SUFFIX = re.compile(r"\s+[-–—|｜]\s+.*$")


def _title_key(title: str) -> str:
    """A page title without its site name, in one script and case: 「义务伦理学 - 维基百科」 and
    「義務倫理學」 are one title."""
    core = _SITE_SUFFIX.sub("", research_digest.plain(title)).strip()
    return re.sub(r"\s+", "", research_digest.in_script(core, "zh-Hant")).casefold()


def _site_of(url: str) -> str:
    """The site a link is on, www./m. aside: 「研究報告」 on Alpha and on Beta are two pages."""
    return _page_key(url).split("/", 1)[0]


def _titled(
    pages: list[research_digest.PageText], title: str, url: str, rivals: int
) -> research_digest.PageText | None:
    """The model's text for a returned page it gave under a mistyped link: the one page on the
    same site whose title is that page's own title. Only a sure match: a short title, a site the
    model wrote wrong too, two such pages, or ``rivals`` (returned pages of that site and title)
    above one, matches nothing; the card then shows no excerpt rather than another page's."""
    key = _title_key(title)
    if len(key) < 2 or rivals != 1:
        return None
    site = _site_of(url)
    found = [page for page in pages if _title_key(page.title) == key and _site_of(page.url) == site]
    return found[0] if len(found) == 1 else None


# Wikipedia serves one article under its script variants (/zh-tw/, /zh-hant/, /wiki/ …).
_WIKI_VARIANT = re.compile(r"(wikipedia\.org)/(?:wiki|zh(?:-[a-z]+)?)/")


def _page_key(url: str) -> str:
    # The model may write a link percent-decoded (中文 paths), in another case, or under another
    # of the article's script variants.
    key = unquote(course_service.same_page_key(url)).casefold()
    return _WIKI_VARIANT.sub(r"\1/wiki/", key)


def _page_title(title: str, url: str, locale: str) -> str:
    """A page's own title; its outlet's name when it has none, or only that name in any language."""
    named = not title or title in course_service.outlet_names(url)
    return course_service.outlet(url, locale) if named else title


async def _sources(
    found: WebResearch,
    pages: list[research_digest.PageText],
    locale: str,
    limit: int | None = SOURCES_SHOWN,
) -> list[dict[str, Any]]:
    """The cited pages, shown in the student's language when the model translated them in the same
    call; as cited (without markdown) otherwise. translated_from names the page's own language."""
    urls = await course_service.original_urls([source.url for source in found.sources])
    returned = {_page_key(u) for u in (*urls, *(source.url for source in found.sources)) if u}
    # The model's text for a page under a link that is none of the returned pages (it mistyped
    # it): only reachable by that page's title, and only once.
    stray = [page for page in pages if _page_key(page.url) not in returned]
    # Returned pages by site and title: two of them cannot be told apart by their title.
    titled_here = Counter(
        (_site_of(url), _title_key(source.title))
        for source, url in zip(found.sources, urls, strict=True)
        if url.startswith(("https://", "http://"))
    )
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for source, url in zip(found.sources, urls, strict=True):
        if not url.startswith(("https://", "http://")):
            continue
        # One article under its script variants (/wiki/, /zh-hans/ …) is one source.
        key = _page_key(url)
        if key in seen:
            continue
        seen.add(key)
        name = course_service.outlet(url, locale)
        title = _page_title(research_digest.plain(source.title), url, locale)
        excerpt = _excerpt(research_digest.plain(source.quote))
        translated_from: str | None = None
        page = _page_text(pages, url, source.url)
        if page is None:
            rivals = titled_here[(_site_of(url), _title_key(source.title))]
            page = _titled(stray, source.title, url, rivals)
            if page is not None:
                stray.remove(page)
        if not excerpt and page is not None and page.excerpt:
            # A page the service returned without a cited passage (a JSON answer is not cited):
            # the excerpt the model took from it.
            excerpt = _excerpt(page.excerpt)
        if page is not None and not research_digest.same_language(page.language, locale):
            # Only text that reads in the student's language counts as translated: a model that
            # copied the page's own title marks nothing (source_translation may still put it in).
            parts = [text for text in (page.title, page.excerpt) if text]
            if page.title and all(research_digest.reads_as(text, locale) for text in parts):
                title = page.title
                excerpt = _excerpt(page.excerpt) if page.excerpt else excerpt
                translated_from = page.language
        out.append(
            {
                "url": url,
                "title": title,
                "outlet": name,
                "excerpt": excerpt,
                "translated_from": translated_from,
            }
        )
    return out[:limit]


async def _search_with(
    prepared: dict[str, Any],
    program: str,
    terms: str,
    take: Callable[[WebResearch], Awaitable[T | None]],
    **extra: Any,
) -> T | None:
    """The first search ``take`` finds something in; None when every search ran and found
    nothing. SOLO_SEARCH_FAILED when none of them ran."""
    context = {**prepared["context"], "search_query": terms, **extra}
    context.pop("student_query", None)
    ran = refused = False
    for binding in prepared["searchers"]:
        search: dict[str, Any] = {"max_uses": SEARCH_USES}
        if binding.get("adapter") == "anthropic":
            search["allowed_domains"] = list(ANTHROPIC_DOMAINS)
        try:
            raw = await _call(
                prepared, binding, program, context, RESEARCH_SECONDS, web_search=search
            )
            found = WebResearch.model_validate(raw)
        except ProviderRefused:
            refused = True
            continue
        except Exception:  # noqa: BLE001 — a failed search moves on to the next connection
            continue
        ran = True
        taken = await take(found)
        if taken is not None:
            return taken
    if not ran:
        raise _failure(refused)
    return None


async def _research(
    prepared: dict[str, Any], terms: str
) -> tuple[str, dict[str, Any] | None, list[dict[str, Any]]]:
    """The first search with sources: (summary, digest, sources); ("", None, []) when every
    search ran and found none."""

    async def take(
        found: WebResearch,
    ) -> tuple[str, dict[str, Any] | None, list[dict[str, Any]]] | None:
        summary, digest, pages = research_digest.read(found.text)
        sources = await _sources(found, pages, prepared["locale"])
        if not sources:
            return None
        texts = research_language.card_texts(summary, digest)
        sources, texts = await _translated(prepared, sources, texts)
        return *research_language.card(texts, digest, prepared["locale"]), sources

    return await _search_with(prepared, RESEARCH, terms, take) or ("", None, [])


async def _returned_pages(found: WebResearch) -> dict[str, tuple[str, str]]:
    """The pages the search service returned, by page key (as cited and as resolved): each the
    resolved link and its title."""
    resolved = await course_service.original_urls([source.url for source in found.sources])
    pages: dict[str, tuple[str, str]] = {}
    for source, url in zip(found.sources, resolved, strict=True):
        if not url.startswith(("https://", "http://")):
            continue
        for key in (_page_key(url), _page_key(source.url)):
            pages.setdefault(key, (url, research_digest.plain(source.title)))
    return pages


async def _glossary(
    prepared: dict[str, Any], found: WebResearch
) -> tuple[list[dict[str, str]], list[dict[str, Any]]] | None:
    """名詞解釋: the terms whose meaning rests on a page the search returned, and those pages;
    None when no term is left (nothing made up to fill the list). A term whose page the search
    did not return is looked up once more on its own (_refill); only what that search returned
    can stand for it."""
    named = research_digest.terms(found.text)
    pages = await _returned_pages(found)
    slots: list[dict[str, str] | research_digest.Term] = []
    seen: list[str] = []
    for term in named:
        # 「功利主義」 and 「功利主義（效益主義）」 are one term.
        if any(_same_term(term.term, earlier) for earlier in seen):
            continue
        seen.append(term.term)
        page = pages.get(_page_key(term.url))
        slots.append(
            term if page is None else {"term": term.term, "meaning": term.meaning, "url": page[0]}
        )
    slots = slots[:TERMS_SHOWN]
    missed = [slot for slot in slots if isinstance(slot, research_digest.Term)]
    refilled = await asyncio.gather(*(_refill(prepared, term) for term in missed))
    by_term = {term.term: got for term, got in zip(missed, refilled, strict=True) if got}
    glossary: list[dict[str, str]] = []
    for slot in slots:
        if isinstance(slot, dict):
            glossary.append(slot)
        elif slot.term in by_term:
            glossary.append(by_term[slot.term][0])
    glossary = await _within_limit(prepared, glossary)
    if not glossary:
        return None
    _, _, texts = research_digest.read(found.text)
    sources = await _sources(found, texts, prepared["locale"])
    shown = {_page_key(source["url"]): index for index, source in enumerate(sources)}
    for _, source in by_term.values():
        key = _page_key(source["url"])
        if key not in shown:
            shown[key] = len(sources)
            sources.append(source)
        elif not sources[shown[key]]["excerpt"] and source["excerpt"]:
            # The first search returned the page without the model's text for it; the term's own
            # search came back with it.
            sources[shown[key]] = source
    fields = ("term", "meaning")
    sources, said = await _translated(
        prepared, sources, research_language.row_texts(glossary, *fields)
    )
    return research_language.rows(glossary, said, *fields), sources


# A term's own search starts only with this much of REQUEST_SECONDS left after it: room for
# the two term_rewrite tries and source_translation that follow.
REFILL_MIN_SECONDS = 15
REFILL_RESERVE_SECONDS = 3 * TRANSLATION_SECONDS


async def _refill(
    prepared: dict[str, Any], term: research_digest.Term
) -> tuple[dict[str, str], dict[str, Any]] | None:
    """One more search for a term whose page the first search did not return: the term and the
    activity's topic, on the first connection whose search runs (a failed call moves on; a search
    that ran is the one try). (glossary item, its source) when the answer explains that term on a
    page this search returned; None otherwise. Not counted: it is part of the student's one
    search."""
    topic = prepared.get("title", "")
    context = {
        **prepared["context"],
        "search_query": f"{term.term} {topic}".strip(),
        "student_words": "",
        "only_term": term.term,
    }
    context.pop("student_query", None)
    for binding in prepared["searchers"]:
        # Read again for each connection: a first one that timed out used up some of it.
        seconds = min(RESEARCH_SECONDS, _left(prepared) - REFILL_RESERVE_SECONDS)
        if seconds < REFILL_MIN_SECONDS:
            return None
        search: dict[str, Any] = {"max_uses": SEARCH_USES}
        if binding.get("adapter") == "anthropic":
            search["allowed_domains"] = list(ANTHROPIC_DOMAINS)
        try:
            raw = await _call(prepared, binding, TERMS, context, seconds, web_search=search)
            found = WebResearch.model_validate(raw)
        except Exception:  # noqa: BLE001 — a failed search moves on to the next connection
            continue
        pages = await _returned_pages(found)
        for said in research_digest.terms(found.text):
            page = pages.get(_page_key(said.url))
            if page is None or not _same_term(said.term, term.term):
                continue
            _, _, texts = research_digest.read(found.text)
            key = _page_key(page[0])
            source = next(
                (
                    s
                    for s in await _sources(found, texts, prepared["locale"], limit=None)
                    if _page_key(s["url"]) == key
                ),
                None,
            )
            if source is None:
                return None
            return {"term": term.term, "meaning": said.meaning, "url": page[0]}, source
        return None
    return None


_ALIAS = re.compile(r"[（(]([^）)]*)[）)]")


def _same_term(said: str, wanted: str) -> bool:
    """Whether a refill's term is the one asked for: 「義務論」 and 「義務倫理學（義務論）」 are."""

    def names(term: str) -> set[str]:
        inner = _ALIAS.findall(term)
        outer = _ALIAS.sub("", term)
        return {re.sub(r"\s+", "", name).casefold() for name in (outer, *inner) if name.strip()}

    return bool(names(said) & names(wanted))


async def _within_limit(
    prepared: dict[str, Any], glossary: list[dict[str, str]]
) -> list[dict[str, str]]:
    """Every meaning said plainly and within the hard limit (research_digest.MEANING_CHARS):
    term_rewrite says each one again in spoken words (the search's answer tends to copy the
    encyclopedia). A rewrite still over the limit is asked once more, shorter and plainer, with
    the too-long try passed as previous. Still over after that, the meaning keeps its last whole
    sentence that fits (second try, first try, then the search's own words), and a term with no
    such sentence is left out. A try in the student's language goes before any that is not."""
    tries: list[list[str]] = [[item["meaning"]] for item in glossary]
    first = await _rewrite(prepared, glossary, range(len(glossary)), {})
    if first is not None:
        for index, meaning in first.items():
            tries[index].append(meaning)
        again = [i for i, said in enumerate(tries) if not research_digest.meaning_fits(said[-1])]
        if again:
            previous = {i: tries[i][-1] for i in again}
            for index, meaning in (
                await _rewrite(prepared, glossary, again, previous) or {}
            ).items():
                tries[index].append(meaning)
    kept: list[dict[str, str]] = []
    for item, said in zip(glossary, tries, strict=True):
        readable = [m for m in said if research_language.written_in(m, prepared["locale"])]
        shown = _fitting(readable) or _fitting(said)
        if shown:
            kept.append({**item, "meaning": shown})
    return kept


def _fitting(said: list[str]) -> str | None:
    """The last try within the limit, else the last with a whole sentence that is."""
    whole = next((m for m in reversed(said) if research_digest.meaning_fits(m)), None)
    if whole is not None:
        return whole
    return next((c for m in reversed(said) if (c := research_digest.clipped_meaning(m))), None)


async def _rewrite(
    prepared: dict[str, Any],
    glossary: list[dict[str, str]],
    indices: Iterable[int],
    previous: dict[int, str],
) -> dict[int, str] | None:
    """One term_rewrite call on the first connection that answers: index -> the meaning said
    again (plain text, not yet held to the limit). previous carries a try that ran over the limit,
    so the model is told to go shorter. None when no connection answered in the time left."""
    wanted = list(indices)
    if not wanted:
        return {}
    terms: list[dict[str, Any]] = []
    for i in wanted:
        entry: dict[str, Any] = {
            "index": i,
            "term": glossary[i]["term"],
            "meaning": glossary[i]["meaning"],
        }
        if i in previous:
            entry["previous"] = previous[i]
        terms.append(entry)
    context = {"terms": terms, "output_locale": prepared["locale"]}
    for binding in prepared["bindings"]:
        seconds = _polish_seconds(prepared)
        if seconds is None:
            break
        try:
            raw = await _call(prepared, binding, REWRITE, context, seconds)
            rewritten = TermRewrite.model_validate(raw)
        except Exception:  # noqa: BLE001 — a failed call moves on to the next connection
            continue
        said: dict[int, str] = {}
        for item in rewritten.terms:
            meaning = research_digest.plain(item.meaning)
            if item.index in wanted and meaning:
                said[item.index] = meaning
        return said
    return None


async def _translated(
    prepared: dict[str, Any], sources: list[dict[str, Any]], texts: research_language.Texts
) -> tuple[list[dict[str, Any]], research_language.Texts]:
    """The sources, and the texts the AI wrote itself (research_language), still in another
    language, put in the student's by one source_translation call on the first connection that
    answers in the time left; no call when there are none. A source that does not come back in
    the student's language is shown as cited, without 譯自: never marked translated when it is
    not; a text that does not stays as the search wrote it."""
    locale = prepared["locale"]
    texts = {key: research_language.own_script(text, locale) for key, text in texts.items()}
    wrong = research_language.foreign(texts, locale)
    foreign = [
        index
        for index, source in enumerate(sources)
        if source.get("translated_from") is None
        and not research_digest.reads_as(f"{source['title']} {source['excerpt']}", locale)
    ]
    if not foreign and not wrong:
        return sources, texts
    context = {
        "pages": [
            {"index": index, "title": sources[index]["title"], "excerpt": sources[index]["excerpt"]}
            for index in foreign
        ],
        "texts": [{"id": key, "text": text} for key, text in wrong.items()],
        "output_locale": locale,
    }
    most = ANSWER_TRANSLATION_SECONDS if wrong else TRANSLATION_SECONDS
    for binding in prepared["bindings"]:
        seconds = _polish_seconds(prepared, most)
        if seconds is None:
            break
        try:
            raw = await _call(prepared, binding, TRANSLATION, context, seconds)
            translated = SourceTranslation.model_validate(raw)
        except Exception:  # noqa: BLE001 — a failed call moves on to the next connection
            continue
        out = [dict(source) for source in sources]
        for page in translated.pages:
            if page.index not in foreign:
                continue
            title = research_digest.plain(page.title)
            excerpt = research_digest.plain(page.excerpt)
            language = research_digest.language(page.language)
            had_excerpt = bool(out[page.index]["excerpt"])
            if (
                title
                and research_digest.reads_as(title, locale)
                and (not had_excerpt or (excerpt and research_digest.reads_as(excerpt, locale)))
                and language
                and not research_digest.same_language(language, locale)
            ):
                out[page.index]["title"] = title
                if had_excerpt:
                    out[page.index]["excerpt"] = _excerpt(excerpt)
                out[page.index]["translated_from"] = language
        said = {item.id: item.text for item in translated.texts}
        return out, research_language.adopt(texts, wrong, said, locale)
    return sources, texts


async def _experts(prepared: dict[str, Any], found: WebResearch) -> list[dict[str, Any]] | None:
    """The cards of 專家怎麼說 in the student's language; the pages keep their own titles."""
    cards = await _expert_cards(found, prepared["locale"])
    if cards is None:
        return None
    fields = ("name", "identity", "view")
    _, texts = await _translated(prepared, [], research_language.row_texts(cards, *fields))
    return research_language.rows(cards, texts, *fields)


async def _expert_cards(found: WebResearch, locale: str) -> list[dict[str, Any]] | None:
    """專家怎麼說's cards: each person the answer names, on a page the search service returned
    (matched by the page, never by position). A person on no such page is not shown; None when
    no one is left, so the next connection is tried and nothing is made up to fill the space."""
    named = research_digest.experts(found.text)
    if not named:
        return None
    pages = await _returned_pages(found)
    cards: list[dict[str, Any]] = []
    seen: set[str] = set()
    for expert in named:
        page = pages.get(_page_key(expert.url))
        if page is None or expert.name.casefold() in seen:
            continue
        seen.add(expert.name.casefold())
        url, title = page
        cards.append(
            {
                "name": expert.name,
                "identity": expert.identity,
                "view": expert.view,
                "url": url,
                "outlet": course_service.outlet(url, locale),
                "title": _page_title(title, url, locale),
            }
        )
    return cards[:EXPERTS_SHOWN] or None


# ---- the teacher's materials (no AI) -------------------------------------------------------

_CJK = re.compile(r"[㐀-鿿豈-﫿]+")
_WORD = re.compile(r"[a-z0-9]{3,}")
_CHUNK = 320
_STOP = frozenset({"the", "and", "for", "what", "with", "什麼", "怎麼", "為什", "是什", "一個"})


def _words(text: str) -> set[str]:
    text = unicodedata.normalize("NFKC", text).lower()
    found = set(_WORD.findall(text))
    for run in _CJK.findall(text):
        found |= {run[i : i + 2] for i in range(len(run) - 1)}
    return found - _STOP


def _chunks(text: str) -> list[str]:
    """Passages of about _CHUNK characters, made of whole lines."""
    out: list[str] = []
    current = ""
    for line in text.splitlines():
        line = line.strip()
        if not line:
            if current:
                out.append(current)
                current = ""
            continue
        current = f"{current} {line}".strip() if current else line
        if len(current) >= _CHUNK:
            out.append(current)
            current = ""
    if current:
        out.append(current)
    return out


def match_material(materials: list[dict[str, str]], *texts: str) -> dict[str, str] | None:
    """The passage of the teacher's visible materials sharing the most of the search's words:
    at least two of them and half of all. None when none does."""
    want = set().union(*(_words(t) for t in texts if t))
    if len(want) < 2:
        return None
    best: tuple[float, dict[str, str], str] | None = None
    for material in materials:
        for passage in _chunks(material["text"]):
            shared = _words(passage) & want
            score = len(shared) / len(want)
            if len(shared) >= 2 and score >= 0.5 and (best is None or score > best[0]):
                best = (score, material, passage)
    if best is None:
        return None
    _, material, passage = best
    return {"material_id": material["id"], "title": material["title"], "excerpt": _excerpt(passage)}


# ---- the whole search ---------------------------------------------------------------------


# Two-character words any question shares with any scenario: they say nothing about the topic, so
# 「可以查一下電車遊戲攻略嗎」 shares only 電車 with a scenario that also says 可以.
_FUNCTION = frozenset(
    {
        "可以",
        "這個",
        "那個",
        "這些",
        "那些",
        "什麼",
        "怎麼",
        "怎樣",
        "一下",
        "我們",
        "你們",
        "他們",
        "她們",
        "自己",
        "大家",
        "一個",
        "一些",
        "一樣",
        "這樣",
        "那樣",
        "如果",
        "因為",
        "所以",
        "但是",
        "還是",
        "或是",
        "就是",
        "不是",
        "是不",
        "是否",
        "有沒",
        "沒有",
        "應該",
        "會不",
        "能不",
        "可不",
        "現在",
        "時候",
        "知道",
        "覺得",
        "認為",
        "為什",
        "是什",
        "請問",
        "告訴",
        "幫我",
        "給我",
        "我的",
        "你的",
        "他的",
        "的人",
        "的話",
        "問題",
        "情境",
        "這一",
        "那一",
        "一題",
        "這題",
    }
)


def _content_words(text: str) -> set[str]:
    """_words with the function words cut out first, so no pair spans one (「我們這個」 gives
    neither 我們 nor 們這)."""
    text = unicodedata.normalize("NFKC", text)
    for word in _FUNCTION:
        text = text.replace(word, " ")
    return _words(text)


def _on_scenario(prepared: dict[str, Any]) -> bool:
    """Whether the student's words share at least two words with content with the scenario (or
    the activity title), as match_material splits them, function words aside: such a question is
    about this scenario, whatever the screen said. A question on the issue in other words is left
    to the screen."""
    scenario = _content_words(
        f"{prepared.get('title', '')} {prepared['context'].get('scenario', '')}"
    )
    return len(_content_words(prepared["query"]) & scenario) >= 2


def _asks_in_words(prepared: dict[str, Any]) -> bool:
    """Only words the student typed can ask for the answer. A suggested direction picked alone
    (相關新聞, 反方怎麼說, 名詞解釋, 專家怎麼說) is looking things up, whatever the screen
    said: a model that reads the scenario's own question as the student's is wrong, not careful."""
    return bool(prepared["query"].strip())


async def run(prepared: dict[str, Any], at_end: Callable[[], float]) -> dict[str, Any]:
    """The search, then Tx2 keeps it. ``at_end`` is the clock read when keeping it.
    SOLO_SEARCH_FAILED past REQUEST_SECONDS: the proxy in front gives up at 130 seconds.
    A question already answered (prepare's kept) is returned as it is."""
    if "kept" in prepared:
        return dict(prepared["kept"])
    try:
        try:
            prepared["deadline"] = time.monotonic() + REQUEST_SECONDS
            outcome, result = await asyncio.wait_for(_look_up(prepared), REQUEST_SECONDS)
        except TimeoutError:
            raise DomainError("SOLO_SEARCH_FAILED", 502) from None
        return _keep(prepared, outcome, result, at=at_end())
    finally:
        # Includes provider failure, timeout and cancellation. Completed results survive.
        with transaction() as db:
            db.execute(
                delete(SoloSearch).where(
                    SoloSearch.id == prepared["reservation_id"], SoloSearch.outcome == "pending"
                )
            )


def _result(**found: Any) -> dict[str, Any]:
    return {
        "search_terms": "",
        "summary": "",
        "digest": None,
        "sources": [],
        "material": None,
        "suggestions": [],
        "experts": [],
        "glossary": [],
        **found,
    }


async def _look_up(prepared: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    screened = await _screen(prepared)
    suggestions = [s.strip() for s in screened.suggestions if s.strip()][:3]
    if screened.off_topic and _asks_in_words(prepared) and not _on_scenario(prepared):
        return "off_topic", _result()
    if screened.own_thinking and _asks_in_words(prepared):
        return "declined", _result()
    # An empty screen and an empty box (a 相關新聞 chip pressed alone): the activity's title.
    terms = screened.query.strip() or prepared["query"].strip() or prepared.get("title", "")
    # Kept as the material's id only: the passage is found again on every read (_material_view),
    # so a material the teacher removes or hides takes its words with it.
    matched = match_material(prepared["materials"], terms, prepared["query"])
    material = {"material_id": matched["material_id"]} if matched else None
    if prepared["kind"] == "terms":

        async def take(
            found: WebResearch,
        ) -> tuple[list[dict[str, str]], list[dict[str, Any]]] | None:
            return await _glossary(prepared, found)

        got = await _search_with(
            prepared, TERMS, terms, take, student_words=prepared["query"].strip()
        )
        glossary, sources = got or ([], [])
        return ("results" if glossary else "empty"), _result(
            search_terms=terms,
            glossary=glossary,
            sources=sources,
            material=material,
            suggestions=suggestions,
        )
    if prepared["kind"] == "experts":
        take_experts = functools.partial(_experts, prepared)
        cards = await _search_with(prepared, EXPERTS, terms, take_experts) or []
        return ("results" if cards else "empty"), _result(
            search_terms=terms, experts=cards, material=material, suggestions=suggestions
        )
    summary, digest, sources = await _research(prepared, terms)
    return ("results" if sources else "empty"), _result(
        search_terms=terms,
        summary=summary,
        digest=digest,
        sources=sources,
        material=material,
        suggestions=suggestions,
    )


def _keep(
    prepared: dict[str, Any], outcome: str, result: dict[str, Any], *, at: float
) -> dict[str, Any]:
    with transaction() as db:
        account = db.get(Account, prepared["account_id"])
        # Deleted meanwhile: a missing activity, as on every other read; nothing is kept.
        activity, _ = service._published_activity(db, prepared["activity_id"])
        course = course_service.live_course(db, activity.course_id, "use")
        if course is None:  # deleted while this waited for the lock
            raise DomainError("ACTIVITY_NOT_FOUND", 404)
        # Removed from the course meanwhile: nothing is kept.
        service._enrollment(db, account, course, "ACTIVITY_NOT_FOUND", lock=True)
        row = db.get(SoloSearch, prepared["reservation_id"])
        if row is None or row.outcome != "pending":
            raise DomainError("SOLO_SEARCH_FAILED", 502)
        row.outcome = outcome
        row.counted = outcome == "results"
        row.result = {**result, "asked": prepared["asked"]}
        row.created_at = at
        db.flush()
        shown = view(row, prepared["locale"], _visible_materials(db, activity.id))
        if service._ended(activity, at):
            # Sent while open, back after the end: kept and counted, but 老師的資料 went with the
            # end, so this answer points at it no more than the list (searches) does.
            shown["material"] = None
        return shown


# ---- reading -----------------------------------------------------------------------------


def _visible_materials(db: Session, activity_id: str) -> dict[str, dict[str, str]]:
    """The activity's materials a student may see now, by id."""
    return {m["id"]: m for m in course_service.visible_material_texts(db, activity_id)}


def _material_view(row: SoloSearch, materials: dict[str, dict[str, str]]) -> dict[str, str] | None:
    """The passage of 老師的資料 this search matched, found again in the material as it is now:
    none once the teacher removed it or no longer shows it to students. Only the id is read from
    what was kept; searches kept before carry the passage itself, and those words are not shown."""
    result = row.result or {}
    kept = result.get("material")
    material = materials.get(kept.get("material_id", "")) if isinstance(kept, dict) else None
    if material is None:
        return None
    return match_material([material], result.get("search_terms", ""), row.query)


def _named(page: dict[str, Any], locale: str) -> dict[str, str]:
    """A kept page's outlet and title for whoever reads it now: the outlet is named again from
    the link, whatever language it was kept in."""
    url = str(page.get("url", ""))
    title = _page_title(research_digest.plain(str(page.get("title", ""))), url, locale)
    return {
        "outlet": course_service.outlet(url, locale) or str(page.get("outlet", "")),
        "title": research_digest.in_script(title, locale),
    }


def view(row: SoloSearch, locale: str, materials: dict[str, dict[str, str]]) -> dict[str, Any]:
    """A kept search as the page shows it; its texts were written in the student's language, and
    pages' own titles are shown in the student's script (research_digest.in_script), also on
    searches kept before that. ``materials``: the activity's visible ones (_visible_materials)."""
    result = row.result or {}
    return {
        "id": row.id,
        "kind": row.kind,
        "query": row.query,
        "search_terms": result.get("search_terms", ""),
        "outcome": row.outcome,
        "counted": row.counted,
        "summary": result.get("summary", ""),
        # Kept before 重點卡: no digest, and sources without translated_from.
        "digest": result.get("digest"),
        "sources": [
            {
                **source,
                **_named(source, locale),
                "excerpt": research_digest.plain(source.get("excerpt", "")),
                "translated_from": source.get("translated_from"),
            }
            for source in result.get("sources", [])
        ],
        "material": _material_view(row, materials),
        "suggestions": result.get("suggestions", []),
        "experts": [
            {
                "url": str(expert.get("url", "")),
                **{
                    key: research_digest.plain(str(expert.get(key, "")))
                    for key in ("name", "identity", "view")
                },
                **_named(expert, locale),
            }
            for expert in result.get("experts", [])
        ],
        "glossary": _glossary_view(result.get("glossary", [])),
        "created_at": row.created_at,
    }


def _glossary_view(items: list[dict[str, Any]]) -> list[dict[str, str]]:
    """名詞解釋 as kept, held to the limit again (searches kept before it was 30 characters): a
    meaning over it shows its last whole sentence that fits, or the term is not shown."""
    out: list[dict[str, str]] = []
    for item in items:
        meaning = research_digest.plain(str(item.get("meaning", "")))
        if not research_digest.meaning_fits(meaning):
            meaning = research_digest.clipped_meaning(meaning) or ""
        if meaning:
            out.append(
                {
                    "term": research_digest.plain(str(item.get("term", ""))),
                    "meaning": meaning,
                    "url": str(item.get("url", "")),
                }
            )
    return out


def searches(db: Session, account: Account, activity_id: str, at: float) -> dict[str, Any]:
    """The student's own searches in this activity, newest first; also after it ended."""
    activity, _, course = _open_activity(db, account, activity_id, at)
    rows = db.scalars(
        select(SoloSearch)
        .where(
            SoloSearch.activity_id == activity.id,
            SoloSearch.account_id == account.id,
            SoloSearch.outcome != "pending",
        )
        .order_by(SoloSearch.created_at.desc(), SoloSearch.id)
    )
    locale = service._student_locale(account)
    materials = _visible_materials(db, activity.id)
    items = [view(row, locale, materials) for row in rows]
    ended = service._ended(activity, at)
    if ended:
        # 老師的資料 is deleted when the activity ends: no passage of it is pointed at any more.
        for item in items:
            item["material"] = None
    return {
        "limit": SEARCH_LIMIT,
        "used": _used(db, activity, course, account.id, pending=False),
        "available": _can_search(db, course),
        "ended": ended,
        "items": items,
    }


def found_page(
    db: Session,
    account: Account,
    activity_id: str,
    search_id: str,
    listed: FoundList,
    position: int,
    at: float,
) -> dict[str, Any]:
    """The page behind one result of the student's own search (a 專家怎麼說 card, or a web result
    of any other kind), to be read outside the transaction (read_page). The request names the
    result, never an address: only a page the search service returned, as kept then, is ever
    fetched."""
    activity, _, _ = _open_activity(db, account, activity_id, at)
    if service._ended(activity, at):
        raise DomainError("ACTIVITY_ENDED", 409)
    row = db.get(SoloSearch, search_id)
    if row is None or row.activity_id != activity.id or row.account_id != account.id:
        raise DomainError("SOLO_SEARCH_NOT_FOUND", 404)
    results = view(row, service._student_locale(account), {})[listed]
    if position >= len(results):
        raise DomainError("SOLO_SEARCH_NOT_FOUND", 404)
    enforce_rate_limit(
        db, f"solo-search-page:{account.id}", PAGES_HOURLY, 3600, error_code="RATE_LIMITED"
    )
    return {key: results[position][key] for key in ("url", "title", "outlet")}


async def read_page(page: dict[str, Any]) -> dict[str, Any]:
    return {**page, **await course_service.read_found_page(page["url"])}
