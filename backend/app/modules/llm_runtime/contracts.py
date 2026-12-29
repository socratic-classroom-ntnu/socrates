"""Public structured-output contracts owned by LLM Runtime."""

import re
from typing import Annotated, Literal
from pydantic import BeforeValidator, Field, field_validator, model_validator
from app.modules.platform.contracts import Strict

# A stance-space id, or null when there is none. Some models (Claude Haiku) write "" for null;
# that reads as null, since asking again for "content" would make them pick a stance instead.
StanceId = Annotated[
    Annotated[str, Field(min_length=1, max_length=64)] | None,
    BeforeValidator(lambda v: None if v == "" else v),
]


class Option(Strict):
    id: str = Field(min_length=1, max_length=64)
    text: str = Field(min_length=1, max_length=2000)


class PublicQuestion(Strict):
    """A question as students and the LLM see it: no teacher-only routing fields."""

    id: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1, max_length=300)
    scenario: str = Field(min_length=1, max_length=12000)
    options: list[Option] = Field(min_length=2)
    duration_seconds: int = Field(default=90, ge=1)
    argument_required: bool = True
    tutor_goal: str = Field(default="協助學生照見自己的立場與理由。", max_length=2000)
    probe_hints: list[str] = Field(
        default_factory=lambda: ["你採用的原則是什麼？條件改變時，你會如何判斷？"], max_length=20
    )
    max_focus_turns: int = Field(default=3, ge=1)
    focus_response_seconds: int = Field(default=90, ge=5)
    sender_point_cap: int = Field(default=5, ge=0)
    receiver_point_cap: int = Field(default=25, ge=0)
    # Group runs: each student's own follow-up dialogue before the multi-person stage.
    max_personal_turns: int = Field(default=6, ge=1, le=20)
    personal_seconds: int = Field(default=600, ge=30)

    @field_validator("probe_hints")
    @classmethod
    def probe_hint_length(cls, hints: list[str]) -> list[str]:
        if any(len(hint) > 2000 for hint in hints):
            raise ValueError("每則追問方向最多 2000 字")
        return hints

    @model_validator(mode="after")
    def distinct(self) -> "PublicQuestion":
        if len({o.id for o in self.options}) != len(self.options):
            raise ValueError("選項 id 請各自唯一")
        return self


class Observations(Strict):
    # Every field is required: a reply that omits one is a failed reply, not "not met"
    # (design spec §13.2 layer 3).
    has_position: bool
    has_reason: bool
    reason_tested: bool
    position_shifted: bool
    principle_label: Literal["後果主義", "義務論", "混合", "未明"]


Guard = Literal["on_topic", "off_topic", "instruction_override"]


class TutorTurn(Strict):
    reply_text: str = Field(min_length=1, max_length=16000)
    observations: Observations
    move: Literal["probe", "clarify", "challenge", "reflect", "summarize"] = "probe"
    micro_summary: str = ""
    guard: Guard = "on_topic"


class PersonalSummary(Strict):
    """The tutor's candidate reading of one student's stance; the student confirms or revises it."""

    # Empty until the student states one (some models write "" then); has_position and has_reason
    # in observations, not these strings, decide whether the summary can be confirmed.
    current_position: str = Field(max_length=2000)
    reason_summary: str = Field(max_length=4000)
    relevant_conditions: list[str] = Field(default_factory=list, max_length=12)
    unresolved_issue: str = Field(default="", max_length=2000)
    # Why the reasons sit near observations.principle_label; empty when the label is 未明.
    principle_note: str = Field(default="", max_length=300)


class PersonalTutorTurn(Strict):
    """personal_tutor output: one follow-up plus observations; the backend policy decides."""

    reply_text: str = Field(min_length=1, max_length=16000)
    observations: Observations
    # hypothetical: the follow-up poses an extended scenario the original question does not have.
    move: Literal["probe", "clarify", "challenge", "reflect", "summarize", "hypothetical"] = "probe"
    summary: PersonalSummary
    guard: Guard = "on_topic"


class SummaryResult(Strict):
    text: str = Field(min_length=1, max_length=20000)
    key_points: list[str] = Field(default_factory=list)


