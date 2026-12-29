"""The solo-activity state machine as pure functions: old state in, new state out, no I/O.

States, actions and transitions follow the design spec §4.5 table; only the first part of it
is reachable today. The student answers each scenario in their own words: there are no options.
An attempt walks a sequence of scenarios; the sequence is the length of ``progress`` and may
grow, so nothing here assumes the count is known when the attempt starts. Whether a scenario's
dialogue may move to confirmation is decided only by ``llm_runtime/policy.py``'s
``should_advance`` (AGENTS.md), called from ``apply_tutor_turn``; whether the sequence goes on
or ends after a confirmation is decided only by its ``should_conclude``, called from
``confirm_viewpoint``.

Turn counting matches the group personal dialogue: the call after the first answer is turn 0
(the opening follow-up), and each student message adds one. ``should_advance`` is given the turn
index as its completed-turn count, so its floor keeps turn 0 from ever confirming.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field, replace
from typing import Any, NamedTuple

from app.modules.llm_runtime.contracts import PersonalTutorTurn, SoloTutorTurn
from app.modules.llm_runtime.service import should_advance, should_conclude, summary_draft_step
from app.modules.platform.errors import DomainError
from app.modules.solo_activity.contracts import (
    ReviseHint,
    FinalStatus,
    ScenarioStatus,
    SoloAction,
    SoloNotice,
    SoloState,
)

# A provider call still pending after this long has lost its request; the student may retry.
STALE_SECONDS = 150
# Student messages per scenario, the first answer included.
MESSAGE_LIMIT = 40
# 不太對 on the final summary this many times in a row ends the attempt marked 未確認.
FINAL_REJECTIONS = 2
# Student messages after the confirmed final summary (O10).
AFTER_SUMMARY_LIMIT = MESSAGE_LIMIT

# After the final summary is confirmed the student may talk on (O10). The attempt is done in each
# of these states, exactly as in completed: finished, counted as finished, its summary and stance
# fixed. Only completed itself is closed to every action.
AFTER_SUMMARY_STATES: frozenset[str] = frozenset(
    {"talking_after_summary", "awaiting_after_summary", "after_summary_unavailable"}
)
DONE_STATES: frozenset[str] = frozenset({"completed"}) | AFTER_SUMMARY_STATES


def is_done(state: str) -> bool:
    """作答完成: the final summary confirmed (talking on after it included), or the attempt ended
    (finished without a summary, or the summary turned down twice). The one definition every
    count of finished attempts uses: the teacher's progress, analysis, roster and radar alike."""
    return state in DONE_STATES


_ACTIONS: dict[str, list[SoloAction]] = {
    "answering": ["send_message"],
    "tutor_unavailable": ["retry"],
    "in_dialogue": ["send_message"],
    # 繼續, 再聊聊 (talk_more), and 不太對 behind a small link.
    "confirming": ["confirm_viewpoint", "talk_more", "revise_viewpoint"],
    "between_scenarios": ["next_scenario"],
    # Write the final summary (again), or finish without one when it cannot be written.
    "reviewing": ["retry_reflection_prompt", "submit_review"],
    "reflecting": ["submit_reflection", "continue_reflection"],
    "talking_after_summary": ["talk_after_summary"],
    "after_summary_unavailable": ["retry"],
}


class Scenario(NamedTuple):
    """One scenario of the sequence: the text the student reads, shown verbatim."""

    scenario_id: str
    text: str
    # Set when the text is a translation of the teacher's: who wrote it (ai, teacher, bank).
    translation_origin: str | None = None


