"""Solo activity routes under /solo: attempts, the teacher's live progress, statistics and radar.

Not under /activities/...: course_management's ``POST /activities/{id}/{action}`` would take
these requests first. Actions follow the state-machine convention ``POST /{resource}/{id}/{action}``
and are 1:1 with ``available_actions``. A provider call runs outside the transaction that saved
the student's message (AGENTS.md: 學生訊息先落地才呼叫 provider).
"""

import asyncio
from contextlib import suppress
import functools
import time
from typing import Annotated, Literal

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Body,
    Path,
    Query,
    Request,
    Response,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.exceptions import RequestValidationError

from app.modules.ai_providers import service as ai_service
from app.modules.identity_access import service as auth
from app.modules.identity_access.service import account, same_origin
from app.modules.platform import etag
from app.modules.platform.errors import DomainError
from app.modules.platform.storage import transaction
from app.modules.solo_activity import (
    analysis,
    analysis_translation,
    own_transcript,
    practice,
    progress,
    radar,
    research,
    roster,
    scenario_wait,
    teacher_attempt,
    translating,
    trials,
)
from app.modules.solo_activity import service as service
from app.modules.solo_activity import voice_relay
from app.modules.solo_activity import voice_selection
from app.modules.solo_activity.repositories import SoloAttempt
from app.modules.solo_activity.contracts import (
    ACTION_BODIES,
    AnalysisTranslate,
    AnalysisTranslationView,
    DecisionFactorsView,
    RadarDimensionUpdate,
    RadarView,
    ScenarioTranslationView,
    SoloActionBody,
    SoloActivityAnalysisView,
    SoloActivityProgressView,
    SoloActivityView,
    SoloAttemptExportView,
    SoloAttemptView,
    SoloAction,
    PracticeList,
    PracticeStart,
    PracticeStarted,
    PracticeTopic,
    SoloCourseRosterView,
    SoloSearchBody,
    SoloSearchList,
    SoloSearchPageView,
    SoloSearchView,
    TeacherTranscriptView,
    TranscriptTranslate,
    TranscriptTranslationView,
    TrialRecord,
    TrialStart,
    TrialStarted,
    TrialView,
)

router = APIRouter(prefix="/solo", tags=["solo"])


@router.get("/practice/bank", response_model=list[PracticeTopic])
def get_practice_bank(request: Request) -> Response:
    """The main-flow bank; guests may read it (their 我的對話 page shows the topics locked)."""
    with transaction() as db:
        current, _ = account(db, request, allow_guest=True)
        raw, tag = practice.bank_payload(current)
    headers = {"ETag": tag, "Cache-Control": "private, no-cache"}
    if etag.matches(request.headers.get("if-none-match"), tag):
        return Response(status_code=304, headers=headers)
    return Response(content=raw, media_type="application/json", headers=headers)


@router.get("/practice", response_model=PracticeList)
def get_practice(request: Request):
    with transaction() as db:
        current, _ = account(db, request)
        return practice.practice_list(db, current, service.now())


@router.post("/practice", response_model=PracticeStarted, status_code=201)
def start_practice(body: PracticeStart, request: Request):
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        return practice.start_practice(db, current, body.bank_item_id)


@router.delete("/practice/{attempt_id}", status_code=204)
def delete_practice(attempt_id: str, request: Request) -> Response:
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        practice.delete_practice(db, current, attempt_id)
    return Response(status_code=204)


@router.post("/trials", response_model=TrialStarted, status_code=201)
async def start_trial(body: TrialStart, request: Request):
    """老師的「先試一次」：同一題有還沒聊完的試答就接回那一場，否則開一場新的；對話之後照樣走 POST /solo/attempts/{id}/{action}。"""
    # A question in another language is translated first, between the two transactions.
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        prepared = trials.prepare_trial(db, current, body)
    if isinstance(prepared, dict):
        return prepared
    results = await trials.translate_trial(prepared)
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        return trials.open_trial(db, current, prepared, results)


@router.get("/trials/records", response_model=list[TrialRecord])
def get_trial_records(request: Request):
    with transaction() as db:
        current, _ = account(db, request)
        return trials.records(db, current)


@router.get("/trials/{trial_id}", response_model=TrialView)
def get_trial(trial_id: str, request: Request, record: bool = False):
    """record=1 is 看試答紀錄: the same dialogue, read only (no available_actions)."""
    with transaction() as db:
        current, _ = account(db, request)
        return trials.trial_view(db, current, trial_id, record)