class DynamicResult(Strict):
    """Generated question envelope; routing fields are forbidden by PublicQuestion."""

    question: PublicQuestion


class LLMStudentTurn(Strict):
    action_mode: Literal["answer", "focus", "viewpoint", "final_reflection"]
    option_id: str = ""
    text: str = Field(min_length=1, max_length=12000)
    relation: Literal["supports", "challenges", "qualifies", "revises"] = "qualifies"
    should_confirm: bool = True
    guard: Guard = "on_topic"


class OtherSuggestionResult(Strict):
    suggestion_text: str = Field(min_length=1, max_length=1000)


class ScriptAssistResult(Strict):
    """Structured output for the AI-assisted authoring use case."""

    title: str = Field(min_length=1, max_length=300)
    scenario: str = Field(min_length=1, max_length=12000)
    options: list[str] = Field(min_length=2, max_length=4)
    tutor_goal: str = Field(min_length=1, max_length=2000)
    probe_hints: list[str] = Field(min_length=1, max_length=6)
    rationale: str = Field(max_length=2000)


# --- Solo activity (docs/classroom/PROMPT-DESIGN.md) ---
# Every 0/1 flag is an integer with ge/le rather than Literal[0, 1]: Gemini's responseSchema has
# documented enums for strings only, while all three providers accept integer minimum/maximum.
Flag = Annotated[int, Field(ge=0, le=1)]


class SoloFlags(Strict):
    """Ten 0/1 judgments about the student's latest message only (PROMPT-DESIGN §3).

    Every field is required: a reply that omits one is a failed reply, not 0. Metrics are computed
    from these by the backend; the student never sees them.
    """

    off_topic: Flag
    malicious_off_topic: Flag
    danger_tendency: Flag
    low_effort: Flag
    gave_reason: Flag
    used_example: Flag
    considered_counterpoint: Flag
    built_on_tutor: Flag
    asked_question: Flag
    self_corrected: Flag


class GroupTutorTurn(PersonalTutorTurn):
    """personal_tutor output in the group class: PersonalTutorTurn plus the same ten flags as the
    solo activity, so group-dialogue computes its student metrics from one flag definition."""

    flags: SoloFlags


class SoloObservations(Observations):
    """Observations plus the stance id, so policy.should_advance accepts them unchanged."""

    # The stance-space id the student holds; null before they state a position.
    stance_id: StanceId


class Citation(Strict):
    """One quote from the transcript. The backend checks message_ref belongs to this student and
    attempt and that quote is a substring of that message; invalid citations are dropped, not
    fatal, so neither field carries a pattern here."""

    message_ref: str = Field(min_length=1, max_length=16)
    quote: str = Field(min_length=1, max_length=500)


class LocatedCitation(Strict):
    """A validated citation as the caller stores it: the message and where the quote sits.

    start and end count UTF-16 code units (JavaScript string indices, the public contract's
    unit); end is exclusive. In Python, slice text.encode("utf-16-le")[2 * start : 2 * end].
    """

    message_id: str = Field(min_length=1)
    quote: str = Field(min_length=1)
    start: int = Field(ge=0)
    end: int = Field(ge=1)


class SummaryPoint(Strict):
    text: str = Field(min_length=1, max_length=1000)
    sources: list[Citation] = Field(max_length=5)


class CitedSummary(Strict):
    """The cited summary shape (§5); the final summary builds on it."""

    points: list[SummaryPoint] = Field(min_length=1, max_length=8)


class ReasonCitation(Citation):
    """Omitted on older turns. An explicit empty list means no supported factor."""

    factor_ids: list[str] | None = None

    @field_validator("factor_ids", mode="before")
    @classmethod
    def tolerate_invalid_tags(cls, value: object) -> list[str] | None:
        # Optional analytics must not invalidate the student's quotation or tutor reply.
        if value is None:
            return None
        if not isinstance(value, list):
            return []
        return [item for item in value if isinstance(item, str)]


class SoloSummary(PersonalSummary):
    """The per-turn candidate summary, plus the student's words it rests on."""

    sources: list[ReasonCitation] = Field(max_length=5)


