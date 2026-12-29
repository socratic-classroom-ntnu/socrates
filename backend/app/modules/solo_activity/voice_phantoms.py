"""Subtitle credits that speech recognition makes up when it hears silence or noise.

Recognisers trained on subtitled video return a video's closing line for a stretch in which nobody
spoke, alone or beside the student's real words. Only whole lines reported for that failure are
listed, and only the line itself is taken out: everything the student said stays as transcribed.
Ordinary words from those lines (訂閱, 點讚, 字幕, 明鏡, "thank you") are never a reason to remove
anything, and a line that is only partly there is kept.

Where the lines were reported:
- 明鏡與點點欄目: github.com/openai/whisper/discussions/2244; without 轉發 and with 支援,
  github.com/aionyx02/clip_MCP/issues/67
- Amara.org: github.com/openai/whisper/discussions/928 and /1873;
  github.com/zachlatta/freeflow/pull/368 (English)
"""

from __future__ import annotations

import re

# Between any two characters of a line: the recogniser's spacing and punctuation vary.
_GAP = r"[\W_]*"


def _line(*parts: str) -> str:
    """A Chinese line: ``[..]`` is one character's written forms; a part ending in ``?`` may be
    missing."""
    out = []
    for part in parts:
        optional = part.endswith("?")
        units = re.findall(r"\[[^\]]+\]|[A-Za-z]+|.", part.rstrip("?"))
        text = _GAP.join(units)
        out.append(f"(?:{text}{_GAP})?" if optional else text + _GAP)
    return "".join(out).removesuffix(_GAP)


_AMARA = r"Amara\W{0,3}org"
# No word boundary at either end: transcripts are joined without a space, also to Chinese.
_LINES = (
    _line(
        "[請请]不吝[點点][贊赞讚]",
        "[訂订][閱阅]",
        "[轉转][發发]?",
        "打[賞赏]支[持援]",
        "明[鏡镜][與与][點点][點点][欄栏]目",
    ),
    _line("小[編编]?", "中文?", "字幕由", "Amara", "org", "社[區区群]提供"),
    _line("由", "Amara", "org", "社[區区群]提供的字幕"),
    rf"subtitles\s+by\s+the\s+{_AMARA}\s+community",
    r"subt[ií]tul(?:os|ado)\s+(?:(?:realizados\s+|creados\s+)?por\s+la\s+comunidad|en\s+español)"
    rf"\s+de\s+{_AMARA}",
)
# The line's own closing punctuation goes with it; spaces stay, so words on either side stay apart.
_PHANTOM = re.compile(rf"(?:{'|'.join(_LINES)})[。．.！!，,、；;…]*", re.IGNORECASE)


def without_phantoms(text: str) -> str:
    """``text`` without the made-up lines; empty when nothing but punctuation is left of it."""
    kept, found = _PHANTOM.subn("", text)
    if found and not re.search(r"\w", kept):
        return ""
    return kept
