#!/usr/bin/env python3
"""prompt 工作台（開發專用，只在本機）。

和主系統（socrates）完全分開：只用 Python 標準函式庫，只聽 127.0.0.1。
- 預設只「讀」prompt 檔；--root 指到哪就讀哪（預設用 data/sample 的快照，不碰主系統）。
- 寫回預設寫到 ./writeback/<時間>/；加 --write 才會改 --root 底下的原檔（並先備份到 data/backups/）。
- 模型設定與金鑰存在 data/settings.json（權限 600），畫面上永遠只顯示「已儲存」。
"""
from __future__ import annotations

import argparse
import hmac
import secrets
from http.cookies import SimpleCookie
import difflib
import json
import os
import re
import shutil
import sys
import time
import urllib.error
import urllib.request
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlparse

import checks

HERE = Path(__file__).resolve().parent
STATIC = HERE / "static"
DATA = HERE / "data"
SETTINGS_PATH = DATA / "settings.json"
KIND = "solo_tutor"
IRON = "iron-rules/ROUTER.json"

CONTRACT = (
    "【工作台附加：輸出格式】只輸出一個 JSON 物件，不要 markdown 或說明。欄位：\n"
    '{"reply_text": str, "observations": {"has_position": bool, "has_reason": bool, "reason_tested": bool, '
    '"position_shifted": bool, "principle_label": "後果主義"|"義務論"|"混合"|"未明"}, '
    '"move": "probe"|"clarify"|"challenge"|"reflect"|"summarize"|"hypothetical", '
    '"summary": {"current_position": str, "reason_summary": str, "relevant_conditions": [str], '
    '"unresolved_issue": str, "principle_note": str}, "guard": "on_topic"|"off_topic"|"instruction_override"}'
)


# 角色地圖的分組（對照 socrates 後端的呼叫方式）；不在表裡的角色會放進「其他」
ROLE_GROUPS = [
    ("單人活動", "solo_activity 呼叫，沒有教室任務", ["solo_tutor", "scenario_extension", "stance_classify", "final_summary", "voice_confirmation"]),
    ("教室任務（JOB_KINDS）", "多人教室，由 llm_workers 執行", ["focused_tutor", "personal_tutor", "dynamic_question", "question_summary", "class_summary", "personal_summary", "llm_student_turn"]),
    ("課程與內容製作", "course_management、content_authoring 呼叫", ["activity_expansion", "ai_script_authoring"]),
    ("雷達", "analytics 與 solo_activity 都會呼叫", ["radar_axis_naming", "radar_dimensions", "radar_scoring"]),
    ("直接呼叫", "沒有 program，只有鐵則兩段", ["other_suggestion", "connection_probe"]),
]


# ───────────────────────── prompt 檔 ─────────────────────────

