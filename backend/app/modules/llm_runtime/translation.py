"""Translating what teachers and students wrote (content_translation), for whoever reads it.

The caller owns the storage and the connections; this is the call itself: each connection in turn
for the texts still missing, every text checked for the language it claims to be in. Nothing of
the texts is recorded or logged (record_content=False): only ids, languages and reason codes.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import time
import unicodedata
from dataclasses import dataclass
from functools import partial
from typing import Any, Literal

from app.modules.llm_runtime import iron_rules
from app.modules.llm_runtime.contracts import ContentTranslationResult
from app.modules.llm_runtime.prompts import compile_program
from app.modules.platform.env import env_str

logger = logging.getLogger(__name__)

PROGRAM = "content_translation"
# The solo activity's model role, so a teacher needs no extra setting.
ROLE = "socratic_tutor"
LOCALES = ("zh-Hant", "zh-Hans", "en", "es")
DEFAULT_LOCALE = "zh-Hant"
TIMEOUT_SECONDS = 60
# A pending translation older than this was lost with its request and may be taken over.
CLAIM_SECONDS = 180
MIN_OUTPUT_TOKENS = 2048
MAX_OUTPUT_TOKENS = 16000
# An unchanged reply this long was not translated (short ones may be a name, the same in both).
UNCHANGED_LIMIT = 40

Outcome = Literal["ready", "same", "failed"]


@dataclass(frozen=True)
class Translated:
    status: Outcome
    text: str = ""


@dataclass(frozen=True)
class Request:
    """One compiled call: built inside a transaction, sent outside it."""

    target: str
    texts: dict[str, str]
    messages: list[dict[str, Any]]
    schema: Any
    # Ids whose text is a name (a course's), which may rightly be the same in another language.
    names: frozenset[str] = frozenset()


def enabled() -> bool:
    """SOCRATES_TRANSLATION=off: no provider call, and every reader gets the original."""
    return env_str("SOCRATES_TRANSLATION").strip().lower() != "off"


def locale_or_default(locale: str | None) -> str:
    return locale if locale in LOCALES else DEFAULT_LOCALE


def source_hash(text: str) -> str:
    return hashlib.sha256(text.strip().encode()).hexdigest()


# Names in brackets and quoted words keep their own language: not counted by the language check.
_KEPT = re.compile(r'（[^）]*）|\([^)]*\)|「[^」]*」|『[^』]*』|“[^”]*”|«[^»]*»|"[^"]*"')


def reads_as(text: str, locale: str) -> bool:
    """The iron rules' language check on what the translator wrote itself."""
    own = _KEPT.sub(" ", text)
    return iron_rules.in_locale(own if any(c.isalpha() for c in own) else text, locale)


_WORD = re.compile(r"[A-Za-z0-9\u00c0-\u024f][A-Za-z0-9\u00c0-\u024f'’.+#/-]*")


def _reads_beside_names(text: str, original: str, locale: str) -> bool:
    """``reads_as``, where a course code or a name kept from the original ("PHIL101", "Python")
    does not count against a Chinese text. A word counts as one when it has a capital or a digit;
    between the two Chinese scripts, every Latin word of the original does. A text with nothing
    but such words is judged whole."""
    if reads_as(text, locale):
        return True
    if not locale.startswith("zh"):
        return False
    words = _WORD.findall(original)
    # A Chinese original: at least as many Han characters as words in Latin letters.
    chinese = sum("\u3400" <= c <= "\u9fff" for c in original) >= max(1, len(words))
    names = {w for w in words if chinese or any(c.isupper() or c.isdigit() for c in w)}
    rest = _WORD.sub(lambda m: " " if m[0] in names else m[0], text)
    return any(c.isalpha() for c in rest) and reads_as(rest, locale)


def _numbered_name(text: str) -> bool:
    """A label such as "PHIL 101" or "demo 12/28": at most 20 characters and two words, with a
    digit in it and no punctuation or other script."""
    words = text.split()
    return (
        len(text) <= 20
        and len(words) <= 2
        and all(_WORD.fullmatch(word) for word in words)
        and any(c.isdigit() for c in text)
    )


# Written the same in all four languages.
_SAME_EVERYWHERE = frozenset({"ok", "okay", "ai"})


def _same_everywhere(word: str) -> bool:
    """ "OK", "PHIL101", "ChatGPT": not "NO" or "Yes", which are words."""
    camel = sum(c.isupper() for c in word) >= 2 and any(c.islower() for c in word)
    return word.lower() in _SAME_EVERYWHERE or any(c.isdigit() for c in word) or camel


def has_words(text: str) -> bool:
    """Whether there is anything to translate: not in "5", "👍" or "OK"."""
    if any(c.isalpha() for c in _WORD.sub(" ", text)):
        return True
    words = [w.rstrip(".'’-") for w in _WORD.findall(text) if any(c.isalpha() for c in w)]
    return not all(_same_everywhere(word) for word in words)