@router.get("/activities/{activity_id}", response_model=SoloActivityView)
def get_solo_activity(activity_id: str, request: Request):
    with transaction() as db:
        current, _ = account(db, request, allow_guest=True)
        return service.activity_view(db, current, activity_id, service.now())


@router.get(
    "/activities/{activity_id}/scenario-translation", response_model=ScenarioTranslationView
)
def get_scenario_translation(activity_id: str, request: Request):
    with transaction() as db:
        current, _ = account(db, request, allow_guest=True)
        waiting = scenario_wait.translating(db, current, activity_id, service.now())
        return {"translating": waiting}


@router.post("/activities/{activity_id}/attempt", response_model=SoloAttemptView)
def start_attempt(activity_id: str, request: Request):
    with transaction() as db:
        current, _ = account(db, request, mutation=True, allow_guest=True)
        return service.start(db, current, activity_id, service.now())


@router.get("/attempts/{attempt_id}", response_model=SoloAttemptView)
def get_attempt(attempt_id: str, request: Request):
    with transaction() as db:
        current, _ = account(db, request, allow_guest=True)
        return service.attempt_view(db, current, attempt_id, service.now())


@router.get("/attempts/{attempt_id}/export", response_model=SoloAttemptExportView)
def export_attempt(
    attempt_id: str,
    request: Request,
    utc_offset: Annotated[int | None, Query(ge=-14 * 60, le=14 * 60)] = None,
):
    """The student's own conversation and summaries as Markdown; nobody else's, teacher included.
    utc_offset: how many minutes the student's clock is ahead of UTC; the file is dated by it."""
    with transaction() as db:
        current, _ = account(db, request, allow_guest=True)
        return own_transcript.export(db, current, attempt_id, service.now(), utc_offset)


@router.post("/attempts/{attempt_id}/{action}", response_model=SoloAttemptView)
async def act_on_attempt(
    attempt_id: str,
    action: SoloAction,
    request: Request,
    background: BackgroundTasks,
    body: Annotated[SoloActionBody | None, Body()] = None,
):
    expected = ACTION_BODIES.get(action)
    if (expected is None) != (body is None) or (expected and not isinstance(body, expected)):
        if expected is not None and body is None:
            # Without its body an action that is not offered now is refused as unavailable.
            with transaction() as db:
                current, _ = account(db, request, allow_guest=True)
                service.ensure_available(db, current, attempt_id, action, service.now())
        raise RequestValidationError(
            [{"type": "body_mismatch", "loc": ("body",), "msg": f"{action} body", "input": None}]
        )
    with transaction() as db:
        current, _ = account(db, request, mutation=True, allow_guest=True)
        prepared = service.begin_action(
            db, current, attempt_id, action, body, service.now(), practice_clock=service.now
        )
    return await service.finish_action(
        prepared, lambda later: background.add_task(service.write_deferred, later)
    )


@router.get("/activities/{activity_id}/searches", response_model=SoloSearchList)
def get_searches(activity_id: str, request: Request):
    """The student's own 查一查 in this activity (剛才查過的)."""
    with transaction() as db:
        current, _ = account(db, request, allow_guest=True)
        return research.searches(db, current, activity_id, service.now())


@router.post("/activities/{activity_id}/searches", response_model=SoloSearchView, status_code=201)
async def search(activity_id: str, body: SoloSearchBody, request: Request):
    """查一查: the provider is awaited outside the transaction that checked the student may."""
    with transaction() as db:
        current, _ = account(db, request, mutation=True, allow_guest=True)
        prepared = research.prepare(db, current, activity_id, body, service.now())
    return await research.run(prepared, service.now)


@router.get(
    "/activities/{activity_id}/searches/{search_id}/{listed}/{position}/page",
    response_model=SoloSearchPageView,
)
async def found_page(
    activity_id: str,
    search_id: str,
    listed: research.FoundList,
    position: Annotated[int, Path(ge=0, le=50)],
    request: Request,
):
    """The page behind one result of 查一查 (experts: a 專家怎麼說 card; sources: a web result), to
    read beside the dialogue. No address is taken from the request; the page is fetched outside the
    transaction that checked it is the student's."""
    with transaction() as db:
        current, _ = account(db, request, allow_guest=True)
        page = research.found_page(
            db, current, activity_id, search_id, listed, position, service.now()
        )
    return await research.read_page(page)


@router.get("/activities/{activity_id}/progress", response_model=SoloActivityProgressView)
def get_activity_progress(activity_id: str, request: Request):
    with transaction() as db:
        current, _ = account(db, request)
        return progress.progress_view(db, current, activity_id, progress.now())


