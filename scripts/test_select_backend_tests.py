"""The test selection may run too much, never silently too little."""

import importlib.util
import json
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location(
    "select_backend_tests", Path(__file__).with_name("select_backend_tests.py")
)
selector = importlib.util.module_from_spec(spec)
spec.loader.exec_module(selector)


def pick(*paths: str, status: str = "M") -> list[str] | None:
    return selector.select([(status, path) for path in paths])[0]


GUARDS = pick("README.md")


@pytest.mark.parametrize(
    "path",
    [
        "backend/tests/conftest.py",
        "backend/tests/translation/helpers.py",
        "backend/tests/fixtures/two_stage.yaml",
        "backend/requirements.txt",
        "backend/migrations/versions/0010_classroom.py",
        "backend/pyproject.toml",
        "backend/app/classroom_app.py",
        "backend/app/modules/app_shell/wiring.py",
        "backend/app/modules/platform/config.py",
        "backend/app/modules/identity_access/auth.py",
        "backend/app/modules/llm_runtime/iron_rules.py",
        "backend/app/modules/ai_providers/classroom_gateway.py",
        "backend/app/modules/solo_activity/guest_records.py",
        "backend/prompts/classroom/programs.json",
        "ladders/trolley.yaml",
        ".github/workflows/ci.yml",
        ".github/actions/backend-pytest/action.yml",
        "scripts/select_backend_tests.py",
        "something-new.toml",
    ],
)
def test_shared_and_unknown_files_run_everything(path):
    assert pick(path) is None


def test_deleted_app_file_runs_everything():
    assert pick("backend/app/modules/solo_activity/gone.py", status="D") is None


def test_frontend_and_docs_run_only_the_guards():
    assert pick("frontend/src/main.tsx", "docs/IRON-RULES.md") == GUARDS
    assert any(t.startswith("tests/invariants/") for t in GUARDS)
    assert len(GUARDS) < 50


def test_every_guard_still_exists():
    for entry in selector.ALWAYS:
        assert (selector.ROOT / "backend" / entry).exists(), entry


def test_a_module_change_runs_its_folder_and_direct_importers():
    tests = pick("backend/app/modules/course_management/translating.py")
    assert "tests/classroom/test_iron_rules.py" in tests  # a guard
    assert any(t.startswith("tests/translation/") for t in tests)
    solo = pick("backend/app/modules/solo_activity/analysis.py")
    folder = selector.ROOT / "backend/tests/solo_activity"
    assert {f"tests/solo_activity/{p.name}" for p in folder.glob("test_*.py")} <= set(solo)


def test_tests_that_read_a_file_outside_backend_follow_it():
    tests = pick("deploy/stage/nginx.conf.template")
    assert "tests/course_management/test_activity_draft_limits.py" in tests
    assert "tests/contract/test_contract_gate.py" in pick("frontend/src/contract/errorText.ts")
    assert "tests/test_seed_preview.py" in pick("scripts/seed_preview.py")


def test_a_changed_test_runs_and_a_deleted_one_does_not_break():
    assert "tests/test_health.py" in pick("backend/tests/test_health.py")
    assert pick("backend/tests/test_gone.py", status="D") == GUARDS


def fake_repo(root: Path, files: dict[str, str]) -> Path:
    for name, text in files.items():
        (root / "backend" / name).parent.mkdir(parents=True, exist_ok=True)
        (root / "backend" / name).write_text(text)
    return root


def test_lazy_string_and_url_references_are_followed(tmp_path):
    root = fake_repo(
        tmp_path,
        {
            "app/modules/a/core.py": "",
            "app/modules/b/routes.py": (
                "from fastapi import APIRouter\n"
                "router = APIRouter(prefix='/b')\n"
                "@router.get('/{item}/go')\n"
                "def go(item):\n    from app.modules.a import core\n"
            ),
            "tests/x/test_url.py": "def test(c, i):\n    c.get(f'/api/v2/b/{i}/go')\n",
            "tests/x/test_string.py": "NAME = 'app.modules.a.core'\n",
            "tests/x/test_other.py": "def test(c):\n    c.get('/api/v2/c')\n",
        },
    )
    tests, _ = selector.select([("M", "backend/app/modules/a/core.py")], root)
    assert tests == ["tests/x/test_string.py", "tests/x/test_url.py"]


def event(monkeypatch, tmp_path, name, ref="develop", base="", payload=None):
    (tmp_path / "event.json").write_text(json.dumps(payload or {}))
    monkeypatch.setattr(selector, "git", lambda *args: "")
    monkeypatch.setattr(selector, "last_green_commit", lambda *args: "green-sha")
    return selector.base_commit(
        {
            "GITHUB_EVENT_NAME": name,
            "GITHUB_REF_NAME": ref,
            "GITHUB_BASE_REF": base,
            "GITHUB_EVENT_PATH": str(tmp_path / "event.json"),
            "GITHUB_REPOSITORY": "o/r",
            "GITHUB_TOKEN": "t",
        }
    )[0]


def test_which_events_run_related_tests_only(monkeypatch, tmp_path):
    pushed = {"before": "a" * 40, "forced": False}
    assert event(monkeypatch, tmp_path, "pull_request", base="develop") == "HEAD^1"
    assert event(monkeypatch, tmp_path, "pull_request", base="feature/x") == "HEAD^1"
    assert event(monkeypatch, tmp_path, "push", payload=pushed) == "green-sha"
    for case in (
        {"name": "pull_request", "base": "master"},
        {"name": "pull_request", "base": "stage"},
        {"name": "push", "ref": "master", "payload": pushed},
        {"name": "push", "ref": "stage", "payload": pushed},
        {"name": "push", "ref": "backend/main", "payload": pushed},
        {"name": "push", "payload": {"before": "0" * 40}},
        {"name": "push", "payload": {"before": "a" * 40, "forced": True}},
        {"name": "workflow_dispatch"},
        {"name": "schedule"},
    ):
        assert event(monkeypatch, tmp_path, **case) is None, case


def test_an_error_runs_everything(monkeypatch, tmp_path, capsys):
    monkeypatch.setattr(
        "sys.argv", ["x", "--base", "no-such-commit", "--output", str(tmp_path / "o")]
    )
    selector.main()
    assert (tmp_path / "o").read_text() == "tests\n"
    assert "FULL suite (test selection failed)" in capsys.readouterr().err
