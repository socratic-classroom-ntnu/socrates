"""The stances and reasons written beforehand for every topic of the built-in bank, in the four
languages. One file (practice_bank_stances.yaml), read and checked at startup with the bank itself:
a missing topic, a missing language or a shape an activity could not hold stops the service.

Each stance and reason is one entry holding its four texts, and its id is its place in the list, so
ids and order cannot differ between languages.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

import yaml
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.modules.llm_runtime.contracts import ActivityExpansion
from app.modules.llm_runtime.service import translation

STANCES_PATH = Path(__file__).with_name("practice_bank_stances.yaml")
MIN_REASONS = 8  # as the activity_expansion template asks of the AI


class Texts(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, str_strip_whitespace=True, strict=True)

    zh_hant: str = Field(alias="zh-Hant", min_length=1)
    zh_hans: str = Field(alias="zh-Hans", min_length=1)
    en: str = Field(min_length=1)
    es: str = Field(min_length=1)

    def read(self, locale: str) -> str:
        return str(getattr(self, locale.replace("-", "_").lower()))


class Entry(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    label: Texts
    description: Texts

    def read(self, entry_id: str, locale: str) -> dict[str, str]:
        return {
            "id": entry_id,
            "label": self.label.read(locale),
            "description": self.description.read(locale),
        }


class TopicStances(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    id: str
    tutor_goal: Texts
    probe_hints: list[Texts]
    stances: list[Entry]
    reasons: list[Entry] = Field(min_length=MIN_REASONS)

    def expansion(self, locale: str) -> ActivityExpansion:
        return ActivityExpansion.model_validate(
            {
                "stances": [s.read(f"s{n}", locale) for n, s in enumerate(self.stances, start=1)],
                "tutor_goal": self.tutor_goal.read(locale),
                "probe_hints": [hint.read(locale) for hint in self.probe_hints],
                "reasons": [r.read(f"r{n}", locale) for n, r in enumerate(self.reasons, start=1)],
            }
        )


# topic id → language → what an activity on that topic starts with
BankExpansions = dict[str, dict[str, ActivityExpansion]]


def load(topic_ids: Sequence[str], path: Path | None = None) -> BankExpansions:
    """Read and validate the file for exactly these topics; any problem raises ValueError."""
    source = path or STANCES_PATH
    raw = yaml.safe_load(source.read_text(encoding="utf-8"))
    if not isinstance(raw, list):
        raise ValueError(f"題庫立場檔要是一個清單：{source}")
    try:
        topics = [TopicStances.model_validate(entry) for entry in raw]
        expansions = {
            topic.id: {locale: topic.expansion(locale) for locale in translation.LOCALES}
            for topic in topics
        }
    except ValidationError as exc:
        raise ValueError(f"題庫立場檔不合法：{source}\n{exc}") from exc
    if [topic.id for topic in topics] != list(topic_ids):
        raise ValueError(f"題庫立場檔的題目與順序要和題庫相同：{source}")
    return expansions
