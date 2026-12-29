"""scripts/seed_preview.py：測試帳號與示範課程。

腳本不在 app 套件裡：CI 從 repo 根目錄的 scripts/ 讀，docker 開發環境掛在 /app/scripts。
"""

import importlib.util
from pathlib import Path

import pytest
from sqlalchemy import func, select

from app.modules.course_management import activities, courses, translations
from app.modules.course_management.repositories import (
    Activity,
    ActivityRevision,
    ContentTranslation,
    Course,
    Enrollment,
)
from app.modules.identity_access.auth import HASHER
from app.modules.identity_access.repositories import Account
from app.modules.platform import storage


def _load_seed():
    here = Path(__file__).resolve()
    for scripts in (here.parents[2] / "scripts", here.parents[1] / "scripts"):
        path = scripts / "seed_preview.py"
        if path.is_file():
            spec = importlib.util.spec_from_file_location("seed_preview", path)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            return module
    raise FileNotFoundError("scripts/seed_preview.py")


seed_preview = _load_seed()


@pytest.fixture
def db():
    # 帳號、課程在 storage.Base（教室那一側），conftest 的 db 只建舊的 platform.db.Base 表；
    # 照其他教室測試的做法用一個乾淨的記憶體資料庫
    storage.configure("sqlite+pysqlite:///:memory:", create=True)
    with storage.transaction() as session:
        yield session
    storage.engine().dispose()


def _account(db, username):
    return db.scalar(select(Account).where(Account.username == username))


def _demo_courses(db, teacher):
    return db.scalars(
        select(Course).where(
            Course.owner_id == teacher.id, Course.name == seed_preview.DEMO_COURSE_NAME
        )
    ).all()


@pytest.mark.parametrize("environment", ["production", "", "STAGE"])
def test_refuses_outside_seeded_environments(monkeypatch, environment):
    monkeypatch.setenv("SOCRATES_ENVIRONMENT", environment)
    with pytest.raises(SystemExit, match="refusing"):
        seed_preview.seed()


def test_refuses_when_environment_unset(monkeypatch):
    monkeypatch.delenv("SOCRATES_ENVIRONMENT", raising=False)
    with pytest.raises(SystemExit, match="refusing"):
        seed_preview.seed()


@pytest.mark.parametrize("environment", ["stage", "dev"])
def test_stage_and_dev_are_allowed(environment):
    assert environment in seed_preview.ALLOWED_ENVIRONMENTS


def test_seeds_accounts_and_an_open_demo_course(db):
    seed_preview.seed_into(db, now=1_800_000_000.0)

    teacher = _account(db, "teacher001")
    assert teacher.verified
    assert HASHER.verify(teacher.password_hash, "preview-password")
    assert _account(db, "teacher003") is not None
    assert _account(db, "user030") is not None

    [course] = _demo_courses(db, teacher)
    enrolled = db.scalars(select(Enrollment).where(Enrollment.course_id == course.id)).all()
    assert len(enrolled) == 10
    usernames = {db.get(Account, e.account_id).username for e in enrolled}
    assert usernames == {f"user{n:03d}" for n in range(1, 11)}

    [activity] = db.scalars(select(Activity).where(Activity.course_id == course.id)).all()
    assert activity.current_revision_id is not None
    assert activity.starts_at == 1_800_000_000.0
    assert activity.ends_at == 1_800_000_000.0 + 30 * 86400


def test_running_twice_adds_nothing(db):
    seed_preview.seed_into(db, now=1_800_000_000.0)
    seed_preview.seed_into(db, now=1_800_000_100.0)
    assert (
        db.scalar(select(func.count()).select_from(Account).where(Account.username == "teacher001"))
        == 1
    )
    assert len(_demo_courses(db, _account(db, "teacher001"))) == 1


def test_already_seeded_accounts_still_get_the_demo_course(db):
    # 示範課程之前就 seed 過的 preview／本機資料庫：帳號已在，只補課程
    db.add(
        Account(
            username="teacher001",
            email="teacher001@preview.invalid",
            password_hash="x",
            verified=True,
        )
    )
    for n in range(1, 31):
        db.add(
            Account(
                username=f"user{n:03d}",
                email=f"user{n:03d}@preview.invalid",
                password_hash="x",
                verified=True,
            )
        )
    db.flush()
    seed_preview.seed_into(db, now=1_800_000_000.0)
    assert _account(db, "teacher001").password_hash == "x"
    assert len(_demo_courses(db, _account(db, "teacher001"))) == 1


def _demo_activity(db):
    [course] = _demo_courses(db, _account(db, "teacher001"))
    [activity] = db.scalars(select(Activity).where(Activity.course_id == course.id)).all()
    return activity


