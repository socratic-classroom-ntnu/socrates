"""The narrative activity's stance space and reasons: written from the narrative, edited by the
teacher, and locked into the revision on publish.

The teacher asks for a stance space (``POST /activities/{id}/expansion``), edits it (``PUT``), and
publishing copies it into the ActivityRevision with the narrative. A started attempt keeps the
revision it started on, so editing the narrative or the stance space afterwards changes nothing it
sees; once the revision is locked the stance space can no longer be changed (EXPANSION_LOCKED).
"""

import hashlib
import json

import pytest
from sqlalchemy import select

from app.modules.ai_providers import classroom_gateway
from app.modules.ai_providers.repositories import CallAudit
from app.modules.contract.service import classroom_openapi
from app.modules.course_management.repositories import Activity, ActivityRevision
from app.modules.platform import storage as storage
from tests.course_management.conftest import switch, user
from tests.course_management.test_activities_api import act, create_activity, draft
from tests.course_management.test_courses_api import create_course
from tests.solo_activity.test_solo_attempts_api import OPENING, configure_ai, join

EXPANSION = {
    "stances": [
        {
            "id": "s1",
            "label": "拉桿",
            "description": "救五個人比較重要，少一個人受害是比較好的結果。",
        },
        {"id": "s2", "label": "不拉", "description": "親手讓人死去和任其發生不同，不能主動害人。"},
    ],
    "tutor_goal": "讓學生分辨結果與行為本身的對錯。",
    "probe_hints": ["如果那個人是你的朋友，你的答案會變嗎？"],
    "reasons": [],
}
REASONS = [
    {"id": f"r{n}", "label": label, "description": f"在意{what}。"}
    for n, (label, what) in enumerate(
        [
            ("受害的人數", "最後有多少人受到傷害"),
            ("是不是親手造成", "傷害是不是出自自己的動作"),
            ("工人不知情", "被影響的人事先知不知道"),
            ("事後的自責", "自己之後能不能面對這個決定"),
            ("旁觀的責任", "什麼都不做算不算一種選擇"),
            ("每個人都一樣重", "一個人的命能不能拿來換"),
            ("法律怎麼看", "這麼做會不會要負法律責任"),
            ("還有沒有別的辦法", "時間夠不夠先警告他們"),
        ],
        start=1,
    )
]
OTHER = {"id": "other", "label": "其他", "description": "清單以外的理由。"}
# What the provider writes, and what the activity keeps of it.
WRITTEN = {**EXPANSION, "reasons": REASONS}
KEPT = {**EXPANSION, "reasons": [*REASONS, OTHER]}
EDITED = {
    **EXPANSION,
    "stances": [
        *EXPANSION["stances"],
        {"id": "s3", "label": "看情況", "description": "要看能不能先警告工人。"},
    ],
}


@pytest.fixture
def tutor(monkeypatch):
    """A scripted provider, as in the solo activity tests: each call pops the next reply."""
    calls: list[dict] = []
    replies: list = []

    async def generate(binding, messages, schema, on_delta):
        calls.append({"binding": binding, "messages": messages, "schema": schema})
        reply = replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return json.loads(json.dumps(reply)), {"provider": binding["adapter"]}

    monkeypatch.setattr(classroom_gateway, "generate", generate)
    return calls, replies


def teacher_activity(client, *, ai=True):
    teacher = user(client, "owner", account_role="teacher")
    if ai:
        configure_ai(client)
    course = create_course(client)
    activity = create_activity(client, course["id"])
    return teacher, course, activity


def expand(client, activity_id):
    return client.post(f"/api/v2/activities/{activity_id}/expansion")


def edit(client, activity_id, body):
    return client.put(f"/api/v2/activities/{activity_id}/expansion", json=body)


def revision_content(activity_id):
    with storage.transaction() as db:
        activity = db.get(Activity, activity_id)
        return db.get(ActivityRevision, activity.current_revision_id).content


def test_a_new_activity_has_no_stance_space(client):
    _, _, activity = teacher_activity(client, ai=False)
    assert activity["expansion"] is None