@dataclass(frozen=True)
class ScenarioProgress:
    scenario_id: str
    text: str
    # The student's first answer to this scenario, in their own words.
    answer: str | None = None
    turn_index: int = 0
    # How many times this turn's provider call has been retried; part of the pending key.
    tries: int = 0
    status: ScenarioStatus = "in_progress"
    candidate_summary: dict[str, Any] | None = None
    summary_digest: str | None = None
    principle_label: str | None = None
    # The student has left a summary card of this scenario, one they saw or heard, to talk on.
    # From then on each reply's summary is kept in summary_draft ({summary, source_factors, principle_label}) as policy.py's
    # summary_draft_step says, for 整理我的想法 (refresh_summary). Never part of any view.
    card_shown: bool = False
    summary_draft: dict[str, Any] | None = None
    # The turn whose observations last reported a position shift; policy.py holds confirmation.
    last_shift_turn: int | None = None
    confirmed_summary: dict[str, Any] | None = None
    # Teacher-only annotations, parallel to verified sources. Never part of the public summary.
    source_factors: list[list[str] | None] = field(default_factory=list)
    # 不太對 until the next student message; rejected_summary is the summary turned down.
    revising: bool = False
    rejected_summary: dict[str, Any] | None = None
    # The turn of the first student message after the latest 不太對; policy.py holds confirmation.
    last_revise_turn: int | None = None
    # When each 不太對 on this scenario's summary was pressed, oldest first. Only the teacher's
    # transcript reads it; the student's own view never carries it.
    rejected_at: list[float] = field(default_factory=list)
    # Only a written (not the teacher's) scenario: the one condition it changed, the student's
    # words it tests (message id and where the quote sits), and which provider and model wrote it.
    change: dict[str, str] | None = None
    sources: list[dict[str, Any]] | None = None
    generated_by: dict[str, Any] | None = None
    # Only a written scenario: what Socrates says to open it, after the scenario's text (the change,
    # tied to the viewpoint just confirmed, and the first-intuition question). None for the
    # teacher's scenario and for one written before openings existed.
    lead: str | None = None
    # A capped scenario's summary the student saw and acknowledged: never a confirmed viewpoint,
    # but the final summary may read it as such (O6).
    capped_summary: dict[str, Any] | None = None
    # Where the student's stated position sits in the stance space, oldest first: a change of
    # mind adds one and the earlier ones stay. {stance_id, confidence, message_id, at}; only the
    # teacher's transcript reads it.
    stances: list[dict[str, Any]] = field(default_factory=list)
    # Scenario.translation_origin, for the page's 機器翻譯／翻譯 label.
    translation_origin: str | None = None


@dataclass(frozen=True)
class FinalProgress:
    """The final summary of the whole attempt (O6), once the last scenario is confirmed.

    ``summary`` is the one shown, then the one kept: confirmed by the student, or the last one
    they turned down twice (status 未確認, "unconfirmed"). None when the student finished without.
    """

    summary: dict[str, Any] | None = None
    digest: str | None = None
    # 不太對 so far; each one writes the summary again until FINAL_REJECTIONS ends it.
    rejections: int = 0
    tries: int = 0
    status: FinalStatus | None = None
    # Talking on after the confirmed summary (O10): the student's messages so far, and how many
    # times the reply to the latest one has been asked for again. Neither touches the summary.
    talks: int = 0
    talk_tries: int = 0
    # The rule wanted another scenario and it could not be written: the student is told why the
    # review began.
    next_scenario_failed: bool = False


@dataclass(frozen=True)
class AttemptState:
    attempt_id: str
    state: SoloState
    scenario_index: int
    progress: tuple[ScenarioProgress, ...]
    pending_key: str | None = None
    pending_since: float | None = None
    notice: SoloNotice | None = None
    final: FinalProgress = FinalProgress()

    @property
    def current(self) -> ScenarioProgress:
        return self.progress[self.scenario_index]

    @property
    def scenario_count(self) -> int:
        return len(self.progress)


class PendingTurn(NamedTuple):
    key: str
    scenario_index: int
    turn_index: int


def new_attempt(attempt_id: str, scenarios: list[Scenario]) -> AttemptState:
    return AttemptState(
        attempt_id=attempt_id,
        state="answering",
        scenario_index=0,
        progress=tuple(
            ScenarioProgress(
                item.scenario_id, item.text, translation_origin=item.translation_origin
            )
            for item in scenarios
        ),
    )


def _is_complete(summary: dict[str, Any]) -> bool:
    """Both the position and the reason have words in them; blank space is not a word."""
    return all(str(summary.get(key, "")).strip() for key in ("current_position", "reason_summary"))


def _can_still_talk(current: ScenarioProgress) -> bool:
    """Whether the student may send another message in this scenario (the answer counts as one)."""
    return current.turn_index + 1 < MESSAGE_LIMIT


def after_summary_capped(a: AttemptState) -> bool:
    """Every student message after the confirmed final summary is used, whether or not the
    activity has ended since."""
    return a.final.talks >= AFTER_SUMMARY_LIMIT


