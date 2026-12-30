"""Public entry point of the llm_runtime module."""

from typing import Literal

from app.modules.llm_runtime.contracts import Citation, LocatedCitation, Observations

# Public surface for other modules (they import from service, not from these files).
from app.modules.llm_runtime.iron_rules import (  # noqa: E402
    IronRuleCheckFailed as IronRuleCheckFailed,
    IronRuleViolation as IronRuleViolation,
    check as check,
    fallback_text as fallback_text,
    guarded_generate as guarded_generate,
    in_script as in_script,
    leaks as leaks,
    rules_for as rules_for,
    screen_input as screen_input,
)
from app.modules.llm_runtime.prompts import (  # noqa: E402
    compile_program as compile_program,
)
from app.modules.llm_runtime.reply_flags import (  # noqa: E402
    BINARY_LESSON as BINARY_LESSON,
    clean_reply as clean_reply,
    strip_flags as strip_flags,
)
from app.modules.llm_runtime import evals as _evals  # noqa: E402
from app.modules.llm_runtime import translation as translation  # noqa: E402

# The eval set and its scorer, for the 後台 report (admin) as for tests/evals/run_evals.py.
EVAL_DEFAULT_LOCALE = _evals.DEFAULT_LOCALE
EVAL_MEASURES = _evals.MEASURES
load_eval_cases = _evals.load
eval_rate = _evals.rate
score_eval_case = _evals.score
eval_student_texts = _evals.student_texts


def should_advance(
    observations: "Observations",
    turn_count: int,
    turns_since_shift: int | None = None,
    turns_since_revise: int | None = None,
) -> bool:
    """The advance criteria (single source: llm_runtime/policy.py), looked up at call time."""
    from app.modules.llm_runtime import policy

    return policy.should_advance(
        observations,
        turn_count,
        turns_since_shift=turns_since_shift,
        turns_since_revise=turns_since_revise,
    )


def summary_draft_step(
    *, card_shown: bool, complete: bool, off_topic: bool, in_danger: bool
) -> Literal["replace", "keep", "clear"]:
    """Which summary the student may ask for (single source: llm_runtime/policy.py)."""
    from app.modules.llm_runtime import policy

    return policy.summary_draft_step(
        card_shown=card_shown, complete=complete, off_topic=off_topic, in_danger=in_danger
    )


def should_conclude(confirmed_scenarios: int, shifted_in_latest: bool) -> bool:
    """Whether the scenario sequence ends (single source: llm_runtime/policy.py)."""
    from app.modules.llm_runtime import policy

    return policy.should_conclude(confirmed_scenarios, shifted_in_latest)


def _utf16_length(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2


def locate_citation(citation: Citation, message_id: str, text: str) -> LocatedCitation | None:
    """Where a citation's quote sits in its message (text); None when it is not there.

    The one place offsets are made: they are UTF-16 code units, the unit of the public citation
    contract and of the frontend's strings, so nothing downstream converts them again.
    """
    index = text.find(citation.quote)
    if index < 0:
        return None
    start = _utf16_length(text[:index])
    end = start + _utf16_length(citation.quote)
    return LocatedCitation(message_id=message_id, quote=citation.quote, start=start, end=end)
