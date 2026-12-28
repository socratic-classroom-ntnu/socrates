"""A student downloads their own conversation and summaries as one Markdown file.

Built from the student's own attempt view (service._attempt_view), so it holds exactly what their
dialogue page shows them: only the scenarios they reached, their own words and Socrates' replies,
the views they confirmed, and the final summary as they saw it. Never the tutor's flags, stance
ids or anything only the teacher reads. Only the attempt's own student may download it: anyone
else, the course's teacher included, finds no such attempt.
"""

from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy.orm import Session

from app.modules.course_management.repositories import Activity, Course
from app.modules.identity_access.repositories import Account
from app.modules.platform.errors import DomainError
from app.modules.solo_activity import practice_records
from app.modules.solo_activity.repositories import SoloAttempt
from app.modules.solo_activity.service import DEFAULT_LOCALE, _attempt_view

# The file's own words, in the student's language (frontend/src/i18n/locales/*/solo.ts).
LABELS: dict[str, dict[str, str]] = {
    "zh-Hant": {
        "original_name": "原名",
        "original_ai": "機器翻譯，原文",
        "original_edited": "翻譯，原文",
        "colon": "：",
        "titled": "{title}（{status}）",
        "downloaded": "下載時間",
        "scenario": "情境 {number}",
        "me": "我",
        "socrates": "蘇格拉底",
        "confirmed": "我確認的想法",
        "capped": "當時的整理（尚未釐清）",
        "position": "立場",
        "reason": "理由",
        "conditions": "條件",
        "final": "我的思路統整",
        "confirmed_status": "已確認",
        "unconfirmed_status": "未確認",
        "points": "統整",
        "trajectory": "思路",
        "shift": "轉變的原因",
        "final_position": "最後的主張",
        "style": "我判斷時常依據",
        "question": "還可以衍生的問題",
        "said": "我說過：「{quote}」",
        "feedback": "我說哪裡不太對：「{text}」",
        "after": "統整之後再聊聊",
        "change": "這個情境改了：{condition}（{before} → {after}）",
        "intuition": "換一個情境。先別急著想理由，你的第一個直覺是什麼？",
    },
    "zh-Hans": {
        "original_name": "原名",
        "original_ai": "机器翻译，原文",
        "original_edited": "翻译，原文",
        "colon": "：",
        "titled": "{title}（{status}）",
        "downloaded": "下载时间",
        "scenario": "情境 {number}",
        "me": "我",
        "socrates": "苏格拉底",
        "confirmed": "我确认的想法",
        "capped": "当时的整理（尚未厘清）",
        "position": "立场",
        "reason": "理由",
        "conditions": "条件",
        "final": "我的思路统整",
        "confirmed_status": "已确认",
        "unconfirmed_status": "未确认",
        "points": "统整",
        "trajectory": "思路",
        "shift": "转变的原因",
        "final_position": "最后的主张",
        "style": "我判断时常依据",
        "question": "还可以衍生的问题",
        "said": "我说过：“{quote}”",
        "feedback": "我说哪里不太对：“{text}”",
        "after": "统整之后再聊聊",
        "change": "这个情境改了：{condition}（{before} → {after}）",
        "intuition": "换一个情境。先别急着想理由，你的第一个直觉是什么？",
    },
    "en": {
        "original_name": "Original name",
        "original_ai": "Machine translation. Original",
        "original_edited": "Translation. Original",
        "colon": ": ",
        "titled": "{title} ({status})",
        "downloaded": "Downloaded",
        "scenario": "Scenario {number}",
        "me": "Me",
        "socrates": "Socrates",
        "confirmed": "The view I confirmed",
        "capped": "The summary at the time (not settled)",
        "position": "Position",
        "reason": "Reason",
        "conditions": "Conditions",
        "final": "My line of thought",
        "confirmed_status": "Confirmed",
        "unconfirmed_status": "Not confirmed",
        "points": "Summary",
        "trajectory": "Line of thought",
        "shift": "Why it changed",
        "final_position": "Final position",
        "style": "What I usually judge by",
        "question": "A question to take further",
        "said": "I said: “{quote}”",
        "feedback": "What I said was off: “{text}”",
        "after": "Talking on after the summary",
        "change": "What changed: {condition} ({before} → {after})",
        "intuition": "A new scenario. Do not reach for reasons yet: what is your first instinct?",
    },
    "es": {
        "original_name": "Nombre original",
        "original_ai": "Traducción automática. Original",
        "original_edited": "Traducción. Original",
        "colon": ": ",
        "titled": "{title} ({status})",
        "downloaded": "Descargado",
        "scenario": "Escenario {number}",
        "me": "Yo",
        "socrates": "Sócrates",
        "confirmed": "La postura que confirmé",
        "capped": "El resumen de ese momento (sin aclarar)",
        "position": "Postura",
        "reason": "Razón",
        "conditions": "Condiciones",
        "final": "Mi línea de pensamiento",
        "confirmed_status": "Confirmado",
        "unconfirmed_status": "Sin confirmar",
        "points": "Resumen",
        "trajectory": "Línea de pensamiento",
        "shift": "Por qué cambió",
        "final_position": "Postura final",
        "style": "En qué suelo basar mis juicios",
        "question": "Una pregunta para seguir pensando",
        "said": "Dije: «{quote}»",
        "feedback": "Lo que dije que no encajaba: «{text}»",
        "after": "Seguimos hablando tras el resumen",
        "change": "Lo que cambió: {condition} ({before} → {after})",
        "intuition": "Un escenario nuevo. No busques razones todavía: ¿cuál es tu primera intuición?",
    },
}
# Characters a file name may not carry on common systems, and runs of white space.
_UNSAFE = re.compile(r'[\\/:*?"<>|\x00-\x1f]+')


