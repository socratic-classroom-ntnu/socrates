"""Public contracts of /api/v2/solo: the state machine's names, the activity entry, the attempt
view, action bodies, and the teacher's progress and statistics views.

A student answers each scenario in their own words and walks a sequence of scenarios whose length
is not fixed when the attempt starts, so no view carries a scenario count ahead of time.

The Literals list every state and action in the design spec's §4.5 table; states and actions
not implemented yet are part of the type but never produced.
"""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.modules.course_management.contracts import Scenario, Title
from app.modules.platform.model_base import TrimmedModel

SoloState = Literal[
    "answering",
    "awaiting_tutor",
    "tutor_unavailable",
    "in_dialogue",
    "confirming",
    "between_scenarios",
    "reviewing",
    "awaiting_reflection_prompt",
    "reflecting",
    "budget_exhausted",
    "completed",
    # The final summary is confirmed and the student talks on (O10): done, as completed is, but
    # the conversation stays open. Talking on never changes the confirmed summary or stance.
    "talking_after_summary",
    "awaiting_after_summary",
    "after_summary_unavailable",
]
SoloAction = Literal[
    "send_message",
    "retry",
    "confirm_viewpoint",
    "revise_viewpoint",
    "next_scenario",
    "submit_review",
    "retry_reflection_prompt",
    "continue_reflection",
    "submit_reflection",
    "continue_without_tutor",
    # 再聊聊 on a scenario's summary: back to the dialogue, without saying the summary is wrong.
    "talk_more",
    # 整理我的想法, after talking on: the scenario's summary card again, with the latest summary.
    "refresh_summary",
    # One message after the confirmed final summary.
    "talk_after_summary",
]
SoloNotice = Literal["tutor_unavailable", "owner_provider_missing"]
# capped: the scenario ran out of messages before the view settled; its summary was only shown.
ScenarioStatus = Literal["in_progress", "goal_met", "capped"]
# The final summary the attempt ended with: confirmed by the student, or turned down twice (未確認).
FinalStatus = Literal["confirmed", "unconfirmed"]
PrincipleHint = Literal["後果主義", "義務論", "混合"]
TutorMove = Literal["probe", "clarify", "challenge", "reflect", "summarize", "hypothetical"]
# Which part of a turned-down summary the student says is wrong.
ReviseHint = Literal["stance", "reason", "condition", "changed_mind"]


