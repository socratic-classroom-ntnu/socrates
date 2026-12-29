"""後台 API 的形狀（spec 〈介面〉）。"""

from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field

from app.modules.ai_connection.contracts import ModelOption
from app.modules.ai_providers.contracts import Effort
from app.modules.platform.model_base import TrimmedModel


# Why a switch cannot be turned on yet: the 系統 AI fallback needs the 系統 AI, voice mode needs a
# voice connection (後台 spec P41, P48).
EnableBlocked = Literal["SYSTEM_AI_NOT_CONFIGURED", "VOICE_AI_NOT_CONFIGURED"]


class ToggleView(BaseModel):
    key: str
    name: str
    description: str
    enabled: bool
    # Null until an admin changes the switch (spec P25).
    updated_at: float | None
    updated_by_name: str | None
    # Asked before turning the switch off; null = no confirmation (spec P35).
    disable_warning: str | None
    # Why the switch cannot be turned on right now (the 後台 greys it out); null = it can.
    enable_blocked: EnableBlocked | None


class ToggleUpdate(TrimmedModel):
    enabled: bool


class AdminView(BaseModel):
    account_id: str
    username: str
    display_name: str
    account_role: str
    is_you: bool


class AdminCreate(TrimmedModel):
    username: str


class SystemAIInput(BaseModel):
    """The 系統 AI form (spec 〈介面〉). No length or format limits here: a rejected value would be
    echoed back in FastAPI's 422, and the key must never be (spec P37). `admin.system_ai`
    checks every field and answers with an error code only."""

    adapter: str
    model: str
    api_key: str | None = None
    base_url: str | None = None
    # 思考強度. Left out = the saved connection's (same service and address), else medium.
    effort: Effort | None = None


class SystemAITestView(BaseModel):
    ok: Literal[True] = True


class AdminAuthor(BaseModel):
    kind: Literal["admin"] = "admin"
    name: str


class DeployAuthor(BaseModel):
    """Imported from SOCRATES_PRACTICE_LLM_* at startup; no admin has changed it since (P31)."""

    kind: Literal["deploy"] = "deploy"


class SystemAIView(BaseModel):
    # A usable connection: present, enabled, key decrypts (spec P30). False → the rest is null.
    configured: bool
    adapter: str | None
    model: str | None
    base_url: str | None
    key_last4: str | None
    # 思考強度; a connection saved before there was a choice reads as medium.
    effort: Effort | None
    # False = 這個模型不能調思考強度: calls are sent without one.
    effort_adjustable: bool
    updated_at: float | None
    updated_by: Annotated[AdminAuthor | DeployAuthor, Field(discriminator="kind")] | None
    fallback_enabled: bool


class SystemAIModelsInput(BaseModel):
    """Where to list models from (spec P40); like SystemAIInput, unchecked here."""

    adapter: str
    api_key: str | None = None
    base_url: str | None = None


class SystemAIModelsView(BaseModel):
    models: list[ModelOption]


# ---- 語音連線（spec P42–P49）----


class VoiceAIInput(BaseModel):
    """The voice form. Unchecked here for the same reason as SystemAIInput: `admin.voice_ai`
    checks every field and answers with an error code only (P37, P49)."""

    adapter: str
    model: str
    voice_name: str
    api_key: str | None = None


class VoiceAIModelsInput(BaseModel):
    adapter: str
    api_key: str | None = None


class VoiceAIView(BaseModel):
    # A usable voice connection (spec P43). False → the connection fields are null.
    configured: bool
    adapter: str | None
    model: str | None
    voice_name: str | None
    key_last4: str | None
    updated_at: float | None
    updated_by: Annotated[AdminAuthor | DeployAuthor, Field(discriminator="kind")] | None
    voice_mode_enabled: bool
    # Each service's voices (product names), and the one the form picks first (P44).
    voices: dict[str, list[str]]
    default_voices: dict[str, str]


# ---- 報表：QA 在網站上照題單作答後，從後台紀錄算出的評測與語音用量 ----


class EvalCaseView(BaseModel):
    """One case of the eval set, with what the recorded runs of it scored (0–1; null = unmeasured)."""

    id: str
    category: str
    # What the student types, in order, each as its own message.
    messages: list[str]
    # The site language the case expects the student to have chosen.
    locale: str
    runs: int
    schema_: float | None = Field(alias="schema", serialization_alias="schema")
    move: float | None
    flags: float | None
    check: float | None
    language: float | None
    leaked: int
    notes: list[str]

    model_config = {"populate_by_name": True}


class EvalMeasureView(BaseModel):
    key: Literal["schema", "flags", "move", "check", "language", "citations"]
    rate: float | None
    count: int


class EvalReportView(BaseModel):
    scenario: str
    tutor_goal: str
    days: int
    runs: int
    leaked: int
    totals: list[EvalMeasureView]
    cases: list[EvalCaseView]


class VoiceSessionView(BaseModel):
    at: float
    username: str | None
    endpoint: str
    model: str | None
    input_tokens: int
    output_tokens: int
    audio_input_tokens: int
    audio_output_tokens: int
    # Connection time of a model billed by time (GPT-Live), which reports no tokens.
    seconds: float | None = None
    # Null when no rate is set (voice) or the call recorded none (the confirmation judge).
    cost: float | None


class VoiceTotalsView(BaseModel):
    sessions: int
    input_tokens: int
    output_tokens: int
    seconds: float = 0
    cost: float | None


class VoiceReportView(BaseModel):
    days: int
    # Whether VOICE_INPUT_COST_PER_MILLION and VOICE_OUTPUT_COST_PER_MILLION are both set.
    costed: bool
    sessions: list[VoiceSessionView]
    totals: VoiceTotalsView


class InteractionCountView(BaseModel):
    kind: Literal["request", "model"]
    name: str
    count: int
    last_at: float


class InteractionLogView(BaseModel):
    """後台「分析紀錄」的摘要：每一種操作／模型程式各幾筆；完整紀錄用 export 下載。"""

    days: int
    # Recording now: the switch is on and the deployment set INTERACTION_LOG_KEY.
    enabled: bool
    total: int
    # How many different de-identified people the records come from.
    subjects: int
    counts: list[InteractionCountView]


class InteractionRecordView(BaseModel):
    at: float
    kind: Literal["request", "model"]
    name: str
    subject: str | None
    outcome: str
    latency_ms: int | None
    data: dict[str, Any]


class InteractionExportView(BaseModel):
    """Every record in the range, oldest first; the page saves them as JSON Lines."""

    days: int
    records: list[InteractionRecordView]
