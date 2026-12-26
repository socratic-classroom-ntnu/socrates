"""The reason list in each of the four languages: asked for, checked, kept, edited and published.

The list is written in the teacher's own language (output_locale is the account's locale). Its
names are kept exactly as written, and a reply in another language or script is not accepted.
"""

import json

import pytest

from app.modules.course_management.activities import _OTHER_REASON
from tests.course_management.conftest import switch
from tests.course_management.test_activities_api import act
from tests.course_management.test_activity_expansion import (
    edit,
    expand,
    revision_content,
    stored_expansion,
    teacher_activity,
    tutor,  # noqa: F401  (fixture)
)
from tests.solo_activity.test_solo_attempts_api import join


def written(stances, goal, hint, reasons):
    return {
        "stances": [
            {"id": f"s{n}", "label": label, "description": text}
            for n, (label, text) in enumerate(stances, start=1)
        ],
        "tutor_goal": goal,
        "probe_hints": [hint],
        "reasons": [
            {"id": f"r{n}", "label": label, "description": text}
            for n, (label, text) in enumerate(reasons, start=1)
        ],
    }


WRITTEN = {
    "zh-Hant": written(
        [("拉桿", "救五個人比較重要。"), ("不拉", "不能主動害人。")],
        "讓學生分辨結果與行為本身的對錯。",
        "如果那個人是你的朋友，你的答案會變嗎？",
        [
            ("受害的人數", "在意最後有多少人受到傷害。"),
            ("是不是親手造成", "在意傷害是不是出自自己的動作。"),
            ("工人不知情", "在意被影響的人事先知不知道。"),
            ("事後的自責", "在意之後能不能面對這個決定。"),
            ("旁觀的責任", "在意什麼都不做算不算選擇。"),
            ("每個人都一樣重", "在意一個人的命能不能拿來換。"),
            ("法律怎麼看", "在意會不會要負法律責任。"),
            ("還有沒有別的辦法", "在意時間夠不夠先警告他們。"),
        ],
    ),
    "zh-Hans": written(
        [("拉杆", "救五个人比较重要。"), ("不拉", "不能主动害人。")],
        "让学生分辨结果与行为本身的对错。",
        "如果那个人是你的朋友，你的答案会变吗？",
        [
            ("受害的人数", "在意最后有多少人受到伤害。"),
            ("是不是亲手造成", "在意伤害是不是出自自己的动作。"),
            ("工人不知情", "在意被影响的人事先知不知道。"),
            ("事后的自责", "在意之后能不能面对这个决定。"),
            ("旁观的责任", "在意什么都不做算不算选择。"),
            ("每个人都一样重", "在意一个人的命能不能拿来换。"),
            ("法律怎么看", "在意会不会要负法律责任。"),
            ("还有没有别的办法", "在意时间够不够先警告他们。"),
        ],
    ),
    "en": written(
        [
            ("Pull the lever", "Saving five people matters more."),
            ("Leave it", "Nobody may actively harm another person."),
        ],
        "Help students tell outcomes apart from the act itself.",
        "Would your answer change if that person were your friend?",
        [
            ("How many people are harmed", "Cares how many people get hurt in the end."),
            ("Causing the harm yourself", "Cares whether the harm comes from one's own act."),
            ("The workers did not know", "Cares whether those affected knew beforehand."),
            ("Living with it afterwards", "Cares about facing this decision later on."),
            ("Responsibility of a bystander", "Cares whether doing nothing is a choice."),
            ("Every life weighs the same", "Cares whether one life can be traded."),
            ("What the law says", "Cares about being held responsible in court."),
            ("Whether there is another way out", "Cares if there is time to warn them."),
        ],
    ),
    "es": written(
        [
            ("Accionar la palanca", "Salvar a cinco personas importa más."),
            ("No accionarla", "Nadie debe dañar a otro de forma activa."),
        ],
        "Que distingan entre las consecuencias y la acción misma.",
        "¿Cambiaría tu respuesta si esa persona fuera tu amiga?",
        [
            ("Cuántas personas sufren daño", "Le importa cuántas personas resultan heridas."),
            ("Causar el daño uno mismo", "Le importa si el daño nace de su propia acción."),
            ("Los obreros no lo sabían", "Le importa si los afectados estaban avisados."),
            ("Vivir después con la culpa", "Le importa poder afrontar luego la decisión."),
            ("Responsabilidad de quien mira", "Le importa si no hacer nada es elegir."),
            ("Cada vida vale lo mismo", "Le importa si una vida se puede cambiar por otra."),
            ("Qué dice la ley", "Le importa tener que responder ante un juez."),
            ("Si existe otra solución", "Le importa si queda tiempo para avisarles."),
        ],
    ),
}
LOCALES = list(WRITTEN)
# Another language or script than the teacher's; en and es share a script, so neither is here
# for the other: the iron rules' language check compares scripts.
WRONG = [
    ("zh-Hant", "zh-Hans"),
    ("zh-Hant", "en"),
    ("zh-Hans", "zh-Hant"),
    ("zh-Hans", "es"),
    ("en", "zh-Hant"),
    ("en", "zh-Hans"),
    ("es", "zh-Hant"),
    ("es", "zh-Hans"),
]


