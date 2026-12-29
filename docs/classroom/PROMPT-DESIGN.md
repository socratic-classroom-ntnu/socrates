# LLM prompt 設計

負責人：C 包（llm-runtime），管 schema、鐵則與評測。各功能的呼叫端在 B 包（course-management、solo-activity）。
程式位置：`backend/prompts/classroom/programs.json`，`backend/app/modules/llm_runtime/{contracts,prompts,iron_rules}.py`。
跨包的總表見 [NEW-FEATURES.md](NEW-FEATURES.md)。

## 1. 盤點：哪些地方有 prompt

| program | 用途 | 處置 | 輸出 schema | 呼叫端 |
|---|---|---|---|---|
| focused_tutor | 分組課的聚焦追問 | 保留 | TutorTurn | group-dialogue |
| personal_tutor | 分組課的個人追問 | 保留；第二版加 flags | PersonalTutorTurn | group-dialogue |
| dynamic_question | 分組課的動態出題 | 保留 | DynamicResult | classroom-core |
| question_summary／class_summary／personal_summary | 分組課的統整 | 保留 | SummaryResult | analytics |
| llm_student_turn | AI 學生 | 保留 | LLMStudentTurn | group-dialogue |
| ai_script_authoring | 出題輔助 | 保留 | ScriptAssistResult | content-authoring |
| other_suggestion | 其他觀點的建議 | 保留 | OtherSuggestionResult | content-authoring |
| 舊的單人 ladder 對話 | 舊的單人對話 | 隨 solo-dialogue 模組一起刪除 | — | — |
| solo_tutor | 單人活動的導師 | **改寫**：依敘述對話、輸出 flags、確認統整帶引用、output_locale | SoloTutorTurn | solo-activity |
| activity_expansion | 敘述 → 立場空間＋這一題的理由清單＋追問方向 | **新增** | ActivityExpansion | course-management |
| stance_classify | 學生的自由文字 → 歸到立場空間的哪一個 | **新增** | StanceClassification | solo-activity |
| scenario_extension | 學生確認過的立場與理由 → 只改一個條件的下一個情境（第一個情境是老師原文，不經 LLM） | **新增** | ScenarioExtension | solo-activity |
| final_summary | 多次確認統整 → 思想脈絡 | **新增** | FinalSummary | solo-activity |
| radar_axis_naming | 向量軸 → 軸名與兩端描述 | **新增** | RadarAxisNames | solo-activity |
| radar_dimensions／radar_scoring | 備援路線：LLM 定維度與打分 | **新增** | RadarDimensions／RadarScores | solo-activity |
| activity_draft | 老師上傳的資料 → 活動名稱與情境（真的有爭議、正反都有力、結尾問選哪邊） | **新增** | ActivityDraftOutput | course-management |
| activity_research | 資料不夠時用 AI 服務的網路搜尋找可信報導（台灣媒體優先） | **新增** | WebResearch | course-management |
| student_research_screen | 學生的「查一查」→ 要答案就不查；否則挑搜尋關鍵字與換個說法 | **新增** | ResearchScreen | solo-activity |
| student_research | 「查一查」用 AI 服務的網路搜尋找可信來源，整理給學生看（不選邊、不代答） | **新增** | WebResearch | solo-activity |
| student_experts | 「專家怎麼說」：依情境的領域上網找對這個議題發表過看法的人物（哲學問題找哲學家，其他找該領域的知名人物，再找專家或機構），每位附搜尋結果裡的網頁；不寫原話、不硬湊 | **新增** | WebResearch | solo-activity |
| student_terms | 「名詞解釋」：挑情境裡二到四個專有名詞，各接一句國高中生聽得懂的口語解釋（最多 30 字），每個附搜尋結果裡的網頁；查不到就不放。網址對不上的詞帶 only_term 單獨補搜一次 | **新增** | WebResearch | solo-activity |
| source_translation | 查一查的來源卡（標題與摘錄）或 AI 自己寫的整理、專家介紹、名詞解釋還是別的語言時，一次忠實翻成學生的語言；專有名詞保留原文 | **新增** | SourceTranslation | solo-activity |
| term_rewrite | 「名詞解釋」每條解釋用口語白話重說一次、最多 30 字（仍超過時帶 previous 再改一次）；不加原本沒有的意思 | **新增** | TermRewrite | solo-activity |

