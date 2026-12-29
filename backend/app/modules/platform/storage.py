"""PostgreSQL durable state and exact transaction boundary.

Room row locks serialize a room's commands; separate rooms progress concurrently.
An event identifier is notified in the same transaction as its persistent event.
SQLite is solely a unit-test adapter; production uses PostgreSQL.
"""

from typing import Any
import hashlib
import json
import os
import time
from contextlib import contextmanager
from app.modules.platform.env import env_str
from sqlalchemy import (
    create_engine,
    event,
    text,
)
from sqlalchemy.exc import DisconnectionError
from sqlalchemy.orm import DeclarativeBase, sessionmaker


class Base(DeclarativeBase):
    pass


_ENGINE: Any = None
_FACTORY: Any = None
DEFAULT_PING_IDLE_SECONDS = 30.0


def _ping_idle_seconds() -> float:
    raw = env_str("SOCRATES_DB_PING_IDLE_SECONDS", "").strip()
    if not raw:
        return DEFAULT_PING_IDLE_SECONDS
    try:
        return float(raw)
    except ValueError:
        return DEFAULT_PING_IDLE_SECONDS


def _attach_idle_pre_ping(eng: Any, idle_seconds: float) -> None:
    """Ping pooled PostgreSQL connections only after they sit idle, avoiding an extra
    ``SELECT 1`` network round-trip on every active request checkout while keeping
    stale-connection recovery after idle periods or failovers."""

    @event.listens_for(eng, "connect")
    def _on_connect(_dbapi_conn: Any, conn_record: Any) -> None:
        conn_record.info["last_checkin"] = time.monotonic()

    @event.listens_for(eng, "checkin")
    def _on_checkin(_dbapi_conn: Any, conn_record: Any) -> None:
        conn_record.info["last_checkin"] = time.monotonic()

    @event.listens_for(eng, "checkout")
    def _on_checkout(dbapi_conn: Any, conn_record: Any, _conn_proxy: Any) -> None:
        last = conn_record.info.get("last_checkin")
        if last is None:
            return
        if idle_seconds > 0 and (time.monotonic() - last) < idle_seconds:
            return
        try:
            alive = eng.dialect.do_ping(dbapi_conn)
        except Exception as exc:  # noqa: BLE001
            raise DisconnectionError() from exc
        if not alive:
            raise DisconnectionError()


def configure(url: str | None = None, *, create: bool = False):
    global _ENGINE, _FACTORY
    from_environment = env_str(
        "CLASSROOM_DATABASE_URL",
        os.environ.get("DATABASE_URL", "postgresql+psycopg://socrates@localhost/socrates"),
    )
    resolved = url if url else from_environment
    kw: dict[str, Any] = {}
    if resolved.startswith("sqlite"):
        from sqlalchemy.pool import StaticPool

        kw.update(
            pool_pre_ping=True,
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
    else:
        kw.update(
            pool_pre_ping=False,
            pool_size=5,
            max_overflow=5,
            pool_timeout=10,
            pool_recycle=300,
        )
    _ENGINE = create_engine(resolved, **kw)
    if not resolved.startswith("sqlite"):
        _attach_idle_pre_ping(_ENGINE, _ping_idle_seconds())
    _FACTORY = sessionmaker(_ENGINE, expire_on_commit=False)
    if create:
        Base.metadata.create_all(_ENGINE)
    return _ENGINE


def engine():
    if _ENGINE is None:
        configure()
    return _ENGINE


@contextmanager
def transaction():
    engine()
    with _FACTORY.begin() as s:
        yield s


def digest(value) -> str:
    raw = (
        value
        if isinstance(value, str)
        else json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    )
    return hashlib.sha256(raw.encode()).hexdigest()


def notify(db, payload: dict, channel="socrates_classroom"):
    if db.bind.dialect.name == "postgresql":
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        if len(body.encode()) > 7400:
            raise ValueError("notification envelope budget")
        db.execute(
            text("SELECT pg_notify(:channel,:payload)"), {"channel": channel, "payload": body}
        )


def deepcopy_json(value):
    return json.loads(json.dumps(value))
