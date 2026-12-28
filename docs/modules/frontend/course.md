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

## 視窗縮窄

老師端不做手機版（`teach/TeacherDesktopOnly.tsx`）：手機一律顯示「請用電腦」，頁面不 render、不發請求。用滑鼠或觸控板的電腦不算手機（`shared/useIsPhone.ts` 的 `useNeedsComputer`）：放大到 200% 或把視窗縮窄都照常顯示，側欄先收成一排圖示。平板轉成窄的方向時，已經開著的那一頁只藏起來，轉回來就原樣回來，沒存的內容還在；這段期間換到別頁，那一頁一樣不 render。

## 即時頁和分析頁的到期

頁面開著時到了 `ends_at` 就重讀進度與活動（`teach/ActivityPageHeader.tsx`），狀態和「提早結束」一起換。

## 活動卡片的狀態

老師和學生的課程頁、學生首頁開著時，到了下一個開始或結束的時間就重讀清單（`shared/useReloadAt.ts`；首頁只看每張課程卡上顯示的那個活動），狀態、按鈕和篩選數字都照後端的新狀態，前端不自己推算。

## 編輯時活動被鎖住

老師改題目時剛好有學生開始（或活動結束），題目存不進去（`teach/editor/ActivityEditorPage.tsx` 的 `unsavedScenario`）：

- 說明沒有存進去和原因；原因看重讀後的狀態，不看錯誤碼。情境欄顯示學生看到的版本，活動名稱和結束時間保留老師的修改，仍可再存。
- 老師寫的題目留在表單和本機暫存，之後恢復、再存其他欄位都不會清掉。「複製成新活動」時帶到複本；伺服器存不了就改記在這台裝置的複本暫存，兩邊都不行就留在原頁。