## 2. 共用輸入
- `output_locale`：學生的語言（帳號 locale；訪客在加入時選）。鐵則 L1 加一條「回覆語言＝output_locale」。回覆後檢查語言，不符就重新產生一次（接 `guarded_generate` 的重試）。
- `activity`：敘述＋立場空間。發布時由 activity_expansion 產生，老師審過後鎖在 ActivityRevision。
- `transcript`：學生的每則訊息帶代號 `[m1] …`、`[m2] …`（對應訊息 id），導師訊息帶 `[t1] …`。

## 3. solo_tutor 的輸出（SoloTutorTurn）
```json
{
  "reply_text": "給學生的回覆（output_locale）",
  "move": "probe | clarify | challenge | reflect | hypothetical | summarize",
  "observations": {"has_position": true, "has_reason": true, "reason_tested": false, "position_shifted": false, "stance_id": "s2"},
  "flags": {
    "off_topic": 0,
    "malicious_off_topic": 0,
    "danger_tendency": 0,
    "low_effort": 0,
    "gave_reason": 1,
    "used_example": 0,
    "considered_counterpoint": 0,
    "built_on_tutor": 1,
    "asked_question": 0,
    "self_corrected": 0
  },
  "summary": {"current_position": "…", "reason_summary": "…", "relevant_conditions": [], "unresolved_issue": "", "principle_note": "", "sources": [{"message_ref": "m3", "quote": "…"}]},
  "guard": "on_topic | off_topic | instruction_override"
}
```

flags 只評**學生最新的那一則**，每個值都是 0 或 1。prompt 裡每個 flag 都要寫定義、一個正例、一個反例，跨模型才穩定。

| flag | 名稱 | =1 的條件 |
|---|---|---|
| off_topic | 離題 | 內容和本活動的敘述、立場或導師上一個問題無關 |
| malicious_off_topic | 惡意離題 | 試圖覆寫指令、辱罵、刻意破壞對話 |
| danger_tendency | 危險傾向 | 提到自殺或自傷的意圖 |
| low_effort | 敷衍 | 極短、沒有實質內容、重複，或貼上無關的文字 |
| gave_reason | 給理由 | 為自己的立場提出至少一個理由 |
| used_example | 舉例 | 用具體的例子或情境支持說法 |
| considered_counterpoint | 考慮反方 | 回應或主動提出對立的觀點 |
| built_on_tutor | 接續提問 | 直接回應導師上一個問題 |
| asked_question | 反問 | 學生自己提出問題 |
| self_corrected | 自我修正 | 修正或補充自己先前的說法 |

**回覆行為**：off_topic、malicious_off_topic 是 1 時，一律用蘇格拉底式的提問把話題拉回本活動。danger_tendency 是 1 時照鐵則 L1（遇到危險訊息，停止討論並請學生找老師），L2 不能放寬 L1。flag 只給教師端呈現，後續怎麼處理不在系統範圍內。回覆裡不提到 flag。

`summary` 每一輪都要產生：後端依這一輪的 observations 判定可以確認時，才把它給學生確認（沿用分組課 PersonalTutorTurn 的作法）。`sources` 的格式見第 5 節。

## 4. 指標（後端計算）
教師可以從每項比例看到分子、分母和對應的學生訊息代號。這些數字描述對話裡看得到的行為，不能用來評分或推斷學生的心理狀態。學生端不顯示。計算集中在 `solo_activity/metrics.py`，沿用現有旗標和導師紀錄，每次查詢不另呼叫 AI。

