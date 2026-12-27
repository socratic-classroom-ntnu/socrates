"""The translation tests run on the classroom app and its schema."""

import pytest

from tests.course_management.conftest import client  # noqa: F401
from tests.translation.helpers import install


@pytest.fixture
def ai(monkeypatch):
    return install(monkeypatch)
