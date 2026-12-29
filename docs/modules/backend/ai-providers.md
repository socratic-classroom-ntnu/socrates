# AI Providers（後端）

使用者的模型供應商：金鑰加密保存、模型矩陣、路由鏈、呼叫稽核。

## 輸出額度

- `CLASSROOM_MAX_OUTPUT_TOKENS`（預設 2048）是回應本身的額度，`CLASSROOM_REASONING_MAX_TOKENS`（預設 1024）是思考的額度。
- OpenAI 類（含 OpenRouter）與 Gemini 的上限都是兩者相加；OpenRouter 另外帶 `reasoning.max_tokens`，Gemini 帶 `thinkingConfig.thinkingBudget`。Gemini 的思考也算在 `maxOutputTokens` 裡，只給輸出額度時回應會被截斷。
- **思考強度**（`reasoning.py`）：每組連線選低／中／高，存在 `provider_profiles.metadata_json` 的 `effort`；沒有值的舊連線當「中」。能調的模型每次呼叫（一般、上網搜尋、連線測試）都照它送，思考額度改用 `CLASSROOM_REASONING_EFFORT_MAX_TOKENS`（預設 8192），上限一樣是兩者相加：
  - Anthropic：`output_config.effort`，和結構化輸出的 `output_config.format` 放在一起；400 退回不帶 format 的那次也保留 effort。
  - OpenRouter：`reasoning.effort`。
  - OpenAI：Chat Completions 送 `reasoning_effort`（上限改用 `max_completion_tokens`，推理模型不收 `max_tokens`），上網搜尋的 Responses API 送 `reasoning.effort`。
  - Gemini 4：`thinkingConfig.thinkingLevel`（它不收 `thinkingBudget`，會回 400）。
- 低、中、高三級都支援的模型才算能調。OpenRouter 以模型清單的 `reasoning.supported_efforts` 為準（連線測試時查，和模型代碼一起記在 `effort_model`）；查不到，或這次呼叫用的是另一個模型時，照模型代碼判斷。其他服務都照模型代碼判斷。`openai-compatible` 一律不能調。不能調的模型照原本的送法，不帶強度。
- 直連 Anthropic（Claude）的思考也算在 `max_tokens` 裡，所以 `max_tokens` 是回應額度加 `CLASSROOM_REASONING_EFFORT_MAX_TOKENS`（預設 2048＋8192＝10240），一般呼叫與網路搜尋都一樣。請求不帶 `thinking`。呼叫端自己給的回應額度最大是 8192（AI 出題），合計 16384；Claude API 上還沒退役的模型輸出上限最低是 64K（Haiku 4.5、Opus 4.5，2026-12-25 查官方文件），調高這些設定時不要超過它，否則會回 400。API 只收到 `max_tokens` 這一個總上限；稽核的 `output_budget_tokens`、`reasoning_budget_tokens` 對 Anthropic 記的是本地的預留拆分（相加等於 `max_tokens`），不是分開的上限。思考仍可能用超過預留的 8192 而擠到回答。
- Gemini 3 仍用 `thinkingBudget`（3072／1024 實測穩定）。
- OpenRouter 回 `finish_reason: length`、Gemini 回 `finishReason: MAX_TOKENS`、Anthropic 回 `stop_reason: max_tokens` 時丟 `PROVIDER_OUTPUT_TRUNCATED`（422），和 `PROVIDER_SCHEMA_MISMATCH`（格式不合）分開。
- 網路搜尋的回答是 JSON（沒有逐段引用）時，來源只取搜尋服務真的回傳、且網址被回答寫出來的網頁。Gemini 的 groundingChunks 是 Google 的跳轉連結、標題只有網站名稱，所以先讀出跳轉指向的原文章網址（只問 `vertexaisearch.cloud.google.com`，不跟隨、8 秒內），再以完整網址比對；同一個網站的另一篇文章不算，讀不出跳轉的 chunk 只比對它自己的連結。

## 本地 embedding（雷達的向量路線）