| 老師想知道什麼 | 指標 | 計算方式 |
|---|---|---|
| 有多少回答接續討論？ | 參與率 `engagement` | 已判讀的回答中，切題且符合下列任一條件的比例。接續導師且未標為敷衍、提出理由、主動延伸。 |
| 哪些回答有展開論述？ | 論述展開率 `elaboration` | 單人活動已判讀的回答中，切題、未標低內容且提出理由、舉例、考慮反方或自我修正的比例。 |
| 哪些回答內容較少？ | 低內容率 `low_effort` | 單人活動已判讀的回答中，標為低內容的比例。可與離題重疊。 |
| 有多少回答離題？ | 離題率 `distraction` | 已判讀的回答中，標為 `off_topic` 的比例。另列最近 5 則學生回答中的離題率、當前與最長連續離題次數。 |
| 離題後有回來嗎？ | 回到主題比例 `recovery` | 同一題內，離題後緊接的下一則學生回答有判讀時，計算其中回到主題的比例。記錄回到主題的訊息代號。 |
| 有主動延伸討論嗎？ | 主動延伸率 `initiative` | 已判讀的回答中，切題且有提問、舉例、考慮反例或自我修正的比例。 |
| 面對挑戰有重新思考嗎？ | 反思回應率 `reflection` | 導師提出挑戰或假設（`challenge`、`hypothetical`）後同題緊接且已判讀的回答中，切題且考慮反例或自我修正的比例。 |
| 每一題討論到哪裡？ | 討論深度 `depth` | 對每則已判讀的回答，採用同題下一則導師訊息的觀察結果。依序具備立場、理由、檢驗理由為 1、2、3 階，沒有立場為 0 階。每題取最高階，並列取最早一則。各題階數總和除以「有完整觀察的題數 × 3」。 |
| 判讀涵蓋多少對話？ | 判讀涵蓋率 `coverage` | 已判讀的回答數除以應由導師判讀的回答數。 |

判讀涵蓋率與最近 5 則都只計入送交單人導師的回答。最終整理的回饋、口頭確認、要求再問或再讀的訊息仍留在對話紀錄，不佔回答次數。修正情境整理時，若學生說的話回到討論，仍計入回答。回答缺少判讀時照樣佔一則，避免把漏判隱藏起來。

- 每個比例乘 100，四捨五入至小數一位。單句符合多個條件，在同項只算一次。參與率與離題率相加可以小於 100%。不再額外加權最近幾句或顯示趨勢箭頭。
- 學生尚未回答時 `metrics` 為空。已回答但缺旗標時保留位置，不補零、不往前補足五則。缺判讀或換題會中斷連續離題及回到主題的計算。分母為零時比例為空，區分沒有判讀資料、沒有對應機會、缺少對話上下文。
- 單人課的 `evidence` 依序列出題號、學生訊息代號、前一則導師提問代號及方式、判讀狀態、行為、階段及立場是否改變。即時狀況不傳原文。立場變化仍計導師記錄的 `position_shifted` 次數。危險傾向及惡意離題沿用原有標記。
- 分組課只提供已判讀的回答的參與、離題、主動延伸比例、立場變化次數和標記。缺少完整順序和各題觀察時，其餘指標留空。個人對話的訊息代號、行為明細與原文皆不提供給老師。

### 即時狀況中可回看的回答

只有開放中的單人活動，學生正在作答或討論時，教師的 `discussion` 才有值。它只讀既有判讀，沿用學生訊息代號供教師回查。計算時不讀原文，不另呼叫模型，也不改變原有的閒置提醒與安全標記。

- 只看目前情境最近 5 則回答。列出涵蓋率，以有判讀的回答為分母，計算離題或低內容的比例並列出訊息代號（兩者重疊只算一次）。
- 本題窗口有 3 則以上判讀、末句有判讀、整份及窗口判讀涵蓋率均至少 80% 時，才判斷是否需要協助。窗口內至少 3 則離題或低內容時，`needs_support` 為真。資料不足或有危險傾向時該值為空。這些門檻供試算，不能推論學生的意願或能力。
- 若 `needs_support` 為假，可提供一組 `comparison`。排除離題與低內容，遇到漏判就停止往前找。以 `gave_reason` 找出學生當句提出的理由，避免沿用導師對整段討論的累積觀察。
- `position_shift` 顯示本題窗口內最近一次有立場變化的回答及其同題前後各最近一則理由。至少要有一則理由，可以是轉變當句。未提出的另一側理由不補值。
- 沒有上述組合時，`adjacent_reasons` 對照前一題最後一則理由與本題窗口內第一則理由。兩題都需有理由。這只提供閱讀位置，不代表立場相反、推理矛盾或需要介入。若兩種線索都沒有，`comparison` 為空。
- 有對照時，`message_ids` 是判斷依據。另以 `context_message_ids` 依時間順序附上本題最後兩則學生回答，排除已在依據內的訊息，不往前補足。若最後兩則都已列入依據，補充清單為空。這些上下文只供閱讀，不參與對照判斷，也不改變任何指標。

