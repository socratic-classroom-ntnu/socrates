#!/usr/bin/env python3
"""Factory accounts for preview, QA (stage), dev and local databases (deploy/preview/README.md).

The backend image runs this after `alembic upgrade head` on every start
(deploy/stage/backend.Dockerfile). It creates the same predictable people every time:

    teacher001..teacher003   teacher accounts; each owns a script and a lobby room (code PREVIEW1..3)
    user001..user030         student accounts; user001..user010 already sit in PREVIEW1
    demo course              owned by teacher001, user001..user010 enrolled, its name and
                             intro in four languages, one activity
                             open for 30 days from the first run, in four languages and with
                             its stances and reasons already written (no AI needed)

All passwords are DEMO_PASSWORD and every account is already verified, so no
mail is ever needed. Safe to re-run: accounts are created once, and the demo
course is added once to databases seeded before it existed, and gets the translations of its name
and intro where it has none. A demo activity seeded before it had
translations or stances gets them too, unless a student has already started on it or its teacher
changed it.

Refuses to run unless SOCRATES_ENVIRONMENT is explicitly one of DEMO_ENVIRONMENTS
(unset fails too). The password is public, so production must never get these
accounts; the login page offers the same accounts only in the same environments.
"""

import os
import sys
from pathlib import Path

# In the image the backend lives at /app and this file at /data/scripts; in a
# checkout it is ../backend. PYTHONPATH wins when set.
for candidate in (Path(__file__).resolve().parents[1] / "backend", Path("/app")):
    if (candidate / "app").is_dir():
        sys.path.insert(0, str(candidate))
        break

from sqlalchemy import select  # noqa: E402

from app.modules.classroom_core.contracts import JoinRoom  # noqa: E402
from app.modules.content_authoring.contracts import ScriptDocument  # noqa: E402
from app.modules.platform import storage as storage  # noqa: E402
from app.modules.app_shell import models as _models  # noqa: E402,F401
from app.modules.classroom_core import runtime as service  # noqa: E402
from app.modules.identity_access.auth import HASHER  # noqa: E402
from app.modules.identity_access.repositories import Account  # noqa: E402
from app.modules.content_authoring.repositories import Script  # noqa: E402
from app.modules.classroom_core.repositories import Room  # noqa: E402
from app.modules.course_management import activities, courses, enrollment, translations  # noqa: E402
from app.modules.course_management.contracts import ActivityDraft, CourseCreate  # noqa: E402
from app.modules.course_management.repositories import Activity, Course  # noqa: E402
from app.modules.llm_runtime.contracts import ActivityExpansion  # noqa: E402
from app.modules.platform.demo import DEMO_ENVIRONMENTS, DEMO_PASSWORD  # noqa: E402

ALLOWED_ENVIRONMENTS = DEMO_ENVIRONMENTS
TEACHERS = 3
STUDENTS = 30
SEATED_IN_FIRST_ROOM = 10
DEMO_COURSE_NAME = "示範課程：電車難題"
DEMO_ACTIVITY_DAYS = 30

# language → the course's name and intro, written in zh-Hant
DEMO_COURSE_TEXTS = {
    "zh-Hant": (DEMO_COURSE_NAME, "測試用的示範課程。"),
    "zh-Hans": ("示范课程：电车难题", "测试用的示范课程。"),
    "en": ("Demo course: The trolley problem", "A demo course for testing."),
    "es": ("Curso de demostración: el dilema del tranvía", "Un curso de prueba."),
}

