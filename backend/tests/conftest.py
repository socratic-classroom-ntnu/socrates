"""測試專用的資料庫隔離。

**這個區塊必須留在所有 `app.*` import 之前。** `app/modules/platform/db.py` 的 engine 是在 import
時就建立的，所以只有在那之前改寫 `DATABASE_URL`，測試才會連到自己的資料庫。

沒有這層隔離時，`_create_schema` 的 `drop_all` 會把開發用資料庫的表整個刪掉，
而 `alembic_version` 不在 `Base.metadata` 裡、不會被一起刪——於是重啟容器時
alembic 認為 migration 已套用而跳過，app 從此起不來。這個組合實際發生過。
"""

import os
from urllib.parse import urlsplit, urlunsplit

import pytest
from sqlalchemy import create_engine, text


def _to_test_database_url(url: str) -> str:
    parts = urlsplit(url)
    name = parts.path.lstrip("/")
    if name.endswith("_test"):
        return url
    return urlunsplit(parts._replace(path=f"/{name}_test"))


def _worker_database_url(url: str, worker: str | None) -> str:
    """pytest-xdist 的每個 worker 各用一個 *_test 資料庫。

    共用時，一個 worker 的 drop_all 會刪掉另一個 worker 正在用的表。
    """
    test_url = _to_test_database_url(url)
    if not worker:
        return test_url
    parts = urlsplit(test_url)
    name = parts.path.lstrip("/").removesuffix("_test")
    return urlunsplit(parts._replace(path=f"/{name}_{worker}_test"))


def _ensure_test_database(url: str) -> None:
    parts = urlsplit(url)
    admin_url = urlunsplit(parts._replace(path="/postgres"))
    name = parts.path.lstrip("/")
    admin = create_engine(admin_url, isolation_level="AUTOCOMMIT")
    try:
        with admin.connect() as conn:
            exists = conn.execute(
                text("select 1 from pg_database where datname = :name"), {"name": name}
            ).scalar()
            if not exists:
                conn.execute(text(f'create database "{name}"'))
    finally:
        admin.dispose()


_DEFAULT_URL = "postgresql+psycopg://socrates:socrates@localhost:5432/socrates"
# xdist 在每個 worker 行程裡設定 PYTEST_XDIST_WORKER（gw0、gw1…）；沒有平行跑時是 None。
_WORKER = os.environ.get("PYTEST_XDIST_WORKER")
_TEST_URL = _worker_database_url(os.environ.get("DATABASE_URL", _DEFAULT_URL), _WORKER)

# 機械守衛：規則只能降低犯錯率，擋得住的只有會當場失敗的檢查。
if not urlsplit(_TEST_URL).path.endswith("_test"):
    raise RuntimeError(f"測試只能對 *_test 資料庫執行，目前是 {_TEST_URL}")

os.environ["DATABASE_URL"] = _TEST_URL
_ensure_test_database(_TEST_URL)

# CI 讓 API 測試（client fixture）跑在基底 Postgres 資料庫上。平行時改用這個 worker 自己的
# 資料庫，否則各 worker 的 client fixture 會在同一個資料庫裡互相 drop_all。
# test_practice_concurrency 本來就把兩者設成同一個，它的防護也接受這種設定。
if _WORKER and os.environ.get("CLASSROOM_TEST_DATABASE_URL"):
    os.environ["CLASSROOM_TEST_DATABASE_URL"] = _TEST_URL

from sqlalchemy.orm import Session as OrmSession  # noqa: E402

from app.modules.platform.db import Base, engine  # noqa: E402
from app.modules.app_shell import models as _models  # noqa: E402,F401  所有模組的 ORM 先進 metadata
from app.modules.app_shell import wiring as _wiring  # noqa: E402,F401  跨模組 hook


@pytest.fixture(scope="session", autouse=True)
def _create_schema():
    assert str(engine.url).endswith("_test"), f"engine 指向非測試資料庫：{engine.url}"
    Base.metadata.create_all(engine)
    yield
    Base.metadata.drop_all(engine)


@pytest.fixture
def db():
    connection = engine.connect()
    transaction = connection.begin()
    session = OrmSession(bind=connection, join_transaction_mode="create_savepoint")
    try:
        yield session
    finally:
        session.close()
        transaction.rollback()
        connection.close()


@pytest.fixture(autouse=True)
def _group_mode_on_for_existing_tests(monkeypatch):
    """多人模式在正式環境預設關閉（後台 spec P7）；既有的多人模式測試照舊跑在「開啟」上。

    擋下的行為與預設值本身由 tests/admin 驗證（那裡的 fixture 會設回關閉）。
    """
    from dataclasses import replace

    from app.modules.platform import toggles

    monkeypatch.setitem(
        toggles.DB_TOGGLES, "group_mode", replace(toggles.DB_TOGGLES["group_mode"], default=True)
    )


def pytest_configure(config):
    config.addinivalue_line(
        "markers", "real_solo_floor: run with the real solo turn floor (MIN_SOLO_TURNS, fb024)"
    )
