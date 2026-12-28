"""查一查's answer, read from the one research call: the 重點卡 and each page in the student's language.

student_research writes a JSON object as its answer text (the provider's web search takes no
schema): lead, up to three labelled points, a 想一想 question, the whole summary, and for each page
it used the page's language with its title and excerpt in output_locale. Everything here is
checked on the server; whatever does not pass falls back to what was there before: the whole
answer as the summary, and each page as the provider cited it.
"""

from __future__ import annotations

import json
import re
from typing import Any

import opencc  # type: ignore[import-untyped]  # ships no type hints
from pydantic import BaseModel, ConfigDict, Field, ValidationError

POINTS = 3
# As the card's label column can show it; the prompts say the same number. Chinese labels are asked
# to be two to six characters.
LABEL = 24
POINT_TEXT = 400
LEAD = 300
THINK = 200
SUMMARY = 2000
TITLE = 300
EXCERPT = 600
TERM = 80
MEANING = 200
# 名詞解釋's hard limit on one meaning: 30 characters in Chinese (punctuation counted), 20 words
# in a language written with spaces.
MEANING_CHARS = 30
MEANING_WORDS = 20
NAME = 120
IDENTITY = 40
VIEW = 500


class _Loose(BaseModel):
    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)


class Point(_Loose):
    label: str = Field(min_length=1, max_length=LABEL)
    text: str = Field(min_length=1, max_length=POINT_TEXT)


class Digest(_Loose):
    lead: str = Field(min_length=1, max_length=LEAD)
    points: list[Point] = Field(min_length=1, max_length=POINTS)
    think: str = Field(min_length=1, max_length=THINK)


class PageText(_Loose):
    """A page as the model gave it: its language and, in output_locale, its title and excerpt."""

    url: str = Field(min_length=1, max_length=2000)
    language: str = Field(min_length=2, max_length=20)
    title: str = Field(default="", max_length=TITLE)
    excerpt: str = Field(default="", max_length=EXCERPT)


class Expert(_Loose):
    """A person or institution in 專家怎麼說, as the model named them: the page is checked
    against the search's own results by the caller."""

    name: str = Field(min_length=1, max_length=NAME)
    identity: str = Field(min_length=1, max_length=IDENTITY)
    view: str = Field(min_length=1, max_length=VIEW)
    url: str = Field(min_length=1, max_length=2000)


class Term(_Loose):
    """A term of 名詞解釋 as the model named it: its page is checked by the caller."""

    term: str = Field(min_length=1, max_length=TERM)
    meaning: str = Field(min_length=1, max_length=MEANING)
    url: str = Field(min_length=1, max_length=2000)


# ---- cleaning ------------------------------------------------------------------------------

_LINK = re.compile(r"\(?\[([^\]]*)\]\((?:https?://[^)\s]+)\)\)?")
_BARE_URL_IN_PARENS = re.compile(r"\s*\((?:https?://[^)\s]+)\)")
# Asterisks of any kind go (bold, italics, stray ones a model leaves); pages almost never need one.
_MARKS = re.compile(r"\*+|__|`")
_LINE_MARKS = re.compile(r"(?m)^\s*(?:#{1,6}\s+|[-*•]\s+|>\s?)")


def _link_words(match: re.Match[str]) -> str:
    """A link keeps its words; a citation link that only names the site ([cnn.com](…)) goes."""
    words = match.group(1).strip()
    return "" if re.fullmatch(r"[\w.-]+\.[a-z]{2,}", words) else words


def plain(text: str) -> str:
    """Text without markdown: no **, __, `, headings, bullets or [links](…) (their words stay)."""
    text = _LINK.sub(_link_words, text)
    text = _BARE_URL_IN_PARENS.sub("", text)
    text = _LINE_MARKS.sub("", text)
    text = _MARKS.sub("", text)
    return " ".join(text.split())


def short_label(text: str) -> str:
    """A label over LABEL cut after its last whole word: a wordy one never costs the card."""
    text = plain(text)
    if len(text) <= LABEL:
        return text
    head = text[: LABEL - 1]
    if text[LABEL - 1] != " " and " " in head:
        head = head.rsplit(" ", 1)[0]
    return head.rstrip() + "…"


_EMPHASIS_ONLY = re.compile(r"\*\*(.+?)\*\*")


def emphasis_only(text: str) -> str:
    """A point keeps its **key words** (the page bolds them) and loses every other mark."""
    kept: list[str] = []

    def hold(match: re.Match[str]) -> str:
        kept.append(plain(match.group(1)))
        return f"\x00{len(kept) - 1}\x00"

    held = _EMPHASIS_ONLY.sub(hold, text)
    out = plain(held)
    return re.sub("\x00(\\d+)\x00", lambda m: f"**{kept[int(m.group(1))]}**", out)


