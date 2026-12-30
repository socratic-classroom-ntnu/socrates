"""Solo-activity attempts: transactions, the provider call, and the student's view.

An action that needs the tutor runs in three steps, like script_assist: Tx1 locks the attempt,
applies the pure transition, saves the student's message and prepares the provider request,
then commits; the provider is awaited outside any transaction, through the iron rules
(guarded_generate); Tx2 locks the attempt again and applies the result only if it is still
the one being waited for (AGENTS.md: 學生訊息先落地才呼叫 provider). The state machine itself
lives in attempt_machine.py.
"""

from __future__ import annotations

import asyncio
import logging
import time
import unicodedata
from dataclasses import asdict, fields, replace
from collections.abc import Callable
from typing import TYPE_CHECKING, Any, cast
from uuid import uuid4

from sqlalchemy import func, select, update

from app.modules.ai_providers.service import ProviderRefused, record_direct_call_audit
from app.modules.course_management import service as activities
from app.modules.solo_activity.tutor_chain import course_bindings
from app.modules.course_management.contracts import ActivityTimes, status
from app.modules.course_management.repositories import (
    Activity,
    ActivityRevision,
    Course,
    Enrollment,
)
from app.modules.identity_access.repositories import Account
from app.modules.llm_runtime.contracts import (
    Citation,
    FinalSummary,
    ScenarioExtension,
    SoloAfterSummaryTurn,
    SoloTutorTurn,
    StanceClassification,
)
from app.modules.llm_runtime.service import (
    compile_program,
    guarded_generate,
    locate_citation,
    translation,
)
from app.modules.platform.errors import DomainError
from app.modules.platform.rate_limit import enforce_rate_limit
from app.modules.platform.storage import transaction
from app.modules.solo_activity import attempt_machine as machine
from app.modules.solo_activity import practice_records
from app.modules.solo_activity import voice_selection
from app.modules.solo_activity.attempt_machine import (
    AFTER_SUMMARY_STATES,
    DONE_STATES,
    AttemptState,
    FinalProgress,
    Scenario,
    ScenarioProgress,
    is_done as is_done,
)
from app.modules.solo_activity.factor_catalog import clean_factors
from app.modules.solo_activity.repositories import SoloAttempt, SoloMessage, SoloSummarySource

# Public surface for other modules: the group class's analysis computes the same metrics.
from app.modules.solo_activity.metrics import (
    Judged as Judged,
    student_metrics as student_metrics,
)

# Runs work after the response (the route's BackgroundTasks): the final summary, and placing a
# stated position in the stance space. None runs it inline.
Defer = Callable[[dict], None]
STANCE_PROGRAM = "stance_classify"

if TYPE_CHECKING:
    from app.modules.solo_activity.contracts import (
        ConfirmViewpointBody,
        SendMessageBody,
    )

ROLE = "socratic_tutor"
PROGRAM = "solo_tutor"
# Writes the next scenario of a student's sequence; the first one is the teacher's text.
EXTENSION_PROGRAM = "scenario_extension"
# Writes the final summary of the whole attempt from its confirmed stages (O6).
FINAL_PROGRAM = "final_summary"
# Talks on with the student after the final summary is confirmed (O10).
AFTER_SUMMARY_PROGRAM = "solo_after_summary"
# The language a student's scenarios are written in when their account names none.
DEFAULT_LOCALE = "zh-Hant"
PROVIDER_TIMEOUT_SECONDS = 130
DEFAULT_TUTOR_GOAL = "協助學生照見自己的立場與理由。"
PRINCIPLE_HINTS = frozenset({"後果主義", "義務論", "混合"})
# The teacher's single input is the first scenario, shown to every student as written.
FIRST_SCENARIO_ID = "s1"
# translation_origin of a first scenario read as written for lack of a translation.
UNTRANSLATED = "untranslated"
# Actions in the spec's table whose transition is not built yet: offered, but answered 501.
NOT_READY: frozenset[str] = frozenset()
# States after every scenario is confirmed: the review step (R1) has begun. Talking on after the
# confirmed final summary (O10) is still the review's page.
REVIEW_STATES = frozenset({"reviewing", "awaiting_reflection_prompt", "reflecting"}) | DONE_STATES


def review_status(state: str) -> str:
    """The review as students and teachers see it: begun, or done once the attempt is (is_done)."""
    if is_done(state):
        return "completed"
    return "in_progress" if state in REVIEW_STATES else "not_started"


def final_status(row: SoloAttempt) -> str | None:
    """How a done attempt's final summary ended; None before that or when finished without."""
    if not is_done(row.state):
        return None
    return (row.final or {}).get("status")


def after_summary(meta: dict | None) -> bool:
    """A student's message, or the tutor's reply to it, after the confirmed final summary (O10).
    The teacher's rates never count it, and it changes no summary and no stance."""
    return bool((meta or {}).get("after_summary"))


# A scenario's status as the progress strip names it; anything else is still being talked over.
_BRIEF_STATUS = {"goal_met": "confirmed", "capped": "capped"}


def now() -> float:
    """Server clock for every attempt decision; tests replace this, never the request."""
    return time.time()


# ---- loading -------------------------------------------------------------------------------


def _published_activity(db, activity_id: str) -> tuple[Activity, ActivityRevision]:
    """Drafts and deleted activities are indistinguishable from missing ones."""
    activity = activities.get_activity(db, activity_id)
    revision = activities.current_revision(db, activity)
    if activity.published_at is None or revision is None:
        raise DomainError("ACTIVITY_NOT_FOUND", 404)
    return activity, revision


def _enrollment(
    db, account: Account, course: Course, missing: str, lock: bool = False
) -> Enrollment:
    """Only enrolled students; a course's teacher is not a student of it, except in the teacher's
    own 試答 course. lock holds the enrollment (shared) until the transaction ends, so a removal
    cannot slip in between."""
    lookup = activities.locked_enrollment if lock else activities.existing_enrollment
    found = lookup(db, account, course)
    own_trial = (
        course.practice_kind == activities.PRACTICE_TRIAL
        and course.practice_account_id == account.id
    )
    if found is None or (course.owner_id == account.id and not own_trial):
        raise DomainError(missing, 404)
    return found


def _status(activity: Activity, at: float) -> str:
    return status(cast(ActivityTimes, activity), at)


def _ended(activity: Activity, at: float) -> bool:
    """An ended activity (time up, or the teacher's 立即結束) takes no more answers, from anyone."""
    return _status(activity, at) == "ended"


def _own_attempt(db, activity_id: str, account_id: str) -> SoloAttempt | None:
    return db.scalar(
        select(SoloAttempt).where(
            SoloAttempt.activity_id == activity_id, SoloAttempt.account_id == account_id
        )
    )