def test_the_stance_space_is_written_from_the_narrative(client, tutor):
    calls, replies = tutor
    _, _, activity = teacher_activity(client)
    replies.append(WRITTEN)
    response = expand(client, activity["id"])
    assert response.status_code == 200, response.text
    assert response.json()["expansion"] == KEPT
    context = json.loads(calls[0]["messages"][1]["content"])
    assert context["narrative"] == draft()["scenario"]
    assert context["output_locale"]
    # Asking again writes a new one; the teacher keeps whichever they last asked for.
    replies.append({**EDITED, "reasons": REASONS[:6]})
    again = expand(client, activity["id"]).json()["expansion"]
    assert again == {**EDITED, "reasons": [*REASONS[:6], OTHER]}


def test_without_a_connection_nothing_is_written(client, tutor):
    calls, _ = tutor
    _, _, activity = teacher_activity(client, ai=False)
    response = expand(client, activity["id"])
    assert response.status_code == 424
    assert response.json()["detail"] == "EXPANSION_UNAVAILABLE"
    assert calls == []
    assert client.get(f"/api/v2/activities/{activity['id']}").json()["expansion"] is None


def test_a_failed_call_keeps_the_stance_space_the_teacher_had(client, tutor):
    _, replies = tutor
    _, _, activity = teacher_activity(client)
    assert edit(client, activity["id"], EXPANSION).status_code == 200
    replies.append(RuntimeError("provider down"))
    response = expand(client, activity["id"])
    assert response.status_code == 424
    assert response.json()["detail"] == "EXPANSION_UNAVAILABLE"
    assert client.get(f"/api/v2/activities/{activity['id']}").json()["expansion"] == EXPANSION


def test_a_narrative_saved_while_writing_keeps_the_old_stance_space_out(client, monkeypatch):
    """The call can take two minutes. A stance space written from a narrative the teacher has
    since replaced describes the wrong story, so it is not kept (EXPANSION_STALE)."""
    _, _, activity = teacher_activity(client)
    assert edit(client, activity["id"], EXPANSION).status_code == 200

    async def generate(binding, messages, schema, on_delta):
        # The teacher saves a new narrative while the stance space is being written.
        with storage.transaction() as db:
            row = db.get(Activity, activity["id"])
            row.draft = {**row.draft, "scenario": "改過的敘述：電車改成救護車。"}
        return json.loads(json.dumps(WRITTEN)), {"provider": binding["adapter"]}

    monkeypatch.setattr(classroom_gateway, "generate", generate)
    response = expand(client, activity["id"])
    assert response.status_code == 409
    assert response.json()["detail"] == "EXPANSION_STALE"
    assert client.get(f"/api/v2/activities/{activity['id']}").json()["expansion"] == EXPANSION


def test_the_teacher_edits_the_stance_space(client):
    _, _, activity = teacher_activity(client, ai=False)
    response = edit(client, activity["id"], EXPANSION)
    assert response.status_code == 200, response.text
    assert response.json()["expansion"] == EXPANSION
    duplicate = {**EXPANSION, "stances": [EXPANSION["stances"][0]] * 2}
    assert edit(client, activity["id"], duplicate).status_code == 422
    assert (
        edit(client, activity["id"], {**EXPANSION, "stances": EXPANSION["stances"][:1]}).status_code
        == 422
    )


def test_saving_the_draft_keeps_the_stance_space(client):
    _, _, activity = teacher_activity(client, ai=False)
    edit(client, activity["id"], EXPANSION)
    body = draft(title="改過的標題")
    response = client.put(f"/api/v2/activities/{activity['id']}", json=body)
    assert response.status_code == 200, response.text
    assert response.json()["expansion"] == EXPANSION


def test_a_new_narrative_clears_the_stance_space_it_was_not_written_for(client):
    """Review on #257: a stance space written, then a new narrative saved and published, paired
    the new narrative with the old stances, goal and hints."""
    _, _, activity = teacher_activity(client, ai=False)
    edit(client, activity["id"], EXPANSION)
    body = draft(scenario="電車駛向五名工人，你可以推下橋上的一個人擋住它。")
    response = client.put(f"/api/v2/activities/{activity['id']}", json=body)
    assert response.status_code == 200, response.text
    assert response.json()["expansion"] is None
    assert act(client, activity["id"], "publish").status_code == 200
    content = revision_content(activity["id"])
    assert content["scenario"] == body["scenario"]
    assert "stance_space" not in content
    assert "tutor_goal" not in content


