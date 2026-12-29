"""Where a reply Socrates was saying got cut off, as the student heard it. Pure.

When the student talks over Socrates, the browser stops playing and reports one number: how many
milliseconds of that reply it played. It never sends text (the transcript is the backend's alone),
so the part the student heard is worked out here: the reply's transcript, cut in proportion to the
share of the reply's audio that played. Both voice services send 24 kHz PCM16, 48 bytes per ms.

What is stored for a cut reply is the heard part followed by 「⋯」 (U+22EF, the character the page
already uses in 「正在連線⋯」). It is not the 「…」 (U+2026) that ends a sentence for the relay's
checks, and it is added after those checks, so it is never checked as a sentence itself.
"""

from __future__ import annotations

BYTES_PER_MS = 48
CUT = "⋯"


def clamp_ms(ms: int, audio_bytes: int) -> int:
    """The browser's number held to what the backend sent: never below 0 nor past the audio."""
    return max(0, min(int(ms), audio_bytes // BYTES_PER_MS))


def heard_part(text: str, audio_bytes: int, heard_ms: int) -> tuple[str, bool]:
    """The part of ``text`` the student heard, and whether it was cut short.

    A reply with no audio was never playing, so nothing of it is cut. The position may fall in the
    middle of a word (Fizzy's request accepts up to 10 characters either way).
    """
    if audio_bytes <= 0:
        return text, False
    heard = max(0, heard_ms) * BYTES_PER_MS
    if heard >= audio_bytes:
        return text, False
    return text[: len(text) * heard // audio_bytes], True


def kept(heard: str, cut: bool) -> str:
    """What is stored and shown for a reply: the heard part, marked when it was cut."""
    return f"{heard}{CUT}" if cut else heard
