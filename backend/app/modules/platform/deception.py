"""Decoys that tell us someone is probing the site.

Everything here is off until an admin turns the 後台 switch「探測誘餌」on, and it stays inert while
the deployment has no CLASSROOM_DECEPTION_SECRET (every pod must sign with the same one). A visitor
who touches a decoy (a fake path, the fake admin login, or the canary key) is logged and gets a
signed cookie; for a day the real API answers that browser "slow down". Turning the switch off lifts
every ban at once. Nothing is stored: the cookie is signed, and the log line (logger
"socrates.deception") is the record.

Only a request that looks like probing (a decoy, the canary key, or a genuine ban cookie) reads the
switch; every other request passes through without touching the database.

Someone already signed in is only logged. A classroom shares one address and a curious student
must not lock the class out.

The paths and the canary key are visible in this public repository on purpose. The canary key is
also placed in .env.example: it opens nothing, so any request that carries it came from a copy of
the repository or of the fake .env, never from a real client.
"""

import asyncio
import hashlib
import hmac
import json
import logging
import secrets
import time
from collections.abc import Callable

from fastapi import Request, Response
from fastapi.responses import JSONResponse, PlainTextResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from app.modules.platform.env import env_str
from app.modules.platform.storage import transaction
from app.modules.platform.toggles import toggle_enabled

LOGGER = logging.getLogger("socrates.deception")
TOGGLE = "deception"  # the 後台 switch, registered in platform/toggles.py

BAN_COOKIE = "_cl_b"
BAN_SECONDS = 24 * 3600
SESSION_COOKIE = "socrates_session"  # identity_access.auth.COOKIE; platform may not import it
SLOW_SECONDS = 1.5
SLOW_MESSAGE = "稍候即可再次送出。"  # the same text a rate limit gives (platform.rate_limit)

# Never opened by a real client, never in a link. Deploy probes and the release check stay reachable
# even for a banned browser.
CANARY_KEY = "cl_live_616e4cd86458867620abb7826fc9d694"
ALWAYS_OPEN = ("/api/health", "/api/release", "/api/v2/readiness")
LOGIN_PATH = "/api/admin/login"

_FAKE_ENV = f"""APP_ENV=production
DATABASE_URL=postgresql://socrates:Xk3-fake-pass@db.internal:5432/socrates
CLASSROOM_API_KEY={CANARY_KEY}
CLASSROOM_COOKIE_SECURE=true
"""
_FAKE_GIT_CONFIG = """[core]
\trepositoryformatversion = 0
[remote "origin"]
\turl = git@github.com:socratic-classroom-ntnu/socrates-internal.git
"""
_FAKE_USERS = {"users": [{"id": 1, "email": "admin@example.com", "role": "admin"}]}
_FAKE_CONFIG = {
    "database": "db.internal:5432",
    "api_key": CANARY_KEY,
    "debug": True,
}

DECOY_PATHS: dict[str, Callable[[], Response]] = {
    "/.env": lambda: PlainTextResponse(_FAKE_ENV),
    "/.git/config": lambda: PlainTextResponse(_FAKE_GIT_CONFIG),
    "/backup.sql": lambda: PlainTextResponse("-- dump incomplete\n"),
    "/wp-login.php": lambda: PlainTextResponse("<html><body>wp-login</body></html>"),
    "/phpmyadmin": lambda: PlainTextResponse("<html><body>phpMyAdmin</body></html>"),
    "/phpinfo.php": lambda: PlainTextResponse("<html><body>PHP Version 7.4.3</body></html>"),
    "/server-status": lambda: PlainTextResponse("Apache Server Status"),
    "/actuator/env": lambda: JSONResponse({"activeProfiles": ["prod"]}),
    "/api/internal/config": lambda: JSONResponse(_FAKE_CONFIG),
    "/api/v1/admin/users": lambda: JSONResponse(_FAKE_USERS),
}


def _secret() -> bytes | None:
    """The deployment's signing key. Without one the decoys stay off: a key made up per process
    would make a ban hold on one worker and not on the next."""
    configured = env_str("CLASSROOM_DECEPTION_SECRET")
    return configured.encode() if configured else None


def _sign(payload: str, key: bytes) -> str:
    return hmac.new(key, payload.encode(), hashlib.sha256).hexdigest()


def make_ban_token(now: float | None = None) -> str:
    key = _secret()
    if key is None:
        raise RuntimeError("CLASSROOM_DECEPTION_SECRET is not set")
    expires = int((time.time() if now is None else now) + BAN_SECONDS)
    payload = f"v1.{expires}.{secrets.token_hex(6)}"
    return f"{payload}.{_sign(payload, key)}"


