"""Public course-management contracts: activity status from server time, the teacher actions each
status allows, and the request/response models."""

import re
from typing import Annotated, Literal, Protocol, TypedDict

from fastapi import UploadFile
from pydantic import (
    AfterValidator,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)
from pydantic_core import PydanticCustomError
from sqlalchemy.orm import Session

from app.modules.identity_access.contracts import AccountView, Locale
from app.modules.llm_runtime.contracts import ActivityExpansion
from app.modules.platform.contracts import Strict

ActivityStatus = Literal["draft", "scheduled", "open", "ended"]
TeacherAction = Literal[
    "update", "update_details", "publish", "start_now", "end_now", "copy", "delete"
]

_ORDER: tuple[TeacherAction, ...] = (
    "update",
    "update_details",
    "publish",
    "start_now",
    "end_now",
    "copy",
    "delete",
)


class EnrollmentRecordHook(Protocol):
    """What every module that keeps a student's records in a course's activities provides for
    removing that student from the course (the app shell registers it with
    enrollment.register_enrollment_hook).

    remove: delete everything the module keeps for this account in this course's activities,
    soft-deleted activities included; there is no undo. Runs in the caller's transaction, after
    the caller has locked the enrollment, and never commits.
    """

    def remove(self, db: Session, course_id: str, account_id: str) -> None: ...


# How far this student has got in an activity: what its button says (開始／繼續／查看).
ActivityProgress = Literal["not_started", "in_progress", "completed"]


class ActivityProgressHook(Protocol):
    """What the module that keeps students' answers provides so a student's activity cards can
    say how far they got (the app shell registers it with activities.register_progress_hook).

    progress: the activities of ``activity_ids`` this account has begun; the others are left out.
    """

    def progress(
        self, db: Session, account_id: str, activity_ids: list[str]
    ) -> dict[str, ActivityProgress]: ...


class ActivityStats(TypedDict):
    enrolled: int
    started: int
    done: int


class ActivityStatsHook(Protocol):
    """What the module that keeps students' answers provides so the teacher's activity cards can
    say how many started and finished (the app shell registers it with
    activities.register_stats_hook).

    stats: one entry for each of ``activity_ids``, all of them the course's.
    """

    def stats(
        self, db: Session, course_id: str, owner_id: str, activity_ids: list[str]
    ) -> dict[str, ActivityStats]: ...


class ActivityTimes(Protocol):
    # Read-only members so ORM rows (SQLAlchemy Mapped descriptors) satisfy the protocol too.
    @property
    def published_at(self) -> float | None: ...

    @property
    def starts_at(self) -> float | None: ...

    @property
    def ends_at(self) -> float | None: ...


def status(activity: ActivityTimes, now: float) -> ActivityStatus:
    if activity.published_at is None:
        return "draft"
    if activity.ends_at is not None and now >= activity.ends_at:
        return "ended"
    if activity.starts_at is not None and now >= activity.starts_at:
        return "open"
    return "scheduled"


def teacher_actions(current: ActivityStatus, locked: bool) -> list[TeacherAction]:
    allowed: set[TeacherAction] = {"copy", "delete"}
    if current == "draft":
        allowed |= {"update", "publish"}
    if current in ("scheduled", "open"):
        # Name and end time stay editable after the content locks; the questions do not.
        allowed |= {"update_details", "end_now"}
        if not locked:
            allowed |= {"update", "publish"}
    if current == "scheduled":
        allowed.add("start_now")
    return [action for action in _ORDER if action in allowed]


class CourseCreate(Strict):
    name: str = Field(min_length=1, max_length=120)
    teacher_name: str = Field(min_length=1, max_length=64)
    intro: str = Field(default="", max_length=4000)
    goals: str = Field(default="", max_length=4000)


class CourseUpdate(Strict):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    teacher_name: str | None = Field(default=None, min_length=1, max_length=64)
    intro: str | None = Field(default=None, max_length=4000)
    goals: str | None = Field(default=None, max_length=4000)
    allow_guest: bool | None = None

    @field_validator("name", "teacher_name", "intro", "goals", "allow_guest")
    @classmethod
    def reject_null(cls, value):
        if value is None:
            raise ValueError("field cannot be null")
        return value


CourseAction = Literal[
    "update",
    "rotate_code",
    "disable_code",
    "enable_code",
    "create_activity",
    "delete",
]


class CourseTeacherView(Strict):
    role: Literal["teacher"]
    id: str
    name: str
    # ``name`` in the reader's language, for pages that only show it; None: read the original.
    # What the teacher edits is always ``name``. The same goes for every translated_* below.
    translated_name: str | None = None
    teacher_name: str
    intro: str
    goals: str
    code: str
    code_enabled: bool
    allow_guest: bool  # students may join without registering
    student_count: int
    activity_count: int
    available_actions: list[CourseAction]


