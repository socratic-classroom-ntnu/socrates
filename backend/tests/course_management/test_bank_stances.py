"""The stances and reasons written beforehand for the built-in bank: complete in every language,
and on an activity without any AI, never over what a teacher wrote or a student started on."""

import re

import pytest
import yaml

from app.modules.course_management import bank_stances, practice
from app.modules.course_management.repositories import Activity, ActivityRevision
from app.modules.llm_runtime.contracts import OTHER_REASON_ID
from app.modules.llm_runtime.service import translation
from app.modules.platform import storage
from tests.course_management.test_activities_api import act, create_activity, draft
from tests.course_management.test_activity_expansion import (  # noqa: F401
    EDITED,
    KEPT,
    WRITTEN,
    edit,
    expand,
    revision_content,
    teacher_activity,
    tutor,
)
from tests.course_management.conftest import switch
from tests.solo_activity.test_solo_attempts_api import join

LOCALES = translation.LOCALES
TOPICS = [item.id for item in practice.load_bank()]
SCHOOL = practice.load_bank()[0]
HAN = re.compile(r"[\u4e00-\u9fff]")


@pytest.fixture(scope="module")
def written():
    return bank_stances.load(TOPICS)


# ---- the file ----


@pytest.mark.parametrize("topic", TOPICS)
def test_every_topic_is_complete_in_every_language(written, topic):
    by_locale = written[topic]
    assert set(by_locale) == set(LOCALES)
    shapes = set()
    for locale, expansion in by_locale.items():
        reasons = expansion.reasons
        assert 8 <= len(reasons) <= 12
        assert [s.id for s in expansion.stances] == [
            f"s{n}" for n in range(1, len(expansion.stances) + 1)
        ]
        assert [r.id for r in reasons] == [f"r{n}" for n in range(1, len(reasons) + 1)]
        assert OTHER_REASON_ID not in {r.id for r in reasons}
        for labels in ([s.label for s in expansion.stances], [r.label for r in reasons]):
            assert len(set(labels)) == len(labels)
            assert not {"其他", "Other", "Otro", "Otra"} & set(labels)
        texts = [expansion.tutor_goal, *expansion.probe_hints]
        texts += [t for e in [*expansion.stances, *reasons] for t in (e.label, e.description)]
        assert all(bool(HAN.search(t)) == locale.startswith("zh") for t in texts), locale
        shapes.add((len(expansion.stances), len(reasons), len(expansion.probe_hints)))
    assert len(shapes) == 1
    # Each language has its own words; the two Chinese ones may share a short label.
    assert len({e.tutor_goal for e in by_locale.values()}) == 4


def test_no_text_is_shared_between_topics(written):
    goals = [written[topic]["zh-Hant"].tutor_goal for topic in TOPICS]
    stances = [tuple(s.description for s in written[topic]["zh-Hant"].stances) for topic in TOPICS]
    assert len(set(goals)) == len(set(stances)) == len(TOPICS)


def _broken(change):
    raw = yaml.safe_load(bank_stances.STANCES_PATH.read_text(encoding="utf-8"))
    change(raw)
    return yaml.safe_dump(raw, allow_unicode=True)


@pytest.mark.parametrize(
    "change",
    [
        lambda raw: raw.pop(),  # a topic without stances
        lambda raw: raw.append(raw[0]),  # the same topic twice
        lambda raw: raw.reverse(),  # not in the bank's order
        lambda raw: raw[0].update(id="unknown"),
        lambda raw: raw[3]["tutor_goal"].pop("es"),  # one language missing
        lambda raw: raw[3]["stances"][0]["label"].update(en=" "),  # blank
        lambda raw: raw[3]["reasons"].__delitem__(slice(7, None)),  # seven reasons
        lambda raw: raw[3]["reasons"].extend(raw[4]["reasons"]),  # too many
        lambda raw: raw[3]["reasons"][0]["label"].update(en="x" * 41),  # label too long
        lambda raw: raw[3]["stances"].__delitem__(slice(1, None)),  # one stance
        lambda raw: raw[3].update(extra=1),
    ],
)
def test_a_broken_file_is_rejected(tmp_path, change):
    path = tmp_path / "stances.yaml"
    path.write_text(_broken(change), encoding="utf-8")
    with pytest.raises(ValueError):
        bank_stances.load(TOPICS, path)