def _locked_attempt(db, account: Account | None, attempt_id: str) -> SoloAttempt:
    """Someone else's attempt is indistinguishable from a missing one, for teachers too."""
    if account is None:
        raise DomainError("SOLO_ATTEMPT_NOT_FOUND", 404)
    practice_records.lock_for_attempt(db, account, attempt_id)
    row = db.scalar(
        select(SoloAttempt)
        .where(SoloAttempt.id == attempt_id, SoloAttempt.account_id == account.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if row is None:
        raise DomainError("SOLO_ATTEMPT_NOT_FOUND", 404)
    practice_records.ensure_visible(db, row)
    return row


def _known(cls: type, stored: dict) -> dict:
    """The stored fields this version knows: going back to it after a later version stored more
    (a new field per scenario, say) still reads every attempt."""
    names = {f.name for f in fields(cls)}
    return {key: value for key, value in stored.items() if key in names}


# ---- the provider declined ------------------------------------------------------------------
# A student message the provider refused to answer is marked in its meta. The student and the
# teacher still read it as written; every later model call gets OMITTED in its place, or one
# refusal would be followed by another. The tutor answers it with a fixed sentence.

REFUSED = "refused"
OMITTED = "（此則訊息略過）"
# The model's own care for a student in danger (L1) needs a reply from the model; a refusal gives
# none, so the fixed sentence points to a teacher too.
_REFUSED_REPLIES = {
    "zh-Hant": (
        "這個我不能幫忙，我們回到題目。",
        "對這一題，你現在的想法是什麼？",
        "如果你或身邊的人遇到危險，請直接告訴老師或信任的大人。",
    ),
    "zh-Hans": (
        "这个我不能帮忙，我们回到题目。",
        "对这一题，你现在的想法是什么？",
        "如果你或身边的人遇到危险，请直接告诉老师或信任的大人。",
    ),
    "en": (
        "I can't help with that one, so let's get back to the question.",
        "What do you think about it now?",
        "If you or someone near you is in danger, please tell a teacher or an adult you trust.",
    ),
    "es": (
        "Con eso no puedo ayudarte, así que volvamos a la pregunta.",
        "¿Qué piensas ahora sobre ella?",
        "Si tú o alguien cercano está en peligro, díselo a un profesor o a un adulto de confianza.",
    ),
}


def refused_reply(prepared: dict) -> str:
    locale = prepared["context"].get("output_locale")
    back, question, care = _REFUSED_REPLIES.get(locale) or _REFUSED_REPLIES["zh-Hant"]
    space = "" if back.endswith("。") else " "
    return space.join((back, question, care))


def _refused(message: SoloMessage) -> bool:
    return bool((message.meta or {}).get(REFUSED))


def _said(message: SoloMessage) -> str:
    """A message as a model may read it."""
    refused = message.role == "student" and _refused(message)
    return OMITTED if refused else message.text


def mark_refused(db, row: SoloAttempt, upto: str | None = None) -> None:
    """The student's messages the declined call was answering: those since the last reply, up to
    ``upto`` (the latest one the call was given)."""
    messages = _messages(db, row.id)
    if upto is not None:
        messages = messages[: [m.id for m in messages].index(upto) + 1]
    for message in reversed(messages):
        if message.role != "student" or message.scenario_index != messages[-1].scenario_index:
            break
        message.meta = {**(message.meta or {}), REFUSED: True}


def _state(row: SoloAttempt) -> AttemptState:
    return AttemptState(
        attempt_id=row.id,
        state=cast(Any, row.state),
        scenario_index=row.scenario_index,
        progress=tuple(
            ScenarioProgress(**_known(ScenarioProgress, entry)) for entry in row.progress
        ),
        pending_key=row.pending_key,
        pending_since=row.pending_since,
        notice=cast(Any, row.notice),
        final=FinalProgress(**_known(FinalProgress, row.final or {})),
    )


def _store(row: SoloAttempt, a: AttemptState) -> None:
    row.state = a.state
    row.scenario_index = a.scenario_index
    # Reassign the whole list: SQLAlchemy does not see in-place changes to a JSON column.
    row.progress = [asdict(entry) for entry in a.progress]
    row.pending_key = a.pending_key
    row.pending_since = a.pending_since
    row.notice = a.notice
    row.final = asdict(a.final)
    row.updated_at = time.time()


def _add_message(
    db,
    row: SoloAttempt,
    role: str,
    text: str,
    observations=None,
    meta=None,
    locale=None,
    *,
    created_at: float | None = None,
) -> None:
    """The attempt row is locked, so the next seq cannot race. ``locale`` is the language the
    student chose when writing; the text itself is kept exactly as written, never translated."""
    last = db.scalar(select(func.max(SoloMessage.seq)).where(SoloMessage.attempt_id == row.id))
    db.add(
        SoloMessage(
            attempt_id=row.id,
            seq=(last or 0) + 1,
            scenario_index=row.scenario_index,
            role=role,
            text=text,
            observations=observations,
            meta=meta,
            locale=locale,
            created_at=created_at,
        )
    )
    db.flush()


def _messages(db, attempt_id: str) -> list[SoloMessage]:
    return list(
        db.scalars(
            select(SoloMessage)
            .where(SoloMessage.attempt_id == attempt_id)
            .order_by(SoloMessage.seq)
        )
    )


# ---- views ---------------------------------------------------------------------------------


def practice_title(activity: Activity, row: SoloAttempt | None) -> str:
    """我的對話的題目名稱：跟黑板上的情境同一個語言，送出第一句後不再改（spec §10 M16）。
    早期的我的對話存的是整段情境，改顯示題庫的短標題。"""
    item = activities.practice_bank_item(activity.bank_item_id or "")
    written = activity.draft["scenario"]
    read = row.progress[0]["text"] if row is not None else written
    if item is not None and read != written:
        for locale in translation.LOCALES:
            if item.text(locale).body == read:
                return item.text(locale).title
    return activities.practice_display_title(item, activity.title, written)


def _titles(
    db, activity: Activity, course: Course, account: Account | None, row: SoloAttempt | None = None
) -> tuple[str, str]:
    """The activity's and the course's name as this account (a student, or the course's
    teacher on a page that only shows them) reads them. 我的對話 is not translated: the bank
    already has human translations and a dialogue keeps the words it began with. A 試答 reads as
    the activity would for a student."""
    locale = account.locale if account is not None else None
    if course.practice_kind == activities.PRACTICE_TRIAL:
        title = activities.translated(
            db, activities.TRANSLATION_ACTIVITY, activity.id, "title", activity.title, locale
        )
        if title == activity.title and translation.enabled():
            # A 題庫商店 topic has no translations of its own: the bank has it in every language.
            built_in = activities.practice_bank_match(title, activity.draft["scenario"])
            title = built_in[0].text(locale).title if built_in is not None else title
        return title, course.name
    if course.practice_account_id is not None:
        return practice_title(activity, row), course.name
    return (
        activities.translated(
            db, activities.TRANSLATION_ACTIVITY, activity.id, "title", activity.title, locale
        ),
        activities.translated(
            db, activities.TRANSLATION_COURSE, course.id, "name", course.name, locale
        ),
    )


def _original_titles(
    activity: Activity, course: Course, title: str, course_name: str
) -> dict[str, str | None]:
    """The names as the teacher wrote them, where _titles gave a translation: for 看原文."""
    return {
        "original_title": activity.title if title != activity.title else None,
        "original_course_name": course.name if course_name != course.name else None,
    }


def _attempt_view(db, row: SoloAttempt, at: float) -> dict:
    a = _state(row)
    activity = db.get(Activity, row.activity_id)
    course = db.get(Course, activity.course_id)
    student = db.get(Account, row.account_id)
    enrolled = activities.existing_enrollment(db, student, course)
    activity_title, course_name = _titles(db, activity, course, student, row)
    # The first scenario is the teacher's: a student who read it translated may see the original.
    # In 我的對話 every language of the bank is its own text, whichever it was opened in.
    original = None if _is_practice(course) else _content(db, row).get("scenario")
    reached = []
    # Scenarios after scenario_index never leave the server (AGENTS.md: 未進入的階段不回傳 title).
    for index, progress in enumerate(a.progress):
        if index > a.scenario_index:
            break
        reached.append(
            {
                "index": index,
                "id": progress.scenario_id,
                "text": progress.text,
                "change": progress.change,
                "answer": progress.answer,
                "status": progress.status,
                "confirmed_summary": progress.confirmed_summary,
                "capped_summary": progress.capped_summary,
                "lead": progress.lead,
                "original_text": None,
                "translation_origin": None,
                "text_lang": None,
                "original_lang": None,
            }
        )
        if index == 0 and original is not None and progress.text != original:
            reached[0]["original_text"] = original
            reached[0]["translation_origin"] = progress.translation_origin or "ai"
            reached[0]["text_lang"] = translation.guess_locale(progress.text)
            reached[0]["original_lang"] = translation.guess_locale(original)
        elif index == 0 and original is not None and progress.translation_origin == UNTRANSLATED:
            # A student who has since switched to the original's language lacks nothing.
            if not activities.reads_original(
                db,
                activities.TRANSLATION_ACTIVITY,
                activity.id,
                "scenario",
                original,
                student.locale,
            ):
                reached[0]["translation_origin"] = UNTRANSLATED
                reached[0]["text_lang"] = translation.guess_locale(original)
    confirming = a.state == "confirming"
    label = a.current.principle_label
    final = a.final
    # The summary while it waits for 對／不太對, and the one kept once completed with one.
    shown = final.summary if a.state == "reflecting" or final.status is not None else None
    return {
        "id": row.id,
        "activity_id": activity.id,
        "activity_title": activity_title,
        "course_id": course.id,
        "course_name": course_name,
        "display_name": enrolled.display_name if enrolled else "",
        "state": a.state,
        "scenario_index": a.scenario_index,
        "scenarios": reached,
        "messages": [
            {
                "id": m.id,
                "scenario_index": m.scenario_index,
                "role": m.role,
                "text": m.text,
                "created_at": m.created_at,
                "move": (m.meta or {}).get("move") if m.role == "tutor" else None,
                "revise_hint": (m.meta or {}).get("revise_hint") if m.role == "student" else None,
                "final_feedback": bool((m.meta or {}).get("final_feedback")),
                "after_summary": after_summary(m.meta),
                "locale": m.locale if m.role == "student" else None,
            }
            for m in _messages(db, row.id)
            if m.scenario_index <= a.scenario_index
        ],
        "candidate_summary": a.current.candidate_summary if confirming else None,
        "summary_digest": a.current.summary_digest if confirming else None,
        "principle_hint": label if confirming and label in PRINCIPLE_HINTS else None,
        "revising": a.current.revising,
        "rejected_summary": a.current.rejected_summary if a.current.revising else None,
        "notice": a.notice,
        "final_summary": _student_final(shown) if shown is not None else None,
        "final_digest": final.digest if a.state == "reflecting" else None,
        "final_status": final.status if is_done(a.state) else None,
        "final_revised": final.rejections > 0,
        "next_scenario_failed": final.next_scenario_failed,
        "writing_next_scenario": machine.writing_next_scenario(a, at),
        "after_summary_capped": machine.after_summary_capped(a),
        "available_actions": machine.actions_for(
            a, at, activity_ended=activity.deleted or _ended(activity, at)
        ),
        "voice_available": voice_selection.for_attempt(db, row).config is not None,
    }


def _student_final(summary: dict) -> dict:
    """What the student reads: never normalized_text (system comparisons only) or stance ids."""
    return {
        "points": summary["points"],
        "trajectory": [
            {key: step[key] for key in ("position", "shift_reason", "sources")}
            for step in summary["trajectory"]
        ],
        "final_position": summary["final_position"],
        "reasoning_style": summary["reasoning_style"],
        "open_question": summary["open_question"],
    }


def conclusion(row: SoloAttempt) -> tuple[str | None, bool]:
    """fb014: what a completed attempt concluded, in one line for 我的對話, and whether it is 未確認.

    The final summary counts only when the dialogue page shows it too (``final.status`` set):
    confirmed, or turned down twice and kept as 未確認. A summary the student turned down and
    then left (no status) is not their conclusion; then the last reached scenario's confirmed
    position, or the capped summary the student acknowledged.
    """
    if not is_done(row.state):
        return None, False
    a = _state(row)
    if a.final.summary and a.final.status is not None:
        return a.final.summary["final_position"] or None, a.final.status == "unconfirmed"
    for progress in reversed(a.progress[: a.scenario_index + 1]):
        summary = progress.confirmed_summary or progress.capped_summary
        if summary:
            return summary["current_position"] or None, False
    return None, False


def _attempt_brief(row: SoloAttempt, at: float) -> dict:
    """C2's progress: a status per scenario of the sequence so far, never any text."""
    a = _state(row)
    return {
        "id": row.id,
        "state": a.state,
        "scenario_index": a.scenario_index,
        "progress": [
            {
                "index": index,
                "status": _BRIEF_STATUS.get(entry.status, "in_dialogue"),
            }
            for index, entry in enumerate(a.progress)
            if index <= a.scenario_index
        ],
        # While the next scenario is written the review has not begun.
        "review_status": "not_started"
        if machine.writing_next_scenario(a, at)
        else review_status(a.state),
        "current_turn": a.current.turn_index,
    }


def activity_view(db, account: Account, activity_id: str, at: float) -> dict:
    try:
        activity, _ = _published_activity(db, activity_id)
    except DomainError as error:
        if error.code == "ACTIVITY_NOT_FOUND" and practice_records.is_deleted_for_owner(
            db, account.id, activity_id
        ):
            raise DomainError("PRACTICE_ACTIVITY_DELETED", 404) from error
        raise
    course = db.get(Course, activity.course_id)
    _enrollment(db, account, course, "ACTIVITY_NOT_FOUND")
    row = _own_attempt(db, activity.id, account.id)
    if row is not None:
        _follow_language(db, account, row)
    title, course_name = _titles(db, activity, course, account, row)
    return {
        "activity_id": activity.id,
        "title": title,
        "course_id": course.id,
        "course_name": course_name,
        "status": _status(activity, at),
        "starts_at": activity.starts_at,
        "ends_at": activity.ends_at,
        "attempt": _attempt_brief(row, at) if row is not None else None,
        "practice": course.practice_account_id is not None,
    }


def ensure_available(db, account: Account, attempt_id: str, action: str, at: float) -> None:
    """SOLO_ACTION_UNAVAILABLE unless the attempt offers this action now."""
    row = db.get(SoloAttempt, attempt_id)
    if row is None or row.account_id != account.id:
        raise DomainError("SOLO_ATTEMPT_NOT_FOUND", 404)
    practice_records.ensure_visible(db, row)
    _refuse_if_ended(db, row, at)
    if action not in machine.actions_for(_state(row), at):
        raise DomainError("SOLO_ACTION_UNAVAILABLE", 409)


def attempt_view(db, account: Account, attempt_id: str, at: float) -> dict:
    row = db.get(SoloAttempt, attempt_id)
    if row is None or row.account_id != account.id:
        raise DomainError("SOLO_ATTEMPT_NOT_FOUND", 404)
    practice_records.ensure_visible(db, row)
    _follow_language(db, account, row)
    return _attempt_view(db, row, at)


# ---- starting ------------------------------------------------------------------------------


def _is_practice(course: Course) -> bool:
    return course.practice_kind == activities.PRACTICE_DIALOGUE and (
        course.practice_account_id is not None
    )


def _scenario_in(
    db, activity: Activity, course: Course, original: str, locale: str | None, *, keep: bool
) -> Scenario:
    """The teacher's scenario in this language, from what is already written; the original where
    there is nothing, marked UNTRANSLATED unless it is in this language already. keep: the
    student is given it, so the teacher may no longer change it."""
    if _is_practice(course):
        item = activities.practice_bank_item(activity.bank_item_id or "")
        if item is None or original not in item.bodies():
            return Scenario(FIRST_SCENARIO_ID, original)
        return Scenario(FIRST_SCENARIO_ID, item.text(locale).body)
    find = activities.start_reading_translation if keep else activities.reading_translation
    read = find(db, activities.TRANSLATION_ACTIVITY, activity.id, "scenario", original, locale)
    if read is not None:
        return Scenario(FIRST_SCENARIO_ID, *read)
    if course.practice_kind == activities.PRACTICE_TRIAL and translation.enabled():
        # A 題庫商店 topic is tried in the bank's own words, without translations of its own.
        built_in = activities.practice_bank_match(activity.draft["title"], original)
        if built_in is not None:
            text = built_in[0].text(locale).body
            return Scenario(FIRST_SCENARIO_ID, text, "bank" if text != original else None)
    same = activities.reads_original(
        db, activities.TRANSLATION_ACTIVITY, activity.id, "scenario", original, locale
    )
    return Scenario(FIRST_SCENARIO_ID, original, None if same else UNTRANSLATED)


def _unanswered(row: SoloAttempt) -> bool:
    """Nothing said yet: the first scenario still follows the student's interface language."""
    return (
        row.state == "answering"
        and row.scenario_index == 0
        and row.progress[0].get("answer") is None
    )


def _give(row: SoloAttempt, scenario: Scenario) -> None:
    first = {
        **row.progress[0],
        "text": scenario.text,
        "translation_origin": scenario.translation_origin,
    }
    # A new list, as in _store. updated_at stays: reading is not answering.
    row.progress = [first, *row.progress[1:]]


def _given(row: SoloAttempt, scenario: Scenario) -> bool:
    """The label too: the same words may be read for another reason (who wrote them)."""
    first = row.progress[0]
    return (first["text"], first.get("translation_origin")) == (
        scenario.text,
        scenario.translation_origin,
    )


def _follow_language(db, account: Account, row: SoloAttempt) -> None:
    """Before the student reads the attempt. Written down, not only shown: the tutor, 查一查 and
    the teacher's page all take the scenario from the attempt."""
    if not _unanswered(row):
        return
    activity = db.get(Activity, row.activity_id)
    course = db.get(Course, activity.course_id)
    original = _content(db, row).get("scenario")
    if original is None:
        return
    wanted = _scenario_in(db, activity, course, original, account.locale, keep=False)
    if _given(row, wanted):
        return
    # The first message may be on its way: whichever holds the attempt first decides, and a
    # language switched meanwhile counts.
    row = _locked_attempt(db, account, row.id)
    db.refresh(account, ["locale"])
    if _unanswered(row):
        _give(row, _scenario_in(db, activity, course, original, account.locale, keep=True))
        db.flush()


def _keep_words_read(db, account: Account, row: SoloAttempt, shown: str | None) -> None:
    """With the first message, the attempt locked: the scenario stays in the words the page
    showed. Only this scenario's own words in one of its languages are taken."""
    if shown is None or not _unanswered(row) or row.progress[0]["text"].strip() == shown:
        return
    activity = db.get(Activity, row.activity_id)
    course = db.get(Course, activity.course_id)
    original = _content(db, row).get("scenario")
    if original is None:
        return
    if original.strip() == shown:
        same = _is_practice(course) or activities.reads_original(
            db, activities.TRANSLATION_ACTIVITY, activity.id, "scenario", original, account.locale
        )
        _give(row, Scenario(FIRST_SCENARIO_ID, original, None if same else UNTRANSLATED))
        return
    for locale in translation.LOCALES:
        found = _scenario_in(db, activity, course, original, locale, keep=False)
        if found.text.strip() == shown:
            _give(row, _scenario_in(db, activity, course, original, locale, keep=True))
            return


def start(db, account: Account, activity_id: str, at: float) -> dict:
    """Start or continue; one attempt per student per activity.

    The first attempt locks the revision in this transaction; lock_current_revision holds the
    activity row, so concurrent first starts run one after the other and the second finds the
    first's attempt.
    """
    activity, _ = _published_activity(db, activity_id)
    course = db.get(Course, activity.course_id)
    if course.practice_account_id is not None:
        if course.practice_account_id != account.id:
            raise DomainError("ACTIVITY_NOT_FOUND", 404)
        activities.lock_practice_course(db, course)
        activity, _ = _published_activity(db, activity_id)
    elif activities.live_course(db, course.id, "use") is None:
        raise DomainError("ACTIVITY_NOT_FOUND", 404)
    # Locked: a removal at the same moment must not leave an attempt without an enrollment.
    _enrollment(db, account, course, "ACTIVITY_NOT_FOUND", lock=True)
    row = _own_attempt(db, activity.id, account.id)
    if row is not None:
        _follow_language(db, account, row)
        return _attempt_view(db, row, at)
    if _status(activity, at) != "open":
        raise DomainError("ACTIVITY_NOT_OPEN", 409)
    revision = activities.lock_current_revision(db, activity.id)
    row = _own_attempt(db, activity.id, account.id)
    if row is not None:
        return _attempt_view(db, row, at)
    row = SoloAttempt(
        id=str(uuid4()), activity_id=activity.id, revision_id=revision.id, account_id=account.id
    )
    # Until the first message it follows the student's interface language (_follow_language).
    first = _scenario_in(
        db, activity, course, revision.content["scenario"], account.locale, keep=True
    )
    _store(row, machine.new_attempt(row.id, [first]))
    db.add(row)
    db.flush()
    return _attempt_view(db, row, at)


# ---- actions -------------------------------------------------------------------------------


def _content(db, row: SoloAttempt) -> dict:
    """The published content this attempt runs on: its own revision, never a later one."""
    revision = db.get(ActivityRevision, row.revision_id)
    return (revision.content if revision is not None else None) or {}


def _reason_ids(content: dict) -> list[str] | None:
    """The codes the tutor may tag a quotation with: the ids of the activity's own reasons, or
    None for an activity without a list, which keeps the catalog (factor_catalog)."""
    return [reason["id"] for reason in content.get("reason_space") or []] or None


def _student_locale(account: Account) -> str:
    return account.locale or DEFAULT_LOCALE


# How much of the dialogue so far a call is shown so that it does not ask the same thing again.
_ASKED_BEFORE = 40


def _dialogue(messages: list[SoloMessage]) -> list[dict[str, str]]:
    """What was asked and answered, oldest first; at most the last _ASKED_BEFORE messages."""
    return [{"role": m.role, "text": _said(m)} for m in messages[-_ASKED_BEFORE:]]


def _tutor_context(
    db, row: SoloAttempt, a: AttemptState, pending: machine.PendingTurn, locale: str, upto=None
) -> tuple[dict, dict]:
    """This scenario's text, this student's answer and this scenario's dialogue; the student's
    messages by the ref the summary quotes them with; and, from the second scenario on, the
    dialogue of the earlier ones, so that what was settled there is not asked again.

    output_locale is what the student reads in: the iron rules' script check holds the reply
    and the summary to its language and script (a zh-Hant reply has no Simplified characters).
    """
    progress = a.progress[pending.scenario_index]
    everything = [m for m in _messages(db, row.id) if upto is None or m.seq <= upto]
    messages = [m for m in everything if m.scenario_index == pending.scenario_index]
    earlier = [m for m in everything if m.scenario_index < pending.scenario_index]
    said = [m for m in messages if m.role == "student" and not _refused(m)]
    refs = {f"m{number}": m for number, m in enumerate(said, start=1)}
    content = _content(db, row)
    answer = progress.answer
    if messages and messages[0].role == "student" and _refused(messages[0]):
        answer = OMITTED
    context = {
        # Teacher keys (llm_runtime's TEACHER_KEYS): never screened as student input.
        "scenario": progress.text,
        # The activity's own goal once the teacher accepted a stance space (course-management).
        "tutor_goal": content.get("tutor_goal") or DEFAULT_TUTOR_GOAL,
        "answer": answer,
        # The first student message is the first answer, already given as answer.
        "history": [{"role": m.role, "text": _said(m)} for m in messages[1:]],
        "turn_index": pending.turn_index,
        "student_messages": [{"ref": ref, "text": m.text} for ref, m in refs.items()],
        "output_locale": locale,
    }
    # Keys only when they apply: the prompt ignores a missing key, as in the group dialogue.
    if earlier:
        context["earlier_dialogue"] = _dialogue(earlier)
    if content.get("reason_space"):  # a teacher key too
        context["reason_options"] = content["reason_space"]
    latest = next((m for m in reversed(messages) if m.role == "student"), None)
    hint = (latest.meta or {}).get("revise_hint") if latest is not None else None
    if hint is not None:
        context["revise_hint"] = hint
    return context, {ref: (m.id, m.text) for ref, m in refs.items()}


def _sent_meta(message: SendMessageBody, meta: dict) -> dict | None:
    """What is kept with a student's message: ``meta`` and the id the page sent it under."""
    if message.send_id is not None:
        meta = {**meta, "send_id": message.send_id}
    return meta or None


def _already_stored(db, row: SoloAttempt, body) -> bool:
    """The page sends a message again when the answer to it was lost; the attempt row is locked,
    so the first one is either stored by now or never will be."""
    send_id = getattr(body, "send_id", None)
    return send_id is not None and any(
        (m.meta or {}).get("send_id") == send_id for m in _messages(db, row.id)
    )


def _transition(db, row: SoloAttempt, a: AttemptState, action: str, body, at: float, locale: str):
    """The pure transition for one action; saves the student's message when there is one."""
    if action == "send_message":
        enforce_rate_limit(db, f"solo:{row.id}", 20, 60, error_code="RATE_LIMITED")
        message = cast("SendMessageBody", body)
        new, pending = machine.send_message(a, message.text, at, revise_hint=message.revise_hint)
        hint = {"revise_hint": message.revise_hint} if message.revise_hint is not None else {}
        meta = _sent_meta(message, hint)
        _add_message(db, row, "student", message.text, meta=meta, locale=locale, created_at=at)
        return new, pending
    if action == "retry":
        enforce_rate_limit(db, f"solo:{row.id}", 20, 60, error_code="RATE_LIMITED")
        return machine.retry(a, at)
    if action == "confirm_viewpoint":
        digest = cast("ConfirmViewpointBody", body).summary_digest
        return machine.confirm_viewpoint(a, digest), None
    if action == "revise_viewpoint":
        return machine.revise_viewpoint(a, at), None
    if action == "talk_more":
        return machine.talk_more(a), None
    if action == "refresh_summary":
        return machine.refresh_summary(a), None
    if action == "next_scenario":
        return machine.next_scenario(a), None
    if action == "submit_review":
        return machine.submit_review(a, at), None
    if action == "submit_reflection":
        digest = cast("ConfirmViewpointBody", body).summary_digest
        return machine.submit_reflection(a, digest), None
    if action in NOT_READY and action in machine.actions_for(a, at):
        raise DomainError("SOLO_STEP_NOT_READY", 501)
    raise DomainError("SOLO_ACTION_UNAVAILABLE", 409)


def _final_transition(
    db, row: SoloAttempt, a: AttemptState, action: str, body, at: float, locale: str
):
    """The two final-summary actions that ask for a summary: they return a final pending call."""
    enforce_rate_limit(db, f"solo:{row.id}", 20, 60, error_code="RATE_LIMITED")
    if action == "retry_reflection_prompt":
        return machine.retry_reflection_prompt(a, at)
    message = cast("SendMessageBody", body)
    if message.revise_hint is not None:
        raise DomainError("SOLO_REVISE_HINT_INVALID", 422)
    new, pending = machine.continue_reflection(a, at)
    # The sentence is the student's own words: kept, and quotable by the next summary.
    _add_message(
        db,
        row,
        "student",
        message.text,
        meta=_sent_meta(message, {"final_feedback": True}),
        locale=locale,
        created_at=at,
    )
    return new, pending


def _refuse_if_ended(db, row: SoloAttempt, at: float) -> None:
    """ACTIVITY_ENDED for any action once the activity has ended, before anything is saved; a
    deleted activity is a missing one (ACTIVITY_NOT_FOUND)."""
    activity = db.get(Activity, row.activity_id)
    if activity.deleted:
        raise DomainError("ACTIVITY_NOT_FOUND", 404)
    if _ended(activity, at):
        raise DomainError("ACTIVITY_ENDED", 409)


def begin_action(
    db,
    account: Account,
    attempt_id: str,
    action: str,
    body,
    at: float,
    *,
    practice_clock: Callable[[], float] | None = None,
) -> dict:
    """Tx1. Returns either the final view or what finish_action needs to call the provider.

    An ended or deleted activity refuses every action. A provider call already started before
    that still lands in Tx2: the student's message was accepted while the activity was open.
    """
    row = _locked_attempt(db, account, attempt_id)
    _refuse_if_ended(db, row, at)
    if _already_stored(db, row, body):
        return {"view": _attempt_view(db, row, at)}
    if action == "talk_after_summary" or (action == "retry" and row.state in AFTER_SUMMARY_STATES):
        return _begin_after_summary(db, row, account, action, body, at)
    if action in ("retry_reflection_prompt", "continue_reflection"):
        new, final_pending = _final_transition(
            db, row, _state(row), action, body, at, _student_locale(account)
        )
        if final_pending is None:
            _store(row, new)
            return {"view": _attempt_view(db, row, at)}
        return _prepare_final(db, row, new, final_pending, account, at)
    if action == "send_message":
        at = practice_records.ensure_first_message_allowed(
            db, account, row, at, clock=practice_clock
        )
        _keep_words_read(db, account, row, cast("SendMessageBody", body).scenario_text)
    new, pending = _transition(db, row, _state(row), action, body, at, _student_locale(account))
    if pending is None:
        _store(row, new)
        if action == "confirm_viewpoint" and new.state == "reviewing":
            if machine.wants_extension(new):
                prepared = _prepare_extension(db, row, new, account)
                if prepared is not None:
                    # Stored with the confirmation: a reload or a second tab waits for it too.
                    writing = machine.write_next_scenario(new, at)
                    _store(row, writing)
                    return {**prepared, "key": writing.pending_key}
            waiting, final_pending = machine.start_final(new, at)
            return _prepare_final(db, row, waiting, final_pending, account, at)
        return {"view": _attempt_view(db, row, at)}
    activity = db.get(Activity, row.activity_id)
    course = db.get(Course, activity.course_id)
    bindings = course_bindings(db, course, ROLE)
    if not bindings:
        failed = machine.tutor_failed(new, pending.key, "owner_provider_missing")
        _store(row, cast(AttemptState, failed))
        return {"view": _attempt_view(db, row, at)}
    _store(row, new)
    context, texts = _tutor_context(db, row, new, pending, _student_locale(account))
    messages, schema, _ = compile_program(db, PROGRAM, context)
    return {
        "attempt_id": row.id,
        "account_id": account.id,
        "key": pending.key,
        "bindings": bindings,
        "messages": messages,
        "schema": schema,
        "context": context,
        "message_texts": texts,
        "reason_ids": _reason_ids(_content(db, row)),
    }


def _prepare_extension(db, row: SoloAttempt, a: AttemptState, account: Account) -> dict | None:
    """What writing this student's next scenario needs; None when there is nobody to write it.

    Only this student's words in this scenario go in under a ref the model quotes by; the dialogue
    so far goes in with them, so that a scenario the tutor already posed is not written again.
    """
    activity = db.get(Activity, row.activity_id)
    course = db.get(Course, activity.course_id)
    bindings = course_bindings(db, course, ROLE)
    if not bindings:
        return None
    current = a.current
    messages = _messages(db, row.id)
    said = [
        m
        for m in messages
        if m.scenario_index == a.scenario_index and m.role == "student" and not _refused(m)
    ]
    refs = {f"m{number}": m for number, m in enumerate(said, start=1)}
    context = {
        # A teacher key, as in the tutor's context: the scenario is not student input.
        "scenario": current.text,
        "earlier_scenarios": [item.text for item in a.progress[: a.scenario_index]],
        "confirmed": _own_words(current.confirmed_summary),
        "dialogue": _dialogue(messages),
        "student_messages": [{"ref": ref, "text": m.text} for ref, m in refs.items()],
        "output_locale": account.locale or DEFAULT_LOCALE,
    }
    messages, schema, _ = compile_program(db, EXTENSION_PROGRAM, context)
    return {
        "extension": True,
        "attempt_id": row.id,
        "account_id": account.id,
        "bindings": bindings,
        "messages": messages,
        "schema": schema,
        "context": context,
        "message_texts": {ref: (m.id, m.text) for ref, m in refs.items()},
    }


async def ensure_prepared_attempt_visible(prepared: dict) -> None:
    # The teacher's activity-level radar also calls _call_program without an attempt.
    attempt_id = prepared.get("attempt_id")
    if attempt_id is None:
        return

    def check() -> None:
        with transaction() as db:
            row = db.get(SoloAttempt, attempt_id)
            if row is None or row.account_id != prepared["account_id"]:
                raise DomainError("SOLO_ATTEMPT_NOT_FOUND", 404)
            practice_records.ensure_visible(db, row)
            if prepared.get("extension"):
                # Writing a scenario may take several calls; each one renews the mark, so that
                # only a writer that is gone is ever stale.
                db.execute(
                    update(SoloAttempt)
                    .where(SoloAttempt.id == attempt_id, SoloAttempt.pending_key == prepared["key"])
                    .values(pending_since=now())
                )

    await asyncio.to_thread(check)


async def _call_program(prepared: dict, kind: str, schema, endpoint: str):
    """Each binding in order, every attempt audited. Returns (validated result, binding), or None
    when none of them gave a usable one: any failure is a missing result, never a stuck student."""

    async def no_delta(_):
        return None

    for binding in prepared["bindings"]:
        started = time.monotonic()
        try:
            result, audit = await asyncio.wait_for(
                guarded_generate(
                    binding,
                    prepared["messages"],
                    prepared["schema"],
                    no_delta,
                    kind=kind,
                    context=prepared["context"],
                    about=prepared.get("about"),
                    before_call=lambda: ensure_prepared_attempt_visible(prepared),
                ),
                PROVIDER_TIMEOUT_SECONDS,
            )
            validated = schema.model_validate(result)
        except Exception as exc:  # noqa: BLE001 — see the docstring
            if isinstance(exc, DomainError) and exc.code == "SOLO_ATTEMPT_NOT_FOUND":
                raise
            if isinstance(exc, ProviderRefused):
                prepared["refused"] = True
            reason = (
                getattr(exc, "reason", None)
                or getattr(exc, "code", None)
                or ("PROVIDER_TIMEOUT" if isinstance(exc, TimeoutError) else type(exc).__name__)
            )
            record_direct_call_audit(
                actor_id=prepared["account_id"],
                endpoint=endpoint,
                role=ROLE,
                binding=binding,
                state="FAILED",
                reason_code=str(reason),
                latency_ms=round((time.monotonic() - started) * 1000),
                format_errors=getattr(exc, "format_errors", None),
            )
            continue
        record_direct_call_audit(
            actor_id=prepared["account_id"],
            endpoint=endpoint,
            role=ROLE,
            binding=binding,
            state="READY",
            audit=audit,
        )
        return validated, binding
    return None


def _located(citations, texts: dict) -> list[dict]:
    """The citations that really sit in this student's messages, with where they sit."""
    located = []
    for citation in citations:
        message = texts.get(citation.message_ref)
        if message is None:
            continue
        found = locate_citation(Citation.model_validate(citation), message[0], message[1])
        if found is not None:
            located.append(found.model_dump())
    return located


def _apply_cited_turn(
    a: AttemptState,
    key: str,
    turn: SoloTutorTurn,
    texts: dict[str, tuple[str, str]],
    reason_ids: list[str] | None,
) -> AttemptState | None:
    """Keep a verified quotation and its teacher-only tags together across voice and text."""
    sources = []
    factors: list[list[str] | None] = []
    for citation in turn.summary.sources:
        located = _located([citation], texts)
        if located:
            sources.extend(located)
            factors.append(clean_factors(citation.factor_ids, reason_ids))
    return machine.apply_tutor_turn(a, key, turn, sources, factors)


def _same_text(text: str) -> str:
    """Scenario text compared loosely: width forms folded and whitespace ignored."""
    return "".join(unicodedata.normalize("NFKC", text).split())


def _repeats(scenario: str, context: dict) -> bool:
    """Whether a written scenario is the one just confirmed or an earlier one, word for word."""
    given = [context["scenario"], *context["earlier_scenarios"]]
    return _same_text(scenario) in {_same_text(text) for text in given}


async def _finish_extension(prepared: dict, defer: Defer | None = None) -> dict:
    """Write the scenario if it is still wanted; either way the student gets the current view.

    The call ran between two transactions, so the attempt is read again: only while it still
    carries this call's mark is anything stored. A student who has already moved on keeps what
    they have, and a scenario is stored at most once.
    """
    called = await _call_program(
        prepared, EXTENSION_PROGRAM, ScenarioExtension, "solo.scenario_extension"
    )
    if called is not None and _repeats(called[0].scenario, prepared["context"]):
        # A "next" scenario that is one the student already had changes nothing: ask once more.
        called = await _call_program(
            prepared, EXTENSION_PROGRAM, ScenarioExtension, "solo.scenario_extension"
        )
        if called is not None and _repeats(called[0].scenario, prepared["context"]):
            called = None
    with transaction() as db:
        account = db.get(Account, prepared["account_id"])
        row = _locked_attempt(db, account, prepared["attempt_id"])
        a = _state(row)
        # Moved on meanwhile (the mark went stale and the student took the review), or gone.
        if a.pending_key != prepared["key"]:
            return _attempt_view(db, row, now())
        if called is not None and machine.wants_extension(a):
            extension, binding = called
            sources = _located(extension.sources, prepared["message_texts"])
            if sources:  # a scenario that rests on none of the student's words is not written
                made_by = {"provider": binding.get("adapter"), "model": binding.get("model")}
                written = machine.extend(
                    a,
                    f"s{a.scenario_count + 1}",
                    extension.scenario,
                    extension.change.model_dump(),
                    sources,
                    made_by,
                    lead=extension.lead,
                )
                _store(row, written)
                return _attempt_view(db, row, now())
        # No next scenario: the review begins, and with it the final summary; the page says why.
        waiting, pending = machine.start_final(machine.next_scenario_failed(a), now())
        follow = _prepare_final(db, row, waiting, pending, account, now())
    return await finish_action(follow, defer)


async def _call_tutor(
    prepared: dict, unshown: tuple[str, ...] = ()
) -> tuple[SoloTutorTurn, bool] | None:
    """Each binding in order; every attempt is audited. None when all of them fail.

    The call goes through the iron rules: a reply that breaks them is generated once more,
    and a second failure is replaced by the role's pull-back sentence (docs/IRON-RULES.md).
    The flag says whether that happened; only the visible text is replaced, so the rest of
    such a reply must not be used. ``unshown`` names the fields the student will not see (voice
    reads its own reply, not reply_text): the language check skips them.
    """

    async def no_delta(_):
        return None

    for binding in prepared["bindings"]:
        started = time.monotonic()
        try:
            result, audit = await asyncio.wait_for(
                guarded_generate(
                    binding,
                    prepared["messages"],
                    prepared["schema"],
                    no_delta,
                    kind=PROGRAM,
                    context=prepared["context"],
                    unshown=unshown,
                    before_call=lambda: ensure_prepared_attempt_visible(prepared),
                ),
                PROVIDER_TIMEOUT_SECONDS,
            )
            turn = SoloTutorTurn.model_validate(result)
        except Exception as exc:  # noqa: BLE001 — any provider failure leaves the turn retryable
            if isinstance(exc, DomainError) and exc.code == "SOLO_ATTEMPT_NOT_FOUND":
                raise
            if isinstance(exc, ProviderRefused):
                prepared["refused"] = True
            reason = (
                getattr(exc, "reason", None)
                or getattr(exc, "code", None)
                or ("PROVIDER_TIMEOUT" if isinstance(exc, TimeoutError) else type(exc).__name__)
            )
            record_direct_call_audit(
                actor_id=prepared["account_id"],
                endpoint="solo.tutor",
                role=ROLE,
                binding=binding,
                state="FAILED",
                reason_code=str(reason),
                latency_ms=round((time.monotonic() - started) * 1000),
                format_errors=getattr(exc, "format_errors", None),
            )
            continue
        record_direct_call_audit(
            actor_id=prepared["account_id"],
            endpoint="solo.tutor",
            role=ROLE,
            binding=binding,
            state="READY",
            audit=audit,
        )
        return turn, audit.get("iron_rules", {}).get("outcome") == "fallback"
    return None


async def finish_action(prepared: dict, defer: Defer | None = None) -> dict:
    """Provider call, then Tx2. A result for a key no longer awaited changes nothing."""
    if "view" in prepared:
        return prepared["view"]
    if prepared.get("extension"):
        return await _finish_extension(prepared, defer)
    if prepared.get("after_summary"):
        return await _finish_after_summary(prepared)
    if prepared.get("final"):
        # Two model calls in one request (a scenario that could not be written, then the summary)
        # may outlast the ingress or the browser: the summary is written after the response, and
        # the page re-reads the attempt while it is awaiting_reflection_prompt.
        if defer is not None:
            await ensure_prepared_attempt_visible(prepared)
            defer(prepared)
            return prepared["waiting_view"]
        return await _finish_final(prepared)
    called = await _call_tutor(prepared)
    placing: dict | None = None
    with transaction() as db:
        account = db.get(Account, prepared["account_id"])
        row = _locked_attempt(db, account, prepared["attempt_id"])
        a = _state(row)
        key = prepared["key"]
        if called is None and prepared.get("refused"):
            # Declined, not down: a fixed reply, and the student talks on.
            mark_refused(db, row, list(prepared["message_texts"].values())[-1][0])
            new = machine.apply_pulled_back_turn(a, key)
            if new is not None:
                _add_message(db, row, "tutor", refused_reply(prepared), meta={REFUSED: True})
        elif called is None:
            new = machine.tutor_failed(a, key, "tutor_unavailable")
        elif called[1]:
            # Pulled back: show the pull-back sentence, keep nothing else from the reply.
            new = machine.apply_pulled_back_turn(a, key, in_danger=_in_danger(called[0]))
            if new is not None:
                _add_message(db, row, "tutor", called[0].reply_text)
        else:
            turn = called[0]
            new = _apply_cited_turn(a, key, turn, prepared["message_texts"], prepared["reason_ids"])
            if new is not None:
                _add_message(
                    db,
                    row,
                    "tutor",
                    turn.reply_text,
                    turn.observations.model_dump(),
                    meta={"move": turn.move},
                )
                _keep_flags(db, row, turn, prepared["message_texts"])
                placing = _prepare_stance(db, row, new, turn, account, prepared["bindings"])
        if new is not None:
            _store(row, _without_draft_in_danger(db, row, new, prepared["message_texts"]))
        view = _attempt_view(db, row, now())
    if placing is not None:
        if defer is not None:
            defer(placing)
        else:
            await write_stance(placing)
    if called is not None:
        judge_kept_later(row.id)
    return view


def _in_danger(turn: SoloTutorTurn | None) -> bool:
    return turn is not None and turn.flags.danger_tendency == 1


def _without_draft_in_danger(
    db, row: SoloAttempt, a: AttemptState, texts: dict[str, tuple[str, str]]
) -> AttemptState:
    """The turn's sentence, or one voice kept after it, may have been judged on its own before
    the reply came (judge_kept): with danger in it the reply's summary may not be asked for."""
    if a.current.summary_draft is None:
        return a
    said = [m for m in _messages(db, row.id) if m.role == "student"]
    ids = [m.id for m in said]
    since = said[ids.index(list(texts.values())[-1][0]) :]
    if any((m.flags or {}).get("danger_tendency") == 1 for m in since):
        return machine.drop_summary_draft(a, a.scenario_index)
    return a


def _keep_flags(
    db,
    row: SoloAttempt,
    turn: SoloTutorTurn | SoloAfterSummaryTurn,
    texts: dict[str, tuple[str, str]] | None = None,
) -> None:
    """The flags judge the latest student message the tutor was given (``texts``), so they are kept
    on that message: voice may have kept another sentence while the tutor was being called."""
    query = select(SoloMessage).where(
        SoloMessage.attempt_id == row.id, SoloMessage.role == "student"
    )
    if texts:
        query = query.where(SoloMessage.id == list(texts.values())[-1][0])
    latest = db.scalar(query.order_by(SoloMessage.seq.desc()).limit(1))
    # judge_kept may have been here first: a sentence is judged once, and its marks stay.
    if latest is not None and latest.flags is None:
        latest.flags = turn.flags.model_dump()


# A turn's flags judge only its latest sentence. Those voice only kept (voice_turns.keep_words), or
# whose spoken turn failed, was pulled back or was given up, are each judged here, on the dialogue
# up to the sentence.
KEPT = "voice_kept"
_judging: dict[str, asyncio.Task[None]] = {}  # by attempt id, one at a time


def judge_kept_later(attempt_id: str) -> None:
    if attempt_id not in _judging:
        task = asyncio.get_running_loop().create_task(_judge_kept(attempt_id))
        _judging[attempt_id] = task
        task.add_done_callback(lambda _: _judging.pop(attempt_id, None))


async def _judge_kept(attempt_id: str) -> None:
    """Only the flags are used; danger also takes away the summary the student could ask for
    (整理我的想法), as it does in a turn of its own. A failed or pulled-back call leaves the sentence unflagged for
    the next time."""
    try:
        tried: set[str] = set()
        while (found := _next_kept(attempt_id, tried)) is not None:
            message_id, prepared = found
            tried.add(message_id)
            called = await _call_tutor(prepared, unshown=("reply_text",))
            if called is None and prepared.get("refused"):
                with transaction() as db:
                    message = db.get(SoloMessage, message_id)
                    if message is not None:
                        message.meta = {**(message.meta or {}), REFUSED: True}
            if called is not None and not called[1]:
                with transaction() as db:
                    # The attempt first: a reply being stored now either sees these flags
                    # (_without_draft_in_danger) or has stored its summary for this to drop.
                    row = db.scalar(
                        select(SoloAttempt).where(SoloAttempt.id == attempt_id).with_for_update()
                    )
                    message = db.get(SoloMessage, message_id)
                    if row is not None and message is not None and message.flags is None:
                        message.flags = called[0].flags.model_dump()
                        if _in_danger(called[0]):
                            a = machine.drop_summary_draft(_state(row), message.scenario_index)
                            row.progress = [asdict(entry) for entry in a.progress]
    except Exception as failed:  # noqa: BLE001 — the type only: a database error carries the words
        logging.getLogger(__name__).warning("kept flags failed: %s", type(failed).__name__)


def _next_kept(attempt_id: str, tried: set[str]) -> tuple[str, dict] | None:
    with transaction() as db:
        for m in _messages(db, attempt_id):
            kept = (m.meta or {}).get(KEPT) and not _refused(m)
            if m.flags is None and kept and m.id not in tried:
                break
        else:
            return None
        row = db.get(SoloAttempt, attempt_id)
        account = db.get(Account, row.account_id)
        course = db.get(Course, db.get(Activity, row.activity_id).course_id)
        bindings = course_bindings(db, course, ROLE)
        if not bindings:
            return None
        a = _state(row)
        pending = machine.PendingTurn("", m.scenario_index, a.progress[m.scenario_index].turn_index)
        context, texts = _tutor_context(db, row, a, pending, _student_locale(account), m.seq)
        messages, schema, _ = compile_program(db, PROGRAM, context)
        return m.id, {
            "attempt_id": attempt_id,
            "account_id": account.id,
            "bindings": bindings,
            "messages": messages,
            "schema": schema,
            "context": context,
            "message_texts": texts,
        }


# ---- placing a stated position in the stance space (Ken 2) -----------------------------------


def _prepare_stance(
    db, row: SoloAttempt, a: AttemptState, turn: SoloTutorTurn, account: Account, bindings
) -> dict | None:
    """What placing the student's position needs, or None when there is nothing to place.

    Placed when the tutor first hears a position in a scenario and again whenever it reports a
    change of mind; only the student's words since the last placement go in.
    """
    content = _content(db, row)
    stances = content.get("stance_space")
    if not stances or not turn.observations.has_position:
        return None
    progress = a.current
    if progress.stances and not turn.observations.position_shifted:
        return None
    said = [
        m
        for m in _messages(db, row.id)
        if m.scenario_index == a.scenario_index and m.role == "student"
    ]
    placed = progress.stances[-1]["message_id"] if progress.stances else None
    ids = [m.id for m in said]
    if placed in ids:
        said = said[ids.index(placed) + 1 :]
    said = [m for m in said if not _refused(m)]
    if not said:
        return None
    context = {
        "narrative": content.get("scenario", progress.text),
        "stances": stances,
        "student_text": "\n".join(m.text for m in said),
        "output_locale": _student_locale(account),
    }
    messages, schema, _ = compile_program(db, STANCE_PROGRAM, context)
    return {
        "stance": True,
        "attempt_id": row.id,
        "account_id": account.id,
        "scenario_index": a.scenario_index,
        "message_id": said[-1].id,
        "stance_ids": [stance["id"] for stance in stances],
        "bindings": bindings,
        "messages": messages,
        "schema": schema,
        "context": context,
    }


async def write_stance(prepared: dict) -> None:
    """Record where the position sits. A failed call, no recognisable claim or an id outside the
    stance space records nothing: the earlier stances stay as they were."""
    called = await _call_program(
        prepared, STANCE_PROGRAM, StanceClassification, "solo.stance_classify"
    )
    with transaction() as db:
        account = db.get(Account, prepared["account_id"])
        row = _locked_attempt(db, account, prepared["attempt_id"])
        if called is None:
            return
        placed, _ = called
        if placed.stance_id is None or placed.stance_id not in prepared["stance_ids"]:
            return
        a = _state(row)
        index = prepared["scenario_index"]
        progress = a.progress[index]
        if any(item["message_id"] == prepared["message_id"] for item in progress.stances):
            return
        entry = {
            "stance_id": placed.stance_id,
            "confidence": placed.confidence,
            "message_id": prepared["message_id"],
            "at": now(),
        }
        # Two placements can run at once and finish in either order; the list follows the
        # messages, so a slower call for an earlier message goes before the later placement.
        stances = [*progress.stances, entry]
        seq = dict(
            db.execute(
                select(SoloMessage.id, SoloMessage.seq).where(
                    SoloMessage.id.in_([item["message_id"] for item in stances])
                )
            ).all()
        )
        stances.sort(key=lambda item: seq.get(item["message_id"], 0))
        updated = replace(progress, stances=stances)
        _store(row, replace(a, progress=(*a.progress[:index], updated, *a.progress[index + 1 :])))


async def write_deferred(prepared: dict) -> None:
    """The route's background work: a stance placement or the final summary."""
    try:
        if prepared.get("stance"):
            await write_stance(prepared)
        else:
            await write_final(prepared)
    except DomainError as refused:
        if refused.code != "SOLO_ATTEMPT_NOT_FOUND":
            raise


# ---- the final summary (O6) ---------------------------------------------------------------


def _own_words(summary: dict | None) -> dict | None:
    """A scenario's summary as a model reads it back: the located quotes are for people."""
    return None if summary is None else {k: v for k, v in summary.items() if k != "sources"}


def _for_model(summary: dict) -> dict:
    """A stored summary as the model reads it back: its own words, without the located quotes."""
    return {
        "points": [point["text"] for point in summary["points"]],
        "trajectory": [
            {"position": step["position"], "shift_reason": step["shift_reason"]}
            for step in summary["trajectory"]
        ],
        "final_position": summary["final_position"],
        "reasoning_style": summary["reasoning_style"],
        "open_question": summary["open_question"],
    }


def _prepare_final(
    db, row: SoloAttempt, waiting: AttemptState, pending: machine.PendingTurn, account, at: float
) -> dict:
    """What writing the final summary needs, or the view when there is nobody to write it.

    The material is every scenario the student reached with the summary they confirmed there,
    and all of this student's own words in this attempt, each under a ref the model quotes by.
    After 不太對 the summary turned down and the student's sentence on it go along as revision.
    """
    activity = db.get(Activity, row.activity_id)
    course = db.get(Course, activity.course_id)
    bindings = course_bindings(db, course, ROLE)
    if not bindings:
        _store(
            row,
            cast(
                AttemptState, machine.final_failed(waiting, pending.key, "owner_provider_missing")
            ),
        )
        return {"view": _attempt_view(db, row, at)}
    _store(row, waiting)
    everything = [m for m in _messages(db, row.id) if m.role == "student"]
    said = [m for m in everything if not _refused(m)]
    refs = {f"m{number}": m for number, m in enumerate(said, start=1)}
    context: dict[str, Any] = {
        # Each scenario is a teacher key (llm_runtime's TEACHER_KEYS), never screened as input.
        "scenarios": [
            _final_material(item) for item in waiting.progress[: waiting.scenario_index + 1]
        ],
        "student_messages": [{"ref": ref, "text": m.text} for ref, m in refs.items()],
        "output_locale": account.locale or DEFAULT_LOCALE,
    }
    rejected = waiting.final.summary
    if waiting.final.rejections and rejected is not None:
        feedback = [m for m in everything if (m.meta or {}).get("final_feedback")]
        student_says = _said(feedback[-1])
        context["revision"] = {"rejected": _for_model(rejected), "student_says": student_says}
    messages, schema, _ = compile_program(db, FINAL_PROGRAM, context)
    return {
        "final": True,
        "waiting_view": _attempt_view(db, row, at),
        "attempt_id": row.id,
        "account_id": account.id,
        "key": pending.key,
        "bindings": bindings,
        "messages": messages,
        "schema": schema,
        "context": context,
        "message_texts": {ref: (m.id, m.text) for ref, m in refs.items()},
    }


def _final_material(item: ScenarioProgress) -> dict[str, Any]:
    """One scenario as the final summary reads it. A capped one carries the summary the student saw
    and acknowledged under capped_summary: not confirmed, so the model gives it less weight."""
    material: dict[str, Any] = {
        "scenario": item.text,
        "confirmed": _own_words(item.confirmed_summary),
    }
    if item.status == "capped" and item.capped_summary is not None:
        material["capped_summary"] = _own_words(item.capped_summary)
    return material


def _stored_final(summary: FinalSummary, texts: dict) -> dict:
    """The summary as kept: every quote replaced by where it sits; quotes not found are dropped."""
    stored = summary.model_dump()
    for point, written in zip(stored["points"], summary.points, strict=True):
        point["sources"] = _located(written.sources, texts)
    for step, written_step in zip(stored["trajectory"], summary.trajectory, strict=True):
        step["sources"] = _located(written_step.sources, texts)
    return stored


async def write_final(prepared: dict) -> None:
    """The final summary after the response: an attempt that is gone (merged into an account,
    say) or a provider that fails leaves nothing to report; the student's page reads the result."""
    await _finish_final(prepared)


async def _finish_final(prepared: dict) -> dict:
    """Show the written summary if it is still awaited; a failure sends the student to the review."""
    called = await _call_program(prepared, FINAL_PROGRAM, FinalSummary, "solo.final_summary")
    with transaction() as db:
        account = db.get(Account, prepared["account_id"])
        row = _locked_attempt(db, account, prepared["attempt_id"])
        a = _state(row)
        key = prepared["key"]
        if called is None:
            if prepared.get("refused") and "revision" in prepared["context"]:
                # Likely the sentence about the summary: the next try is written without it.
                feedback = [
                    m for m in _messages(db, row.id) if (m.meta or {}).get("final_feedback")
                ]
                feedback[-1].meta = {**(feedback[-1].meta or {}), REFUSED: True}
            new = machine.final_failed(a, key, "tutor_unavailable")
        else:
            new = machine.apply_final_summary(
                a, key, _stored_final(called[0], prepared["message_texts"])
            )
        if new is not None:
            _store(row, new)
            if called is not None and new.final.summary is not None and new.final.digest:
                _keep_sources(db, row.id, new.final.digest, new.final.summary)
        return _attempt_view(db, row, now())


def _keep_sources(db, attempt_id: str, digest: str, summary: dict) -> None:
    """One row per located quote of the summary just kept (solo_summary_sources)."""
    for part, items in (
        ("point", summary.get("points") or []),
        ("step", summary.get("trajectory") or []),
    ):
        for item_index, item in enumerate(items):
            for seq, source in enumerate(item.get("sources") or []):
                db.add(
                    SoloSummarySource(
                        attempt_id=attempt_id,
                        summary_digest=digest,
                        part=part,
                        item_index=item_index,
                        seq=seq,
                        message_id=source["message_id"],
                        quote=source["quote"],
                        start=source["start"],
                        end=source["end"],
                    )
                )
    db.flush()


def summary_sources(db, attempt_id: str, digest: str) -> list[SoloSummarySource]:
    """The quotes of one kept summary, in the order the summary cites them."""
    return list(
        db.scalars(
            select(SoloSummarySource)
            .where(
                SoloSummarySource.attempt_id == attempt_id,
                SoloSummarySource.summary_digest == digest,
            )
            # "point" sorts before "step": the points' quotes, then the trajectory's, each in
            # item order and then in the order the item cites them.
            .order_by(SoloSummarySource.part, SoloSummarySource.item_index, SoloSummarySource.seq)
        )
    )


def kept_summary_sources(db, attempt_id: str) -> list[SoloSummarySource]:
    """The quotes of the attempt's last written summary: the one the student kept.

    The attempt's own digest is cleared once the student says 對 or 不太對, so it cannot find the
    rows afterwards (review on #213); the summary written last is the one that stands, because a
    summary written again after 不太對 always comes later than the one it replaces."""
    latest = db.scalar(
        select(SoloSummarySource.summary_digest)
        .where(SoloSummarySource.attempt_id == attempt_id)
        .order_by(SoloSummarySource.created_at.desc())
        .limit(1)
    )
    return summary_sources(db, attempt_id, latest) if latest is not None else []


def final_summaries(db, activity_id: str) -> list[dict]:
    """Every done attempt's kept final summary in this activity, for the radar.

    status says whether the student confirmed it or turned it down twice (unconfirmed);
    attempts finished without one are left out. Not a route: read inside solo-activity only.
    """
    rows = db.scalars(
        select(SoloAttempt)
        .where(SoloAttempt.activity_id == activity_id, SoloAttempt.state.in_(DONE_STATES))
        .order_by(SoloAttempt.created_at, SoloAttempt.id)
    )
    found = []
    for row in rows:
        final = FinalProgress(**_known(FinalProgress, row.final or {}))
        if final.status is None or final.summary is None:
            continue
        found.append(
            {
                "attempt_id": row.id,
                "account_id": row.account_id,
                "status": final.status,
                "summary": final.summary,
            }
        )
    return found


# ---- talking on after the confirmed final summary (O10) ------------------------------------


def _begin_after_summary(
    db, row: SoloAttempt, account: Account, action: str, body, at: float
) -> dict:
    """Tx1 of one message after the confirmed final summary, or of its retry. The student's message
    is stored first (AGENTS.md) and marked after_summary: it changes no summary and no stance."""
    enforce_rate_limit(db, f"solo:{row.id}", 20, 60, error_code="RATE_LIMITED")
    a = _state(row)
    locale = _student_locale(account)
    if action == "retry":
        new, pending = machine.retry(a, at)
    else:
        message = cast("SendMessageBody", body)
        if message.revise_hint is not None:
            raise DomainError("SOLO_REVISE_HINT_INVALID", 422)
        new, pending = machine.talk_after_summary(a, at)
        _add_message(
            db,
            row,
            "student",
            message.text,
            meta=_sent_meta(message, {"after_summary": True}),
            locale=locale,
            created_at=at,
        )
    activity = db.get(Activity, row.activity_id)
    bindings = course_bindings(db, db.get(Course, activity.course_id), ROLE)
    if not bindings:
        _store(
            row,
            cast(
                AttemptState,
                machine.after_summary_failed(new, pending.key, "owner_provider_missing"),
            ),
        )
        return {"view": _attempt_view(db, row, at)}
    _store(row, new)
    context = _after_summary_context(db, row, new, locale)
    messages, schema, _ = compile_program(db, AFTER_SUMMARY_PROGRAM, context)
    return {
        "after_summary": True,
        "attempt_id": row.id,
        "account_id": account.id,
        "key": pending.key,
        "bindings": bindings,
        "messages": messages,
        "schema": schema,
        "context": context,
    }


def _after_summary_context(db, row: SoloAttempt, a: AttemptState, locale: str) -> dict:
    """The scenarios the student reached, the summary they confirmed, and the talk since then."""
    talk = [m for m in _messages(db, row.id) if after_summary(m.meta)]
    return {
        # Each scenario is a teacher key (llm_runtime's TEACHER_KEYS), never screened as input.
        "scenarios": [{"scenario": item.text} for item in a.progress[: a.scenario_index + 1]],
        "final_summary": _for_model(a.final.summary) if a.final.summary else None,
        "history": [{"role": m.role, "text": _said(m)} for m in talk],
        "output_locale": locale,
    }


async def _finish_after_summary(prepared: dict) -> dict:
    """The reply, then Tx2: kept only while it is still the one awaited. The flags go on the
    student's message for 需要留意; nothing else of the attempt changes."""
    called = await _call_program(
        prepared, AFTER_SUMMARY_PROGRAM, SoloAfterSummaryTurn, "solo.after_summary"
    )
    with transaction() as db:
        account = db.get(Account, prepared["account_id"])
        row = _locked_attempt(db, account, prepared["attempt_id"])
        a = _state(row)
        key = prepared["key"]
        if called is None and prepared.get("refused"):
            mark_refused(db, row)
            new = machine.apply_after_summary_reply(a, key)
            if new is not None:
                meta = {"after_summary": True, REFUSED: True}
                _add_message(db, row, "tutor", refused_reply(prepared), meta=meta)
        elif called is None:
            new = machine.after_summary_failed(a, key, "tutor_unavailable")
        else:
            new = machine.apply_after_summary_reply(a, key)
            if new is not None:
                turn = called[0]
                _add_message(db, row, "tutor", turn.reply_text, meta={"after_summary": True})
                _keep_flags(db, row, turn)
        if new is not None:
            _store(row, new)
        return _attempt_view(db, row, now())
