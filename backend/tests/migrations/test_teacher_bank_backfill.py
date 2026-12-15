"""0038 adds 個人題庫 and banks every teacher's existing activities once.

Not banked: deleted activities and activities in a student's 我的對話 course. Title and scenario
come from the draft, stripped the way Python's str.strip() does (newlines, full-width spaces);
one row per teacher per identical pair, timed by the newest of those activities.
"""

import json
import os
import subprocess
import sys
import uuid
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import pytest
from sqlalchemy import create_engine, text

BACKEND = Path(__file__).resolve().parents[2]


@pytest.fixture
def fresh_database_url():
    parts = urlsplit(os.environ["DATABASE_URL"])
    name = f"{parts.path.lstrip('/')}_teacher_bank_{uuid.uuid4().hex[:8]}"
    admin = create_engine(
        urlunsplit(parts._replace(path="/postgres")), isolation_level="AUTOCOMMIT"
    )
    with admin.connect() as conn:
        conn.execute(text(f'create database "{name}"'))
    try:
        yield urlunsplit(parts._replace(path=f"/{name}"))
    finally:
        with admin.connect() as conn:
            conn.execute(text(f'drop database if exists "{name}" with (force)'))
        admin.dispose()


def _upgrade(url: str, revision: str) -> None:
    result = subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", revision],
        cwd=BACKEND,
        env={**os.environ, "DATABASE_URL": url},
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr


def _account(conn, account_id):
    conn.execute(
        text(
            "insert into accounts (id, username, verified, created_at)"
            " values (:id, :id, true, 0)"
        ),
        {"id": account_id},
    )


def _course(conn, course_id, owner_id, code, practice_account_id=None):
    conn.execute(
        text(
            "insert into courses (id, owner_id, name, teacher_name, intro, goals, code,"
            " code_enabled, created_at, updated_at, practice_account_id)"
            " values (:id, :owner, '課', '老師', '', '', :code, true, 0, 0, :practice)"
        ),
        {"id": course_id, "owner": owner_id, "code": code, "practice": practice_account_id},
    )


def _activity(conn, activity_id, course_id, title, scenario, created_at, deleted=False):
    draft = {"title": title, "scenario": scenario, "starts_at": None, "ends_at": 2000.0}
    conn.execute(
        text(
            "insert into activities (id, course_id, title, draft, deleted, created_at,"
            " updated_at) values (:id, :course, :title, :draft, :deleted, :at, :at)"
        ),
        {
            "id": activity_id,
            "course": course_id,
            "title": title,
            "draft": json.dumps(draft, ensure_ascii=False),
            "deleted": deleted,
            "at": created_at,
        },
    )


def test_existing_activities_are_banked_once_per_teacher(fresh_database_url):
    _upgrade(fresh_database_url, "0037")
    engine = create_engine(fresh_database_url)
    try:
        with engine.begin() as conn:
            for account_id in ("t1", "t2", "system", "ming"):
                _account(conn, account_id)
            _course(conn, "c1", "t1", "AAAA1111")
            _course(conn, "c2", "t1", "BBBB2222")
            _course(conn, "c3", "t2", "CCCC3333")
            _course(conn, "p1", "system", "DDDD4444", practice_account_id="ming")
            _activity(conn, "a1", "c1", "電車", "五名工人。", 100)
            # Same pair after stripping, newer, in another course of the same teacher.
            _activity(conn, "a2", "c2", "　電車", "五名工人。\n", 300)
            _activity(conn, "a3", "c1", "說謊", "朋友問你。", 200)
            _activity(conn, "a4", "c1", "刪掉的", "不見了。", 400, deleted=True)
            _activity(conn, "a5", "c3", "電車", "五名工人。", 50)
            _activity(conn, "a6", "p1", "練習", "我的對話。", 500)

        _upgrade(fresh_database_url, "0038")

        with engine.connect() as conn:
            rows = conn.execute(
                text(
                    "select owner_id, title, scenario, banked_at from teacher_bank_items"
                    " order by owner_id, banked_at desc"
                )
            ).all()
    finally:
        engine.dispose()

    assert [tuple(row) for row in rows] == [
        ("t1", "電車", "五名工人。", 300.0),
        ("t1", "說謊", "朋友問你。", 200.0),
        ("t2", "電車", "五名工人。", 50.0),
    ]
