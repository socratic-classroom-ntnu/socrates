// 後端錯誤碼（DomainError／ApiError.detail）→ 使用者看得懂的中文。
// 後端已是中文句子的 detail 原樣顯示；查不到的代碼顯示通用說明並附代碼，方便回報。

const CODES: Record<string, string> = {
  ACCOUNT_DATA_TAKEN: '帳號資料已經有人使用，請前往登入或重設密碼。',
  ACCOUNT_DELETE_UNAVAILABLE: '這個帳號不能刪除。',
  ACCOUNT_HAS_COURSES: '你還有課程，要先到「課程設定」刪除課程，才能刪除帳號。',
  ACCOUNT_USERNAME_MISMATCH: '輸入的使用者帳號不正確。',
  ACTION_ID_PAYLOAD_CONFLICT: '這個操作已經用不同內容送出過，請重新整理後再試。',
  ACCOUNT_PENDING_VERIFICATION: '這個使用者名稱或 Email 已註冊，正在等待 Email 驗證。如果是你的帳號，請直接登入並重新寄送驗證信；如果不是，等驗證連結過期（最後一次寄出後 24 小時）就會釋出，屆時可以再註冊。',
  ACCOUNT_ROLE_FORBIDDEN: '這個動作需要另一種帳號：建立課程要用老師帳號，加入課程或活動要用學生帳號。',
  AVATAR_INVALID: '這張圖片無法使用，請改選 JPG 或 PNG 圖片。',
  AVATAR_NOT_FOUND: '找不到頭像。',
  CURRENT_PASSWORD_INVALID: '目前密碼不正確。',
  PASSWORD_CHANGE_RATE_LIMITED: '嘗試太多次，請稍後再試。',
  PASSWORD_CHANGE_UNAVAILABLE: '這個帳號不能變更密碼。',
  PRACTICE_DAILY_LIMIT: '今天的新對話次數用完了，明天再來。之前的對話可以繼續。',
  PRACTICE_TOPIC_NOT_FOUND: '找不到這個題目，請重新整理後再選一次。',
  PRACTICE_UNAVAILABLE: '練習暫時無法使用，請稍後再試。',
  TEACHER_BANK_DUPLICATE: '個人題庫已經有一樣的題目。',
  TEACHER_BANK_ITEM_NOT_FOUND: '找不到這個題目，可能已經被刪除。',
  AI_DRAFT_UNAVAILABLE: '還沒有可用的 AI 連線，請先到「AI 連線設定」設定。',
  AI_DRAFT_MATERIALS_REQUIRED: '請先加入檔案、文字或連結。',
  AI_DRAFT_FILE_TOO_LARGE: '檔案太大了：每個檔案最多 20 MB，全部加起來最多 60 MB。',
  AI_DRAFT_FILE_TYPE: '這種檔案還不能讀，請改用 PDF、Word、PPT、圖片或文字檔。',
  AI_DRAFT_TOO_MANY: '加入的資料太多了，請刪掉一些再試。',
  AI_DRAFT_UNREADABLE: '加入的資料都讀不到內容，請換一份再試。',
  AI_DRAFT_FAILED: '題目沒有生成成功，請稍後再試。',
  AI_DRAFT_TIMEOUT: '生成太久了，請少放一些資料或稍後再試。',
  MATERIAL_BUSY: '伺服器正在讀別的檔案，請過幾秒再試一次。',
  MATERIAL_FILE_TOO_LARGE: '檔案太大了：每個 PDF 最多 20 MB。',
  MATERIAL_FILE_TYPE: '只能上傳 PDF 檔。',
  MATERIAL_LINK_BLOCKED: '這個網址不能使用，請貼公開網站的網址。',
  MATERIAL_LINK_INVALID: '網址格式不對，請貼 http 或 https 開頭的網址。',
  MATERIAL_LINK_UNREADABLE: '讀不到這個網址，請確認網址正確、網站可以公開瀏覽。',
  MATERIAL_LINK_UNSUPPORTED: '這個網址不是網頁、影片或 PDF，學生沒辦法在站上打開。',
  MATERIAL_NOT_FOUND: '找不到這份資料，可能已經被刪除。',
  MATERIAL_PDF_UNREADABLE: '這個 PDF 打不開：可能有密碼保護或檔案損壞。',
  MATERIAL_SELECTION_INVALID: '資料清單有誤，請重新整理後再試。',
  TRIAL_UNAVAILABLE: '還沒有可用的 AI 連線，請先到「AI 連線設定」設定。',
  PRACTICE_ACTIVITY_DELETED: '這筆練習已無法使用。',
  ALREADY_SIGNED_IN: '這個裝置已經登入了，會用目前的身分繼續加入。',
  ACTION_SCOPE_REQUIRED: '這個操作不適用於目前的對象。',
  ACTIVITY_ACTION_UNAVAILABLE: '活動狀態已更新，請重新整理後再試。',
  ACTIVITY_DRAFT_CHANGED: '活動內容在發布前又改過，請確認後再發布一次。',
  ACTIVITY_ENDED: '這個活動已經結束。',
  ACTIVITY_LOCKED: '已有學生開始作答，題目內容不能再修改。',
  ACTIVITY_NOT_FOUND: '找不到這個活動。',
  ACTIVITY_NOT_OPEN: '這個活動目前不能開始。',
  ACTIVITY_TIME_INVALID: '結束時間要晚於現在與開始時間。',
  ADMIN_ACCOUNT_NOT_FOUND: '找不到這個帳號。',
  ADMIN_ALREADY: '已經是管理員了。',
  ADMIN_CANNOT_REMOVE_SELF: '不能移除自己的管理員身分。',
  ADMIN_GUEST_NOT_ALLOWED: '訪客帳號不能設成管理員。',
  ADMIN_NOT_FOUND: '找不到這個頁面。',
  ADMIN_TOGGLE_NOT_FOUND: '找不到這個功能開關。',
  ADMIN_UNVERIFIED: '這個帳號還沒驗證 Email。',
  ANNOUNCEMENT_INVALID: '請檢查公告欄位。',
  AI_BUDGET_REQUIRED: 'AI 呼叫次數已用完，請到 AI 設定提高上限。',
  AI_CONNECTION_ADAPTER_INVALID: '請選擇服務。',
  AI_CONNECTION_BASE_URL_INVALID: '服務網址要是 https 開頭的公開網址。',
  AI_CONNECTION_BASE_URL_NOT_ALLOWED: '只有自訂相容服務需要填服務網址。',
  AI_CONNECTION_BASE_URL_REQUIRED: '自訂相容服務要填服務網址。',
  AI_CONNECTION_CHANGED: 'AI 連線設定剛被更新，請重新整理後再試。',
  AI_CONNECTION_KEY_INVALID: '金鑰無效，請重新貼上後再試一次。',
  AI_CONNECTION_KEY_MALFORMED: '金鑰格式不對，請確認沒有多貼空白或引號。',
  AI_CONNECTION_KEY_REQUIRED: '請貼上 API 金鑰。',
  AI_CONNECTION_MODEL_INVALID: '模型代碼最多 200 個字元。',
  AI_CONNECTION_MODEL_NOT_FOUND: '服務找不到這個模型，請重新選擇。',
  AI_CONNECTION_MODEL_REQUIRED: '請選擇模型。',
  AI_CONNECTION_NAME_INVALID: '連線名稱最多 100 個字。',
  AI_CONNECTION_NAME_TAKEN: '已經有同名的連線。',
  AI_CONNECTION_NO_KEPT_KEY: '沒有可以使用的已保留金鑰，請重新設定連線。',
  AI_CONNECTION_QUOTA: '這個服務帳號目前無可用額度。',
  AI_CONNECTION_SYSTEM_UNAVAILABLE: '系統提供目前沒有開放，請改用自己的金鑰。',
  AI_CONNECTION_TIMEOUT: '服務太久沒有回應，原本的連線沒有變更，請稍後再試。',
  AI_CONNECTION_UNREACHABLE: '暫時連不上服務，原本的連線沒有變更，請稍後再試。',
  AI_CONNECTION_VOICE_CHANGED: '語音連線設定剛被更新，請重新整理後再試。',
  AI_CONNECTION_VOICE_NO_KEPT_KEY: '沒有可用的已保留語音金鑰，請重新設定。',
  AI_MODEL_ID_REQUIRED: '請選擇或輸入 AI 模型。',
  AI_ROLE_REQUIRED: '請指定這個 AI 的角色。',
  ANSWER_ALREADY_SUBMITTED: '這一題已經作答過了。',
  ANSWER_WINDOW_CLOSED: '作答時間已結束。',
  ARENA_REQUIRED: '目前不在討論階段。',
  ARGUMENT_RELATION_REQUIRED: '請選擇論點之間的關係。',
  ARGUMENT_REQUIRED: '請寫下你的理由。',
  ARGUMENT_SIZE: '理由太長了，請精簡後再送出。',
  AUTH_INVALID_CREDENTIALS: '使用者名稱、Email 或密碼不正確。',
  AUTH_TOKEN_INVALID: '這個連結已經失效，請重新申請。',
  BARRAGE_SIZE: '訊息太長了，請精簡後再送出。',
  BANK_IMPORT_INVALID: '加入這一題後，劇本內容不符合格式，請先檢查劇本再試。',
  BANK_OWNER_REQUIRED: '只有發布這道題目的老師可以下架它。',
  BANK_QUESTION_INVALID: '這一題的內容還不完整，請先在編輯器補齊後再發布。',
  BANK_QUESTION_REQUIRED: '找不到這道題目，可能已被發布者下架。',
  BANK_SCRIPT_QUESTION_LIMIT: '這份劇本的題目已達上限（50 題），請改加入其他劇本。',
  BANK_SOURCE_QUESTION_REQUIRED: '劇本裡找不到這一題，請重新整理後再發布。',
  BUDGET_RANGE: '上限數值超出允許範圍。',
  CLASSROOM_ASSET_OWNER_REQUIRED: '只有課程建立者可以修改這門課。',
  CLASSROOM_MEMBERSHIP_REQUIRED: '你還不是這個課堂的成員，請先輸入教室代碼加入。',
  CLASSROOM_OWNER_REQUIRED: '只有課堂建立者可以進行這個操作。',
  CLASSROOM_PARENT_REQUIRED: '找不到所屬的課堂。',
  CLASSROOM_REQUIRED: '找不到這個課堂。',
  CLASSROOM_SCRIPT_REQUIRED: '這門課還沒有題目，請先建立或掛上劇本。',
  COMPLETE_FINAL_STAGE_REQUIRED: '最終反思階段還沒結束。',
  CONFIRMABLE_PHASE_REQUIRED: '所有題目與代表討論結束後，才能確認觀點。',
  COURSE_ACTION_UNAVAILABLE: '課程狀態已更新，請重新整理後再試。',
  COURSE_CODE_EXHAUSTED: '暫時無法產生課程代碼，請稍後再試。',
  COURSE_CODE_NOT_FOUND: '找不到這個教室代碼，請確認後再輸入。',
  COURSE_CODE_REQUIRED: '請輸入教室代碼。',
  COURSE_NOT_FOUND: '找不到這門課程。',
  CURRENT_GROUP_CONFIGURATION_REQUIRED: '分組設定已變更，請重新整理後再操作。',
  CURRENT_PHASE_ACTIONS: '目前階段不能進行這個操作。',
  CURRENT_POPULATED_ROSTER_REQUIRED: '還沒有學生入座，請等學生加入後再分組。',
  CURRENT_ROSTER_DIGEST_REQUIRED: '學生名單已變動，請重新整理後再分組。',
  CURRENT_ROSTER_REQUIRED: '學生名單已變動，請重新整理後再操作。',
  CURRENT_SUMMARY_DIGEST_REQUIRED: '你要確認的內容剛更新過，請重新讀一次再確認。',
  DIALOGUE_PHASE_REQUIRED: '目前不在對話階段。',
  EMAIL_TAKEN: '這個 Email 已經註冊過了，請直接登入；忘記密碼可以重設。',
  EMAIL_VERIFICATION_REQUIRED: '請先完成 Email 驗證。',
  ENROLLMENT_NOT_FOUND: '這位學生已經不在課程裡了。',
  ENROLL_CODE_NOT_FOUND: '找不到這個課程代碼，請確認後再輸入。',
  EXISTING_GROUP_ARGUMENT_REQUIRED: '要回應的那則原話已不存在，請重新選擇。',
  EXPANSION_FAILED: 'AI 這次沒有寫出立場與理由，請再試一次，或直接自己寫立場。',
  EXPANSION_LOCKED: '已有學生開始作答，立場空間不能再修改。',
  EXPANSION_STALE: '產生立場空間的期間，敘述改過了；請用新的敘述再產生一次。',
  EXPANSION_UNAVAILABLE: '立場空間沒辦法產生：還沒有可用的 AI 連線，請先設定，或直接自己寫立場。',
  TRANSLATION_CHANGED: '這段譯文在別處改過了，沒有儲存。你打的文字還在，請對照目前的版本再儲存。',
  TRANSLATION_IN_PROGRESS: '正在翻譯中，請稍候再試。',
  TRANSLATION_LOCKED: '已有學生用這個語言的譯文開始作答，這個語言的情境譯文不能再修改。',
  TRANSLATION_SOURCE_CHANGED: '原文改過了，沒有儲存。你打的文字還在，請對照新的原文後再儲存。',
  TRANSLATION_TOO_LONG: '譯文太長了，請縮短。',
  TRANSLATION_UNAVAILABLE: '目前沒有可用的 AI 連線，無法自動翻譯；可以自己填寫。',
  FEEDBACK_MESSAGE_REQUIRED: '請寫下回饋內容。',
  FEEDBACK_NOT_FOUND: '找不到這個頁面。',
  FEEDBACK_SCREENSHOT_INVALID: '截圖只能是 PNG、JPEG 或 WebP 圖片，而且不能超過 750 KB。',
  FEEDBACK_TOO_LONG: '內容太長了，請精簡後再送出。',
  FOCUS_ID_REQUIRED: '找不到這段代表討論。',
  FOCUS_REQUIRED: '目前沒有進行中的代表討論。',
  FOCUS_TURN_REQUIRED: '這一輪討論已經結束。',
  FRESH_ARGUMENT_ID_REQUIRED: '這則內容已經送出過了。',
  GROUP_CAPACITY_REQUIRED: '分組容量不夠：入座學生比「組數 × 每組人數」多，或有一組超過每組人數。請增加組數或每組人數。',
  GROUP_ALREADY_SETTLED: '這一組已經結算，不能再操作。',
  GROUP_COMMAND_REQUIRED: '分組課堂不支援這個操作。',
  GROUP_INDEX_REQUIRED: '找不到這個組別。',
  GROUP_MEMBERSHIP_REQUIRED: '你不在這個組別裡。',
  GROUP_MEMBER_REQUIRED: '找不到這位組員。',
  GROUP_RUN_REQUIRED: '找不到這個組別的課堂。',
  GROUP_MODE_DISABLED: '多人模式目前沒有開放。',
  GUEST_EXPIRED: '訪客身分已過期，請重新登入，或掃描 QR code 以新的訪客身分加入。',
  GUEST_JOIN_DISABLED: '這門課目前不開放免註冊加入，請登入或註冊後再加入。',
  GUEST_NOT_ALLOWED: '訪客不能使用這個功能，請先註冊。',
  GUEST_ONLY: '這個帳號已經註冊過了，不需要再升級。',
  KNOWN_ACTION_REQUIRED: '不支援這個操作。',
  LOBBY_REQUIRED: '課堂已經開始，這個操作只能在開課前進行。',
  LOGIN_REQUIRED: '請先登入。',
  ORIGIN_BINDING_REQUIRED: '請從正式網址開啟本網站後再試。',
  PERSONAL_CONFIRM_REQUIRED: '導師的摘要還沒準備好，或已經處理過，請重新整理後再操作。',
  PERSONAL_DIALOGUE_REQUIRED: '你在這一題還沒有個人對話，請先作答。',
  PERSONAL_RETRY_REQUIRED: '導師已恢復回應，不需要重試。',
  PERSONAL_TURN_REQUIRED: '請等導師回覆後再送出下一則訊息。',
  PERSONAL_WINDOW_CLOSED: '這一題的個人對話已結束，不再接受新的回覆。',
  PREVIEW_REQUIRED: '目前不在題目預覽階段。',
  PROVIDER_ADAPTER_REQUIRED: '請選擇 AI 服務。',
  PROVIDER_AVAILABILITY: 'AI 服務暫時無法使用，請稍後再試。',
  PROVIDER_EMPTY_CONTENT: 'AI 服務這次沒有回傳內容，請再試一次或改選其他模型。',
  PROVIDER_OUTPUT_TRUNCATED: 'AI 服務的回應超過長度上限、被截斷了，請再試一次。',
  PROVIDER_SCHEMA_MISMATCH: 'AI 服務回傳的內容格式不符合這項功能，請改選支援結構化輸出的模型。',
  PROVIDER_TIMEOUT: 'AI 服務回應時間較長，請稍後再試。',
  PROVIDER_BASE_URL_REQUIRED: '這個 AI 服務需要填自訂服務網址。',
  PROVIDER_CREDENTIAL_DECRYPTION: '保存的 API 金鑰無法讀取，請重新輸入金鑰。',
  PROVIDER_CREDENTIAL_REENTRY_REQUIRED: '請重新輸入 API 金鑰。',
  PROVIDER_CREDENTIAL_REQUIRED: '這個連線還沒有 API 金鑰，請先填入金鑰。',
  PROVIDER_CREDENTIAL_MALFORMED: 'API 金鑰裡有空白、引號或全形字，請到供應商頁面用複製按鈕重新複製。',
  PROVIDER_HOST_RESOLUTION: '找不到這個服務網址，請檢查自訂服務網址。',
  PROVIDER_HTTPS_REQUIRED: '自訂服務網址必須是 https。',
  PROVIDER_KEY_SOURCE_REQUIRED: '伺服器尚未設定金鑰加密，請聯絡管理者。',
  PROVIDER_REFUSAL: 'AI 服務拒絕回答這項內容，請換個說法再試。',
  PROVIDER_PROFILE_IN_ACCOUNT_SETTINGS: '這個連線正被帳號 AI 預設值使用，請先改用其他連線。',
  PROVIDER_PROFILE_IN_AI_STUDENT: '這個連線正被 AI 學生使用，請先改用其他連線。',
  PROVIDER_PROFILE_IN_CLASSROOM_SETTINGS: '這個連線正被課堂 AI 設定使用，請先改用其他連線。',
  PROVIDER_PROFILE_NAME_TAKEN: '已經有同名的 AI 連線。要換金鑰，請在下方那張連線卡片的「更新金鑰」貼上新金鑰後按「更新」。',
  PROVIDER_PROFILE_IN_SCRIPT: '這個連線正被劇本中的題目使用，請先把那些題目改回「沿用課堂設定」或改用其他連線。',
  PROVIDER_PROFILE_OWNER_REQUIRED: '這不是你建立的 AI 連線。',
  PROVIDER_PUBLIC_ADDRESS_REQUIRED: '自訂服務網址必須是公開網址。',
  PROVIDER_REDIRECT_BOUND: 'AI 服務轉址太多次，請檢查自訂服務網址。',
  PROVIDER_REDIRECT_LOCATION: 'AI 服務轉址到不允許的位置。',
  PROVIDER_RESPONSE_SIZE: 'AI 服務回應太大。',
  QUESTION_ID_REQUIRED: '找不到這一題。',
  QUESTION_OPTION_REQUIRED: '請先選擇一個選項。',
  QUESTION_REQUIRED: '找不到這一題。',
  QUOTED_VIEWPOINT_REQUIRED: '請先寫下你的原話，再確認觀點。',
  RADAR_DIMENSION_NOT_FOUND: '找不到這個雷達維度，請重新整理雷達圖。',
  RADAR_NOT_READY: '雷達圖還沒辦法產生：要等至少一位學生完成最終統整，並確認 AI 連線可用。',
  RATE_LIMITED: '操作太頻繁，請稍候再試。',
  SCENARIO_AI_PROFILE_REQUIRED: '有題目指定的 AI 連線已不存在或不是你建立的，請重新選擇，或改回「沿用課堂設定」。',
  SCRIPT_ASSIST_DRAFT_SIZE: '目前劇本內容太長，請精簡後再請 AI 協助。',
  SCRIPT_ASSIST_INVALID_OUTPUT: 'AI 這次的建議內容不完整，請再試一次或換個說法。',
  SCRIPT_ASSIST_MODEL_REQUIRED: '還沒有指定 AI 協助出題要用的模型，請到「AI 連線設定」套用自己的金鑰與模型。',
  SCRIPT_ASSIST_PROVIDER_REQUIRED: '還沒有可用的 AI 連線，請到「AI 連線設定」改用自己的金鑰。',
  SCRIPT_OWNER_REQUIRED: '這不是你建立的劇本。',
  SCRIPT_SAMPLES_UNAVAILABLE: '目前讀不到範例題目，請稍後再試，或改用 AI 協助出題、從題庫加入。',
  SESSION_CSRF_REQUIRED: '登入狀態已過期，請重新整理頁面。',
  SOLO_ACTION_UNAVAILABLE: '狀態已更新，請依目前畫面繼續。',
  SOLO_ATTEMPT_NOT_FOUND: '找不到這段對話。',
  SOLO_SEARCH_FAILED: '網路搜尋暫時沒有回應，這次不算次數。',
  SOLO_SEARCH_LIMIT: '這次活動的查詢次數已經用完了。',
  SOLO_SEARCH_NOT_FOUND: '找不到剛才查過的這一筆。',
  SOLO_SEARCH_REFUSED: '這個我不能幫忙查，換個和題目有關的問法試試看，這次不算次數。',
  SOLO_SEARCH_UNAVAILABLE: '這個活動目前不能上網查資料。',
  SOLO_MESSAGE_LIMIT: '這一題的訊息已達上限。',
  SOLO_REVISE_HINT_INVALID: '現在不能補充這個提示。',
  SOLO_STEP_NOT_READY: '這個步驟仍在開發中。',
  SOLO_SUMMARY_STALE: '整理內容已更新，請重新確認。',
  VOICE_MODE_DISABLED: '語音模式目前沒有開放，可以繼續打字。',
  VOICE_TIME_USED_UP: '今天的語音時間用完了，可以繼續打字',
  STARTED_CLASSROOM_REQUIRED: '課堂還沒開始。',
  STATEMENT_LENGTH_1_TO_12000: '內容請寫 1 到 12000 字。',
  STUDENT_MEMBERSHIP_REQUIRED: '只有課堂中的學生可以進行這個操作。',
  SUMMARY_PHASE_REQUIRED: '總結還沒產生。',
  SYSTEM_AI_ADAPTER_INVALID: '請選擇服務。',
  SYSTEM_AI_BASE_URL_INVALID: '服務網址要是 https 開頭的公開網址。',
  SYSTEM_AI_BASE_URL_NOT_ALLOWED: '只有自訂相容服務需要填服務網址。',
  SYSTEM_AI_BASE_URL_REQUIRED: '自訂相容服務要填服務網址。',
  SYSTEM_AI_CHANGED: '系統 AI 剛被更新，請重新整理後再試。',
  SYSTEM_AI_NOT_CONFIGURED: '還沒設定系統 AI，請先到「系統 AI」設好連線再打開。',
  VOICE_AI_ADAPTER_INVALID: '請選擇語音服務。',
  VOICE_AI_CHANGED: '語音連線剛被更新，請重新整理後再試。',
  VOICE_AI_KEY_INVALID: '金鑰無效：服務不接受這把金鑰，請確認有沒有貼完整。',
  VOICE_AI_KEY_MALFORMED: '金鑰格式不對，請確認沒有多貼空白或引號。',
  VOICE_AI_KEY_REQUIRED: '請貼上金鑰。',
  VOICE_AI_MODEL_INVALID: '模型名稱最多 200 個字元。',
  VOICE_AI_MODEL_NOT_FOUND: '服務找不到這個模型，或它不支援即時語音，請換一個模型。',
  VOICE_AI_MODEL_REQUIRED: '請選擇模型。',
  VOICE_AI_NOT_CONFIGURED: '還沒設定語音連線，請先到「系統 AI」設好語音連線再打開。',
  VOICE_AI_QUOTA: '這把金鑰的額度用完了，請到服務商後台加值或提高上限。',
  VOICE_AI_TIMEOUT: '服務太久沒有回應，請再試一次。',
  VOICE_AI_UNREACHABLE: '連不上語音服務，請稍後再試。',
  VOICE_AI_VOICE_INVALID: '請從清單選一個聲音。',
  VOICE_AI_VOICE_NOT_FOUND: '這個模型不支援這個聲音，請換一個聲音。',
  SYSTEM_AI_KEY_INVALID: '金鑰無效：服務不接受這把金鑰，請確認有沒有貼完整。',
  SYSTEM_AI_KEY_MALFORMED: '金鑰格式不對，請確認沒有多貼空白或引號。',
  SYSTEM_AI_KEY_REQUIRED: '請貼上金鑰。',
  SYSTEM_AI_MODEL_INVALID: '模型名稱最多 200 個字元。',
  SYSTEM_AI_MODEL_NOT_FOUND: '服務找不到這個模型，請檢查模型名稱。',
  SYSTEM_AI_MODEL_REQUIRED: '請填模型名稱。',
  SYSTEM_AI_QUOTA: '這把金鑰的額度用完了，請到服務商後台加值或提高上限。',
  SYSTEM_AI_TIMEOUT: '服務太久沒有回應，請再試一次。',
  SYSTEM_AI_UNREACHABLE: '連不上服務，請稍後再試，或檢查服務網址。',
  TEACHER_MEMBERSHIP_REQUIRED: '只有這堂課的老師可以進行這個操作。',
  TEACHER_TEMPORARY_ALIAS_CONFIRMATION_REQUIRED: '請先確認老師的暫用名稱。',
  TYPED_STATEMENT_AND_PARENT_IDS_REQUIRED: '請寫下內容並選擇要回應的原話。',
  USERNAME_TAKEN: '這個使用者名稱已經有人使用，請換一個。',
  API_ROUTE_JSON_REQUIRED: '伺服器暫時無法處理這個請求，請稍後再試。',
}

