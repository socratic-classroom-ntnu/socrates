import json
from uuid import uuid4

from sqlalchemy import select

from app.modules.ai_providers import classroom_gateway
from app.modules.identity_access.repositories import Account
from app.modules.platform import storage
from tests.translation.fake import Translator


class FakeAI(Translator):
    """Translations from the scripted translator; every other call pops ``replies``."""

    def __init__(self):
        super().__init__()
        self.other: list = []
        self.replies: list = []

    async def __call__(self, binding, messages, schema, on_delta, **options):
        if getattr(schema, "__name__", "") == "ContentTranslationResult":
            return await super().__call__(binding, messages, schema, on_delta, **options)
        self.other.append(messages)
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return json.loads(json.dumps(reply)), {"provider": binding["adapter"]}


def install(monkeypatch) -> FakeAI:
    fake = FakeAI()
    monkeypatch.setattr(classroom_gateway, "generate", fake)
    return fake


def set_locale(username: str, locale: str) -> None:
    with storage.transaction() as db:
        account = db.scalar(select(Account).where(Account.username == username))
        account.locale = locale


def ok(response, status=200):
    assert response.status_code == status, response.text
    return response.json()


def translate(client, kind, owner_id, locale, force=False):
    return client.post(f"/api/v2/{kind}/{owner_id}/translations/{locale}", json={"force": force})


def cell(view, locale, field):
    [found] = [entry for entry in view["locales"] if entry["locale"] == locale]
    [value] = [f for f in found["fields"] if f["field"] == field]
    return value


def edit(client, kind, owner_id, locale, field, text, source_hash):
    body = {"fields": [{"field": field, "text": text, "source_hash": source_hash}]}
    return client.put(f"/api/v2/{kind}/{owner_id}/translations/{locale}", json=body)


def key() -> str:
    return uuid4().hex