@router.get("/activities/{activity_id}/decision-factors", response_model=DecisionFactorsView)
def get_decision_factors(activity_id: str, request: Request):
    """Teacher only. Reasons grounded in the student's confirmed, cited viewpoints, and beside
    them what is already translated for this teacher; a read never asks the AI."""
    with transaction() as db:
        current, _ = account(db, request)
        return analysis_translation.class_view(db, current, activity_id)


async def _translate(claimed: translating.Claimed, endpoint: str) -> None:
    """Send what was claimed, outside any transaction, and keep what came back."""
    results: list = []
    try:
        if claimed.batches or claimed.labels is not None:
            results = await translating.write(claimed, endpoint=endpoint)
    finally:
        with transaction() as db:
            translating.finish(db, claimed, results)


@router.post(
    "/activities/{activity_id}/decision-factors/translations",
    response_model=AnalysisTranslationView,
)
async def translate_class_analysis(activity_id: str, body: AnalysisTranslate, request: Request):
    """Translate the next part of the class's analysis into the course owner's language."""
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        claimed = analysis_translation.start(
            db, current, activity_id, force=body.force, retry=body.retry
        )
    await _translate(claimed, "translation.analysis")
    with transaction() as db:
        current, _ = account(db, request)
        return analysis_translation.class_result(db, current, activity_id, force=body.force)


@router.get("/activities/{activity_id}/analysis", response_model=SoloActivityAnalysisView)
def get_activity_analysis(activity_id: str, request: Request):
    with transaction() as db:
        current, _ = account(db, request)
        return analysis.analysis_view(db, current, activity_id, progress.now())


@router.get("/activities/{activity_id}/radar", response_model=RadarView)
async def get_activity_radar(activity_id: str, request: Request):
    """The kept radar, or a new one when a final summary was added or changed since.

    Computing calls the teacher's provider outside the transaction; RADAR_NOT_READY when no
    student has a kept final summary yet or no radar could be computed.
    """
    with transaction() as db:
        current, _ = account(db, request)
        prepared = radar.begin_radar(db, current, activity_id, radar.now())
    return await radar.finish_radar(prepared)


@router.patch("/activities/{activity_id}/radar/dimensions/{index}", response_model=RadarView)
def rename_radar_dimension(
    activity_id: str, index: int, body: RadarDimensionUpdate, request: Request
):
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        return radar.rename_dimension(db, current, activity_id, index, body.name)


@router.get("/courses/{course_id}/students", response_model=SoloCourseRosterView)
def get_course_roster(course_id: str, request: Request):
    with transaction() as db:
        current, _ = account(db, request)
        return roster.roster_view(db, current, course_id, progress.now())


@router.get(
    "/activities/{activity_id}/students/{enrollment_id}/attempt",
    response_model=TeacherTranscriptView,
)
def get_student_attempt(
    activity_id: str,
    enrollment_id: str,
    request: Request,
    after: str | None = None,
    scope: Literal["transcript", "analysis"] = "transcript",
):
    """One student's whole conversation, for the course owner; read only.

    ``after`` is a message id: only the messages after it come back (the page's refresh). A GET
    under /activities, so POST /solo/attempts/{id}/{action} never takes it. ``scope`` is the page
    that reads it: the analysis shows more texts than the transcript, so more is translated.
    """
    analysed = scope == "analysis"
    read = analysis_translation.student_translated if analysed else teacher_attempt.translated
    with transaction() as db:
        current, _ = account(db, request)
        return teacher_attempt.transcript_view(
            db, current, activity_id, enrollment_id, teacher_attempt.now(), after, read
        )


@router.post(
    "/activities/{activity_id}/students/{enrollment_id}/attempt/translations",
    response_model=TranscriptTranslationView,
)
async def translate_student_attempt(
    activity_id: str, enrollment_id: str, body: TranscriptTranslate, request: Request
):
    """Translate the next part of this dialogue into the course owner's language."""
    page = analysis_translation if body.scope == "analysis" else None
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        begin = page.start if page else teacher_attempt.start_translation
        claimed = begin(db, current, activity_id, enrollment_id, force=body.force, retry=body.retry)
    await _translate(claimed, f"translation.{body.scope}")
    with transaction() as db:
        current, _ = account(db, request)
        result = page.student_result if page else teacher_attempt.translation_result
        return result(db, current, activity_id, enrollment_id, force=body.force)


# ---- voice mode ---------------------------------------------------------------------------


