"""Voice mode: one spoken exchange, through the same state machine and tutor as typing.

The voice model (Gemini Live) talks with the student; it decides nothing. Each exchange goes
through the typing path:

- What the student said is sent as an ordinary message, and the same tutor program runs on it
  (in parallel with the voice model's reply), so its observations and candidate summary, and
  policy.py's decision to ask for confirmation, are exactly those typing would get. What is
  stored on Socrates' side is what the student heard (the voice model's transcript), not the
  tutor's own reply text. That reply text is never heard, so the iron rules' script check skips it
  (the summary is still held to it), and what the student heard is stored even when the tutor's
  turn fails: it is kept as a pulled-back turn, nothing the tutor reported is used.
- At a confirmation point the backend offers (a scenario's summary, or the final summary), the
  next thing Socrates says is the readout built from that summary (voice_readout). The student's
  spoken answer is judged (voice_judge) and presses one of the two actions offered there, 對 or
  不太對 (voice_confirmation.decide); a summary reached at the message limit is only read: what
  was heard is kept, and the student acknowledges it on the card (keep_limit_readout). The relay
  no longer takes the final summary to voice (Fizzy 12/08); its point stays here for now.

``VoiceStep.say`` is what the voice model must say next, word for word; the relay hands it back
as ``spoken`` with the transcript of what was actually heard.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, Literal

from sqlalchemy import select

from app.modules.identity_access.repositories import Account
from app.modules.platform.errors import DomainError
from app.modules.platform.storage import transaction
from app.modules.solo_activity import attempt_machine as machine
from app.modules.solo_activity import service
from app.modules.solo_activity.contracts import ConfirmViewpointBody, SendMessageBody
from app.modules.solo_activity.repositories import SoloMessage
from app.modules.solo_activity.voice_cut import kept
from app.modules.solo_activity.voice_confirmation import decide
from app.modules.solo_activity.voice_judge import Judgment
from app.modules.solo_activity.voice_readout import (
    final_parts,
    final_readout,
    readout,
    summary_parts,
)

ASK_AGAIN = {
    "zh-Hant": "想確認一下，這樣整理對嗎？",
    "zh-Hans": "想确认一下，这样整理对吗？",
    "en": "Just to check: is that summary right?",
    "es": "Para confirmar: ¿el resumen es correcto?",
}


@dataclass(frozen=True)
class VoiceStep:
    # The attempt view after the step; None while a tutor call is still to be finished.
    view: dict[str, Any] | None
    # What Socrates says next, word for word (a readout or the question asked again).
    say: str | None = None
    # A tutor call to finish with finish_turn: the student's words went on as a message.
    tutor: dict[str, Any] | None = None
    # What service.finish_action needs after a confirmation: a next scenario or the final.
    follow: dict[str, Any] | None = None
    # The stored message holding what the student heard of the reply (finish_turn).
    reply_id: str | None = None


@dataclass(frozen=True)
class Point:
    """A summary the student is asked to confirm, as voice reads it."""

    kind: Literal["scenario", "final"]
    expected: str  # the readout
    parts: list[str]  # the summary's own texts the readout must carry
    summary: dict[str, Any]  # what the judging model reads
    digest: str
    # Reached at the message limit: only 對 is offered, so the summary is acknowledged, not asked.
    capped: bool = False


def locale_of(account: Account) -> str:
    return str(account.locale or service.DEFAULT_LOCALE)


def begin_turn(
    db: Any,
    account: Account,
    attempt_id: str,
    said: str,
    at: float,
    *,
    practice_clock: Callable[[], float] | None = None,
) -> dict[str, Any]:
    """Tx1 of one exchange: what the student said, as an ordinary message. ``room`` is how many
    more messages the scenario takes after it."""
    prepared: dict[str, Any] = service.begin_action(
        db,
        account,
        attempt_id,
        "send_message",
        SendMessageBody(text=said),
        at,
        practice_clock=practice_clock,
    )
    current = service._state(service._locked_attempt(db, account, attempt_id)).current
    room = machine.MESSAGE_LIMIT - 1 - current.turn_index
    return {**prepared, "account_id": account.id, "attempt_id": attempt_id, "room": room}


def set_summary_aside(
    db: Any, account: Account, attempt_id: str, at: float, *, seen: str | None = None
) -> dict[str, Any] | None:
    """The student went on talking without having heard the summary the attempt is at (it was
    analysed behind the conversation): it is taken back, never taken as answered. Unlike 再聊聊,
    which the student presses, nothing holds the next summary back: the sentence they went on with
    may bring it again. Returns the view then, or None when the attempt is at no scenario's
    summary; where 再聊聊 is not offered (the message limit) it raises SOLO_ACTION_UNAVAILABLE.
    ``seen`` is the digest of the last card the page was shown: only that summary counts as one the
    student had."""
    row = service._locked_attempt(db, account, attempt_id)
    if row.state != "confirming":
        return None
    # Written without begin_action, so what it checks first is checked here: the activity's end,
    # and that the student may still talk.
    service.ensure_available(db, account, attempt_id, "talk_more", at)
    a = service._state(row)
    digest = a.current.summary_digest or ""
    service._store(row, machine.withdraw_viewpoint(a, digest, seen=seen == digest))
    view: dict[str, Any] = service._attempt_view(db, row, at)
    return view


def keep_words(
    db: Any, account: Account, attempt_id: str, said: str, at: float
) -> dict[str, Any] | None:
    """An attempt waiting for 再試一次, or for a turn started elsewhere (再試一次 under way, another
    tab), takes no further message: a sentence already said is kept with the others and the next
    tutor call reads it. Returns the view then, or None when the attempt is not waiting."""
    row = service._locked_attempt(db, account, attempt_id)
    if row.state not in ("tutor_unavailable", "awaiting_tutor"):
        return None
    service._refuse_if_ended(db, row, at)
    meta = {service.KEPT: True}
    service._add_message(db, row, "student", said, meta=meta, locale=locale_of(account))
    view: dict[str, Any] = service._attempt_view(db, row, at)
    return view


def _add_reply(db: Any, row: Any, heard: str, *args: Any, **kwargs: Any) -> str | None:
    """What the student heard of a reply, as a tutor message; none when it was talked over before
    any of its text came."""
    if not heard.strip():
        return None
    service._add_message(db, row, "tutor", heard, *args, **kwargs)
    return str(_latest(db, row, "tutor").id)


async def finish_turn(prepared: dict[str, Any], heard: Awaitable[str]) -> VoiceStep:
    """The tutor call and the voice model's reply run together; then Tx2.

    ``heard`` resolves to the transcript of what the voice model said to the student.
    ``prepared["moved_on"]``, when given, says whether the student has already said more.
    """
    if "view" in prepared:
        await heard
        await service.ensure_prepared_attempt_visible(prepared)
        return VoiceStep(view=prepared["view"])
    # The student hears the voice model, never reply_text: only the summary is held to the script.
    tutor = service._call_tutor(prepared, unshown=("reply_text",))
    called, heard_text = await asyncio.gather(tutor, heard)
    placing: dict[str, Any] | None = None
    reply_id: str | None = None
    moved_on = prepared.get("moved_on") or (lambda: False)
    with transaction() as db:
        account = db.get(Account, prepared["account_id"])
        row = service._locked_attempt(db, account, prepared["attempt_id"])
        a = service._state(row)
        key = prepared["key"]
        refused = called is None and bool(prepared.get("refused"))
        if refused:
            service.mark_refused(db, row, list(prepared["message_texts"].values())[-1][0])
        # 再試一次 would answer a sentence the student has already gone on from.
        if refused and not heard_text.strip() and not moved_on():
            new = machine.apply_pulled_back_turn(a, key)
            if new is not None:
                reply = service.refused_reply(prepared)
                reply_id = _add_reply(db, row, reply, meta={service.REFUSED: True})
        elif called is None and not heard_text.strip() and not moved_on():
            new = machine.tutor_failed(a, key, "tutor_unavailable")
        elif called is None or called[1]:
            # Pulled back, or the tutor failed after the student already heard Socrates: what was
            # heard is kept, and nothing the tutor reported is used.
            in_danger = called is not None and service._in_danger(called[0])
            new = machine.apply_pulled_back_turn(a, key, in_danger=in_danger)
            if new is not None and (called is not None or heard_text.strip()):
                reply_id = _add_reply(db, row, heard_text)
        else:
            turn = called[0]
            new = service._apply_cited_turn(
                a, key, turn, prepared["message_texts"], prepared["reason_ids"]
            )
            if new is not None:
                reply_id = _add_reply(
                    db,
                    row,
                    heard_text,
                    turn.observations.model_dump(),
                    meta={"move": turn.move},
                )
                # Same as a typed turn: the flags go on the student's message and a stated
                # position is placed in the stance space.
                service._keep_flags(db, row, turn, prepared["message_texts"])
                placing = service._prepare_stance(db, row, new, turn, account, prepared["bindings"])
        if not refused and (called is None or called[1]):
            said_id = list(prepared["message_texts"].values())[-1][0]
            _judge_on_its_own(db.get(SoloMessage, said_id))
        if new is not None:
            new = service._without_draft_in_danger(db, row, new, prepared["message_texts"])
            service._store(row, new)
        view = service._attempt_view(db, row, service.now())
        found = point_of(db, account, prepared["attempt_id"], service.now())
        say = found.expected if found is not None else None
        step = VoiceStep(view=view, say=say, reply_id=reply_id)
    if placing is not None:
        _place_later(placing)
    service.judge_kept_later(row.id)
    return step


def give_up_turn(db: Any, account: Account, attempt_id: str, key: str) -> None:
    """The voice model never answered an exchange the browser has left: the turn is left as a
    failed tutor call leaves it, so 再試一次 is offered at once and the typed tutor answers it.
    Nothing changes when the turn is no longer the one waiting."""
    row = service._locked_attempt(db, account, attempt_id)
    new = machine.tutor_failed(service._state(row), key, "tutor_unavailable")
    if new is not None:
        service._store(row, new)
        # The turn's sentence: any stored after it was only kept, and is marked so already.
        said = [m for m in service._messages(db, row.id) if m.role == "student"]
        _judge_on_its_own([m for m in said if not (m.meta or {}).get(service.KEPT)][-1])


def _judge_on_its_own(message: Any) -> None:
    """No turn's flags will cover this sentence: it is judged as a kept one is
    (service.judge_kept_later), unless it has flags by then."""
    if message.flags is None:
        message.meta = {**(message.meta or {}), service.KEPT: True}


# Placements run beside the conversation, as a typed turn's run after its reply is shown: the
# relay does not wait for them. The set keeps each task referenced until it finishes.
placements: set[asyncio.Task[None]] = set()


def _place_later(placing: dict[str, Any]) -> None:
    task = asyncio.get_running_loop().create_task(service.write_deferred(placing))
    placements.add(task)
    task.add_done_callback(placements.discard)


_SHOWN = ("current_position", "reason_summary", "relevant_conditions", "principle_note")


def point_of(db: Any, account: Account, attempt_id: str, at: float) -> Point | None:
    """The confirmation point the attempt is at now, or None when it is at none."""
    row = service._locked_attempt(db, account, attempt_id)
    a = service._state(row)
    locale = locale_of(account)
    if a.state == "confirming" and a.current.candidate_summary:
        summary = a.current.candidate_summary
        return Point(
            kind="scenario",
            expected=readout(summary, locale),
            parts=summary_parts(summary),
            summary={key: summary.get(key) for key in _SHOWN},
            digest=a.current.summary_digest or "",
            capped="revise_viewpoint" not in machine.actions_for(a, at),
        )
    if a.state == "reflecting" and a.final.summary:
        final = service._student_final(a.final.summary)
        final.pop("points", None)
        for step in final["trajectory"]:
            step.pop("sources", None)
        return Point(
            kind="final",
            expected=final_readout(a.final.summary, locale),
            parts=final_parts(a.final.summary),
            summary=final,
            digest=a.final.digest or "",
        )
    return None


def _latest(db: Any, row: Any, role: str) -> Any:
    return db.scalar(
        select(SoloMessage)
        .where(SoloMessage.attempt_id == row.id, SoloMessage.role == role)
        .order_by(SoloMessage.seq.desc())
        .limit(1)
    )


def _note(db: Any, row: Any, audit: dict[str, Any]) -> None:
    """The judgment is kept on the student's answer: why it counted (or not) stays readable."""
    last = _latest(db, row, "student")
    if last is not None:
        last.meta = {**(last.meta or {}), "voice_confirmation": audit}
        db.flush()