const STATUS: Record<number, string> = {
  400: '送出的內容有誤，請檢查後再試。',
  401: '請先登入。',
  403: '你沒有權限進行這個操作。',
  404: '找不到要操作的內容。',
  409: '內容已被更新，請重新整理後再試。',
  413: '內容太大，請精簡後再送出。',
  422: '有欄位內容不符合格式，請檢查後再試。',
  424: 'AI 服務目前無法完成這個請求，請檢查連線或模型後再試。',
  429: '操作太頻繁，請稍候再試。',
}

const CODE_RE = /^[A-Z][A-Z0-9_]{3,}$/

// FastAPI 422 的 detail 是陣列（loc 最後一段＝欄位名）。認得的欄位轉成針對該欄位的中文說明。
const FIELDS: Record<string, string> = { email: 'Email', username: '使用者名稱', password: '密碼' }

// 與後端 PASSWORD_RULE 相同的說明（backend/app/api/classroom_schemas.py）。
export const PASSWORD_RULE = '密碼需 8–32 個字元，並包含大寫字母、小寫字母、數字與特殊字元（可用 ! @ # $ % ^ & * _ - + = . ? ~），不能有空白或其他符號。'

export type FieldError = { field: string; text: string }

const withLabel = (label: string, rest: string) => (/^[A-Za-z]/.test(label) ? `${label} ${rest}` : label + rest)

