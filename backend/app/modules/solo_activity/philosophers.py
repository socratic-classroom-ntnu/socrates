"""哲學家怎麼看: the curated quotes 查一查 shows, from philosophers.json.

Every quote there has its work, year and passage; the AI only picks ids from this list and never
writes a quote. A pick shows two schools side by side at least, without saying which is right.
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

PATH = Path(__file__).with_name("philosophers.json")
PICKS = 4
# What a student reads in: Chinese locales read the Traditional text, every other the English.
CHINESE = "zh-Hant"
OTHER = "en"


@lru_cache(maxsize=1)
def _data() -> dict[str, Any]:
    data: dict[str, Any] = json.loads(PATH.read_text(encoding="utf-8"))
    return data


def quotes() -> dict[str, dict[str, Any]]:
    return {q["id"]: q for q in _data()["quotes"]}


def _locale(locale: str) -> str:
    return CHINESE if locale.lower().startswith("zh") else OTHER


def candidates() -> list[dict[str, str]]:
    """What the AI picks from: no quote text, so it has nothing to copy or change."""
    schools = _data()["schools"]
    return [
        {
            "id": q["id"],
            "philosopher": q["name"][CHINESE],
            "school": schools[q["school"]][CHINESE],
            "idea": q["plain"][CHINESE],
        }
        for q in _data()["quotes"]
    ]


def _score(quote: dict[str, Any], text: str) -> int:
    lowered = text.lower()
    return sum(1 for word in quote["keywords"] if word.lower() in lowered)


def balanced(picked: list[str], text: str) -> list[str]:
    """The known ids picked, without repeats, at most PICKS, and from two schools at least: when
    they are all of one school (or none is known), the quotes sharing the most words with the
    scenario and the question fill in."""
    known = quotes()
    out: list[str] = []
    for quote_id in picked:
        if quote_id in known and quote_id not in out:
            out.append(quote_id)
    out = out[:PICKS]
    ranked = sorted(known.values(), key=lambda q: -_score(q, text))
    while len({known[i]["school"] for i in out}) < 2:
        schools = {known[i]["school"] for i in out}
        extra = next((q for q in ranked if q["school"] not in schools and q["id"] not in out), None)
        if extra is None:
            break
        if len(out) >= PICKS:
            out.pop()
        out.append(extra["id"])
    return out


def view(quote_id: str, application: str, locale: str) -> dict[str, Any] | None:
    quote = quotes().get(quote_id)
    if quote is None:
        return None
    lang = _locale(locale)
    school = _data()["schools"][quote["school"]]
    return {
        "id": quote["id"],
        "name": quote["name"][lang],
        "name_original": quote["name_original"],
        "years": quote["years"],
        "school": school[lang],
        "quote": quote["quote"][lang],
        "original": quote["original"],
        "original_note": quote["original_note"][lang],
        "work": quote["work"][lang],
        "year": quote["year"],
        "locator": quote["locator"][lang],
        "plain": quote["plain"][lang],
        "objection": quote["objection"][lang],
        "application": application,
        "source_url": quote.get("source_url"),
        "reading_title": quote["reading"]["title"],
        "reading_url": quote["reading"]["url"],
    }
