"""HTTP conditional GET (ETag / 304 Not Modified) for /api/v2/* JSON responses.

Only tags 200 OK JSON responses and marks untagged ones ``Cache-Control: private, no-cache``
so shared/CDN caches (e.g. Cloudflare) never store user data while browsers reuse cached
bodies via ``If-None-Match`` without re-downloading unchanged payloads over slow links.
"""

from __future__ import annotations

import hashlib
from collections.abc import Awaitable, Callable, MutableMapping
from typing import Any

Scope = MutableMapping[str, Any]
Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]
ASGIApp = Callable[[Scope, Receive, Send], Awaitable[None]]

PRIVATE_NO_CACHE = b"private, no-cache"
_STRIP_ON_304 = frozenset({b"content-length", b"content-type", b"content-encoding"})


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


def _header(headers: list[tuple[bytes, bytes]], name: bytes) -> bytes | None:
    for key, value in headers:
        if key.lower() == name:
            return value
    return None


def _has_header(headers: list[tuple[bytes, bytes]], name: bytes) -> bool:
    return _header(headers, name) is not None


class Middleware:
    """Pure ASGI conditional-GET middleware for /api/v2/* JSON responses."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        method = scope.get("method", "")
        path = str(scope.get("path", ""))
        if (
            scope.get("type") != "http"
            or method not in ("GET", "HEAD")
            or not path.startswith("/api/v2/")
        ):
            await self.app(scope, receive, send)
            return

        req_headers = scope.get("headers") or []
        inm_raw = _header(list(req_headers), b"if-none-match")
        inm = inm_raw.decode("latin-1") if inm_raw else None

        start_message: Message | None = None
        chunks: list[bytes] = []
        passthrough = False

        async def intercept(message: Message) -> None:
            nonlocal start_message, passthrough
            msg_type = message.get("type")
            if msg_type == "http.response.start":
                status = int(message.get("status", 500))
                headers = list(message.get("headers") or [])
                ctype = (_header(headers, b"content-type") or b"").lower()
                cc = (_header(headers, b"cache-control") or b"").lower()
                if (
                    status != 200
                    or not ctype.startswith(b"application/json")
                    or _has_header(headers, b"etag")
                    or _has_header(headers, b"set-cookie")
                    or b"no-store" in cc
                ):
                    passthrough = True
                    await send(message)
                    return
                start_message = {
                    "type": "http.response.start",
                    "status": status,
                    "headers": headers,
                }
                return

            if msg_type == "http.response.body":
                if passthrough or start_message is None:
                    await send(message)
                    return
                chunk = message.get("body", b"")
                if chunk:
                    chunks.append(chunk)
                if message.get("more_body", False):
                    return

                body = b"".join(chunks)
                tag = weak_etag(body)
                resp_headers: list[tuple[bytes, bytes]] = list(start_message["headers"])
                resp_headers.append((b"etag", tag.encode("ascii")))
                if not _has_header(resp_headers, b"cache-control"):
                    resp_headers.append((b"cache-control", PRIVATE_NO_CACHE))

                if matches(inm, tag):
                    kept = [(k, v) for k, v in resp_headers if k.lower() not in _STRIP_ON_304]
                    await send({"type": "http.response.start", "status": 304, "headers": kept})
                    await send({"type": "http.response.body", "body": b""})
                    return

                await send({"type": "http.response.start", "status": 200, "headers": resp_headers})
                await send(
                    {
                        "type": "http.response.body",
                        "body": b"" if method == "HEAD" else body,
                    }
                )
                return

            await send(message)

        await self.app(scope, receive, intercept)
