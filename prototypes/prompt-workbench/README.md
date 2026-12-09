# prompt 工作台（開發專用，只在本機）

依 Figma「prompt 工作台」畫好的版面做的獨立 web app。**不屬於 socrates 主系統**：
不 import 它的程式、不碰它的資料庫，只用 Python 標準函式庫，只聽 `127.0.0.1`。

## 跑起來

```bash
python3 server.py                    # 讀 data/sample 的 prompt 快照，完全獨立
python3 server.py --root ../../backend    # 改讀主系統目前的 prompt（唯讀）
python3 server.py --root ../../backend --write   # 寫回時才真的改原檔（先備份）
python3 server.py --root ../../backend --share <IP>   # 分享：只聽這個 IP（例如 ZeroTier），見下面
```

打開 http://127.0.0.1:8765 。測試：`python3 -I -m unittest discover -s tests`

## 做了什麼

| 畫面 | 內容 |
|---|---|
| 單次呼叫 | 4 段 prompt 逐段編輯（改過的句子黃底標出、和檔案的逐句差異；**每個句號後自動換行**，只是顯示，複製和寫回的都是原文）、context（題庫 30 題／載入檔案／手動）、**開始測試**（⌘↵）、對話（Tab 採用灰字、送出這句）、檢視（判定與檢查／送給模型的／模型回傳的） |
| 點泡泡 | 單次呼叫：下方「檢視」框直接切到那一輪（不彈窗）。整段重播：彈出 A、B 並排的檢視 |
| AI 設定（右上） | 服務（示範／Anthropic／**OpenRouter**／OpenAI 相容）、模型、API 金鑰（輸入框不回填，只顯示「已儲存」）、進階：回答上限、思考上限、思考強度、base URL；測試連線 |
| 整段重播 | A＝檔案目前的 prompt、B＝你改過的。**一次一輪、先 A 再 B**：「開始重播」送第 1 句，之後按送出才送下一輪。勾「兩邊輸入同步」＝一個「送出（先 A 再 B）」；不勾＝兩個框各自獨立，「送出到 A」「送出到 B」。框留空就送預設的下一句（照學生台詞往下走）。逐輪對照；點泡泡 → A、B 並排只列不一樣的，並改成共用一個輸入框從那輪接著跑 |
| 角色地圖 | 19 個角色各由哪幾段組成、各段字數（讀 `programs.json` 與 `ROUTER.json` 算出，不是手填）、各角色的送出前檢查 |
| 寫回檔案 | 寫回前自動檢查 4 項（等同 `validate_programs` 精簡版）＋逐句差異；確認後才寫 |
| 錯誤提示 | 回傳格式不對、送出前檢查沒過、沒有模型連線／金鑰被拒、匯入失敗、送出中（可取消） |

## 重要的行為

- **數字都是程式算的**：字數、檢查結果都由 `checks.py` 算，不經過模型。檢查包含 `screen_input`、`no_leak`（連續 14 字照抄鐵則／模板）、`pull_back`、`script`（引號外簡體字）、`citations`（引用的原話要在學生說過的話裡）、80 字以內、全文一個問號。
- **送給模型的 system** 和主系統 `compile_program` 一樣組法：L1、L2、socratic、template 依序，段與段空一行。工作台另外附一段「輸出格式」讓模型回 JSON，會在「送給模型的」分頁分開標示，不算 prompt。
- **示範模式**（預設，沒填金鑰）：回覆是固定規則產生的示意資料，**不看 prompt 內容**，所以 A、B 重播會一樣。要比較 prompt，請在 AI 設定選服務並填金鑰。
- **寫回預設不碰原檔**：沒加 `--write` 時，寫到 `./writeback/<時間>/`，路徑和 `--root` 一樣。
- 金鑰存在 `data/settings.json`（權限 600，已在 `.gitignore`）；沒存時會讀環境變數 `ANTHROPIC_API_KEY`／`OPENROUTER_API_KEY`／`OPENAI_API_KEY`。
- **OpenRouter**：走 `/chat/completions`，模型名稱要連廠商一起寫（例如 `anthropic/claude-sonnet-5.5`）。思考上限會送成 `reasoning.max_tokens`，沒填時才送思考強度（OpenRouter 二選一）。帳戶餘額少時，「回答上限」太大會被 402 擋下（它先預留最大費用），調低即可。
- **分享（`--share <IP>`）**：只聽指定 IP、啟動時產生一次性 token（連結最後的 `?t=…`）、**唯讀**（不能改設定、不能寫回）、**只能跑示範模式**（不會用到你的 API 金鑰）；不能和 `--write` 一起用。token 走明文 http，只適合信任的網路。
- 後端會檢查 `Host`／`Origin`，不是 localhost（或 `--share` 指定的 IP）的請求一律 403。

## 還沒做（對照 Figma）

- `policy.py` 的「程式判斷：繼續追問／進確認」：那是主系統的邏輯，這裡沒移植，避免兩邊各寫一份而不一致。
- 「這次改用其他模型」的單次覆蓋：目前只有 AI 設定全域設定。
- 整段重播點泡泡仍是彈出視窗（設計稿 4b／4c）。
- **實測過的連線**：OpenRouter（`anthropic/claude-sonnet-5.5`，真金鑰，單次呼叫與逐輪重播）。Anthropic 直連、OpenAI 相容兩條路徑只用本機假伺服器驗證過，**還沒用真金鑰實測**；Anthropic 的思考上限（extended thinking）也只驗證到請求內容。

## 推上去之前

- `data/sample/` 是從 socrates `backend` 複製的 prompt 快照（約 170 KB，含鐵則與 program 模板）。如果要推到對外的 repo，請先確認這些內容能公開；不能的話把 `data/sample` 加進 `.gitignore`，改成使用者自己用 `--root` 指到主系統。
- `data/settings.json`（金鑰）、`data/backups/`、`writeback/` 都已在 `.gitignore`。
