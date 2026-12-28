"""Choose which backend tests CI runs for a change. Standard library only.

Full suite: PRs into master/stage, every push except to develop, manual and scheduled runs, any
change to something shared or unrecognised, and any error in this script. Otherwise (PRs into
other branches, pushes to develop) the selection is the union of:

1. Guards, on every run: tests/invariants, tests/contract and the source-scanning tests (ALWAYS).
2. Changed test files, and tests that import a changed file, directly or through one app module
   that imports it. Imports are read with ast (also the ones inside functions, and module names
   given as strings). Following imports further, or through the app composition files (HUBS),
   selects nearly every test, because the services import each other.
3. Because API tests only import a client fixture: the test folder of each changed app module
   (tests/<module>; modules without one use tests/classroom), and tests that spell out a URL served
   by a changed route module or by one that imports a changed file.
4. For files outside backend/ (ladders, frontend, deploy, docs...): tests that name the file.

Rule 2 can miss a test that only reaches the change through a longer chain. The full runs (PRs
into stage/master, and nightly) are what catch those.

A push to develop is compared with the last commit whose CI passed, not with the previous push:
a newer push cancels the run of an older one, whose changes would otherwise never be tested.

Output: one pytest target per line, relative to backend/.
"""

import argparse
import ast
import json
import os
import re
import subprocess
import sys
import traceback
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FULL = ["tests"]

HUBS = ("backend/app/main.py", "backend/app/classroom_app.py", "backend/app/classroom_server.py")
# A change to any of these runs everything.
SHARED = HUBS + (
    "backend/app/modules/app_shell/",  # router, ORM and cross-module hook registration
    "backend/app/modules/platform/",  # settings, database engine, model base
    "backend/app/modules/identity_access/",  # accounts and sessions: every API test signs in
    "backend/app/modules/llm_runtime/",  # iron rules, stage policy, prompts: under every AI call
    "backend/app/modules/ai_providers/",  # model connections: under every AI call
    "backend/prompts/",
    "backend/skills/",
    "ladders/",
    ".github/workflows/",
    ".github/actions/",
    "scripts/select_backend_tests.py",
    "scripts/test_select_backend_tests.py",
)
# Outside backend/, these only matter to the tests that name the file. Anything else: full.
OUTSIDE = ("frontend/", "docs/", "deploy/", "scripts/", ".github/", ".githooks/")
OUTSIDE_FILES = (".gitignore", ".dockerignore", ".env.example", "docker-compose.yml")
OUTSIDE_FILES += ("package.json", "package-lock.json")

ALWAYS = (
    "tests/invariants/",
    "tests/contract/",
    "tests/classroom/test_env_names.py",
    "tests/classroom/test_iron_rules.py",
    "tests/classroom/test_model_registration.py",
    "tests/classroom/test_module_boundaries.py",
    "tests/classroom/test_policy_single_source.py",
    "tests/classroom/test_schema_docs.py",
    "tests/migrations/test_migration_hygiene.py",
    "tests/migrations/test_no_round_prefix.py",
    "tests/test_page_cache.py",
    "tests/test_stage_origins.py",
)


def module_name(path: str) -> str:
    """backend/app/x/y.py -> app.x.y"""
    return (
        path.removeprefix("backend/")
        .removesuffix(".py")
        .removesuffix("/__init__")
        .replace("/", ".")
    )


