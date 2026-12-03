"""Guests' records across modules: merging them at login, and expiring guests 168 hours after
they joined.

identity-access cannot import the modules that keep a guest's records, so each of them registers
a GuestRecordHook here; the app shell wires them, as it does account view extensions.
"""

import logging
import time

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.modules.identity_access.contracts import GuestMerge, GuestRecordHook, GuestRenameHook
from app.modules.identity_access.repositories import Account, LoginSession
from app.modules.platform.storage import digest, transaction

logger = logging.getLogger(__name__)
GUEST_HOOKS: dict[str, GuestRecordHook] = {}
GUEST_RENAME_HOOKS: dict[str, GuestRenameHook] = {}


def register_guest_hook(module: str, hook: GuestRecordHook) -> None:
    GUEST_HOOKS[module] = hook


def register_guest_rename_hook(module: str, hook: GuestRenameHook) -> None:
    GUEST_RENAME_HOOKS[module] = hook


def rename_guest_records(db: Session, account_id: str, name: str) -> None:
    """A guest registered and kept its account id: every module that stored its nickname shows
    the account's name instead. Runs in the registration's transaction."""
    for hook in GUEST_RENAME_HOOKS.values():
        hook.rename(db, account_id, name)


def registered_guest_hooks() -> set[str]:
    """The modules whose guest record hooks are registered now."""
    return set(GUEST_HOOKS)


def merge_guest_records(db: Session, guest_token: str | None, account_id: str) -> GuestMerge:
    """The device logging in still holds a live guest session: every module moves that guest's
    records to the account (on a conflict the hook keeps the account's), and the guest session
    ends. The guest account stays and expires on its own schedule.

    Runs in the login's transaction. A failing hook rolls the whole merge back and the login goes
    ahead without it: a bug in one module must not lock a student out. Returns what happened,
    for the login response.
    """
    session = db.get(LoginSession, digest(guest_token or ""))
    if session is None:
        return "NONE"
    guest = db.get(Account, session.account_id, with_for_update=True)
    if guest is None or guest.kind != "guest" or (guest.guest_expires_at or 0) <= time.time():
        return "NONE"
    # A teacher account cannot hold a student's records; the guest keeps them and its session.
    target = db.get(Account, account_id)
    if target is not None and target.account_role == "teacher":
        return "REFUSED_TEACHER"
    try:
        with db.begin_nested():
            for hook in GUEST_HOOKS.values():
                hook.reassign(db, guest.id, account_id)
            db.delete(session)
    except Exception:
        logger.exception("guest %s was not merged into %s", guest.id, account_id)
        return "NONE"
    return "MERGED"


def expire_guests(now: float | None = None) -> list[str]:
    """Every guest past guest_expires_at: each module forgets the guest's name, the account's
    name is cleared, its sessions end, and it becomes an expired_guest. The account row and its
    records stay.

    One transaction per guest, so a guest whose hook fails stays for the next run without
    holding back the others. Returns the ids expired.
    """
    now = time.time() if now is None else now
    with transaction() as db:
        due = db.scalars(
            select(Account.id).where(Account.kind == "guest", Account.guest_expires_at <= now)
        ).all()
    expired = []
    for guest_id in due:
        try:
            with transaction() as db:
                account = db.get(Account, guest_id, with_for_update=True)
                # Registered since the list was read.
                if account is None or account.kind != "guest":
                    continue
                for hook in GUEST_HOOKS.values():
                    hook.forget_name(db, guest_id)
                # The username column is unique and required, so the nickname gives way to a
                # placeholder built from the id; nothing a person typed is left.
                account.username = f"expired-guest-{guest_id}"
                account.kind = "expired_guest"
                db.execute(delete(LoginSession).where(LoginSession.account_id == guest_id))
            expired.append(guest_id)
        except Exception:
            logger.exception("guest %s did not expire; the next run retries it", guest_id)
    return expired