def keep_limit_readout(
    db: Any, account: Account, attempt_id: str, point: Point, heard: str, at: float
) -> dict[str, Any]:
    """A summary at the message limit, read by voice: what the student heard is stored, and the
    attempt stays at the card, where the student presses 好，我知道了 as in text mode. If the student
    already pressed it while it was being read, the attempt has moved on and nothing is stored."""
    row = service._locked_attempt(db, account, attempt_id)
    service._refuse_if_ended(db, row, at)  # #212: nothing is written once the activity has ended
    now = point_of(db, account, attempt_id, at)
    if now is not None and now.kind == point.kind and now.digest == point.digest:
        _add_reply(db, row, heard)
    view: dict[str, Any] = service._attempt_view(db, row, at)
    return view


def cut_reply(
    db: Any, account: Account, attempt_id: str, message_id: str, cut: str
) -> dict[str, Any] | None:
    """The student talked over a reply of Socrates' after it was stored: it becomes the part they
    heard (``cut``). Only that message; None when it is not this attempt's."""
    row = service._locked_attempt(db, account, attempt_id)
    message = db.get(SoloMessage, message_id)
    if message is None or message.attempt_id != row.id or message.role != "tutor":
        return None
    message.text = cut
    db.flush()
    view: dict[str, Any] = service._attempt_view(db, row, service.now())
    return view