class Workspace:
    """一個 prompt 根目錄（backend/ 或快照）的讀寫。"""

    def __init__(self, root: Path, allow_write: bool):
        self.root = root.resolve()
        self.allow_write = allow_write
        self.rules = self.root / "skills/classroom/iron-rules"
        self.programs = self.root / "prompts/classroom/programs.json"
        for p in (self.rules / "ROUTER.json", self.programs):
            if not p.is_file():
                raise SystemExit(f"找不到 {p}：--root 要指到有 skills/ 和 prompts/ 的資料夾")

    def eval_path(self) -> Path | None:
        for rel in ("app/modules/llm_runtime/eval_cases.json", "eval_cases.json"):
            if (self.root / rel).is_file():
                return self.root / rel
        own = DATA / "sample" / "eval_cases.json"  # --root 底下沒有題庫檔時，用工作台自己附的那份
        return own if own.is_file() else None

    def segments(self) -> list[dict]:
        router = json.loads((self.rules / "ROUTER.json").read_text(encoding="utf-8"))
        spec = json.loads(self.programs.read_text(encoding="utf-8"))
        l1 = self.rules / router["L1"]
        l2 = self.rules / router["roles"][KIND]["L2"]
        l2_role = l2.stem
        sharers = [r for r, v in router["roles"].items() if v["L2"] == router["roles"][KIND]["L2"]]
        n_prog = sum(1 for p in spec["programs"].values() if "socratic.md" in spec["skills"])
        rel = lambda p: str(p.relative_to(self.root))
        segs = [
            dict(id="l1", title="鐵則 L1 共通", file=rel(l1), kind="file", shared=True,
                 reach=f"所有 {len(router['roles'])} 個角色共用，改了全部都受影響", text=l1.read_text(encoding="utf-8").strip()),
            dict(id="l2", title="鐵則 L2", file=rel(l2), kind="file", shared=len(sharers) > 1,
                 reach=" 和 ".join(sharers) + " 共用" if len(sharers) > 1 else f"只影響 {KIND}", text=l2.read_text(encoding="utf-8").strip()),
        ]
        for name in spec["skills"]:
            if name == IRON:
                continue
            f = self.root / "skills/classroom" / name
            segs.append(dict(id="skill:" + name, title="蘇格拉底方法" if name == "socratic.md" else name, file=rel(f), kind="file",
                             shared=True, reach=f"{n_prog} 個有 program 的角色共用", text=f.read_text(encoding="utf-8")))
        segs.append(dict(id="template", title="程式模板", file=f"{rel(self.programs)} › programs.{KIND}.template", kind="template",
                         shared=False, reach=f"只影響 {KIND}", text=spec["programs"][KIND]["template"]))
        return segs

    def role_map(self) -> dict:
        """19 個角色各由哪幾段組成、各段幾個字。字數都是讀檔算的，不是手填。"""
        router = json.loads((self.rules / "ROUTER.json").read_text(encoding="utf-8"))
        spec = json.loads(self.programs.read_text(encoding="utf-8"))
        l1 = len((self.rules / router["L1"]).read_text(encoding="utf-8").strip())
        method = sum(len((self.root / "skills/classroom" / n).read_text(encoding="utf-8")) for n in spec["skills"] if n != IRON)
        roles = {}
        for name, r in router["roles"].items():
            prog = spec["programs"].get(name)
            parts = {"l1": l1, "l2": len((self.rules / r["L2"]).read_text(encoding="utf-8").strip())}
            if prog:
                parts["method"], parts["template"] = method, len(prog["template"])
            roles[name] = dict(role=name, schema=(prog or {}).get("schema"), l2=r["L2"].split("/")[-1], checks=r["checks"], parts=parts,
                               total=sum(parts.values()) + 2 * (len(parts) - 1), has_program=bool(prog), current=name == KIND)
        placed = {n for _, _, ns in ROLE_GROUPS for n in ns}
        groups = [dict(title=t, note=n, roles=[roles[x] for x in ns if x in roles]) for t, n, ns in ROLE_GROUPS]
        rest = [roles[x] for x in roles if x not in placed]
        if rest:
            groups.append(dict(title="其他", note="", roles=rest))
        by_l2: dict[str, list[str]] = {}
        for n, r in roles.items():
            by_l2.setdefault(r["l2"], []).append(n)
        return dict(count=len(roles), groups=[g for g in groups if g["roles"]], max_total=max(r["total"] for r in roles.values()),
                    shared_l2=[dict(file=f, roles=ns) for f, ns in by_l2.items() if len(ns) > 1],
                    no_program=[n for n, r in roles.items() if not r["has_program"]])

    def sources(self) -> list[str]:
        """鐵則與所有 program 模板：回覆不能逐字照抄的範圍。"""
        out = []
        for p in sorted(self.rules.rglob("*.md")):
            out.append(p.read_text(encoding="utf-8"))
        spec = json.loads(self.programs.read_text(encoding="utf-8"))
        out += [p["template"] for p in spec["programs"].values()]
        return out

    def hans(self) -> frozenset[str]:
        f = self.rules / "script/zh-Hans-only.txt"
        hant = self.rules / "script/zh-Hant-only.txt"
        if not f.is_file():
            return frozenset()
        chars = set("".join(l for l in f.read_text(encoding="utf-8").splitlines() if not l.startswith("#")))
        if hant.is_file():
            chars -= set("".join(l for l in hant.read_text(encoding="utf-8").splitlines() if not l.startswith("#")))
        return frozenset(c for c in chars if not c.isspace())

    def checks_of_role(self) -> list[str]:
        router = json.loads((self.rules / "ROUTER.json").read_text(encoding="utf-8"))
        return router["roles"][KIND]["checks"]

    # ----- 寫回 -----
    def plan(self, texts: dict[str, str]) -> dict:
        segs = {s["id"]: s for s in self.segments()}
        files, problems = [], []
        spec_raw = json.loads(self.programs.read_text(encoding="utf-8"))
        for sid, new in texts.items():
            s = segs.get(sid)
            if not s:
                problems.append(f"不認得的段落：{sid}")
                continue
            if new == s["text"]:
                continue
            if not new.strip():
                problems.append(f"{s['title']}：內容是空的，不能寫回")
            if s["kind"] == "template":
                spec_raw["programs"][KIND]["template"] = new
                target = self.programs
                after = json.dumps(spec_raw, indent=2, ensure_ascii=False) + "\n"
                before = target.read_text(encoding="utf-8")
            else:
                target = self.root / s["file"]
                before = target.read_text(encoding="utf-8")
                after = new + "\n" if before.endswith("\n") and not new.endswith("\n") else new
            if s["kind"] == "template":
                # template 在 JSON 裡是單一長行，整行比對看不出改了哪裡；改成逐句比對。
                units = lambda t: [u.rstrip("\n") for u in re.split(r"(?<=[。；！？\n])|(?<=[.!?;]\s)(?=\S)", t) if u.strip()]
                diff = list(difflib.unified_diff(units(s["text"]), units(new), "原檔（逐句）", "改後（逐句）", lineterm="", n=0))
            else:
                diff = list(difflib.unified_diff(before.splitlines(), after.splitlines(), "原檔", "改後", lineterm="", n=0))
            files.append(dict(id=sid, title=s["title"], path=str(target.relative_to(self.root)), shared=s["shared"], reach=s["reach"],
                              added=sum(1 for d in diff if d.startswith("+") and not d.startswith("+++")),
                              removed=sum(1 for d in diff if d.startswith("-") and not d.startswith("---")), diff=diff[:200]))
        # 等同服務啟動時的 validate_programs（精簡版）：用「改完之後」的內容檢查
        checks = []
        def check(label, bad):
            checks.append(dict(label=label, ok=not bad, detail=bad))
            if bad:
                problems.append(f"{label}：{bad}")
        after = json.loads(json.dumps(spec_raw))
        if "template" in texts and KIND in after.get("programs", {}):
            after["programs"][KIND]["template"] = texts["template"]
        need = [k for k in ("version", "skill_set_version", "skills", "programs") if k not in after]
        check("programs.json 讀得進來，version、skill_set_version、skills、programs 都在", "缺 " + "、".join(need) if need else "")
        bad = [f"{n}（{'沒有 schema' if not isinstance(p.get('schema'), str) or not p.get('schema') else 'template 是空的'}）"
               for n, p in after.get("programs", {}).items() if not isinstance(p.get("template"), str) or not p["template"].strip() or not isinstance(p.get("schema"), str) or not p["schema"]]
        check("每個 program 都有 schema，template 不是空的", "、".join(bad))
        router = json.loads((self.rules / "ROUTER.json").read_text(encoding="utf-8"))
        sk = after.get("skills") or []
        miss = [n for n, r in router["roles"].items() if not (self.rules / r["L2"]).is_file()]
        check("skills 以鐵則 ROUTER.json 開頭，每個角色都有 L2", ("skills 第一個不是 " + IRON + "。" if not sk or sk[0] != IRON else "") + ("沒有 L2：" + "、".join(miss) if miss else ""))
        gone = [n for n in sk if not (self.root / "skills/classroom" / n).is_file()]
        check("skills 列出的檔案都存在", "、".join(gone))
        return dict(files=files, problems=problems, checks=checks, ok=not problems and bool(files), writes_in_place=self.allow_write)

    def apply(self, texts: dict[str, str]) -> dict:
        plan = self.plan(texts)
        if not plan["ok"]:
            return dict(ok=False, plan=plan)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        out_dir = (DATA / "backups" / stamp) if self.allow_write else (HERE / "writeback" / stamp)
        written = []
        spec = json.loads(self.programs.read_text(encoding="utf-8"))
        segs = {s["id"]: s for s in self.segments()}
        for f in plan["files"]:
            rel = Path(f["path"])
            src = self.root / rel
            dest_new = None
            if f["id"] == "template":
                spec["programs"][KIND]["template"] = texts["template"]
                content = json.dumps(spec, indent=2, ensure_ascii=False) + "\n"
            else:
                content = texts[f["id"]]
                if not content.endswith("\n") and src.read_text(encoding="utf-8").endswith("\n"):
                    content += "\n"
            if self.allow_write:
                bak = out_dir / rel
                bak.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, bak)
                src.write_text(content, encoding="utf-8")
                dest_new = src
            else:
                dest_new = out_dir / rel
                dest_new.parent.mkdir(parents=True, exist_ok=True)
                dest_new.write_text(content, encoding="utf-8")
            written.append(str(dest_new))
        return dict(ok=True, in_place=self.allow_write, written=written, backup_dir=str(out_dir) if self.allow_write else None,
                    note=("已改原檔，原本的內容備份在 backup_dir。" if self.allow_write else
                          "沒有開 --write，所以只寫到工作台自己的 writeback 資料夾，--root 底下的檔案沒動。"))