def test_only_the_course_teacher_reaches_the_stance_space(client):
    _, course, activity = teacher_activity(client, ai=False)
    join(client, course, "student")
    assert edit(client, activity["id"], EXPANSION).status_code == 404
    assert expand(client, activity["id"]).status_code == 404


def test_publish_locks_the_stance_space_into_the_revision(client):
    _, _, activity = teacher_activity(client, ai=False)
    edit(client, activity["id"], EXPANSION)
    assert act(client, activity["id"], "publish").status_code == 200
    content = revision_content(activity["id"])
    assert content["scenario"] == draft()["scenario"]
    assert content["stance_space"] == EXPANSION["stances"]
    assert content["tutor_goal"] == EXPANSION["tutor_goal"]
    assert content["probe_hints"] == EXPANSION["probe_hints"]
    view = client.get(f"/api/v2/activities/{activity['id']}").json()
    assert view["has_unpublished_changes"] is False


def test_an_activity_without_a_stance_space_still_publishes(client):
    _, _, activity = teacher_activity(client, ai=False)
    assert act(client, activity["id"], "publish").status_code == 200
    assert "stance_space" not in revision_content(activity["id"])


def test_editing_after_publish_waits_for_the_next_publish(client):
    _, _, activity = teacher_activity(client, ai=False)
    edit(client, activity["id"], EXPANSION)
    act(client, activity["id"], "publish")
    view = edit(client, activity["id"], EDITED).json()
    assert view["has_unpublished_changes"] is True
    assert revision_content(activity["id"])["stance_space"] == EXPANSION["stances"]
    act(client, activity["id"], "publish")
    assert revision_content(activity["id"])["stance_space"] == EDITED["stances"]


def test_a_stance_space_that_arrives_after_publishing_shows_as_unpublished(client, tutor):
    """The page stops waiting and publishes; the call still finishes on the server. Students keep
    the published version, and publishing again takes the late stance space in."""
    _, replies = tutor
    _, _, activity = teacher_activity(client)
    assert act(client, activity["id"], "publish").status_code == 200
    replies.append(WRITTEN)
    late = expand(client, activity["id"])
    assert late.status_code == 200, late.text
    assert late.json()["has_unpublished_changes"] is True
    assert "stance_space" not in revision_content(activity["id"])
    assert act(client, activity["id"], "publish").status_code == 200
    assert revision_content(activity["id"])["stance_space"] == EXPANSION["stances"]
    view = client.get(f"/api/v2/activities/{activity['id']}").json()
    assert view["has_unpublished_changes"] is False


def publish_version(client, activity_id, version):
    return client.post(f"/api/v2/activities/{activity_id}/publish", json={"draft_version": version})


@pytest.mark.parametrize(
    "change", [{"scenario": "只想存草稿的新情境。"}, {"title": "改過的標題"}, {"ends_at": 4e9}]
)
def test_publish_refuses_a_draft_the_teacher_has_changed_since(client, change):
    """The page waits up to two minutes for the reasons before it publishes. A draft saved
    meanwhile (another tab) was never meant for the students."""
    _, _, activity = teacher_activity(client, ai=False)
    url = f"/api/v2/activities/{activity['id']}"
    pressed = client.get(url).json()["draft_version"]
    assert client.put(url, json=draft(**change)).status_code == 200
    refused = publish_version(client, activity["id"], pressed)
    assert refused.status_code == 409
    assert refused.json()["detail"] == "ACTIVITY_DRAFT_CHANGED"
    view = client.get(url).json()
    assert (view["status"], view["revision"]) == ("draft", None)
    assert publish_version(client, activity["id"], view["draft_version"]).status_code == 200


