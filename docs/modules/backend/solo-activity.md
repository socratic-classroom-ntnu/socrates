# Solo Activity（單人活動）（後端）

學生在課程活動裡一對一跟蘇格拉底逐題對話：確認、不太對、改變立場、進度與教師統計。

<!-- module-map:begin -->
## Scope（由 docs/modules/modules.json 產生；邊界 ✅）

- 端：後端；default owner：後端開發團隊
- 可依賴的模組：platform、identity-access、course-management、ai-providers、llm-runtime

檔案範圍：
- `backend/app/modules/solo_activity/`

契約：
- 雷達圖（產生型別 ✅（GET／PATCH /solo/activities/{id}/radar；分組課 GET /groups/classrooms/{id}/questions/{index}/radar））
- 語音模式（WebSocket /solo/attempts/{id}/voice）（手寫型別（WebSocket 不在 OpenAPI）；取代原本的 TTS 列：Gemini Live 直接出聲、學生開口就停（interrupted），不另做文字→音訊）
- 單人活動（/solo/*）（產生型別 ✅）

## 待清違規（scripts/check_modules.py 讀出；修好後從 violations.json 刪掉那一行）

- 無

## 待清項（源頭修正，做完從這裡刪掉）

- 無
<!-- module-map:end -->

## 雷達圖

- `GET /solo/activities/{id}/radar`（課程擁有者）：只算目前版本、已完成且留有最終統整的作答。
  - 15 人以上且本機 embedding 模型在：`normalized_text` → `ai_providers.embed()` → PCA（最多 5 軸，每軸至少解釋 10% 的差異，不夠的不出）→ 每軸兩端各 5 位的統整交 `radar_axis_naming` 命名 → 標準化投影值換成 0–4（全班平均＝2，每差一個標準差差 1 分，超出的壓在 0 或 4）。這條路沒有引用。
  - 不到 15 人、模型不在、或向量沒有差異：`radar_dimensions` 定 4–6 個維度 → `radar_scoring` 逐人打 0–4 並引用學生原話；引用照最終統整同一組 m1、m2… 代號，找不到原文的丟掉。打不出分的學生不列入。
  - 結果存在 `solo_radars`（每個活動一列），附來源統整的指紋；有統整新增或改變時下一次讀取重算，老師改過的軸名一併重設。
  - 沒有任何留存統整、老師沒有可用的 AI 連線、或模型兩條路都失敗：409 `RADAR_NOT_READY`。
- `PATCH /solo/activities/{id}/radar/dimensions/{index}`：老師改軸名；還沒有雷達時 409 `RADAR_NOT_READY`，index 超出時 404 `RADAR_DIMENSION_NOT_FOUND`。

## 整理我的想法

- 動作 `refresh_summary`：學生看過或聽過這個情境的整理卡、又離開（再聊聊、不太對、語音撤回）之後，每一輪回覆的整理留在 `ScenarioProgress.summary_draft`，有留著才給這個動作；按下直接用它出卡、算新的 digest，不呼叫 AI。
- 留不留由 `llm_runtime/policy.py` 的 `summary_draft_step` 決定：危險訊息、立場或理由空白時清掉；離題被拉回的那一輪維持原樣。語音連講時在背後收回、沒上過畫面也沒念過的整理不算出過卡；語音那句事後才判到危險，一樣清掉。`summary_draft` 不放進任何 view。

## 決策因素

- `GET /solo/activities/{id}/decision-factors`（課程擁有者）：只回活動**目前版本**的作答，用較早版本作答的學生不列入，也不會合併。理由清單、立場與統計都以那一版為準。
- 版本有 `reason_space` 時（`taxonomy_source` 是 `activity`）只認清單裡的理由，`factor_label` 由後端填；沒有時（`catalog`）用 `factor_catalog.py` 的 22 類，`factor_label` 是 null，由前端翻譯。「其他」的 id 固定是 `other`，前端依 id 翻譯。
- `factors` 與 `stance_space` 列出全部理由與立場，包含沒有人用到的；還沒發布的活動兩者都是空的。

## 活動結束後（C7）

- 活動一結束（`ends_at` 到了，或老師按「立即結束」）就一刀切：還沒開始的人不能開始（409 `ACTIVITY_NOT_OPEN`），已經開始的人也停在原地。
- 已開始的作答：`available_actions` 一律是 `[]`（`attempt_machine.actions_for(..., activity_ended=True)`），任何動作都回 409 `ACTIVITY_ENDED`，在存任何東西之前就擋下。`GET /solo/attempts/{id}` 與 `POST /solo/activities/{id}/attempt` 照樣回傳這段作答，學生只能讀。
- 做到一半的作答保留結束當下的 `state`，不補成 `completed`、不補寫最終統整：老師的進度頁看到的是「進行中」，雷達只算已完成且有最終統整的作答。
- 結束前已經送出、正在等 AI 的那一則：學生訊息在活動開放時就存了，AI 的回覆回來後照常寫進紀錄（Tx2 不看活動是否結束），只是之後不能再回答。
- 老師刪除課程活動後也一樣停住：`available_actions` 是 `[]`，任何動作都在存資料、呼叫 AI 之前回 404 `ACTIVITY_NOT_FOUND`；語音停下來，送 `to_typing`，`reason` 是 `unavailable`。刪除前已送出的那一則照上一條處理。

## 學生下載自己的對話

- `GET /solo/attempts/{id}/export?utc_offset=<分鐘>`：檔名的日期與「下載時間」用學生瀏覽器的時區（比 UTC 快幾分鐘，-840～840）；沒帶就用 UTC 並標明。

## 課程被刪除後

- 這門課的每段對話都當作不存在：讀取和任何動作都回 404 `SOLO_ATTEMPT_NOT_FOUND`（`practice_records.ensure_visible`）。紀錄留在資料庫。
- 正在等 AI 的回覆、查一查、雷達、出題草稿，回來時會再確認一次課程還在；已經刪除就不存也不顯示。
- 語音進行中會停下來，送 `to_typing`，`reason` 是 `unavailable`。
  - 一般課程：背景每秒問一次課程還在不在（`VoiceRelay.watch`），說話沿用 3 秒內的答案（`SEEN_SECONDS`），不必每句話都等資料庫。所以刪除後學生可能還會聽到約 1 秒；資料庫很慢或連不上時，最後一次確認過了 3 秒，就要先問到答案才繼續送字幕和新的聲音。背景問一次失敗不會中斷語音，下一秒再問。
  - 私人練習：每次送出前都問，不沿用先前的答案。
  - 兩者寫入時都在同一筆交易裡再確認一次（`service._locked_attempt`）：刪除後說的話和回覆一律不存。
- 後端不說是課程被刪、活動被刪還是被移出課程，都是同一個 404；前端回到首頁後說一次「這段對話已經不能使用，可能是老師刪除了課程或活動。」

## 同一則訊息送兩次

- `SendMessageBody.send_id` 是前端給這則訊息的編號（可省略），存在 `solo_messages.meta`。同一段作答已經有這個編號時，直接回現在的作答：不再存一則、不再呼叫 AI。編號不同或沒帶編號，就算文字一樣也是新的一則。
- 活動已結束時照樣回 409 `ACTIVITY_ENDED`。

## 查一查結果的網頁

- `GET /solo/activities/{id}/searches/{search_id}/{listed}/{position}/page`：讀某一筆結果的網頁，讓學生在站上看。`listed` 是 `experts`（專家怎麼說的卡）或 `sources`（其他查詢的網頁結果）。請求只指名「哪一次查詢、哪一份清單的第幾筆」，不收網址；只有這位學生自己在這個活動查到、已存下來的網址會被讀。別人的查詢、別的活動、沒有的那一筆都是 404 `SOLO_SEARCH_NOT_FOUND`；活動結束後是 409 `ACTIVITY_ENDED`（查詢清單的 `ended` 會先告訴畫面，結果直接連到原文）；每人每小時 60 次（`PAGES_HOURLY`）。
- 讀法與老師加連結相同（`course_management/materials.py` 的 `read_link`）：只連公開位址、每次轉址都再檢查、有時間上限；大小上限較小（`FOUND_PAGE_LIMIT`，6 MB）。根本沒連上（查不到名稱、連不上）才自動再試一次。內容不存。
- 解析網頁同時最多 2 頁（每個 process，`FOUND_PARSERS`），用自己的執行緒；連等待超過 15 秒回 503 `MATERIAL_BUSY`，學生可以再試。老師加連結另有一條，不會排在學生後面。
- 可不可以放進框，每次都看那一頁當下的標頭（`frame_allowed`）；網站之後改成不准嵌入，就會自動改回純文字。本站自己的網址不放進框。
- 維基百科加上 `useformat=mobile`（窄版），語言與字體沿用原連結；`m.` 網址現在會轉回寬版，所以不用。