class CourseStudentView(Strict):
    role: Literal["student"]
    id: str
    name: str
    teacher_name: str
    intro: str
    code: str | None  # None while the teacher has the code disabled
    display_name: str
    # ``name`` is in the reader's language; this is the teacher's own when they differ.
    original_name: str | None = None
    # ``intro`` read in translation: the original, who translated it, and the language of each.
    original_intro: str | None = None
    intro_origin: Literal["ai", "teacher", "bank"] | None = None
    intro_lang: str | None = None
    original_intro_lang: str | None = None


class CourseJoin(Strict):
    code: str = Field(min_length=1, max_length=32)
    display_name: str = Field(min_length=1, max_length=40)


class JoinPreview(Strict):
    course_id: str
    name: str
    teacher_name: str
    already_enrolled: bool
    default_display_name: str
    open_activity_title: str | None
    allow_guest: bool


class PublicJoinPreview(Strict):
    """What an anonymous visitor may learn from a code or activity link: the course name only."""

    course_name: str
    allow_guest: bool  # whether J0 offers 免註冊加入


class PublicActivityPreview(PublicJoinPreview):
    """An activity link also says whether the activity is still on: an ended one offers no guest
    join either."""

    status: Literal["scheduled", "open", "ended"]


Nickname = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]


class GuestCourseJoin(Strict):
    """Becoming a guest and joining a course by its code, in one step."""

    code: str = Field(min_length=1, max_length=32)
    nickname: Nickname  # also the name in this course
    locale: Locale


class GuestActivityJoin(Strict):
    """Becoming a guest from an activity link: the guest joins that activity's course."""

    nickname: Nickname
    locale: Locale


class GuestJoinResult(Strict):
    account: AccountView  # the new guest; its session cookie is set with this response
    course_id: str
    # Only for an activity link: where the student goes next (open → the activity).
    activity_id: str | None
    activity_status: Literal["scheduled", "open", "ended"] | None


SCENARIO_MAX = 1500
_HAN_SCENARIO_MAX = 300
TITLE_MAX = 100
_HAN_TITLE_MAX = 40
_HAN = re.compile("[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U000323af]")


def _mostly_han(text: str) -> bool:
    """Each Han character counts as one word, so a few foreign words (or a few Han characters) do
    not change the answer. The page applies the same rule (scenarioLimit.ts); both are tested on
    scenarioLimit.cases.json."""
    han = words = 0
    in_word = False
    for char in text:
        is_han = _HAN.match(char) is not None
        letter = char.isalpha() and not is_han
        han += is_han
        words += letter and not in_word
        in_word = letter
    return han > words


def scenario_limit(text: str) -> int:
    """How long this scenario may be: 300 characters when it is mostly Chinese, else 1500, since
    the same passage takes three to four times as many letters."""
    return _HAN_SCENARIO_MAX if _mostly_han(text) else SCENARIO_MAX


def title_limit(text: str) -> int:
    """How long an activity's or question's title may be: 40 when mostly Chinese, else 100."""
    return _HAN_TITLE_MAX if _mostly_han(text) else TITLE_MAX


def fits_scenario(text: str) -> bool:
    return len(text) <= scenario_limit(text)


def _at_most(text: str, limit: int) -> str:
    if len(text) > limit:
        raise PydanticCustomError(
            "string_too_long",
            "String should have at most {max_length} characters",
            {"max_length": limit},
        )
    return text


Scenario = Annotated[
    str,
    Field(min_length=1, max_length=SCENARIO_MAX),
    AfterValidator(lambda text: _at_most(text, scenario_limit(text))),
]
Title = Annotated[
    str,
    Field(min_length=1, max_length=TITLE_MAX),
    AfterValidator(lambda text: _at_most(text, title_limit(text))),
]


class ActivityDraft(Strict):
    """The activity's name (what cards and students see) and the scenario text the first
    scenario is written from. Incomplete drafts are rejected, never stored."""

    title: Title
    scenario: Scenario
    starts_at: float | None = None
    ends_at: float


class ActivityDraftMaterials(Strict):
    """AI 出題's request (multipart/form-data): what the teacher added in the panel. Each field
    repeats once per item; at least one item is needed (AI_DRAFT_MATERIALS_REQUIRED), and at most
    10 texts, 5 links and 10 files (AI_DRAFT_TOO_MANY)."""

    texts: list[str] = Field(default_factory=list)
    urls: list[str] = Field(default_factory=list)
    files: list[UploadFile] = Field(default_factory=list)


