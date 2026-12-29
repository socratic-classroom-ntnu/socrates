import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from alembic.util import CommandError

# 2026-10-05 合併成 0010 的 6 支。任何停在這些 revision 的資料庫都是舊名稱的 schema。
SQUASHED = ("0006", "0007", "0073_portal", "0088", "0097", "0104")


def _script() -> ScriptDirectory:
    return ScriptDirectory.from_config(Config("alembic.ini"))


def test_classroom_migration_extends_the_solo_dialogue_head() -> None:
    script = _script()

    # 單一 head：分岔會讓 `alembic upgrade head` 在部署時失敗。
    assert script.get_heads() == ["0048"]
    # 教室的 schema 接在單人對話的最後一支上，而不是另起一條鏈。
    assert script.get_revision("0010").down_revision == "9a0c1d2e3f42"
    # 題庫商店（issue #17）接在教室 schema 之後。
    assert script.get_revision("0011").down_revision == "0010"
    # 互動式 LLM 呼叫沿用同一張 audit 表，允許沒有 classroom Job 的紀錄。
    assert script.get_revision("0012").down_revision == "0011"
    # 長期課程、選課與活動版本沿用同一條 migration 鏈。
    assert script.get_revision("0013").down_revision == "0012"
    # 活動軟刪除只加一個欄位。
    assert script.get_revision("0014").down_revision == "0013"
    # 單人活動的 attempt 與訊息。
    assert script.get_revision("0015").down_revision == "0014"
    # 單人訊息的 meta（不太對的提示、改變後的立場）只加一個欄位。
    assert script.get_revision("0016").down_revision == "0015"
    # 舊單人對話的資料表在程式移除後搬進 legacy_solo_dialogue schema 保存（issue #71）。
    assert script.get_revision("0017").down_revision == "0016"
    # 活動只留單一輸入：拿掉選項、多題與附屬欄位。
    assert script.get_revision("0019").down_revision == "0018"
    # 免註冊加入的訪客帳號：kind、guest_expires_at，email 與密碼可為空。
    assert script.get_revision("0020").down_revision == "0019"
    # 單人作答的最終統整（O6）只加一個欄位。
    assert script.get_revision("0021").down_revision == "0020"
    # 課程的「允許免註冊」只加一個欄位，既有課程預設開。
    assert script.get_revision("0022").down_revision == "0021"
    # 帳號的學生／老師角色（account_role），和課程、教室裡的 role 是兩件事。
    assert script.get_revision("0023").down_revision == "0022"
    # 學生「我的對話」：私人課程屬於哪位學生、活動來自題庫哪一題。
    assert script.get_revision("0024").down_revision == "0023"
    # 0023 讓既有帳號都成了學生；擁有課程、劇本或開過教室的帳號補回老師。
    assert script.get_revision("0025").down_revision == "0024"
    # 單人活動的雷達：一張新表，每個活動一列，存最後一次算出的結果。
    assert script.get_revision("0026").down_revision == "0025"
    # 活動名稱與情境描述分成兩欄：舊的單一文字成為情境描述，名稱截到 40 字。
    assert script.get_revision("0027").down_revision == "0026"
    # 意見回饋：一張新表，截圖存在同一列。
    assert script.get_revision("0028").down_revision == "0027"
    # 後台：平台管理員欄位與功能開關表。
    assert script.get_revision("0029").down_revision == "0028"
    # 通知中心：公告與個人已讀紀錄。
    assert script.get_revision("0030").down_revision == "0029"
    # 個人設定：帳號的顯示名稱欄位，頭像存在自己的表（帳號 id 為 key）。
    assert script.get_revision("0031").down_revision == "0030"
    # 語音模式：每位學生每天用了幾秒語音（新表，不存錄音）。
    assert script.get_revision("0032").down_revision == "0031"
    # 敘述型活動的立場空間：activities 加一個欄位，發布時抄進活動版本。
    assert script.get_revision("0033").down_revision == "0032"
    # 單人訊息記下學生寫的語言：solo_messages 加一個欄位。
    assert script.get_revision("0034").down_revision == "0033"
    # 導師的旗標存在它評的那則學生訊息上：solo_messages 加一個欄位。
    assert script.get_revision("0035").down_revision == "0034"
    # 最終統整的每則引用一列：新表 solo_summary_sources。
    assert script.get_revision("0036").down_revision == "0035"
    # 後台「分析紀錄」：一張新表，每個操作或模型呼叫一列，帳號只存 hash。
    assert script.get_revision("0037").down_revision == "0036"
    # 個人題庫：新表 teacher_bank_items，並把老師既有的活動各存一份。
    assert script.get_revision("0038").down_revision == "0037"
    # 先試一次：新表 teacher_trials，私人課程分「我的對話」與「試答」兩種。
    assert script.get_revision("0039").down_revision == "0038"
    # 教師自備語音連線接在先試一次之後。
    assert script.get_revision("0040").down_revision == "0039"
    # 給學生看的資料：新表 activity_materials 與 activity_material_files（上傳的 PDF）。
    assert script.get_revision("0041").down_revision == "0040"
    # 查一查：新表 solo_searches，學生查過的資料只給他自己看。
    assert script.get_revision("0042").down_revision == "0041"
    # 哲學家怎麼看改成專家怎麼說：舊的查詢紀錄轉成專家卡片，不改 schema。
    assert script.get_revision("0043").down_revision == "0042"
    # 刪除課程：courses 加 deleted，資料留著、哪裡都看不到。
    assert script.get_revision("0044").down_revision == "0043"
    # 情境描述放寬到 1500 字（英文、西文）：個人題庫與試答紀錄各一欄。
    assert script.get_revision("0045").down_revision == "0044"
    # 自動翻譯：老師寫的文字的譯文、學生對話的譯文，各一張新表。
    assert script.get_revision("0046").down_revision == "0045"
    # 學生用過的譯文固定不變：content_translations 加 in_use。
    assert script.get_revision("0047").down_revision == "0046"
    # 題目標題放寬到 100 字（英文、西文）：個人題庫與試答紀錄各一欄。
    assert script.get_revision("0048").down_revision == "0047"


@pytest.mark.parametrize("revision", SQUASHED)
def test_a_database_left_on_a_squashed_revision_fails_loudly(revision: str) -> None:
    """Reusing an old id would let such a database think it is at head with the old names."""
    with pytest.raises(CommandError, match="Can't locate revision"):
        _script().get_revision(revision)
