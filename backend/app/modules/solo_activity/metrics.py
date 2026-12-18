"""Teacher indicators from existing tutor judgements (PROMPT-DESIGN §4)."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, TypedDict

RECENT = 5
MARKS = ("danger_tendency", "malicious_off_topic")
REFLECTION = ("considered_counterpoint", "self_corrected")
EXTENSION = ("asked_question", "used_example", *REFLECTION)
STAGES = ("has_position", "has_reason", "reason_tested")


class Judged(TypedDict):
    message_id: str
    flags: dict[str, int]


@dataclass(frozen=True)
class Answer:
    message_id: str
    flags: dict[str, int] | None
    scenario_index: int = 0
    prompt_id: str | None = None
    move: str | None = None
    observations: dict[str, Any] | None = None

    @property
    def off_topic(self) -> bool:
        return bool(self.flags and self.flags["off_topic"])

    @property
    def behaviors(self) -> list[str]:
        f = self.flags
        if not f:
            return []
        if self.off_topic:
            return ["off_topic"]
        found = [key for key in ("gave_reason", *EXTENSION) if f[key]]
        if f["built_on_tutor"] and not f["low_effort"]:
            found.append("built_on_tutor")
        return found

    @property
    def stage(self) -> int | None:
        obs = self.observations
        if not self.flags or not obs or not all(k in obs for k in STAGES):
            return None
        for level, key in enumerate(STAGES):
            if not obs[key]:
                return level
        return len(STAGES)


def message_marks(flags: dict[str, int] | None) -> list[str]:
    """The marks (危險傾向／惡意離題) the tutor put on one student message, in MARKS order."""
    return [key for key in MARKS if flags and flags.get(key)]


def _rate(
    ids: list[str], total: int, *, count: int | None = None, empty: str = "no_data"
) -> dict[str, Any]:
    n = len(ids) if count is None else count
    return {
        "value": round(100 * n / total, 1) if total else None,
        "numerator": n,
        "denominator": total,
        "unavailable_reason": None if total else empty,
        "message_ids": ids,
    }


def _context(answers: Sequence[Answer]) -> dict[str, Any]:
    # A missing judgement breaks adjacency; never join the end of one question to the next.
    streak = longest = 0
    opportunities = 0
    recovered = []
    best: dict[int, tuple[int, str]] = {}
    challenges = []
    previous: Answer | None = None
    evidence = []
    for a in answers:
        if previous is None or previous.scenario_index != a.scenario_index:
            streak = 0
        elif previous.off_topic and a.flags:
            opportunities += 1
            if not a.off_topic:
                recovered.append(a.message_id)
        previous = a
        streak = streak + 1 if a.off_topic else 0
        longest = max(longest, streak)
        if a.move in ("challenge", "hypothetical"):
            challenges.append(a)
        stage = a.stage
        if stage is not None and (
            a.scenario_index not in best or stage > best[a.scenario_index][0]
        ):
            best[a.scenario_index] = (stage, a.message_id)
        evidence.append(
            {
                "message_id": a.message_id,
                "scenario_index": a.scenario_index,
                "prompt_id": a.prompt_id,
                "prompt_move": a.move,
                "judged": bool(a.flags),
                "behaviors": a.behaviors,
                "stage": stage,
                "position_shifted": bool((a.observations or {}).get("position_shifted")),
            }
        )

    recent = [a for a in answers[-RECENT:] if a.flags]
    return {
        "depth": _rate(
            [mid for level, mid in best.values() if level],
            len(STAGES) * len(best),
            count=sum(level for level, _ in best.values()),
        ),
        "reflection": _rate(
            [a.message_id for a in challenges if set(a.behaviors).intersection(REFLECTION)],
            sum(bool(a.flags) for a in challenges),
            empty="no_data" if challenges else "no_opportunity",
        ),
        "recent_distraction": _rate([a.message_id for a in recent if a.off_topic], len(recent)),
        "current_off_topic_streak": streak,
        "longest_off_topic_streak": longest,
        "recovery": _rate(recovered, opportunities, empty="no_opportunity"),
        "coverage": _rate([a.message_id for a in answers if a.flags], len(answers)),
        "evidence": evidence,
    }


def _reason_pair(recent: Sequence[Answer], answers: Sequence[Answer]) -> dict[str, Any] | None:
    """Locate evidence, without interpreting the student's reasons or comparing their meaning."""
    current = recent[-1].scenario_index
    window = {a.message_id for a in recent}
    eligible = []
    for a in reversed(answers):
        if not a.flags or a.scenario_index not in (current, current - 1):
            break
        if not a.off_topic and not a.flags["low_effort"]:
            eligible.append(a)
    eligible.reverse()
    reasons = [a for a in eligible if a.flags and a.flags["gave_reason"]]
    here = [a for a in reasons if a.scenario_index == current]
    here_ids = {a.message_id for a in here}
    for shift in reversed(eligible):
        if shift.message_id not in window or not (shift.observations or {}).get("position_shifted"):
            continue
        if here:
            index = eligible.index(shift)
            before = [a for a in eligible[:index] if a.message_id in here_ids]
            after = [a for a in eligible[index + 1 :] if a.message_id in here_ids]
            return {
                "kind": "position_shift",
                "message_ids": [a.message_id for a in [*before[-1:], shift, *after[:1]]],
                "shift_message_id": shift.message_id,
            }
    prior = [a for a in reasons if a.scenario_index == current - 1]
    new = [a for a in here if a.message_id in window]
    if prior and new:
        return {
            "kind": "adjacent_reasons",
            "message_ids": [prior[-1].message_id, new[0].message_id],
            "shift_message_id": None,
        }
    return None