@router.websocket("/attempts/{attempt_id}/voice")
async def voice(ws: WebSocket, attempt_id: str):
    """The browser's only voice connection: microphone audio in; Socrates' audio, captions and
    the attempt view out. Text frames from the browser are ignored: it cannot send the voice
    model's instructions or either side's transcript (voice_relay keeps both on the backend).
    """
    try:
        same_origin(ws)

        def identify() -> tuple[str, ai_service.VoiceConfig, Literal["system", "teacher"]]:
            with transaction() as db:
                # Guests answer solo activities, by voice too, like the HTTP routes above.
                who, _ = auth.identity(db, ws.cookies.get(auth.COOKIE), allow_guest=True)
                voice_relay.available(db, who, attempt_id, time.time(), practice_clock=time.time)
                row = db.get(SoloAttempt, attempt_id)
                selected = voice_selection.for_attempt(db, row)
                if selected.config is None or selected.source is None:
                    raise DomainError("VOICE_MODE_DISABLED", 403)
                return who.id, selected.config, selected.source

        account_id, voice, voice_source = await asyncio.to_thread(identify)
    except DomainError as exc:
        # Accept first: a socket closed before it is accepted reaches the browser as a bare
        # failure, so it could only say 「語音服務出錯了」. Out of time or switched off says so.
        await ws.accept()
        why = voice_relay.REFUSED.get(exc.code)
        if why is not None:
            await ws.send_json(
                {"type": "to_typing", "reason": why, "text": voice_relay.TO_TYPING_TEXT[why]}
            )
        await ws.close(code=4403 if exc.status in (401, 403) else 4409)
        return
    await ws.accept()

    async def send_json(message: dict) -> None:
        if message.get("type") == "view":
            message = {
                **message,
                "view": SoloAttemptView.model_validate(message["view"]).model_dump(mode="json"),
            }
        # A browser that has just left must not stop the relay: it still finishes the exchange.
        with suppress(WebSocketDisconnect, RuntimeError):
            await ws.send_json(message)

    async def send_audio(chunk: bytes) -> None:
        with suppress(WebSocketDisconnect, RuntimeError):
            await ws.send_bytes(chunk)

    relay = voice_relay.VoiceRelay(
        account_id=account_id,
        attempt_id=attempt_id,
        open_live=functools.partial(ai_service.open_voice_session, voice),
        voice=voice,
        source=voice_source,
        send_json=send_json,
        send_audio=send_audio,
    )
    try:
        await relay.start()
    except DomainError as refused:
        why = voice_relay.REFUSED.get(refused.code, "error")
        await ws.send_json(
            {"type": "to_typing", "reason": why, "text": voice_relay.TO_TYPING_TEXT[why]}
        )
        await relay.close()
        await ws.close()
        return
    except Exception:  # noqa: BLE001 — no voice session: the student keeps typing
        await ws.send_json(
            {"type": "to_typing", "reason": "error", "text": voice_relay.TO_TYPING_TEXT["error"]}
        )
        await ws.close()
        return
    runner = asyncio.create_task(relay.run())
    switched = False
    left = False  # the browser went away by itself (not: voice ended, or the limits were reached)
    # The time limits hold even when nothing arrives from the browser or the voice model.
    watcher = asyncio.create_task(relay.watch())
    try:
        while not runner.done() and not watcher.done():
            incoming = asyncio.create_task(ws.receive())
            done, _ = await asyncio.wait(
                {incoming, runner, watcher}, return_when=asyncio.FIRST_COMPLETED
            )
            if incoming not in done:
                incoming.cancel()
                break
            frame = incoming.result()
            if frame["type"] == "websocket.disconnect":
                left = True
                break
            if frame.get("bytes"):
                await relay.from_browser(frame["bytes"])
                if relay.ended is not None:
                    break
            elif frame.get("text"):
                # A control frame, never a student transcript.
                if frame["text"] == "leave_voice":
                    switched = left = True
                    break
                report = voice_relay.heard_report(frame["text"])
                if report is not None:
                    await relay.heard_from_browser(*report)
    except WebSocketDisconnect:
        left = True
    finally:
        try:
            if left and not runner.done():
                # An exchange under way is finished without sound and stored before the session
                # closes.
                await relay.leave()
            if switched:
                await send_json({"type": "voice_left"})
        finally:
            await relay.close()
            if not runner.done():
                runner.cancel()
            if not watcher.done():
                watcher.cancel()
            try:
                await ws.close()
            except RuntimeError:
                pass
