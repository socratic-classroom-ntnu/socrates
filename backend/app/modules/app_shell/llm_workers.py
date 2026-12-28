"""Restartable workers with Classroom-owner provider routing and durable audits."""

from __future__ import annotations

import asyncio
import datetime as dt
import time
from uuid import uuid4

from sqlalchemy import or_, select

from app.modules.course_management.service import purge_materials
from app.modules.feedback.service import purge_screenshots
from app.modules.identity_access.service import expire_guests
from app.modules.llm_runtime.contracts import DynamicResult, SummaryResult
from app.modules.identity_access.email_delivery import (
    send_mail_once as _send_transactional_mail_once,
)
from app.modules.classroom_core.orchestrator import GameOrchestrator
from app.modules.group_dialogue.ai_students import fallback_turn
from app.modules.llm_runtime.prompts import compile_program
from app.modules.ai_providers.classroom_provider import ProviderWait
from app.modules.llm_runtime.iron_rules import guarded_generate
from app.modules.notifications.service import translate_waiting_announcements
from app.modules.platform import interaction_log
from app.modules.platform.env import env_int
from app.modules.ai_providers.service import public_binding
from app.modules.classroom_core.service import room_provider_chain
from app.modules.classroom_core.realtime import BUS
from app.modules.classroom_core.runtime import hydrate, tick_due
from app.modules.ai_providers.repositories import Budget, CallAudit
from app.modules.llm_runtime.repositories import Job
from app.modules.classroom_core.repositories import Room, persist_machine
from app.modules.platform.storage import transaction


