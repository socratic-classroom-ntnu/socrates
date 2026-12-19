"""solo-activity's account record hook (identity_access.contracts.AccountRecordHook).

A deleted account's answers stay and still count for the teacher (shown as 已刪除的帳號). Its
查一查 searches go: only the student ever read them.
"""

from sqlalchemy import delete
from sqlalchemy.orm import Session

from app.modules.solo_activity.repositories import SoloSearch


class SoloAccountRecords:
    def blocking_courses(self, db: Session, account_id: str) -> list[str]:
        return []

    def forget_sessions(self, db: Session, token_hashes: list[str]) -> None:
        pass

    def forget_account(self, db: Session, account_id: str) -> None:
        db.execute(delete(SoloSearch).where(SoloSearch.account_id == account_id))


HOOK = SoloAccountRecords()
