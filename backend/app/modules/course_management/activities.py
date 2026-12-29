"""Activity drafts, publishing into immutable revisions, the open window, and activity-QR joins.

The draft holds what the teacher typed (including a ``starts_at`` of ``None`` meaning "open on
publish"); the Activity columns ``starts_at``/``ends_at`` hold the live window and change only on
publish, start_now, or end_now. Students only ever see the current revision's content.
"""

from __future__ import annotations

import hashlib
import json
import time
from collections import defaultdict
from copy import deepcopy
from typing import TYPE_CHECKING, cast

from sqlalchemy import select

from app.modules.course_management.contracts import (
    ActivityProgressHook,
    ActivityStatsHook,
    ActivityStatus,
    ActivityTimes,
    TeacherAction,
    status,
    teacher_actions,
)
from app.modules.course_management import enrollment, materials, practice, translations
from app.modules.course_management.course_rows import live
from app.modules.course_management.repositories import Activity, ActivityRevision, Course
from app.modules.identity_access import service as identity
from app.modules.identity_access.repositories import Account
from app.modules.llm_runtime.contracts import OTHER_REASON_ID
from app.modules.llm_runtime.service import translation
from app.modules.platform.errors import DomainError

if TYPE_CHECKING:
    from app.modules.course_management.contracts import ActivityDetailsUpdate, ActivityDraft
    from app.modules.llm_runtime.contracts import ActivityExpansion

# Fields a teacher may change without a new revision, and the course snapshot publish adds.
_OPERATIONAL = ("title", "starts_at", "ends_at")
_COURSE_SNAPSHOT = ("course_intro", "course_goals")
_EXPANSION_CONTENT = ("stance_space", "tutor_goal", "probe_hints", "reason_space")

# Closes every reason list, so a reason outside the list still has a place. The id is fixed.
_OTHER_REASON = {
    "id": OTHER_REASON_ID,
    "label": "其他",
    "description": "清單以外的理由。",
}


def now() -> float:
    """Server clock for every activity decision; tests replace this, never the request."""
    return time.time()


def _status(activity: Activity, at: float) -> ActivityStatus:
    # mypy without the SQLAlchemy plugin sees Mapped[...] columns, not the instance values.
    return status(cast(ActivityTimes, activity), at)


def has_opened(activity: Activity, at: float) -> bool:
    """Open or ended: what its students may see (給學生看的資料)."""
    return _status(activity, at) in ("open", "ended")


def has_ended(activity: Activity, at: float) -> bool:
    """Ended: its materials are gone (materials.purge_ended)."""
    return _status(activity, at) == "ended"


def _found(activity_id: str):
    """The activity, unless it or its course was deleted."""
    return (
        select(Activity)
        .join(Course, Course.id == Activity.course_id)
        .where(
            Activity.id == activity_id,
            Activity.deleted.is_(False),
            Course.deleted.is_(False),
        )
    )


def get_activity(db, activity_id: str) -> Activity:
    """A soft-deleted activity, or one in a deleted course, is indistinguishable from a missing one."""
    activity = db.scalar(_found(activity_id))
    if activity is None:
        raise DomainError("ACTIVITY_NOT_FOUND", 404)
    return activity


def _lock_row(db, activity_id: str) -> Activity:
    """Row lock shared by update, publish and lock, so a first attempt and a republish serialize."""
    activity = db.scalar(
        _found(activity_id).with_for_update(of=Activity).execution_options(populate_existing=True)
    )
    if activity is None:
        raise DomainError("ACTIVITY_NOT_FOUND", 404)
    return activity


def current_revision(db, activity: Activity) -> ActivityRevision | None:
    if activity.current_revision_id is None:
        return None
    return db.get(ActivityRevision, activity.current_revision_id, populate_existing=True)


def _revisions_by_id(db, activities: list[Activity]) -> dict[str, ActivityRevision]:
    revision_ids = [
        activity.current_revision_id
        for activity in activities
        if activity.current_revision_id is not None
    ]
    if not revision_ids:
        return {}
    rows = db.scalars(
        select(ActivityRevision)
        .where(ActivityRevision.id.in_(revision_ids))
        .execution_options(populate_existing=True)
    )
    return {revision.id: revision for revision in rows}


def _is_locked_revision(revision: ActivityRevision | None) -> bool:
    return revision is not None and revision.locked_at is not None


def is_locked(db, activity: Activity) -> bool:
    return _is_locked_revision(current_revision(db, activity))


