"""The solo tutor's summary quotes the student (PROMPT-DESIGN §3, §5): the model cites by ref, the
backend keeps only quotes that sit in this scenario's messages, located, and never hands the located
quotes back to a model."""

import json

from tests.solo_activity.test_solo_attempts_api import MET, NOT_MET, answer, do, ok, setup, start
from tests.solo_activity.test_solo_extension import EXTENSION, extension_calls, to_confirmed_view

QUOTED = {
    **MET,
    "summary": {
        **MET["summary"],
        "sources": [
            {"message_ref": "m2", "quote": "親手造成"},
            {"message_ref": "m1", "quote": "學生沒說過的話"},
            {"message_ref": "m9", "quote": "親手造成"},
        ],
    },
}


def test_the_tutor_reads_the_students_messages_by_ref_and_their_language(client, tutor):
    calls, replies = tutor
    attempt = ok(start(client, setup(client)["activity_id"]))
    replies.append(NOT_MET)
    answer(client, attempt["id"])
    replies.append(NOT_MET)
    ok(do(client, attempt["id"], "send_message", {"text": "因為是我親手造成的"}))
    context = json.loads(calls[1]["messages"][1]["content"])
    assert context["student_messages"] == [
        {"ref": "m1", "text": "不能主動害人"},
        {"ref": "m2", "text": "因為是我親手造成的"},
    ]
    assert context["output_locale"]


def test_the_summary_keeps_only_quotes_found_in_the_students_messages(client, tutor):
    _, replies = tutor
    attempt = ok(start(client, setup(client)["activity_id"]))
    replies.append(NOT_MET)
    answer(client, attempt["id"])
    replies.append(QUOTED)
    view = ok(do(client, attempt["id"], "send_message", {"text": "因為是我親手造成的"}))
    assert view["state"] == "confirming"
    said = view["messages"][-2]
    assert said["text"] == "因為是我親手造成的"
    (source,) = view["candidate_summary"]["sources"]
    assert source == {"message_id": said["id"], "quote": "親手造成", "start": 4, "end": 8}


def test_a_model_never_reads_the_located_quotes_back(client, tutor):
    calls, replies = tutor
    _, _, view = to_confirmed_view(client, replies, EXTENSION, quoted=QUOTED)
    assert view["scenarios"][0]["confirmed_summary"]["sources"]
    (context,) = extension_calls(calls)
    assert "sources" not in context["confirmed"]