def claim_job():
    current = time.time()
    with transaction() as db:
        job = db.scalar(
            select(Job)
            .where(
                or_(
                    (Job.state == "PENDING") & (Job.next_at <= current),
                    (Job.state == "RUNNING") & (Job.lease_until < current),
                )
            )
            .order_by(Job.priority, Job.next_at)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        if job is None:
            return None
        job.state = "RUNNING"
        job.lease = str(uuid4())
        job.lease_until = current + 150
        job.attempts += 1
        messages, schema, metadata = compile_program(db, job.kind, job.context)
        return {
            "id": job.id,
            "room": job.room_id,
            "key": job.logical_key,
            "kind": job.kind,
            "context": job.context,
            "lease": job.lease,
            "messages": messages,
            "schema": schema,
            "metadata": metadata,
        }


def _used_cost(db, room_id: str) -> tuple[int, float]:
    rows = db.scalars(
        select(CallAudit).join(Job, Job.id == CallAudit.job_id).where(Job.room_id == room_id)
    ).all()
    tokens = 0
    cost = 0.0
    for row in rows:
        metadata = row.metadata_json or {}
        usage = metadata.get("token_usage") or {}
        tokens += int(
            usage.get("total_tokens")
            or ((usage.get("prompt_tokens") or 0) + (usage.get("completion_tokens") or 0))
            or ((usage.get("input_tokens") or 0) + (usage.get("output_tokens") or 0))
            or 0
        )
        estimated = metadata.get("estimated_cost")
        if estimated is not None:
            cost += float(estimated)
    return tokens, cost


def effective_call_limit(script_budget: int, budgets: dict, kind: str) -> int:
    """Classroom call cap: the teacher's budget and the account's max_calls, whichever is lower.

    The teacher's value always counts (0 means no live calls); the account's max_calls counts only
    when positive, keeping "0 = unset". AI students keep their CLASSROOM_AI_CALL_BUDGET floor.
    """
    limit = int(script_budget)
    account_limit = int(budgets.get("max_calls") or 0)
    if account_limit > 0:
        limit = min(limit, account_limit)
    if kind == "llm_student_turn":
        limit = max(limit, env_int("CLASSROOM_AI_CALL_BUDGET", 240))
    return limit


def reserve_call(item):
    current = dt.datetime.now(dt.timezone.utc)
    day = current.date().isoformat()
    seconds = (
        dt.datetime.combine(
            current.date() + dt.timedelta(days=1),
            dt.time(),
            dt.timezone.utc,
        )
        - current
    ).total_seconds()
    with transaction() as db:
        job = db.scalar(select(Job).where(Job.id == item["id"]).with_for_update())
        if job.lease != item["lease"]:
            raise ProviderWait("JOB_LEASE_RECONCILIATION", 30)
        room = db.scalar(select(Room).where(Room.id == item["room"]).with_for_update())
        bindings, routing = room_provider_chain(db, room, item["kind"], item["context"])
        budgets = routing["budgets"]
        logical_limit = effective_call_limit(
            room.state["script"]["live_llm_call_budget"], budgets, item["kind"]
        )
        if room.llm_used >= logical_limit:
            raise ProviderWait(
                "CLASSROOM_BUDGET_AVAILABILITY",
                max(60, seconds),
            )

        used_tokens, used_cost = _used_cost(db, room.id)
        if used_tokens >= int(budgets.get("max_tokens", 0)):
            raise ProviderWait(
                "CLASSROOM_TOKEN_BUDGET_AVAILABILITY",
                max(60, seconds),
            )
        ceiling = budgets.get("estimated_cost_ceiling")
        if ceiling is not None and used_cost >= float(ceiling):
            raise ProviderWait(
                "CLASSROOM_COST_BUDGET_AVAILABILITY",
                max(60, seconds),
            )

        from sqlalchemy.dialects.postgresql import (
            insert as pg_insert,
        )
        from sqlalchemy.dialects.sqlite import (
            insert as sq_insert,
        )

        insert = pg_insert if db.bind.dialect.name == "postgresql" else sq_insert
        db.execute(
            insert(Budget)
            .values(id=day, calls=0)
            .on_conflict_do_nothing(index_elements=[Budget.id])
        )
        budget = db.scalar(select(Budget).where(Budget.id == day).with_for_update())
        global_limit = env_int("CLASSROOM_LLM_DAILY_BUDGET", 1000000)
        if budget.calls >= global_limit:
            raise ProviderWait(
                "GLOBAL_BUDGET_AVAILABILITY",
                max(60, seconds),
            )
        job.lease_until = time.time() + 150
        budget.calls += 1
        room.llm_used += 1
        return bindings, routing


def wait_job(item, reason, seconds):
    with transaction() as db:
        job = db.scalar(select(Job).where(Job.id == item["id"]).with_for_update())
        if job.lease != item["lease"]:
            return
        job.state = "PENDING"
        job.next_at = time.time() + seconds
        job.lease = None
        job.audit = {
            **item["metadata"],
            "state": "PENDING",
            "reason": reason,
            "retry_at": job.next_at,
        }
        db.add(
            CallAudit(
                job_id=job.id,
                metadata_json=job.audit,
            )
        )


def audit_attempt(item, audit):
    with transaction() as db:
        db.add(
            CallAudit(
                job_id=item["id"],
                metadata_json={
                    **item["metadata"],
                    **audit,
                },
            )
        )


def finish_job(item, result, audit):
    with transaction() as db:
        job = db.scalar(select(Job).where(Job.id == item["id"]).with_for_update())
        if job.state != "RUNNING" or job.lease != item["lease"]:
            return
        room = db.scalar(select(Room).where(Room.id == item["room"]).with_for_update())
        machine = GameOrchestrator(hydrate(db, room), time.time())
        machine.complete_job(
            job.kind,
            job.logical_key,
            result,
            audit,
        )
        persist_machine(db, room, machine)
        job.state = "READY"
        job.result = result
        job.audit = {
            **item["metadata"],
            **audit,
        }
        job.lease = None
        db.add(
            CallAudit(
                job_id=job.id,
                metadata_json=job.audit,
            )
        )


def deterministic_result(item, reason):
    context = item["context"]
    kind = item["kind"]
    if kind in {"focused_tutor", "personal_tutor"}:
        # The tutor pauses instead of reading the teacher's probe_hints aloud; the orchestrator
        # shows the reason. A focus waits for the teacher to move on; a personal dialogue keeps
        # the student's message and offers a retry (never an automatic completion).
        result = {"tutor_unavailable": reason}
        provider = "tutor-unavailable"
    elif kind == "llm_student_turn":
        result = fallback_turn(context)
        provider = "deterministic-ai-student"
    elif kind in {
        "question_summary",
        "class_summary",
        "personal_summary",
    }:
        if kind == "question_summary":
            count = len(context.get("answers", []))
            text = f"本題已保存 {count} 份作答與代表討論。"
        elif kind == "class_summary":
            text = "本次課堂的逐題摘要與觀點變化已保存。"
        else:
            text = "你的作答、理由與討論紀錄已保存，後續可沿原話繼續整理。"
        result = SummaryResult(
            text=text,
            key_points=[
                "保留原始作答與討論",
                "Provider 恢復後可產生進一步整理",
            ],
        ).model_dump()
        provider = "deterministic-summary"
    elif kind == "dynamic_question":
        # context["question"] is the question that just finished (majority_context always sets
        # it), so it cannot be the next one. Each generation has its own job key; deriving the
        # id from it keeps repeated fallbacks in one run from colliding.
        question = {
            "id": f"fallback-{item['key']}"[:64],
            "title": "換一個條件，你的選擇會改變嗎？",
            "scenario": ("請比較原本理由與新增條件，並說明目前最重視的原則。"),
            "options": [
                {"id": "stay", "text": "維持原選擇"},
                {"id": "change", "text": "改變選擇"},
                {"id": "__other__", "text": "其他"},
            ],
            "duration_seconds": 90,
            "argument_required": True,
            "tutor_goal": "辨認立場改變的條件。",
            "probe_hints": ["哪一個條件最直接改變你的判斷？"],
            "max_focus_turns": 3,
            "focus_response_seconds": 90,
            "sender_point_cap": 5,
            "receiver_point_cap": 25,
        }
        result = DynamicResult.model_validate({"question": question}).model_dump()
        provider = "deterministic-question"
    else:
        return None, None
    audit = {
        "provider": provider,
        "provider_profile_id": None,
        "classroom_owner_id": None,
        "requested_model": None,
        "actual_model": None,
        "use_case": kind,
        "latency_ms": 0,
        "token_usage": {},
        "estimated_cost": 0.0,
        "fallback_used": True,
        "reason": reason,
    }
    return result, audit


# Jobs whose output belongs to one student: never streamed to the shared room channel.
PRIVATE_JOB_KINDS = frozenset({"personal_tutor"})


async def process_job(item):
    offset = 0
    pending = ""
    last_flush = time.monotonic()
    private = item["kind"] in PRIVATE_JOB_KINDS

    async def on_delta(delta):
        nonlocal offset, pending, last_flush
        if private:
            return
        pending += delta
        if time.monotonic() - last_flush < 0.12 and len(pending) < 500:
            return
        while pending:
            part = pending[:1000]
            pending = pending[1000:]
            await BUS.emit_ephemeral(
                item["room"],
                item["key"],
                part,
                offset,
            )
            offset += len(part)
        last_flush = time.monotonic()

    error = ProviderWait("OWNER_PROVIDER_PROFILE_REQUIRED", 60)
    try:
        bindings, routing = await asyncio.to_thread(reserve_call, item)
    except ProviderWait as exc:
        bindings, routing = (
            [],
            {
                "owner_id": None,
                "role": item["kind"],
                "selected_profile_id": None,
                "fallback_profile_id": None,
                "requested_model": None,
            },
        )
        error = exc

    for attempt, binding in enumerate(bindings, start=1):
        try:
            result, audit = await asyncio.wait_for(
                guarded_generate(
                    binding,
                    item["messages"],
                    item["schema"],
                    on_delta,
                    kind=item["kind"],
                    context=item["context"],
                ),
                130,
            )
            if pending:
                await BUS.emit_ephemeral(
                    item["room"],
                    item["key"],
                    pending,
                    offset,
                )
                pending = ""
            await asyncio.to_thread(
                finish_job,
                item,
                result,
                {
                    **audit,
                    "attempt": attempt,
                    "routing": routing,
                },
            )
            BUS.close_generation(item["room"], item["key"])
            return
        except asyncio.CancelledError:
            raise
        except ProviderWait as exc:
            error = exc
            await asyncio.to_thread(
                audit_attempt,
                item,
                {
                    **public_binding(binding),
                    "attempt": attempt,
                    "state": "PROFILE_ATTEMPT_RECORDED",
                    "reason": exc.reason,
                    "partial_characters": offset,
                    "routing": routing,
                },
            )
        except Exception as exc:
            error = ProviderWait(type(exc).__name__, 60)
            await asyncio.to_thread(
                audit_attempt,
                item,
                {
                    **public_binding(binding),
                    "attempt": attempt,
                    "state": "PROFILE_ATTEMPT_RECORDED",
                    "error_type": type(exc).__name__,
                    "partial_characters": offset,
                    "routing": routing,
                },
            )
        if offset:
            break

    result, audit = deterministic_result(item, error.reason)
    if result is not None:
        await asyncio.to_thread(
            finish_job,
            item,
            result,
            {
                **audit,
                "routing": routing,
            },
        )
    else:
        await asyncio.to_thread(
            wait_job,
            item,
            error.reason,
            error.seconds,
        )
    BUS.close_generation(item["room"], item["key"])


async def llm_loop():
    while True:
        try:
            item = await asyncio.to_thread(claim_job)
            if item:
                await process_job(item)
            else:
                await asyncio.sleep(0.25)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            print(
                "CLASSROOM_JOB_RECONCILE " + type(exc).__name__,
                flush=True,
            )
            await asyncio.sleep(2)


async def clock_loop():
    while True:
        try:
            await asyncio.to_thread(tick_due)
        except Exception as exc:
            print(
                "CLASSROOM_CLOCK_RECONCILE " + type(exc).__name__,
                flush=True,
            )
        await asyncio.sleep(0.05)


# expire_guests locks each account and is safe to run again, so every pod runs this loop.
GUEST_EXPIRY_SECONDS = 3600


async def guest_expiry_loop():
    """Guests past their 168 hours lose their name and become expired_guest, once an hour."""
    while True:
        try:
            await asyncio.to_thread(expire_guests)
        except Exception as exc:
            print("CLASSROOM_GUEST_EXPIRY " + type(exc).__name__, flush=True)
        await asyncio.sleep(GUEST_EXPIRY_SECONDS)


# 截圖 90 天後清掉（意見回饋 P10）；重跑無害，每個 pod 都跑。
FEEDBACK_PURGE_SECONDS = 3600


def purge_feedback_screenshots() -> int:
    with transaction() as db:
        return purge_screenshots(db, time.time())


async def feedback_purge_loop():
    while True:
        try:
            await asyncio.to_thread(purge_feedback_screenshots)
        except Exception as exc:
            print("CLASSROOM_FEEDBACK_PURGE " + type(exc).__name__, flush=True)
        await asyncio.sleep(FEEDBACK_PURGE_SECONDS)


# 活動結束就清掉老師的資料（給學生看的資料）：結束動作和每次讀取當下就清，這個迴圈補上
# 時間到自然結束、之後沒人再讀的活動；重跑無害，每個 pod 都跑。
MATERIAL_PURGE_SECONDS = 60


def purge_activity_materials() -> int:
    with transaction() as db:
        return purge_materials(db, time.time())


async def material_purge_loop():
    while True:
        try:
            await asyncio.to_thread(purge_activity_materials)
        except Exception as exc:
            print("CLASSROOM_MATERIAL_PURGE " + type(exc).__name__, flush=True)
        await asyncio.sleep(MATERIAL_PURGE_SECONDS)


# 公告發布當下就翻譯；這個迴圈補上舊公告、當時沒有系統 AI 的，和翻到一半中斷或失敗的。
# 每個 pod 都跑：同一則同一語言只有一個能認領。
ANNOUNCEMENT_TRANSLATION_SECONDS = 300


async def announcement_translation_loop():
    while True:
        try:
            await translate_waiting_announcements()
        except Exception as exc:
            print("CLASSROOM_ANNOUNCEMENT_TRANSLATION " + type(exc).__name__, flush=True)
        await asyncio.sleep(ANNOUNCEMENT_TRANSLATION_SECONDS)


# 後台「分析紀錄」: records older than INTERACTION_LOG_RETENTION_DAYS (default 30) are deleted.
INTERACTION_LOG_PURGE_SECONDS = 3600


async def interaction_log_purge_loop():
    while True:
        try:
            await asyncio.to_thread(interaction_log.purge)
        except Exception as exc:
            print("CLASSROOM_INTERACTION_LOG_PURGE " + type(exc).__name__, flush=True)
        await asyncio.sleep(INTERACTION_LOG_PURGE_SECONDS)


def send_mail_once():
    return _send_transactional_mail_once()


async def mail_loop():
    while True:
        try:
            await asyncio.to_thread(send_mail_once)
        except Exception as exc:
            print(
                "CLASSROOM_MAIL_RECONCILE " + type(exc).__name__,
                flush=True,
            )
        await asyncio.sleep(2)
