"""The translation tests run on the classroom app and its schema."""

import time

import pytest
from sqlalchemy import select

from app.modules.ai_providers.repositories import CallAudit
from app.modules.platform import interaction_log, storage
from app.modules.platform.repositories import InteractionEvent
from app.modules.platform.toggles import set_toggle

from tests.course_management.conftest import client  # noqa: F401
from tests.translation.helpers import install


@pytest.fixture
def ai(monkeypatch):
    return install(monkeypatch)


@pytest.fixture
def recording(client, monkeypatch):  # noqa: F811
    monkeypatch.setenv(interaction_log.KEY_ENV, "test-translation-log-key")
    since = time.time()
    with storage.transaction() as db:
        set_toggle(db, interaction_log.TOGGLE, True, "test", since)

    def rows():
        interaction_log.flush()
        with storage.transaction() as db:
            found = db.scalars(select(InteractionEvent).where(InteractionEvent.at >= since))
            events = [(e.name, e.outcome, e.data) for e in found]
            audits = db.scalars(select(CallAudit).where(CallAudit.created_at >= since))
            return events, [a.metadata_json for a in audits]

    yield rows
    with storage.transaction() as db:
        set_toggle(db, interaction_log.TOGGLE, False, "test", time.time())