def test_the_draft_version_follows_the_draft_only(client):
    _, _, activity = teacher_activity(client, ai=False)
    version = activity["draft_version"]
    assert edit(client, activity["id"], EXPANSION).json()["draft_version"] == version
    published = publish_version(client, activity["id"], version)
    assert published.status_code == 200, published.text
    # Publishing again with the reasons written since goes on: the draft is the same one.
    assert published.json()["draft_version"] == version
    assert publish_version(client, activity["id"], version).status_code == 200


def test_a_late_stance_space_is_no_lost_change_once_a_student_has_started(client, tutor):
    """The edit went live before the reasons were written. If a student starts before they are
    published too, they can never go in; nothing the teacher typed is waiting."""
    teacher, course, activity = teacher_activity(client)
    act(client, activity["id"], "publish")
    tutor[1].append(WRITTEN)
    assert expand(client, activity["id"]).json()["has_unpublished_changes"] is True
    join(client, course, "student")
    assert client.post(f"/api/v2/solo/activities/{activity['id']}/attempt").status_code == 200
    switch(client, teacher)
    view = client.get(f"/api/v2/activities/{activity['id']}").json()
    assert view["locked"] is True
    assert view["has_unpublished_changes"] is False


@pytest.mark.parametrize("ids", [["a1", "reason1", "life"], ["r3", "r1", "r2"], ["r1", "r01", "7"]])
def test_reason_ids_are_renumbered_before_they_are_kept(client, tutor, ids):
    """The filter that keeps codes out of a reply only knows r1, r2, …; a model may write others."""
    written = [{**r, "id": i} for r, i in zip(REASONS[:3], ids, strict=True)]
    _, _, activity = teacher_activity(client)
    tutor[1].append({**WRITTEN, "reasons": [*written, OTHER, *REASONS[3:]]})
    kept = expand(client, activity["id"])
    assert kept.json()["expansion"]["reasons"] == KEPT["reasons"]
    saved = edit(client, activity["id"], {**EXPANSION, "reasons": written})
    assert saved.json()["expansion"]["reasons"] == [*REASONS[:3], OTHER]


def test_a_list_kept_before_renumbering_still_publishes_as_it_was(client):
    old = {**EXPANSION, "reasons": [{**REASONS[0], "id": "a1"}, {**REASONS[1], "id": "b2"}, OTHER]}
    _, _, activity = teacher_activity(client, ai=False)
    with storage.transaction() as db:
        db.get(Activity, activity["id"]).expansion = old
    act(client, activity["id"], "publish")
    assert revision_content(activity["id"])["reason_space"] == old["reasons"]
    view = client.get(f"/api/v2/activities/{activity['id']}").json()
    assert view["expansion"] == old
    assert view["has_unpublished_changes"] is False


def test_a_started_attempt_keeps_its_narrative_and_stance_space(client, tutor):
    teacher, course, activity = teacher_activity(client)
    edit(client, activity["id"], EXPANSION)
    act(client, activity["id"], "publish")
    join(client, course, "student")
    started = client.post(f"/api/v2/solo/activities/{activity['id']}/attempt")
    assert started.status_code == 200, started.text
    switch(client, teacher)
    locked = edit(client, activity["id"], EDITED)
    assert locked.status_code == 409
    assert locked.json()["detail"] == "EXPANSION_LOCKED"
    assert expand(client, activity["id"]).json()["detail"] == "EXPANSION_LOCKED"
    body = draft(scenario="另一段敘述")
    assert client.put(f"/api/v2/activities/{activity['id']}", json=body).status_code == 409
    content = revision_content(activity["id"])
    assert content["scenario"] == draft()["scenario"]
    assert content["stance_space"] == EXPANSION["stances"]


def test_a_copy_keeps_the_stance_space(client):
    _, _, activity = teacher_activity(client, ai=False)
    edit(client, activity["id"], EXPANSION)
    copied = client.post(f"/api/v2/activities/{activity['id']}/copy")
    assert copied.status_code == 201, copied.text
    assert copied.json()["expansion"] == EXPANSION
    with storage.transaction() as db:
        assert len(db.scalars(select(Activity)).all()) == 2


# --- The activity's own reasons (理由清單) ---


def stored_expansion(activity_id):
    with storage.transaction() as db:
        return db.get(Activity, activity_id).expansion


