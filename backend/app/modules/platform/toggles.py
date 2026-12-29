"""後台的功能開關：程式登記清單＋資料庫存值（spec P6、P7、P9、P21、P25）。

A switch is registered here with its name, description and default; the database keeps only the
value an admin set, and who set it when. Every read goes to the database, so a change takes effect
on the next request. The env-only flags in feature_flags.py (ai_students) are separate and stay.
Voice mode is offered only when its switch is on and its key is set (platform config).
"""

from collections.abc import Callable
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.modules.platform.errors import DomainError
from app.modules.platform.repositories import FeatureToggle
from app.modules.platform.storage import transaction


@dataclass(frozen=True)
class ToggleDef:
    name: str
    description: str
    default: bool
    # The error an API answers while the switch is off; None for a switch no API is gated on.
    disabled_reason: str | None = None
    # What the 後台 asks before turning the switch off; None turns it off without asking (P35).
    disable_warning: str | None = None


DB_TOGGLES: dict[str, ToggleDef] = {
    "group_mode": ToggleDef(
        name="多人模式",
        description="分組課（多人教室）。關掉後，分組課的網址和功能都不能使用。",
        default=False,
        disabled_reason="GROUP_MODE_DISABLED",
        disable_warning="關掉後，多人模式的網址和功能都不能使用，正在進行中的也會無法繼續。之後可以再打開。",
    ),
    # 後台 spec P35–P36: courses of a teacher without an AI connection use the 系統 AI.
    "system_ai_fallback": ToggleDef(
        name="老師沒設金鑰時用系統 AI",
        description="沒設 AI 連線的老師，課程裡的學生對話改用系統 AI。",
        default=False,
        disable_warning="關掉後，沒設金鑰的老師，課程裡的學生對話會無法繼續，直到老師自己設好 AI 連線。之後可以再打開。",
    ),
    "voice_mode": ToggleDef(
        name="語音模式",
        description="單人對話可以用說的跟蘇格拉底對話。關掉後學生看不到語音入口。",
        default=False,
        disabled_reason="VOICE_MODE_DISABLED",
        disable_warning="關掉後，正在用語音的學生說完當下這句就會切回打字。之後可以再打開。",
    ),
    # 後台「分析紀錄」: side records of every change and every model response, de-identified.
    "interaction_log": ToggleDef(
        name="分析紀錄",
        description="側錄每一個操作和每一次模型回覆，去識別化後存在後台，供之後改進用。部署要設 INTERACTION_LOG_KEY 才會記。",
        default=False,
        disable_warning="關掉後就不再側錄，已經存下的紀錄不受影響。之後可以再打開。",
    ),
    # Decoys that tell us someone is probing the site (platform/deception.py).
    "deception": ToggleDef(
        name="探測誘餌",
        description="網站放上假的敏感檔案、假的管理員登入和假金鑰，有人去碰就記錄下來；沒登入的瀏覽器碰過之後，一天內呼叫 API 都只會得到「稍候」。部署要設 CLASSROOM_DECEPTION_SECRET 才會作用。",
        default=False,
        disable_warning="關掉後不再記錄，也不限制任何瀏覽器；一天內再打開，原本被限制的瀏覽器會再被限制。",
    ),
    # 電腦版的 Mr.Ji 桌寵：只有前端讀（/public-config），沒有 API 被它擋住，所以沒有 disabled_reason。
    "desktop_pet": ToggleDef(
        name="桌寵",
        description="電腦版左下角的 Mr.Ji 桌寵（好感度、小遊戲，好感度升到 5、10 會自動開舞台放影片）。關掉後所有人都看不到，個人設定裡的桌寵開關也會一起隱藏。",
        default=False,
    ),
}


def _all_rows(db: Session) -> dict[str, FeatureToggle]:
    return {row.key: row for row in db.scalars(select(FeatureToggle)).all()}


def toggle_enabled(db: Session, key: str) -> bool:
    row = db.get(FeatureToggle, key)
    return row.enabled if row is not None else DB_TOGGLES[key].default


def require_toggle(db: Session, key: str) -> None:
    if not toggle_enabled(db, key):
        reason = DB_TOGGLES[key].disabled_reason
        assert reason is not None, f"{key} gates no API"
        raise DomainError(reason, 403)


def set_toggle(db: Session, key: str, enabled: bool, by: str, now: float) -> FeatureToggle:
    if key not in DB_TOGGLES:
        raise KeyError(key)
    row = db.get(FeatureToggle, key)
    if row is None:
        row = FeatureToggle(key=key, enabled=enabled, updated_at=now, updated_by=by)
        db.add(row)
    else:
        row.enabled, row.updated_at, row.updated_by = enabled, now, by
    db.flush()
    return row


def toggle_rows(db: Session) -> list[tuple[str, ToggleDef, FeatureToggle | None]]:
    rows = _all_rows(db)
    return [(key, spec, rows.get(key)) for key, spec in DB_TOGGLES.items()]


# Optional readiness hooks remain available to other toggles; voice availability belongs to the
# attempt view because a teacher may use a different connection from the platform.
ReadyCheck = Callable[[Session], bool]
READY_CHECKS: dict[str, list[ReadyCheck]] = {}


def register_ready_check(key: str, check: ReadyCheck) -> None:
    checks = READY_CHECKS.setdefault(key, [])
    if check not in checks:
        checks.append(check)


def voice_mode_ready(db: Session) -> bool:
    """The platform switch only; each attempt separately reports whether its key is usable."""
    return toggle_enabled(db, "voice_mode")


def features(db: Session) -> dict[str, bool]:
    rows = _all_rows(db)
    return {
        key: (rows[key].enabled if key in rows else spec.default)
        for key, spec in DB_TOGGLES.items()
    }


def group_mode_required() -> None:
    """FastAPI dependency for every 多人模式 endpoint (spec P8)."""
    with transaction() as db:
        require_toggle(db, "group_mode")


def group_mode_open() -> bool:
    with transaction() as db:
        return toggle_enabled(db, "group_mode")