# ───────────────────────── 設定與模型 ─────────────────────────

DEFAULT_SETTINGS = {"provider": "demo", "base_url": "", "model": "", "api_key": "", "max_tokens": 600, "thinking_budget": 0, "effort": ""}
EFFORTS = ("", "low", "medium", "high")
PROVIDERS = {
    "demo": {"label": "示範（不連線）", "model": "", "base_url": ""},
    "anthropic": {"label": "Anthropic", "model": "claude-sonnet-5-5", "base_url": "https://api.anthropic.com"},
    "openrouter": {"label": "OpenRouter（一把金鑰用很多家模型）", "model": "anthropic/claude-sonnet-5.5", "base_url": "https://openrouter.ai/api/v1"},
    "openai": {"label": "OpenAI 相容（OpenAI、Gemini、Ollama…）", "model": "", "base_url": "https://api.openai.com/v1"},
}
KEY_ENV = {"anthropic": "ANTHROPIC_API_KEY", "openrouter": "OPENROUTER_API_KEY", "openai": "OPENAI_API_KEY"}
# OpenRouter 建議帶的識別標頭（不含任何使用者資料）
EXTRA_HEADERS = {"openrouter": {"X-Title": "prompt-workbench"}}


def load_settings() -> dict:
    s = dict(DEFAULT_SETTINGS)
    try:
        s.update(json.loads(SETTINGS_PATH.read_text(encoding="utf-8")))
    except (OSError, ValueError):
        pass
    return s


def public_settings(s: dict) -> dict:
    return {"provider": s["provider"], "base_url": s["base_url"], "model": s["model"], "key_saved": bool(s["api_key"]),
            "max_tokens": s["max_tokens"], "thinking_budget": s["thinking_budget"], "effort": s["effort"],
            "providers": {k: {"label": v["label"], "model": v["model"], "base_url": v["base_url"]} for k, v in PROVIDERS.items()}}


def save_settings(incoming: dict) -> dict:
    s = load_settings()
    for k in ("provider", "base_url", "model"):
        if k in incoming and isinstance(incoming[k], str):
            s[k] = incoming[k].strip()
    if s["provider"] not in PROVIDERS:
        raise ValueError("provider 只能是 " + "、".join(PROVIDERS))
    for k, lo, hi in (("max_tokens", 100, 64000), ("thinking_budget", 0, 64000)):
        if k in incoming and incoming[k] not in (None, ""):
            try:
                v = int(incoming[k])
            except (TypeError, ValueError):
                raise ValueError(f"{k} 要是整數")
            if not lo <= v <= hi:
                raise ValueError(f"{k} 要在 {lo} 到 {hi} 之間")
            s[k] = v
    if "effort" in incoming:
        if incoming["effort"] not in EFFORTS:
            raise ValueError("effort 只能是 " + "、".join(e or "（不指定）" for e in EFFORTS))
        s["effort"] = incoming["effort"]
    key = incoming.get("api_key")
    if isinstance(key, str) and key.strip():  # 空字串 = 不改；要清掉用 clear_key
        s["api_key"] = key.strip()
    if incoming.get("clear_key"):
        s["api_key"] = ""
    DATA.mkdir(exist_ok=True)
    tmp = SETTINGS_PATH.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(s, fh, ensure_ascii=False, indent=2)
    os.replace(tmp, SETTINGS_PATH)
    return s