def _own_row(db: Session, account: Account, attempt_id: str) -> SoloAttempt:
    """The attempt, only for its own student; for anyone else it does not exist."""
    row = db.get(SoloAttempt, attempt_id)
    if row is None or row.account_id != account.id:
        raise DomainError("SOLO_ATTEMPT_NOT_FOUND", 404)
    practice_records.ensure_visible(db, row)
    return row


def _quote(text: str) -> str:
    """A message as a Markdown block quote, line breaks kept."""
    return "\n".join(f"> {line}" if line else ">" for line in text.splitlines() or [""])


def _said(label: str, text: str) -> list[str]:
    return [f"**{label}**", "", _quote(text), ""]


def _scenario_summary(summary: dict[str, Any], heading: str, words: dict[str, str]) -> list[str]:
    lines = [f"**{heading}**", ""]
    colon = words["colon"]
    lines.append(f"- {words['position']}{colon}{summary.get('current_position') or ''}")
    lines.append(f"- {words['reason']}{colon}{summary.get('reason_summary') or ''}")
    conditions = [str(item) for item in summary.get("relevant_conditions") or []]
    if conditions:
        lines.append(f"- {words['conditions']}{colon}{'; '.join(conditions)}")
    return [*lines, ""]


def _quotes(sources: list[dict[str, Any]], words: dict[str, str], indent: str) -> list[str]:
    return [f"{indent}- {words['said'].format(quote=source['quote'])}" for source in sources]


def _opening(scenario: dict[str, Any], words: dict[str, str]) -> list[str]:
    """Socrates' opening of a later scenario, as the dialogue page shows it (SoloTimeline's
    scenarioOpening): it is no stored message, so leaving it out would drop the first question."""
    if scenario["lead"]:
        return _said(words["socrates"], scenario["lead"])
    if scenario["index"] == 0:
        return []
    change = scenario["change"]
    said = (
        [
            words["change"].format_map(
                {k: change.get(k, "") for k in ("condition", "before", "after")}
            )
        ]
        if change
        else []
    )
    return _said(words["socrates"], "\n".join([*said, words["intuition"]]))


def _final(view: dict[str, Any], words: dict[str, str]) -> list[str]:
    summary = view["final_summary"]
    status = view["final_status"]
    colon = words["colon"]
    title = words["final"]
    if status is not None:
        shown = words["confirmed_status" if status == "confirmed" else "unconfirmed_status"]
        title = words["titled"].format(title=title, status=shown)
    lines = [f"## {title}", ""]
    feedback = [m for m in view["messages"] if m["final_feedback"]]
    lines += [f"- {words['feedback'].format(text=m['text'])}" for m in feedback]
    if feedback:
        lines.append("")
    lines += [f"### {words['points']}", ""]
    for point in summary["points"]:
        lines.append(f"- {point['text']}")
        lines += _quotes(point["sources"], words, "  ")
    lines += ["", f"### {words['trajectory']}", ""]
    for number, step in enumerate(summary["trajectory"], start=1):
        lines.append(f"{number}. {step['position']}")
        if step["shift_reason"]:
            lines.append(f"   - {words['shift']}{colon}{step['shift_reason']}")
        lines += _quotes(step["sources"], words, "   ")
    lines += ["", f"**{words['final_position']}**{colon}{summary['final_position']}", ""]
    lines += [f"**{words['style']}**{colon}{summary['reasoning_style']}", ""]
    if summary["open_question"]:
        lines += [f"**{words['question']}**{colon}{summary['open_question']}", ""]
    return lines