def add_fallback_ai(client):
    profile = client.post(
        "/api/v2/provider-profiles",
        json={
            "name": "備援",
            "adapter": "openrouter",
            "default_model": "fallback-default",
            "credential": "sk-or-fallback",
        },
    )
    assert profile.status_code == 200, profile.text
    settings = client.get("/api/v2/ai-settings/account").json()
    body = {
        "default_profile_id": settings["default_profile_id"],
        "fallback_profile_id": profile.json()["id"],
        "model_matrix": settings["model_matrix"],
    }
    assert client.put("/api/v2/ai-settings/account", json=body).status_code == 200
    return profile.json()["id"]


@pytest.mark.parametrize(
    "reasons",
    [
        [],
        REASONS[:5],
        # The model's own 「其他」 does not count towards the six.
        [*REASONS[:5], OTHER],
    ],
)
def test_too_few_reasons_move_on_to_the_next_connection(client, tutor, reasons):
    calls, replies = tutor
    _, _, activity = teacher_activity(client)
    fallback = add_fallback_ai(client)
    replies.extend([{**EXPANSION, "reasons": reasons}, WRITTEN])
    response = expand(client, activity["id"])
    assert response.status_code == 200, response.text
    assert response.json()["expansion"] == KEPT
    assert len(calls) == 2
    assert calls[1]["binding"]["profile_id"] == fallback
    with storage.transaction() as db:
        states = [
            (row.metadata_json["state"], row.metadata_json.get("reason_code"))
            for row in db.scalars(select(CallAudit)).all()
            if row.metadata_json.get("endpoint") == "activity.expansion"
        ]
    assert sorted(states, key=str) == [("FAILED", "TOO_FEW_REASONS"), ("READY", None)]


def test_too_few_reasons_from_every_connection_keep_what_the_teacher_had(client, tutor):
    _, replies = tutor
    _, _, activity = teacher_activity(client)
    edit(client, activity["id"], WRITTEN)
    replies.append({**EDITED, "reasons": REASONS[:5]})
    response = expand(client, activity["id"])
    assert (response.status_code, response.json()["detail"]) == (424, "EXPANSION_UNAVAILABLE")
    assert client.get(f"/api/v2/activities/{activity['id']}").json()["expansion"] == KEPT


def test_the_models_own_other_is_replaced_by_the_backends(client, tutor):
    _, replies = tutor
    _, _, activity = teacher_activity(client)
    own = {"id": "other", "label": "別的", "description": "模型自己寫的。"}
    replies.append({**EXPANSION, "reasons": [own, *REASONS]})
    assert expand(client, activity["id"]).json()["expansion"] == KEPT


def test_the_template_asks_for_reasons_that_take_no_side(client, tutor):
    calls, replies = tutor
    _, _, activity = teacher_activity(client)
    replies.append(WRITTEN)
    expand(client, activity["id"])
    system = calls[0]["messages"][0]["content"]
    for asked in ("八到十二個", "在意什麼", "不暗示哪一邊才對", "不要列「其他」"):
        assert asked in system, asked


def test_the_teacher_edits_the_reasons_and_saving_again_adds_no_second_other(client):
    _, _, activity = teacher_activity(client, ai=False)
    renamed = [{**REASONS[0], "label": "死傷人數"}, *REASONS[1:3]]
    saved = edit(client, activity["id"], {**EXPANSION, "reasons": renamed})
    assert saved.status_code == 200, saved.text
    # A teacher may keep fewer than the six a written list needs.
    assert saved.json()["expansion"]["reasons"] == [*renamed, OTHER]
    for _ in range(2):
        body = client.get(f"/api/v2/activities/{activity['id']}").json()["expansion"]
        saved = edit(client, activity["id"], body)
        assert saved.status_code == 200, saved.text
        assert saved.json()["expansion"]["reasons"] == [*renamed, OTHER]