def ban_id(token: str | None, now: float | None = None) -> str | None:
    """The token's id while it is genuine and unexpired, else None."""
    key = _secret()
    if not token or key is None:
        return None
    payload, _, signature = token.rpartition(".")
    # As bytes: a tampered cookie may carry non-ASCII, which compare_digest refuses on str.
    if not hmac.compare_digest(signature.encode(), _sign(payload, key).encode()):
        return None
    parts = payload.split(".")
    if len(parts) != 3 or parts[0] != "v1" or not parts[1].isdigit():
        return None
    if int(parts[1]) < (time.time() if now is None else now):
        return None
    return parts[2]


def _log(event: str, request: Request, **extra: object) -> None:
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    record = {
        "event": event,
        "path": request.url.path,
        "method": request.method,
        "client": request.client.host if request.client else "",
        "forwarded": forwarded,
        "user_agent": request.headers.get("user-agent", "")[:200],
        "logged_in": SESSION_COOKIE in request.cookies,
        **extra,
    }
    LOGGER.warning(json.dumps(record, ensure_ascii=False))


def _ban(response: Response, request: Request) -> Response:
    """Hand out the ban cookie, unless the visitor is signed in."""
    if SESSION_COOKIE in request.cookies:
        return response
    response.set_cookie(
        BAN_COOKIE,
        make_ban_token(),
        httponly=True,
        secure=env_str("CLASSROOM_COOKIE_SECURE", "true") == "true",
        samesite="lax",
        max_age=BAN_SECONDS,
        path="/",
    )
    return response


def _uses_canary(request: Request) -> bool:
    carried = (request.headers.get("authorization", ""), request.headers.get("x-api-key", ""))
    return any(CANARY_KEY in value for value in carried)


async def _login_name(request: Request) -> str:
    """Who the fake login was tried as. The password is never read."""
    try:
        body = json.loads((await request.body())[:2000])
        return str(body.get("username") or body.get("email") or "")[:80]
    except (ValueError, AttributeError, UnicodeDecodeError):
        return ""


async def _slow() -> None:
    await asyncio.sleep(SLOW_SECONDS)


def _active() -> bool:
    """The 後台 switch is on and the deployment set the secret. A switch that cannot be read
    counts as off: the decoys must never be the reason a real request fails."""
    if _secret() is None:
        return False
    try:
        with transaction() as db:
            return bool(toggle_enabled(db, TOGGLE))
    except Exception:  # noqa: BLE001
        return False


def _key(path: str) -> str:
    return path.rstrip("/") or "/"


def _guarded(path: str) -> bool:
    return path.startswith("/api/") and path not in ALWAYS_OPEN


def _probing(request: Request) -> bool:
    """Cheap checks only, so an ordinary request never reads the switch. A ban cookie counts only
    when its signature holds, so a made-up one cannot make every request query the database."""
    path = request.url.path
    key = _key(path)
    return (
        key in DECOY_PATHS
        or (key == LOGIN_PATH and request.method == "POST")
        or _uses_canary(request)
        or (_guarded(path) and ban_id(request.cookies.get(BAN_COOKIE)) is not None)
    )


async def _answer(request: Request) -> Response | None:
    """The decoy's answer, or None to let the request through."""
    path = request.url.path
    key = _key(path)

    if key == LOGIN_PATH and request.method == "POST":
        _log("decoy_login", request, username=await _login_name(request))
        await _slow()
        return _ban(JSONResponse({"detail": "invalid credentials"}, status_code=401), request)

    decoy = DECOY_PATHS.get(key)
    if decoy is not None:
        _log("decoy_hit", request)
        await _slow()
        return _ban(decoy(), request)

    if _uses_canary(request):
        _log("canary_used", request)
        return _ban(JSONResponse({"detail": "invalid api key"}, status_code=401), request)

    if _guarded(path):
        banned = ban_id(request.cookies.get(BAN_COOKIE))
        if banned is not None:
            _log("banned_request", request, ban_id=banned)
            await _slow()
            return JSONResponse({"detail": SLOW_MESSAGE}, status_code=429)

    return None


class Middleware:
    """Pure ASGI: a request that is not probing goes to the app untouched."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        request = Request(scope, receive)
        if not _probing(request) or not await asyncio.to_thread(_active):
            await self.app(scope, receive, send)
            return
        response = await _answer(request)
        if response is None:
            await self.app(scope, receive, send)
        else:
            await response(scope, receive, send)