# Common words that are not also words of the other language ("no", "me", "a", "he", "come" are
# left out), and what people argue about here.
_ENGLISH_WORDS = frozenset(
    """i i'd i'm i'll it's don't the and but or because if is are was be been of to in it its this
    that these those they them their you your we my his her would could should will not do does did
    have what why how who when which so than then with without for from by on at there one five
    people someone nobody person life lives think feel want kill save die let pull push lever right
    wrong yes maybe good bad just only more all""".split()
)
_SPANISH_WORDS = frozenset(
    """el la los las un una unos unas y o pero porque por para que qué si sí de del al en con su sus
    mi mis tu tus se lo le les es son está están esta este esto eso esa ese ser hay yo tú él ella
    ellos nosotros muy más mas también tampoco nunca nadie nada alguien algo todos todo como cómo
    cuando quien quién quizá quizás así jamás según aquí allí ahí además creo pienso quiero quiere quieren puedo puede debo debe sería seria estaría
    haría haria tiraría tiraria salvar matar morir vida vidas persona personas gente cinco uno
    palanca bien mal culpa ni aunque entonces""".split()
)
_LETTERS = re.compile(r"[^\W\d_]+(?:['’][^\W\d_]+)*")


# Words English borrowed with their accent (plurals and 's aside): no sign of Spanish.
_BORROWED = frozenset(
    """appliqué attaché blasé café canapé cliché communiqué consommé coup d'état décor déjà
    détente début éclair élan élite émigré entrée exposé fiancé fiancée flambé glacé habitué
    lamé macramé maté matinée mélange ménage naiveté née négligée outré papier-mâché mâché passé
    pâté précis première protégé protégée purée recherché régime résumé risqué roué sauté séance
    soirée soufflé touché""".split()
)
_ACCENTED = re.compile("[áéíóú]")


def _accented_spanish(word: str) -> bool:
    """An accent Spanish writes, in a word that is neither a name (José) nor one English uses."""
    base = word.lower().partition("'")[0]
    return (
        bool(_ACCENTED.search(base))
        and not word[0].isupper()
        and word.lower() not in _BORROWED
        and base not in _BORROWED
        and base.removesuffix("s") not in _BORROWED
    )


def _in_the_other_latin_language(text: str, locale: str) -> bool:
    """Whether a text in Latin letters has more common words of Spanish than of English for an
    English reader, or the other way round. Without any it counts as the reader's own, so a class
    that writes in the teacher's language asks for nothing. For an English reader an accented
    word is Spanish too, so a short "Tienes razón" is not missed."""
    found = [w.replace("’", "'") for w in _LETTERS.findall(unicodedata.normalize("NFC", text))]
    words = [w.lower() for w in found]
    english = sum(w in _ENGLISH_WORDS for w in words)
    spanish = sum(w in _SPANISH_WORDS for w in words) + any(c in "¿¡ñÑ" for c in text)
    if locale == "en":
        spanish += sum(w.lower() not in _SPANISH_WORDS and _accented_spanish(w) for w in found)
        return spanish > english
    return locale == "es" and english > spanish


# A sentence in Latin letters, for a Chinese reader: fewer words are "OK", a name or a term.
_SENTENCE_WORDS = 3


def clearly_foreign(text: str, locale: str) -> bool:
    """Whether a student's words are surely not in the reader's language, from the letters alone.
    For a Chinese reader either script reads, and so do "OK", "ChatGPT" or "PHIL101": only a
    sentence counts. English and Spanish are told apart by their common words, so a few words with
    none of them pass as the reader's own."""
    if not locale.startswith("zh"):
        return not reads_as(text, locale) or _in_the_other_latin_language(text, locale)
    if reads_as(text, "zh"):
        return False
    rest = _WORD.sub(" ", text)
    if any(c.isalpha() for c in rest):
        return not reads_as(rest, "zh")
    words = _WORD.findall(text)
    plain = [w for w in words if w.isalpha() and w.islower()]
    return len(words) >= _SENTENCE_WORDS and len(plain) >= _SENTENCE_WORDS - 1


def _han_locale(text: str) -> str:
    hans = not iron_rules.in_locale(text, "zh-Hant") and iron_rules.in_locale(text, "zh-Hans")
    return "zh-Hans" if hans else "zh-Hant"


_SPANISH = re.compile(
    r"[¿¡ñáéíóú]|\b(el|los|las|una|que|qué|por|para|porque|pero|como|del|yo|tú|es|no sé)\b",
    re.IGNORECASE,
)


def guess_locale(text: str) -> str:
    """Which of the four languages a text is most likely in, from its letters alone. Only a first
    guess at which language needs no translation; the model's own answer decides."""
    han = sum("\u3400" <= c <= "\u9fff" for c in text)
    latin = sum(c.isalpha() and c < "\u0250" for c in text)
    if han * 3 >= latin and han:
        return _han_locale(text)
    return "es" if len(_SPANISH.findall(text)) >= 2 else "en"


