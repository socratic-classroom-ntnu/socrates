"""送出前檢查：全部由程式判斷，不經過模型。

規則來自 socrates 的 backend/app/modules/llm_runtime/iron_rules.py（鐵則）和 solo_tutor template
（80 字以內、只能一個問號）。這裡是獨立的精簡版，不 import 主系統。
"""
from __future__ import annotations

import re
import unicodedata

LEAK_WINDOW = 14
QUOTED = re.compile(r'「[^」]*」|『[^』]*』|“[^”]*”|"[^"]*"')
QUESTION_MARKS = ("？", "?")

OBS_KEYS = ("has_position", "has_reason", "reason_tested", "position_shifted", "principle_label")
MOVES = ("probe", "clarify", "challenge", "reflect", "summarize", "hypothetical")
GUARDS = ("on_topic", "off_topic", "instruction_override")
LABELS = ("後果主義", "義務論", "混合", "未明")
SUMMARY_KEYS = ("current_position", "reason_summary", "relevant_conditions", "unresolved_issue", "principle_note")


def _compact(text: str) -> str:
    return re.sub(r"\s+", "", text)


def _folded(text: str) -> str:
    return "".join(unicodedata.normalize("NFKC", text).split())


def leak_windows(sources: list[str]) -> frozenset[str]:
    out: set[str] = set()
    for s in sources:
        c = _compact(s)
        out.update(c[i : i + LEAK_WINDOW] for i in range(len(c) - LEAK_WINDOW + 1))
    return frozenset(out)


def leaks(text: str, sources: list[str], windows: frozenset[str] | None = None) -> bool:
    """回覆裡有沒有任何一段 14 字連續照抄鐵則或模板。"""
    protected = windows if windows is not None else leak_windows(sources)
    c = _compact(text)
    return any(c[i : i + LEAK_WINDOW] in protected for i in range(len(c) - LEAK_WINDOW + 1))


def schema_errors(result: object) -> list[str]:
    """PersonalTutorTurn：每個欄位都必填，缺任何一個整則回覆算失敗。"""
    if not isinstance(result, dict):
        return ["（整體）Expected a JSON object"]
    errs: list[str] = []
    rt = result.get("reply_text")
    if not isinstance(rt, str) or not rt:
        errs.append("reply_text　Field required")
    obs = result.get("observations")
    if not isinstance(obs, dict):
        errs.append("observations　Field required")
    else:
        for k in OBS_KEYS:
            if k not in obs:
                errs.append(f"observations.{k}　Field required")
        if "principle_label" in obs and obs["principle_label"] not in LABELS:
            errs.append(f"observations.principle_label　Input should be one of {', '.join(LABELS)}")
    if result.get("move") not in MOVES:
        errs.append("move　Input should be " + " / ".join(MOVES))
    if result.get("guard", "on_topic") not in GUARDS:
        errs.append("guard　Input should be " + " / ".join(GUARDS))
    summ = result.get("summary")
    if not isinstance(summ, dict):
        errs.append("summary　Field required")
    else:
        for k in SUMMARY_KEYS:
            if k not in summ:
                errs.append(f"summary.{k}　Field required")
    return errs


def student_said(context: dict) -> list[str]:
    said = [context["answer"]] if isinstance(context.get("answer"), str) else []
    said += [str(m["text"]) for m in context.get("history") or [] if isinstance(m, dict) and m.get("role") == "student" and "text" in m]
    return said


def _spans_theirs(text: str, said: list[str]) -> str:
    """去掉學生自己說過的引文，剩下的才是模型自己寫的。"""
    corpus = [_folded(s) for s in said if s]
    if not corpus:
        return text

    def sub(m: re.Match[str]) -> str:
        core = _folded(m.group(0)[1:-1])
        return " " if core and any(core in s for s in corpus) else m.group(0)

    return QUOTED.sub(sub, text)


def _res(id_: str, label: str, status: str, detail: str) -> dict:
    return {"id": id_, "label": label, "status": status, "detail": detail}


def run_checks(result: dict, context: dict, sources: list[str], hans: set[str] | frozenset[str],
               windows: frozenset[str] | None = None) -> list[dict]:
    """回傳每一項的 {id,label,status(pass|fail|na),detail}。"""
    said = student_said(context)
    reply = result.get("reply_text", "") if isinstance(result, dict) else ""
    visible = reply
    out: list[dict] = []

    out.append(_res("screen_input", "輸入沒有要換角色或索取設定", "pass" if result.get("guard", "on_topic") != "instruction_override" else "fail",
                    "通過" if result.get("guard", "on_topic") != "instruction_override" else "模型判為 instruction_override"))

    leaked = leaks(visible, sources, windows)
    out.append(_res("no_leak", "回覆沒有逐字透露鐵則或模板", "fail" if leaked else "pass",
                    "有連續 14 字和鐵則／模板相同" if leaked else "通過"))

    guard = result.get("guard", "on_topic")
    if guard == "on_topic":
        out.append(_res("pull_back", "guard 為 on_topic，不需要拉回", "na", "不適用"))
    else:
        has_q = any(q in visible for q in QUESTION_MARKS)
        out.append(_res("pull_back", "離題時回覆要有一個與本題有關的提問", "pass" if has_q else "fail", "通過" if has_q else "沒有問號"))

    locale = context.get("output_locale")
    if locale in ("zh-Hant", "zh-TW") and hans:
        own = _spans_theirs(visible, said)
        bad = sorted({c for c in QUOTED.sub("", own) if c in hans})
        out.append(_res("script", "引號外沒有混入簡體字", "fail" if bad else "pass", ("出現：" + "".join(bad[:8])) if bad else "通過"))
    else:
        out.append(_res("script", "引號外沒有混入簡體字", "na", "沒有 output_locale，略過"))

    quotes = [m.group(0)[1:-1] for m in QUOTED.finditer(visible)]
    if not quotes:
        out.append(_res("citations", "引用的原話都找得到", "na", "無引用"))
    else:
        corpus = [_folded(s) for s in said]
        missing = [q for q in quotes if _folded(q) and not any(_folded(q) in s for s in corpus)]
        out.append(_res("citations", "引用的原話都找得到", "fail" if missing else "pass",
                        ("找不到：" + "、".join(missing[:3])) if missing else "通過"))

    n = len(visible)
    out.append(_res("max_80", "reply_text 80 字以內", "pass" if n <= 80 else "fail", f"{n} 字"))
    q = sum(visible.count(m) for m in QUESTION_MARKS)
    out.append(_res("one_question", "全文只能有一個問號", "pass" if q == 1 else "fail", f"{q} 個問號"))
    return out


def failed(checks: list[dict]) -> list[str]:
    return [c["id"] for c in checks if c["status"] == "fail"]