# Why a material was cut or could not be read (course_management.draft_materials.Note).
DraftSourceNote = Literal[
    "truncated",
    "empty",
    "unreadable",
    "scanned",
    "encrypted",
    "too_many_images",
    "blocked",
    "timeout",
    "too_large",
    "unsupported",
    "fetch_failed",
    "not_used",
]


class ActivityDraftSource(Strict):
    """One source of a generated draft: a material the teacher added (file, text, url — index is
    its place among the request's items of that kind) with whether it could be read, or a report
    the AI's web search found and used (search; url is the report's, outlet its media name)."""

    kind: Literal["file", "text", "url", "search"]
    index: int
    name: str
    url: str | None = None
    outlet: str | None = None
    ok: bool
    note: DraftSourceNote | None = None
    # How many characters of a text material were read (note=truncated: only these); None for
    # a picture, a search report, or a material that could not be read.
    chars: int | None = None


class ActivityDraftGenerated(Strict):
    """AI 出題's answer: the form's two fields (not saved), where they came from, and — when the
    materials were thin and the connection could not search — what is worth adding."""

    title: Title
    scenario: str = Field(min_length=1, max_length=300)
    sources: list[ActivityDraftSource]
    suggestion: str | None = None


class ActivityDetailsUpdate(Strict):
    """Operational fields a teacher may still change after the content locks."""

    title: Title | None = None
    ends_at: float | None = None

    @field_validator("title", "ends_at")
    @classmethod
    def reject_null(cls, value):
        if value is None:
            raise ValueError("field cannot be null")
        return value

    @model_validator(mode="after")
    def at_least_one(self):
        if not self.model_fields_set:
            raise ValueError("nothing to update")
        return self


class ActivityTransition(Strict):
    """Only publish reads it: with a ``draft_version``, a draft changed since is not published."""

    draft_version: str | None = Field(default=None, max_length=64)


class ActivityTeacherView(Strict):
    id: str
    course_id: str
    status: ActivityStatus
    locked: bool
    has_unpublished_changes: bool
    revision: int | None
    draft: ActivityDraft
    translated_title: str | None = None  # of the draft's title; only on GET /activities/{id}
    # Names this draft's content; publish takes it back, so only the draft the teacher saw goes out.
    draft_version: str
    # The stance space for the narrative; it goes into the revision on the next publish.
    expansion: ActivityExpansion | None
    starts_at: float | None
    ends_at: float | None
    available_actions: list[TeacherAction]


class ActivityTeacherCard(Strict):
    id: str
    title: str
    translated_title: str | None = None
    status: ActivityStatus
    locked: bool
    has_unpublished_changes: bool
    starts_at: float | None
    ends_at: float | None
    available_actions: list[TeacherAction]
    # How many students there are, began, and finished; only on open and ended activities.
    enrolled: int | None = None
    started: int | None = None
    done: int | None = None


class ActivityStudentCard(Strict):
    id: str
    title: str
    status: Literal["scheduled", "open", "ended"]
    starts_at: float
    ends_at: float
    progress: ActivityProgress = "not_started"


class ActivityTeacherList(Strict):
    role: Literal["teacher"]
    items: list[ActivityTeacherCard]


class ActivityStudentList(Strict):
    role: Literal["student"]
    items: list[ActivityStudentCard]


class ActivityJoinPreview(Strict):
    activity_id: str
    title: str
    course_id: str
    course_name: str
    teacher_name: str
    starts_at: float
    ends_at: float
    status: Literal["scheduled", "open", "ended"]
    already_enrolled: bool
    default_display_name: str
    allow_guest: bool
    progress: ActivityProgress = "not_started"


class ActivityJoin(Strict):
    display_name: str = Field(min_length=1, max_length=40)


class ActivityJoinResult(Strict):
    course_id: str
    activity_id: str
    enrolled_now: bool


class CourseTeachingCard(Strict):
    id: str
    name: str
    translated_name: str | None = None
    teacher_name: str
    code: str
    code_enabled: bool
    student_count: int
    activity_count: int
    open_activity_count: int
    # When the teacher last created (or copied) an activity here; None without any.
    last_activity_created_at: float | None


class CourseLearningCard(Strict):
    id: str
    name: str
    teacher_name: str
    open_activity_count: int
    highlight: ActivityStudentCard | None


class CourseLists(Strict):
    teaching: list[CourseTeachingCard]
    learning: list[CourseLearningCard]


class TeacherBankItemInput(Strict):
    """題目名稱＋情境描述, with the same limits as an activity. Both are sent on every write."""

    title: Title
    scenario: Scenario