# language → title and scenario; the activity itself is written in zh-Hant
DEMO_TEXTS = {
    "zh-Hant": (
        "岔道上的選擇",
        "岔道上的選擇：主動造成傷害與不作為，在道德上有沒有差別",
    ),
    "zh-Hans": (
        "岔道上的选择",
        "岔道上的选择：主动造成伤害与不作为，在道德上有没有差别",
    ),
    "en": (
        "The choice at the switch",
        "The choice at the switch: is there a moral difference between actively causing harm and "
        "doing nothing?",
    ),
    "es": (
        "La decisión en el cambio de vías",
        "La decisión en el cambio de vías: ¿hay una diferencia moral entre causar daño "
        "activamente y no hacer nada?",
    ),
}
DEMO_EXPANSION = ActivityExpansion.model_validate(
    {
        "stances": [
            {
                "id": "s1",
                "label": "有差別",
                "description": "親手造成傷害和沒有阻止傷害不一樣，主動去做的人責任更重。",
            },
            {
                "id": "s2",
                "label": "沒有差別",
                "description": "明明可以阻止卻不做，結果一樣有人受害，不動手也是一種選擇，責任相同。",
            },
            {
                "id": "s3",
                "label": "看情況而定",
                "description": "要看當時知不知道後果、有沒有能力阻止、有沒有照顧對方的責任，才能說有沒有差別。",
            },
        ],
        "tutor_goal": "讓學生照見自己判斷責任時，看重的是行為、結果，還是當事人的處境。",
        "probe_hints": [
            "動手和不動手，對你來說有差別嗎？",
            "如果兩種做法的結果完全一樣，你的看法會變嗎？",
            "當事人知不知道後果，會影響你的判斷嗎？",
            "你可以舉一個生活裡「沒有做」的例子嗎？",
        ],
        "reasons": [
            {"id": f"r{number}", "label": label, "description": description}
            for number, (label, description) in enumerate(
                [
                    ("結果有多嚴重", "在意最後有多少人受到傷害。"),
                    ("是不是親手造成", "在意傷害是不是出自自己的動作。"),
                    ("心裡的意圖", "在意當事人想不想讓傷害發生。"),
                    ("有沒有能力阻止", "在意當時做不做得到。"),
                    ("知不知道後果", "在意行動或不行動之前清不清楚會怎樣。"),
                    ("有沒有照顧的責任", "在意當事人和受害的人是什麼關係。"),
                    ("受害者的感受", "在意受到傷害的人怎麼看待這件事。"),
                    ("事後的自責", "在意自己以後能不能面對這個決定。"),
                ],
                start=1,
            )
        ],
    }
)

DOCUMENT = ScriptDocument.model_validate(
    {
        "title": "預覽環境示範：電車難題",
        "questions": [
            {
                "id": "trolley",
                "title": "岔道上的選擇",
                "scenario": (
                    "一輛失控的電車正駛向五名工人。你站在轉轍器旁，"
                    "拉下拉桿，電車會轉向另一條軌道，那裡有一名工人。"
                ),
                "options": [
                    {"id": "pull", "text": "拉下拉桿"},
                    {"id": "stay", "text": "不拉"},
                ],
            },
            {
                "id": "bridge",
                "title": "天橋上的陌生人",
                "scenario": (
                    "同一輛電車駛向五名工人。你站在天橋上，身旁有一位體型壯碩的陌生人，"
                    "推他下去可以擋住電車。"
                ),
                "options": [
                    {"id": "push", "text": "推他下去"},
                    {"id": "stay", "text": "不推"},
                ],
            },
        ],
        # Keep the default room budget: 0 would block every call even after
        # preview-llm is granted. Without a key no call is made anyway, and the
        # preview-wide CLASSROOM_LLM_DAILY_BUDGET still caps usage.
    }
).model_dump()


def account(db, username, account_role="student"):
    row = Account(
        username=username,
        email=f"{username}@preview.invalid",
        password_hash=HASHER.hash(DEMO_PASSWORD),
        verified=True,
        account_role=account_role,
    )
    db.add(row)
    db.flush()
    return row


def _accounts(db):
    codes = []
    for n in range(1, TEACHERS + 1):
        teacher = account(db, f"teacher{n:03d}", "teacher")
        script = Script(owner_id=teacher.id, document=DOCUMENT, revision=1)
        db.add(script)
        db.flush()
        room = service.create_room(db, teacher, script.id)
        code = f"PREVIEW{n}"
        db.get(Room, room["id"]).code = code
        db.flush()
        codes.append(code)
    for n in range(1, STUDENTS + 1):
        student = account(db, f"user{n:03d}")
        if n <= SEATED_IN_FIRST_ROOM:
            service.join(db, student, JoinRoom(code=codes[0], alias=f"同學{n:02d}"))
    return codes


