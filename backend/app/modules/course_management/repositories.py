"""Persistent course, enrollment, activity, and revision records."""

import time
from uuid import uuid4

from sqlalchemy import (
    Boolean,
    Float,
    ForeignKey,
    Integer,
    JSON,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    false,
    true,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.modules.platform.storage import Base


class Course(Base):
    __tablename__ = "courses"
    __table_args__ = (
        UniqueConstraint(
            "practice_account_id", "practice_kind", name="uq_courses_practice_account_kind"
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    owner_id: Mapped[str] = mapped_column(String(36), ForeignKey("accounts.id"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    teacher_name: Mapped[str] = mapped_column(String(64))
    intro: Mapped[str] = mapped_column(Text, default="")
    goals: Mapped[str] = mapped_column(Text, default="")
    code: Mapped[str] = mapped_column(String(8), unique=True)
    code_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    # Students may join without registering (as guests); off only stops guests not yet in.
    allow_guest: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=true()
    )
    created_at: Mapped[float] = mapped_column(Float, default=time.time)
    updated_at: Mapped[float] = mapped_column(Float, default=time.time)
    # 私人課程：學生「我的對話」或老師「先試一次」的課程，屬於哪個帳號；一般課程是 None。
    # 擁有者是系統帳號，所以老師端 API 對它本來就找不到；清單、代碼、預覽另外排除它。
    practice_account_id: Mapped[str | None] = mapped_column(
        String(36),
        ForeignKey("accounts.id", name="fk_courses_practice_account_id"),
        nullable=True,
    )
    # 私人課程是哪一種：dialogue（我的對話）或 trial（試答）；每個帳號每種最多一門。一般課程是 None。
    practice_kind: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # Soft delete: hidden from everyone (course_rows.live), rows and dialogues kept; the uploaded
    # materials are removed for good. Private courses are never deleted.
    deleted: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )


class Enrollment(Base):
    __tablename__ = "enrollments"
    __table_args__ = (
        UniqueConstraint("course_id", "account_id", name="uq_enrollments_course_account"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    course_id: Mapped[str] = mapped_column(String(36), ForeignKey("courses.id"), index=True)
    account_id: Mapped[str] = mapped_column(String(36), ForeignKey("accounts.id"), index=True)
    display_name: Mapped[str] = mapped_column(String(40))
    created_at: Mapped[float] = mapped_column(Float, default=time.time)


class Activity(Base):
    __tablename__ = "activities"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    course_id: Mapped[str] = mapped_column(String(36), ForeignKey("courses.id"), index=True)
    title: Mapped[str] = mapped_column(String(300))
    draft: Mapped[dict] = mapped_column(JSON)
    # The stance space and reasons the teacher accepted for the narrative (llm_runtime ActivityExpansion);
    # None until one is written or typed. Publish copies it into the revision with the draft.
    expansion: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    starts_at: Mapped[float | None] = mapped_column(Float, nullable=True)
    ends_at: Mapped[float | None] = mapped_column(Float, nullable=True)
    published_at: Mapped[float | None] = mapped_column(Float, nullable=True)
    current_revision_id: Mapped[str | None] = mapped_column(
        String(36),
        ForeignKey(
            "activity_revisions.id",
            name="fk_activities_current_revision",
            use_alter=True,
        ),
        nullable=True,
    )
    # Soft delete: hidden from every normal query, rows and revisions kept.
    deleted: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    created_at: Mapped[float] = mapped_column(Float, default=time.time)
    updated_at: Mapped[float] = mapped_column(Float, default=time.time)
    # 私人課程的活動來自題庫哪一題（practice_bank.yaml 的 id）；一般活動是 None。
    bank_item_id: Mapped[str | None] = mapped_column(String(40), nullable=True)


class ActivityRevision(Base):
    __tablename__ = "activity_revisions"
    __table_args__ = (
        UniqueConstraint(
            "activity_id",
            "number",
            name="uq_activity_revisions_activity_number",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    activity_id: Mapped[str] = mapped_column(String(36), ForeignKey("activities.id"), index=True)
    number: Mapped[int] = mapped_column(Integer)
    content: Mapped[dict] = mapped_column(JSON)
    content_hash: Mapped[str] = mapped_column(String(64))
    locked_at: Mapped[float | None] = mapped_column(Float, nullable=True)
    created_at: Mapped[float] = mapped_column(Float, default=time.time)


class TeacherBankItem(Base):
    """A teacher's own copy of a question (個人題庫). Title and scenario are stored stripped; the
    same pair is kept once per teacher. Editing an activity never touches it, and editing it never
    touches an activity."""

    __tablename__ = "teacher_bank_items"
    __table_args__ = (
        UniqueConstraint(
            "owner_id", "title", "scenario", name="uq_teacher_bank_items_owner_content"
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    # 不另建索引：唯一限制的第一欄就是 owner_id，查某位老師的題目用它就夠
    owner_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("accounts.id", name="fk_teacher_bank_items_owner_id")
    )
    title: Mapped[str] = mapped_column(String(100))
    scenario: Mapped[str] = mapped_column(String(1500))
    # Last time it was put into the bank (created, edited, saved from the store, or banked again
    # by creating an activity): the list shows the latest first.
    banked_at: Mapped[float] = mapped_column(Float)
    created_at: Mapped[float] = mapped_column(Float, default=time.time)


class ActivityMaterial(Base):
    """給學生看的資料: a PDF the teacher uploaded or a link they pasted, shown to the activity's
    students under 老師的資料 when ``visible``. A material is made for the teacher before the
    activity exists (新增活動 has no id yet); saving the activity attaches it (activity_id).
    It sits outside the revision: changing the list never touches the questions."""

    __tablename__ = "activity_materials"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    course_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("courses.id", name="fk_activity_materials_course_id"), index=True
    )
    owner_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("accounts.id", name="fk_activity_materials_owner_id")
    )
    activity_id: Mapped[str | None] = mapped_column(
        String(36),
        ForeignKey("activities.id", name="fk_activity_materials_activity_id"),
        nullable=True,
        index=True,
    )
    # pdf (uploaded file), youtube (official player) or link (a web page)
    kind: Mapped[str] = mapped_column(String(16))
    # How a student sees it: pdf, youtube, embed (the page in a frame) or reader (its text here)
    display: Mapped[str] = mapped_column(String(16))
    title: Mapped[str] = mapped_column(String(200))
    url: Mapped[str | None] = mapped_column(Text, nullable=True)
    # The site's name or host, shown under the title (課程網站, youtube.com · 頻道…)
    source: Mapped[str] = mapped_column(String(200), default="")
    video_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    page_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # The readable text: a reader page's paragraphs, or a PDF's text layer for 查一查
    text: Mapped[str] = mapped_column(Text, default="")
    fetched_at: Mapped[float | None] = mapped_column(Float, nullable=True)
    visible: Mapped[bool] = mapped_column(Boolean, default=True)
    position: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[float] = mapped_column(Float, default=time.time)


class ActivityMaterialFile(Base):
    """An uploaded PDF's bytes, apart from its row so listing materials never reads them."""

    __tablename__ = "activity_material_files"

    material_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("activity_materials.id", name="fk_activity_material_files_material_id"),
        primary_key=True,
    )
    content_type: Mapped[str] = mapped_column(String(64))
    size: Mapped[int] = mapped_column(Integer)
    data: Mapped[bytes] = mapped_column(LargeBinary)


class ContentTranslation(Base):
    """One field of an activity or course in one language, for one version of the original
    (source_hash): the original edited gives a new hash, so an old translation is never shown for
    it and comes back when the original does. Kept outside the revision: content_hash, the lock
    and the draft never see it. status: pending (being written), ready, failed, same (the
    original already is in that language). origin: ai, teacher or bank. in_use: a student started
    with this text, so it no longer changes."""

    __tablename__ = "content_translations"
    __table_args__ = (
        UniqueConstraint(
            "owner_kind",
            "owner_id",
            "field",
            "locale",
            "source_hash",
            name="uq_content_translations_source",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    owner_kind: Mapped[str] = mapped_column(String(16))
    owner_id: Mapped[str] = mapped_column(String(36))
    field: Mapped[str] = mapped_column(String(16))
    locale: Mapped[str] = mapped_column(String(16))
    source_hash: Mapped[str] = mapped_column(String(64))
    text: Mapped[str] = mapped_column(Text, default="")
    status: Mapped[str] = mapped_column(String(16))
    origin: Mapped[str] = mapped_column(String(16))
    in_use: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    updated_at: Mapped[float] = mapped_column(Float, default=time.time)
