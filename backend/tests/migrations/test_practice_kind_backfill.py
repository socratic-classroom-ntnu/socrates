"""0039 marks every existing private course as a 我的對話 course; ordinary courses stay None.

Afterwards one account may hold one private course of each kind, but still only one per kind.
"""

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError

from tests.migrations.test_teacher_bank_backfill import (  # noqa: F401
    _account,
    _course,
    _upgrade,
    fresh_database_url,
)


def test_existing_private_courses_become_dialogue_courses(fresh_database_url):  # noqa: F811
    _upgrade(fresh_database_url, "0038")
    engine = create_engine(fresh_database_url)
    try:
        with engine.begin() as conn:
            for account_id in ("t1", "system", "ming"):
                _account(conn, account_id)
            _course(conn, "c1", "t1", "AAAA1111")
            _course(conn, "p1", "system", "BBBB2222", practice_account_id="ming")

        _upgrade(fresh_database_url, "0039")

        with engine.connect() as conn:
            kinds = dict(conn.execute(text("select id, practice_kind from courses")).all())
        assert kinds == {"c1": None, "p1": "dialogue"}

        with engine.begin() as conn:
            conn.execute(
                text(
                    "insert into courses (id, owner_id, name, teacher_name, intro, goals, code,"
                    " code_enabled, created_at, updated_at, practice_account_id, practice_kind)"
                    " values ('p2', 'system', '試答', '蘇格拉底', '', '', 'CCCC3333', false, 0, 0,"
                    " 'ming', 'trial')"
                )
            )
        with pytest.raises(IntegrityError), engine.begin() as conn:
            conn.execute(
                text(
                    "insert into courses (id, owner_id, name, teacher_name, intro, goals, code,"
                    " code_enabled, created_at, updated_at, practice_account_id, practice_kind)"
                    " values ('p3', 'system', '試答', '蘇格拉底', '', '', 'DDDD4444', false, 0, 0,"
                    " 'ming', 'trial')"
                )
            )
    finally:
        engine.dispose()