def activity_in(client, locale):
    teacher, course, activity = teacher_activity(client)
    response = client.put("/api/v2/account/locale", json={"locale": locale})
    assert response.status_code == 200, response.text
    return teacher, course, activity


def kept(locale):
    return {**WRITTEN[locale], "reasons": [*WRITTEN[locale]["reasons"], _OTHER_REASON]}


@pytest.mark.parametrize("locale", LOCALES)
def test_reasons_are_written_kept_and_published_in_the_teachers_language(
    client,
    tutor,  # noqa: F811
    locale,
):
    calls, replies = tutor
    teacher, course, activity = activity_in(client, locale)
    replies.append(WRITTEN[locale])
    response = expand(client, activity["id"])
    assert response.status_code == 200, response.text
    assert response.json()["expansion"] == kept(locale)
    # One call was enough: the language check accepted it, and it was asked for this language.
    assert len(calls) == 1
    context = json.loads(calls[0]["messages"][1]["content"])
    assert context["output_locale"] == locale
    assert stored_expansion(activity["id"]) == kept(locale)

    assert act(client, activity["id"], "publish").status_code == 200
    assert revision_content(activity["id"])["reason_space"] == kept(locale)["reasons"]
    view = client.get(f"/api/v2/activities/{activity['id']}").json()
    assert view["expansion"] == kept(locale)
    assert view["has_unpublished_changes"] is False

    join(client, course, "student")
    started = client.post(f"/api/v2/solo/activities/{activity['id']}/attempt")
    assert started.status_code == 200, started.text
    for reason in WRITTEN[locale]["reasons"]:
        assert reason["label"] not in started.text
        assert reason["description"] not in started.text
    switch(client, teacher)


@pytest.mark.parametrize("locale", LOCALES)
def test_the_teacher_edits_the_reasons_in_their_language(
    client,
    tutor,  # noqa: F811
    locale,
):
    _, replies = tutor
    _, _, activity = activity_in(client, locale)
    replies.append(WRITTEN[locale])
    body = expand(client, activity["id"]).json()["expansion"]
    first, second, *rest = body["reasons"]
    body["reasons"] = [{**first, "label": second["label"]}, *rest]
    left = [{**first, "label": second["label"]}, *rest[:-1]]
    kept_ids = [{**r, "id": f"r{n}"} for n, r in enumerate(left, start=1)]
    for _ in range(2):  # saved twice, still one 「其他」, always last
        saved = edit(client, activity["id"], body)
        assert saved.status_code == 200, saved.text
        body = saved.json()["expansion"]
        assert body["reasons"] == [*kept_ids, rest[-1]]
        assert [r["id"] for r in body["reasons"]].count("other") == 1
        assert body["reasons"][-1]["id"] == "other"


@pytest.mark.parametrize(("locale", "other"), WRONG)
def test_reasons_in_another_language_are_not_kept(
    client,
    tutor,  # noqa: F811
    locale,
    other,
):
    calls, replies = tutor
    _, _, activity = activity_in(client, locale)
    replies.extend([WRITTEN[other], WRITTEN[other]])
    response = expand(client, activity["id"])
    assert (response.status_code, response.json()["detail"]) == (424, "EXPANSION_UNAVAILABLE")
    assert len(calls) == 2  # asked once more with a reminder, then given up
    assert client.get(f"/api/v2/activities/{activity['id']}").json()["expansion"] is None


@pytest.mark.parametrize("locale", LOCALES)
def test_a_reply_in_the_right_language_is_taken_after_a_wrong_one(
    client,
    tutor,  # noqa: F811
    locale,
):
    _, replies = tutor
    _, _, activity = activity_in(client, locale)
    wrong = next(other for wanted, other in WRONG if wanted == locale)
    replies.extend([WRITTEN[wrong], WRITTEN[locale]])
    response = expand(client, activity["id"])
    assert response.status_code == 200, response.text
    assert response.json()["expansion"] == kept(locale)


@pytest.mark.parametrize("field", ["label", "description"])
def test_one_reason_in_the_other_chinese_script_is_enough_to_ask_again(
    client,
    tutor,  # noqa: F811
    field,
):
    _, replies = tutor
    _, _, activity = activity_in(client, "zh-Hant")
    mixed = json.loads(json.dumps(WRITTEN["zh-Hant"]))
    mixed["reasons"][0][field] = WRITTEN["zh-Hans"]["reasons"][0][field]
    replies.extend([mixed, WRITTEN["zh-Hant"]])
    assert expand(client, activity["id"]).json()["expansion"] == kept("zh-Hant")
    assert replies == []


@pytest.mark.parametrize("locale", LOCALES)
def test_the_example_names_fit_the_limit(locale):
    """Forty characters hold a natural short name in each language."""
    assert all(len(reason["label"]) <= 40 for reason in WRITTEN[locale]["reasons"])
