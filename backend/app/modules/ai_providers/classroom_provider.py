"""The errors a classroom provider call raises; classroom_gateway makes the calls."""


class ProviderWait(RuntimeError):
    def __init__(self, reason, seconds=60):
        self.reason, self.seconds = reason, seconds
        super().__init__(reason)


class ProviderHTTPError(ProviderWait):
    """A provider answered with an error status. `reason` stays what every caller already
    handles; `status` and the provider's `error` object (never the request, which carries the
    key) let the 後台 test sort the failure (spec P33)."""

    def __init__(self, reason, seconds=60, *, status: int, error: dict | None):
        super().__init__(reason, seconds)
        self.status, self.error = status, error


class ProviderRefused(ProviderWait):
    """The provider declined to answer (Claude's stop_reason "refusal", OpenAI's refusal or
    content filter, Gemini's safety block). The call itself worked, and the same input is very
    likely declined again, so this is not an outage to retry."""

    def __init__(self):
        super().__init__("PROVIDER_REFUSAL", 30)


class ProviderSchemaMismatch(ProviderWait):
    """The reply broke the schema, or was not JSON at all. `fields` names each failure as (path,
    rule), e.g. ("summary.reason_summary", "string_too_short"), so llm-runtime can re-ask with the
    reason; the path is "" for the whole reply. Never the values: they may quote the student, and
    neither may a path (a key the model made up is written "?"). `audit` is the failed call's, set
    by classroom_gateway.generate, so a re-ask can count both calls. `format_errors` is every
    failed try of one guarded call, set by llm-runtime for the caller's audit."""

    def __init__(self, fields: list[tuple[str, str]], usage: dict | None = None):
        super().__init__("PROVIDER_SCHEMA_MISMATCH", 30)
        self.fields, self.usage = fields, usage or {}
        self.audit: dict = {}
        self.format_errors: list[dict] = []
