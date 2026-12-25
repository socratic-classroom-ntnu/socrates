"""單人活動的 LLM 輸出 schema（docs/classroom/PROMPT-DESIGN.md）：每個各一個合格、一個不合格的樣本。"""

from copy import deepcopy

import pytest
from pydantic import BaseModel, ValidationError

from app.modules.ai_providers.provider_schema import (
    gemini_response_schema,
    openai_response_schema,
)
from app.modules.llm_runtime.contracts import (
    ActivityExpansion,
    FinalSummary,
    RadarAxisNames,
    RadarDimensions,
    RadarScores,
    ScenarioExtension,
    SoloFlags,
    SoloObservations,
    SoloTutorTurn,
    StanceClassification,
)
from app.modules.llm_runtime.policy import should_advance

FLAGS = {
    "off_topic": 0,
    "malicious_off_topic": 0,
    "danger_tendency": 0,
    "low_effort": 0,
    "gave_reason": 1,
    "used_example": 0,
    "considered_counterpoint": 0,
    "built_on_tutor": 1,
    "asked_question": 0,
    "self_corrected": 0,
}
OBSERVATIONS = {
    "has_position": True,
    "has_reason": True,
    "reason_tested": False,
    "position_shifted": False,
    "principle_label": "義務論",
    "stance_id": "s2",
}
CITED = {
    "points": [
        {
            "text": "你認為親手推人和拉桿不一樣。",
            "sources": [{"message_ref": "m3", "quote": "親手推下去就是我殺的"}],
        }
    ]
}
DIMENSION = {"name": "責任歸屬", "low_pole": "看結果", "high_pole": "看行為本身"}

VALID: dict[type[BaseModel], dict] = {
    SoloTutorTurn: {
        "reply_text": "「親手」是關鍵。對你來說，親手做和沒有阻止，差在哪裡？",
        "move": "probe",
        "observations": OBSERVATIONS,
        "flags": FLAGS,
        "summary": {
            "current_position": "不會親手推人",
            "reason_summary": "親手做和沒有阻止不一樣",
            "relevant_conditions": [],
            "unresolved_issue": "",
            "principle_note": "",
            "sources": [{"message_ref": "m3", "quote": "親手推下去就是我殺的"}],
        },
        "guard": "on_topic",
    },
    ActivityExpansion: {
        "stances": [
            {"id": "s1", "label": "拉桿", "description": "犧牲一人救五人。"},
            {"id": "s2", "label": "不拉", "description": "不主動造成任何人死亡。"},
        ],
        "tutor_goal": "釐清學生如何看待「做」與「不阻止」的差別。",
        "probe_hints": ["如果那一個人是你認識的人呢？"],
        "reasons": [
            {"id": "r1", "label": "受害的人數", "description": "在意最後有多少人受到傷害。"},
            {
                "id": "r2",
                "label": "是不是親手造成",
                "description": "在意傷害是不是出自自己的動作。",
            },
        ],
    },
    ScenarioExtension: {
        "scenario": "同樣的電車，但軌道上那一個人是你的好朋友。你會拉桿嗎？",
        "change": {
            "condition": "軌道上那個人和你的關係",
            "before": "軌道上的一個陌生人",
            "after": "軌道上的一個人是你的好朋友",
        },
        "sources": [{"message_ref": "m3", "quote": "我不認識他，所以只能看人數"}],
        "lead": "你剛剛說只能看人數。這次那一個人是你的好朋友。先別想理由，你的直覺是什麼？",
    },
    StanceClassification: {
        "stance_id": "s2",
        "confidence": "high",
        "rationale": "學生明確說不會拉桿，理由是不想親手造成死亡。",
    },
    FinalSummary: {
        **CITED,
        "trajectory": [
            {
                "stance_id": "s1",
                "position": "你一開始選擇拉桿。",
                "shift_reason": "",
                "sources": [{"message_ref": "m1", "quote": "五個人比較多"}],
            },
            {
                "stance_id": "s2",
                "position": "你後來改成不拉。",
                "shift_reason": "你發現自己在意的是誰動手。",
                "sources": [{"message_ref": "m3", "quote": "親手推下去就是我殺的"}],
            },
        ],
        "final_position": "你不會主動犧牲一個人。",
        "reasoning_style": "以行為本身判斷對錯。",
        "open_question": "如果不行動也算一種選擇呢？",
        "normalized_text": "學生從拉桿轉為不拉，關鍵在於親手造成死亡。",
    },
    RadarAxisNames: {"axes": [{**DIMENSION, "axis_index": 0}]},
    RadarDimensions: {
        "dimensions": [{**DIMENSION, "name": n} for n in ("責任", "後果", "意圖", "公平")]
    },
    RadarScores: {
        "scores": [
            {
                "dimension_index": 0,
                "score": 3,
                "sources": [{"message_ref": "m3", "quote": "親手推下去就是我殺的"}],
            }
        ]
    },
}


