"""Script endpoints: the teacher's question scripts (CRUD, YAML import and export)."""

from fastapi import APIRouter

import yaml
from fastapi import HTTPException, Request, Response
from pydantic import ValidationError
from sqlalchemy import select
from starlette.concurrency import run_in_threadpool
from app.modules.identity_access.service import account
from app.modules.content_authoring.contracts import (
    ScriptDocument,
    ScriptSave,
    ScriptView,
)
from app.modules.platform.errors import DomainError
from app.modules.content_authoring.repositories import Script
from app.modules.platform.storage import transaction
from app.modules.content_authoring.service import validate_scenario_ai

router = APIRouter()


class YamlResponse(Response):
    media_type = "application/yaml"


@router.get("/scripts", response_model=list[ScriptView])
def scripts(request: Request):
    with transaction() as db:
        a, _ = account(db, request)
        return [
            {"id": s.id, "revision": s.revision, "document": s.document}
            for s in db.scalars(select(Script).where(Script.owner_id == a.id))
        ]


@router.post("/scripts", response_model=ScriptView)
def create_script(body: ScriptSave, request: Request):
    with transaction() as db:
        a, _ = account(db, request, True)
        document = body.document.model_dump()
        validate_scenario_ai(db, a.id, document)
        s = Script(owner_id=a.id, document=document)
        db.add(s)
        db.flush()
        return {"id": s.id, "revision": s.revision, "document": s.document}


@router.put("/scripts/{script_id}", response_model=ScriptView)
def update_script(script_id: str, body: ScriptSave, request: Request):
    with transaction() as db:
        a, _ = account(db, request, True)
        s = db.scalar(select(Script).where(Script.id == script_id).with_for_update())
        if s is None or s.owner_id != a.id:
            raise DomainError("SCRIPT_OWNER_REQUIRED", 403)
        if body.expected_revision != s.revision:
            raise DomainError("請讀取新版劇本後合併編輯。")
        document = body.document.model_dump()
        validate_scenario_ai(db, a.id, document)
        s.document = document
        s.revision += 1
        return {"id": s.id, "revision": s.revision, "document": s.document}


IMPORT_MAX_BYTES = 256 * 1024
# A script nests six levels deep; 256 KB of ordinary questions stays well under the node count.
IMPORT_MAX_DEPTH = 20
IMPORT_MAX_NODES = 20_000
IMPORT_MAX_ERRORS = 50
IMPORT_MAX_TEXT = 200


class _ImportLoader(yaml.SafeLoader):
    """SafeLoader that stops while reading: no references, bounded nesting and node count."""

    def __init__(self, stream: bytes) -> None:
        super().__init__(stream)
        self.depth = 0
        self.nodes = 0

    def compose_node(self, parent: yaml.Node | None, index: int) -> yaml.Node | None:
        mark = self.peek_event().start_mark
        if self.check_event(yaml.AliasEvent):
            raise yaml.MarkedYAMLError(
                problem="不支援用 * 引用錨點，請把內容直接寫出來", problem_mark=mark
            )
        self.depth += 1
        self.nodes += 1
        if self.depth > IMPORT_MAX_DEPTH:
            raise yaml.MarkedYAMLError(problem="巢狀層數太多", problem_mark=mark)
        if self.nodes > IMPORT_MAX_NODES:
            raise yaml.MarkedYAMLError(problem="項目數量太多，請分成幾份匯入", problem_mark=mark)
        node = super().compose_node(parent, index)
        self.depth -= 1
        return node


def _short(value: object) -> object:
    """A value quoted back in an error: scalars kept, text clipped and safe to encode."""
    if value is None or isinstance(value, (int, float)):
        return value
    text = str(value)[: IMPORT_MAX_TEXT + 1].encode("utf-8", "replace").decode("utf-8")
    return text if len(text) <= IMPORT_MAX_TEXT else text[:IMPORT_MAX_TEXT] + "…"


def _parse_script(raw: bytes) -> ScriptDocument:
    try:
        value = yaml.load(raw, Loader=_ImportLoader)
    except yaml.YAMLError as exc:
        mark = getattr(exc, "problem_mark", None)
        location = f"第 {mark.line + 1} 行、第 {mark.column + 1} 欄：" if mark is not None else ""
        problem = _short(getattr(exc, "problem", None) or "語法格式不符")
        raise DomainError(f"YAML 格式錯誤：{location}{problem}", 422) from exc
    except Exception as exc:
        # PyYAML lets plain Python errors out of a value it cannot build (e.g. an impossible date).
        raise DomainError("YAML 格式錯誤：有無法讀取的值", 422) from exc

    try:
        return ScriptDocument.model_validate(value)
    except ValidationError as exc:
        detail = []
        for item in exc.errors(include_url=False, include_input=False)[:IMPORT_MAX_ERRORS]:
            entry: dict[str, object] = {
                "type": item["type"],
                "loc": [_short(part) for part in item["loc"]],
                "msg": _short(item["msg"]),
            }
            if "ctx" in item:
                entry["ctx"] = {key: _short(current) for key, current in item["ctx"].items()}
            detail.append(entry)
        raise HTTPException(status_code=422, detail=detail) from exc


def _require_script_writer(request: Request) -> None:
    with transaction() as db:
        account(db, request, True)


def _import_document(raw: bytes, request: Request) -> object:
    return create_script(ScriptSave(document=_parse_script(raw)), request)


@router.post("/scripts/import", response_model=ScriptView)
async def import_script(request: Request):
    # The same checks as create_script, before the body is read.
    await run_in_threadpool(_require_script_writer, request)
    raw = bytearray()
    async for chunk in request.stream():
        raw += chunk
        if len(raw) > IMPORT_MAX_BYTES:
            raise DomainError("YAML 內容最多 256 KB。", 413)
    if not raw.strip():
        raise DomainError("請貼上 YAML 內容。", 422)
    return await run_in_threadpool(_import_document, bytes(raw), request)


@router.get("/scripts/{script_id}/yaml", response_model=str, response_class=YamlResponse)
def export_yaml(script_id: str, request: Request):
    with transaction() as db:
        a, _ = account(db, request)
        s = db.get(Script, script_id)
        if s is None or s.owner_id != a.id:
            raise DomainError("SCRIPT_OWNER_REQUIRED", 403)
        return YamlResponse(yaml.safe_dump(s.document, allow_unicode=True, sort_keys=False))