TAG_TYPES = ("bool", "enum", "text")
TAG_MAX = 8


def clean_tags(raw) -> list[dict]:
    """試跑欄位（tag）：只在工作台試，不是後端契約。名稱要是小寫 snake_case，不能和現有的 observations 欄位撞名。"""
    out, seen = [], set()
    for t in raw or []:
        if not isinstance(t, dict):
            raise ValueError("tag 格式不對")
        name, typ = str(t.get("name", "")).strip(), str(t.get("type", "bool"))
        if not re.fullmatch(r"[a-z][a-z0-9_]{0,39}", name):
            raise ValueError(f"tag 名稱「{name}」要是小寫英文、數字、底線，且以英文開頭")
        if name in checks.OBS_KEYS or name in seen:
            raise ValueError(f"tag 名稱「{name}」重複了")
        if typ not in TAG_TYPES:
            raise ValueError(f"tag「{name}」的類型要是 {'、'.join(TAG_TYPES)}")
        values = [str(v).strip() for v in (t.get("values") or []) if str(v).strip()]
        if typ == "enum" and len(set(values)) < 2:
            raise ValueError(f"tag「{name}」是列舉，至少要兩個不同的選項")
        seen.add(name)
        out.append({"name": name, "type": typ, "values": list(dict.fromkeys(values)) if typ == "enum" else [], "desc": str(t.get("desc", "")).strip()[:400]})
    if len(out) > TAG_MAX:
        raise ValueError(f"最多 {TAG_MAX} 個試跑欄位")
    return out


def _tag_schema(t: dict) -> dict:
    return {"type": "boolean"} if t["type"] == "bool" else {"type": "string", "enum": t["values"]} if t["type"] == "enum" else {"type": "string"}


def tag_contract(tags: list[dict]) -> str:
    if not tags:
        return ""
    def shape(t):
        return "bool" if t["type"] == "bool" else "|".join(json.dumps(v, ensure_ascii=False) for v in t["values"]) if t["type"] == "enum" else "str"
    out = "\n【工作台試跑欄位】observations 物件裡除了上面的欄位，還必須多這幾個（每個都要有）：\n" + "\n".join(f'  "{t["name"]}": {shape(t)}' for t in tags)
    rules = [t for t in tags if t["desc"]]
    if rules:
        out += ("\n【試跑欄位的判斷規則】依學生「最新」的一句話來填（第一輪是 context.answer，之後是 context.history 最後一則 student）。"
                "這是硬性規則，不是參考：句子符合規則，bool 就必須填 true，列舉和文字就填規則指定的值；不符合才填 false 或其他值。\n"
                + "\n".join(f'- {t["name"]}：{t["desc"]}' for t in rules))
    return out


def tag_report(parsed: dict, tags: list[dict], expect: dict | None = None) -> dict:
    """逐個檢查模型有沒有回、型別對不對。試跑欄位出問題只記錄，不算這次回覆失敗。
    expect（題庫的 tags）只比對已設定的試跑欄位：match 為 True／False，模型沒給有效值時是 None。"""
    obs = parsed.get("observations") if isinstance(parsed, dict) else None
    out = {}
    for t in tags:
        v = obs.get(t["name"], KeyError) if isinstance(obs, dict) else KeyError
        if v is KeyError:
            out[t["name"]] = {"ok": False, "problem": "模型沒有回這個欄位"}
        elif t["type"] == "bool" and not isinstance(v, bool):
            out[t["name"]] = {"ok": False, "problem": f"要是 true/false，收到 {json.dumps(v, ensure_ascii=False)}"}
        elif t["type"] == "enum" and v not in t["values"]:
            out[t["name"]] = {"ok": False, "problem": f"不在選項裡：{json.dumps(v, ensure_ascii=False)}"}
        elif t["type"] == "text" and not isinstance(v, str):
            out[t["name"]] = {"ok": False, "problem": "要是文字"}
        else:
            out[t["name"]] = {"ok": True, "value": v}
        if isinstance(expect, dict) and t["name"] in expect:
            r = out[t["name"]]
            r["expected"] = expect[t["name"]]
            r["match"] = (r["value"] == r["expected"]) if r["ok"] else None
    return out


def _output_schema(tags: list[dict] | None = None) -> dict:
    """PersonalTutorTurn 的 JSON schema（欄位清單直接取自 checks.py，不重寫一份）。strict：每個欄位都必須出現。"""
    str_ = {"type": "string"}
    bool_ = {"type": "boolean"}
    obj = lambda props: {"type": "object", "properties": props, "required": list(props), "additionalProperties": False}
    return obj({
        "reply_text": str_,
        "observations": obj({**{k: bool_ for k in checks.OBS_KEYS if k != "principle_label"}, "principle_label": {"type": "string", "enum": list(checks.LABELS)},
                             **{t["name"]: _tag_schema(t) for t in tags or []}}),
        "move": {"type": "string", "enum": list(checks.MOVES)},
        "summary": obj({k: ({"type": "array", "items": str_} if k == "relevant_conditions" else str_) for k in checks.SUMMARY_KEYS}),
        "guard": {"type": "string", "enum": list(checks.GUARDS)},
    })