/** 單一欄位驗證錯誤的中文（type／ctx 沿用 Pydantic 的錯誤型別與限制值）。 */
export function fieldText(field: string, type?: string, ctx: Record<string, unknown> = {}): string {
  const label = FIELDS[field] || field
  if (type === 'missing') return /^[A-Za-z]/.test(label) ? `請填寫 ${label}。` : `請填寫${label}。`
  if (type === 'string_too_long' && ctx.max_length !== undefined)
    return withLabel(label, `最多 ${ctx.max_length} 個字元，請重新輸入。`)
  if (type === 'string_too_short' && ctx.min_length !== undefined && field !== 'email')
    return withLabel(label, `至少要 ${ctx.min_length} 個字元，請重新輸入。`)
  if (type === 'string_pattern_mismatch' && field === 'username')
    return '使用者名稱只能用英文字母、數字、底線（_）、點（.）或連字號（-），要以英文字母開頭、以字母或數字結尾。'
  if (type === 'password_policy' && field === 'password')
    return PASSWORD_RULE
  return withLabel(label, '格式不正確，請重新輸入。')
}

/** 把 422 detail 陣列轉成「欄位 → 中文」；每個欄位只留第一個錯誤，認不得的欄位略過。 */
export function fieldErrors(detail: unknown): FieldError[] {
  if (!Array.isArray(detail)) return []
  const found: FieldError[] = []
  for (const issue of detail) {
    if (!issue || typeof issue !== 'object') continue
    const { loc, type, ctx } = issue as { loc?: unknown; type?: unknown; ctx?: unknown }
    const field = Array.isArray(loc) ? loc[loc.length - 1] : undefined
    if (typeof field !== 'string' || !FIELDS[field] || found.some(f => f.field === field)) continue
    found.push({
      field,
      text: fieldText(field, typeof type === 'string' ? type : undefined, ctx && typeof ctx === 'object' ? (ctx as Record<string, unknown>) : {}),
    })
  }
  return found
}