class Repo:
    def __init__(self, root: Path):
        files = [p for d in ("app", "tests") for p in (root / "backend" / d).rglob("*.py")]
        self.source = {p.relative_to(root).as_posix(): p.read_text("utf-8") for p in files}
        self.trees = {path: ast.parse(text) for path, text in self.source.items()}
        self.modules = {module_name(path): path for path in self.source}
        self.strings = {
            path: [
                node.value
                for node in ast.walk(tree)
                if isinstance(node, ast.Constant) and isinstance(node.value, str)
            ]
            for path, tree in self.trees.items()
        }
        self.importers: dict[str, set[str]] = {}
        for path in self.source:
            for target in self.imports(path):
                self.importers.setdefault(target, set()).add(path)
        self.tests = sorted(p for p in self.source if Path(p).name.startswith("test_"))

    def imports(self, path: str) -> set[str]:
        names = []
        for node in ast.walk(self.trees[path]):
            if isinstance(node, ast.Import):
                names += [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom):
                base = node.module or ""
                if node.level:
                    package = module_name(path).split(".")
                    package = package[: len(package) - node.level + path.endswith("__init__.py")]
                    base = ".".join(package + ([base] if base else []))
                for alias in node.names:
                    full = f"{base}.{alias.name}"
                    names.append(full if full in self.modules else base)
        for text in self.strings[path]:
            for name in re.findall(r"\b(?:app|tests)(?:\.\w+)+\.?", text):
                if name.endswith("."):  # f"app.modules.x.{name}": any module under it
                    names += [m for m in self.modules if m.startswith(name)]
                while name not in self.modules and "." in name:
                    name = name.rsplit(".", 1)[0]  # "app.mod.function" -> "app.mod"
                names.append(name)
        # A package's __init__ is not followed: changing one runs the full suite.
        found = {self.modules[n] for n in names if n in self.modules}
        return {p for p in found if p != path and not p.endswith("__init__.py")}

    def reached_by(self, changed: set[str]) -> set[str]:
        """The changed files, the app modules that import them, and the tests importing either."""
        reached = set(changed)
        for path in changed:
            reached |= self.importers.get(path, set())
        # Hubs include every router: a test importing one is not thereby about this change.
        queue = [p for p in reached if not p.startswith(HUBS + ("backend/app/modules/app_shell/",))]
        while queue:
            for importer in self.importers.get(queue.pop(), set()) - reached:
                if importer.startswith("backend/tests/") and not importer.endswith("conftest.py"):
                    reached.add(importer)
                    queue.append(importer)
        return reached

    def routes(self, path: str) -> list[re.Pattern]:
        """Patterns for the URLs a route module serves."""
        prefixes, patterns = {}, []
        for node in ast.walk(self.trees[path]):
            if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call):
                if getattr(node.value.func, "id", "") == "APIRouter":
                    values = {k.arg: k.value for k in node.value.keywords}
                    prefix = getattr(values.get("prefix"), "value", "")
                    for target in node.targets:
                        prefixes[getattr(target, "id", "")] = prefix.removeprefix("/api/v2")
        for node in ast.walk(self.trees[path]):
            if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Attribute):
                continue
            router = getattr(node.func.value, "id", None)
            if router in prefixes and node.args and isinstance(node.args[0], ast.Constant):
                url = prefixes[router] + node.args[0].value
                pattern = re.sub(r"\\\{[^/]*?\\\}", "[^/]+", re.escape(url))
                patterns.append(re.compile(rf"/api/v2{pattern}/?(\?.*)?$"))
        return patterns

    def urls(self, path: str) -> list[str]:
        """The URLs a file spells out; the parts filled in at run time become "x"."""
        urls = []
        for node in ast.walk(self.trees[path]):
            if isinstance(node, ast.JoinedStr):
                parts = (getattr(part, "value", None) for part in node.values)
                urls.append("".join(part if isinstance(part, str) else "x" for part in parts))
            elif isinstance(node, ast.Constant) and isinstance(node.value, str):
                urls.append(node.value)
        return [url for url in urls if url.startswith("/api/v2/")]


def in_folder(tests: list[str], folder: str) -> set[str]:
    return {t for t in tests if t.startswith(f"backend/tests/{folder}/")}


def shared_reason(path: str) -> str | None:
    """Why a change to this file needs the full suite, or None."""
    name = Path(path).name
    if path.startswith(SHARED):
        return "shared"
    if not path.startswith("backend/"):
        if path.startswith(OUTSIDE) or path in OUTSIDE_FILES or path.endswith(".md"):
            return None
        return "unrecognised"
    if path.endswith(".md"):
        return None
    if path.startswith("backend/tests/"):
        is_test = name.startswith("test_") and name.endswith(".py")
        return None if is_test else "shared test support"
    if path.startswith("backend/app/"):
        if name == "__init__.py" or name.endswith("_records.py"):
            return "shared"  # *_records.py are hooks that other modules call
        return None
    return "unrecognised (dependencies, migrations, tooling)"