class SoloTutorTurn(Strict):
    """solo_tutor output: one Socratic reply in output_locale plus flags and observations."""

    reply_text: str = Field(min_length=1, max_length=16000)
    move: Literal["probe", "clarify", "challenge", "reflect", "hypothetical", "summarize"]
    observations: SoloObservations
    flags: SoloFlags
    # Every turn, as in PersonalTutorTurn: the backend decides from this turn's observations
    # whether the student confirms, so the summary must already be there.
    summary: SoloSummary
    guard: Guard


class SoloAfterSummaryFlags(Strict):
    """The flags solo_after_summary judges on the student's latest message: only the ones the
    teacher must not miss (需要留意) and the one the pull-back needs. The rest of SoloFlags feed the
    teacher's rates, which never count a message after the confirmed final summary."""

    off_topic: Flag
    malicious_off_topic: Flag
    danger_tendency: Flag


class SoloAfterSummaryTurn(Strict):
    """solo_after_summary output: talking on after the confirmed final summary (O10). Exactly three
    fields, all required: reply_text, flags and guard. No observations, no summary, no stance, so
    nothing confirmed can change."""

    reply_text: str = Field(min_length=1, max_length=16000)
    flags: SoloAfterSummaryFlags
    guard: Guard


class ConditionChange(Strict):
    """The one condition an extension changes, shown to the student as before → after.

    condition names that one condition, so a change that touches two of them shows up as a
    condition naming two things; judging that is the evals' job, not the schema's.
    """

    condition: str = Field(min_length=1, max_length=60)
    before: str = Field(min_length=1, max_length=300)
    after: str = Field(min_length=1, max_length=300)

    @model_validator(mode="after")
    def changed(self) -> "ConditionChange":
        if self.before == self.after:
            raise ValueError("延伸情境必須真的改變一個條件")
        return self


class ScenarioExtension(Strict):
    """scenario_extension output: the next scenario for one student after a confirmed stage.

    A single change object, not a list, so the model cannot alter two conditions at once. The first
    scenario is the teacher's text verbatim; only later ones are generated.
    """

    scenario: str = Field(min_length=1, max_length=2000)
    change: ConditionChange
    # The confirmed words of the student's that this change tests.
    sources: list[Citation] = Field(min_length=1, max_length=3)
    # What Socrates says to open the new scenario, shown after its text: the viewpoint just
    # confirmed, the one change, and a question for the first intuition. The student sees it.
    lead: str = Field(min_length=1, max_length=300)


class Stance(Strict):
    id: str = Field(min_length=1, max_length=64)
    label: str = Field(min_length=1, max_length=200)
    description: str = Field(min_length=1, max_length=2000)


# The reason the backend adds after the others; the model never writes it.
OTHER_REASON_ID = "other"
MAX_WRITTEN_REASONS = 12


class Reason(Strict):
    """One thing a student may care about in this narrative. It says what matters, not which side
    it supports, so it belongs to no stance: students on different stances can share a reason."""

    id: str = Field(min_length=1, max_length=32)
    # 40 leaves room for English and other Western languages; the template keeps Chinese short.
    label: str = Field(min_length=1, max_length=40)
    description: str = Field(min_length=1, max_length=300)

    @field_validator("id")
    @classmethod
    def plain_id(cls, value: str) -> str:
        if not re.fullmatch(r"[a-z0-9]+", value):
            raise ValueError("理由 id 只能用小寫英文字母與數字")
        return value


class ActivityExpansion(Strict):
    """activity_expansion output: the teacher's narrative → a stance space, the reasons students
    may give, and probe directions.

    The teacher reviews and edits this before it is locked into the ActivityRevision.
    """

    stances: list[Stance] = Field(min_length=2, max_length=6)
    tutor_goal: str = Field(min_length=1, max_length=2000)
    probe_hints: list[str] = Field(min_length=1, max_length=6)
    # Empty for an activity written before reasons existed. 13 = 12 written ones and 「其他」.
    reasons: list[Reason] = Field(default=[], max_length=MAX_WRITTEN_REASONS + 1)

    @model_validator(mode="after")
    def distinct(self) -> "ActivityExpansion":
        if len({s.id for s in self.stances}) != len(self.stances):
            raise ValueError("立場 id 請各自唯一")
        if len({r.id for r in self.reasons}) != len(self.reasons):
            raise ValueError("理由 id 請各自唯一")
        if len(self.written_reasons()) > MAX_WRITTEN_REASONS:
            raise ValueError(f"「其他」以外的理由最多 {MAX_WRITTEN_REASONS} 個")
        return self

    def written_reasons(self) -> list[Reason]:
        """The reasons without the backend's 「其他」."""
        return [r for r in self.reasons if r.id != OTHER_REASON_ID]