def test_an_english_reason_name_fits_in_forty_characters(client, tutor):
    _, replies = tutor
    _, _, activity = teacher_activity(client)

    def named(label):
        return {**EXPANSION, "reasons": [{**REASONS[0], "label": label}, *REASONS[1:]]}

    longest = "Whether the workers knew about the risk!"
    assert len(longest) == 40
    for label in ("Avoiding harm to innocents", longest):
        saved = edit(client, activity["id"], named(label))
        assert saved.status_code == 200, saved.text
        assert saved.json()["expansion"]["reasons"][0]["label"] == label
    assert edit(client, activity["id"], named(longest + "!")).status_code == 422
    # The same limit holds for what the model writes.
    replies.append(named(longest + "!"))
    assert expand(client, activity["id"]).status_code == 424


def test_twelve_reasons_and_other_are_the_most(client):
    _, _, activity = teacher_activity(client, ai=False)
    many = [{**REASONS[0], "id": f"r{n}"} for n in range(1, 14)]
    full = edit(client, activity["id"], {**EXPANSION, "reasons": many[:12]})
    assert full.status_code == 200, full.text
    assert len(full.json()["expansion"]["reasons"]) == 13
    assert edit(client, activity["id"], full.json()["expansion"]).status_code == 200
    # Thirteen of the teacher's own would leave no room for 「其他」.
    assert edit(client, activity["id"], {**EXPANSION, "reasons": many}).status_code == 422
    twice = {**EXPANSION, "reasons": [REASONS[0], REASONS[0]]}
    assert edit(client, activity["id"], twice).status_code == 422


@pytest.mark.parametrize("left", [None, [], [OTHER]])
def test_an_edit_without_reasons_clears_them(client, left):
    _, _, activity = teacher_activity(client, ai=False)
    edit(client, activity["id"], WRITTEN)
    body = {k: v for k, v in EXPANSION.items() if k != "reasons"}
    if left is not None:
        body["reasons"] = left
    saved = edit(client, activity["id"], body)
    assert saved.status_code == 200, saved.text
    assert saved.json()["expansion"]["reasons"] == []
    assert "reasons" not in stored_expansion(activity["id"])


def test_publish_locks_the_reasons_into_the_revision(client):
    teacher, course, activity = teacher_activity(client)
    edit(client, activity["id"], WRITTEN)
    act(client, activity["id"], "publish")
    assert revision_content(activity["id"])["reason_space"] == KEPT["reasons"]
    view = client.get(f"/api/v2/activities/{activity['id']}").json()
    assert view["has_unpublished_changes"] is False
    # Saving the same list again is no change; another list waits for the next publish.
    assert edit(client, activity["id"], KEPT).json()["has_unpublished_changes"] is False
    fewer = {**EXPANSION, "reasons": REASONS[:7]}
    assert edit(client, activity["id"], fewer).json()["has_unpublished_changes"] is True
    assert revision_content(activity["id"])["reason_space"] == KEPT["reasons"]
    act(client, activity["id"], "publish")
    locked = [*REASONS[:7], OTHER]
    assert revision_content(activity["id"])["reason_space"] == locked
    join(client, course, "student")
    started = client.post(f"/api/v2/solo/activities/{activity['id']}/attempt")
    assert started.status_code == 200, started.text
    switch(client, teacher)
    assert edit(client, activity["id"], WRITTEN).json()["detail"] == "EXPANSION_LOCKED"
    assert revision_content(activity["id"])["reason_space"] == locked


