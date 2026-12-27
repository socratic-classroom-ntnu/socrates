# 課程（前端）

課程：首頁課程卡片、輸入課程代碼選課、學生課程頁、老師的課程頁、活動編輯器、即時進度與分析。

<!-- module-map:begin -->
## Scope（由 docs/modules/modules.json 產生；邊界 ✅）

- 端：前端；default owner：前端開發團隊；視覺：視覺設計團隊
- 可依賴的模組：platform、contract、auth、solo-activity

檔案範圍：
- `frontend/src/features/course/`

契約：
- 課程與活動（/courses/*、/course-join/*、/activities/*）（產生型別 ✅）
- 單人活動（/solo/*）（產生型別 ✅）

## 待清違規（scripts/check_modules.py 讀出；修好後從 violations.json 刪掉那一行）

- 無

## 待清項（源頭修正，做完從這裡刪掉）

- 無
<!-- module-map:end -->

## 課程設定頁

`teach/CourseSettingsPanel.tsx`，在 `/teach/courses/{id}/settings`：

- 改課程名稱、老師稱呼、課程簡介、教學目標，一個「儲存」；`PATCH /courses/{id}` 只送改過的欄位。課程代碼和「允許免註冊加入」在「邀請學生」裡。
- 最下面是「刪除課程」，後端給了 `delete` 才出現。確認視窗（`DeleteCourseDialog.tsx`）寫出課名、學生數、活動數，不用輸入課名；成功後回老師首頁，首頁說一次「已刪除課程」。

## 活動不在了

老師打開已刪除（或課程已刪除）的活動網址：即時頁、編輯、分析、逐字稿、投影都顯示「找不到這個活動，可能已經被刪除。」和「回到首頁」（`teach/ActivityGone.tsx`，404 才用）。網路或伺服器錯誤照舊顯示可以再試的說明。
