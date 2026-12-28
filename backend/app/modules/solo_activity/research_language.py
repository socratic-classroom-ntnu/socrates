"""查一查's last look at what the AI wrote itself: is it in the language the page is shown in?

The search is told to write in output_locale, but a scenario in Chinese can draw the whole answer
into Chinese for a reader of English. Every text shown has a key saying what it is (lead, label_0,
point_0, think, summary; name_0, identity_0, view_0; term_0, meaning_0):

- the other Chinese script is converted here (own_script), without the AI;
- foreign() picks the texts in another language, which research sends to source_translation in the
  same call as the pages left untranslated;
- adopt() takes a translation only when it does read in the reader's language.

A name kept in the original is not a wrong language: 「羅爾斯（John Rawls）」 or a Chinese sentence
naming DeepMind for a reader of Chinese, "Utilitarianism（效益主義）" for a reader of English.
"""

from __future__ import annotations

import re
from typing import Any

import opencc  # type: ignore[import-untyped]  # ships no type hints

from app.modules.llm_runtime.service import in_script
from app.modules.solo_activity import research_digest

Texts = dict[str, str]

# A category as the card's narrow label column can show it.
LABEL_CHARS = 24

# Characters only: the variants that also swap words (s2twp) turn 程序正义 into 程式正義.
_TO_SCRIPT = {"zh-Hant": opencc.OpenCC("s2tw"), "zh-Hans": opencc.OpenCC("tw2s")}
# What stands in brackets or quotes keeps its own language.
_KEPT = re.compile(r'（[^）]*）|\([^)]*\)|「[^」]*」|『[^』]*』|“[^”]*”|«[^»]*»|"[^"]*"')
# A name kept in the original inside a Chinese sentence: a word with a capital or a digit.
_NAME = re.compile(r"(?<![A-Za-z0-9])(?=[a-z]*[A-Z0-9])[A-Za-z0-9][A-Za-z0-9'’.&+-]*")
_ACRONYM = re.compile(r"(?<![A-Za-z0-9])[A-Z][A-Z0-9]+(?![A-Za-z0-9])")


def own_script(text: str, locale: str) -> str:
    """Chinese in the other script, put in the reader's; anything else as it is."""
    to = research_digest.language(locale)
    if to not in _TO_SCRIPT or not research_digest.reads_as(text, to) or in_script(text, to):
        return text
    return str(_TO_SCRIPT[to].convert(text))


def written_in(text: str, locale: str) -> bool:
    """research_digest.reads_as for a sentence the AI wrote: names kept in the original aside."""
    own = _KEPT.sub(" ", text)
    if not any(c.isalpha() for c in own):
        own = text
    if research_digest.language(locale).startswith("zh"):
        rest = _NAME.sub(" ", own)
        if any(c.isalpha() for c in rest):
            own = rest
    return research_digest.reads_as(own, locale)


def _reads(key: str, text: str, locale: str) -> bool:
    kind = key.split("_")[0]
    if written_in(text, locale):
        return True
    if not research_digest.language(locale).startswith("zh"):
        return False
    # For a reader of Chinese a person or a term may be left as it is (Peter Singer, deepfake),
    # and a category or a title may be initials (AI, OpenAI CEO).
    return kind in ("name", "term") or (
        kind in ("label", "identity") and bool(_ACRONYM.search(text))
    )


def foreign(texts: Texts, locale: str) -> Texts:
    """The texts to translate: those in another language; the label, name or term that goes with
    one; and, when an answer in English or Spanish is as a whole in the other, every text without
    words that tell it is the reader's."""
    wrong = {key for key, text in texts.items() if text and not _reads(key, text, locale)}
    beside = {key.partition("_")[2] for key in wrong if key.startswith(("point", "view", "mean"))}
    reader = research_digest.language(locale)
    whole = reader in ("en", "es") and not written_in(" ".join(texts.values()), locale)

    def unproven(text: str) -> bool:
        own, other = research_digest.telling_words(text, reader)
        return own <= other

    return {
        key: text
        for key, text in texts.items()
        if text
        and (key in wrong or key.partition("_")[2] in beside - {""} or (whole and unproven(text)))
    }


def _cleaned(key: str, original: str, said: str) -> str:
    """A translation as its place on the page takes it; empty when it does not fit there."""
    kind = key.split("_")[0]
    if kind == "point":
        text = research_digest.emphasis_only(said)
        # The same number of **key words** as before, or none: never a mark in a made-up place.
        same = text.count("**") == original.count("**")
        return text if same else research_digest.plain(text)
    text = research_digest.plain(said)
    if kind == "think":
        return research_digest.without_think_label(text)
    if kind == "label":
        return text if len(text) <= LABEL_CHARS else ""
    if kind == "meaning" and not research_digest.meaning_fits(text):
        return research_digest.clipped_meaning(text) or ""
    return text


def adopt(texts: Texts, sent: Texts, said: Texts, locale: str) -> Texts:
    """``texts`` with each translation that reads in the reader's language; the others stay."""
    out = dict(texts)
    for key, original in sent.items():
        text = _cleaned(key, original, own_script(said.get(key, ""), locale))
        if text and _reads(key, text, locale):
            out[key] = text
    return out


# ---- 重點卡 ----------------------------------------------------------------------------------


def card_texts(summary: str, digest: dict[str, Any] | None) -> Texts:
    """The 重點卡's texts and the whole summary (left out when it only repeats the card)."""
    if digest is None:
        return {"summary": summary}
    texts = {"lead": digest["lead"], "think": digest["think"]}
    for index, point in enumerate(digest["points"]):
        texts[f"label_{index}"] = point["label"]
        texts[f"point_{index}"] = point["text"]
    if summary != research_digest.as_summary(digest):
        texts["summary"] = summary
    return texts


def card(texts: Texts, digest: dict[str, Any] | None, locale: str) -> tuple[str, Any]:
    """(summary, digest) from their texts. When only one of the two could be put in the reader's
    language, that one is shown: the summary without a card, or the card's words as the summary.
    When neither could, both stay as the search wrote them: found is better than lost."""
    if digest is None:
        return texts["summary"], None
    shown = {
        "lead": texts["lead"],
        "points": [
            {"label": texts[f"label_{index}"], "text": texts[f"point_{index}"]}
            for index in range(len(digest["points"]))
        ],
        "think": texts["think"],
    }
    summary = texts.get("summary", "")
    left = {key for key in foreign(texts, locale) if not key.startswith("label")}
    if not summary or left == {"summary"}:
        return research_digest.as_summary(shown), shown
    if left and "summary" not in left:
        return summary, None
    return summary, shown


# ---- 專家怎麼說 and 名詞解釋 --------------------------------------------------------------------


def row_texts(rows: list[dict[str, Any]], *fields: str) -> Texts:
    return {f"{name}_{index}": row[name] for index, row in enumerate(rows) for name in fields}


def rows(found: list[dict[str, Any]], texts: Texts, *fields: str) -> list[dict[str, Any]]:
    return [
        {**row, **{name: texts[f"{name}_{index}"] for name in fields}}
        for index, row in enumerate(found)
    ]