@pytest.mark.parametrize("old_row", ["no key", "empty list"])
def test_an_activity_from_before_reasons_shows_no_unpublished_change(client, old_row):
    _, _, activity = teacher_activity(client, ai=False)
    old = {k: v for k, v in EXPANSION.items() if k != "reasons"}
    with storage.transaction() as db:
        row = db.get(Activity, activity["id"])
        row.expansion = old if old_row == "no key" else {**old, "reasons": []}
    act(client, activity["id"], "publish")
    with storage.transaction() as db:
        row = db.get(Activity, activity["id"])
        revision = db.get(ActivityRevision, row.current_revision_id)
        course_fields = {k: revision.content[k] for k in ("course_intro", "course_goals")}
        # Exactly what publish wrote before reasons existed, so the hash is the same too.
        before = {
            **row.draft,
            "stance_space": old["stances"],
            "tutor_goal": old["tutor_goal"],
            "probe_hints": old["probe_hints"],
            **course_fields,
        }
        assert revision.content == before
        raw = json.dumps(before, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
        assert revision.content_hash == hashlib.sha256(raw.encode()).hexdigest()
    view = client.get(f"/api/v2/activities/{activity['id']}").json()
    assert view["has_unpublished_changes"] is False
    # Nothing fills the reasons in for it.
    assert view["expansion"] == EXPANSION


def test_students_never_receive_the_reasons(client, tutor):
    """Reading what others may care about would answer the question for the student."""
    calls, replies = tutor
    teacher, course, activity = teacher_activity(client)
    edit(client, activity["id"], WRITTEN)
    act(client, activity["id"], "publish")
    activity_id = activity["id"]
    join(client, course, "student")
    solo = f"/api/v2/solo/activities/{activity_id}"
    started = client.post(f"{solo}/attempt")
    assert started.status_code == 200, started.text
    attempt = f"/api/v2/solo/attempts/{started.json()['id']}"
    replies.append(OPENING)
    responses = [
        started,
        client.post(f"{attempt}/send_message", json={"text": "不能主動害人"}),
        client.get(attempt),
        client.get(solo),
        client.get(f"{solo}/searches"),
        client.get(f"/api/v2/courses/{course['id']}"),
        client.get(f"/api/v2/courses/{course['id']}/activities"),
        client.get(f"/api/v2/activities/{activity_id}/join-preview"),
        client.get(f"/api/v2/activities/{activity_id}/public-preview"),
    ]
    for response in responses:
        assert response.status_code == 200, (response.request.url, response.text)
        body = response.text
        for hidden in ("reason_space", '"reasons"', *(r["label"] for r in REASONS)):
            assert hidden not in body, (response.request.url, hidden)
    # The teacher's own routes refuse a student.
    assert client.get(f"/api/v2/activities/{activity_id}").status_code == 404
    assert edit(client, activity_id, WRITTEN).status_code == 404
    # The tutor reads them to mark quotations, as the teacher's list and nowhere else.
    context = json.loads(calls[0]["messages"][1]["content"])
    assert context.pop("reason_options") == KEPT["reasons"]
    assert REASONS[0]["description"] not in json.dumps(context, ensure_ascii=False)


def test_only_the_teachers_activity_routes_can_answer_with_reasons():
    spec = classroom_openapi()
    schemas = spec["components"]["schemas"]

    def reaches_reason(node, seen):
        if isinstance(node, list):
            return any(reaches_reason(item, seen) for item in node)
        if not isinstance(node, dict):
            return False
        name = str(node.get("$ref", "")).rsplit("/", 1)[-1]
        if name == "Reason":
            return True
        if name and name not in seen:
            seen.add(name)
            if reaches_reason(schemas[name], seen):
                return True
        return any(reaches_reason(value, seen) for value in node.values())

    answering = {
        path.removeprefix("/api/v2")
        for path, operations in spec["paths"].items()
        for operation in operations.values()
        if isinstance(operation, dict) and reaches_reason(operation.get("responses", {}), set())
    }
    assert answering == {
        "/courses/{course_id}/activities",
        "/activities/{activity_id}",
        "/activities/{activity_id}/expansion",
        "/activities/{activity_id}/copy",
        "/activities/{activity_id}/{action}",
    }


def test_a_copy_keeps_the_reasons(client):
    _, _, activity = teacher_activity(client, ai=False)
    edit(client, activity["id"], WRITTEN)
    copied = client.post(f"/api/v2/activities/{activity['id']}/copy")
    assert copied.json()["expansion"] == KEPT


def test_a_new_narrative_clears_the_reasons_too(client):
    _, _, activity = teacher_activity(client, ai=False)
    edit(client, activity["id"], WRITTEN)
    body = draft(scenario="電車駛向五名工人，你可以推下橋上的一個人擋住它。")
    client.put(f"/api/v2/activities/{activity['id']}", json=body)
    act(client, activity["id"], "publish")
    assert "reason_space" not in revision_content(activity["id"])