# (model, 為什麼不合格, 把合格樣本改壞的方式)
INVALID = [
    (SoloTutorTurn, "flag 只能是 0 或 1", lambda s: s["flags"].update(off_topic=2)),
    (SoloTutorTurn, "少一個 flag 就是失敗的回覆", lambda s: s["flags"].pop("danger_tendency")),
    (SoloTutorTurn, "observations 每欄必填", lambda s: s["observations"].pop("stance_id")),
    (SoloTutorTurn, "不接受多餘欄位", lambda s: s.update(unknown_field=1)),
    (SoloTutorTurn, "每一輪都要有統整", lambda s: s.pop("summary")),
    (ScenarioExtension, "延伸要改變條件", lambda s: s["change"].update(after="軌道上的一個陌生人")),
    (ScenarioExtension, "延伸要指出測試學生哪句話", lambda s: s.update(sources=[])),
    (ScenarioExtension, "要說出改的是哪一個條件", lambda s: s["change"].pop("condition")),
    (ScenarioExtension, "每個延伸情境都要有開場", lambda s: s.pop("lead")),
    (ScenarioExtension, "開場不可是空字串", lambda s: s.update(lead="")),
    (ScenarioExtension, "開場不超過 300 字", lambda s: s.update(lead="字" * 301)),
    (ActivityExpansion, "立場 id 不可重複", lambda s: s["stances"][1].update(id="s1")),
    (ActivityExpansion, "理由 id 不可重複", lambda s: s["reasons"][1].update(id="r1")),
    (ActivityExpansion, "理由 id 只用小寫英數", lambda s: s["reasons"][0].update(id="R-1")),
    (ActivityExpansion, "理由短名最多 40 字元", lambda s: s["reasons"][0].update(label="字" * 41)),
    (
        ActivityExpansion,
        "理由說明最多 300 字",
        lambda s: s["reasons"][0].update(description="字" * 301),
    ),
    (
        ActivityExpansion,
        "「其他」以外最多 12 個理由",
        lambda s: s.update(reasons=[{**s["reasons"][0], "id": f"r{n}"} for n in range(13)]),
    ),
    (StanceClassification, "confidence 只能是三個等級之一", lambda s: s.update(confidence="sure")),
    (FinalSummary, "trajectory 至少一步", lambda s: s.update(trajectory=[])),
    (RadarAxisNames, "同一軸不能命名兩次", lambda s: s["axes"].append(s["axes"][0])),
    (RadarDimensions, "維度至少 4 個", lambda s: s["dimensions"].pop()),
    (RadarDimensions, "維度名稱不可重複", lambda s: s["dimensions"][1].update(name="責任")),
    (RadarScores, "分數範圍 0–4", lambda s: s["scores"][0].update(score=5)),
]


@pytest.mark.parametrize("model", list(VALID), ids=lambda m: m.__name__)
def test_valid_sample_passes(model):
    model.model_validate(VALID[model])


@pytest.mark.parametrize(
    ("model", "change"),
    [(model, change) for model, _, change in INVALID],
    ids=[reason for _, reason, _ in INVALID],
)
def test_invalid_sample_fails(model, change):
    sample = deepcopy(VALID[model])
    change(sample)
    with pytest.raises(ValidationError):
        model.model_validate(sample)


# Some models (Claude Haiku) write "" where the schema says null. Asked again for "content", they
# pick a stance instead, so "" is read as no stance rather than failed.
@pytest.mark.parametrize(
    ("model", "blank", "read"),
    [
        (StanceClassification, lambda s: s.update(stance_id=""), lambda m: m.stance_id),
        (
            SoloTutorTurn,
            lambda s: s["observations"].update(stance_id=""),
            lambda m: m.observations.stance_id,
        ),
        (
            FinalSummary,
            lambda s: s["trajectory"][0].update(stance_id=""),
            lambda m: m.trajectory[0].stance_id,
        ),
    ],
    ids=["StanceClassification", "SoloTutorTurn", "FinalSummary"],
)
def test_an_empty_stance_id_means_no_stance(model, blank, read):
    sample = deepcopy(VALID[model])
    blank(sample)
    assert read(model.model_validate(sample)) is None


def test_summary_keeps_the_personal_summary_fields_and_carries_citations():
    """solo-activity reads the per-turn summary as it read PersonalTutorTurn's."""
    turn = SoloTutorTurn.model_validate(VALID[SoloTutorTurn])
    assert turn.summary.current_position == "不會親手推人"
    assert turn.summary.sources[0].message_ref == "m3"


@pytest.mark.parametrize("model", [SoloFlags, SoloObservations], ids=lambda m: m.__name__)
def test_every_flag_and_observation_is_required(model):
    assert set(model.model_json_schema()["required"]) == set(model.model_fields)


def test_solo_observations_feed_the_shared_policy():
    observations = SoloObservations.model_validate({**OBSERVATIONS, "reason_tested": True})
    assert should_advance(observations, turn_count=1)


@pytest.mark.parametrize("model", list(VALID), ids=lambda m: m.__name__)
def test_provider_schemas_build(model):
    """The OpenAI and Gemini projections build; acceptance by the real APIs is checked by evals."""
    openai_schema = openai_response_schema(model)
    gemini_schema = gemini_response_schema(model)
    assert openai_schema["additionalProperties"] is False
    assert "anyOf" not in str(gemini_schema)