- `service.embed(texts) -> list[list[float]]`：每段文字一個 `contracts.EMBEDDING_DIMENSIONS`（384）維、長度為 1 的向量，順序與輸入相同；空清單回空清單。餘弦相似度就是內積。
- 模型是 multilingual-e5-small，在 CPU 上跑，不用供應商金鑰；呼叫端傳原文，模型要的 `query: ` 前綴由這裡加。
- 在呼叫的執行緒上跑模型，async 程式請用 `run_in_threadpool` 呼叫。
- 模型檔不在（例如沒有附模型的開發機）時丟 `contracts.EmbeddingUnavailable`。
- 實作：onnxruntime 跑 `intfloat/multilingual-e5-small` 的 fp32 ONNX 匯出（`onnx/model.onnx`、`onnx/tokenizer.json`，MIT）。映像放在 `/opt/models/multilingual-e5-small`，`EMBEDDING_MODEL_DIR` 可以改；每個 worker 第一次呼叫時才載入。`EMBEDDING_THREADS` 設每個 worker 的模型用幾個執行緒，預設 1；worker 數 × 執行緒數要等於 pod 的 CPU 上限，超過會被節流、吞吐量少 40–50%。不要設 0：onnxruntime 會照整台節點的核心數開執行緒，不看容器的上限。
- 實測：開發機用 `python tools/embed_bench.py`；pod 的數字是核心組在叢集上用 #145 的映像掃參數量的（每組 60 秒，每個 worker 同時送 30 人一班，沒有被 OOM 砍）。

| 環境 | 執行緒 | 一份統整 p50 | 30 人一班 p50 | 載入後記憶體 | 載入時間 |
|---|---|---|---|---|---|
| 開發機（Apple M5，只供參考） | 1 | 6 ms | 約 120 ms | 1.2–1.6 GB | 0.4–0.6 s |
| 開發機（Apple M5，只供參考） | 4 | 4–5 ms | 約 85 ms | 1.6–1.7 GB | 0.3–0.4 s |

單 pod（stage 與預覽用粗體那一組：4 CPU、`WEB_CONCURRENCY=2`、`EMBEDDING_THREADS=2`，最佳吞吐量的 96%、記憶體一半）：

| CPU | worker × 執行緒 | 每秒幾班 | 每秒幾份統整 | 一班 p95 | 記憶體峰值 |
|---|---|---|---|---|---|
| 4 | 4 × 1 | 2.05 | 57.5 | 2.25 s | 4.1 GB |
| **4** | **2 × 2** | **1.97** | **48.7** | **1.31 s** | **2.0 GB** |
| 4 | 1 × 4 | 1.57 | 34.0 | 0.79 s | 1.2 GB |
| 4 | 4 × 2（超過上限） | 1.19 | 28.5 | 3.62 s | 4.4 GB |
| 2 | 2 × 1 | 1.12 | 30.4 | 2.01 s | 2.1 GB |

每個 worker 載入模型後約 0.9 GB，峰值約 1.2 GB；批次大小 8–64 差不到 5%，維持 32。映像因為附了模型，從 412 MB 變成 899 MB。

開發機的記憶體讀數每次差很多（macOS 不會馬上把釋放的記憶體還給系統），要以 pod 的數字為準。記憶體大約是模型 1.1 GB、tokenizer 0.4 GB；每個載入模型的 worker 各佔一份。

## 回覆不合格式

- 回覆是 JSON 但不合 schema 時丟 `service.ProviderSchemaMismatch`：`reason` 仍是 `PROVIDER_SCHEMA_MISMATCH`、等 30 秒，現有的呼叫端不用改；`fields` 列出每個沒過的欄位 `(路徑, 規則)`，例如 `("summary.reason_summary", "string_too_short")`、`("reply_text", "missing")`，讓 llm-runtime 能附上原因重問。只帶欄位與規則，不帶模型寫的內容（可能引用學生的話）。
- 不是 JSON 的回覆也丟 `ProviderSchemaMismatch`，`fields` 是 `[("", "json_invalid")]`：路徑空白代表整則回覆，同樣會附上原因重問。完全沒有內容的回覆仍丟一般的 `ProviderWait("PROVIDER_EMPTY_CONTENT")`。

<!-- module-map:begin -->
## Scope（由 docs/modules/modules.json 產生；邊界 ✅）

- 端：後端；default owner：後端開發團隊
- 可依賴的模組：platform、identity-access

檔案範圍：
- `backend/app/modules/ai_providers/`

契約：
- AI 供應商（/provider-profiles/*、/ai-settings/*）（產生型別 ✅）

## 待清違規（scripts/check_modules.py 讀出；修好後從 violations.json 刪掉那一行）

- 無

## 待清項（源頭修正，做完從這裡刪掉）

- 無
<!-- module-map:end -->