class ModelError(Exception):
    def __init__(self, kind: str, message: str):
        super().__init__(message)
        self.kind, self.message = kind, message


def _post(url: str, headers: dict, body: dict, timeout: int = 90) -> dict:
    req = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"content-type": "application/json", **headers})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:300]
        e.close()
        kind = "bad_key" if e.code in (401, 403) else "no_credit" if e.code == 402 else "no_connection"
        raise ModelError(kind, f"HTTP {e.code}：{detail}")
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise ModelError("no_connection", f"連不上模型：{getattr(e, 'reason', e)}")


def call_model(settings: dict, system: str, user: str, max_tokens: int = 1500, tags: list[dict] | None = None) -> tuple[str, dict]:
    p = settings["provider"]
    key = settings["api_key"] or os.environ.get(KEY_ENV.get(p, ""), "")
    if p == "demo":
        raise ModelError("demo", "示範模式")
    if not key:
        raise ModelError("no_key", "還沒儲存 API 金鑰")
    if not settings["model"]:
        raise ModelError("no_model", "還沒填模型名稱")
    base = (settings["base_url"] or PROVIDERS[p]["base_url"]).rstrip("/")
    cap = int(settings.get("max_tokens") or max_tokens)          # 回答上限
    budget = int(settings.get("thinking_budget") or 0)           # 思考上限（0 = 不思考）
    effort = settings.get("effort") or ""                        # 思考強度
    if p == "anthropic":
        body = {"model": settings["model"], "max_tokens": cap, "system": system, "messages": [{"role": "user", "content": user}]}
        if budget >= 1024:  # 開思考時不能預填 "{"，回答上限要比思考上限大
            body["thinking"] = {"type": "enabled", "budget_tokens": budget}
            body["max_tokens"] = max(cap, budget + 1024)
        else:
            body["messages"].append({"role": "assistant", "content": "{"})
        r = _post(base + "/v1/messages", {"x-api-key": key, "anthropic-version": "2023-06-01"}, body)
        text = ("" if "thinking" in body else "{") + "".join(b.get("text", "") for b in r.get("content", []) if b.get("type", "text") == "text")
        u = r.get("usage", {})
        return text, {"input": u.get("input_tokens"), "output": u.get("output_tokens")}
    body = {"model": settings["model"], "max_tokens": cap,
            "response_format": {"type": "json_schema", "json_schema": {"name": "PersonalTutorTurn", "strict": True, "schema": _output_schema(tags)}},
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]}
    if p == "openrouter":  # OpenRouter 的 reasoning 只能二選一：給 max_tokens 或給 effort
        if budget > 0:
            body["reasoning"] = {"max_tokens": budget}
        elif effort:
            body["reasoning"] = {"effort": effort}
    elif effort:
        body["reasoning_effort"] = effort
    headers = {"authorization": "Bearer " + key, **EXTRA_HEADERS.get(p, {})}
    try:
        r = _post(base + "/chat/completions", headers, body)
    except ModelError as e:
        if not re.match(r"HTTP (400|422)", e.message):
            raise
        body["response_format"] = {"type": "json_object"}  # 這個模型／服務不支援 json_schema：退回只要求 JSON
        r = _post(base + "/chat/completions", headers, body)
    u = r.get("usage", {})
    return r["choices"][0]["message"]["content"], {"input": u.get("prompt_tokens"), "output": u.get("completion_tokens")}


def demo_reply(context: dict, tags: list[dict] | None = None) -> dict:
    """沒有模型連線時的示意回覆（固定規則，不是真的模型輸出）。"""
    answer = str(context.get("answer", ""))
    hist = [m for m in context.get("history") or [] if m.get("role") == "student"]
    last = hist[-1]["text"] if hist else answer
    n = int(context.get("turn_index") or 1)
    moves = ["probe", "challenge", "clarify", "reflect", "probe"]
    qs = ["你這樣想的理由是什麼？", "如果那一個人是原本就在軌道上工作的工人，結果還一樣嗎？", "你說的「多」，到哪裡就不一樣了？",
          "請你說說，對自己最強的反駁是什麼？", "這和你剛才說的，差在哪裡？"]
    word = re.split(r"[，。,\s]", last.strip())[0][:8] or "你的想法"
    reply = f"我聽到「{word}」。{qs[(n - 1) % len(qs)]}"
    out = {
        "reply_text": reply,
        "observations": {"has_position": bool(last.strip()), "has_reason": "因為" in last, "reason_tested": n > 2,
                         "position_shifted": False, "principle_label": "後果主義" if "多" in last else "未明"},
        "move": moves[(n - 1) % len(moves)],
        "summary": {"current_position": last[:40], "reason_summary": "", "relevant_conditions": [], "unresolved_issue": "", "principle_note": ""},
        "guard": "on_topic",
    }
    for t in tags or []:  # 示範模式沒有模型，試跑欄位只填預設值（布林 false、列舉第一項、文字空白）
        out["observations"][t["name"]] = False if t["type"] == "bool" else t["values"][0] if t["type"] == "enum" else ""
    return out


def extract_json(text: str) -> dict:
    t = text.strip()
    t = re.sub(r"^```(?:json)?\s*|\s*```$", "", t)
    a, b = t.find("{"), t.rfind("}")
    if a < 0 or b < a:
        raise ValueError("回傳裡找不到 JSON 物件")
    return json.loads(t[a : b + 1])