def _discussion(
    answers: Sequence[Answer], current: int, judged_count: int, marks: list[str]
) -> dict[str, Any]:
    recent = [a for a in answers if a.scenario_index == current][-RECENT:]
    judged = [a for a in recent if a.flags]
    weak = [a.message_id for a in judged if a.off_topic or (a.flags and a.flags["low_effort"])]
    ready = (
        len(judged) >= 3
        and 100 * len(judged) >= 80 * len(recent)
        and 100 * judged_count >= 80 * len(answers)
        and bool(recent[-1].flags)
    )
    clear = ready and "danger_tendency" not in marks
    comparison = _reason_pair(recent, answers) if clear and len(weak) < 3 else None
    if comparison is not None:
        # Take the last two answers before deduplicating. Never backfill with older turns.
        comparison["context_message_ids"] = [
            a.message_id for a in recent[-2:] if a.message_id not in comparison["message_ids"]
        ]
    return {
        "scenario_index": current,
        "coverage": _rate([a.message_id for a in judged], len(recent)),
        "limited_responses": _rate(weak, len(judged)),
        "needs_support": len(weak) >= 3 if clear else None,
        "comparison": comparison,
    }


def dialogue_metrics(
    answers: Sequence[Answer],
    *,
    position_shifts: int,
    private: bool = False,
    current_scenario: int | None = None,
) -> dict[str, Any]:
    if not answers:
        return {"metrics": None, "marks": [], "mark_message_ids": []}
    judged = [a for a in answers if a.flags]
    marks = [key for key in MARKS if any(key in message_marks(a.flags) for a in judged)]
    metrics: dict[str, Any] = {
        "engagement": _rate(
            [a.message_id for a in judged if not a.off_topic and a.behaviors], len(judged)
        ),
        "distraction": _rate([a.message_id for a in judged if a.off_topic], len(judged)),
        "initiative": _rate(
            [a.message_id for a in judged if set(a.behaviors).intersection(EXTENSION)], len(judged)
        ),
        "position_shifts": position_shifts,
        "judged_messages": len(judged),
    }
    if private:
        # The group adapter supplies judged messages only. It cannot establish turn adjacency,
        # coverage, challenge opportunities or individual scenario stages.
        for name in ("engagement", "distraction", "initiative"):
            metrics[name]["message_ids"] = []
        metrics.update(
            depth=_rate([], 0, empty="missing_context"),
            reflection=_rate([], 0, empty="missing_context"),
        )
    else:
        metrics.update(_context(answers))
        metrics["elaboration"] = _rate(
            [
                a.message_id
                for a in judged
                if a.flags
                and not a.off_topic
                and not a.flags["low_effort"]
                and any(a.flags[k] for k in ("gave_reason", "used_example", *REFLECTION))
            ],
            len(judged),
        )
        metrics["low_effort"] = _rate(
            [a.message_id for a in judged if a.flags and a.flags["low_effort"]], len(judged)
        )
        if current_scenario is not None:
            metrics["discussion"] = _discussion(answers, current_scenario, len(judged), marks)
    return {
        "metrics": metrics,
        "marks": marks,
        "mark_message_ids": []
        if private
        else [a.message_id for a in judged if message_marks(a.flags)],
    }


def student_metrics(
    judged: Sequence[Judged], *, position_shifts: int, reason_tested: bool
) -> dict[str, Any]:
    """Group adapter. An attempt-wide reason_tested cannot identify a scenario's stage."""
    return dialogue_metrics(
        [Answer(**m) for m in judged], position_shifts=position_shifts, private=True
    )