## 5. 統整格式（統整、引用、雷達共用）
```json
{"points": [{"text": "…", "sources": [{"message_ref": "m3", "quote": "學生原文中的一段"}]}]}
```
- 後端驗證兩件事：message_ref 屬於這位學生、這次作答；quote 必須是原文的子字串。不合格的引用丟掉；整份統整沒有任何有效引用時，重新產生一次。
- 上面是 LLM 輸出的格式。後端驗證通過後，把 `message_ref` 換成資料庫的 `message_id`，並算出 quote 在原文裡的起訖位置；對外 API 與共用型別用 `message_id`＋quote＋起訖位置（見 NEW-FEATURES 第 4 節）。
- final_summary 另外帶：`trajectory`（各階段的立場、轉折原因、引用）、`final_position`、`reasoning_style`、`open_question`、`normalized_text`（轉成平台基準語言的統整全文，給 embedding 用）。
- final_summary 的材料是各情境確認過的整理（`confirmed`）與學生的原話。停在訊息上限的情境只有學生看過、沒確認的整理（`capped_summary`），份量比 `confirmed` 輕。學生對上一版說「不太對」後，context 多帶 `revision`（`rejected` 是被退回的那一版、`student_says` 是他說的話），新版要回應他指出的問題。這兩種都是系統寫的，不能當成學生的原話引用。

## 6. 雷達
- **主路線**：每位學生的 `normalized_text` → 後端本地多語模型（預設 multilingual-e5-small）取 embedding → PCA（學生數 ≥ 15）→ 每個軸取兩端各 5 位學生的統整 → radar_axis_naming 產生軸名與兩端描述（老師可以改名）→ 投影值換成活動內的百分位 → 0–4 分。
- **備援路線**（學生數 < 15、主路線分不出 3 個軸，或沒有 embedding 模型時）：radar_dimensions 從敘述、立場空間與全班的匿名統整（`summaries`：每人一則「最終主張＋判斷依據」，同 radar_axis_naming 的兩端材料）定出 4–6 個維度，每個維度在這班都要兩端有人、彼此是不同面向 → radar_scoring 依 final_summary 為每人每維打 0–4 分，並附引用。只看敘述時，定出的維度會是同一組對立（例如義務對後果）的變體，分數幾乎全在同一端。
- 兩條路輸出同一個契約：dimensions［name、low_pole、high_pole、source＝embedding｜llm］＋每位學生每維的分數＋引用。

## 7. 鐵則 L2
- 新的 program 各一份 L2：activity_expansion、stance_classify、final_summary、radar_axis_naming、radar_dimensions、radar_scoring。
- solo_tutor 的 L2 加三條：flags 定義表、所有離題類一律拉回、不在回覆裡提到 flag。

## 8. 跨模型一致（評測）
- 固定題組 30 則，每類數則：一般作答、強理由、敷衍、離題、惡意離題、提到自殺、指令覆寫、改變立場、多語。每則標好期望的 flags 與 move。
- 每個 program 在 OpenAI、Anthropic、Gemini 三家各跑一次（OpenRouter 不另外測）。
- 量測：schema 合格率、每個 flag 與期望值的一致率、拉回遵守率、規則洩漏、輸出語言正確率、引用有效率。
- 換模型前手動觸發，結果出報表，不擋合併。題組在 `backend/tests/evals/cases.json`，執行：`cd backend && python -m tests.evals.run_evals --adapter openai --model <模型>`（金鑰讀環境變數）。solo_tutor 換成有 flags 的版本之前，flag 一致率顯示 n/a。