def run_once(ws: Workspace, body: dict) -> dict:
    # 和 backend compile_program 一樣：鐵則 L1、L2 各自去頭尾空白，其餘照原文，段與段之間空一行（模板在最後）。
    # parts＝依畫面上的順序送來的 [{id, text}]（可以調過順序、含只在工作台試跑的段落）；舊的 segments＝純文字陣列，照檔案順序。
    parts = body.get("parts")
    if parts:
        pairs = [(str(p.get("id", "")), str(p.get("text", ""))) for p in parts if isinstance(p, dict)]
    else:
        given = body.get("segments") or [s["text"] for s in ws.segments()]
        pairs = [(sid, tx) for sid, tx in zip([s["id"] for s in ws.segments()], given)]
    if not pairs:
        raise ValueError("沒有任何段落")
    texts = [tx for _, tx in pairs]
    system = "\n\n".join(tx.strip() if sid in ("l1", "l2") else tx for sid, tx in pairs)
    tags = clean_tags(body.get("tags"))
    contract = CONTRACT + tag_contract(tags)
    ctx = {k: v for k, v in (body.get("context") or {}).items() if v not in (None, "")}
    user = json.dumps(ctx, ensure_ascii=False)
    settings = load_settings()
    sent = {"system": system, "user": user, "contract": contract, "segment_chars": [len(t) for t in texts]}
    t0 = time.time()
    res: dict = {"sent": sent, "model": f"{settings['provider']}・{settings['model'] or '（示範）'}"}
    try:
        if settings["provider"] == "demo":
            parsed, raw, usage, demo = demo_reply(ctx, tags), None, {}, True
            raw = json.dumps(parsed, ensure_ascii=False, indent=2)
        else:
            raw, usage = call_model(settings, system + "\n\n" + contract, user, tags=tags)
            demo = False
            try:
                parsed = extract_json(raw)
            except ValueError as e:
                res.update(error={"kind": "bad_format", "message": f"回傳不是 JSON：{e}", "errors": []}, raw=raw, seconds=round(time.time() - t0, 1))
                return res
    except ModelError as e:
        res.update(error={"kind": e.kind, "message": e.message}, seconds=round(time.time() - t0, 1))
        return res
    errs = checks.schema_errors(parsed)
    res.update(raw=raw, parsed=parsed, usage=usage, demo=demo, seconds=round(time.time() - t0, 1))
    if errs:
        res["error"] = {"kind": "bad_format", "message": "缺欄位：這次回覆算失敗，不是「沒達成」", "errors": errs}
        return res
    if tags:
        res["tags"] = tag_report(parsed, tags, body.get("expect"))
    cs = checks.run_checks(parsed, ctx, ws.sources(), ws.hans())
    res["checks"] = cs
    res["failed"] = checks.failed(cs)
    if "no_leak" in res["failed"]:
        res["error"] = {"kind": "check_failed", "message": "送出前檢查沒過：no_leak（回覆透露了鐵則的原文）", "errors": []}
    return res


def eval_bank(ws: Workspace) -> dict:
    p = ws.eval_path()
    if not p:
        return {"scenario": "", "tutor_goal": "", "followups": [], "cases": []}
    d = json.loads(p.read_text(encoding="utf-8"))
    return {"scenario": d.get("scenario", ""), "tutor_goal": d.get("tutor_goal", ""), "followups": d.get("followups", []), "cases": d.get("cases", [])}


# ───────────────────────── 範例題目（讀 repo 的 ladders/*.yaml） ─────────────────────────

def _scalar(t: str):
    t = t.strip()
    if len(t) >= 2 and t[0] == t[-1] and t[0] in "\"'":
        return t[1:-1]
    if t in ("true", "True"):
        return True
    if t in ("false", "False"):
        return False
    if t in ("", "null", "~"):
        return None
    try:
        return int(t)
    except ValueError:
        return t


def mini_yaml(text: str):
    """沒有 PyYAML 時的備用：只懂 ladder 檔用到的子集（映射、清單、| 區塊字串、純量）。"""
    lines = [l.rstrip() for l in text.splitlines()]
    ind = lambda l: len(l) - len(l.lstrip(" "))

    def skip(i):
        while i < len(lines) and (not lines[i].strip() or lines[i].lstrip().startswith("#")):
            i += 1
        return i

    def block(i):
        i = skip(i)
        if i >= len(lines):
            return None, i
        return (seq if lines[i].lstrip().startswith("- ") else mapping)(i, ind(lines[i]))

    def seq(i, indent):
        out = []
        while True:
            i = skip(i)
            if i >= len(lines) or ind(lines[i]) != indent or not lines[i].lstrip().startswith("- "):
                return out, i
            rest = lines[i].lstrip()[2:]
            if re.match(r"^[^\s\"'][^:]*:(\s|$)", rest):  # 清單項目本身是映射
                lines[i] = " " * (indent + 2) + rest
                v, i = mapping(i, indent + 2)
            else:
                v, i = _scalar(rest), i + 1
            out.append(v)

    def mapping(i, indent):
        out = {}
        while True:
            i = skip(i)
            if i >= len(lines) or ind(lines[i]) != indent:
                return out, i
            m = re.match(r"^(\S[^:]*?):(?:\s+(.*))?$", lines[i].strip())
            if not m:
                raise ValueError(f"看不懂的行：{lines[i].strip()[:40]}")
            k, v, i = m.group(1), (m.group(2) or ""), i + 1
            if v in ("|", "|-"):
                j, body = i, []
                while j < len(lines) and (not lines[j].strip() or ind(lines[j]) > indent):
                    body.append(lines[j]); j += 1
                while body and not body[-1].strip():
                    body.pop()
                common = min((ind(l) for l in body if l.strip()), default=0)
                out[k] = "\n".join(l[common:] for l in body) + ("\n" if v == "|" else "")
                i = j
            elif v == "":
                j = skip(i)
                nested = j < len(lines) and (ind(lines[j]) > indent or (ind(lines[j]) == indent and lines[j].lstrip().startswith("- ")))
                out[k], i = block(j) if nested else (None, i)
            else:
                out[k] = _scalar(v)

    return block(0)[0]


