"""Weak ETag generation and RFC 9110 ``If-None-Match`` matching for static API payloads."""

from __future__ import annotations

import hashlib


def weak_etag(body: bytes) -> str:
    """Fast weak entity-tag for a serialized response body."""
    return f'W/"{hashlib.blake2b(body, digest_size=8).hexdigest()}"'


def _strip_weak(tag: str) -> str:
    trimmed = tag.strip()
    if trimmed.startswith(("W/", "w/")):
        return trimmed[2:].strip()
    return trimmed


def matches(if_none_match: str | None, etag: str) -> bool:
    """RFC 9110 §13.1.2 weak comparison for ``If-None-Match``."""
    if not if_none_match:
        return False
    target = _strip_weak(etag)
    for part in if_none_match.split(","):
        candidate = part.strip()
        if candidate == "*" or _strip_weak(candidate) == target:
            return True
    return False
