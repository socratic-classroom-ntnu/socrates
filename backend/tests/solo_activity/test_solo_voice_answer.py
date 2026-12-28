"""Voice mode: sorting the student's spoken answer to "這樣整理對嗎？".

Rules, not a model: the answer is short and the cost of a wrong "agree" is a summary the student
never accepted, so anything that is not a plain yes is not a yes. A yes followed by anything of
substance ("對，但我想補充…") is an addition; hedges ("嗯", "應該吧") are unclear.
"""

import pytest

from app.modules.solo_activity.voice_answer import classify


@pytest.mark.parametrize(
    "text",
    [
        "對",
        "對。",
        "對啊",
        "對對對",
        "是",
        "是的",
        "沒錯",
        "嗯，對",
        "對，沒錯",
        "正確",
        "可以",
        "对的",
        "沒問題",
    ],
)
def test_a_plain_yes_is_agreement(text):
    assert classify(text, "zh-Hant") == "agree"


@pytest.mark.parametrize(
    "text",
    [
        "對，但我想補充一下",
        "對，不過還有一點",
        "是，可是如果那個人是自願的呢",
        "對，另外我覺得",
        "沒錯，然後還有",
    ],
)
def test_a_yes_with_more_to_say_is_an_addition(text):
    assert classify(text, "zh-Hant") == "addition"


def test_a_yes_followed_by_any_new_content_is_an_addition():
    assert classify("對，而且我覺得他應該先問那個人", "zh-Hant") == "addition"


@pytest.mark.parametrize(
    "text", ["不對", "不是", "不太對", "錯了", "不是這樣", "不對，我是說後果比較重要", "也不是"]
)
def test_a_no_is_disagreement(text):
    assert classify(text, "zh-Hant") == "disagree"


@pytest.mark.parametrize(
    "text", ["嗯", "嗯……", "應該吧", "大概吧", "還好", "可能", "我不知道", "差不多吧", ""]
)
def test_hedges_and_silence_are_unclear(text):
    assert classify(text, "zh-Hant") == "unclear"


def test_simplified_transcripts_are_read_the_same():
    assert classify("对，没错", "zh-Hant") == "agree"
    assert classify("不对", "zh-Hant") == "disagree"
    assert classify("对，但是我想补充", "zh-Hant") == "addition"


@pytest.mark.parametrize(
    ("text", "kind"),
    [
        ("Yes", "agree"),
        ("yeah, that's right", "agree"),
        ("Exactly.", "agree"),
        ("Yes, but I'd add one thing", "addition"),
        ("No", "disagree"),
        ("not really", "disagree"),
        ("maybe", "unclear"),
        ("hmm", "unclear"),
    ],
)
def test_english(text, kind):
    assert classify(text, "en") == kind


@pytest.mark.parametrize(
    ("text", "kind"),
    [
        ("Sí", "agree"),
        ("sí, exacto", "agree"),
        ("sí, pero", "addition"),
        ("No", "disagree"),
        ("quizás", "unclear"),
    ],
)
def test_spanish(text, kind):
    assert classify(text, "es") == kind


# ---- the final card's own buttons, read out loud: 對，確認 and 不太對 -------------------------


@pytest.mark.parametrize(
    ("text", "locale"),
    [
        ("對，確認", "zh-Hant"),
        ("對確認", "zh-Hant"),
        (" 對 ， 確認 。", "zh-Hant"),
        ("對，確認啊", "zh-Hant"),
        ("嗯，對，確認喔", "zh-Hant"),
        ("嗯確認", "zh-Hant"),
        ("確認", "zh-Hant"),
        ("確認了", "zh-Hant"),
        ("我確認", "zh-Hant"),
        ("对，确认", "zh-Hans"),
        ("确认", "zh-Hans"),
        ("确认啦", "zh-Hans"),
        ("Yes, confirm", "en"),
        ("yes confirm", "en"),
        ("Confirm.", "en"),
        ("Yes, I confirm", "en"),
        ("Confirmed", "en"),
        ("Sí, confirmar", "es"),
        ("si confirmar", "es"),
        ("Confirmar", "es"),
        ("Confirmo", "es"),
        ("Sí, lo confirmo", "es"),
        ("Confirmado", "es"),
    ],
)
def test_the_confirm_button_read_out_loud_agrees(text, locale):
    assert classify(text, locale) == "agree"


@pytest.mark.parametrize(
    ("text", "locale"),
    [
        ("不確認", "zh-Hant"),
        ("我不確認", "zh-Hant"),
        ("對，不確認", "zh-Hant"),
        ("還沒確認", "zh-Hant"),
        ("先不要確認", "zh-Hant"),
        ("我不確定", "zh-Hant"),
        ("對，確認，可是我還想補充", "zh-Hant"),
        ("對，確認，可是", "zh-Hant"),
        ("確認可是理由不對", "zh-Hant"),
        ("確認一下", "zh-Hant"),
        ("確認一下是什麼意思", "zh-Hant"),
        ("確認什麼", "zh-Hant"),
        ("確認嗎", "zh-Hant"),
        ("確認？", "zh-Hant"),
        ("確認了嗎", "zh-Hant"),
        ("確認了沒", "zh-Hant"),
        ("確認吧", "zh-Hant"),
        ("應該確認", "zh-Hant"),
        ("我要確認", "zh-Hant"),
        ("確認不對", "zh-Hant"),
        ("不确认", "zh-Hans"),
        ("还没确认", "zh-Hans"),
        ("not confirm", "en"),
        ("I don't confirm", "en"),
        ("I can't confirm", "en"),
        ("Yes, confirm, but the reason is wrong", "en"),
        ("confirm what", "en"),
        ("Confirm?", "en"),
        ("not confirmed", "en"),
        ("no confirmo", "es"),
        ("no, confirmar no", "es"),
        ("no lo confirmo", "es"),
        ("todavía no confirmo", "es"),
        ("sí, confirmar, pero falta algo", "es"),
        ("¿confirmar qué?", "es"),
        ("¿Confirmar?", "es"),
        ("no confirmado", "es"),
    ],
)
def test_the_word_confirm_alone_is_no_agreement(text, locale):
    # Storing a summary the student never accepted is the worst mistake here.
    assert classify(text, locale) != "agree"


@pytest.mark.parametrize(
    ("text", "locale"),
    [
        ("不太對", "zh-Hant"),
        ("不太对", "zh-Hans"),
        ("Not quite", "en"),
        ("No del todo", "es"),
    ],
)
def test_the_other_button_read_out_loud_disagrees(text, locale):
    assert classify(text, locale) == "disagree"