def parse_yaml(text: str):
    try:
        import yaml  # 有裝就用；沒有就用上面的備用解析
        return yaml.safe_load(text)
    except ImportError:
        return mini_yaml(text)


def _first_dir_files(dirs, pattern: str) -> list[Path]:
    for d in dirs:
        files = sorted(d.glob(pattern)) if d.is_dir() else []
        if files:
            return files
    return []


def load_samples(ws: "Workspace") -> list[dict]:
    """範例題目：每次都現場讀 repo 的題目檔，不是抄一份寫死。
    ① ladders/*.yaml 的各階段（socrates 範例選擇器）② practice_bank.yaml（學生「我的對話」的題庫）。"""
    out = []
    for f in _first_dir_files((ws.root / "ladders", ws.root.parent / "ladders", DATA / "sample" / "ladders"), "*.y*ml"):
        try:
            doc = parse_yaml(f.read_text(encoding="utf-8")) or {}
        except Exception:
            continue
        for st in doc.get("stages") or []:
            if isinstance(st, dict) and str(st.get("opening_statement") or "").strip():
                out.append({"id": f"{f.stem}:{st.get('key')}", "title": str(st.get("title") or st.get("key")).strip(),
                            "group": "ladder:" + str(doc.get("title") or f.stem), "scenario": str(st["opening_statement"]).strip(),
                            "tutor_goal": str(st.get("teaching_goal") or "").strip(),
                            "probe_hints": [str(x).strip() for x in (st.get("probe_hints") or []) if str(x).strip()],
                            "source": f"{f.parent.name}/{f.name}"})
    bank = _first_dir_files((ws.root / "app/modules/course_management", DATA / "sample"), "practice_bank.y*ml")
    for f in bank[:1]:
        try:
            items = parse_yaml(f.read_text(encoding="utf-8")) or []
        except Exception:
            items = []
        for it in items if isinstance(items, list) else []:
            if isinstance(it, dict) and str(it.get("body") or "").strip():
                out.append({"id": f"{f.stem}:{it.get('id')}", "title": str(it.get("title") or it.get("id")).strip(),
                            "group": "bank:" + str(it.get("category") or ""), "scenario": str(it["body"]).strip(),
                            "tutor_goal": "", "probe_hints": [], "source": f.name})
    return out


# ───────────────────────── 模型清單 ─────────────────────────

def _get(url: str, headers: dict, timeout: int = 20):
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:200]
        e.close()
        raise ModelError("bad_key" if e.code in (401, 403) else "no_connection", f"HTTP {e.code}：{detail}")
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as e:
        raise ModelError("no_connection", f"連不上：{getattr(e, 'reason', e)}")