def actions_for(db, activity: Activity, at: float) -> list[TeacherAction]:
    return teacher_actions(_status(activity, at), is_locked(db, activity))


def require_action(db, activity: Activity, action: TeacherAction, at: float) -> None:
    locked = is_locked(db, activity)
    if action not in teacher_actions(_status(activity, at), locked):
        if action == "update" and locked:
            raise DomainError("ACTIVITY_LOCKED", 409)
        raise DomainError("ACTIVITY_ACTION_UNAVAILABLE", 409)


def create_draft(db, course: Course, data: ActivityDraft) -> Activity:
    activity = Activity(course_id=course.id, title=data.title, draft=data.model_dump())
    db.add(activity)
    db.flush()
    return activity


def update_draft(db, activity: Activity, data: ActivityDraft) -> Activity:
    row = _lock_row(db, activity.id)
    if is_locked(db, row):
        raise DomainError("ACTIVITY_LOCKED", 409)
    draft = data.model_dump()
    # The stance space, the tutor's goal and the probe hints were written for the narrative they
    # came from; a new narrative clears them, so publishing never pairs it with the old ones.
    if row.expansion is not None and (row.draft or {}).get("scenario") != draft.get("scenario"):
        row.expansion = None
    row.draft = draft
    # Activity.title is what students see; a published activity's name only changes on
    # publish or update_details, never by saving an unpublished draft.
    if row.published_at is None:
        row.title = data.title
    row.updated_at = time.time()
    return row


