"""A scripted translator for the tests: it reads the request's items and answers each."""

import json

# The fake's "translation" of a text into each language: readable there, and the original inside.
PREFIX = {
    "zh-Hant": "譯文甲乙丙丁戊己庚辛：",
    "zh-Hans": "译文甲乙丙丁戊己庚辛：",
    "en": "Translated: ",
    "es": "Traducido: ",
}


def request(messages):
    """The items and target language of one translation call."""
    body = json.loads(messages[-1]["content"])
    return {item["id"]: item["text"] for item in body["items"]}, body["output_locale"]


def source_of(text):
    if any("\u4e00" <= c <= "\u9fff" for c in text):
        return "zh-Hant"
    return "es" if "¿" in text else "en"


def rendered(text, target):
    """A plausible translation by script: Chinese targets carry no Latin letters."""
    if target.startswith("zh"):
        return PREFIX[target] + "".join(c for c in text if not (c.isascii() and c.isalpha()))
    return PREFIX[target] + "".join(c for c in text if not "\u4e00" <= c <= "\u9fff")


class Translator:
    """``calls`` holds (items, target, options) per call. ``answers``, when given, are used in
    turn: a dict is returned as it is, an exception raised, a callable called with the items."""

    def __init__(self):
        self.calls = []
        self.answers = []

    async def __call__(self, binding, messages, schema, on_delta, **options):
        items, target = request(messages)
        self.calls.append((items, target, {**options, "binding": binding, "messages": messages}))
        answer = self.answers.pop(0) if self.answers else None
        if isinstance(answer, Exception):
            raise answer
        if callable(answer):
            answer = answer(items, target)
        if answer is None:
            answer = {
                "items": [
                    {"id": key, "source_language": source_of(text), "text": rendered(text, target)}
                    for key, text in items.items()
                ]
            }
        return answer, {"token_usage": {"total_tokens": 7}, "actual_model": "fake-model"}