def answer(
    db: Any,
    account: Account,
    attempt_id: str,
    *,
    point: Point,
    spoken: str,
    heard: str,
    said: str,
    cut: bool = False,
    judgment: Judgment,
    asks: int,
    reads: int,
    at: float,
) -> VoiceStep:
    """The student's spoken answer to what Socrates just said at ``point``.

    ``spoken`` is what Socrates was asked to say (the readout, or the question asked again);
    ``heard`` the transcript of what the student heard of it, ``cut`` when the student talked over
    it (it is stored followed by 「⋯」; the judgment is made on ``heard`` alone).
    """
    now = point_of(db, account, attempt_id, at)
    if now is None or now.kind != point.kind or now.digest != point.digest:
        raise DomainError("SOLO_ACTION_UNAVAILABLE", 409)
    locale = locale_of(account)
    if spoken == ASK_AGAIN.get(locale, ASK_AGAIN["zh-Hant"]):
        faithful = True  # only asked again after the summary itself reached the student
    elif spoken == point.expected:
        faithful = judgment.faithful
    else:
        faithful = False  # words that are not this summary's readout
    step = decide(
        judgment.verdict, faithful=faithful, vetoed=judgment.vetoed, asks=asks, reads=reads
    )
    if point.kind == "final" and step == "withdraw":
        step = "not_confirmed"  # the final summary cannot be taken back, only written again
    audit = {**judgment.audit(), "faithful": faithful, "decision": step, "point": point.kind}
    row = service._locked_attempt(db, account, attempt_id)
    # #212: 再問一次／再讀一次 write without begin_action, so they check the end here like it does.
    service._refuse_if_ended(db, row, at)
    # What the student heard is stored as said, as typing stores the tutor's reply.
    _add_reply(db, row, kept(heard, cut))
    if step in ("ask_again", "read_again"):
        service._add_message(db, row, "student", said, meta={"voice_confirmation": audit})
        again = (
            point.expected if step == "read_again" else ASK_AGAIN.get(locale, ASK_AGAIN["zh-Hant"])
        )
        return VoiceStep(view=service._attempt_view(db, row, at), say=again)
    if step == "confirm":
        service._add_message(db, row, "student", said, meta={"voice_confirmation": audit})
        action = "confirm_viewpoint" if point.kind == "scenario" else "submit_reflection"
        out = service.begin_action(
            db, account, attempt_id, action, ConfirmViewpointBody(summary_digest=point.digest), at
        )
        return VoiceStep(view=out.get("view"), follow=None if "view" in out else out)
    if point.kind == "final":
        # 不太對 on the final summary: the answer is the student's feedback; it is written again,
        # or the attempt ends 未確認 the second time, as on the card.
        out = service.begin_action(
            db, account, attempt_id, "continue_reflection", SendMessageBody(text=said), at
        )
        _note(db, row, audit)
        return VoiceStep(view=out.get("view"), follow=None if "view" in out else out)
    if step == "not_confirmed":
        service.begin_action(db, account, attempt_id, "revise_viewpoint", None, at)
    else:
        a = service._state(row)
        service._store(row, machine.withdraw_viewpoint(a, point.digest, seen=True))
    # The answer goes on as the student's next message (stored by send_message).
    prepared = begin_turn(db, account, attempt_id, said, at)
    _note(db, row, audit)
    return VoiceStep(view=None, tutor=prepared)