/** 422 裡由後端 validator 丟出的錯誤碼（msg 形如 "Value error, PROVIDER_CREDENTIAL_MALFORMED"）。 */
function issueCode(detail: unknown): string | undefined {
  if (!Array.isArray(detail)) return undefined
  for (const issue of detail) {
    const msg = issue && typeof issue === 'object' ? (issue as { msg?: unknown }).msg : undefined
    const code = typeof msg === 'string' ? msg.match(/[A-Z][A-Z0-9_]{3,}/g)?.find(c => CODES[c]) : undefined
    if (code) return code
  }
  return undefined
}

/** 把後端錯誤 detail（或 HTTP 狀態）換成給使用者看的中文。 */
export function errorText(detail: unknown, status?: number): string {
  if (status === 422) {
    const fields = fieldErrors(detail)
    if (fields.length) return fields.map(f => f.text).join(' ')
    const coded = issueCode(detail)
    if (coded) return CODES[coded]
  }
  if (typeof detail === 'string' && detail.trim()) {
    const code = detail.trim()
    if (CODES[code]) return CODES[code]
    if (code.startsWith('PROVIDER_HTTP_')) {
      const http = Number(code.slice('PROVIDER_HTTP_'.length))
      if (http === 401 || http === 403) return 'AI 服務拒絕了這組 API 金鑰，請確認金鑰是否正確。'
      if (http === 404) return 'AI 服務找不到這個模型，請改選其他模型。'
      if (http === 429) return 'AI 服務請求太頻繁或額度不足，請稍後再試。'
      return `AI 服務回應錯誤（${http || code}），請稍後再試。`
    }
    if (CODE_RE.test(code)) return `操作沒有完成（代碼 ${code}）。`
    return code
  }
  if (status && STATUS[status]) return STATUS[status]
  if (status && status >= 500) return '伺服器暫時無法處理，請稍後再試。'
  return status ? `操作沒有完成（HTTP ${status}）。` : '操作沒有完成，請稍後再試。'
}

/** 例外的顯示文字：ApiError 已是中文訊息，其他錯誤取 message。 */
export const errorMessage = (e: unknown) => e instanceof Error ? e.message : String(e)