# ---- language ------------------------------------------------------------------------------

_HANT = ("zh-hant", "zh-tw", "zh-hk", "zh-mo")
_HANS = ("zh-hans", "zh-cn", "zh-sg", "zh-my")


def language(tag: str) -> str:
    """A BCP 47 tag as the page shows it: zh-Hant / zh-Hans for Chinese, else the language alone
    (en-US is en). A bare zh says nothing about the script: it stays zh."""
    tag = tag.strip().replace("_", "-").lower()
    if tag.startswith(_HANT):
        return "zh-Hant"
    if tag.startswith(_HANS):
        return "zh-Hans"
    primary = tag.split("-")[0]
    return primary if re.fullmatch(r"[a-z]{2,3}", primary) else ""


def same_language(page: str, locale: str) -> bool:
    """Whether a page in ``page`` needs no translation for a student reading ``locale``. A bare
    zh page is taken as the student's own script only when the student reads Chinese at all, and
    then it is shown as the model gave it."""
    student = language(locale)
    if page == "zh":
        return student.startswith("zh")
    return page == student


_HAN = re.compile(r"[\u3400-\u9fff\uf900-\ufaff]")
_KANA = re.compile(r"[\u3040-\u30ff]")
# Simplified to Traditional with Taiwan's own words (软件 → 軟體): titles read as a student in
# Taiwan would write them.
_TO_TAIWAN = opencc.OpenCC("s2twp")


def in_script(text: str, locale: str) -> str:
    """A page's own title in the student's script: Simplified Chinese put in Traditional for a
    zh-Hant student. Text without Chinese characters, Japanese (kana) and other students' text are
    left as they are. Display only: what was matched against the search's pages stays as kept."""
    if language(locale) != "zh-Hant" or not _HAN.search(text) or _KANA.search(text):
        return text
    return str(_TO_TAIWAN.convert(text))


# Words almost every sentence of one language has and the other never does.
_ENGLISH = re.compile(
    r"\b(?:the|of|and|to|is|are|was|were|be|that|this|which|what|how|why|who|when|if|would|should"
    r"|could|can|you|your|they|it|for|with|from|by|on|in|or|not|do|does|did|has|have)\b",
    re.I,
)
_SPANISH = re.compile(
    r"[¿¡]|\b(?:el|la|los|las|un|una|que|qué|de|del|y|en|es|son|por|para|con|se|su|sus|como|cómo"
    r"|más|al|lo|si|sí|pero|cuando|cuál|está|están|porque|tú|te|sin|entre)\b",
    re.I,
)


def telling_words(text: str, student: str) -> tuple[int, int]:
    """How many words tell that a text is in the reader's language, and in the other one of
    English and Spanish."""
    english, spanish = len(_ENGLISH.findall(text)), len(_SPANISH.findall(text))
    return (english, spanish) if student == "en" else (spanish, english)


def _in_the_other(text: str, student: str) -> bool:
    """English for a reader of Spanish, or the reverse; a title with too few telling words is
    taken as the reader's."""
    own, other = telling_words(text, student)
    return other >= 3 and other > 2 * own


def reads_as(text: str, locale: str) -> bool:
    """Whether ``text`` is written in the student's language at all: Chinese for a Chinese
    locale (either script), not Chinese otherwise, and not English for Spanish or the reverse. A
    Chinese character weighs about a word, so a Chinese title keeping an English name in brackets
    still reads as Chinese. Empty text reads as anything."""
    han = len(_HAN.findall(text))
    latin = sum(1 for c in text if c.isalpha() and c.isascii())
    if han + latin == 0:
        return True
    weight = han * 3 / (han * 3 + latin)
    student = language(locale)
    if student.startswith("zh"):
        return weight >= 0.4
    return weight < 0.2 and not (student in ("en", "es") and _in_the_other(text, student))


# The page puts its own 想一想 label before the question.
_THINK_LABEL = re.compile(
    r"^(?:想一想|想想看|想一想看|think about it|think|piénsalo|para pensar)\s*[:：]\s*", re.I
)


def without_think_label(text: str) -> str:
    return _THINK_LABEL.sub("", text)


# ---- reading the answer ----------------------------------------------------------------------

_FENCE = re.compile(r"^```(?:json)?\s*|\s*```$")


def _object(text: str) -> dict[str, Any] | None:
    body = _FENCE.sub("", text.strip())
    start, end = body.find("{"), body.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        found = json.loads(body[start : end + 1], strict=False)
    except ValueError:
        return None
    return found if isinstance(found, dict) else None


