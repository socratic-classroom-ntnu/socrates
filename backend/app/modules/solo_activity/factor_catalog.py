"""Stable decision criteria. A factor says what mattered, not which side was chosen."""

import re
from collections.abc import Container

VERSION = "2"

# Never derive a label from a class or the order students arrive in. Each ID has a
# conservative fallback for historical, already cited Chinese statements only.
CATALOG = {
    "lives": (
        "減少總傷亡",
        r"少死|多死|救(?:比較|越|更)?多|多救|多活|更多活口|死的人更多|死亡人數最少|減少(?:總)?傷亡|五大於一|救越多人",
    ),
    "agency": (
        "介入造成的傷害",
        r"主動(?:害|傷害|造成)|親手(?:把|害|造成|殺)|我殺了|因為我才死|我把危險轉給|直接殺人",
    ),
    "duty": (
        "有能力時的救助義務",
        r"袖手旁觀也|不救也|不能見死不救|見死不救也|有義務救|不做也有責任",
    ),
    "consent": (
        "尊重當事人決定",
        r"沒有同意|沒答應|沒權利替|誰能替|未經.{0,10}同意|無權.{0,8}決定|不能替.{0,8}決定",
    ),
    "means": ("不把他人當作手段", r"當成?.{0,10}(?:工具|手段|犧牲的代價)|他的死就是手段|拿來擋車"),
    "intent": ("行動目的與附帶後果", r"副作用|附帶(?:後果|傷害)|我的目的是|不是故意要"),
    "role": ("職責與權限", r"我又不是.{0,8}人員|應該是.{0,10}的人去處理|職責所在|我沒有義務"),
    "blame": ("他人的責難", r"大家會怪我|怕被責怪|擔心被怪罪"),
    "law": ("法律責任", r"要看法律|法律說|緊急避難|殺人罪|判我有罪|被抓去關"),
    "ties": ("親疏關係", r"如果.{0,12}(?:我媽|朋友|親人|家人)|偏心自己人|是我的家人"),
    "uncertainty": (
        "結果的不確定性",
        r"資訊不夠|說不定|怎麼知道一定|無法確定|不確定.{0,8}(?:能否|能不能|有用)",
    ),
    "fate": ("尊重命運或自然發展", r"命運|扮演上帝|插手別人生死"),
    "precedent": ("先例與長期影響", r"壞的?先例|如果大家都接受|長遠來看|長期影響"),
    "volunteer": ("自願承擔犧牲", r"犧牲自己|我會自己跳|我願意犧牲"),
    "fairness": ("公平與一致標準", r"不公平|才公平|一套標準|同樣標準|一視同仁|不該有特權"),
    "conscience": ("良心與自責", r"自責|良心不安|背負殺人|內疚"),
    "empathy": ("對他人遭遇的感受", r"很難過|不忍心|於心不忍"),
    "safety": ("安全與風險分配", r"把風險轉|承擔風險|人身安全"),
    "privacy": ("個人隱私", r"侵犯隱私|保護隱私|洩漏個資"),
    "trust": ("誠信與承諾", r"不能說謊|信守承諾|違背承諾|失去信任"),
    "welfare": ("生活品質與福祉", r"生活品質|減輕痛苦|增進福祉"),
    "rights": ("保障個人權利", r"基本人權|侵犯權利|言論自由"),
}

# A refusal or someone else's argument can contain every word of a reason.
_AMBIGUOUS = re.compile(
    r"有人說|你說|他說|別人說|我不同意|我不認同|我反對|不在乎|不在意|不考慮|不是因為|我不怕|不成立|我改主意|我收回|「|『"
    r"|(?:不會|沒有|沒覺得|並不)(?:有|感到|覺得|什麼)?(?:良心不安|自責|內疚|不公平)"
)


def clean_factors(ids: list[str] | None, allowed: Container[str] | None = None) -> list[str]:
    """Only verified quotes on new turns get tags. Reserve missing data for historical quotes.
    ``allowed`` is the activity's own reason list; without one the catalog applies."""
    known: Container[str] = CATALOG if allowed is None else allowed
    keys = (value.strip().lower() for value in ids or [])
    return list(dict.fromkeys(key for key in keys if key in known))[:3]


def legacy_factors(quote: str, message: str) -> list[str]:
    if _AMBIGUOUS.search(message):
        return []
    return [key for key, (_, pattern) in CATALOG.items() if re.search(pattern, quote)]