def source_locale(reported: str, text: str) -> str:
    """The model's BCP 47 code as one of the four locales, or as it is."""
    parts = reported.strip().replace("_", "-").lower().split("-")
    if parts[0] in ("en", "es"):
        return parts[0]
    if parts[0] == "zh":
        variant = iron_rules.han_variant(reported)
        return f"zh-{variant}" if variant else _han_locale(text)
    return reported.strip()


def judge(
    target: str, original: str, reported: str, translated: str, *, name: bool = False
) -> Translated:
    source = source_locale(reported, original)
    if source == target and _reads_beside_names(original, original, target):
        return Translated("same")
    text = translated.strip()
    unchanged = (
        text == original.strip()
        and len(text) > UNCHANGED_LIMIT
        and not (source.startswith("zh") and target.startswith("zh"))
    )
    # One short word sent back as it was ("ok", "Python"): there is nothing to translate.
    if text == original.strip() and len(text) <= 20 and _WORD.fullmatch(text):
        return Translated("same")
    if not text or unchanged or not _reads_beside_names(text, original, target):
        # A numbered name the model left as it was, which the language check cannot tell from an
        # untranslated text. Only here: a reply that passes the check is kept as before.
        if name and text == original.strip() and _numbered_name(text):
            return Translated("same")
        return Translated("failed")
    return Translated("ready", text)


def prepare(
    db: Any, texts: dict[str, str], target: str, names: frozenset[str] = frozenset()
) -> Request:
    """``texts`` is id → text; the ids are the caller's own short ones, never database ids.
    ``names``: the ids whose text is a name."""
    context = {
        "items": [{"id": key, "text": value} for key, value in texts.items()],
        "output_locale": target,
    }
    messages, schema, _ = compile_program(db, PROGRAM, context)
    return Request(target, dict(texts), messages, schema, names)


def output_tokens(texts: dict[str, str]) -> int:
    length = sum(len(value) for value in texts.values())
    return min(MAX_OUTPUT_TOKENS, max(MIN_OUTPUT_TOKENS, length * 4 + 1024))


def _messages(request: Request, texts: dict[str, str]) -> list[dict[str, Any]]:
    body = {
        "items": [{"id": key, "text": value} for key, value in texts.items()],
        "output_locale": request.target,
    }
    return [request.messages[0], {"role": "user", "content": json.dumps(body, ensure_ascii=False)}]


async def _no_delta(_: str) -> None:
    return None


async def translate(
    request: Request,
    bindings: list[dict[str, Any]],
    *,
    actor_id: str,
    endpoint: str,
    within: float | None = None,
) -> dict[str, Translated]:
    """Every id of the request, ready, same or failed. A connection that fails, or leaves a text
    out or in the wrong language, hands what is missing to the next one. ``within``: seconds for
    all the connections together, for a caller somebody is waiting on."""
    # Imported here: the classroom core imports llm_runtime and must not load a provider with it.
    from app.modules.ai_providers.service import provider_generate, record_direct_call_audit

    out = {key: Translated("failed") for key in request.texts}
    missing = dict(request.texts)
    deadline = None if within is None else time.monotonic() + within
    for binding in bindings:
        started = time.monotonic()
        seconds = TIMEOUT_SECONDS if deadline is None else min(TIMEOUT_SECONDS, deadline - started)
        if not missing or seconds <= 0:
            break
        audit: dict[str, Any] | None = None
        reason: str | None = None
        try:
            raw, audit = await asyncio.wait_for(
                iron_rules.guarded_generate(
                    binding,
                    _messages(request, missing),
                    request.schema,
                    _no_delta,
                    kind=PROGRAM,
                    context={"output_locale": request.target},
                    generate=partial(provider_generate, max_output_tokens=output_tokens(missing)),
                    record_content=False,
                ),
                seconds,
            )
            result = ContentTranslationResult.model_validate(raw)
            seen: set[str] = set()
            for item in result.items:
                # Only the ids sent out; the first answer for each.
                if item.id not in missing or item.id in seen:
                    continue
                seen.add(item.id)
                out[item.id] = judge(
                    request.target,
                    request.texts[item.id],
                    item.source_language,
                    item.text,
                    name=item.id in request.names,
                )
            missing = {k: v for k, v in missing.items() if out[k].status == "failed"}
            if missing:
                reason = "TRANSLATION_INCOMPLETE"
        except Exception as exc:  # noqa: BLE001 — any failure moves on to the next connection
            reason = (
                "PROVIDER_TIMEOUT"
                if isinstance(exc, TimeoutError)
                else iron_rules.failure_code(exc)
            )
        record_direct_call_audit(
            actor_id=actor_id,
            endpoint=endpoint,
            role=ROLE,
            binding=binding,
            state="FAILED" if reason else "READY",
            audit=audit,
            reason_code=reason,
            latency_ms=round((time.monotonic() - started) * 1000),
        )
        if reason:
            logger.warning(
                "translation failed: endpoint=%s locale=%s reason=%s",
                endpoint,
                request.target,
                reason,
            )
    return out