def actions_for(a: AttemptState, now: float, activity_ended: bool = False) -> list[SoloAction]:
    """What the student may do now. Once the activity has ended nothing is offered, whatever
    state the attempt was left in: the student may only read what they wrote."""
    if activity_ended:
        return []
    if writing_next_scenario(a, now):
        return []
    if a.state in ("awaiting_tutor", "awaiting_reflection_prompt", "awaiting_after_summary"):
        stale = a.pending_since is not None and now - a.pending_since > STALE_SECONDS
        retry_action: SoloAction = (
            "retry_reflection_prompt" if a.state == "awaiting_reflection_prompt" else "retry"
        )
        return [retry_action] if stale else []
    if a.state == "talking_after_summary" and after_summary_capped(a):
        return []
    if a.state == "confirming" and not _can_still_talk(a.current):
        # 不太對 leads back to a dialogue with no message left in it: only confirming is offered.
        return ["confirm_viewpoint"]
    if a.state == "in_dialogue" and a.current.summary_draft is not None:
        return ["send_message", "refresh_summary"]
    return list(_ACTIONS.get(a.state, []))


def _require(a: AttemptState, action: SoloAction, now: float = 0.0) -> None:
    if action not in actions_for(a, now):
        raise DomainError("SOLO_ACTION_UNAVAILABLE", 409)


def _with_current(a: AttemptState, **changes: Any) -> tuple[ScenarioProgress, ...]:
    progress = list(a.progress)
    progress[a.scenario_index] = replace(a.current, **changes)
    return tuple(progress)


def _await(
    a: AttemptState, progress: tuple[ScenarioProgress, ...], now: float
) -> tuple[AttemptState, PendingTurn]:
    current = progress[a.scenario_index]
    key = f"{a.attempt_id}:{a.scenario_index}:{current.turn_index}:{current.tries}"
    waiting = replace(
        a,
        state="awaiting_tutor",
        progress=progress,
        pending_key=key,
        pending_since=now,
        notice=None,
    )
    return waiting, PendingTurn(key, a.scenario_index, current.turn_index)


def send_message(
    a: AttemptState, text: str, now: float, revise_hint: ReviseHint | None = None
) -> tuple[AttemptState, PendingTurn]:
    """One student message. The first one in a scenario is the answer, in the student's own words
    (kept as ``answer``); the opening follow-up it triggers is turn 0. While revising a message
    may say which part of the turned-down summary was wrong (revise_hint)."""
    _require(a, "send_message")
    current = a.current
    if a.state == "answering":
        if revise_hint is not None:
            raise DomainError("SOLO_REVISE_HINT_INVALID", 422)
        return _await(a, _with_current(a, answer=text, turn_index=0, tries=0), now)
    if revise_hint is not None and not current.revising:
        raise DomainError("SOLO_REVISE_HINT_INVALID", 422)
    # The first answer plus one message per completed turn.
    if not _can_still_talk(current):
        raise DomainError("SOLO_MESSAGE_LIMIT", 409)
    turn_index = current.turn_index + 1
    progress = _with_current(
        a,
        turn_index=turn_index,
        tries=0,
        revising=False,
        rejected_summary=None,
        last_revise_turn=turn_index if current.revising else current.last_revise_turn,
    )
    return _await(a, progress, now)


def retry(a: AttemptState, now: float) -> tuple[AttemptState, PendingTurn]:
    """Call the provider again for the same turn; a new key makes the old call's result stale."""
    _require(a, "retry", now)
    if a.state in AFTER_SUMMARY_STATES:
        return _await_after(a, replace(a.final, talk_tries=a.final.talk_tries + 1), now)
    return _await(a, _with_current(a, tries=a.current.tries + 1), now)