class View(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SoloScenarioProgressView(View):
    index: int
    status: Literal["in_dialogue", "confirmed", "capped"]


# The review after the last scenario: completed once the attempt is done (final summary or not),
# talking on after the confirmed final summary included.
ReviewStatus = Literal["not_started", "in_progress", "completed"]


class SoloAttemptBrief(View):
    id: str
    state: SoloState
    scenario_index: int
    progress: list[SoloScenarioProgressView]  # one per scenario of the sequence so far
    review_status: ReviewStatus
    current_turn: int  # the current scenario's turn_index


class SoloActivityView(View):
    activity_id: str
    title: str
    course_id: str
    course_name: str
    status: Literal["scheduled", "open", "ended"]
    starts_at: float | None
    ends_at: float
    attempt: SoloAttemptBrief | None  # None until the student starts
    # 學生「我的對話」的私人活動：沒有期限、返回「我的對話」、title 是題庫短標題
    practice: bool


class CitationSourceView(View):
    """One exact quote from a student message, located at its first exact occurrence.

    Offsets index the exact ``SoloMessageView.text`` returned by the API. They are not Unicode
    code-point or grapheme-cluster offsets.
    """

    message_id: str = Field(
        min_length=1,
        description="ID of the student message whose exact text contains quote.",
    )
    quote: str = Field(
        min_length=1,
        max_length=500,
        description="Exact, unnormalised substring of the referenced SoloMessageView.text.",
    )
    start: int = Field(
        ge=0,
        description=(
            "Zero-based inclusive offset in UTF-16 code units to quote's first exact occurrence "
            "in SoloMessageView.text."
        ),
    )
    end: int = Field(
        ge=1,
        description=(
            "Zero-based exclusive offset in UTF-16 code units into SoloMessageView.text; "
            "text.slice(start, end) equals quote."
        ),
    )


RadarDimensionSource = Literal["embedding", "llm"]


class RadarDimensionView(View):
    index: int = Field(ge=0, le=5)
    name: str = Field(min_length=1, max_length=60)
    low_pole: str = Field(min_length=1, max_length=300)
    high_pole: str = Field(min_length=1, max_length=300)
    source: RadarDimensionSource


class RadarScoreView(View):
    dimension_index: int = Field(ge=0, le=5)
    score: float = Field(ge=0, le=4)
    sources: list[CitationSourceView] = Field(max_length=3)


class RadarStudentView(View):
    # Opaque within this payload: enrollment id for solo, scoped pseudonym for group analytics.
    student_id: str = Field(min_length=1)
    display_name: str = Field(min_length=1, max_length=64)
    scores: list[RadarScoreView] = Field(min_length=1, max_length=6)


class RadarView(View):
    dimensions: list[RadarDimensionView] = Field(min_length=1, max_length=6)
    students: list[RadarStudentView] = Field(min_length=1)

    @model_validator(mode="after")
    def aligned(self) -> "RadarView":
        indices = [dimension.index for dimension in self.dimensions]
        if indices != list(range(len(self.dimensions))):
            raise ValueError("雷達維度必須從 0 開始連續排列")
        student_ids = [student.student_id for student in self.students]
        if len(set(student_ids)) != len(student_ids):
            raise ValueError("雷達學生 id 不可重複")
        if any(
            [score.dimension_index for score in student.scores] != indices
            for student in self.students
        ):
            raise ValueError("每位學生必須依序包含每個雷達維度的分數")
        return self


class RadarDimensionUpdate(TrimmedModel):
    name: str = Field(min_length=1, max_length=60)


class PersonalSummaryView(View):
    current_position: str
    reason_summary: str
    relevant_conditions: list[str]
    unresolved_issue: str
    # Why the reasons sit near principle_hint; empty when there is none (or stored before it).
    principle_note: str = ""
    # The tutor's quotes, located in the student's messages; empty for summaries stored before.
    sources: list[CitationSourceView] = Field(default_factory=list)


class SoloScenarioChangeView(View):
    """The one condition a written scenario changed, shown as before → after."""

    condition: str
    before: str
    after: str


class ScenarioTranslationView(View):
    """Asked before starting: whether the scenario is still being translated for this student."""

    translating: bool


class SoloScenarioView(View):
    index: int
    id: str
    text: str  # the scenario as the teacher or the scenario writer wrote it, verbatim
    # None for the teacher's own first scenario; what the written ones changed.
    change: SoloScenarioChangeView | None
    answer: str | None  # the student's first answer; None until given
    status: ScenarioStatus
    confirmed_summary: PersonalSummaryView | None
    # A capped scenario: the summary the student saw and acknowledged, so an earlier scenario still
    # shows what it ended with. None otherwise. Only the student's own view carries it.
    capped_summary: PersonalSummaryView | None = None
    # A written scenario: what Socrates says to open it, shown after its text. None for the
    # teacher's scenario and for one written before openings existed.
    lead: str | None = None
    # The teacher's scenario read in translation: the original, and who translated it.
    # "untranslated" (no original_text): text is the original because this student's language had
    # no translation when they started; the page says so.
    original_text: str | None = None
    translation_origin: Literal["ai", "teacher", "bank", "untranslated"] | None = None
    # The languages of the two texts, for the page's lang attributes.
    text_lang: str | None = None
    original_lang: str | None = None


class FinalSummaryPointView(View):
    text: str
    sources: list[CitationSourceView]


class FinalTrajectoryStepView(View):
    """The student's position in one scenario of the sequence, oldest first."""

    position: str
    # Why the student moved here from the previous step; empty for the first and when unchanged.
    shift_reason: str
    sources: list[CitationSourceView]


class FinalSummaryView(View):
    """The whole attempt's line of thought, written from the confirmed stages (O6)."""

    points: list[FinalSummaryPointView]
    trajectory: list[FinalTrajectoryStepView]
    final_position: str
    reasoning_style: str
    open_question: str  # empty when there is none


class SoloMessageView(View):
    id: str
    scenario_index: int  # the scenario this message belongs to
    role: Literal["student", "tutor"]
    text: str
    created_at: float
    move: TutorMove | None  # tutor messages only
    revise_hint: ReviseHint | None  # student messages only
    # A student's sentence on what is off in the final summary (不太對): it belongs to the review,
    # not to the scenario whose index it carries.
    final_feedback: bool
    # Talking on after the confirmed final summary (O10), the student's message or the reply to it:
    # it belongs to neither a scenario nor the summary, and no teacher's rate counts it.
    after_summary: bool
    # Student messages only: the language the student chose when writing it ("en", "zh-Hant"…).
    # The text is kept exactly as written; nothing is translated.
    locale: str | None


class SoloAttemptView(View):
    id: str
    activity_id: str
    activity_title: str
    course_id: str
    course_name: str
    display_name: str
    state: SoloState
    scenario_index: int
    # Only scenarios the student has reached (index <= scenario_index).
    scenarios: list[SoloScenarioView]
    messages: list[SoloMessageView]
    candidate_summary: PersonalSummaryView | None
    summary_digest: str | None
    principle_hint: PrincipleHint | None
    # After 不太對 until the next student message; rejected_summary is the summary turned down.
    revising: bool
    rejected_summary: PersonalSummaryView | None
    notice: SoloNotice | None
    # Shown while reflecting, kept once completed; None before it is written or when skipped.
    final_summary: FinalSummaryView | None
    final_digest: str | None  # reflecting only; submit_reflection sends it back
    # Once done (completed, or talking on after the confirmed summary); None when finished without.
    final_status: FinalStatus | None
    # One 不太對 was already given: the next one ends the attempt as 未確認.
    final_revised: bool
    # The review began because the next scenario could not be written, not because every scenario
    # was done: the page tells the student.
    next_scenario_failed: bool
    # The last scenario is confirmed and the next one is still being written: state is reviewing
    # but the review has not begun, and no action is offered until the scenario is there.
    writing_next_scenario: bool
    # Every message after the confirmed final summary is used. No action is offered once the
    # activity has ended either, so available_actions alone cannot tell the two apart.
    after_summary_capped: bool
    available_actions: list[SoloAction]
    voice_available: bool


class SendMessageBody(TrimmedModel):
    # The first message of a scenario is the student's answer; later ones continue the dialogue.
    text: str = Field(min_length=1, max_length=4000)
    # Only while revising: which part of the turned-down summary was wrong.
    revise_hint: ReviseHint | None = None
    # The page's own id for this message, the same when it sends it again because the answer was
    # lost: a message already stored under it is not stored twice.
    send_id: str | None = Field(default=None, min_length=1, max_length=64)
    # With the first message of the attempt: the scenario as the page showed it. Until then it
    # follows the interface language, so another tab or a switch not on screen yet may have moved
    # it; the words the student answered are the ones kept. Any other text is ignored.
    scenario_text: str | None = Field(default=None, max_length=8000)


class ConfirmViewpointBody(TrimmedModel):
    summary_digest: str = Field(min_length=1, max_length=64)


SoloActionBody = SendMessageBody | ConfirmViewpointBody

# Which body each action takes; actions not listed take none.
ACTION_BODIES: dict[str, type[TrimmedModel]] = {
    "send_message": SendMessageBody,
    "confirm_viewpoint": ConfirmViewpointBody,
    # 不太對 on the final summary carries the student's sentence on what is off.
    "continue_reflection": SendMessageBody,
    "submit_reflection": ConfirmViewpointBody,
    # One message after the confirmed final summary; it takes no revise_hint.
    "talk_after_summary": SendMessageBody,
}


class SoloAttemptExportView(View):
    """The student's own conversation and summaries as one Markdown file (only theirs to download)."""

    filename: str
    markdown: str


# ---- T5: the teacher's live progress (statuses, turn counts and times; never what was written)


class SoloProgressSummaryView(View):
    enrolled: int
    started: int
    done: int  # completed the attempt
    attention: int  # students with attention (at least one mark)


class SoloProgressCellView(View):
    status: Literal["answering", "in_dialogue", "confirming", "confirmed", "capped"]
    turns: int | None  # in_dialogue only


# registered, a guest, a guest past its 168 hours (shown as 過期訪客 N, N = guest_number), or an
# account its owner deleted (shown as 已刪除的帳號, no number; its answers still count).
StudentKind = Literal["registered", "guest", "expired_guest", "deleted"]


class SoloMetricView(View):
    value: float | None  # percentage; null when the denominator is zero
    numerator: int
    denominator: int
    unavailable_reason: Literal["no_data", "no_opportunity", "missing_context"] | None
    message_ids: list[str]


class SoloAnswerEvidenceView(View):
    message_id: str
    scenario_index: int
    prompt_id: str | None
    prompt_move: str | None
    judged: bool
    behaviors: list[
        Literal[
            "off_topic",
            "built_on_tutor",
            "gave_reason",
            "asked_question",
            "used_example",
            "considered_counterpoint",
            "self_corrected",
        ]
    ]
    stage: Literal[0, 1, 2, 3] | None
    position_shifted: bool


class SoloReasonComparisonView(View):
    kind: Literal["position_shift", "adjacent_reasons"]
    message_ids: list[str]
    shift_message_id: str | None
    context_message_ids: list[str]


class SoloDiscussionView(View):
    scenario_index: int
    coverage: SoloMetricView
    limited_responses: SoloMetricView
    needs_support: bool | None
    comparison: SoloReasonComparisonView | None


class SoloMetricsView(View):
    engagement: SoloMetricView
    distraction: SoloMetricView
    depth: SoloMetricView
    initiative: SoloMetricView
    reflection: SoloMetricView
    position_shifts: int
    judged_messages: int
    # Only the solo teacher progress view has the entire sequence of answers.
    coverage: SoloMetricView | None = None
    recent_distraction: SoloMetricView | None = None
    elaboration: SoloMetricView | None = None
    low_effort: SoloMetricView | None = None
    discussion: SoloDiscussionView | None = None
    current_off_topic_streak: int | None = None
    longest_off_topic_streak: int | None = None
    recovery: SoloMetricView | None = None
    evidence: list[SoloAnswerEvidenceView] = Field(default_factory=list)


SoloMark = Literal["danger_tendency", "malicious_off_topic"]


class SoloStudentProgressView(View):
    enrollment_id: str
    display_name: str  # empty once a guest's name is forgotten
    kind: StudentKind
    # expired_guest only: its place among the course's expired guests, by joining order.
    guest_number: int | None
    overall: Literal["not_started", "in_progress", "done"]
    cells: list[SoloProgressCellView]  # one per scenario of this student's sequence so far
    review_status: ReviewStatus
    # completed only: confirmed, turned down twice (unconfirmed), or None when finished without.
    final_status: FinalStatus | None
    # The later of the last message and the attempt's last update; None before starting.
    last_activity_at: float | None
    attention: bool  # marks is not empty (需要留意); idle time does not count
    # From the tutor's flags (solo_activity/metrics.py); None before the first student message.
    metrics: SoloMetricsView | None
    # 危險傾向／惡意離題 on any message: the teacher's row is marked; the student never sees it.
    marks: list[SoloMark]
    mark_message_ids: list[str]


class SoloActivityProgressView(View):
    activity_id: str
    title: str
    course_id: str
    course_name: str
    # The names as the teacher wrote them, where title or course_name shows a translation: for 看原文.
    original_title: str | None = None
    original_course_name: str | None = None
    status: Literal["draft", "scheduled", "open", "ended"]
    ends_at: float | None
    generated_at: float
    summary: SoloProgressSummaryView
    students: list[SoloStudentProgressView]


# ---- the teacher reads one student's whole conversation (read only) -----------------------------
# Their own classes, with every field listed: what is only the student's to act on (available
# actions, digests, the notice, the principle hint, the turned-down summary) is not here, and the
# teacher's model observations never leave the server.


class TeacherActivityView(View):
    id: str
    title: str
    course_id: str
    course_name: str
    # The names as the teacher wrote them, where title or course_name shows a translation: for 看原文.
    original_title: str | None = None
    original_course_name: str | None = None
    status: Literal["draft", "scheduled", "open", "ended"]


class TeacherStudentView(View):
    enrollment_id: str
    display_name: str  # empty once a guest's name is forgotten
    kind: StudentKind
    guest_number: int | None  # expired_guest only, as in SoloStudentProgressView
    last_activity_at: float | None  # None before the student starts


class TeacherStanceView(View):
    stance_id: str
    label: str  # the stance's label in the revision the attempt runs on
    confidence: Literal["low", "medium", "high"]
    message_id: str  # the student's latest message it was placed from
    at: float


class TeacherMarkedMessageView(View):
    """A student message the tutor marked (危險傾向／惡意離題); only the teacher's views carry it."""

    message_id: str
    marks: list[SoloMark]


class TeacherScenarioView(View):
    index: int
    id: str
    text: str
    change: SoloScenarioChangeView | None
    answer: str | None
    status: ScenarioStatus
    # None while unconfirmed, and for a capped scenario (what the student was shown is not given).
    confirmed_summary: PersonalSummaryView | None
    # When each 不太對 on this scenario's summary was pressed, oldest first. Its length is how many
    # times; the page puts a system line at each time. Only 不太對 pressed after it was first
    # recorded are here.
    rejected_at: list[float]
    # Where the scenario starts in `messages`; None before it has a message. Not affected by `after`.
    first_message_id: str | None
    # What Socrates said to open a written scenario, as the student read it; None otherwise.
    lead: str | None = None
    # The student read the teacher's scenario translated: the original beside it.
    original_text: str | None = None
    translation_origin: Literal["ai", "teacher", "bank", "untranslated"] | None = None
    # The languages of the two texts, for the page's lang attributes.
    text_lang: str | None = None
    original_lang: str | None = None
    # Where the student's stated position sits in the activity's stance space, oldest first: a
    # change of mind adds one and the earlier ones stay. Empty without a stance space.
    stances: list[TeacherStanceView]
    # The student messages of this scenario the tutor marked, oldest first (the same messages as
    # mark_message_ids in the progress view). Not affected by `after`. A reference, not a score.
    marked_messages: list[TeacherMarkedMessageView]


class TeacherAttemptView(View):
    id: str
    state: SoloState
    scenario_index: int
    # Only scenarios the student has reached (index <= scenario_index).
    scenarios: list[TeacherScenarioView]
    # Oldest first; only those after the message named by ``after`` when it is given.
    messages: list[SoloMessageView]
    # The summary waiting for the student's 對／不太對, while confirming.
    candidate_summary: PersonalSummaryView | None
    revising: bool
    # Hidden (None) once the student turned it down twice.
    final_summary: FinalSummaryView | None
    final_status: FinalStatus | None
    final_revised: bool
    # The live page's own words for where the student is.
    review_status: ReviewStatus
    cells: list[SoloProgressCellView]


class TranscriptTranslate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # Also the texts that already seem to be in the teacher's language.
    force: bool = False
    # Also those that failed before; the page's follow-up requests leave them.
    retry: bool = True
    # What to translate: what the transcript page shows, or the student's analysis (more: the
    # summaries, the quotes on their own, the names of the stances and reasons).
    scope: Literal["transcript", "analysis"] = "transcript"


class AnalysisTranslate(BaseModel):
    """force and retry as in TranscriptTranslate."""

    model_config = ConfigDict(extra="forbid")

    force: bool = False
    retry: bool = True


class TranscriptTranslationItem(View):
    status: Literal["pending", "ready", "failed"]
    # part → translated words ("text" for a plain one; a summary card has several); only when ready
    parts: dict[str, str]


class TranscriptTranslationState(View):
    locale: str  # the teacher's own language
    enabled: bool
    connected: bool  # a usable AI connection exists
    available: bool  # something is, or can be, translated
    untranslated_count: int  # texts in another language with no translation yet
    failed_count: int


class TranscriptTranslationView(View):
    translations: dict[str, TranscriptTranslationItem]
    translation: TranscriptTranslationState
    remaining_batches: int


class TeacherTranscriptView(View):
    activity: TeacherActivityView
    student: TeacherStudentView
    attempt: TeacherAttemptView | None  # None until the student starts
    # By item key (message:<id>, text:<i>, lead:<i>, change:<i>, summary:<i>, stance:<i>, candidate,
    # final; the analysis also reason:<i>, conditions:<i>, unresolved:<i>, quote:<id>:<start>:<end>).
    translations: dict[str, TranscriptTranslationItem] = Field(default_factory=dict)
    translation: TranscriptTranslationState | None = None


# ---- the course roster (the 學生 tab): who is in the course, and how far each has come -------


class SoloRosterStudentView(View):
    enrollment_id: str
    display_name: str  # empty once a guest's name is forgotten
    kind: StudentKind
    # expired_guest only: its place among the course's expired guests, by joining order.
    guest_number: int | None
    email: str | None  # registered students only
    joined_at: float
    # The latest update or message of any of the student's attempts in the course; None before any.
    last_activity_at: float | None
    # Completed attempts among the activities counted in counted_activities.
    completed_activities: int


class SoloRosterSummaryView(View):
    total: int
    registered: int
    guests: int
    expired_guests: int
    deleted: int  # accounts their owners deleted; still in total


class SoloCourseRosterView(View):
    course_id: str
    course_name: str
    generated_at: float
    # The course's activities that are open or ended now (drafts, scheduled and deleted ones not).
    counted_activities: int
    summary: SoloRosterSummaryView
    # Newest last_activity_at first; students without any last, by joining order.
    students: list[SoloRosterStudentView]


# ---- T6: the teacher's statistics (the confirmed viewpoint's three fields; nothing else written)


class SoloAnalysisSummaryView(View):
    enrolled: int
    started: int
    done: int  # completed the attempt, the same definition as T5
    in_progress: int  # started - done


class SoloAnalysisStudentView(View):
    enrollment_id: str
    display_name: str
    kind: StudentKind
    guest_number: int | None  # as in SoloStudentProgressView
    confirmed_scenarios: int  # scenarios whose summary the student confirmed
    # From the latest confirmed summary; empty before the first confirmation.
    current_position: str
    reason_summary: str
    relevant_conditions: list[str]
    final_status: FinalStatus | None  # as in SoloStudentProgressView
    # As in SoloStudentProgressView: 需要留意 and the messages behind it (the transcript has them).
    marks: list[SoloMark]
    mark_message_ids: list[str]
    # The final summary the student confirmed (each scenario's position, why it moved, the final
    # position, quotes that point back to messages); None unless final_status is confirmed.
    final_summary: FinalSummaryView | None


class SoloActivityAnalysisView(View):
    activity_id: str
    title: str
    course_id: str
    course_name: str
    status: Literal["draft", "scheduled", "open", "ended"]
    ends_at: float | None
    generated_at: float
    revision_id: str | None  # the ActivityRevision these numbers belong to; None for a draft
    summary: SoloAnalysisSummaryView
    students: list[SoloAnalysisStudentView]  # every student who started, in enrollment order


# ---- 學生「我的對話」：從主流程題庫自己練習（spec §10 M12、M15） ----

PracticeCategory = Literal["life", "honesty", "self", "tech"]


class PracticeTopic(View):
    id: str
    title: str
    body: str
    category: PracticeCategory
    recommended: bool


class PracticeDialogue(View):
    activity_id: str
    attempt_id: str
    topic_id: str
    title: str  # the topic's short title; for a topic since removed, a cut of `body`
    body: str  # what the activity stored: the scenario the student actually discussed
    category: PracticeCategory | None  # None once the topic is removed from the bank
    status: Literal["in_progress", "completed"]  # completed only when the attempt is completed
    created_at: float
    updated_at: float  # the attempt's last update; the list is newest first
    available_actions: list[Literal["delete"]]
    # fb014: a completed dialogue's conclusion, so the list shows it without opening the dialogue.
    # None while in progress, and for one finished without any summary.
    conclusion: str | None = None
    # The conclusion is a final summary turned down twice and kept as 未確認.
    conclusion_unconfirmed: bool = False


class PracticeQuota(View):
    limit: int
    used_today: int
    remaining: int


class PracticeList(View):
    dialogues: list[PracticeDialogue]
    quota: PracticeQuota


class PracticeStart(TrimmedModel):
    model_config = ConfigDict(extra="forbid")

    bank_item_id: str = Field(min_length=1, max_length=40)


class PracticeStarted(View):
    activity_id: str
    attempt_id: str
    # fb023: the topic was already in dialogue, so this is that dialogue, not a new one.
    resumed: bool = False


# ---- 先試一次（老師的試答） ----------------------------------------------------------------


class TrialStart(TrimmedModel):
    """Exactly one source: a 題庫商店 topic, a 個人題庫 item, the 新增活動 page's two fields (with
    an activity's limits), or an earlier trial to start over (重新開始). The first two count in the
    trial record; a restart counts as its trial did. An unfinished trial of the same question from
    the last day is gone back to, except on a restart."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    topic_id: str | None = Field(default=None, min_length=1, max_length=40)
    bank_item_id: str | None = Field(default=None, min_length=1, max_length=36)
    title: Title | None = None
    scenario: Scenario | None = None
    restart_of: str | None = Field(default=None, min_length=1, max_length=36)
    # 新增活動's 給學生看的資料, in order: the trial's 老師的資料 (only with the typed fields)
    material_ids: list[str] = Field(default_factory=list, max_length=12)

    @model_validator(mode="after")
    def one_source(self) -> "TrialStart":
        typed = self.title is not None or self.scenario is not None
        if typed and (self.title is None or self.scenario is None):
            raise ValueError("title and scenario go together")
        others = (self.topic_id, self.bank_item_id, self.restart_of)
        if [*(value is not None for value in others), typed].count(True) != 1:
            raise ValueError(
                "give exactly one of topic_id, bank_item_id, restart_of, or title with scenario"
            )
        if self.material_ids and not typed:
            raise ValueError("material_ids go with title and scenario")
        return self


class TrialStarted(View):
    trial_id: str  # the attempt id: the trial page and the attempt actions both use it
    # The teacher's unfinished trial of this question, with something in it, not a new one.
    resumed: bool = False
    # A restart of a trial whose materials were cleared after a day: this one opened without them.
    materials_expired: bool = False


class TrialView(View):
    title: str
    # The same as the student's dialogue page; with ?record=1 available_actions is always empty.
    attempt: SoloAttemptView


class TrialRecord(View):
    """Trials of one question (same stripped title and scenario) opened from a bank, counting only
    those the teacher replied in at least once."""

    title: str
    scenario: str
    count: int
    last_at: float  # the latest trial's first reply
    latest_trial_id: str


class DecisionSourceView(CitationSourceView):
    method: Literal["tutor", "rule"]


class FactorOptionView(View):
    """One reason the tutor could mark. factor_label comes from the activity's own list; it is
    null for the catalog, whose names the page translates."""

    factor_id: str
    factor_label: str | None


class FactorStanceOptionView(View):
    stance_id: str
    stance_label: str


class DecisionFactorView(FactorOptionView):
    sources: list[DecisionSourceView]


class FactorScenarioView(View):
    scenario_index: int
    current_position: str
    stance_id: str | None
    stance_label: str | None
    evidence_status: Literal["classified", "no_verified_quote", "unclassified"]
    factors: list[DecisionFactorView]


class FactorStudentView(View):
    enrollment_id: str
    display_name: str
    scenarios: list[FactorScenarioView]


class DecisionFactorCountView(FactorOptionView):
    student_count: int


class FactorStanceView(View):
    stance_id: str | None
    stance_label: str | None
    student_count: int
    classified_count: int
    factors: list[DecisionFactorCountView]


class LabelTranslationView(View):
    """The name of a stance or a reason in the teacher's language. bank: the built-in bank's own
    words, written by people, there without asking; ai: a machine translation."""

    status: Literal["pending", "ready", "failed"]
    text: str  # empty until ready
    origin: Literal["bank", "ai"]


class DecisionFactorsView(View):
    """Class counts cover the shared opening scenario only. Later questions are individual.

    taxonomy_source: ``activity`` when this revision has its own reason list, else ``catalog``.
    taxonomy_version: the catalog's version, or the revision that holds the list.
    factors, stance_space: every reason and every stance on offer, those nobody used included.
    """

    activity_id: str
    revision_id: str | None
    taxonomy_source: Literal["catalog", "activity"]
    taxonomy_version: str
    factors: list[FactorOptionView]
    stance_space: list[FactorStanceOptionView]
    stances: list[FactorStanceView]
    students: list[FactorStudentView]
    # For reading only, apart from the evidence and the counts above, which stay as they are.
    # stance:<id> or reason:<id> → its name in the teacher's language, where that differs.
    label_translations: dict[str, LabelTranslationView] = Field(default_factory=dict)
    # enrollment → item key → what to show under the original (see TeacherTranscriptView).
    student_translations: dict[str, dict[str, TranscriptTranslationItem]] = Field(
        default_factory=dict
    )
    translation: TranscriptTranslationState | None = None


class AnalysisTranslationView(View):
    label_translations: dict[str, LabelTranslationView]
    student_translations: dict[str, dict[str, TranscriptTranslationItem]]
    translation: TranscriptTranslationState
    remaining_batches: int


# ---- 查一查 ------------------------------------------------------------------------------------

# A student's searches in one activity; failed searches, declines and searches that found nothing
# do not count.
SEARCH_LIMIT = 20
SEARCH_QUERY_LIMIT = 200
SearchKind = Literal["free", "news", "experts", "opposing", "terms"]
SearchOutcome = Literal["results", "empty", "declined", "off_topic"]


class SoloSearchBody(TrimmedModel):
    """query: the student's words (may be empty when a suggested direction is picked).
    after: the search this one follows up (追問一句)."""

    kind: SearchKind = "free"
    query: str = Field(default="", max_length=SEARCH_QUERY_LIMIT)
    after: str | None = Field(default=None, max_length=36)

    @model_validator(mode="after")
    def has_words(self) -> "SoloSearchBody":
        if self.kind == "free" and not self.query:
            raise ValueError("free search needs a query")
        return self


class SoloSearchSourceView(View):
    """title and excerpt are in the student's language when the search translated them; then
    translated_from is the page's own language (BCP 47: en, ja, zh-Hans …). None: shown as cited."""

    url: str
    title: str
    outlet: str
    excerpt: str
    translated_from: str | None


class SoloSearchPointView(View):
    """One 重點 of the 重點卡: label is its kind as the AI named it (真實案例, 研究 …); text may mark
    its key words with **…**, nothing else."""

    label: str
    text: str


class SoloSearchDigestView(View):
    """查一查's 重點卡: a lead, up to three points and a 想一想 question. The whole summary stays in
    SoloSearchView.summary (看完整摘要)."""

    lead: str
    points: list[SoloSearchPointView]
    think: str


class SoloSearchMaterialView(View):
    """The teacher's material whose words match the search best (local match, no AI)."""

    material_id: str
    title: str
    excerpt: str


class SoloSearchExpertView(View):
    """One card of 專家怎麼說: a person (or an institution) who spoke on this issue, as a page the
    web search returned says. identity is who they are (電腦科學家, 環境部); view is their view in
    the student's language; url is that page, outlet its site and title its title."""

    name: str
    identity: str
    view: str
    url: str
    outlet: str
    title: str


class SoloSearchPageView(View):
    """One found page, read on the site. display: embed (frame_url in a sandboxed frame), youtube
    (video_id in YouTube's player), reader (paragraphs, plain text only) or none (only the
    original, url). paragraphs also come with embed, for a frame that stays blank."""

    url: str
    title: str
    outlet: str
    display: Literal["embed", "youtube", "reader", "none"]
    frame_url: str | None
    video_id: str | None
    paragraphs: list[str]


class SoloSearchTermView(View):
    """One line of 名詞解釋: a term of the scenario and a short, plain meaning, on the page url."""

    term: str
    meaning: str
    url: str


class SoloSearchView(View):
    id: str
    kind: SearchKind
    query: str
    search_terms: str
    outcome: SearchOutcome
    counted: bool
    summary: str
    # None for searches kept before the 重點卡, and when the AI's answer was plain prose.
    digest: SoloSearchDigestView | None
    sources: list[SoloSearchSourceView]
    material: SoloSearchMaterialView | None
    suggestions: list[str]
    experts: list[SoloSearchExpertView]
    # 名詞解釋 (kind terms): empty for searches kept before, which show the 重點卡.
    glossary: list[SoloSearchTermView]
    created_at: float


class SoloSearchList(View):
    """used: counted searches of this activity; in 我的練習, of every start of this topic.
    available: whether the AI this activity runs on can search the web now (a course's own
    connection, or the 系統 AI for 我的練習); False shows why 查一查 cannot be used before the
    student types.
    ended: the activity takes no more searches and reads no more pages; what was found stays
    listed, with its links."""

    limit: int
    used: int
    available: bool
    ended: bool
    items: list[SoloSearchView]