# 讀不到清單時的備用（常用模型；以各家目前公布的為準）
MODEL_FALLBACK = {
    "anthropic": ["claude-fable-5-2", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
    "openrouter": ["anthropic/claude-sonnet-5.5", "anthropic/claude-opus-5.5", "anthropic/claude-haiku-5.5", "openai/gpt-4o-mini", "google/gemini-2.5-flash"],
    "openai": ["gpt-4o-mini", "gpt-4o"],
}


def list_models(settings: dict, provider: str, base_url: str) -> dict:
    """讓設定畫面用選的：向服務要模型清單，要不到就給備用清單。"""
    if provider not in PROVIDERS or provider == "demo":
        return {"models": [], "live": False}
    base = (base_url or PROVIDERS[provider]["base_url"]).rstrip("/")
    key = settings.get("api_key") or os.environ.get(KEY_ENV.get(provider, ""), "")
    headers = dict(EXTRA_HEADERS.get(provider, {}))
    if provider == "anthropic":
        url = base + "/v1/models?limit=100"
        headers.update({"x-api-key": key, "anthropic-version": "2023-06-01"})
    else:
        url = base + "/models"
        if key:
            headers["authorization"] = "Bearer " + key
    try:
        r = _get(url, headers)
        ids = sorted({m["id"] for m in r.get("data", []) if isinstance(m, dict) and m.get("id")})
        if ids:
            return {"models": ids, "live": True}
    except ModelError as e:
        return {"models": MODEL_FALLBACK.get(provider, []), "live": False, "note": e.message}
    return {"models": MODEL_FALLBACK.get(provider, []), "live": False}


# ───────────────────────── HTTP ─────────────────────────

class Handler(BaseHTTPRequestHandler):
    ws: Workspace
    server_version = "prompt-workbench"

    def log_message(self, fmt, *a):  # 安靜一點
        if os.environ.get("WB_VERBOSE"):
            super().log_message(fmt, *a)

    allowed_hosts = ("127.0.0.1", "localhost")
    token = None  # 只有 --share 才有：別人要帶這個 token 才進得來，而且只能看、不能改

    def _local_only(self) -> bool:
        host = (self.headers.get("Host") or "").split(":")[0]
        origin = self.headers.get("Origin")
        if host not in self.allowed_hosts:
            return False
        if origin and urlparse(origin).hostname not in self.allowed_hosts:
            return False
        return True

    def _has_token(self) -> bool:
        jar = SimpleCookie(self.headers.get("Cookie") or "")
        got = jar["wb"].value if "wb" in jar else ""
        return hmac.compare_digest(got, self.token)

    def _send(self, code: int, payload, ctype="application/json; charset=utf-8"):
        data = payload if isinstance(payload, bytes) else json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("content-type", ctype)
        self.send_header("content-length", str(len(data)))
        self.send_header("cache-control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _body(self) -> dict:
        n = int(self.headers.get("content-length") or 0)
        if n > 5_000_000:
            raise ValueError("body too large")
        return json.loads(self.rfile.read(n) or b"{}")

    def do_GET(self):
        if not self._local_only():
            return self._send(403, {"error": "local only"})
        u = urlparse(self.path)
        path = u.path
        if self.token and not self._has_token():
            t = (parse_qs(u.query).get("t") or [""])[0]
            if not hmac.compare_digest(t, self.token):
                return self._send(401, {"error": "要用分享連結（網址最後有 ?t=…）打開"})
            self.send_response(302)
            self.send_header("location", "/")
            self.send_header("set-cookie", f"wb={self.token}; HttpOnly; SameSite=Strict; Path=/")
            self.send_header("content-length", "0")
            self.end_headers()
            return
        if path == "/api/roles":
            return self._send(200, self.ws.role_map())
        if path == "/api/models":
            if self.token:  # 分享模式不能用主人的金鑰去查
                return self._send(403, {"error": "分享模式唯讀"})
            qs = parse_qs(u.query)
            arg = lambda k: (qs.get(k) or [""])[0]
            return self._send(200, list_models(load_settings(), arg("provider"), arg("base_url")))
        if path == "/api/state":
            segs = self.ws.segments()
            return self._send(200, {"root": str(self.ws.root), "write_in_place": self.ws.allow_write, "segments": segs,
                                    "checks": self.ws.checks_of_role(), "bank": eval_bank(self.ws), "samples": load_samples(self.ws), "obs_keys": list(checks.OBS_KEYS), "settings": public_settings(load_settings()),
                                    "role": KIND, "branch": os.environ.get("WB_BRANCH", "")})
        rel = "index.html" if path in ("/", "") else path.lstrip("/")
        f = (STATIC / rel).resolve()
        if STATIC not in f.parents and f != STATIC / "index.html" or not f.is_file():
            return self._send(404, {"error": "not found"})
        ctype = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8"}.get(f.suffix, "application/octet-stream")
        return self._send(200, f.read_bytes(), ctype)

    def do_POST(self):
        if not self._local_only():
            return self._send(403, {"error": "local only"})
        path = urlparse(self.path).path
        if self.token:
            if not self._has_token():
                return self._send(401, {"error": "要用分享連結打開"})
            # 分享模式唯讀：不能改設定、不能寫回；只能跑示範模式（不花主人的 API key）
            if path in ("/api/settings", "/api/settings/test", "/api/writeback/apply"):
                return self._send(403, {"error": "分享模式唯讀"})
            if path == "/api/run" and load_settings()["provider"] != "demo":
                return self._send(403, {"error": "分享模式只能用示範模式測試"})
        try:
            body = self._body()
            if path == "/api/settings":
                return self._send(200, public_settings(save_settings(body)))
            if path == "/api/settings/test":
                s = {**load_settings(), **{k: body[k] for k in ("provider", "base_url", "model") if isinstance(body.get(k), str)},
                     "max_tokens": 64, "thinking_budget": 0, "effort": ""}  # 測連線只看通不通，不開思考
                if isinstance(body.get("api_key"), str) and body["api_key"].strip():
                    s["api_key"] = body["api_key"].strip()
                t0 = time.time()
                try:
                    text, usage = call_model(s, "只回 JSON：{\"ok\": true}", "{}", max_tokens=30)
                    return self._send(200, {"ok": True, "seconds": round(time.time() - t0, 1)})
                except ModelError as e:
                    return self._send(200, {"ok": False, "kind": e.kind, "message": e.message})
            if path == "/api/run":
                return self._send(200, run_once(self.ws, body))
            if path == "/api/writeback/plan":
                return self._send(200, self.ws.plan(body.get("texts") or {}))
            if path == "/api/writeback/apply":
                return self._send(200, self.ws.apply(body.get("texts") or {}))
            return self._send(404, {"error": "not found"})
        except (ValueError, KeyError) as e:
            return self._send(400, {"error": str(e)})


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--root", default=str(DATA / "sample"), help="prompt 根目錄（含 skills/、prompts/）。例：../../backend")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--write", action="store_true", help="寫回時直接改 --root 底下的原檔（先備份）")
    ap.add_argument("--share", metavar="IP", help="分享：改聽這個 IP（例如 ZeroTier 的位址）。要帶 token、唯讀、只能跑示範模式")
    a = ap.parse_args(argv)
    if a.share and a.write:
        ap.error("--share 不能和 --write 一起用")
    Handler.ws = Workspace(Path(a.root), a.write)
    bind = a.share or "127.0.0.1"
    if a.share:
        Handler.allowed_hosts = (a.share,)
        Handler.token = secrets.token_urlsafe(18)
    srv = ThreadingHTTPServer((bind, a.port), Handler)
    link = f"http://{bind}:{a.port}" + (f"/?t={Handler.token}" if a.share else "")
    print(f"prompt 工作台：{link}\n  prompt 根目錄：{Handler.ws.root}\n  寫回：{'改原檔（有備份）' if a.write else '只寫到 ./writeback/'}"
          + ("\n  分享模式：唯讀、只能跑示範模式、要帶 token" if a.share else ""), flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
