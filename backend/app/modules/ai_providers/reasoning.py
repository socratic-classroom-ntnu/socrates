"""思考強度（effort）：哪些模型能調低／中／高，以及一組連線選了哪一級。

Checked against the services' own documents on 2026-12-29:
- Anthropic `output_config.effort`: https://platform.claude.com/docs/en/build-with-claude/effort
- OpenAI `reasoning_effort` (Chat Completions) and `reasoning.effort` (Responses):
  https://developers.openai.com/api/docs/guides/reasoning
- Gemini `thinkingLevel`: https://aistudio.google.com/docs/thinking
- OpenRouter `reasoning.effort` and the model list's `reasoning.supported_efforts`:
  https://openrouter.ai/docs/use-cases/reasoning-tokens

A model counts as adjustable only when it takes all three levels, so none of the three choices is
one the service would refuse or quietly change. Anything not recognised is sent as before, without
an effort: an unknown parameter could make the connection fail.
"""

import re
from typing import Any

from app.modules.ai_providers.contracts import Effort

DEFAULT_EFFORT: Effort = "medium"
LEVELS: tuple[Effort, ...] = ("low", "medium", "high")

# OpenRouter routers that pick the upstream model per request: the model may be Gemini 4.
_OPENROUTER_ROUTERS = ("openrouter/auto", "openrouter/free")
# claude-opus-4-8, claude-haiku-4-5-20251001, anthropic/claude-sonnet-5.6; a date is no version.
_CLAUDE = re.compile(r"claude-(opus|sonnet|haiku|fable|mythos)-(\d{1,2})(?:[-.](\d{1,2}))?(?!\d)")
_CLAUDE_SINCE = {"opus": (4, 6), "sonnet": (4, 6), "haiku": (5, 5), "fable": (5, 0)}
# The general GPT-5 and later models and the o-series; not the pro, chat and codex variants, which
# take fewer levels or are not offered on Chat Completions.
_OPENAI = re.compile(
    r"(?:gpt-(?:[5-9]|\d{2,})(?:\.\d+)?(?:-(?:mini|nano|luna|terra|sol|astra))?|o1|o3|o3-mini|o4-mini)"
    r"(?:-\d{4}-\d{2}-\d{2})?"
)
_GEMINI_GENERATION = re.compile(r"gemini-(\d+)")


def _claude(model: str) -> bool:
    match = _CLAUDE.search(model)
    if match is None:
        return "claude-mythos-" in model
    family = "fable" if match[1] == "mythos" else match[1]
    return (int(match[2]), int(match[3] or 0)) >= _CLAUDE_SINCE[family]


def _gemini_4(model: str) -> bool:
    """Gemini 4 and later, which refuse a thinking budget; Gemini Helium is one without a number."""
    match = _GEMINI_GENERATION.search(model)
    return "gemini-helium" in model or (match is not None and int(match[1]) >= 4)


def _openrouter(model: str) -> bool:
    if model in _OPENROUTER_ROUTERS or model.startswith("@preset/"):
        return True
    vendor, _, name = model.partition("/")
    name = name.split(":", 1)[0]
    if vendor == "anthropic":
        return _claude(name)
    if vendor == "openai":
        return _OPENAI.fullmatch(name) is not None
    return _gemini_4(name)


def known_adjustable(adapter: str, model: str) -> bool:
    """What the model's id alone says; OpenRouter's own list, when we have it, wins."""
    model = model.strip().lower()
    if adapter == "openrouter":
        return _openrouter(model)
    if adapter == "anthropic":
        # Opus 4.5 takes effort here, but OpenRouter does not offer it.
        return _claude(model) or model.startswith("claude-opus-4-5")
    if adapter == "openai":
        return _OPENAI.fullmatch(model) is not None
    if adapter == "gemini":
        return _gemini_4(model)
    return False


def listed_adjustable(adapter: str, item: dict[str, Any]) -> bool:
    """Whether a model from the service's list takes the three levels. OpenRouter says so itself:
    `supported_efforts` null means every level, absent means effort cannot be chosen. Requests
    carry `require_parameters`, so the model must list `reasoning` too."""
    model = str(item.get("id") or "")
    reasoning = item.get("reasoning")
    if adapter != "openrouter" or not isinstance(reasoning, dict):
        # Routers have no `reasoning` of their own; the rest without one do not reason.
        return known_adjustable(adapter, model) and (
            adapter != "openrouter" or "reasoning" in (item.get("supported_parameters") or [])
        )
    if "reasoning" not in (item.get("supported_parameters") or []):
        return False
    if "supported_efforts" not in reasoning:
        return False
    efforts = reasoning["supported_efforts"]
    return efforts is None or (isinstance(efforts, list) and set(LEVELS) <= set(efforts))


# ---- 存在連線的 metadata 裡：選的強度，以及 OpenRouter 清單對這個模型的答案 ----


def metadata(effort: Effort, model: str, adjustable: bool | None) -> dict[str, Any]:
    """`effort_model` pins the answer to the model it was asked for: another model on the same
    connection (one question's own) is judged by its id."""
    known = None if adjustable is None else {"model": model, "adjustable": adjustable}
    return {"effort": effort, "effort_model": known}


def saved_effort(stored: dict[str, Any] | None) -> Effort:
    """The connection's level; one saved before there was a choice is medium."""
    value = (stored or {}).get("effort")
    return next((level for level in LEVELS if level == value), DEFAULT_EFFORT)


def is_adjustable(adapter: str, model: str, stored: dict[str, Any] | None) -> bool:
    known = (stored or {}).get("effort_model")
    if adapter == "openrouter" and isinstance(known, dict) and known.get("model") == model:
        return known.get("adjustable") is True
    return known_adjustable(adapter, model)


def effort_for(binding: dict[str, Any]) -> Effort | None:
    """The level to send with this call, or None: this model gets no effort."""
    stored = binding.get("metadata")
    adapter, model = str(binding.get("adapter")), str(binding.get("model") or "")
    return saved_effort(stored) if is_adjustable(adapter, model, stored) else None