def _clock(at: float, utc_offset: int | None) -> datetime:
    """The student's own clock, `utc_offset` minutes ahead of UTC; UTC when it was not given."""
    zone = timezone.utc if utc_offset is None else timezone(timedelta(minutes=utc_offset))
    return datetime.fromtimestamp(at, tz=zone)


def render(
    view: dict[str, Any],
    locale: str,
    at: float,
    utc_offset: int | None = None,
    original_names: tuple[str, str] | None = None,
) -> str:
    """The student's attempt view as Markdown, in the order their page shows it.
    ``original_names``: the activity's and the course's, as the teacher wrote them."""
    words = LABELS.get(locale, LABELS[DEFAULT_LOCALE])
    when = _clock(at, utc_offset).strftime("%Y-%m-%d %H:%M") + (
        " UTC" if utc_offset is None else ""
    )
    named = []
    if original_names not in (None, (view["activity_title"], view["course_name"])):
        named = [f"{words['original_name']}{words['colon']}{' · '.join(original_names or ())}", ""]
    lines = [
        f"# {view['activity_title']}",
        "",
        f"{view['course_name']} · {view['display_name']}".strip(" ·"),
        "",
        *named,
        f"{words['downloaded']}{words['colon']}{when}",
        "",
    ]
    dialogue = [m for m in view["messages"] if not m["final_feedback"] and not m["after_summary"]]
    for scenario in view["scenarios"]:
        lines += [f"## {words['scenario'].format(number=scenario['index'] + 1)}", ""]
        lines += [_quote(scenario["text"]), ""]
        if scenario["original_text"]:
            by = "original_ai" if scenario["translation_origin"] == "ai" else "original_edited"
            lines += [f"{words[by]}{words['colon']}".rstrip(), ""]
            lines += [_quote(scenario["original_text"]), ""]
        lines += _opening(scenario, words)
        for message in dialogue:
            if message["scenario_index"] != scenario["index"]:
                continue
            who = words["me"] if message["role"] == "student" else words["socrates"]
            lines += _said(who, message["text"])
        if scenario["confirmed_summary"]:
            lines += _scenario_summary(scenario["confirmed_summary"], words["confirmed"], words)
        elif scenario["capped_summary"]:
            lines += _scenario_summary(scenario["capped_summary"], words["capped"], words)
    if view["final_summary"] is not None and view["final_status"] is not None:
        lines += _final(view, words)
    talk = [m for m in view["messages"] if m["after_summary"]]
    if talk:
        lines += [f"## {words['after']}", ""]
        for message in talk:
            who = words["me"] if message["role"] == "student" else words["socrates"]
            lines += _said(who, message["text"])
    return "\n".join(lines).rstrip() + "\n"


def filename(view: dict[str, Any], at: float, utc_offset: int | None = None) -> str:
    """The activity's name and the day, safe as a file name on any common system."""
    title = _UNSAFE.sub(" ", view["activity_title"]).strip()[:60] or "socrates"
    day = _clock(at, utc_offset).strftime("%Y-%m-%d")
    return f"{title} {day}.md"


def export(
    db: Session, account: Account, attempt_id: str, at: float, utc_offset: int | None = None
) -> dict[str, str]:
    row = _own_row(db, account, attempt_id)
    view = _attempt_view(db, row, at)
    activity = db.get(Activity, row.activity_id)
    course = db.get(Course, activity.course_id) if activity is not None else None
    names = None
    # 我的練習 is never translated: its names are what the page shows.
    if activity is not None and course is not None and course.practice_account_id is None:
        names = (activity.title, course.name)
    return {
        "filename": filename(view, at, utc_offset),
        "markdown": render(view, account.locale or DEFAULT_LOCALE, at, utc_offset, names),
    }