def summary_digest(
    attempt_id: str, scenario_index: int, turn_index: int, summary: dict[str, Any]
) -> str:
    raw = json.dumps(
        [attempt_id, scenario_index, turn_index, summary],
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(raw.encode()).hexdigest()[:32]


def _is_pending(a: AttemptState, key: str) -> bool:
    return a.state == "awaiting_tutor" and a.pending_key == key


def apply_tutor_turn(
    a: AttemptState,
    key: str,
    turn: PersonalTutorTurn | SoloTutorTurn,
    sources: list[dict[str, Any]] | None = None,
    source_factors: list[list[str] | None] | None = None,
) -> AttemptState | None:
    """The tutor's reply for ``key``; None when it is stale (another key or no longer waiting).

    ``sources`` are the summary's quotes as the caller located them in the student's messages;
    they replace the model's own references."""
    if not _is_pending(a, key):
        return None
    turn_index = a.current.turn_index
    last_shift = turn_index if turn.observations.position_shifted else a.current.last_shift_turn
    last_revise = a.current.last_revise_turn
    settled = replace(
        a,
        progress=_with_current(a, last_shift_turn=last_shift),
        pending_key=None,
        pending_since=None,
        notice=None,
    )
    advance = should_advance(
        turn.observations,
        turn_count=turn_index,
        turns_since_shift=None if last_shift is None else turn_index - last_shift,
        turns_since_revise=None if last_revise is None else turn_index - last_revise,
    )
    summary = {**turn.summary.model_dump(), "sources": sources or []}
    # A summary with a blank in it is never offered while there is still a message to talk with,
    # whatever the tutor reports (some models write "" until the student has said something).
    settled_view = advance and _is_complete(summary)
    # Out of messages without a settled view: the current summary goes to confirmation as capped,
    # blanks and all.
    capped = not settled_view and not _can_still_talk(a.current)
    if not settled_view and not capped:
        progress = _with_current(
            settled,
            candidate_summary=None,
            summary_digest=None,
            summary_draft=_next_draft(a.current, turn, summary, source_factors or []),
        )
        return replace(settled, state="in_dialogue", progress=progress)
    if capped:
        settled = replace(settled, progress=_with_current(settled, status="capped"))
    return _show_card(
        settled,
        summary,
        [] if capped else source_factors or [],
        turn.observations.principle_label,
    )


def _next_draft(
    current: ScenarioProgress,
    turn: PersonalTutorTurn | SoloTutorTurn,
    summary: dict[str, Any],
    source_factors: list[list[str] | None],
) -> dict[str, Any] | None:
    """The summary 整理我的想法 would show after this reply; None when it may not be asked for."""
    flags = turn.flags if isinstance(turn, SoloTutorTurn) else None
    step = summary_draft_step(
        # rejected_at: an attempt that turned its card down before card_shown was stored. Not
        # last_revise_turn: voice once set it for summaries taken back before anyone saw them.
        card_shown=current.card_shown or bool(current.rejected_at),
        complete=_is_complete(summary),
        off_topic=turn.guard != "on_topic" or (flags is not None and flags.off_topic == 1),
        in_danger=flags is not None and flags.danger_tendency == 1,
    )
    if step == "keep":
        return current.summary_draft
    if step == "clear":
        return None
    return {
        "summary": summary,
        "source_factors": source_factors,
        "principle_label": turn.observations.principle_label,
    }


def _show_card(
    a: AttemptState,
    summary: dict[str, Any],
    source_factors: list[list[str] | None],
    principle_label: str | None,
) -> AttemptState:
    """The scenario's summary card, under the digest its confirmation must carry."""
    progress = _with_current(
        a,
        candidate_summary=summary,
        source_factors=source_factors,
        summary_digest=summary_digest(
            a.attempt_id, a.scenario_index, a.current.turn_index, summary
        ),
        principle_label=principle_label,
        summary_draft=None,
    )
    return replace(a, state="confirming", progress=progress)


def refresh_summary(a: AttemptState) -> AttemptState:
    """整理我的想法: after 再聊聊 or 不太對 and at least one more exchange, the student asks for
    the card. It is the summary the tutor wrote with its latest reply; no model is called."""
    _require(a, "refresh_summary")
    draft = a.current.summary_draft
    assert draft is not None  # actions_for offers the action only with one
    return _show_card(a, draft["summary"], draft["source_factors"], draft["principle_label"])


def apply_pulled_back_turn(
    a: AttemptState, key: str, *, in_danger: bool = False
) -> AttemptState | None:
    """The reply for ``key`` broke the iron rules twice and was replaced by the pull-back
    sentence: nothing the model reported is trusted, so the scenario stays in dialogue.
    Only a sign of danger (``in_danger``) counts: the summary the student could ask for goes.
    None when it is stale."""
    if not _is_pending(a, key):
        return None
    settled = replace(a, pending_key=None, pending_since=None, notice=None)
    if in_danger:
        settled = replace(settled, progress=_with_current(settled, summary_draft=None))
    if not _can_still_talk(a.current):
        # No message left and nothing trustworthy to confirm: the scenario ends capped.
        capped = replace(
            settled,
            progress=_with_current(
                settled, status="capped", candidate_summary=None, summary_digest=None
            ),
        )
        return replace(capped, state=_after_confirmation(capped))
    progress = _with_current(settled, candidate_summary=None, summary_digest=None)
    return replace(settled, state="in_dialogue", progress=progress)


def tutor_failed(a: AttemptState, key: str, notice: SoloNotice) -> AttemptState | None:
    if not _is_pending(a, key):
        return None
    return replace(
        a, state="tutor_unavailable", pending_key=None, pending_since=None, notice=notice
    )


def confirm_viewpoint(a: AttemptState, digest: str) -> AttemptState:
    """Only the summary currently shown may be confirmed; an older one is stale."""
    _require(a, "confirm_viewpoint")
    current = a.current
    if digest != current.summary_digest:
        raise DomainError("SOLO_SUMMARY_STALE", 409)
    # A capped summary is only acknowledged: never a confirmed viewpoint, never goal_met.
    capped = current.status == "capped"
    progress = _with_current(
        a,
        status="capped" if capped else "goal_met",
        confirmed_summary=None if capped else current.candidate_summary,
        capped_summary=current.candidate_summary if capped else None,
        candidate_summary=None,
        summary_digest=None,
    )
    confirmed = replace(a, progress=progress)
    return replace(confirmed, state=_after_confirmation(confirmed))


def _after_confirmation(a: AttemptState) -> SoloState:
    """The rule decides whether the sequence ends; the list only says whether a next scenario
    exists. Until extended scenarios are produced there may be none even when the rule wants one,
    and the student then goes to the review rather than waiting for a scenario that is not coming.
    """
    confirmed = sum(item.status == "goal_met" for item in a.progress)
    if should_conclude(confirmed, shifted_in_latest=a.current.last_shift_turn is not None):
        return "reviewing"
    has_next = a.scenario_index + 1 < a.scenario_count
    return "between_scenarios" if has_next else "reviewing"


def wants_extension(a: AttemptState) -> bool:
    """After the last scenario's confirmation: the rule asks for another one, and none is left.

    The pure confirmation above sends such a student to the review; whoever can write a scenario
    asks this next, so a scenario that cannot be written costs the student nothing.
    """
    current = a.current
    if a.state != "reviewing" or a.scenario_index + 1 < a.scenario_count:
        return False
    if current.status != "goal_met":  # nothing confirmed to build on
        return False
    confirmed = sum(item.status == "goal_met" for item in a.progress)
    return not should_conclude(confirmed, shifted_in_latest=current.last_shift_turn is not None)


def write_next_scenario(a: AttemptState, now: float) -> AttemptState:
    """The scenario ``wants_extension`` asks for is being written: until it is stored, or given up,
    the review is not offered. The attempt stays ``reviewing``; ``pending_key`` marks the wait and
    names the one call whose scenario may be stored."""
    if not wants_extension(a):
        raise DomainError("SOLO_ACTION_UNAVAILABLE", 409)
    key = f"{a.attempt_id}:scenario:{a.scenario_count}"
    return replace(a, pending_key=key, pending_since=now, notice=None)


def writing_next_scenario(a: AttemptState, now: float) -> bool:
    """Whether the next scenario is still being written. A mark not renewed for STALE_SECONDS has
    lost its writer (the process died), and the attempt is an ordinary review again."""
    return (
        a.state == "reviewing"
        and a.pending_since is not None
        and now - a.pending_since <= STALE_SECONDS
    )


def extend(
    a: AttemptState,
    scenario_id: str,
    text: str,
    change: dict[str, str],
    sources: list[dict[str, Any]],
    generated_by: dict[str, Any],
    lead: str | None = None,
) -> AttemptState:
    """Append the written scenario and go straight into it: no stop between scenarios.

    The next scenario's dialogue starts from nothing, as ``next_scenario`` starts it; that action is
    left only for a next scenario that already existed when the last one was confirmed."""
    if not wants_extension(a):
        raise DomainError("SOLO_ACTION_UNAVAILABLE", 409)
    added = ScenarioProgress(
        scenario_id, text, change=change, sources=sources, generated_by=generated_by, lead=lead
    )
    return replace(
        a,
        state="answering",
        scenario_index=a.scenario_index + 1,
        progress=(*a.progress, added),
        pending_key=None,
        pending_since=None,
    )


def next_scenario_failed(a: AttemptState) -> AttemptState:
    """The scenario ``wants_extension`` asked for could not be written. The student still goes on
    to the review; this only keeps the reason, so the page can say it."""
    return replace(a, final=replace(a.final, next_scenario_failed=True))


def revise_viewpoint(a: AttemptState, now: float | None = None) -> AttemptState:
    """不太對: back to the dialogue; the turn count stays, so the floor is not reset.

    Each press adds its time to the scenario's ``rejected_at``; without a time nothing is added."""
    _require(a, "revise_viewpoint")
    progress = _with_current(
        a,
        candidate_summary=None,
        summary_digest=None,
        card_shown=True,
        revising=True,
        source_factors=[],
        rejected_summary=a.current.candidate_summary,
        rejected_at=a.current.rejected_at if now is None else [*a.current.rejected_at, now],
    )
    return replace(a, state="in_dialogue", progress=progress)


def talk_more(a: AttemptState) -> AttemptState:
    """再聊聊: back to the dialogue to talk the scenario over some more, without saying the summary
    is wrong. Unlike 不太對 nothing is recorded as turned down (no ``rejected_at``, no revising, no
    hint to pick), but the same hold applies: the next student message counts as the first one
    after it, so policy.py does not offer a summary again on the very next turn."""
    _require(a, "talk_more")
    progress = _with_current(
        a,
        candidate_summary=None,
        summary_digest=None,
        source_factors=[],
        card_shown=True,
        # The turn the student's next message will be: send_message's own turn_index + 1.
        last_revise_turn=a.current.turn_index + 1,
    )
    return replace(a, state="in_dialogue", progress=progress)


def withdraw_viewpoint(a: AttemptState, digest: str, *, seen: bool = False) -> AttemptState:
    """Voice mode only: the summary being read goes back unconfirmed, without counting as 不太對.

    The student did not hear it with its meaning intact (cut off, or read twice and bent), or had
    already gone on talking before it could be read. Nothing is recorded as turned down and the
    revise hold does not start; the dialogue goes on and policy.py decides as usual when to offer a
    summary again. Not an action the student is offered: the voice relay calls it after its own
    checks. Only the summary currently shown may be withdrawn. ``seen``: its card was on the page
    or it was being read, so the student may ask for it again after talking on (refresh_summary).
    """
    if a.state != "confirming":
        raise DomainError("SOLO_ACTION_UNAVAILABLE", 409)
    if digest != a.current.summary_digest:
        raise DomainError("SOLO_SUMMARY_STALE", 409)
    progress = _with_current(
        a,
        candidate_summary=None,
        summary_digest=None,
        source_factors=[],
        card_shown=a.current.card_shown or seen,
    )
    return replace(a, state="in_dialogue", progress=progress)


def drop_summary_draft(a: AttemptState, scenario_index: int) -> AttemptState:
    """A message of this scenario shows danger: no summary may be asked for until a later reply
    brings one. A card already on the page stays."""
    progress = list(a.progress)
    progress[scenario_index] = replace(progress[scenario_index], summary_draft=None)
    return replace(a, progress=tuple(progress))


def next_scenario(a: AttemptState) -> AttemptState:
    """The next scenario's dialogue starts from nothing: its own answer, turns and shift."""
    _require(a, "next_scenario")
    return replace(a, state="answering", scenario_index=a.scenario_index + 1)


def submit_review(a: AttemptState, now: float = 0.0) -> AttemptState:
    """After the last confirmed scenario the review is sent and the attempt is completed."""
    _require(a, "submit_review", now)
    return replace(a, state="completed", pending_key=None, pending_since=None)


# ---- the final summary (O6) ---------------------------------------------------------------


def _await_final(
    a: AttemptState, final: FinalProgress, now: float
) -> tuple[AttemptState, PendingTurn]:
    key = f"{a.attempt_id}:final:{final.rejections}:{final.tries}"
    waiting = replace(
        a,
        state="awaiting_reflection_prompt",
        final=replace(final, digest=None),
        pending_key=key,
        pending_since=now,
        notice=None,
    )
    return waiting, PendingTurn(key, a.scenario_index, final.rejections)


def start_final(a: AttemptState, now: float) -> tuple[AttemptState, PendingTurn]:
    """The review has begun: ask for the final summary. The service starts this, not the student."""
    if a.state != "reviewing":
        raise DomainError("SOLO_ACTION_UNAVAILABLE", 409)
    return _await_final(a, a.final, now)


def retry_reflection_prompt(a: AttemptState, now: float) -> tuple[AttemptState, PendingTurn]:
    """Write the final summary again after a failure; a new key makes the old call's result stale."""
    _require(a, "retry_reflection_prompt", now)
    return _await_final(a, replace(a.final, tries=a.final.tries + 1), now)


def _is_final_pending(a: AttemptState, key: str) -> bool:
    return a.state == "awaiting_reflection_prompt" and a.pending_key == key


def apply_final_summary(a: AttemptState, key: str, summary: dict[str, Any]) -> AttemptState | None:
    """The written summary for ``key`` is shown for confirmation; None when it is stale."""
    if not _is_final_pending(a, key):
        return None
    digest = summary_digest(a.attempt_id, -1, a.final.rejections, summary)
    return replace(
        a,
        state="reflecting",
        final=replace(a.final, summary=summary, digest=digest),
        pending_key=None,
        pending_since=None,
        notice=None,
    )


def final_failed(a: AttemptState, key: str, notice: SoloNotice) -> AttemptState | None:
    """No summary could be written: back to the review, where the student may try again."""
    if not _is_final_pending(a, key):
        return None
    return replace(a, state="reviewing", pending_key=None, pending_since=None, notice=notice)


def submit_reflection(a: AttemptState, digest: str) -> AttemptState:
    """對，確認 on the final summary: only the summary currently shown may be confirmed. The
    attempt is done (is_done), and the student may talk on after it (O10)."""
    _require(a, "submit_reflection")
    if digest != a.final.digest:
        raise DomainError("SOLO_SUMMARY_STALE", 409)
    confirmed = replace(a.final, digest=None, status="confirmed")
    return replace(a, state="talking_after_summary", final=confirmed)


def continue_reflection(a: AttemptState, now: float) -> tuple[AttemptState, PendingTurn | None]:
    """不太對: write the summary again, or, the second time in a row, end it as 未確認.

    The summary turned down last is kept either way, so the radar still has this student.
    """
    _require(a, "continue_reflection")
    final = replace(a.final, rejections=a.final.rejections + 1, tries=0)
    if final.rejections >= FINAL_REJECTIONS:
        ended = replace(final, digest=None, status="unconfirmed")
        return replace(a, state="completed", final=ended), None
    return _await_final(a, final, now)


# ---- talking on after the confirmed final summary (O10) ------------------------------------


def _await_after(
    a: AttemptState, final: FinalProgress, now: float
) -> tuple[AttemptState, PendingTurn]:
    key = f"{a.attempt_id}:after:{final.talks}:{final.talk_tries}"
    waiting = replace(
        a,
        state="awaiting_after_summary",
        final=final,
        pending_key=key,
        pending_since=now,
        notice=None,
    )
    return waiting, PendingTurn(key, a.scenario_index, final.talks)


def talk_after_summary(a: AttemptState, now: float) -> tuple[AttemptState, PendingTurn]:
    """One student message after the confirmed final summary. Only the conversation goes on: the
    summary, its status and every scenario's confirmed view and stance stay as they were."""
    _require(a, "talk_after_summary")
    return _await_after(a, replace(a.final, talks=a.final.talks + 1, talk_tries=0), now)


def _is_after_pending(a: AttemptState, key: str) -> bool:
    return a.state == "awaiting_after_summary" and a.pending_key == key


def apply_after_summary_reply(a: AttemptState, key: str) -> AttemptState | None:
    """The reply for ``key`` arrived: the student may talk on. None when it is stale."""
    if not _is_after_pending(a, key):
        return None
    return replace(
        a, state="talking_after_summary", pending_key=None, pending_since=None, notice=None
    )


def after_summary_failed(a: AttemptState, key: str, notice: SoloNotice) -> AttemptState | None:
    """No reply could be written; the student's message is kept and may be answered on retry."""
    if not _is_after_pending(a, key):
        return None
    return replace(
        a,
        state="after_summary_unavailable",
        pending_key=None,
        pending_since=None,
        notice=notice,
    )
