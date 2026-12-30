"""Persistent solo-activity attempts and their messages.

One attempt per student per activity. ``progress`` holds one entry per scenario of the sequence so
far; the pure state machine in attempt_machine.py owns its shape.
"""

import time
from uuid import uuid4

from sqlalchemy import (
    JSON,
    Boolean,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
    event,
)
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.orm.attributes import set_committed_value

from app.modules.llm_runtime.service import clean_reply
from app.modules.platform.storage import Base


class SoloAttempt(Base):
    __tablename__ = "solo_attempts"
    __table_args__ = (
        UniqueConstraint("activity_id", "account_id", name="uq_solo_attempts_activity_account"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    activity_id: Mapped[str] = mapped_column(String(36), ForeignKey("activities.id"), index=True)
    revision_id: Mapped[str] = mapped_column(String(36), ForeignKey("activity_revisions.id"))
    account_id: Mapped[str] = mapped_column(String(36), ForeignKey("accounts.id"), index=True)
    state: Mapped[str] = mapped_column(String(40))
    scenario_index: Mapped[int] = mapped_column(Integer, default=0)
    progress: Mapped[list] = mapped_column(JSON, default=list)
    pending_key: Mapped[str | None] = mapped_column(String(200), nullable=True)
    pending_since: Mapped[float | None] = mapped_column(Float, nullable=True)
    notice: Mapped[str | None] = mapped_column(String(40), nullable=True)
    # The final summary step (attempt_machine.FinalProgress); None on rows saved before O6.
    final: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[float] = mapped_column(Float, default=time.time)
    updated_at: Mapped[float] = mapped_column(Float, default=time.time)


class SoloMessage(Base):
    __tablename__ = "solo_messages"
    __table_args__ = (UniqueConstraint("attempt_id", "seq", name="uq_solo_messages_attempt_seq"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    attempt_id: Mapped[str] = mapped_column(String(36), ForeignKey("solo_attempts.id"), index=True)
    seq: Mapped[int] = mapped_column(Integer)
    # The scenario of the sequence this message belongs to.
    scenario_index: Mapped[int] = mapped_column(Integer)
    role: Mapped[str] = mapped_column(String(16))
    text: Mapped[str] = mapped_column(Text)
    # Only tutor messages carry observations; they never appear in the student's view.
    observations: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Student: {revise_hint} after 不太對, kept for statistics. Tutor: {move}.
    meta: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Student messages: the language the student chose when writing it; the text stays as written.
    locale: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # Student messages the tutor judged: its ten 0/1 flags (llm_runtime SoloFlags). Only the
    # teacher's metrics read them; the student's own view never carries them.
    flags: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[float] = mapped_column(Float, default=time.time)


@event.listens_for(SoloMessage, "load")
@event.listens_for(SoloMessage, "refresh")
def _read_without_flags(message: SoloMessage, *_: object) -> None:
    """Replies stored with the tutor's flags on the end are read without them, by every reader
    (pages, export, the models' history). The row keeps what was written: the value is set as
    already saved, so nothing writes it back."""
    loaded = message.__dict__
    if loaded.get("role") == "tutor" and loaded.get("text"):
        cleaned = clean_reply(loaded["text"], loaded.get("meta"))
        if cleaned != loaded["text"]:
            set_committed_value(message, "text", cleaned)


class SoloSummarySource(Base):
    """Every quote a kept final summary cites, one row each (Ken 5 統整引用).

    Written in the same transaction as the summary it belongs to and never changed: a summary
    written again (after 不太對) gets a new digest and its own rows. ``start``/``end`` count
    UTF-16 code units in the student message's text, as the view's CitationSourceView does.
    """

    __tablename__ = "solo_summary_sources"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    attempt_id: Mapped[str] = mapped_column(String(36), ForeignKey("solo_attempts.id"), index=True)
    summary_digest: Mapped[str] = mapped_column(String(64), index=True)
    # "point" (points[item_index]) or "step" (trajectory[item_index]); seq orders its quotes.
    part: Mapped[str] = mapped_column(String(8))
    item_index: Mapped[int] = mapped_column(Integer)
    seq: Mapped[int] = mapped_column(Integer)
    message_id: Mapped[str] = mapped_column(String(36), ForeignKey("solo_messages.id"))
    quote: Mapped[str] = mapped_column(Text)
    start: Mapped[int] = mapped_column(Integer)
    end: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[float] = mapped_column(Float, default=time.time)


class SoloRadar(Base):
    """The teacher's radar for one activity, as last computed (NEW-FEATURES 3.4).

    ``basis`` fingerprints the final summaries it was computed from (revision, attempts, their
    kept summaries); a new or changed summary makes it stale and the next read computes it again,
    which also drops the teacher's axis names. ``dimensions`` and ``students`` hold the RadarView
    payload as served.
    """

    __tablename__ = "solo_radars"

    activity_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("activities.id"), primary_key=True
    )
    basis: Mapped[str] = mapped_column(String(64))
    dimensions: Mapped[list] = mapped_column(JSON)
    students: Mapped[list] = mapped_column(JSON)
    computed_at: Mapped[float] = mapped_column(Float, default=time.time)


class VoiceUsage(Base):
    """Seconds of voice time one account used on one day (Asia/Taipei); no audio is ever kept."""

    __tablename__ = "solo_voice_usage"

    account_id: Mapped[str] = mapped_column(String(36), ForeignKey("accounts.id"), primary_key=True)
    day: Mapped[str] = mapped_column(String(10), primary_key=True)
    seconds: Mapped[float] = mapped_column(Float, default=0.0)
    updated_at: Mapped[float] = mapped_column(Float, default=time.time)


class TeacherTrial(Base):
    """One 試答 (a teacher's 先試一次): the attempt, whose it is, and the question tried, stripped.

    from_bank: opened from 題庫商店, 個人題庫 or the picker, so it counts in the trial record;
    a trial of the 新增活動 page's unsaved fields does not."""

    __tablename__ = "teacher_trials"

    attempt_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("solo_attempts.id", name="fk_teacher_trials_attempt_id"),
        primary_key=True,
    )
    teacher_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("accounts.id", name="fk_teacher_trials_teacher_id"), index=True
    )
    title: Mapped[str] = mapped_column(String(100))
    scenario: Mapped[str] = mapped_column(String(1500))
    from_bank: Mapped[bool] = mapped_column(Boolean)
    created_at: Mapped[float] = mapped_column(Float, default=time.time)


class SoloSearch(Base):
    """One 查一查 of a student in an activity, kept so 剛才查過的 can show it again.

    Only the student reads it: the tutor and the teacher never see what was searched. kind is the
    direction picked (news, opposing, terms, experts, or free for typed words); query is what
    the student typed. outcome is results, empty (nothing found), declined (the student asked for
    the answer) or off_topic (nothing to do with the scenario); only results count toward the
    search limit (per activity; in 我的練習 per topic, over every start of it). result holds what the page
    shows (the summary, the sources, other ways to search) and the id of the teacher's material
    that matched: its passage is found again on each read.
    Pending searches reserve a counted slot until completion or timeout recovery.
    A search that failed is not kept.
    """

    __tablename__ = "solo_searches"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    activity_id: Mapped[str] = mapped_column(String(36), ForeignKey("activities.id"), index=True)
    account_id: Mapped[str] = mapped_column(String(36), ForeignKey("accounts.id"), index=True)
    kind: Mapped[str] = mapped_column(String(20))
    query: Mapped[str] = mapped_column(String(200))
    outcome: Mapped[str] = mapped_column(String(20))
    counted: Mapped[bool] = mapped_column(Boolean)
    result: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[float] = mapped_column(Float, default=time.time)


class SoloTranslation(Base):
    """One text of one student's dialogue in the teacher's language, written when the teacher
    asked. ``item_key`` names the text (message:<id>, summary:0 …); source_hash the words it was
    translated from. status: pending, ready, failed, same. Removed with the attempt."""

    __tablename__ = "solo_translations"
    __table_args__ = (
        UniqueConstraint(
            "attempt_id", "item_key", "locale", "source_hash", name="uq_solo_translations_source"
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    attempt_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("solo_attempts.id", name="fk_solo_translations_attempt_id", ondelete="CASCADE"),
    )
    item_key: Mapped[str] = mapped_column(String(64))
    locale: Mapped[str] = mapped_column(String(16))
    source_hash: Mapped[str] = mapped_column(String(64))
    # A text, or for a summary card a JSON object of its parts.
    text: Mapped[str] = mapped_column(Text, default="")
    status: Mapped[str] = mapped_column(String(16))
    updated_at: Mapped[float] = mapped_column(Float, default=time.time)