def _content_hash(content: dict) -> str:
    raw = json.dumps(content, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(raw.encode()).hexdigest()


def _expansion_content(expansion: dict | None) -> dict:
    """What a revision holds of the stance space: the stances under ``stance_space`` (the key the
    solo activity reads), with the tutor's goal and probe hints beside them, and the reasons under
    ``reason_space``. Without reasons that key is left out, so the hash of an activity published
    before reasons existed stays the same and it does not show unpublished changes."""
    if not expansion:
        return {}
    content = {
        "stance_space": deepcopy(expansion["stances"]),
        "tutor_goal": expansion["tutor_goal"],
        "probe_hints": deepcopy(expansion["probe_hints"]),
    }
    if expansion.get("reasons"):
        content["reason_space"] = deepcopy(expansion["reasons"])
    return content


def _stored_expansion(expansion: ActivityExpansion) -> dict:
    """The expansion as kept on the activity: the reasons numbered r1…rN in their order, whatever
    ids the model or the caller wrote, because the filter that keeps codes out of a reply knows
    only those; then 「其他」 closes a non-empty list exactly once, however often it is saved.
    Nothing else in an expansion refers to a reason's id. Without reasons the key is left out, as
    in older rows."""
    stored = expansion.model_dump(exclude={"reasons"})
    reasons = [
        {**reason.model_dump(), "id": f"r{number}"}
        for number, reason in enumerate(expansion.written_reasons(), start=1)
    ]
    if reasons:
        stored["reasons"] = [*reasons, dict(_OTHER_REASON)]
    return stored


def _require_unlocked(db, row: Activity, at: float) -> None:
    """The stance space changes only while the content may: before the first attempt locks it."""
    if is_locked(db, row):
        raise DomainError("EXPANSION_LOCKED", 409)
    require_action(db, row, "update", at)


def narrative_for_expansion(db, activity: Activity, at: float) -> str:
    """The narrative a new stance space is written from; refused once the content is locked."""
    _require_unlocked(db, activity, at)
    return activity.draft["scenario"]


def set_expansion(
    db,
    activity: Activity,
    expansion: ActivityExpansion,
    at: float,
    *,
    written_from: str | None = None,
) -> Activity:
    """Keep a stance space for the draft. The lock is taken and checked again here: a first
    attempt may have locked the revision while the stance space was being written.

    ``written_from`` is the narrative a written stance space came from. The call takes up to two
    minutes; if the teacher saved another narrative meanwhile, the stance space describes the old
    one, so it is not kept (EXPANSION_STALE) and the teacher asks again."""
    row = _lock_row(db, activity.id)
    _require_unlocked(db, row, at)
    if written_from is not None and row.draft["scenario"] != written_from:
        raise DomainError("EXPANSION_STALE", 409)
    row.expansion = _stored_expansion(expansion)
    row.updated_at = at
    return row


def take_bank_expansion(db, activity: Activity, locale: str | None) -> bool:
    """A question that is one of the built-in bank's, word for word in any language, takes the
    stances and reasons written for it, in the teacher's language: no AI call. True when the
    activity now holds them. What the teacher or the AI already wrote stays, and so does a
    locked revision."""
    row = _lock_row(db, activity.id)
    found = practice.bank_match(row.draft["title"], row.draft["scenario"])
    if found is None or is_locked(db, row):
        return False
    item, _ = found
    if row.expansion is None:
        row.expansion = _stored_expansion(practice.bank_expansion(item, locale))
        return True
    return any(
        row.expansion == _stored_expansion(practice.bank_expansion(item, language))
        for language in translation.LOCALES
    )


def _draft_version(activity: Activity) -> str:
    """Names the draft's content; it changes with the draft and never with the stance space."""
    return _content_hash(activity.draft)


def publish(
    db, activity: Activity, at: float, *, draft_version: str | None = None
) -> ActivityRevision:
    """``draft_version`` is the draft the teacher pressed publish on. Writing the reasons first
    takes up to two minutes; a draft saved meanwhile was never meant for the students, so it is
    refused here, under the lock (ACTIVITY_DRAFT_CHANGED)."""
    row = _lock_row(db, activity.id)
    if is_locked(db, row):
        raise DomainError("ACTIVITY_LOCKED", 409)
    if draft_version is not None and draft_version != _draft_version(row):
        raise DomainError("ACTIVITY_DRAFT_CHANGED", 409)
    draft = row.draft
    starts_at = draft["starts_at"] if draft["starts_at"] is not None else at
    ends_at = draft["ends_at"]
    if ends_at <= starts_at or ends_at <= at:
        raise DomainError("ACTIVITY_TIME_INVALID", 422)
    course = db.get(Course, row.course_id)
    previous = current_revision(db, row)
    content = {
        **deepcopy(draft),
        **_expansion_content(row.expansion),
        "course_intro": course.intro,
        "course_goals": course.goals,
    }
    revision = ActivityRevision(
        activity_id=row.id,
        number=(previous.number if previous else 0) + 1,
        content=content,
        content_hash=_content_hash(content),
    )
    db.add(revision)
    db.flush()
    row.current_revision_id = revision.id
    row.title = draft["title"]
    row.published_at = at
    row.starts_at = starts_at
    row.ends_at = ends_at
    row.updated_at = at
    return revision


def _lock_for(db, activity: Activity, action: TeacherAction, at: float) -> Activity:
    """Lock the row and check the action again: the caller checked a row read before the
    lock, and whoever held the lock may have started, ended or edited the activity."""
    row = _lock_row(db, activity.id)
    require_action(db, row, action, at)
    return row


def start_now(db, activity: Activity, at: float) -> Activity:
    row = _lock_for(db, activity, "start_now", at)
    # The draft follows the live window, or has_unpublished_changes would report a change.
    row.starts_at = at
    row.draft = {**row.draft, "starts_at": at}
    row.updated_at = at
    return row


def end_now(db, activity: Activity, at: float) -> Activity:
    row = _lock_for(db, activity, "end_now", at)
    row.ends_at = at
    row.draft = {**row.draft, "ends_at": at}
    row.updated_at = at
    return row


def update_details(db, activity: Activity, data: ActivityDetailsUpdate, at: float) -> Activity:
    """Rename or move the end time; allowed after locking because neither changes the material the scenarios are written from."""
    row = _lock_row(db, activity.id)
    changes: dict = {}
    if "ends_at" in data.model_fields_set:
        ends_at = cast(float, data.ends_at)
        if ends_at <= at or (row.starts_at is not None and ends_at <= row.starts_at):
            raise DomainError("ACTIVITY_TIME_INVALID", 422)
        changes["ends_at"] = ends_at
    if "title" in data.model_fields_set:
        changes["title"] = data.title
    if "ends_at" in changes:
        row.ends_at = changes["ends_at"]
    if "title" in changes:
        row.title = changes["title"]
    # Reassign the whole dict: SQLAlchemy does not see in-place changes to a JSON column.
    row.draft = {**row.draft, **changes}
    row.updated_at = at
    return row


def delete(db, activity: Activity) -> None:
    """Soft delete: hide the activity everywhere but keep it and its revisions. Its materials
    (the teacher's files) go at once, the same rule as ending it; a draft never published too.

    Attempts and statistics in solo_activity are not touched here; course_management does
    not import solo_activity.
    """
    row = _lock_row(db, activity.id)
    row.deleted = True
    row.updated_at = time.time()
    materials.purge_activity(db, row.id)


def _has_unpublished_changes_for(activity: Activity, revision: ActivityRevision | None) -> bool:
    if revision is None:
        return False
    draft = activity.draft
    starts_at = draft["starts_at"] if draft["starts_at"] is not None else activity.starts_at
    live = (activity.title, activity.starts_at, activity.ends_at)
    if (draft["title"], starts_at, draft["ends_at"]) != live:
        return True
    planned = {k: v for k, v in draft.items() if k not in _OPERATIONAL}
    ignored: tuple[str, ...] = _OPERATIONAL + _COURSE_SNAPSHOT
    if _is_locked_revision(revision):
        # A stance space written too late can no longer go in, and the teacher changed nothing.
        ignored += _EXPANSION_CONTENT
    else:
        planned.update(_expansion_content(activity.expansion))
    served = {k: v for k, v in revision.content.items() if k not in ignored}
    return _content_hash(planned) != _content_hash(served)


def has_unpublished_changes(db, activity: Activity) -> bool:
    """Whether the teacher's draft differs from what students currently get.

    Course intro/goals edited after publishing do not count: they belong to the course, and
    the revision keeps the snapshot taken when it was published.
    """
    return _has_unpublished_changes_for(activity, current_revision(db, activity))


def copy(db, activity: Activity) -> Activity:
    """A fresh draft with the same content and its finished translations; the title is copied
    unchanged."""
    duplicate = Activity(
        course_id=activity.course_id,
        title=activity.title,
        draft=deepcopy(activity.draft),
        expansion=deepcopy(activity.expansion),
    )
    db.add(duplicate)
    db.flush()
    originals = {"title": duplicate.title, "scenario": duplicate.draft["scenario"]}
    translations.copy_to(db, activity.id, duplicate.id, originals)
    return duplicate


def lock_current_revision(db, activity_id: str) -> ActivityRevision:
    """Freeze the published content; solo_activity calls this in the same transaction as the
    first attempt."""
    row = _lock_row(db, activity_id)
    revision = current_revision(db, row)
    if revision is None:
        raise DomainError("ACTIVITY_NOT_FOUND", 404)
    if revision.locked_at is None:
        revision.locked_at = time.time()
        db.flush()
    return revision


def _teacher_view_with_revision(
    activity: Activity, revision: ActivityRevision | None, at: float
) -> dict:
    published = activity.published_at is not None
    locked = _is_locked_revision(revision)
    current = _status(activity, at)
    return {
        "id": activity.id,
        "course_id": activity.course_id,
        "status": current,
        "locked": locked,
        "has_unpublished_changes": _has_unpublished_changes_for(activity, revision),
        "revision": revision.number if revision else None,
        "draft": activity.draft,
        "draft_version": _draft_version(activity),
        "expansion": activity.expansion,
        "starts_at": activity.starts_at if published else activity.draft["starts_at"],
        "ends_at": activity.ends_at if published else activity.draft["ends_at"],
        "available_actions": teacher_actions(current, locked),
    }


def teacher_view(db, activity: Activity, at: float) -> dict:
    return _teacher_view_with_revision(activity, current_revision(db, activity), at)


def _course_activities(db, course: Course) -> list[Activity]:
    return list(
        db.scalars(
            select(Activity)
            .where(Activity.course_id == course.id, Activity.deleted.is_(False))
            .order_by(Activity.created_at, Activity.id)
        )
    )


_STATUS_RANK: dict[ActivityStatus, int] = {"draft": 0, "open": 1, "scheduled": 2, "ended": 3}


def _status_order(
    current: ActivityStatus,
    created_at: float,
    starts_at: float | None,
    ends_at: float | None,
    activity_id: str,
) -> tuple[int, float, str]:
    """Drafts newest first, then open ending soonest, scheduled starting soonest, and ended
    ended latest; ties go to the smaller id. The first published one is the course highlight."""
    if current == "draft":
        within = -created_at
    elif current == "open":
        within = cast(float, ends_at)
    elif current == "scheduled":
        within = cast(float, starts_at)
    else:
        within = -cast(float, ends_at)
    return (_STATUS_RANK[current], within, activity_id)


def translated_title(db, activity: Activity, locale: str | None) -> str | None:
    """The draft's title as this teacher reads it, None where they read what they wrote."""
    originals = {activity.id: activity.draft["title"]}
    shown = translations.only_translated(db, translations.ACTIVITY, "title", originals, locale)
    return shown.get(activity.id)


def teacher_cards(db, course: Course, at: float, locale: str | None = None) -> list[dict]:
    activities = _course_activities(db, course)
    revisions = _revisions_by_id(db, activities)
    cards = []
    order: dict[str, tuple[int, float, str]] = {}
    for activity in activities:
        revision = (
            revisions.get(activity.current_revision_id)
            if activity.current_revision_id is not None
            else None
        )
        view = _teacher_view_with_revision(activity, revision, at)
        cards.append(
            {
                "id": activity.id,
                "title": activity.draft["title"],
                "status": view["status"],
                "locked": view["locked"],
                "has_unpublished_changes": view["has_unpublished_changes"],
                "starts_at": view["starts_at"],
                "ends_at": view["ends_at"],
                "available_actions": view["available_actions"],
            }
        )
        order[activity.id] = _status_order(
            view["status"], activity.created_at, view["starts_at"], view["ends_at"], activity.id
        )
    if locale is not None:
        originals = {card["id"]: card["title"] for card in cards}
        titles = translations.only_translated(db, translations.ACTIVITY, "title", originals, locale)
        for card in cards:
            card["translated_title"] = titles.get(card["id"])
    _add_stats(db, course, cards)
    return sorted(cards, key=lambda card: order[card["id"]])


def _published(db, activity: Activity) -> ActivityRevision:
    """Students may only see published activities; a draft is indistinguishable from missing."""
    revision = current_revision(db, activity)
    if activity.published_at is None or revision is None:
        raise DomainError("ACTIVITY_NOT_FOUND", 404)
    return revision


def _translate_titles(db, cards: list[dict], locale: str | None) -> None:
    """Each card's title in the reader's language, the teacher's own where there is none."""
    titles = translations.localized(
        db, translations.ACTIVITY, "title", {card["id"]: card["title"] for card in cards}, locale
    )
    for card in cards:
        card["title"] = titles[card["id"]]


# course-management cannot import the module that keeps students' answers, so it registers here.
_progress_hooks: list[ActivityProgressHook] = []


def register_progress_hook(hook: ActivityProgressHook) -> None:
    if hook not in _progress_hooks:
        _progress_hooks.append(hook)


def _add_progress(db, cards: list[dict], account_id: str) -> None:
    """``progress`` of this student on each card they have begun."""
    for hook in _progress_hooks:
        begun = hook.progress(db, account_id, [card["id"] for card in cards])
        for card in cards:
            if card["id"] in begun:
                card["progress"] = begun[card["id"]]


_stats_hooks: list[ActivityStatsHook] = []


def register_stats_hook(hook: ActivityStatsHook) -> None:
    if hook not in _stats_hooks:
        _stats_hooks.append(hook)


def _add_stats(db, course: Course, cards: list[dict]) -> None:
    """``enrolled``, ``started`` and ``done`` on each open or ended card, read for all at once."""
    counted = [card for card in cards if card["status"] in ("open", "ended")]
    if not counted:
        return
    ids = [card["id"] for card in counted]
    for hook in _stats_hooks:
        stats = hook.stats(db, course.id, course.owner_id, ids)
        for card in counted:
            card.update(stats[card["id"]])


def student_cards(
    db, course: Course, at: float, locale: str | None = None, account_id: str | None = None
) -> list[dict]:
    activities = _course_activities(db, course)
    published_activities = [
        activity for activity in activities if activity.published_at is not None
    ]
    revisions = _revisions_by_id(db, published_activities)
    cards = []
    for activity in published_activities:
        revision = (
            revisions.get(activity.current_revision_id)
            if activity.current_revision_id is not None
            else None
        )
        if revision is None:
            raise DomainError("ACTIVITY_NOT_FOUND", 404)
        cards.append(_student_card(activity, _status(activity, at)))
    _translate_titles(db, cards, locale)
    if account_id is not None:
        _add_progress(db, cards, account_id)
    return sorted(cards, key=lambda card: (card["starts_at"], card["id"]))


def _student_card(activity: Activity, current: ActivityStatus) -> dict:
    return {
        "id": activity.id,
        "title": activity.title,
        "status": current,
        "starts_at": activity.starts_at,
        "ends_at": activity.ends_at,
    }


def course_summaries(
    db,
    course_ids: list[str],
    at: float,
    locale: str | None = None,
    account_id: str | None = None,
) -> dict[str, dict]:
    """Home-card numbers for many courses at once, from one activity query.

    The highlight is the open activity ending soonest, else the next scheduled one, else the
    latest ended one; ties go to the smaller id. Drafts and deleted activities never count.
    """
    summaries: dict[str, dict] = {
        course_id: {
            "activity_count": 0,
            "open_activity_count": 0,
            "open_activity_title": None,
            "highlight": None,
        }
        for course_id in course_ids
    }
    if not course_ids:
        return summaries
    rows = db.scalars(
        select(Activity).where(Activity.course_id.in_(course_ids), Activity.deleted.is_(False))
    ).all()
    published: dict[str, list[tuple[ActivityStatus, Activity]]] = defaultdict(list)
    for activity in rows:
        summaries[activity.course_id]["activity_count"] += 1
        if activity.published_at is not None and activity.current_revision_id is not None:
            published[activity.course_id].append((_status(activity, at), activity))
    for course_id, items in published.items():
        current, activity = min(
            items,
            key=lambda item: _status_order(
                item[0], item[1].created_at, item[1].starts_at, item[1].ends_at, item[1].id
            ),
        )
        summaries[course_id]["open_activity_count"] = sum(s == "open" for s, _ in items)
        if current == "open":
            summaries[course_id]["open_activity_title"] = activity.title
        summaries[course_id]["highlight"] = _student_card(activity, current)
    highlights = [s["highlight"] for s in summaries.values() if s["highlight"]]
    if account_id is not None:
        _add_progress(db, highlights, account_id)
    if locale is not None:
        _translate_titles(db, highlights, locale)
        shown = {card["id"]: card["title"] for card in highlights}
        for summary in summaries.values():
            if summary["open_activity_title"] is not None:
                # The highlight of a course with an open activity is that activity.
                summary["open_activity_title"] = shown[summary["highlight"]["id"]]
    return summaries


def _joinable_course(db, activity: Activity, *, joining: bool = False) -> Course:
    """The course behind a join link; a private course's activity (我的對話) is not found.
    joining holds the course until the enrollment is committed."""
    course = live(db, activity.course_id, "use" if joining else None)
    if course is None or course.practice_account_id is not None:
        raise DomainError("ACTIVITY_NOT_FOUND", 404)
    return course


def join_preview(db, account: Account, activity: Activity, at: float) -> dict:
    _published(db, activity)
    course = _joinable_course(db, activity)
    card = {"id": activity.id}
    _add_progress(db, [card], account.id)
    return {
        "progress": card.get("progress", "not_started"),
        "activity_id": activity.id,
        "title": translations.one(
            db, translations.ACTIVITY, activity.id, "title", activity.title, account.locale
        ),
        "course_id": course.id,
        "course_name": translations.one(
            db, translations.COURSE, course.id, "name", course.name, account.locale
        ),
        "teacher_name": course.teacher_name,
        "starts_at": activity.starts_at,
        "ends_at": activity.ends_at,
        "status": _status(activity, at),
        "already_enrolled": enrollment.existing(db, account, course) is not None,
        "default_display_name": identity.display_name(account),
        "allow_guest": course.allow_guest,
    }


def public_preview(db, activity_id: str, at: float, locale: str | None = None) -> dict:
    """What a published activity link shows anyone; drafts and deleted ones are not found."""
    activity = get_activity(db, activity_id)
    _published(db, activity)
    course = _joinable_course(db, activity)
    name = course.name
    if locale is not None:  # nobody is signed in: the page says which language it is in
        name = translations.one(db, translations.COURSE, course.id, "name", name, locale)
    return {
        "course_name": name,
        "allow_guest": course.allow_guest,
        "status": _status(activity, at),
    }


def join_as_new_guest(
    db, activity: Activity, nickname: str, locale: str, at: float
) -> tuple[str, dict]:
    """A new guest from an activity link joins its course; nothing is left when it cannot."""
    _published(db, activity)
    course = _joinable_course(db, activity, joining=True)
    current: ActivityStatus = _status(activity, at)
    if current == "ended":
        raise DomainError("ACTIVITY_ENDED", 409)
    token, view = enrollment.join_as_new_guest(db, course, nickname, locale)
    return token, {
        "account": view,
        "course_id": course.id,
        "activity_id": activity.id,
        "activity_status": current,
    }


def join_by_activity(
    db, account: Account, activity: Activity, display_name: str, at: float
) -> dict:
    _published(db, activity)
    course = _joinable_course(db, activity, joining=True)
    current: ActivityStatus = _status(activity, at)
    if current == "ended":
        raise DomainError("ACTIVITY_ENDED", 409)
    _, created = enrollment.enroll(db, account, course, display_name)
    return {"course_id": course.id, "activity_id": activity.id, "enrolled_now": created}