def _salvaged_summary(text: str) -> str:
    """A JSON-looking answer that did not parse: its summary (or lead) string, if one reads."""
    for key in ("summary", "lead"):
        match = re.search(rf'"{key}"\s*:\s*"((?:[^"\\]|\\.)*)"', text, re.S)
        if match:
            try:
                return plain(json.loads(f'"{match.group(1)}"', strict=False))
            except ValueError:
                return plain(match.group(1))
    return ""


def as_summary(digest: dict[str, Any]) -> str:
    """The card's own words in one paragraph, for an answer without a summary."""
    return " ".join(
        [digest["lead"], *(plain(p["text"]) for p in digest["points"]), digest["think"]]
    )


def read(text: str) -> tuple[str, dict[str, Any] | None, list[PageText]]:
    """(summary, digest or None, the pages the model put in output_locale).

    A plain-prose answer (a provider that ignored the format, or a recorded reply) is the summary
    as before, without markdown; no digest, no page texts."""
    found = _object(text)
    if found is None:
        stripped = text.strip()
        if stripped.startswith(("{", "```")):
            return _salvaged_summary(stripped), None, []
        return plain(stripped), None, []

    digest: dict[str, Any] | None = None
    raw_points = found.get("points")
    try:
        parsed = Digest.model_validate(
            {
                "lead": plain(str(found.get("lead") or "")),
                "points": [
                    {
                        "label": short_label(str(p.get("label") or "")),
                        "text": emphasis_only(str(p.get("text") or "")),
                    }
                    for p in (raw_points if isinstance(raw_points, list) else [])[:POINTS]
                    if isinstance(p, dict)
                ],
                "think": without_think_label(plain(str(found.get("think") or ""))),
            }
        )
        digest = parsed.model_dump()
    except ValidationError:
        digest = None

    summary = plain(str(found.get("summary") or ""))[:SUMMARY]
    if not summary and digest is not None:
        summary = as_summary(digest)

    pages: list[PageText] = []
    raw_sources = found.get("sources")
    for item in raw_sources if isinstance(raw_sources, list) else []:
        if not isinstance(item, dict):
            continue
        try:
            page = PageText.model_validate(
                {
                    "url": str(item.get("url") or ""),
                    "language": language(str(item.get("language") or "")),
                    "title": plain(str(item.get("title") or ""))[:TITLE],
                    "excerpt": plain(str(item.get("excerpt") or ""))[:EXCERPT],
                }
            )
        except ValidationError:
            continue
        if page.url.startswith(("https://", "http://")):
            pages.append(page)
    return summary, digest, pages


def experts(text: str) -> list[Expert]:
    """專家怎麼說's people from the answer's JSON object; whatever does not read is left out (no
    markdown, http(s) pages only). An answer that is no object names no one."""
    found = _object(text)
    raw = found.get("experts") if found is not None else None
    out: list[Expert] = []
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, dict):
            continue
        try:
            expert = Expert.model_validate(
                {
                    "name": plain(str(item.get("name") or ""))[:NAME],
                    "identity": plain(str(item.get("identity") or ""))[:IDENTITY],
                    "view": plain(str(item.get("view") or ""))[:VIEW],
                    "url": str(item.get("url") or "").strip(),
                }
            )
        except ValidationError:
            continue
        if expert.url.startswith(("https://", "http://")):
            out.append(expert)
    return out


def terms(text: str) -> list[Term]:
    """名詞解釋's terms from the answer's JSON object; whatever does not read is left out."""
    found = _object(text)
    raw = found.get("terms") if found is not None else None
    out: list[Term] = []
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, dict):
            continue
        try:
            term = Term.model_validate(
                {
                    "term": plain(str(item.get("term") or ""))[:TERM],
                    "meaning": plain(str(item.get("meaning") or ""))[:MEANING],
                    "url": str(item.get("url") or "").strip(),
                }
            )
        except ValidationError:
            continue
        if term.url.startswith(("https://", "http://")):
            out.append(term)
    return out


def _han(text: str) -> bool:
    return bool(_HAN.search(text))


def meaning_fits(text: str) -> bool:
    """Whether a 名詞解釋 meaning is within the hard limit (MEANING_CHARS / MEANING_WORDS)."""
    text = text.strip()
    if _han(text):
        return len(text) <= MEANING_CHARS
    return len(text.split()) <= MEANING_WORDS


_SENTENCE_END = re.compile(r"[。！？；!?;]|\.(?=\s|$)")


def clipped_meaning(text: str) -> str | None:
    """A meaning over the limit, cut after its last whole sentence that fits; None when even the
    first sentence does not fit (a half sentence is never shown)."""
    text = text.strip()
    best: str | None = None
    for match in _SENTENCE_END.finditer(text):
        head = text[: match.end()].strip()
        if not meaning_fits(head):
            break
        best = head
    return best