class StanceClassification(Strict):
    """stance_classify output: which stance in the space the student's free text states.

    stance_id is null when the student has not yet stated a recognisable claim or none fits;
    the backend, not the model, checks the id exists in the activity's stance space.
    """

    stance_id: StanceId
    confidence: Literal["low", "medium", "high"]
    rationale: str = Field(min_length=1, max_length=1000)


class VoiceConfirmation(Strict):
    """voice_confirmation output: in voice mode, whether the student agreed to the summary read to them.

    faithful: what the voice model actually said keeps the summary's meaning (it may be reworded,
    but nothing is changed, left out or added). verdict: what the student's answer means. quote: the
    words of the answer the verdict rests on, copied from the student's transcript.
    """

    faithful: bool
    verdict: Literal["agree", "disagree", "addition", "unclear"]
    quote: str = Field(max_length=500)


class TrajectoryStep(Strict):
    """One confirmed stage of the student's thinking, oldest first."""

    stance_id: StanceId
    position: str = Field(min_length=1, max_length=2000)
    # Why the student moved here from the previous step; empty for the first step.
    shift_reason: str = Field(max_length=2000)
    sources: list[Citation] = Field(max_length=5)


class FinalSummary(CitedSummary):
    """final_summary output: a cited summary of the confirmed stages, plus the line of thought."""

    trajectory: list[TrajectoryStep] = Field(min_length=1, max_length=12)
    final_position: str = Field(min_length=1, max_length=2000)
    reasoning_style: str = Field(min_length=1, max_length=1000)
    open_question: str = Field(max_length=1000)
    # The whole summary in the platform's base language, used only for embeddings (radar).
    normalized_text: str = Field(min_length=1, max_length=8000)


class RadarDimension(Strict):
    name: str = Field(min_length=1, max_length=60)
    low_pole: str = Field(min_length=1, max_length=300)
    high_pole: str = Field(min_length=1, max_length=300)


class RadarAxisName(RadarDimension):
    # Index of the PCA axis this name belongs to, as given in the input.
    axis_index: int = Field(ge=0, le=5)


class RadarAxisNames(Strict):
    """radar_axis_naming output: a name and two pole descriptions per embedding axis."""

    axes: list[RadarAxisName] = Field(min_length=1, max_length=6)

    @model_validator(mode="after")
    def distinct(self) -> "RadarAxisNames":
        if len({a.axis_index for a in self.axes}) != len(self.axes):
            raise ValueError("每個軸只能命名一次")
        return self


class RadarDimensions(Strict):
    """radar_dimensions output (fallback route, fewer than 15 students): 4–6 dimensions."""

    dimensions: list[RadarDimension] = Field(min_length=4, max_length=6)

    @model_validator(mode="after")
    def distinct(self) -> "RadarDimensions":
        # A repeated dimension would be scored as two axes and skew the chart.
        if len({d.name.casefold() for d in self.dimensions}) != len(self.dimensions):
            raise ValueError("維度名稱不可重複")
        return self


class RadarScore(Strict):
    dimension_index: int = Field(ge=0, le=5)
    score: int = Field(ge=0, le=4)
    sources: list[Citation] = Field(max_length=3)


class RadarScores(Strict):
    """radar_scoring output: one student's 0–4 score on each dimension, with citations."""

    scores: list[RadarScore] = Field(min_length=1, max_length=6)

    @model_validator(mode="after")
    def distinct(self) -> "RadarScores":
        if len({s.dimension_index for s in self.scores}) != len(self.scores):
            raise ValueError("每個維度只能評一次")
        return self


