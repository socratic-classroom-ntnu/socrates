"""The tutor's private 0/1 flags, written at the end of the reply the student reads.

A tutor call returns reply_text beside flags (SoloFlags), and the model sometimes repeats the
flags at the end of reply_text: 「……？\\n\\n0 0 0 0 0 0 0 1 0 0」. Only that tail is taken off.
"""

import re
from typing import Any

from app.modules.llm_runtime import iron_rules

_BIT = "[01０１]"
# Everything from the label or the first bit to the end of the reply.
_TAIL = re.compile(
    rf"(?:\bflags?[\"']?\s*[:：=]\s*)?(?:[\[【（({{]\s*)?"
    rf"(?P<run>{_BIT}(?:[\s,，、]*{_BIT})*)"
    r"\s*(?:[\]】）)}]\s*)?(?:。\s*)?\Z",
    re.IGNORECASE,
)
_SENTENCE_END = re.compile(r"[。！？!?.；;…\r\n]")
_CLOSERS = "。！？!?.；;…」』”’\"')）]】"
BINARY_LESSON = re.compile(r"二[進进][位制]|位元|比特|\b(?:binary|binari[oa]s?|bits?)\b", re.I)


def strip_flags(text: str, *, after_summary: bool = False) -> str:
    """``text`` without a trailing run of flags; unchanged when it ends in anything else.

    Eight or ten digits, as voice mode already withholds. After the confirmed final summary the
    tutor judges three flags, taken off only when they stand on a line of their own.
    """
    found = _TAIL.search(text)
    if found is None:
        return text
    run, start = found["run"], found.start()
    head = text[:start]
    before = head.rstrip()
    bits = len(re.findall(_BIT, run))
    own_line = "\n" in head[len(before) :]
    three = after_summary and bits == 3 and own_line and before[-1:] in _CLOSERS
    if bits not in (8, 10) and not three:
        return text
    glued = bool(head) and head[-1].isascii() and head[-1].isalnum()
    if glued or (not own_line and re.search(r"(?:\d\.|[0-9０-９][,，]?)$", before)):
        return text  # part of a longer number
    # A number inside a sentence (「人數是 10000000」) is not flags: those follow a finished
    # sentence, or are written in a way no number is.
    written_apart = found.group().lower().startswith("flag") or len(run) > bits or run[0] in "0０"
    if before and not (own_line or before[-1] in _CLOSERS or written_apart):
        return text
    # A binary number that is being discussed stays, in its own sentence or after its colon.
    lead = before if before.endswith((":", "：")) else head.rstrip(" \t")
    if BINARY_LESSON.search(_SENTENCE_END.split(lead)[-1]):
        return text
    return before


def clean_reply(text: str, meta: dict[str, Any] | None = None) -> str:
    """A tutor reply as it is stored and read: without the flags, and the tutor's pull-back
    sentence when nothing else is left of it."""
    cleaned = strip_flags(text, after_summary=bool((meta or {}).get("after_summary")))
    if cleaned == text:
        return text
    return cleaned or iron_rules.fallback_text("solo_tutor") or ""