def _by_name(db, username):
    return db.scalar(select(Account).where(Account.username == username))


def _demo_course(db, now):
    """The demo course, created once; its code, or None when it was there already."""
    teacher = _by_name(db, "teacher001")
    found = db.scalar(
        select(Course).where(
            Course.owner_id == teacher.id,
            Course.name == DEMO_COURSE_NAME,
            Course.deleted.is_(False),
        )
    )
    if found is not None:
        _translate_demo_course(db, found)
        _complete_demo_activity(db, found, now)
        return None
    course = courses.create(
        db,
        teacher,
        CourseCreate(
            name=DEMO_COURSE_NAME,
            teacher_name="teacher001",
            intro=DEMO_COURSE_TEXTS["zh-Hant"][1],
        ),
    )
    _translate_demo_course(db, course)
    for n in range(1, SEATED_IN_FIRST_ROOM + 1):
        enrollment.enroll(db, _by_name(db, f"user{n:03d}"), course, f"同學{n:02d}")
    title, scenario = DEMO_TEXTS["zh-Hant"]
    draft = ActivityDraft(title=title, scenario=scenario, ends_at=now + DEMO_ACTIVITY_DAYS * 86400)
    activity = activities.create_draft(db, course, draft)
    activities.set_expansion(db, activity, DEMO_EXPANSION, now)
    activities.publish(db, activity, now)
    translations.fill_written(db, activity.id, "zh-Hant", DEMO_TEXTS)
    return course.code


def _translate_demo_course(db, course):
    """The name and the intro in every language, each only while it is still the one seeded; a
    translation that is there, the teacher's too, stays."""
    for at, field in enumerate(("name", "intro")):
        if getattr(course, field) == DEMO_COURSE_TEXTS["zh-Hant"][at]:
            texts = {locale: (written[at],) for locale, written in DEMO_COURSE_TEXTS.items()}
            translations.fill_written(
                db, course.id, "zh-Hant", texts, kind=translations.COURSE, fields=(field,)
            )


def _complete_demo_activity(db, course, now):
    """Give a demo activity seeded earlier what new ones start with, where it has none."""
    for activity in db.scalars(
        select(Activity).where(Activity.course_id == course.id, Activity.deleted.is_(False))
    ).all():
        if (activity.draft["title"], activity.draft["scenario"]) != DEMO_TEXTS["zh-Hant"]:
            continue
        translations.fill_written(db, activity.id, "zh-Hant", DEMO_TEXTS)
        if (
            activity.expansion is None
            and activity.published_at is not None
            and "publish" in activities.actions_for(db, activity, now)
            and not activities.has_unpublished_changes(db, activity)
        ):
            activities.set_expansion(db, activity, DEMO_EXPANSION, now)
            # Publishing again must not move the time it opened.
            activity.draft = {**activity.draft, "starts_at": activity.starts_at}
            activities.publish(db, activity, now)


def seed_into(db, now: float):
    """Create whatever is missing; returns what was created, for the log line."""
    created = []
    if _by_name(db, "teacher001") is None:
        codes = _accounts(db)
        created.append(
            f"teacher001..teacher{TEACHERS:03d}, user001..user{STUDENTS:03d}, rooms {', '.join(codes)}"
        )
    code = _demo_course(db, now)
    if code:
        created.append(f"demo course {code}")
    return created


def seed():
    # No default: an unset marker must not pass for local-dev against a real database.
    environment = os.environ.get("SOCRATES_ENVIRONMENT", "")
    if environment not in ALLOWED_ENVIRONMENTS:
        raise SystemExit(f"seed_preview: refusing to seed SOCRATES_ENVIRONMENT={environment!r}")
    storage.configure()
    with storage.transaction() as db:
        created = seed_into(db, activities.now())
    if created:
        print(f"seed_preview: {'; '.join(created)}; password {DEMO_PASSWORD!r}")
    else:
        print("seed_preview: already seeded")


if __name__ == "__main__":
    seed()