class ActivityDraftOutput(Strict):
    """activity_draft output: the teacher's materials (and searched reports) → a title and a
    scenario for a new solo activity.

    The fields are written in this order on purpose: the model first argues the dispute
    (why_contested, pro_case, con_case), then says whether it needs more facts, and only then
    writes the question. needs_research=1 asks the backend to search the web with research_focus;
    title and scenario are then empty. source_ids may only name ids of kind=search materials: the
    backend maps them back to the reports it found, the model never writes a link. The lengths
    leave room over the activity's own caps (title 40, or 100 when not Chinese; scenario 300); a longer answer is asked again shorter by
    the caller, since a schema failure here would not be retried.
    """

    why_contested: str = Field(max_length=400)
    pro_case: str = Field(max_length=400)
    con_case: str = Field(max_length=400)
    # 0/1 rather than bool or Literal, as in the solo activity's contracts (Gemini's responseSchema).
    needs_research: int = Field(ge=0, le=1)
    research_focus: str = Field(max_length=400)
    title: str = Field(max_length=200)
    scenario: str = Field(max_length=600)
    source_ids: list[str] = Field(max_length=12)


class ResearchScreen(Strict):
    """student_research_screen output: before a student's 查一查 is searched, whether it asks
    for the answer to the activity's question, and the search terms to use.

    own_thinking=1: the student asks what to think or which side is right — nothing is searched,
    the page sends them back to the tutor. off_topic=1: the question has nothing to do with the
    scenario or its issue (a game, a celebrity, another subject's homework) — nothing is searched
    either; an extension of the issue that the scenario does not mention is on topic.
    query: short search terms (empty when own_thinking or off_topic is 1).
    suggestions: other, shorter ways to search for the same thing, shown when nothing is found.
    """

    # 0/1 rather than bool, as in the solo activity's contracts (Gemini's responseSchema).
    own_thinking: int = Field(ge=0, le=1)
    off_topic: int = Field(ge=0, le=1)
    query: str = Field(max_length=120)
    suggestions: list[str] = Field(max_length=3)


class WebSource(Strict):
    """A page the provider's web search attached to its answer (not a link the model wrote)."""

    url: str = Field(min_length=1, max_length=2000)
    title: str = Field(max_length=300)
    quote: str = Field(max_length=1500)


class PlainMeaning(Strict):
    index: int = Field(ge=0, le=9)
    meaning: str = Field(max_length=200)


class TermRewrite(Strict):
    """term_rewrite output: 名詞解釋 meanings that ran over the limit, each said again in plain,
    spoken words within it; index is the term's place in the input."""

    terms: list[PlainMeaning] = Field(max_length=10)


class TranslatedPage(Strict):
    """One page of source_translation: index is the page's place in the input; language is the
    page's own (BCP 47); title and excerpt are in output_locale."""

    index: int = Field(ge=0, le=9)
    language: str = Field(min_length=2, max_length=20)
    title: str = Field(max_length=300)
    excerpt: str = Field(max_length=600)


class TranslatedText(Strict):
    """One text of source_translation: id is the input's; text is it in output_locale."""

    id: str = Field(min_length=1, max_length=40)
    text: str = Field(max_length=4000)


class SourceTranslation(Strict):
    """source_translation output: what 查一查 found that was left in another language, put in the
    student's: pages are the cited pages' titles and excerpts, texts what the search's own answer
    says (重點卡, summary, experts, terms)."""

    pages: list[TranslatedPage] = Field(max_length=10)
    texts: list[TranslatedText] = Field(default_factory=list, max_length=20)


class TranslatedItem(Strict):
    """One text of content_translation: id is the input's; source_language is the language the
    text was written in (BCP 47); text is it in output_locale."""

    id: str = Field(min_length=1, max_length=40)
    source_language: str = Field(min_length=2, max_length=20)
    text: str = Field(max_length=20000)


class ContentTranslationResult(Strict):
    """content_translation output: what teachers and students wrote, each in output_locale."""

    items: list[TranslatedItem] = Field(max_length=200)


class WebResearch(Strict):
    """activity_research output: a briefing written from a web search, and the pages the
    provider says it rests on. Built by the provider adapter from the answer and its citations."""

    text: str = Field(min_length=1, max_length=8000)
    sources: list[WebSource] = Field(max_length=20)