def select(changed: list[tuple[str, str]], root: Path = ROOT) -> tuple[list[str] | None, str]:
    """changed: (git status, path). Returns (test files or None for the full suite, reason)."""
    for _, path in changed:
        if why := shared_reason(path):
            return None, f"{why}: {path}"
    repo = Repo(root)
    seeds: set[str] = set()
    picked: set[str] = set()
    for status, path in changed:
        name = Path(path).name
        if path.startswith("backend/app/") and not path.endswith(".md"):
            if status == "D":
                return None, f"deleted or renamed: {path}"
            if path.endswith(".py"):
                seeds.add(path)
            else:  # a data file: whoever names it reads it
                readers = {
                    p
                    for p, strings in repo.strings.items()
                    if any(s.endswith(name) for s in strings)
                }
                if not any(p.startswith("backend/app/") for p in readers):
                    return None, f"cannot tell who reads {path}"
                seeds |= readers
        elif path.startswith("backend/tests/"):
            if path in repo.source:
                seeds.add(path)
        else:
            picked |= {
                t
                for t in repo.tests
                if any(s == name or s.endswith("/" + name) for s in repo.strings[t])
            }

    reached = repo.reached_by(seeds)
    picked |= reached & set(repo.tests)
    patterns = []
    for path in reached:
        if path.startswith("backend/app/modules/"):
            patterns += repo.routes(path)
    for path in seeds:
        if path.startswith("backend/app/modules/"):
            module = path.split("/")[3]
            if module != "contract":  # its tests always run
                picked |= in_folder(repo.tests, module) or in_folder(repo.tests, "classroom")
            if "translat" in path:
                picked |= in_folder(repo.tests, "translation")
            if path.endswith("repositories.py"):
                picked |= in_folder(repo.tests, "migrations")
    picked |= {t for t in repo.tests if any(p.match(url) for url in repo.urls(t) for p in patterns)}
    picked |= {t for t in repo.tests if t.removeprefix("backend/").startswith(ALWAYS)}
    tests = sorted(t.removeprefix("backend/") for t in picked)
    return (tests, f"{len(changed)} changed files") if tests else (None, "nothing selected")


def git(*args: str) -> str:
    return subprocess.run(
        ["git", *args], cwd=ROOT, check=True, capture_output=True, text=True
    ).stdout


def changed_since(base: str) -> list[tuple[str, str]]:
    # --no-renames: a rename shows up as delete + add, so both names are considered.
    fields = git("diff", "--name-status", "--no-renames", "-z", base, "HEAD").split("\0")
    return list(zip(fields[0:-1:2], fields[1::2]))


def last_green_commit(repository: str, branch: str, token: str) -> str:
    url = (
        f"https://api.github.com/repos/{repository}/actions/workflows/ci.yml/runs"
        f"?branch={branch}&event=push&status=success&per_page=1"
    )
    request = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)["workflow_runs"][0]["head_sha"]


def base_commit(env: dict) -> tuple[str | None, str]:
    """(commit to compare with, "") or (None, why the full suite runs)."""
    event, ref = env.get("GITHUB_EVENT_NAME"), env.get("GITHUB_REF_NAME")
    if event == "pull_request":
        target = env.get("GITHUB_BASE_REF")
        if target in ("master", "stage"):
            return None, f"pull request into {target}"
        # CI checks out the merge commit; its first parent is the target branch.
        git("rev-parse", "--verify", "HEAD^2")
        return "HEAD^1", ""
    if event == "push" and ref == "develop":
        payload = json.loads(Path(env["GITHUB_EVENT_PATH"]).read_text("utf-8"))
        if payload.get("forced") or not payload.get("before", "").strip("0"):
            return None, "force push or new branch"
        base = last_green_commit(env["GITHUB_REPOSITORY"], ref, env["GITHUB_TOKEN"])
        git("fetch", "--no-tags", "--depth=1", "origin", base)
        return base, ""
    return None, f"{event} on {ref}"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--base", help="compare HEAD with this commit instead of asking GitHub")
    parser.add_argument("--output", help="write the pytest targets here instead of stdout")
    options = parser.parse_args()
    try:
        base, reason = (options.base, "") if options.base else base_commit(dict(os.environ))
        tests = None
        if base:
            changed = changed_since(base)
            tests, reason = select(changed)
            reason += f" since {git('rev-parse', '--short', base).strip()}"
            for status, path in changed:
                print(f"  {status} {path}", file=sys.stderr)
    except Exception:  # noqa: BLE001 - a broken selection must never mean fewer tests
        traceback.print_exc()
        tests, reason = None, "test selection failed"
    if tests is None:
        print(f"Backend tests: FULL suite ({reason})", file=sys.stderr)
    else:
        total = sum(1 for _ in (ROOT / "backend" / "tests").rglob("test_*.py"))
        print(
            f"Backend tests: RELATED only, {len(tests)} of {total} files ({reason})",
            file=sys.stderr,
        )
        for test in tests:
            print(f"    {test}", file=sys.stderr)
    text = "\n".join(tests or FULL) + "\n"
    if options.output:
        Path(options.output).write_text(text, "utf-8")
    else:
        sys.stdout.write(text)


if __name__ == "__main__":
    main()