def test_a_broken_file_stops_the_service_from_starting(tmp_path, monkeypatch):
    from app.classroom_app import create_app

    path = tmp_path / "stances.yaml"
    path.write_text("[]", encoding="utf-8")
    monkeypatch.setattr(bank_stances, "STANCES_PATH", path)
    with pytest.raises(ValueError):
        create_app(background=False)


# ---- a teacher's activity ----


def bank_activity(client, item=SCHOOL, locale="zh-Hant", *, ai=False, teacher_locale=None):
    teacher, course, _ = teacher_activity(client, ai=ai)
    if teacher_locale:
        set_locale(client, teacher_locale)
    text = item.text(locale)
    activity = create_activity(client, course["id"], title=text.title, scenario=text.body)
    return teacher, course, activity


def set_locale(client, locale):
    assert client.put("/api/v2/account/locale", json={"locale": locale}).status_code == 200


def labels(expansion):
    return [s["label"] for s in expansion["stances"]], [r["label"] for r in expansion["reasons"]]


def expected(item, locale):
    e = practice.bank_expansion(item, locale)
    return [s.label for s in e.stances], [*(r.label for r in e.reasons), "其他"]


def ok(response):
    assert response.status_code == 200, response.text
    return response.json()


def test_publishing_a_bank_question_needs_no_ai(client, tutor):  # noqa: F811
    calls, _ = tutor
    _, _, activity = bank_activity(client)
    view = ok(act(client, activity["id"], "publish"))
    assert labels(view["expansion"]) == expected(SCHOOL, "zh-Hant")
    assert view["has_unpublished_changes"] is False
    content = revision_content(activity["id"])
    assert content["stance_space"] == view["expansion"]["stances"]
    assert content["reason_space"] == view["expansion"]["reasons"]
    assert content["tutor_goal"] and content["probe_hints"]
    assert calls == []


def test_asking_for_the_stances_of_a_bank_question_needs_no_ai(client, tutor):  # noqa: F811
    calls, _ = tutor
    _, _, activity = bank_activity(client, ai=True)
    first = ok(expand(client, activity["id"]))["expansion"]
    assert labels(first) == expected(SCHOOL, "zh-Hant")
    # Asked again (an older page does so after publishing), it is still the bank's own.
    ok(act(client, activity["id"], "publish"))
    assert ok(expand(client, activity["id"]))["expansion"] == first
    assert calls == []


@pytest.mark.parametrize("locale", LOCALES)
def test_every_topic_publishes_from_any_language_in_the_teachers(client, tutor, locale):  # noqa: F811
    """The question may be in one language and the teacher's pages in another."""
    calls, _ = tutor
    _, course, _ = teacher_activity(client, ai=False)
    for n, item in enumerate(practice.bank()):
        teachers = LOCALES[n % 4]
        set_locale(client, teachers)
        text = item.text(locale)
        activity = create_activity(client, course["id"], title=text.title, scenario=text.body)
        view = ok(act(client, activity["id"], "publish"))
        assert labels(view["expansion"]) == expected(item, teachers), item.id
        translated = ok(client.get(f"/api/v2/activities/{activity['id']}/translations"))
        cells = [f for entry in translated["locales"] for f in entry["fields"]]
        assert len(cells) == 6 and {(f["status"], f["origin"]) for f in cells} == {
            ("ready", "bank")
        }
    assert calls == []


def test_what_the_teacher_wrote_stays(client, tutor):  # noqa: F811
    _, replies = tutor
    _, _, activity = bank_activity(client, ai=True)
    mine = ok(edit(client, activity["id"], EDITED))["expansion"]
    assert ok(act(client, activity["id"], "publish"))["expansion"] == mine
    # Asking for new ones over the teacher's own is still the AI's work, as before.
    replies.append(WRITTEN)
    assert ok(expand(client, activity["id"]))["expansion"] == KEPT