class TeacherBankItemView(Strict):
    """title and scenario are the original; the rest is how this teacher reads it (translated_*
    as on a course), who translated the scenario, and the language of each."""

    id: str
    title: str
    scenario: str
    translated_title: str | None = None
    translated_scenario: str | None = None
    translation_origin: Literal["ai", "teacher", "bank"] | None = None
    text_lang: str | None = None
    original_lang: str | None = None


class TeacherBankItemList(Strict):
    items: list[TeacherBankItemView]


class TeacherBankSaveResult(Strict):
    """created is false when the same question was already in the bank (that one is returned and
    moved to the top). Always 200: the client tells the two apart by this flag."""

    item: TeacherBankItemView
    created: bool


# ---- 給學生看的資料 -----------------------------------------------------------------------

# pdf: a file the teacher uploaded (or a link to one, stored the same way); youtube: a video shown
# with YouTube's own player; link: any other web page.
MaterialKind = Literal["pdf", "youtube", "link"]
# How a student opens it: pdf (on-site viewer), youtube (embed), embed (the page in a frame; the
# site allows it) or reader (its main text read by the server; the site does not allow framing).
MaterialDisplay = Literal["pdf", "youtube", "embed", "reader"]
MATERIALS_PER_ACTIVITY = 12


class ActivityMaterialUpload(Strict):
    """給學生看的資料's upload (multipart/form-data): one PDF."""

    file: UploadFile


class ActivityMaterialLink(Strict):
    url: str = Field(min_length=1, max_length=2000)


class ActivityMaterialView(Strict):
    id: str
    kind: MaterialKind
    display: MaterialDisplay
    title: str
    # Under the title: the site's name or host, or the video's channel
    source: str
    # The page or video address (開原網頁); None for an uploaded PDF
    url: str | None
    video_id: str | None
    page_count: int | None
    visible: bool
    # reader only: whether the server could read the page's main text
    readable: bool


class ActivityMaterialList(Strict):
    items: list[ActivityMaterialView]


class ActivityMaterialChoice(Strict):
    id: str = Field(min_length=1, max_length=36)
    visible: bool


class ActivityMaterialSelection(Strict):
    """The whole list as the editor shows it, in order: materials not named are removed."""

    items: list[ActivityMaterialChoice] = Field(max_length=MATERIALS_PER_ACTIVITY)


class ActivityMaterialReader(Strict):
    """A reader material's main text, as the server read it when the teacher added the link."""

    id: str
    title: str
    url: str | None
    fetched_at: float | None
    paragraphs: list[str]


# ---- translations ------------------------------------------------------------------------------

TranslationField = Literal["title", "scenario", "name", "intro"]
# missing: never written; stale: the original changed since; same: the original is in that language.
TranslationStatus = Literal["missing", "stale", "pending", "ready", "failed", "same"]
TranslationOrigin = Literal["ai", "teacher", "bank"]
TranslationAction = Literal["generate", "regenerate", "edit"]


class TranslationFieldView(Strict):
    field: TranslationField
    status: TranslationStatus
    origin: TranslationOrigin | None
    text: str  # what readers of this language get now; empty: the original
    source_hash: str  # names the original this is about; an edit sends it back
    previous_text: str | None  # the translation of an earlier original, to copy from
    previous_by_teacher: bool  # the original before this one had the teacher's own translation
    over_limit: bool  # longer than usual: kept, but worth a look
    max_length: int
    editable: bool


class TranslationLocaleView(Strict):
    locale: Locale
    fields: list[TranslationFieldView]
    available_actions: list[TranslationAction]


class TranslationsView(Strict):
    enabled: bool  # False: translation is switched off for this site
    connected: bool  # whether the course owner has an AI connection to translate with
    locales: list[TranslationLocaleView]  # every language but the original's
    # Only answering a request to translate: fields it failed to write again, the earlier text stays.
    not_rewritten: list[TranslationField] = Field(default_factory=list)


class TranslationGenerate(Strict):
    # Also write again what is already written, a teacher's own correction included.
    force: bool = False
    # Only what never had a translation: not what failed, nor what an older original left behind.
    # For requests the teacher did not press a button for; ``force`` then has no effect.
    missing_only: bool = False


class TranslationEdit(Strict):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    field: TranslationField
    text: str = Field(min_length=1, max_length=20000)
    source_hash: str = Field(min_length=64, max_length=64)
    # The translation the teacher was changing, "" for none; left out, whatever is there is replaced.
    replaces: str | None = Field(default=None, max_length=20000)


class TranslationSave(Strict):
    fields: list[TranslationEdit] = Field(min_length=1, max_length=2)