def test_the_demo_activity_comes_in_four_languages_with_stances_and_reasons(db):
    seed_preview.seed_into(db, now=1_800_000_000.0)
    activity = _demo_activity(db)
    assert set(seed_preview.DEMO_TEXTS) == {"zh-Hant", "zh-Hans", "en", "es"}
    for field, original, at in (
        ("title", activity.title, 0),
        ("scenario", activity.draft["scenario"], 1),
    ):
        for locale, texts in seed_preview.DEMO_TEXTS.items():
            read = translations.one(db, "activity", activity.id, field, original, locale)
            assert read == texts[at]
    content = activities.current_revision(db, activity).content
    assert len(content["stance_space"]) == 3
    assert [r["id"] for r in content["reason_space"]] == [f"r{n}" for n in range(1, 9)] + ["other"]
    assert not activities.has_unpublished_changes(db, activity)


def _as_seeded_before(db):
    """The demo activity as earlier versions seeded it: no translations, no stances."""
    seed_preview.seed_into(db, now=1_800_000_000.0)
    activity = _demo_activity(db)
    for row in db.scalars(select(ContentTranslation)).all():
        db.delete(row)
    activity.expansion = None
    activity.draft = {**activity.draft, "starts_at": None}
    revision = activities.current_revision(db, activity)
    drop = ("stance_space", "reason_space", "tutor_goal", "probe_hints")
    revision.content = {k: v for k, v in revision.content.items() if k not in drop}
    db.flush()
    return activity, revision


def test_a_demo_activity_seeded_before_is_completed_once(db):
    activity, _ = _as_seeded_before(db)
    for later in (100.0, 200.0):
        seed_preview.seed_into(db, now=1_800_000_000.0 + later)
        revision = activities.current_revision(db, activity)
        assert revision.number == 2
        assert len(revision.content["reason_space"]) == 9
        assert activity.starts_at == 1_800_000_000.0
        # Title and scenario of the activity, name and intro of the course, in four languages.
        assert db.scalar(select(func.count()).select_from(ContentTranslation)) == 16


@pytest.mark.parametrize("why", ["a student started", "the teacher is editing", "it ended"])
def test_a_demo_activity_in_use_keeps_its_content(db, why):
    activity, revision = _as_seeded_before(db)
    now = 1_800_000_100.0
    if why == "a student started":
        activities.lock_current_revision(db, activity.id)
    elif why == "the teacher is editing":
        activity.draft = {**activity.draft, "title": "改過的名稱"}
    else:
        now = activity.ends_at + 1
    seed_preview.seed_into(db, now=now)
    assert activity.current_revision_id == revision.id
    assert activity.expansion is None
    assert db.scalar(select(func.count()).select_from(ActivityRevision)) == 1


def _course_read_by_a_student(db, locale):
    [course] = _demo_courses(db, _account(db, "teacher001"))
    student = _account(db, "user001")
    student.locale = locale
    [row] = courses.lists(db, student)["learning"]
    enrolled = db.scalar(select(Enrollment).where(Enrollment.account_id == student.id))
    page = courses.student_view(db, course, enrolled, locale)
    assert row["name"] == page["name"]
    return page["name"], page["intro"]


@pytest.mark.parametrize("seeded_before", [False, True])
def test_a_student_reads_the_demo_course_in_their_language(db, seeded_before):
    if seeded_before:
        _as_seeded_before(db)
    seed_preview.seed_into(db, now=1_800_000_000.0)
    seen = {locale: _course_read_by_a_student(db, locale) for locale in ("zh-Hans", "en", "es")}
    assert seen["zh-Hans"] == ("示范课程：电车难题", "测试用的示范课程。")
    assert seen["en"] == ("Demo course: The trolley problem", "A demo course for testing.")
    assert seen["es"] == ("Curso de demostración: el dilema del tranvía", "Un curso de prueba.")
    assert _course_read_by_a_student(db, "zh-Hant") == (
        seed_preview.DEMO_COURSE_NAME,
        "測試用的示範課程。",
    )


def test_what_the_teacher_changed_on_the_demo_course_stays(db):
    seed_preview.seed_into(db, now=1_800_000_000.0)
    [course] = _demo_courses(db, _account(db, "teacher001"))
    name = {"name": course.name}
    seen = translations.translation.source_hash(course.name)
    edits = [("name", "Trolleys", seen)]
    translations.save_teacher(db, translations.COURSE, course.id, "en", name, edits)
    course.intro = "我自己寫的簡介"
    db.flush()
    seed_preview.seed_into(db, now=1_800_000_100.0)
    assert _course_read_by_a_student(db, "en") == ("Trolleys", "我自己寫的簡介")

    course.name = "我改過的課名"
    db.flush()
    seed_preview.seed_into(db, now=1_800_000_200.0)
    assert course.name == "我改過的課名"
    assert courses.localized_name(db, course, "en") == "我改過的課名"