@pytest.mark.parametrize("change", ["title", "scenario"])
def test_a_changed_question_goes_to_the_ai_as_before(client, tutor, change):  # noqa: F811
    calls, replies = tutor
    _, _, activity = bank_activity(client, ai=True)
    body = {**activity["draft"], change: activity["draft"][change] + "（改）"}
    ok(client.put(f"/api/v2/activities/{activity['id']}", json=body))
    assert ok(act(client, activity["id"], "publish"))["expansion"] is None
    replies.append(WRITTEN)
    assert ok(expand(client, activity["id"]))["expansion"] == KEPT
    assert len(calls) == 1


def test_a_changed_scenario_drops_the_banks_stances(client):
    _, _, activity = bank_activity(client)
    ok(act(client, activity["id"], "publish"))
    body = {**activity["draft"], "scenario": "換了一個情境。"}
    assert ok(client.put(f"/api/v2/activities/{activity['id']}", json=body))["expansion"] is None


def test_an_activity_a_student_started_on_is_left_alone(client, tutor):  # noqa: F811
    teacher, course, activity = bank_activity(client, ai=True)
    ok(act(client, activity["id"], "publish"))
    with storage.transaction() as db:  # published before the bank had stances
        row = db.get(Activity, activity["id"])
        row.expansion = None
        revision = db.get(ActivityRevision, row.current_revision_id)
        revision.content = {
            k: v
            for k, v in revision.content.items()
            if k not in ("stance_space", "reason_space", "tutor_goal", "probe_hints")
        }
        before = (revision.id, revision.content, revision.content_hash)
    join(client, course, "student")
    assert client.post(f"/api/v2/solo/activities/{activity['id']}/attempt").status_code == 200
    switch(client, teacher)
    refused = expand(client, activity["id"])
    assert (refused.status_code, refused.json()["detail"]) == (409, "EXPANSION_LOCKED")
    assert act(client, activity["id"], "publish").status_code == 409
    with storage.transaction() as db:
        row = db.get(Activity, activity["id"])
        revision = db.get(ActivityRevision, row.current_revision_id)
        assert row.expansion is None
        assert (revision.id, revision.content, revision.content_hash) == before
    # A copy of it is a fresh draft of the same question, so it gets them.
    copied = client.post(f"/api/v2/activities/{activity['id']}/copy").json()
    body = {**copied["draft"], "starts_at": None, "ends_at": draft()["ends_at"]}
    ok(client.put(f"/api/v2/activities/{copied['id']}", json=body))
    view = ok(act(client, copied["id"], "publish"))
    assert labels(view["expansion"]) == expected(SCHOOL, "zh-Hant")


def _origins(client, activity_id):
    view = ok(client.get(f"/api/v2/activities/{activity_id}/translations"))
    return {
        (entry["locale"], f["field"]): (f["status"], f["origin"])
        for entry in view["locales"]
        for f in entry["fields"]
    }


def test_the_translations_come_with_every_way_of_saving_a_bank_question(client):
    """No AI anywhere: a new draft, a saved draft, a copy, a new name on a live activity."""
    _, course, created = bank_activity(client)
    assert set(_origins(client, created["id"]).values()) == {("ready", "bank")}

    saved = create_activity(client, course["id"])
    text = SCHOOL.text("zh-Hant")
    body = {**saved["draft"], "title": text.title, "scenario": text.body}
    ok(client.put(f"/api/v2/activities/{saved['id']}", json=body))
    assert set(_origins(client, saved["id"]).values()) == {("ready", "bank")}

    copied = client.post(f"/api/v2/activities/{saved['id']}/copy").json()
    assert set(_origins(client, copied["id"]).values()) == {("ready", "bank")}

    named = create_activity(client, course["id"], title="我的題目", scenario=text.body)
    ok(act(client, named["id"], "publish"))
    assert ("ready", "bank") not in _origins(client, named["id"]).values()
    ok(client.patch(f"/api/v2/activities/{named['id']}", json={"title": text.title}))
    assert set(_origins(client, named["id"]).values()) == {("ready", "bank")}
